import {
	type App,
	type Editor,
	getLanguage,
	normalizePath,
	Notice,
	type TFile,
	type WorkspaceLeaf,
} from 'obsidian';
import {
	hasInternalRhizomeFlag,
	initEngineConfig,
	INTERNAL_RHIZOME_CODES,
	type ResolvedEngineConfig,
} from '@core/search';
import {
	extractTopLevelRhizomeBlocks,
	formatTemplateDiagnosticsMarkdown,
	renderRhizomeTemplate,
	resolveCodeBlockHeadingLevel,
	resolveTemplateFolders,
	TargetPathClaimRegistry,
	type TemplateDiagnostic,
	type TemplateFolderConfig,
	type TemplateMetadataObject,
	type TemplateRenderResult,
	type TemplateTargetTabMode,
	type TopLevelRhizomeBlock,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { createObsidianContentPort } from './obsidian-content-adapter';
import { discoverExecutableTemplates, TemplatePickerModal } from '../ui/template-picker-modal';
import { type TemplateBlockErrorGroup, TemplateErrorModal } from '../ui/template-error-modal';
import { resolveObsidianPlatformFlags } from './codeblock-lifecycle';
import { trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';
import {
	buildTemplateMetadataSnapshot,
	createVaultDirectoryChildrenLookup,
} from './template-folder-ladder';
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

	return {
		referenceTimeMs,
		timeZone,
		vaultName,
		language,
		folderConfig,
		resolvedConfig,
		blocks,
		templateMeta,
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

async function ensureParentFolders(app: App, normalizedFilePath: string): Promise<void> {
	const slashIdx = normalizedFilePath.lastIndexOf('/');
	if (slashIdx <= 0) {
		return;
	}
	const dirSegments = normalizedFilePath.slice(0, slashIdx).split('/');
	let currentPrefix = '';
	for (const seg of dirSegments) {
		currentPrefix = currentPrefix.length === 0 ? seg : `${currentPrefix}/${seg}`;
		const normFolder = normalizePath(currentPrefix);
		const existing = app.vault.getAbstractFileByPath(normFolder);
		if (!existing) {
			try {
				await app.vault.createFolder(normFolder);
			} catch (err: unknown) {
				if (!app.vault.getAbstractFileByPath(normFolder)) {
					throw err;
				}
			}
		}
	}
}

/**
 * Executes `"newNote"` mode on `templateFile`: preflights all top-level `rhizome` blocks in
 * memory with shared `referenceTimeMs` and `TargetPathClaimRegistry`, aborts with zero vault writes
 * if any block fails, and otherwise creates each note, applies frontmatter via `processFrontMatter`,
 * and opens tabs according to each block's `tabMode`.
 */
async function executeCreateNoteFromTemplateImpl(
	plugin: RhizomePlugin,
	templateFile: TFile,
): Promise<CreateNoteFromTemplateResult> {
	const session = await prepareTemplateSession(plugin, templateFile);
	if (!session) {
		return { ok: false, createdFiles: [], errorGroups: [] };
	}

	const claimRegistry = new TargetPathClaimRegistry(
		createVaultDirectoryChildrenLookup(plugin.app),
	);
	const errorGroups: TemplateBlockErrorGroup[] = [];
	const stagedCreates: Array<{
		readonly block: TopLevelRhizomeBlock;
		readonly result: TemplateRenderResult;
		readonly targetPath: string;
		readonly tabMode: TemplateTargetTabMode;
		readonly frontmatter: Readonly<Record<string, unknown>>;
		readonly hasFrontmatterMutations: boolean;
	}> = [];

	const resolveVaultHostMatch = async (sourcePath: string): Promise<object | null> => {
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

	for (let i = 0; i < session.blocks.length; i++) {
		const block = session.blocks[i]!;
		const fenceDiag = buildFenceInfoDiagnostic(block);
		if (fenceDiag !== null) {
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: Object.freeze([fenceDiag]),
			});
			continue;
		}
		const res = await renderRhizomeTemplate(block.source, {
			folders: session.folderConfig,
			fromPath: block.fromPath,
			readTemplateFile: (relPath) => readPartialOrLayoutFile(plugin.app, relPath),
			...(block.fromPath !== null ? { resolveHost: resolveVaultHostMatch } : {}),
			runQueries: (qMap, lazyOpts) =>
				plugin.query(qMap, {
					timeZone: session.timeZone,
					referenceTimeMs: session.referenceTimeMs,
					...(block.fromPath !== null ? { pinnedFromPath: block.fromPath } : {}),
					...(lazyOpts?.hostDoc !== undefined ? { hostDoc: lazyOpts.hostDoc } : {}),
					...(lazyOpts?.priorQueryPaths !== undefined
						? { priorQueryPaths: lazyOpts.priorQueryPaths }
						: {}),
				}),
			runtimeContext: {
				sourcePath: templateFile.path,
				referenceTimeMs: session.referenceTimeMs,
				timeZone: session.timeZone,
				vault: session.vaultName,
				language: session.language,
				platform: resolveObsidianPlatformFlags(plugin.app),
				headingLevel: 0,
				trigger: 'newNote',
				isReactive: false,
				tabMode: block.tabMode,
				template: session.templateMeta,
				blockIndex: i,
				claimRegistry,
				resolvedConfig: session.resolvedConfig,
				configDir: plugin.app.vault.configDir,
				rhizomeFolder: plugin.settings.rhizomeFolder,
				hostPinned: block.fromPath !== null,
				...(plugin.iconAdapter !== undefined ? { iconPort: plugin.iconAdapter } : {}),
				contentPort: createObsidianContentPort(plugin, session.resolvedConfig),
			},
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
		} else {
			stagedCreates.push({
				block,
				result: res,
				targetPath: res.targetPath ?? 'untitled.md',
				tabMode: res.tabMode ?? 'background',
				frontmatter: res.frontmatter ?? Object.freeze({}),
				hasFrontmatterMutations: res.hasFrontmatterMutations === true,
			});
		}
	}

	if (errorGroups.length > 0) {
		plugin.loggerAdapter?.log(
			'warn',
			`Aborted new-note template execution due to preflight errors: ${markSensitive(templateFile.path)}`,
			{
				source: 'template.run',
				trigger: 'newNote',
				errorBlocks: errorGroups.length,
			},
		);
		new TemplateErrorModal(plugin.app, {
			title: 'Cannot create note from template',
			templateFile,
			errorGroups,
		}).open();
		return { ok: false, createdFiles: [], errorGroups };
	}

	// Refresh lazy directory caches on the preflight `claimRegistry` so any external vault file
	// synced mid-preflight is detected while keeping all sibling blocks' claims and original
	// unsuffixed `basePath` stems intact.
	claimRegistry.resetLoadedDirectories();
	const createdFiles: TFile[] = [];
	let lastActiveIndex = -1;
	for (let i = 0; i < stagedCreates.length; i++) {
		if (stagedCreates[i]!.tabMode === 'active') {
			lastActiveIndex = i;
		}
	}

	const workspaceWithTabs = plugin.app.workspace as {
		getMostRecentLeaf?: () => WorkspaceLeaf | null;
		setActiveLeaf?: (leaf: WorkspaceLeaf, params?: { focus?: boolean }) => void;
		getLeaf?: (newLeaf?: boolean | 'tab') => WorkspaceLeaf;
	};
	const priorActiveLeaf =
		typeof workspaceWithTabs.getMostRecentLeaf === 'function'
			? workspaceWithTabs.getMostRecentLeaf()
			: null;
	let targetActiveLeaf: WorkspaceLeaf | null = null;
	let openedBackgroundTab = false;

	for (let i = 0; i < stagedCreates.length; i++) {
		const staged = stagedCreates[i]!;
		const finalPath = normalizePath(claimRegistry.reverifyClaim(i, staged.targetPath));
		await ensureParentFolders(plugin.app, finalPath);
		const createdFile = await plugin.app.vault.create(finalPath, staged.result.markdown);
		claimRegistry.addExistingPath(finalPath);

		if (staged.hasFrontmatterMutations && Object.keys(staged.frontmatter).length > 0) {
			await plugin.app.fileManager.processFrontMatter(
				createdFile,
				(fm: Record<string, unknown>) => {
					for (const [k, v] of Object.entries(staged.frontmatter)) {
						fm[k] = v;
					}
				},
			);
		}

		createdFiles.push(createdFile);

		if (staged.tabMode !== 'closed' && typeof workspaceWithTabs.getLeaf === 'function') {
			const shouldActivate = staged.tabMode === 'active' && i === lastActiveIndex;
			const leaf = workspaceWithTabs.getLeaf('tab');
			await leaf.openFile(createdFile, { active: shouldActivate });
			if (shouldActivate) {
				targetActiveLeaf = leaf;
			} else {
				openedBackgroundTab = true;
			}
		}
	}

	// Obsidian's `workspace.getLeaf('tab')` activates the newly created tab immediately when
	// `focusNewTab` is enabled, even before `openFile(..., { active: false })` runs. Restore
	// the intended active leaf whenever a background tab was opened.
	const desiredLeaf = targetActiveLeaf ?? priorActiveLeaf;
	if (
		openedBackgroundTab &&
		desiredLeaf !== null &&
		typeof workspaceWithTabs.setActiveLeaf === 'function'
	) {
		workspaceWithTabs.setActiveLeaf(desiredLeaf, { focus: false });
	}

	plugin.loggerAdapter?.log(
		'debug',
		`Created ${createdFiles.length} note(s) from template ${markSensitive(templateFile.path)}`,
		{
			source: 'template.run',
			trigger: 'newNote',
			count: createdFiles.length,
		},
	);

	if (createdFiles.length === 1) {
		new Notice(`Created "${createdFiles[0]!.path}".`);
	} else if (createdFiles.length > 1) {
		new Notice(`Created ${createdFiles.length} notes from "${templateFile.basename}".`);
	}

	return { ok: true, createdFiles, errorGroups: [] };
}

export function executeCreateNoteFromTemplate(
	plugin: RhizomePlugin,
	templateFile: TFile,
): Promise<CreateNoteFromTemplateResult> {
	const promise = executeCreateNoteFromTemplateImpl(plugin, templateFile);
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
	const renderedBlocks: string[] = [];
	const hostPath = hostFile?.path ?? '';

	for (let i = 0; i < session.blocks.length; i++) {
		const block = session.blocks[i]!;
		const fenceDiag = buildFenceInfoDiagnostic(block);
		if (fenceDiag !== null) {
			const frozenDiags = Object.freeze([fenceDiag]);
			renderedBlocks.push(formatTemplateDiagnosticsMarkdown(block.source, frozenDiags));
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
				blockIndex: i,
				resolvedConfig: session.resolvedConfig,
				configDir: plugin.app.vault.configDir,
				rhizomeFolder: plugin.settings.rhizomeFolder,
				hostPinned: block.fromPath !== null,
				...(plugin.iconAdapter !== undefined ? { iconPort: plugin.iconAdapter } : {}),
				contentPort: createObsidianContentPort(plugin, session.resolvedConfig),
			},
		});

		renderedBlocks.push(res.markdown);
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

	const joinedMarkdown = renderedBlocks.join('\n\n');
	editor.replaceSelection(joinedMarkdown);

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
			void executeCreateNoteFromTemplate(plugin, chosen.file);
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
