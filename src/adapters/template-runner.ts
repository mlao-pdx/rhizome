import { type App, type Editor, getLanguage, normalizePath, Notice, type TFile } from 'obsidian';
import {
	hasInternalRhizomeFlag,
	initEngineConfig,
	INTERNAL_RHIZOME_CODES,
	type ResolvedEngineConfig,
} from '@core/search';
import {
	type CursorSelectionRange,
	extractTopLevelRhizomeBlocks,
	formatTemplateDiagnosticsMarkdown,
	joinRenderedBlocksWithCursors,
	renderRhizomeTemplate,
	resolveCodeBlockHeadingLevel,
	resolveTemplateFolders,
	type TemplateDiagnostic,
	type TemplateFolderConfig,
	type TemplateMetadataObject,
	type TopLevelRhizomeBlock,
	type VaultQueryMatch,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { createObsidianContentPort } from './obsidian-content-adapter';
import { discoverExecutableTemplates, TemplatePickerModal } from '../ui/template-picker-modal';
import { type TemplateBlockErrorGroup } from '../ui/template-error-modal';
import { resolveObsidianPlatformFlags } from './codeblock-lifecycle';
import { trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';
import { runCreateNoteFromTemplateSession } from './template-create-runner';
import {
	replaceEditorSelectionWithCursors,
	resolveTriggerActiveNote,
} from './template-cursor-selections';
import { buildTemplateMetadataSnapshot } from './template-folder-ladder';
import { loadVaultPropertyTypes } from './vault-query-logging';
import {
	resolveDefaultTimeZone,
	resolveHostDocument,
	toVaultQueryMatch,
} from './vault-query-runner';

export interface CreateNoteFromTemplateResult {
	readonly ok: boolean;
	readonly createdFiles: readonly TFile[];
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

export interface InsertFromTemplateResult {
	readonly ok: boolean;
	readonly insertedMarkdown: string;
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

interface PreparedTemplateSession {
	readonly referenceTimeMs: number;
	readonly timeZone: string;
	readonly vaultName: string;
	readonly language: string;
	readonly folderConfig: TemplateFolderConfig;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly blocks: readonly TopLevelRhizomeBlock[];
	readonly templateMeta: TemplateMetadataObject;
	readonly activeNote: VaultQueryMatch | null;
}

async function readPartialOrLayoutFile(
	app: App,
	vaultRelativePath: string,
): Promise<string | null> {
	const normalized = normalizePath(vaultRelativePath);
	const vaultWithLookup = app.vault as {
		getFileByPath?: (path: string) => TFile | null;
	};
	const matchedFile =
		typeof vaultWithLookup.getFileByPath === 'function'
			? (vaultWithLookup.getFileByPath(normalized) ?? undefined)
			: app.vault.getMarkdownFiles().find((f) => f.path === normalized);
	if (matchedFile) {
		const cache = app.metadataCache.getFileCache(matchedFile);
		if (
			hasInternalRhizomeFlag(cache?.frontmatter, INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY)
		) {
			return null;
		}
		return app.vault.cachedRead(matchedFile);
	}
	try {
		return await app.vault.adapter.read(normalized);
	} catch {
		return null;
	}
}

async function prepareTemplateSession(
	plugin: RhizomePlugin,
	templateFile: TFile,
	activeFileOverride?: TFile | null,
): Promise<PreparedTemplateSession | null> {
	const referenceTimeMs = Date.now();
	const timeZone = resolveDefaultTimeZone();
	const workspaceWithActive = plugin.app.workspace as {
		getActiveFile?: () => TFile | null;
	};
	const activeFileAtTrigger =
		activeFileOverride !== undefined
			? activeFileOverride
			: typeof workspaceWithActive.getActiveFile === 'function'
				? workspaceWithActive.getActiveFile()
				: null;

	if (typeof plugin.waitForVaultReady === 'function') {
		await plugin.waitForVaultReady();
	}

	let templateText: string;
	try {
		templateText =
			typeof plugin.app.vault.read === 'function'
				? await plugin.app.vault.read(templateFile)
				: await plugin.app.vault.cachedRead(templateFile);
	} catch (err: unknown) {
		plugin.loggerAdapter?.log(
			'error',
			`Failed to read template file ${markSensitive(templateFile.path)}`,
			{
				source: 'template.run',
				error: markSensitive(String(err)),
			},
		);
		new Notice(`Could not read template "${templateFile.path}".`);
		return null;
	}

	const blocks = extractTopLevelRhizomeBlocks(templateText, {
		configDir: plugin.app.vault.configDir,
	});
	if (blocks.length === 0) {
		new Notice(
			`No top-level \`\`\`rhizome or \`\`\`rhizome-sample codeblocks found in "${templateFile.path}".`,
		);
		return null;
	}

	const folderConfig: TemplateFolderConfig = {
		rhizomeFolder: plugin.settings.rhizomeFolder,
		configDir: plugin.app.vault.configDir,
	};

	const vaultTypes = await loadVaultPropertyTypes(plugin.app, plugin.loggerAdapter);
	const cfgRes = initEngineConfig({ timeZone, propertyTypes: vaultTypes });
	const fallbackRes = cfgRes.ok
		? cfgRes
		: initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!fallbackRes.ok) {
		throw new Error('Failed to initialize engine configuration.');
	}
	const resolvedConfig = fallbackRes.config;

	const templateMeta = await buildTemplateMetadataSnapshot(
		plugin.app,
		templateFile,
		folderConfig,
		plugin.settings.newNoteDefaultFolderRung ?? 'notebookNavigator',
		resolvedConfig,
		{
			templateText,
			activeFileOverride: activeFileAtTrigger,
		},
	);

	const vaultWithGetName = plugin.app.vault as { getName?: () => string };
	const vaultName =
		typeof vaultWithGetName.getName === 'function' ? vaultWithGetName.getName() : '';
	const language = typeof getLanguage === 'function' ? getLanguage() : 'en';
	const activeNote = await resolveTriggerActiveNote(plugin, resolvedConfig, activeFileAtTrigger);

	return {
		referenceTimeMs,
		timeZone,
		vaultName,
		language,
		folderConfig,
		resolvedConfig,
		blocks,
		templateMeta,
		activeNote,
	};
}

function buildFenceInfoDiagnostic(block: TopLevelRhizomeBlock): TemplateDiagnostic | null {
	if (!block.fenceInfoError) {
		return null;
	}
	return Object.freeze({
		code: 'TEMPLATE_SYNTAX_ERROR',
		severity: 'error',
		issue: block.fenceInfoError.issue,
		hint: block.fenceInfoError.hint,
		span: null,
		file: null,
	});
}

/**
 * Executes `"newNote"` mode on `templateFile`: preflights `CreateBlocks` (or promoted `InsertBlocks`)
 * in memory with shared `referenceTimeMs` and `TargetPathClaimRegistry`, aborts with zero vault writes
 * if any block fails, and commits creations (`vault.create`) and `prepend`/`append` edits (`vault.process`).
 */
async function executeCreateNoteFromTemplateImpl(
	plugin: RhizomePlugin,
	templateFile: TFile,
	activeFileOverride?: TFile | null,
): Promise<CreateNoteFromTemplateResult> {
	const session = await prepareTemplateSession(plugin, templateFile, activeFileOverride);
	if (!session) {
		return { ok: false, createdFiles: [], errorGroups: [] };
	}
	return runCreateNoteFromTemplateSession(plugin, templateFile, {
		...session,
		readPartialOrLayoutFile: (relPath) => readPartialOrLayoutFile(plugin.app, relPath),
		buildFenceInfoDiagnostic,
	});
}

export function executeCreateNoteFromTemplate(
	plugin: RhizomePlugin,
	templateFile: TFile,
	activeFileOverride?: TFile | null,
): Promise<CreateNoteFromTemplateResult> {
	const promise = executeCreateNoteFromTemplateImpl(plugin, templateFile, activeFileOverride);
	return __DEV__ ? trackDevPromise(plugin.app, promise, 'template.createNote') : promise;
}

/**
 * Executes `"atCursor"` mode on `templateFile`: renders all top-level `rhizome` and `rhizome-sample`
 * blocks in memory against the real `hostFile` (`this`), collecting rendered Markdown (including
 * inline `[!danger]` error callouts if any block fails) and inserting all blocks joined by `\n\n`
 * in a single `editor.replaceSelection(...)` call so one Undo reverts the entire insertion.
 */
async function executeInsertFromTemplateImpl(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile | null,
	templateFile: TFile,
): Promise<InsertFromTemplateResult> {
	const session = await prepareTemplateSession(plugin, templateFile, hostFile);
	if (!session) {
		return { ok: false, insertedMarkdown: '', errorGroups: [] };
	}

	let cursorHeadingLevel = 0;
	if (hostFile) {
		const cursorLineZeroBased = editor.getCursor('from')?.line ?? 0;
		const hostCache = plugin.app.metadataCache.getFileCache(hostFile);
		cursorHeadingLevel = resolveCodeBlockHeadingLevel(hostCache?.headings, cursorLineZeroBased);
	}

	const resolveHostMatch = async (sourcePath: string): Promise<object | null> => {
		if (sourcePath.length === 0) {
			return null;
		}
		if (plugin.backlinkIndex && !plugin.backlinkIndex.isBuilt) {
			plugin.backlinkIndex.reconcile();
		}
		const doc = resolveHostDocument(
			plugin.app,
			sourcePath,
			session.resolvedConfig,
			undefined,
			plugin.loggerAdapter,
			plugin.backlinkIndex?.snapshot(),
			(f) => plugin.isIgnoredNote(f),
			plugin.documentCache,
		);
		return doc ? toVaultQueryMatch(doc) : null;
	};

	const errorGroups: TemplateBlockErrorGroup[] = [];
	const renderedBlocks: Array<{
		readonly markdown: string;
		readonly cursorSelections?: readonly CursorSelectionRange[] | undefined;
	}> = [];
	const hostPath = hostFile?.path ?? '';

	for (let i = 0; i < session.blocks.length; i++) {
		const block = session.blocks[i]!;
		const fenceDiag = buildFenceInfoDiagnostic(block);
		if (fenceDiag !== null) {
			const frozenDiags = Object.freeze([fenceDiag]);
			renderedBlocks.push({
				markdown: formatTemplateDiagnosticsMarkdown(block.source, frozenDiags),
			});
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: frozenDiags,
			});
			continue;
		}
		const effectiveHostPath = block.fromPath ?? hostPath;
		const res = await renderRhizomeTemplate(block.source, {
			folders: session.folderConfig,
			fromPath: block.fromPath,
			readTemplateFile: (relPath) => readPartialOrLayoutFile(plugin.app, relPath),
			resolveHost: resolveHostMatch,
			runQueries: (qMap) =>
				plugin.query(qMap, {
					timeZone: session.timeZone,
					referenceTimeMs: session.referenceTimeMs,
					...(hostPath.length > 0 ? { sourcePath: hostPath } : {}),
					...(block.fromPath !== null ? { pinnedFromPath: block.fromPath } : {}),
				}),
			runtimeContext: {
				sourcePath: effectiveHostPath,
				referenceTimeMs: session.referenceTimeMs,
				timeZone: session.timeZone,
				vault: session.vaultName,
				language: session.language,
				platform: resolveObsidianPlatformFlags(plugin.app),
				headingLevel: cursorHeadingLevel,
				trigger: 'atCursor',
				isReactive: false,
				tabMode: block.tabMode,
				template: session.templateMeta,
				activeNote: session.activeNote,
				blockIndex: i,
				resolvedConfig: session.resolvedConfig,
				configDir: plugin.app.vault.configDir,
				rhizomeFolder: plugin.settings.rhizomeFolder,
				hostPinned: block.fromPath !== null,
				...(plugin.iconAdapter !== undefined ? { iconPort: plugin.iconAdapter } : {}),
				contentPort: createObsidianContentPort(plugin, session.resolvedConfig),
			},
		});

		renderedBlocks.push({
			markdown: res.markdown,
			cursorSelections: res.cursorSelections,
		});
		if (!res.ok) {
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: res.diagnostics,
			});
		}
	}

	const joined = joinRenderedBlocksWithCursors(renderedBlocks);
	const joinedMarkdown = joined.markdown;
	replaceEditorSelectionWithCursors(editor, joinedMarkdown, joined.cursorSelections);

	if (errorGroups.length > 0) {
		plugin.loggerAdapter?.log(
			'warn',
			`Inserted template with inline error callouts from ${markSensitive(templateFile.path)}`,
			{
				source: 'template.run',
				trigger: 'atCursor',
				count: renderedBlocks.length,
				errorBlocks: errorGroups.length,
			},
		);
		return { ok: false, insertedMarkdown: joinedMarkdown, errorGroups };
	}

	plugin.loggerAdapter?.log(
		'debug',
		`Inserted ${renderedBlocks.length} block(s) from template ${markSensitive(templateFile.path)}`,
		{
			source: 'template.run',
			trigger: 'atCursor',
			count: renderedBlocks.length,
		},
	);

	return { ok: true, insertedMarkdown: joinedMarkdown, errorGroups: [] };
}

