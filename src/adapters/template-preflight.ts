import { normalizePath, type TFile } from 'obsidian';
import {
	EMPTY_FROZEN_ARRAY,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';
import {
	type InteractiveInputPort,
	type ParsedRhizomeTemplate,
	parsedTemplateHasTargetTag,
	parseRhizomeTemplatePass1Async,
	type RenderBudgetKind,
	renderPreparsedRhizomeTemplate,
	TargetPathClaimRegistry,
	type TemplateDiagnostic,
	type TemplateFolderConfig,
	TemplateInputState,
	type TemplateMetadataObject,
	type TopLevelRhizomeBlock,
	type VaultQueryMatch,
} from '@core/templates';
import type RhizomePlugin from '../main';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import { resolveObsidianPlatformFlags } from './codeblock-lifecycle';
import { createObsidianContentPort } from './obsidian-content-adapter';
import type { StagedTargetNote } from './template-create-committer';
import type { StagedPreviewCreateBlock } from './template-preview-input-store';
import { resolveVaultHostMatch } from './template-session';
import {
	type LoadedDiskTargetNote,
	loadExistingDiskTargetNote,
	lookupTargetMarkdownFile,
} from './template-target-resolver';
import { stageRenderedTargetBlock } from './template-target-staging';
import {
	createVaultDirectoryChildrenLookup,
	createVaultTargetPathInspector,
} from './vault-target-tree';

export interface TemplatePreflightSessionInput {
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

export interface TemplatePreflightOptions {
	readonly mode: 'create' | 'preview';
	readonly renderBudget?: RenderBudgetKind | undefined;
	readonly cachedReadOnly?: boolean | undefined;
	readonly inputPort?: InteractiveInputPort | undefined;
	readonly inputState?: TemplateInputState | undefined;
}

export interface TemplatePreflightOutcome {
	readonly ok: boolean;
	readonly cancelled: boolean;
	readonly claimRegistry: TargetPathClaimRegistry;
	readonly inputState: TemplateInputState;
	readonly stagedOrder: readonly StagedTargetNote[];
	readonly stagedPreviewBlocks: readonly StagedPreviewCreateBlock[];
	readonly finalCreated: readonly VaultQueryMatch[];
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

/**
 * Shared in-memory multi-block preflight engine backing `NewNoteFromTemplate` (`mode: 'create'`)
 * and `CollectTemplateInputs` (`mode: 'preview'`). Performs zero vault or editor mutations.
 */
export async function runTemplateMultiBlockPreflight(
	plugin: RhizomePlugin,
	templateFile: TFile,
	session: TemplatePreflightSessionInput,
	options: TemplatePreflightOptions,
): Promise<TemplatePreflightOutcome> {
	const claimRegistry = new TargetPathClaimRegistry(
		createVaultDirectoryChildrenLookup(plugin.app),
		{ inspectVaultPath: createVaultTargetPathInspector(plugin.app) },
	);
	const inputState = options.inputState ?? new TemplateInputState();
	const errorGroups: TemplateBlockErrorGroup[] = [];
	const parsedEntries: Array<{
		readonly blockIndex: number;
		readonly block: TopLevelRhizomeBlock;
		readonly parsed: ParsedRhizomeTemplate | null;
		readonly isCreateBlock: boolean;
	}> = [];

	const pushErrorGroup = (
		i: number,
		block: TopLevelRhizomeBlock,
		diagnostics: readonly TemplateDiagnostic[],
		fileLineOffsets?: ReadonlyMap<string, number>,
	): void => {
		errorGroups.push({
			blockIndex: i,
			blockCount: session.blocks.length,
			fenceStartLine: block.fenceStartLine,
			bodyStartLine: block.bodyStartLine,
			source: block.source,
			diagnostics,
			fileLineOffsets,
		});
	};

	for (let i = 0; i < session.blocks.length; i++) {
		const block = session.blocks[i]!;
		const fenceDiag = session.buildFenceInfoDiagnostic(block);
		if (fenceDiag !== null) {
			pushErrorGroup(i, block, Object.freeze([fenceDiag]));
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
			pushErrorGroup(
				i,
				block,
				Object.freeze([...parsed.env.diagnostics]),
				parsed.env.fileLineOffsets,
			);
			parsedEntries.push({ blockIndex: i, block, parsed: null, isCreateBlock });
			continue;
		}
		parsedEntries.push({ blockIndex: i, block, parsed, isCreateBlock });
	}

	if (errorGroups.length > 0) {
		return {
			ok: false,
			cancelled: false,
			claimRegistry,
			inputState,
			stagedOrder: EMPTY_FROZEN_ARRAY,
			stagedPreviewBlocks: EMPTY_FROZEN_ARRAY,
			finalCreated: EMPTY_FROZEN_ARRAY,
			errorGroups,
		};
	}

	const hasAnyCreateBlock = parsedEntries.some((e) => e.isCreateBlock);
	const executeAllBlocks = options.mode === 'preview';
	const stagedByLower = new Map<string, StagedTargetNote>();
	const stagedOrder: StagedTargetNote[] = [];
	const stagedPreviewBlocks: StagedPreviewCreateBlock[] = [];
	const createdNotesByLower = new Map<string, VaultQueryMatch>();
	const createdLowerKeys: string[] = [];
	const diskCache = new Map<string, LoadedDiskTargetNote | null>();
	const resolveLinkPath: ResolveLinkPathFn = (rawTarget, linkSourcePath) =>
		plugin.app.metadataCache.getFirstLinkpathDest?.(rawTarget, linkSourcePath)?.path ?? null;

	const diskLookupOpts = {
		throwOnObstructingFolder: true,
		...(options.cachedReadOnly ? { cachedReadOnly: true } : {}),
	};
	const getDiskNote = async (targetPath: string): Promise<LoadedDiskTargetNote | null> => {
		const key = normalizePath(targetPath).toLowerCase();
		if (diskCache.has(key)) {
			const cached = diskCache.get(key) ?? null;
			if (cached === null) lookupTargetMarkdownFile(plugin.app, targetPath, diskLookupOpts);
			return cached;
		}
		const loaded = await loadExistingDiskTargetNote(
			plugin,
			session.resolvedConfig,
			targetPath,
			diskLookupOpts,
		);
		diskCache.set(key, loaded);
		return loaded;
	};

	const contentPort = createObsidianContentPort(plugin, session.resolvedConfig);
	let activeStepCounter = 0;

	for (const entry of parsedEntries) {
		if (
			entry.parsed === null ||
			(!executeAllBlocks && hasAnyCreateBlock && !entry.isCreateBlock)
		) {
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
			...(block.fromPath !== null
				? {
						resolveHost: (sp) =>
							resolveVaultHostMatch(plugin, session.resolvedConfig, sp),
					}
				: {}),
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
				...(options.renderBudget !== undefined
					? { renderBudget: options.renderBudget }
					: {}),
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
				...(options.inputPort !== undefined && errorGroups.length === 0
					? { inputPort: options.inputPort }
					: {}),
				inputState,
				contentPort,
				resolveTargetDocument: async (targetPath) => {
					const staged = stagedByLower.get(normalizePath(targetPath).toLowerCase());
					if (staged !== undefined) return staged.normalizedDoc;
					return (await getDiskNote(targetPath))?.doc ?? null;
				},
			},
		});

		if (res.cancelled === true) {
			claimRegistry.release(i);
			return {
				ok: false,
				cancelled: true,
				claimRegistry,
				inputState,
				stagedOrder: EMPTY_FROZEN_ARRAY,
				stagedPreviewBlocks: EMPTY_FROZEN_ARRAY,
				finalCreated: EMPTY_FROZEN_ARRAY,
				errorGroups: EMPTY_FROZEN_ARRAY,
			};
		}

		if (!res.ok) {
			claimRegistry.release(i);
			pushErrorGroup(i, block, res.diagnostics, parsed.env.fileLineOffsets);
			continue;
		}

		if (options.mode === 'preview' && !entry.isCreateBlock) {
			claimRegistry.release(i);
			continue;
		}
		if (entry.isCreateBlock && (!res.targetReached || res.targetSkipped === true)) {
			claimRegistry.release(i);
			continue;
		}

		const stagedRes = await stageRenderedTargetBlock({
			blockIndex: i,
			res,
			referenceTimeMs: session.referenceTimeMs,
			resolvedConfig: session.resolvedConfig,
			resolveLinkPath,
			stagedByLower,
			stagedOrder,
			getDiskNote,
			nextActiveOrder: () => ++activeStepCounter,
		});
		createdNotesByLower.set(stagedRes.lowerPath, stagedRes.match);
		if (stagedRes.isNewKey) createdLowerKeys.push(stagedRes.lowerPath);
		stagedPreviewBlocks.push({ fenceStartLine: block.fenceStartLine, match: stagedRes.match });
	}

	const finalCreated: readonly VaultQueryMatch[] =
		createdLowerKeys.length === 0
			? EMPTY_FROZEN_ARRAY
			: Object.freeze(createdLowerKeys.map((k) => createdNotesByLower.get(k)!));

	return {
		ok: errorGroups.length === 0,
		cancelled: false,
		claimRegistry,
		inputState,
		stagedOrder,
		stagedPreviewBlocks,
		finalCreated,
		errorGroups,
	};
}
