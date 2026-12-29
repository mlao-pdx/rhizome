import { Tag, type Template, toPromise } from 'liquidjs';
import { validateExportImportAcrossTreePass1 } from './export-pass1-validators';
import { collectLayoutInputOutsideBlockWarnings } from './interactive-layout-warnings';
import { validateInteractiveTagsAcrossTreePass1 } from './interactive-loop-validator';
import {
	acquireSharedAnalysisLiquid,
	clearSharedAnalysisBinding,
	type ParsedRhizomeTemplate,
	type Pass1ParseOptions,
} from './liquid-factory';
import { validateVisitedTreeContractsPass1 } from './partial-param-validator';
import { validateQueriesNotInLoop } from './query-partitioner';
import { createQueryTagEnvironment } from './query-tag';
import { hasFatalTemplateDiagnostics } from './template-error-formatting';
import { collectPercentAdditionPass1Warnings } from './template-expr-linter';
import {
	freezeParsedRhizomeTemplate,
	getInFileChildTemplates,
	type InspectableTag,
	type MutableParsedRhizomeTemplate,
	normalizeLookupCacheKey,
	parseAndValidateRoot,
	parseRootPass1Mutable,
	recordChildTemplateLoadError,
	recordDynamicFilenameDiagnostic,
	resolveTemplateNodeFileSpan,
	validateNoTargetTagWithPinnedFrom,
	writeLiquidLookupAliasCache,
} from './template-pass1-validators';
import type { TemplateFolderConfig } from './types';
import {
	normalizeTemplateLookupPath,
	type ResolvedTemplateFolders,
	resolveTemplateFolders,
} from './vault-liquid-fs';

/**
 * Runs synchronous root Pass 1 (static Liquid parse and `{% query %}` block extraction
 * on the root codeblock source only) without executing any vault queries or loading
 * external partial/layout files. Returns a frozen `ParsedRhizomeTemplate`.
 */
export function parseRhizomeTemplatePass1(
	source: string,
	folders?: TemplateFolderConfig,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
	options?: Pass1ParseOptions,
): ParsedRhizomeTemplate {
	const parsed = parseRootPass1Mutable(source, folders, readTemplateFile, options);
	if (parsed.templates !== null && !hasFatalTemplateDiagnostics(parsed.env.diagnostics)) {
		validateExportImportAcrossTreePass1(source, parsed.env, parsed.templates, new Map());
	}
	return freezeParsedRhizomeTemplate(parsed);
}

export function parseRhizomeTemplatePass1ForAnalysis(
	source: string,
	options?: Pass1ParseOptions,
): ParsedRhizomeTemplate {
	const env = createQueryTagEnvironment();
	const liquid = acquireSharedAnalysisLiquid(env, source, options);
	try {
		const templates = parseAndValidateRoot(liquid, source, env, options);
		if (templates !== null && !hasFatalTemplateDiagnostics(env.diagnostics)) {
			validateExportImportAcrossTreePass1(source, env, templates, new Map());
		}
		return freezeParsedRhizomeTemplate({ liquid, env, templates });
	} finally {
		clearSharedAnalysisBinding();
	}
}

