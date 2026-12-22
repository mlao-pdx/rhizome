import { formatCanonicalExportPath, type SourceSpan } from '@core/search';
import { Tag, type Template } from 'liquidjs';
import {
	extractPartialOrLayoutParamContract,
	isPathPrefixOrEqual,
	type PartialOrLayoutParamContract,
	pathsOverlap,
	type ResolveTargetContractFn,
	type TargetContractLookupResult,
} from './partial-param-contract';
import {
	buildSourceLineStarts,
	disallowedPartialOrLayoutQueryDiagnostic,
	offsetRangeFromLineStarts,
} from './partial-layout-block';
import { DEFAULT_QUERY_CUTOFF } from './query-cutoff';
import {
	parseQueryTagArgs,
	type QueryTagEnvironment,
	scanQueryBlockSpans,
	unclosedQueryDiagnostic,
} from './query-tag';
import type { ExtractedQueryBlock, TemplateDiagnostic } from './types';
import type { ParsedVarPathBinding } from './var-path-tag-args';
import { normalizeTemplateLookupPath, type ResolvedTemplateFolders } from './vault-liquid-fs';

export function validateRenderOrLayoutCallSite(params: {
	readonly kind: 'partial' | 'layout';
	readonly rawPath: string;
	readonly pathSpan: SourceSpan | null;
	readonly tagSpan: SourceSpan | null;
	readonly file: string | null;
	readonly passedBindings: ReadonlyArray<{
		readonly rawExpr: string;
		readonly staticSegments: readonly string[] | null;
		readonly canonicalVarPath: string | null;
		readonly span: SourceSpan | null;
	}>;
	readonly lookup: TargetContractLookupResult;
}): readonly TemplateDiagnostic[] {
	const { kind, rawPath, pathSpan, tagSpan, file, passedBindings, lookup } = params;
	const kindLabel = kind === 'layout' ? 'layout' : 'partial';
	const tagKeyword = kind === 'layout' ? 'layout' : 'render';

	if (lookup.status === 'missing') {
		return Object.freeze([
			Object.freeze({
				code: 'TEMPLATE_SYNTAX_ERROR',
				severity: 'error',
				issue:
					lookup.issue ??
					`Target ${kindLabel} '${rawPath}' ('${lookup.expectedPath}') does not exist.`,
				hint:
					lookup.hint ??
					`Create '${lookup.expectedPath}' with a single closed \`rhizome\` codeblock, or check the quoted path in '{% ${tagKeyword} "${rawPath}" %}'.`,
				span: pathSpan ?? tagSpan,
				file,
			}),
		]);
	}

	const { contract } = lookup;
	const diagnostics: TemplateDiagnostic[] = [];
	const passedStatic = passedBindings
		.map((b) => b.staticSegments)
		.filter((s): s is readonly string[] => s !== null);
	const hasDynamicBinding = passedBindings.some((b) => b.staticSegments === null);

	// 1. Missing required parameters (`render` only — `layout` inherits outer caller scope)
	if (kind === 'partial' && !hasDynamicBinding && contract.requiredPaths.length > 0) {
		const missingNames: string[] = [];
		const seenMissing = new Set<string>();
		for (const req of contract.requiredPaths) {
			const satisfied = passedStatic.some((passed) => pathsOverlap(passed, req));
			if (satisfied) continue;

			// Prefer reporting a matching `{% mock %}` prefix if declared; otherwise collapse to `[req[0]]`
			// when the caller passed nothing under `req[0]`, or keep full `req` if a sibling field was passed.
			const matchingMockPrefix = contract.mockedPaths.find((m) =>
				isPathPrefixOrEqual(m, req),
			);
			const callerTouchedRoot = passedStatic.some((p) => p[0] === req[0]);
			const displaySegs = matchingMockPrefix ?? (callerTouchedRoot ? req : [req[0]!]);
			const canonicalMissing = formatCanonicalExportPath(displaySegs);
			if (!seenMissing.has(canonicalMissing)) {
				seenMissing.add(canonicalMissing);
				missingNames.push(canonicalMissing);
			}
		}

		if (missingNames.length > 0) {
			const formattedList = missingNames.map((n) => `'${n}'`).join(', ');
			const exampleArgs = missingNames.map((n) => `<expr> as ${n}`).join(', ');
			diagnostics.push(
				Object.freeze({
					code: 'TEMPLATE_SYNTAX_ERROR',
					severity: 'error',
					issue: `Missing required ${missingNames.length === 1 ? 'parameter' : 'parameters'} ${formattedList} in '{% render "${rawPath}" %}'.`,
					hint: `Pass ${formattedList} to '${rawPath}' (e.g. '{% render "${rawPath}", ${exampleArgs} %}'), or guard optional reads in '${contract.resolvedFile}' with '| default:' or '{% if %}'.`,
					span: tagSpan,
					file,
				}),
			);
		}
	}

	// 2. Unexpected extra parameter warnings (`render` AND `layout`)
	for (const binding of passedBindings) {
		if (binding.staticSegments === null || binding.canonicalVarPath === null) continue;
		const segs = binding.staticSegments;
		const matchesUsed = contract.usedPaths.some((u) => pathsOverlap(segs, u));
		const matchesMocked = contract.mockedPaths.some((m) => pathsOverlap(segs, m));
		if (!matchesUsed && !matchesMocked) {
			const knownCandidates = [
				...contract.mockedPaths.map((m) => formatCanonicalExportPath(m)),
				...contract.usedPaths.map((u) => formatCanonicalExportPath([u[0]!])),
			];
			const uniqueKnown = [...new Set(knownCandidates)];
			const knownHint =
				uniqueKnown.length > 0
					? `Declared/used parameters in '${rawPath}': ${uniqueKnown.map((k) => `'${k}'`).join(', ')}.`
					: `'${rawPath}' does not read or '{% mock %}' any parameters.`;
			diagnostics.push(
				Object.freeze({
					code: 'UNEXPECTED_RENDER_PARAM_WARNING',
					severity: 'warning',
					issue: `Unexpected parameter '${binding.canonicalVarPath}' in '{% ${tagKeyword} "${rawPath}" %}' is neither read nor declared via '{% mock %}' in '${contract.resolvedFile}'.`,
					hint: `${knownHint} Check for a parameter typo or declare '{% mock <Expr> as ${binding.canonicalVarPath} %}' in '${contract.resolvedFile}'.`,
					span: binding.span ?? tagSpan,
					file,
				}),
			);
		}
	}

	return Object.freeze(diagnostics);
}

