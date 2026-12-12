import { normalizePath, type TFile } from 'obsidian';
import {
	EMPTY_FROZEN_ARRAY,
	type NormalizedDocument,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';
import {
	applyPositionMarkerEditsToExistingNote,
	buildStagedNormalizedDocument,
	DEFAULT_TARGET_MODE,
	finalizeCreatedNoteWithPositionMarkersDetailed,
	mergeEditStepBodyCursors,
	mergeFrontmatterOnlyFromDocument,
	normalizeCreatedNoteBodyCursors,
	parsedTemplateHasTargetTag,
	parseRhizomeTemplatePass1Async,
	renderPreparsedRhizomeTemplate,
	TargetPathClaimRegistry,
	type NormalizedTargetMode,
	type ParsedRhizomeTemplate,
	type TemplateDiagnostic,
	type TemplateFolderConfig,
	type TemplateMetadataObject,
	type TopLevelRhizomeBlock,
	type VaultQueryMatch,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { type TemplateBlockErrorGroup, TemplateErrorModal } from '../ui/template-error-modal';
import { resolveObsidianPlatformFlags } from './codeblock-lifecycle';
import { markSensitive } from './logger-format';
import { createObsidianContentPort } from './obsidian-content-adapter';
import {
	commitStagedTargetNotes,
	type CreateRunnerOutcome,
	type StagedTargetNote,
} from './template-create-committer';
import { createVaultDirectoryChildrenLookup } from './template-folder-ladder';
import {
	loadExistingDiskTargetNote,
	lookupTargetMarkdownFile,
	mergeTargetTabModes,
	type LoadedDiskTargetNote,
} from './template-target-resolver';
import { resolveHostDocument, toVaultQueryMatch } from './vault-query-runner';

export interface CreateRunnerSessionInput {
	readonly referenceTimeMs: number;
	readonly timeZone: string;
	readonly vaultName: string;
	readonly language: string;
	readonly folderConfig: TemplateFolderConfig;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly blocks: readonly TopLevelRhizomeBlock[];
	readonly templateMeta: TemplateMetadataObject;
	readonly activeNote: VaultQueryMatch | null;
	readPartialOrLayoutFile(relPath: string): Promise<string | null>;
	buildFenceInfoDiagnostic(block: TopLevelRhizomeBlock): TemplateDiagnostic | null;
}

function buildMergedFrontmatterForDoc(
	existingDiskDoc: NormalizedDocument | null,
	stagedFrontmatter: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	const merged: Record<string, unknown> = {};
	if (existingDiskDoc !== null) {
		mergeFrontmatterOnlyFromDocument(merged, new Set(), existingDiskDoc);
	}
	for (const [k, v] of Object.entries(stagedFrontmatter)) {
		merged[k] = v;
	}
	return merged;
}

/**
 * Preflights all `CreateBlocks` (or promoted `InsertBlocks` when zero `CreateBlocks` exist)
 * in memory with multi-block `TargetNote` staging, aborts all-or-nothing on error, and delegates
 * atomic commits to {@link commitStagedTargetNotes}.
 */
export async function runCreateNoteFromTemplateSession(
	plugin: RhizomePlugin,
	templateFile: TFile,
	session: CreateRunnerSessionInput,
): Promise<CreateRunnerOutcome> {
	const claimRegistry = new TargetPathClaimRegistry(
		createVaultDirectoryChildrenLookup(plugin.app),
	);
	const errorGroups: TemplateBlockErrorGroup[] = [];
	const parsedEntries: Array<{
		readonly blockIndex: number;
		readonly block: TopLevelRhizomeBlock;
		readonly parsed: ParsedRhizomeTemplate | null;
		readonly isCreateBlock: boolean;
	}> = [];

	for (let i = 0; i < session.blocks.length; i++) {
		const block = session.blocks[i]!;
		const fenceDiag = session.buildFenceInfoDiagnostic(block);
		if (fenceDiag !== null) {
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: Object.freeze([fenceDiag]),
			});
			parsedEntries.push({ blockIndex: i, block, parsed: null, isCreateBlock: false });
			continue;
		}
		const parsed = await parseRhizomeTemplatePass1Async(
			block.source,
			session.folderConfig,
			(relPath) => session.readPartialOrLayoutFile(relPath),
			block.fromPath !== null ? { fromPath: block.fromPath } : undefined,
		);
		const isCreateBlock = parsedTemplateHasTargetTag(parsed);
		if (
			parsed.templates === null ||
			parsed.env.diagnostics.some((d) => d.severity === 'error')
		) {
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: Object.freeze([...parsed.env.diagnostics]),
			});
			parsedEntries.push({ blockIndex: i, block, parsed: null, isCreateBlock });
			continue;
		}
		parsedEntries.push({ blockIndex: i, block, parsed, isCreateBlock });
	}

	const hasAnyCreateBlock = parsedEntries.some((e) => e.isCreateBlock);
	const stagedByLower = new Map<string, StagedTargetNote>();
	const stagedOrder: StagedTargetNote[] = [];
	const createdNotesByLower = new Map<string, VaultQueryMatch>();
	const createdLowerKeys: string[] = [];
	const diskCache = new Map<string, LoadedDiskTargetNote | null>();
	const resolveLinkPath: ResolveLinkPathFn = (rawTarget, linkSourcePath) =>
		plugin.app.metadataCache.getFirstLinkpathDest?.(rawTarget, linkSourcePath)?.path ?? null;

	const getDiskNote = async (targetPath: string): Promise<LoadedDiskTargetNote | null> => {
		const key = normalizePath(targetPath).toLowerCase();
		if (diskCache.has(key)) {
			const cached = diskCache.get(key) ?? null;
			if (cached === null) {
				lookupTargetMarkdownFile(plugin.app, targetPath, {
					throwOnObstructingFolder: true,
				});
			}
			return cached;
		}
		const loaded = await loadExistingDiskTargetNote(
			plugin,
			session.resolvedConfig,
			targetPath,
			{
				throwOnObstructingFolder: true,
			},
		);
		diskCache.set(key, loaded);
		return loaded;
	};

	const resolveVaultHostMatch = async (sourcePath: string): Promise<object | null> => {
		if (sourcePath.length === 0) return null;
		if (plugin.backlinkIndex && !plugin.backlinkIndex.isBuilt) plugin.backlinkIndex.reconcile();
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

	const contentPort = createObsidianContentPort(plugin, session.resolvedConfig);
	let activeStepCounter = 0;

	for (const entry of parsedEntries) {
		if (entry.parsed === null || (hasAnyCreateBlock && !entry.isCreateBlock)) {
			continue;
		}
		const { blockIndex: i, block, parsed } = entry;
		const createdSnapshot: readonly VaultQueryMatch[] =
			createdLowerKeys.length === 0
				? EMPTY_FROZEN_ARRAY
				: Object.freeze(createdLowerKeys.map((k) => createdNotesByLower.get(k)!));
		const res = await renderPreparsedRhizomeTemplate(block.source, parsed, {
			folders: session.folderConfig,
			fromPath: block.fromPath,
			readTemplateFile: (relPath) => session.readPartialOrLayoutFile(relPath),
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
				activeNote: session.activeNote,
				createdNotes: createdSnapshot,
				blockIndex: i,
				claimRegistry,
				resolvedConfig: session.resolvedConfig,
				configDir: plugin.app.vault.configDir,
				rhizomeFolder: plugin.settings.rhizomeFolder,
				hostPinned: block.fromPath !== null,
				...(plugin.iconAdapter !== undefined ? { iconPort: plugin.iconAdapter } : {}),
				contentPort,
				resolveTargetDocument: async (targetPath) => {
					const staged = stagedByLower.get(normalizePath(targetPath).toLowerCase());
					if (staged !== undefined) return staged.normalizedDoc;
					return (await getDiskNote(targetPath))?.doc ?? null;
				},
			},
		});

		if (!res.ok) {
			claimRegistry.release(i);
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: res.diagnostics,
			});
			continue;
		}

		if (entry.isCreateBlock && (!res.targetReached || res.targetSkipped === true)) {
			claimRegistry.release(i);
			continue;
		}

		const mode: NormalizedTargetMode = res.targetMode ?? DEFAULT_TARGET_MODE;
		const markers = res.targetMarkers ?? null;
		const targetPath = res.targetPath ?? 'untitled.md';
		const lowerPath = normalizePath(targetPath).toLowerCase();
		const tabMode = res.tabMode ?? 'background';
		const blockFm = res.frontmatter ?? Object.freeze({});
		const blockHasFm = res.hasFrontmatterMutations === true;
		const blockCursors = res.cursorSelections ?? EMPTY_FROZEN_ARRAY;
		const activeOrd = tabMode === 'active' ? ++activeStepCounter : -1;

		const prior = stagedByLower.get(lowerPath);
		if (prior !== undefined) {
			const preEditMarkdown = prior.markdown;
			const editRes = applyPositionMarkerEditsToExistingNote(
				preEditMarkdown,
				res.markdown,
				mode,
				markers,
			);
			const nextCursorState = mergeEditStepBodyCursors(
				preEditMarkdown,
				prior.bodyCursorSelections,
				prior.defaultCaretBodyOffset,
				editRes,
				blockCursors,
			);
			prior.markdown = editRes.markdown;
			prior.bodyCursorSelections = nextCursorState.bodyCursorSelections;
			prior.defaultCaretBodyOffset = nextCursorState.defaultCaretBodyOffset;
			prior.editSteps.push({
				rendered: res.markdown,
				mode,
				markers,
				rawCursors: blockCursors,
			});
			if (blockHasFm) {
				for (const [k, v] of Object.entries(blockFm)) prior.frontmatter[k] = v;
				prior.hasFrontmatterMutations = true;
			}
			prior.tabMode = mergeTargetTabModes(prior.tabMode, tabMode);
			if (activeOrd > prior.lastActiveOrder) prior.lastActiveOrder = activeOrd;
			prior.normalizedDoc = buildStagedNormalizedDocument({
				targetPath: prior.targetPath,
				markdown: prior.markdown,
				frontmatter: buildMergedFrontmatterForDoc(prior.existingDiskDoc, prior.frontmatter),
				referenceTimeMs: session.referenceTimeMs,
				resolvedConfig: session.resolvedConfig,
				existingDoc: prior.existingDiskDoc,
				resolveLinkPath,
			});
			createdNotesByLower.set(lowerPath, toVaultQueryMatch(prior.normalizedDoc));
			continue;
		}

		const diskNote = mode.kind === 'edit' ? await getDiskNote(targetPath) : null;
		const stagedFm: Record<string, unknown> = blockHasFm ? { ...blockFm } : {};
		const existedOnDisk = diskNote !== null;
		const effectivePath = diskNote ? diskNote.file.path : targetPath;
		let nextMarkdown: string;
		let initialCursors: {
			readonly bodyCursorSelections: typeof blockCursors;
			readonly defaultCaretBodyOffset: number;
		};
		if (diskNote !== null) {
			const editRes = applyPositionMarkerEditsToExistingNote(
				diskNote.text,
				res.markdown,
				mode,
				markers,
			);
			nextMarkdown = editRes.markdown;
			initialCursors = mergeEditStepBodyCursors(
				diskNote.text,
				EMPTY_FROZEN_ARRAY,
				null,
				editRes,
				blockCursors,
			);
		} else {
			const finalized = finalizeCreatedNoteWithPositionMarkersDetailed(
				res.markdown,
				mode,
				markers,
			);
			nextMarkdown = finalized.markdown;
			initialCursors = normalizeCreatedNoteBodyCursors(
				finalized.markdown,
				finalized.prefixLength,
				blockCursors,
			);
		}

		const staged: StagedTargetNote = {
			targetPath: effectivePath,
			existedOnDisk,
			existingFile: diskNote?.file ?? null,
			existingDiskDoc: diskNote?.doc ?? null,
			initialModeKind: existedOnDisk ? 'edit' : mode.kind,
			firstBlockIndex: i,
			markdown: nextMarkdown,
			editSteps:
				existedOnDisk || mode.kind === 'edit'
					? [{ rendered: res.markdown, mode, markers, rawCursors: blockCursors }]
					: [],
			frontmatter: stagedFm,
			hasFrontmatterMutations: blockHasFm,
			tabMode,
			lastActiveOrder: activeOrd,
			bodyCursorSelections: initialCursors.bodyCursorSelections,
			defaultCaretBodyOffset: initialCursors.defaultCaretBodyOffset,
			normalizedDoc: buildStagedNormalizedDocument({
				targetPath: effectivePath,
				markdown: nextMarkdown,
				frontmatter: buildMergedFrontmatterForDoc(diskNote?.doc ?? null, stagedFm),
				referenceTimeMs: session.referenceTimeMs,
				resolvedConfig: session.resolvedConfig,
				existingDoc: diskNote?.doc ?? null,
				resolveLinkPath,
			}),
		};
		stagedByLower.set(lowerPath, staged);
		stagedOrder.push(staged);
		createdNotesByLower.set(lowerPath, toVaultQueryMatch(staged.normalizedDoc));
		createdLowerKeys.push(lowerPath);
	}

	if (errorGroups.length > 0) {
		plugin.loggerAdapter?.log(
			'warn',
			`Aborted new-note template execution due to preflight errors: ${markSensitive(templateFile.path)}`,
			{ source: 'template.run', trigger: 'newNote', errorBlocks: errorGroups.length },
		);
		new TemplateErrorModal(plugin.app, {
			title: 'Cannot create note from template',
			templateFile,
			errorGroups,
		}).open();
		return { ok: false, createdFiles: [], errorGroups };
	}

	return commitStagedTargetNotes(plugin, templateFile, claimRegistry, stagedOrder);
}
