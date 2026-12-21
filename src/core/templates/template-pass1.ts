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
import { partitionNewNoteQueries, validateQueriesNotInLoop } from './query-partitioner';
import { createQueryTagEnvironment } from './query-tag';
import { hasFatalTemplateDiagnostics } from './template-error-formatting';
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
	return freezeParsedRhizomeTemplate(
		parseRootPass1Mutable(source, folders, readTemplateFile, options),
	);
}

/**
 * Runs the synchronous root Pass 1 used by the CodeMirror 6 editor analyzer, reusing one
 * configured `Liquid` instance across calls. Returns a frozen `ParsedRhizomeTemplate`.
 */
export function parseRhizomeTemplatePass1ForAnalysis(
	source: string,
	options?: Pass1ParseOptions,
): ParsedRhizomeTemplate {
	const env = createQueryTagEnvironment();
	const liquid = acquireSharedAnalysisLiquid(env, source);
	try {
		const templates = parseAndValidateRoot(liquid, source, env, options);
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
	indirectLoopFiles: Map<
		string,
		{ readonly templates: Template[]; readonly resolvedFile: string }
	>,
	inDirectLoop: boolean = false,
	inIndirectLoop: boolean = false,
	fromPath?: string | null,
): Promise<void> {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) continue;
		const tag = tpl as unknown as InspectableTag;

		if (tag.name === 'query') {
			if (inDirectLoop) {
				validateQueriesNotInLoop(rootSource, parsed.env, [tpl], currentFile, true);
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
					indirectLoopFiles,
					inDirectLoop,
					inIndirectLoop,
					fromPath,
				);
			}
			const rawFile = tag.file;
			if (rawFile === undefined) continue;
			if (typeof rawFile !== 'string') {
				recordDynamicFilenameDiagnostic(rootSource, parsed.env, currentFile, tag);
				continue;
			}

			const childIndirectLoop = inDirectLoop || inIndirectLoop;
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
				if (childIndirectLoop && !indirectLoopFiles.has(canonicalKey)) {
					indirectLoopFiles.set(canonicalKey, visitedEntry);
					activeStack.add(canonicalKey);
					await walkTemplateTreePass1(
						rootSource,
						parsed,
						resolvedFolders,
						visitedEntry.templates,
						visitedEntry.resolvedFile,
						activeStack,
						visitedFiles,
						indirectLoopFiles,
						false,
						true,
						fromPath,
					);
					activeStack.delete(canonicalKey);
				}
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
				if (childIndirectLoop) indirectLoopFiles.set(canonicalKey, entry);
				visitedFiles.set(canonicalKey, entry);
				validateNoTargetTagWithPinnedFrom(
					rootSource,
					parsed.env,
					childTemplates,
					resolvedChildFile,
					fromPath,
				);
				await walkTemplateTreePass1(
					rootSource,
					parsed,
					resolvedFolders,
					childTemplates,
					resolvedChildFile,
					activeStack,
					visitedFiles,
					indirectLoopFiles,
					false,
					childIndirectLoop,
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
				indirectLoopFiles,
				nextDirectLoop,
				inIndirectLoop,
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
		const indirectLoopFiles = new Map<
			string,
			{ readonly templates: Template[]; readonly resolvedFile: string }
		>();
		await walkTemplateTreePass1(
			source,
			parsed,
			resolvedFolders,
			parsed.templates,
			null,
			activeStack,
			visitedFiles,
			indirectLoopFiles,
			false,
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
		if (indirectLoopFiles.size > 0 && parsed.env.queries.length > 0) {
			const { lazyQueryNames } = partitionNewNoteQueries(parsed.env.queries);
			if (lazyQueryNames.size > 0) {
				for (const entry of indirectLoopFiles.values()) {
					validateQueriesNotInLoop(
						source,
						parsed.env,
						entry.templates,
						entry.resolvedFile,
						true,
						lazyQueryNames,
					);
				}
			}
		}
	}
	return freezeParsedRhizomeTemplate(parsed);
}