async function walkTemplateTreePass1(
	rootSource: string,
	parsed: MutableParsedRhizomeTemplate,
	resolvedFolders: ResolvedTemplateFolders,
	templates: readonly Template[],
	currentFile: string | null,
	activeStack: Set<string>,
	visitedFiles: Map<string, { readonly templates: Template[]; readonly resolvedFile: string }>,
	inDirectLoop: boolean = false,
	fromPath?: string | null,
): Promise<void> {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) continue;
		const tag = tpl as unknown as InspectableTag;

		if (tag.name === 'query') {
			if (inDirectLoop && currentFile === null) {
				validateQueriesNotInLoop(rootSource, parsed.env, [tpl], null, true);
			}
			continue;
		}

		if (tag.name === 'layout' || tag.name === 'render') {
			if (tag.name === 'layout' && Array.isArray(tag.templates)) {
				await walkTemplateTreePass1(
					rootSource,
					parsed,
					resolvedFolders,
					tag.templates,
					currentFile,
					activeStack,
					visitedFiles,
					inDirectLoop,
					fromPath,
				);
			}
			const rawFile = tag.file;
			if (rawFile === undefined) continue;
			if (typeof rawFile !== 'string') {
				recordDynamicFilenameDiagnostic(rootSource, parsed.env, currentFile, tag);
				continue;
			}

			const canonicalKey = normalizeLookupCacheKey(tag.name, rawFile);
			if (activeStack.has(canonicalKey)) {
				const cycleChain = [...activeStack, canonicalKey].join(' -> ');
				const span = resolveTemplateNodeFileSpan(
					rootSource,
					parsed.env,
					currentFile,
					tag.token,
				);
				const inFileSuffix = currentFile !== null ? ` (in '${currentFile}')` : '';
				parsed.env.diagnostics.push(
					Object.freeze({
						code: 'TEMPLATE_SYNTAX_ERROR',
						severity: 'error',
						issue: `Circular template reference detected: ${cycleChain}${inFileSuffix}.`,
						hint: `Break the '${cycleChain}' cycle between your '{% render %}' / '{% layout %}' files.`,
						span,
						file: currentFile,
					}),
				);
				continue;
			}

			const visitedEntry = visitedFiles.get(canonicalKey);
			if (visitedEntry !== undefined) {
				writeLiquidLookupAliasCache(
					parsed.liquid,
					tag.name,
					rawFile,
					visitedEntry.templates,
				);
				continue;
			}

			activeStack.add(canonicalKey);
			let childTemplates: Template[] | null = null;
			try {
				childTemplates =
					tag.name === 'layout'
						? await toPromise(
								parsed.liquid._parseLayoutFile(
									rawFile,
									false,
									currentFile ?? undefined,
								),
							)
						: await toPromise(
								parsed.liquid._parsePartialFile(
									rawFile,
									false,
									currentFile ?? undefined,
								),
							);
			} catch (err: unknown) {
				recordChildTemplateLoadError(rootSource, parsed.env, currentFile, tag, err);
			}

			if (childTemplates !== null) {
				const firstTokFile = childTemplates[0]?.token?.file;
				const targetFolder =
					tag.name === 'layout'
						? resolvedFolders.layoutsFolder
						: resolvedFolders.partialsFolder;
				const resolvedChildFile =
					typeof firstTokFile === 'string' && firstTokFile.trim().length > 0
						? firstTokFile.trim()
						: normalizeTemplateLookupPath(targetFolder, rawFile, '.md');
				const entry = Object.freeze({
					templates: Object.freeze(childTemplates) as Template[],
					resolvedFile: resolvedChildFile,
				});
				visitedFiles.set(canonicalKey, entry);
				validateNoTargetTagWithPinnedFrom(
					rootSource,
					parsed.env,
					childTemplates,
					resolvedChildFile,
					fromPath,
				);
				const childSource =
					parsed.env.fileSources.get(resolvedChildFile) ??
					childTemplates[0]?.token?.input ??
					'';
				collectPercentAdditionPass1Warnings(
					childTemplates,
					childSource,
					parsed.env,
					resolvedChildFile,
				);
				await walkTemplateTreePass1(
					rootSource,
					parsed,
					resolvedFolders,
					childTemplates,
					resolvedChildFile,
					activeStack,
					visitedFiles,
					false,
					fromPath,
				);
			}
			activeStack.delete(canonicalKey);
			continue;
		}

		const nextDirectLoop = inDirectLoop || tag.name === 'for';
		const nestedTemplates = getInFileChildTemplates(tag);
		if (nestedTemplates.length > 0) {
			await walkTemplateTreePass1(
				rootSource,
				parsed,
				resolvedFolders,
				nestedTemplates,
				currentFile,
				activeStack,
				visitedFiles,
				nextDirectLoop,
				fromPath,
			);
		}
	}

	collectLayoutInputOutsideBlockWarnings(
		rootSource,
		parsed.env,
		templates,
		currentFile,
		normalizeLookupCacheKey,
	);
}

/**
 * Runs Pass 1 (static root Liquid parse, recursive DFS pre-pass across all referenced
 * `{% layout %}` and `{% render %}` files, cycle/diamond detection, static filename validation,
 * and `{% query %}` block extraction) without executing any vault queries.
 */
export async function parseRhizomeTemplatePass1Async(
	source: string,
	folders?: TemplateFolderConfig,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
	options?: Pass1ParseOptions,
): Promise<ParsedRhizomeTemplate> {
	const parsed = parseRootPass1Mutable(source, folders, readTemplateFile, options);
	if (parsed.templates !== null && !hasFatalTemplateDiagnostics(parsed.env.diagnostics)) {
		const resolvedFolders = resolveTemplateFolders(folders);
		const activeStack = new Set<string>();
		const visitedFiles = parsed.env.visitedFiles;
		await walkTemplateTreePass1(
			source,
			parsed,
			resolvedFolders,
			parsed.templates,
			null,
			activeStack,
			visitedFiles,
			false,
			options?.fromPath,
		);
		validateInteractiveTagsAcrossTreePass1(
			source,
			parsed.env,
			parsed.templates,
			visitedFiles,
			normalizeLookupCacheKey,
		);
		validateExportImportAcrossTreePass1(source, parsed.env, parsed.templates, visitedFiles);
		validateVisitedTreeContractsPass1({
			rootSource: source,
			env: parsed.env,
			rootTemplates: parsed.templates,
			visitedFiles,
			resolvedFolders,
			normalizeKey: normalizeLookupCacheKey,
		});
	}
	return freezeParsedRhizomeTemplate(parsed);
}
