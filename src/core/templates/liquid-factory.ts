import { Liquid, type Template } from 'liquidjs';
import { registerCalloutTag } from './callout-tag';
import { registerCursorTag } from './cursor-tag';
import { registerExportImportTags } from './export-import-tags';
import { registerFrontmatterTag } from './frontmatter-tag';
import { registerHeadingTag } from './heading-filter';
import { registerInteractiveTags } from './interactive-tags';
import { registerPayloadLiquidFilters } from './payload-filters';
import {
	type QueryTagBinding,
	type QueryTagEnvironment,
	type ReadonlyQueryTagEnvironment,
	registerQueryTag,
} from './query-tag';
import {
	installBoundedTemplateRenderer,
	TEMPLATE_MEMORY_LIMIT,
	TEMPLATE_RENDER_LIMIT_MS,
} from './render-limits';
import { registerRhizomeCoreTagsAndPurge } from './rhizome-core-tags';
import { registerRhizomeScriptTag } from './rhizome-tag';
import { registerTargetTag } from './target-tag';
import {
	createRhizomeLiquidOperators,
	installTemporalTokenizerExtensions,
	registerTemporalLiquidExtensions,
} from './temporal-drop';
import type { TemplateFolderConfig } from './types';
import { createVaultLiquidFs, resolveTemplateFolders } from './vault-liquid-fs';

/**
 * Immutable Pass-1 template artifact produced by `parseRhizomeTemplatePass1` or
 * `parseRhizomeTemplatePass1Async`, safe for concurrent Pass-2 renders via
 * `renderParsedRhizomeTemplate`.
 */
export interface ParsedRhizomeTemplate {
	readonly liquid: Liquid;
	readonly env: ReadonlyQueryTagEnvironment;
	readonly templates: Template[] | null;
}

export interface Pass1ParseOptions {
	readonly fromPath?: string | null | undefined;
	readonly sourcePath?: string | null | undefined;
	readonly folderConfig?: TemplateFolderConfig | undefined;
}

/**
 * Builds a configured, vault-scoped `Liquid` instance whose custom tags resolve their
 * per-parse `QueryTagBinding` through `getBinding`.
 */
function buildRhizomeLiquidInstance(
	getBinding: () => QueryTagBinding,
	fileSources: Map<string, string>,
	folders?: TemplateFolderConfig,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
	fileLineOffsets?: Map<string, number>,
): Liquid {
	installTemporalTokenizerExtensions();
	const resolvedFolders = resolveTemplateFolders(folders);
	const fs = createVaultLiquidFs(resolvedFolders, readTemplateFile, fileSources, fileLineOffsets);
	const liquid = new Liquid({
		fs,
		root: [resolvedFolders.templatesFolder],
		partials: [resolvedFolders.partialsFolder],
		layouts: [resolvedFolders.layoutsFolder],
		extname: '.md',
		cache: true,
		dynamicPartials: true,
		relativeReference: false,
		ownPropertyOnly: true,
		groupedExpressions: true,
		strictFilters: true,
		renderLimit: TEMPLATE_RENDER_LIMIT_MS,
		memoryLimit: TEMPLATE_MEMORY_LIMIT,
		operators: createRhizomeLiquidOperators(),
	});
	installBoundedTemplateRenderer(liquid);
	registerRhizomeCoreTagsAndPurge(liquid, getBinding);
	registerExportImportTags(liquid);
	registerRhizomeScriptTag(liquid);
	registerQueryTag(liquid, getBinding);
	registerHeadingTag(liquid, getBinding);
	registerCalloutTag(liquid, getBinding);
	registerCursorTag(liquid, getBinding);
	registerTargetTag(liquid, getBinding);
	registerFrontmatterTag(liquid, getBinding);
	registerInteractiveTags(liquid, getBinding);
	registerTemporalLiquidExtensions(liquid);
	registerPayloadLiquidFilters(liquid);
	return liquid;
}

/**
 * Creates a configured, vault-scoped `Liquid` instance with custom Rhizome tags registered and
 * partials/layouts locked down to the configured vault folders.
 */
export function createRhizomeLiquidInstance(
	env: QueryTagEnvironment,
	originalSource?: string,
	folders?: TemplateFolderConfig,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
	sourcePath?: string | null,
): Liquid {
	return buildRhizomeLiquidInstance(
		() => ({ env, originalSource, sourcePath, folders }),
		env.fileSources,
		folders,
		readTemplateFile,
		env.fileLineOffsets,
	);
}

const sharedAnalysisState: {
	liquid: Liquid | null;
	binding: QueryTagBinding | null;
	fileSources: Map<string, string> | null;
} = {
	liquid: null,
	binding: null,
	fileSources: null,
};

/**
 * Binds `env` + `source` for one synchronous editor-analyzer parse and returns the reusable
 * configured `Liquid` instance without rebuilding tags, filters, and operators per keystroke.
 */
export function acquireSharedAnalysisLiquid(
	env: QueryTagEnvironment,
	source: string,
	options?: Pass1ParseOptions,
): Liquid {
	sharedAnalysisState.binding = {
		env,
		originalSource: source,
		sourcePath: options?.sourcePath,
		folders: options?.folderConfig,
	};
	if (sharedAnalysisState.liquid === null) {
		const fileSources = new Map<string, string>();
		sharedAnalysisState.fileSources = fileSources;
		sharedAnalysisState.liquid = buildRhizomeLiquidInstance(() => {
			if (sharedAnalysisState.binding === null) {
				throw new Error('Analysis Liquid binding was not initialized.');
			}
			return sharedAnalysisState.binding;
		}, fileSources);
	}
	return sharedAnalysisState.liquid;
}

export function clearSharedAnalysisBinding(): void {
	sharedAnalysisState.binding = null;
	sharedAnalysisState.fileSources?.clear();
}