/**
 * Walks `templates` in a single file and validates all `{% render %}` and `{% layout %}` call sites
 * against `resolveTargetContract`.
 */
export function collectRenderLayoutContractDiagnostics(params: {
	readonly templates: readonly Template[];
	readonly source: string;
	readonly file: string | null;
	readonly resolveTargetContract: ResolveTargetContractFn;
	readonly skipMissingFileErrors?: boolean | undefined;
}): readonly TemplateDiagnostic[] {
	const {
		templates,
		source,
		file,
		resolveTargetContract,
		skipMissingFileErrors = false,
	} = params;
	const out: TemplateDiagnostic[] = [];
	const lineStarts = buildSourceLineStarts(source);

	const walk = (list: readonly Template[]): void => {
		for (const tpl of list) {
			if (!(tpl instanceof Tag)) continue;
			const rawTag = tpl as unknown as Record<string, unknown>;
			if (tpl.name === 'render' || tpl.name === 'layout') {
				const rawFile = rawTag['file'];
				if (typeof rawFile === 'string') {
					const kind = tpl.name === 'layout' ? 'layout' : 'partial';
					const lookup = resolveTargetContract(kind, rawFile);
					if (!(skipMissingFileErrors && lookup.status === 'missing')) {
						const bindings =
							(rawTag['bindings'] as readonly ParsedVarPathBinding[] | undefined) ??
							[];
						const tagSpan = offsetRangeFromLineStarts(
							source.length,
							lineStarts,
							tpl.token.begin,
							Math.max(tpl.token.begin + 1, tpl.token.end),
						);
						const fileSpan =
							(rawTag['fileSpan'] as SourceSpan | null | undefined) ?? null;
						out.push(
							...validateRenderOrLayoutCallSite({
								kind,
								rawPath: rawFile,
								pathSpan: fileSpan,
								tagSpan,
								file,
								passedBindings: bindings.map((b) => ({
									rawExpr: b.rawExpr,
									staticSegments: b.staticSegments,
									canonicalVarPath: b.canonicalVarPath,
									span: b.span,
								})),
								lookup,
							}),
						);
					}
				}
			}

			const inner = rawTag['templates'] as readonly Template[] | undefined;
			if (Array.isArray(inner)) walk(inner);
			const branches =
				(rawTag['branches'] as
					ReadonlyArray<{ templates?: readonly Template[] }> | undefined) ?? [];
			for (const br of branches) {
				if (Array.isArray(br.templates)) walk(br.templates);
			}
			const elseBody = rawTag['elseTemplates'] as readonly Template[] | undefined;
			if (Array.isArray(elseBody)) walk(elseBody);
		}
	};

	walk(templates);
	return Object.freeze(out);
}

