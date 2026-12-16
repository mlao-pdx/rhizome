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
	type TopLevelRhizomeBlock,
	type VaultQueryMatch,
} from '@core/templates';
import type { ContentPort } from '@ports/content-port';
import type RhizomePlugin from '../main';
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
	return renderPreparsedRhizomeTemplate(block.source, parsed, {
		folders: session.folderConfig,
		fromPath: block.fromPath,
		readTemplateFile: (relPath) => session.readPartialOrLayoutFile(relPath),
		...(block.fromPath !== null
			? {
					resolveHost: (sp) => resolveVaultHostMatch(plugin, session.resolvedConfig, sp),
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
			sourcePath: params.templateFile.path,
			referenceTimeMs: session.referenceTimeMs,
			timeZone: session.timeZone,
			vault: session.vaultName,
			language: session.language,
			platform: params.platformFlags,
			headingLevel: 0,
			...(params.headingState !== undefined ? { headingState: params.headingState } : {}),
			...(params.initialFrontmatter !== undefined
				? { initialFrontmatter: params.initialFrontmatter }
				: {}),
			...(params.hasInitialFrontmatterMutations !== undefined
				? { hasInitialFrontmatterMutations: params.hasInitialFrontmatterMutations }
				: {}),
			trigger: 'newNote',
			isReactive: false,
			renderBudget: params.renderBudget,
			tabMode: block.tabMode,
			template: session.templateMeta,
			activeNote: session.activeNote,
			createdNotes: params.createdNotes,
			...(params.initialTargetPath !== undefined
				? { initialTargetPath: params.initialTargetPath }
				: {}),
			blockIndex: params.blockIndex,
			claimRegistry: params.claimRegistry,
			resolvedConfig: session.resolvedConfig,
			configDir: plugin.app.vault.configDir,
			rhizomeFolder: plugin.settings.rhizomeFolder,
			hostPinned: block.fromPath !== null,
			...(plugin.iconAdapter !== undefined ? { iconPort: plugin.iconAdapter } : {}),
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
