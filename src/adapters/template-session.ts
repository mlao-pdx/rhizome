import {
	type App,
	type Editor,
	getLanguage,
	MarkdownView,
	normalizePath,
	Notice,
	type TFile,
} from 'obsidian';
import { EMPTY_PROSE_HIERARCHY_STATS } from '@core/scanner';
import {
	EMPTY_FROZEN_ARRAY,
	hasRhizomeDoNotIndexFlag,
	type ResolvedEngineConfig,
} from '@core/search';
import {
	extractSinglePartialOrLayoutBlock,
	extractTopLevelRhizomeBlocks,
	isPathInPartialsOrLayoutsFolder,
	type InteractiveInputPort,
	type TemplateDiagnostic,
	type TemplateFolderConfig,
	type TemplateMetadataObject,
	type TopLevelRhizomeBlock,
	type VaultQueryMatch,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { ObsidianInteractiveInputAdapter } from '../ui/obsidian-interactive-input-adapter';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import type { DevTrackedCycle } from './dev-quiescence';
import { markSensitive } from './logger-format';
import { resolveTriggerActiveNote } from './template-cursor-selections';
import { buildTemplateMetadataSnapshot } from './template-folder-ladder';
import { captureEditorSelections } from './template-editor-selections';
import { findOpenMarkdownLeafForPath } from './template-target-resolver';
import { VaultPropertyTypeStore } from './vault-property-type-store';
import {
	resolveDefaultTimeZone,
	resolveHostDocument,
	toVaultQueryMatch,
} from './vault-query-runner';

export interface PreparedTemplateSession {
	readonly referenceTimeMs: number;
	readonly timeZone: string;
	readonly vaultName: string;
	readonly language: string;
	readonly folderConfig: TemplateFolderConfig;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly blocks: readonly TopLevelRhizomeBlock[];
	readonly templateMeta: TemplateMetadataObject;
	readonly activeNote: VaultQueryMatch | null;
	readonly selections: readonly string[];
	readonly selection: string;
}

export type PrepareTemplateSessionOutcome =
	| { readonly kind: 'ready'; readonly session: PreparedTemplateSession }
	| { readonly kind: 'aborted' }
	| {
			readonly kind: 'validationFailed';
			readonly errorGroups: readonly TemplateBlockErrorGroup[];
	  };

export interface PrepareTemplateSessionOptions {
	readonly activeFileOverride?: TFile | null | undefined;
	readonly flushOpenEditors?: boolean | undefined;
	readonly validatePartialOrLayoutSingleBlock?: boolean | undefined;
}

import { resolveSafeVaultRelativePath } from './vault-target-tree';

export function isDoNotIndexFile(app: App, file: TFile): boolean {
	const cache = app.metadataCache.getFileCache(file);
	return hasRhizomeDoNotIndexFlag(cache?.frontmatter);
}

export async function readPartialOrLayoutFile(
	app: App,
	vaultRelativePath: string,
): Promise<string | null> {
	const normalized = resolveSafeVaultRelativePath(app.vault.configDir, vaultRelativePath);
	if (normalized === null) return null;
	const matchedFile = app.vault.getFileByPath(normalized);
	if (matchedFile) {
		if (isDoNotIndexFile(app, matchedFile)) {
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

export function buildFenceInfoDiagnostic(block: TopLevelRhizomeBlock): TemplateDiagnostic | null {
	if (!block.fenceInfoError) return null;
	return Object.freeze({
		code: 'TEMPLATE_SYNTAX_ERROR',
		severity: 'error',
		issue: block.fenceInfoError.issue,
		hint: block.fenceInfoError.hint,
		span: null,
		file: null,
	});
}

export function createSessionInputPort(
	plugin: RhizomePlugin,
	devCycle: DevTrackedCycle | null,
): InteractiveInputPort {
	const signal = plugin.unloadSignal ?? undefined;
	return new ObsidianInteractiveInputAdapter(plugin.app, {
		...(devCycle ? { wrapModalWait: (fn) => devCycle.awaitUserModal(fn) } : {}),
		...(signal ? { signal } : {}),
	});
}

export function resolveVaultHostMatch(
	plugin: RhizomePlugin,
	resolvedConfig: ResolvedEngineConfig,
	sourcePath: string,
): object | null {
	if (sourcePath.length === 0) return null;
	if (plugin.backlinkIndex && !plugin.backlinkIndex.isBuilt) plugin.backlinkIndex.reconcile();
	const doc = resolveHostDocument(
		plugin.app,
		sourcePath,
		resolvedConfig,
		undefined,
		plugin.loggerAdapter,
		plugin.backlinkIndex?.snapshot(),
		(f) => plugin.isIgnoredNote(f),
		plugin.documentCache,
	);
	return doc
		? toVaultQueryMatch(
				doc,
				undefined,
				plugin.treeOrderIndex?.getRank(doc.file.path) ?? null,
				plugin.bodyScanCache?.getProseStats(doc.file.path) ?? EMPTY_PROSE_HIERARCHY_STATS,
				plugin.mentionIndex?.getMentionsForTarget(doc),
			)
		: null;
}

/** Flushes unsaved editor buffers (`view.save()`) across open Markdown leaves for `targetFile`. */
export async function flushOpenMarkdownViewsForFile(
	plugin: RhizomePlugin,
	targetFile: TFile,
): Promise<void> {
	const targetNorm = normalizePath(targetFile.path);
	const seenViews = new Set<unknown>();
	const maybeSaveView = async (view: unknown): Promise<void> => {
		if (!view || seenViews.has(view)) return;
		seenViews.add(view);
		const mdLike = view as {
			readonly file?: { readonly path?: unknown } | null;
			readonly save?: () => Promise<void>;
		};
		if (
			typeof mdLike.file?.path === 'string' &&
			normalizePath(mdLike.file.path) === targetNorm &&
			typeof mdLike.save === 'function'
		) {
			await mdLike.save();
		}
	};
	for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
		await maybeSaveView(leaf.view);
	}
	await maybeSaveView(plugin.app.workspace.getActiveViewOfType(MarkdownView));
}

export async function prepareTemplateSessionOutcome(
	plugin: RhizomePlugin,
	templateFile: TFile,
	options?: PrepareTemplateSessionOptions,
): Promise<PrepareTemplateSessionOutcome> {
	const referenceTimeMs = Date.now();
	const timeZone = resolveDefaultTimeZone();
	const activeFileAtTrigger =
		options?.activeFileOverride !== undefined
			? options.activeFileOverride
			: plugin.app.workspace.getActiveFile();

	if (options?.flushOpenEditors) {
		await flushOpenMarkdownViewsForFile(plugin, templateFile);
	}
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
			{ source: 'template.run', error: markSensitive(String(err)) },
		);
		new Notice(`Could not read template "${templateFile.path}".`);
		return { kind: 'aborted' };
	}

	const folderConfig: TemplateFolderConfig = {
		rhizomeFolder: plugin.settings.rhizomeFolder,
		configDir: plugin.app.vault.configDir,
	};

	let blocks: readonly TopLevelRhizomeBlock[];
	if (
		options?.validatePartialOrLayoutSingleBlock &&
		isPathInPartialsOrLayoutsFolder(templateFile.path, folderConfig)
	) {
		const extracted = extractSinglePartialOrLayoutBlock(templateText, {
			filepath: templateFile.path,
			folderConfig,
		});
		if (!extracted.ok) {
			const localDiag: TemplateDiagnostic = Object.freeze({
				...extracted.diagnostic,
				file: null,
			});
			return {
				kind: 'validationFailed',
				errorGroups: Object.freeze([
					{
						blockIndex: 0,
						blockCount: 1,
						fenceStartLine: localDiag.span?.startLine ?? 1,
						bodyStartLine: 1,
						source: templateText,
						diagnostics: Object.freeze([localDiag]),
					},
				]),
			};
		}
		blocks = Object.freeze([extracted.block]);
	} else {
		blocks = extractTopLevelRhizomeBlocks(templateText, {
			configDir: plugin.app.vault.configDir,
		});
		if (blocks.length === 0) {
			new Notice(
				`No top-level \`\`\`rhizome or \`\`\`rhizome-sample codeblocks found in "${templateFile.path}".`,
			);
			return { kind: 'aborted' };
		}
	}

	const typeStore =
		plugin.propertyTypeStore ?? new VaultPropertyTypeStore(plugin.app, plugin.loggerAdapter);
	await typeStore.ensureFresh();
	const resolvedConfig = typeStore.getEngineConfig(timeZone);
	const templateMeta = await buildTemplateMetadataSnapshot(
		plugin.app,
		templateFile,
		folderConfig,
		plugin.settings.newNoteDefaultFolderRung ?? 'notebookNavigator',
		resolvedConfig,
		{
			templateText,
			activeFileOverride: activeFileAtTrigger,
			fallbackFolder: plugin.settings.newNoteFallbackFolder ?? '',
		},
	);
	const vaultWithGetName = plugin.app.vault as { getName?: () => string };
	const vaultName =
		typeof vaultWithGetName.getName === 'function' ? vaultWithGetName.getName() : '';
	const language = typeof getLanguage === 'function' ? getLanguage() : 'en';
	const activeNote = await resolveTriggerActiveNote(plugin, resolvedConfig, activeFileAtTrigger);

	let selections: readonly string[] = EMPTY_FROZEN_ARRAY;
	if (activeFileAtTrigger && activeFileAtTrigger.extension.toLowerCase() === 'md') {
		const activeMdView = plugin.app.workspace.getActiveViewOfType(MarkdownView);
		const candidateView =
			activeMdView?.file?.path === activeFileAtTrigger.path
				? activeMdView
				: (findOpenMarkdownLeafForPath(plugin.app, activeFileAtTrigger.path)?.view as
						| {
								readonly file?: { readonly path?: string } | null;
								readonly editor?: Editor;
						  }
						| undefined);
		if (candidateView?.editor) {
			selections = Object.freeze(
				captureEditorSelections(candidateView.editor).map((s) => s.text),
			);
		}
	}
	const selection = selections[0] ?? '';

	return {
		kind: 'ready',
		session: {
			referenceTimeMs,
			timeZone,
			vaultName,
			language,
			folderConfig,
			resolvedConfig,
			blocks,
			templateMeta,
			activeNote,
			selections,
			selection,
		},
	};
}

export async function prepareTemplateSession(
	plugin: RhizomePlugin,
	templateFile: TFile,
	activeFileOverride?: TFile | null,
): Promise<PreparedTemplateSession | null> {
	const res = await prepareTemplateSessionOutcome(plugin, templateFile, { activeFileOverride });
	return res.kind === 'ready' ? res.session : null;
}