/** Validates `{% render %}` and `{% layout %}` parameter contracts across a Pass-1 `visitedFiles` tree. */
export function validateVisitedTreeContractsPass1(params: {
	readonly rootSource: string;
	readonly env: QueryTagEnvironment;
	readonly rootTemplates: readonly Template[];
	readonly visitedFiles: ReadonlyMap<
		string,
		{ readonly templates: readonly Template[]; readonly resolvedFile: string }
	>;
	readonly resolvedFolders: ResolvedTemplateFolders;
	readonly normalizeKey: (tagType: 'layout' | 'render', rawName: string) => string;
}): void {
	const { rootSource, env, rootTemplates, visitedFiles, resolvedFolders, normalizeKey } = params;
	const contractMemo = new Map<string, PartialOrLayoutParamContract>();
	const buildingStack = new Set<string>();
	const resolveVisitedContract: ResolveTargetContractFn = (kind, rawPath) => {
		const tagType = kind === 'layout' ? 'layout' : 'render';
		const key = normalizeKey(tagType, rawPath);
		const visited = visitedFiles.get(key);
		if (!visited) {
			const folder =
				kind === 'layout' ? resolvedFolders.layoutsFolder : resolvedFolders.partialsFolder;
			return {
				status: 'missing',
				expectedPath: normalizeTemplateLookupPath(folder, rawPath, '.md'),
			};
		}
		const existing = contractMemo.get(key);
		if (existing) return { status: 'found', contract: existing };
		const built = extractPartialOrLayoutParamContract(
			kind,
			visited.resolvedFile,
			visited.templates,
			resolveVisitedContract,
			buildingStack,
		);
		contractMemo.set(key, built);
		return { status: 'found', contract: built };
	};

	env.diagnostics.push(
		...collectRenderLayoutContractDiagnostics({
			templates: rootTemplates,
			source: rootSource,
			file: null,
			resolveTargetContract: resolveVisitedContract,
			skipMissingFileErrors: true,
		}),
	);
	for (const entry of visitedFiles.values()) {
		const childSrc = env.fileSources.get(entry.resolvedFile);
		if (typeof childSrc === 'string') {
			env.diagnostics.push(
				...collectRenderLayoutContractDiagnostics({
					templates: entry.templates,
					source: childSrc,
					file: entry.resolvedFile,
					resolveTargetContract: resolveVisitedContract,
					skipMissingFileErrors: true,
				}),
			);
		}
	}
}

export function recoverUnparsedQueryRegionsForAnalysis(
	source: string,
	inPartialOrLayout: boolean,
	queries: ExtractedQueryBlock[],
	diagnostics: TemplateDiagnostic[],
): readonly ExtractedQueryBlock[] {
	const disallowed: ExtractedQueryBlock[] = [];
	const seen = new Set<number>(queries.map((q) => q.headerSpan.startOffset));
	const lineStarts = buildSourceLineStarts(source);
	const spanAt = (s: number, e: number) =>
		offsetRangeFromLineStarts(source.length, lineStarts, s, e);
	for (const scanned of scanQueryBlockSpans(source)) {
		if (seen.has(scanned.headerStart)) continue;
		const headerSpan = spanAt(scanned.headerStart, scanned.headerEnd);
		const bodySpan = spanAt(scanned.bodyStart, scanned.bodyEnd);
		const fullSpan = spanAt(scanned.headerStart, scanned.closeEnd ?? scanned.bodyEnd);
		const rawQuery = source.slice(scanned.bodyStart, scanned.bodyEnd);
		const hasExisting = diagnostics.some((d) => d.span?.startOffset === scanned.headerStart);
		seen.add(scanned.headerStart);

		if (inPartialOrLayout) {
			if (!hasExisting) {
				diagnostics.push(disallowedPartialOrLayoutQueryDiagnostic(headerSpan, null));
			}
			disallowed.push(
				Object.freeze({
					name: '__disallowed__',
					query: rawQuery,
					cutoff: DEFAULT_QUERY_CUTOFF,
					explicitCutoff: false,
					headerSpan,
					bodySpan,
					fullSpan,
					file: null,
				}),
			);
			continue;
		}
		const parsedArgs = parseQueryTagArgs(scanned.rawArgs, headerSpan);
		if (scanned.closeEnd === null && !hasExisting) {
			const hdrText = source.slice(scanned.headerStart, scanned.headerEnd);
			diagnostics.push(unclosedQueryDiagnostic(hdrText, headerSpan, null));
		} else if (!parsedArgs.ok && !hasExisting) {
			diagnostics.push(parsedArgs.diagnostic);
		}
		queries.push(
			Object.freeze({
				name: parsedArgs.ok ? parsedArgs.name : '__invalid__',
				query: rawQuery,
				cutoff: parsedArgs.ok ? parsedArgs.cutoff : DEFAULT_QUERY_CUTOFF,
				explicitCutoff: parsedArgs.ok ? parsedArgs.explicitCutoff : false,
				headerSpan,
				bodySpan,
				fullSpan,
				file: null,
			}),
		);
	}
	queries.sort((a, b) => a.fullSpan.startOffset - b.fullSpan.startOffset);
	return disallowed.length === 0
		? queries
		: [...queries, ...disallowed].sort(
				(a, b) => a.fullSpan.startOffset - b.fullSpan.startOffset,
			);
}