export function executeInsertFromTemplate(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile | null,
	templateFile: TFile,
): Promise<InsertFromTemplateResult> {
	const promise = executeInsertFromTemplateImpl(plugin, editor, hostFile, templateFile);
	return __DEV__ ? trackDevPromise(plugin.app, promise, 'template.insertAtCursor') : promise;
}

/**
 * Discovers executable templates in `<rhizomeFolder>/templates` and opens `TemplatePickerModal` for `"newNote"`.
 */
export function openCreateNoteFromTemplatePicker(plugin: RhizomePlugin): Promise<void> {
	const workspaceWithActive = plugin.app.workspace as {
		getActiveFile?: () => TFile | null;
	};
	const activeFileAtTrigger =
		typeof workspaceWithActive.getActiveFile === 'function'
			? workspaceWithActive.getActiveFile()
			: null;
	const run = async (): Promise<void> => {
		const folderConfig: TemplateFolderConfig = {
			rhizomeFolder: plugin.settings.rhizomeFolder,
			configDir: plugin.app.vault.configDir,
		};
		const items = await discoverExecutableTemplates(plugin.app, folderConfig);
		if (items.length === 0) {
			const resolved = resolveTemplateFolders(folderConfig);
			new Notice(
				`No templates with a \`\`\`rhizome or \`\`\`rhizome-sample codeblock found in "${resolved.templatesFolder}".`,
			);
			return;
		}
		new TemplatePickerModal(plugin.app, items, 'newNote', (chosen) => {
			void executeCreateNoteFromTemplate(plugin, chosen.file, activeFileAtTrigger);
		}).open();
	};
	const promise = run();
	return __DEV__ ? trackDevPromise(plugin.app, promise, 'template.openCreatePicker') : promise;
}

/**
 * Discovers executable templates in `<rhizomeFolder>/templates` and opens `TemplatePickerModal` for `"atCursor"`.
 */
export function openInsertFromTemplatePicker(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile | null,
): Promise<void> {
	const run = async (): Promise<void> => {
		const folderConfig: TemplateFolderConfig = {
			rhizomeFolder: plugin.settings.rhizomeFolder,
			configDir: plugin.app.vault.configDir,
		};
		const items = await discoverExecutableTemplates(plugin.app, folderConfig);
		if (items.length === 0) {
			const resolved = resolveTemplateFolders(folderConfig);
			new Notice(
				`No templates with a \`\`\`rhizome or \`\`\`rhizome-sample codeblock found in "${resolved.templatesFolder}".`,
			);
			return;
		}
		new TemplatePickerModal(plugin.app, items, 'atCursor', (chosen) => {
			void executeInsertFromTemplate(plugin, editor, hostFile, chosen.file);
		}).open();
	};
	const promise = run();
	return __DEV__ ? trackDevPromise(plugin.app, promise, 'template.openInsertPicker') : promise;
}
