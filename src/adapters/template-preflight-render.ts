import type { TFile } from 'obsidian';
import type { NormalizedDocument } from '@core/search';
import {
	type HeadingContextState,
	type ParsedRhizomeTemplate,
	type RenderBudgetKind,
	renderPreparsedRhizomeTemplate,
	type TargetPathClaimRegistry,
	type TemplateInputState,
	type TemplatePlatformFlags,
	type TemplateRenderResult,
	type TemplateTrigger,
	type TopLevelRhizomeBlock,
	type VaultQueryMatch,
} from '@core/templates';
import type { ContentPort } from '@ports/content-port';
import type RhizomePlugin from '../main';
import { collectParsedTemplateImportSegments } from './export-consumer-helpers';
import type { TemplatePreflightOptions, TemplatePreflightSessionInput } from './template-preflight';
import { resolveVaultHostMatch } from './template-session';

export interface RenderPreflightBlockParams {
	readonly plugin: RhizomePlugin;
	readonly templateFile: TFile;
	readonly session: TemplatePreflightSessionInput;
	readonly options: TemplatePreflightOptions;
	readonly claimRegistry: TargetPathClaimRegistry;
	readonly inputState: TemplateInputState;
	readonly contentPort: ContentPort;
	readonly platformFlags: Partial<TemplatePlatformFlags>;
	readonly renderBudget: RenderBudgetKind;
	readonly blockIndex: number;
	readonly block: TopLevelRhizomeBlock;
	readonly parsed: ParsedRhizomeTemplate;
	readonly hasPriorErrors: boolean;
	readonly createdNotes: readonly VaultQueryMatch[];
	readonly trigger?: TemplateTrigger | undefined;
	readonly sourcePath?: string | undefined;
	readonly headingLevel?: number | undefined;
	readonly enableTargetStaging?: boolean | undefined;
	readonly lockTargetPath?: boolean | undefined;
	readonly activeBaseDoc?: NormalizedDocument | null | undefined;
	readonly selections?: readonly string[] | undefined;
	readonly selection?: string | undefined;
	readonly clipboard?: string | undefined;
	readonly initialTargetPath?: string | undefined;
	readonly headingState?: HeadingContextState | undefined;
	readonly initialFrontmatter?: Readonly<Record<string, unknown>> | undefined;
	readonly hasInitialFrontmatterMutations?: boolean | undefined;
	readonly resolveTargetDocument?:
		((targetPath: string) => Promise<NormalizedDocument | null>) | undefined;
}

/** Shared single-block renderer used by both `CreateBlock`/preview and concatenated `InsertBlock` preflight loops. */
export async function renderPreflightTemplateBlock(
	params: RenderPreflightBlockParams,
): Promise<TemplateRenderResult> {
	const { plugin, session, options, block, parsed } = params;
	const effectiveTrigger: TemplateTrigger = params.trigger ?? 'newNote';
	const effectiveSourcePath = params.sourcePath ?? params.templateFile.path;
	const needsResolveHost =
		block.fromPath !== null ||
		(effectiveTrigger === 'atCursor' &&
			params.enableTargetStaging !== true &&
			params.activeBaseDoc == null);
	const importSegs = collectParsedTemplateImportSegments(block.source, parsed);
	if (importSegs.length > 0) {
		await plugin.exportValueCache?.ensureForImportSegments(importSegs, session.referenceTimeMs);
	}
	const importSnapshot =
		importSegs.length > 0 ? plugin.exportValueCache?.buildTemplateImportSnapshot() : undefined;
	return renderPreparsedRhizomeTemplate(block.source, parsed, {
		folders: session.folderConfig,
		fromPath: block.fromPath,
		readTemplateFile: (relPath) => session.readPartialOrLayoutFile(relPath),
		...(needsResolveHost
			? {
					resolveHost: (sp) => resolveVaultHostMatch(plugin, session.resolvedConfig, sp),
				}
			: {}),
		runQueries: (qMap, lazyOpts) =>
			plugin.query(qMap, {
				timeZone: session.timeZone,
				referenceTimeMs: session.referenceTimeMs,
				...(effectiveTrigger === 'atCursor' &&
				params.enableTargetStaging !== true &&
				effectiveSourcePath.length > 0
					? { sourcePath: effectiveSourcePath }
					: {}),
				...(block.fromPath !== null ? { pinnedFromPath: block.fromPath } : {}),
				...(lazyOpts?.hostDoc !== undefined ? { hostDoc: lazyOpts.hostDoc } : {}),
				...(lazyOpts?.priorQueryPaths !== undefined
					? { priorQueryPaths: lazyOpts.priorQueryPaths }
					: {}),
			}),
		runtimeContext: {
			sourcePath: effectiveSourcePath,
			referenceTimeMs: session.referenceTimeMs,
			timeZone: session.timeZone,
			vault: session.vaultName,
			language: session.language,
			platform: params.platformFlags,
			headingLevel: params.headingLevel ?? 0,
			...(params.headingState !== undefined ? { headingState: params.headingState } : {}),
			...(params.initialFrontmatter !== undefined
				? { initialFrontmatter: params.initialFrontmatter }
				: {}),
			...(params.hasInitialFrontmatterMutations !== undefined
				? { hasInitialFrontmatterMutations: params.hasInitialFrontmatterMutations }
				: {}),
			trigger: effectiveTrigger,
			isReactive: false,
			previewMode: options.mode === 'preview',
			renderBudget: params.renderBudget,
			tabMode: block.tabMode,
			template: session.templateMeta,
			activeNote: session.activeNote,
			...(params.activeBaseDoc !== undefined ? { activeBaseDoc: params.activeBaseDoc } : {}),
			createdNotes: params.createdNotes,
			...(params.selections !== undefined ? { selections: params.selections } : {}),
			...(params.selection !== undefined ? { selection: params.selection } : {}),
			...(params.clipboard !== undefined ? { clipboard: params.clipboard } : {}),
			...(params.enableTargetStaging !== undefined
				? { enableTargetStaging: params.enableTargetStaging }
				: {}),
			...(params.lockTargetPath !== undefined
				? { lockTargetPath: params.lockTargetPath }
				: {}),
			...(params.initialTargetPath !== undefined
				? { initialTargetPath: params.initialTargetPath }
				: {}),
			blockIndex: params.blockIndex,
			claimRegistry: params.claimRegistry,
			resolvedConfig: session.resolvedConfig,
			...(importSnapshot !== undefined ? { importSnapshot } : {}),
			resolveLinkPath: (rawTarget, linkSourcePath) =>
				plugin.app.metadataCache.getFirstLinkpathDest?.(rawTarget, linkSourcePath)?.path ??
				null,
			configDir: plugin.app.vault.configDir,
			rhizomeFolder: plugin.settings.rhizomeFolder,
			hostPinned: block.fromPath !== null,
			...(plugin.iconAdapter !== undefined ? { iconPort: plugin.iconAdapter } : {}),
			...(plugin.loggerAdapter !== undefined ? { logger: plugin.loggerAdapter } : {}),
			taskBlockIndex: plugin.taskBlockIndex,
			resolveTreeOrderRank: (p) => plugin.treeOrderIndex?.getRank(p) ?? null,
			isTreeOrderActive: plugin.treeOrderIndex?.isActive ?? false,
			...(options.inputPort !== undefined && !params.hasPriorErrors
				? { inputPort: options.inputPort }
				: {}),
			inputState: params.inputState,
			contentPort: params.contentPort,
			...(params.resolveTargetDocument !== undefined
				? { resolveTargetDocument: params.resolveTargetDocument }
				: {}),
		},
	});
}
