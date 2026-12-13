import { formatSourceCaretSnippet, type SourceSpan } from '@core/search';
import { Context, Liquid, LiquidError, Tag, type Template, toPromise } from 'liquidjs';
import { registerCalloutTag } from './callout-tag';
import { registerCursorTag } from './cursor-tag';
import { registerFrontmatterTag } from './frontmatter-tag';
import { registerHeadingTag } from './heading-filter';
import { collectLayoutInputOutsideBlockWarnings } from './interactive-layout-warnings';
import {
	validateDirectInteractiveTagsNotInLoop,
	validateInteractiveTagsAcrossTreePass1,
} from './interactive-loop-validator';
import { isTemplateInteractiveCancelledError, registerInteractiveTags } from './interactive-tags';
import { readUndelimitedLiquidTagName, scanLiquidRawBlockEnd } from './liquid-raw-scanner';
import { registerPayloadLiquidFilters } from './payload-filters';
import { applyQueryCutoffs } from './query-cutoff';
import {
	analyzeExtractedQueryErrorsByName,
	createOmittedQueryDiagnostic,
	flattenQueryErrors,
	isQueryDiagnosticCode,
	MultiTemplateDiagnosticError,
} from './query-diagnostics';
import {
	extractMatchedDocumentPaths,
	partitionNewNoteQueries,
	validateQueriesNotInLoop,
} from './query-partitioner';
import {
	attachRenderTelemetryCollector,
	checkFilterOutputSize,
	formatMemoryLimitMessage,
	formatRenderTimeLimitMessage,
	installBoundedTemplateRenderer,
	measureSerializedFrontmatterCharsBounded,
	type RenderTelemetryCollector,
	resolveTemplateRenderBudget,
	TEMPLATE_MEMORY_LIMIT,
	TEMPLATE_MEMORY_LIMIT_HINT,
	TEMPLATE_RENDER_LIMIT_MS,
	TEMPLATE_RENDER_TIME_LIMIT_HINT,
} from './render-limits';
import {
	createQueryTagEnvironment,
	maskQueryBlockBodies,
	offsetRangeToSourceSpan,
	type QueryTagBinding,
	type QueryTagEnvironment,
	registerQueryTag,
	resolveDynamicQueryCutoff,
} from './query-tag';
import { registerRhizomeCoreTagsAndPurge } from './rhizome-core-tags';
import { registerRhizomeScriptTag, scanRhizomeScriptCommentSpansInRange } from './rhizome-tag';
import { registerTargetTag, TaggedTemplateDiagnosticError } from './target-tag';
import {
	buildRhizomeTemplateContext,
	extractUserQueryMap,
	HOST_QUERY_KEY,
} from './template-context';
import { readTemplateTargetState } from './template-target-state';
import {
	createRhizomeLiquidOperators,
	installTemporalTokenizerExtensions,
	registerTemporalLiquidExtensions,
} from './temporal-drop';
import type {
	CursorSelectionRange,
	ExtractedQueryBlock,
	RenderBudget,
	TemplateDiagnostic,
	TemplateDiagnosticCode,
	TemplateExecutionCallbacks,
	TemplateFolderConfig,
	TemplateLazyQueryOptions,
	TemplateRenderResult,
	TemplateRuntimeContext,
} from './types';
import {
	createVaultLiquidFs,
	normalizeTemplateLookupPath,
	type ResolvedTemplateFolders,
	resolveTemplateFolders,
} from './vault-liquid-fs';

/**
 * Extracts a clean single-line issue description and `SourceSpan` from an unknown
 * LiquidJS or runtime error thrown during template parsing or rendering.
 */
export function extractLiquidErrorDiagnostic(
	source: string,
	err: unknown,
	code: TemplateDiagnosticCode,
	defaultHint: string | null,
	fileSources?: ReadonlyMap<string, string>,
	fallbackFile: string | null = null,
	activeBudget?: RenderBudget,
): TemplateDiagnostic {
	let unwrappedErr: unknown = err;
	for (let depth = 0; depth < 8 && unwrappedErr !== null && unwrappedErr !== undefined; depth++) {
		if (unwrappedErr instanceof TaggedTemplateDiagnosticError) {
			return unwrappedErr.templateDiagnostic;
		}
		if (LiquidError.is(unwrappedErr) && 'originalError' in unwrappedErr) {
			unwrappedErr = unwrappedErr.originalError;
			continue;
		}
		break;
	}

	let span: SourceSpan | null = null;
	let rawMessage = err instanceof Error ? err.message : String(err);
	let externalFile: string | null = fallbackFile;
	let resolvedHint: string | null = defaultHint;

	if (LiquidError.is(err)) {
		const directHint = (err as { hint?: unknown }).hint;
		if (typeof directHint === 'string' && directHint.trim().length > 0) {
			resolvedHint = directHint.trim();
		}
		if (err.originalError instanceof Error && err.originalError.message.trim().length > 0) {
			rawMessage = err.originalError.message.trim();
			const customHint = (err.originalError as { hint?: unknown }).hint;
			if (typeof customHint === 'string' && customHint.trim().length > 0) {
				resolvedHint = customHint.trim();
			}
		} else {
			rawMessage = err.message
				.replace(/,\s*(?:file:[^,]+,\s*)?line:\d+,\s*col:\d+\s*$/, '')
				.trim();
		}
		const tok = err.token as
			{ begin?: unknown; end?: unknown; file?: unknown; input?: unknown } | undefined;
		if (tok && typeof tok.file === 'string' && tok.file.trim().length > 0) {
			externalFile = tok.file.trim();
		}
		if (tok && typeof tok.begin === 'number' && typeof tok.end === 'number') {
			const end = Math.max(tok.begin + 1, tok.end);
			const targetSource =
				externalFile !== null
					? (fileSources?.get(externalFile) ??
						(typeof tok.input === 'string' ? tok.input : null))
					: source;
			if (typeof targetSource === 'string') {
				span = offsetRangeToSourceSpan(targetSource, tok.begin, end);
			}
		}
	} else if (err instanceof Error) {
		const customHint = (err as { hint?: unknown }).hint;
		if (typeof customHint === 'string' && customHint.trim().length > 0) {
			resolvedHint = customHint.trim();
		}
	}

	const lowerMsg = rawMessage.toLowerCase();
	if (lowerMsg.includes('template render limit exceeded')) {
		rawMessage = formatRenderTimeLimitMessage(activeBudget?.renderLimitMs);
		resolvedHint = TEMPLATE_RENDER_TIME_LIMIT_HINT;
	} else if (lowerMsg.includes('memory alloc limit exceeded')) {
		rawMessage = formatMemoryLimitMessage(activeBudget?.memoryLimit);
		resolvedHint = TEMPLATE_MEMORY_LIMIT_HINT;
	} else {
		const retiredTagMatch = /tag "([^"]+)" not found/i.exec(rawMessage);
		if (retiredTagMatch) {
			const unknownTag = retiredTagMatch[1]!;
			if (unknownTag === 'liquid') {
				resolvedHint = "Use '{% rhizome %}' instead of retired '{% liquid %}'.";
			} else if (unknownTag === 'include') {
				resolvedHint = "Use '{% render \"...\" %}' instead of retired '{% include %}'.";
			} else if (unknownTag === 'unless' || unknownTag === 'endunless') {
				resolvedHint = "Use '{% if not (...) %}' instead of retired '{% unless %}'.";
			} else if (unknownTag === 'comment' || unknownTag === 'endcomment') {
				resolvedHint =
					"Use inline '{% # ... %}' comments (or '# ...' lines inside '{% rhizome %}') instead of retired '{% comment %}'.";
			} else if (unknownTag === 'endrhizome') {
				resolvedHint =
					"'{% rhizome ... %}' is a single multi-line tag closed by '%}', not '{% endrhizome %}'.";
			} else if (unknownTag === 'targetPath') {
				resolvedHint =
					"Use '{% target ... %}' instead of '{% targetPath %}', and move 'active' / 'closed' onto the opening '```rhizome' fence.";
			} else if (
				unknownTag === 'tablerow' ||
				unknownTag === 'cycle' ||
				unknownTag === 'increment' ||
				unknownTag === 'decrement'
			) {
				resolvedHint = `'${unknownTag}' is retired in Rhizome; use '{% for %}' with '@loop' or '{% assign x = x + 1 %}' arithmetic.`;
			}
		}
		const undefinedFilterMatch = /undefined filter:\s*([a-zA-Z0-9_-]+)/i.exec(rawMessage);
		if (undefinedFilterMatch) {
			const fName = undefinedFilterMatch[1]!;
			const fHint = RETIRED_FILTER_MIGRATION_HINTS[fName];
			if (fHint) {
				resolvedHint = fHint;
			}
		}
	}

	const firstLine = (rawMessage.split(/\r\n|\r|\n/)[0] ?? 'Template error').trim();
	const withFile =
		externalFile && !firstLine.includes(externalFile)
			? `${firstLine} (in '${externalFile}')`
			: firstLine;
	const issue = withFile.endsWith('.') ? withFile : `${withFile}.`;

	return Object.freeze({
		code,
		severity: 'error',
		issue,
		hint: resolvedHint,
		span,
		file: externalFile,
	});
}

/**
 * Formats one or more `TemplateDiagnostic` entries as Obsidian `[!danger]` Markdown callouts
 * with 1-based line/column coordinates and `formatSourceCaretSnippet` inline `‼️...‼️` highlights.
 */
export function formatTemplateDiagnosticsMarkdown(
	source: string,
	diagnostics: readonly TemplateDiagnostic[],
	fileSources?: ReadonlyMap<string, string>,
): string {
	const blocks: string[] = [];

	for (const diag of diagnostics) {
		const diagFile =
			typeof diag.file === 'string' && diag.file.trim().length > 0 ? diag.file.trim() : null;
		let locSuffix = '';
		if (diagFile && diag.span) {
			locSuffix = ` (in '${diagFile}', line ${diag.span.startLine}, column ${diag.span.startColumn})`;
		} else if (diagFile) {
			locSuffix = ` (in '${diagFile}')`;
		} else if (diag.span) {
			locSuffix = ` (line ${diag.span.startLine}, column ${diag.span.startColumn})`;
		}
		const errorLabel = isQueryDiagnosticCode(diag.code) ? 'Query Error' : 'Template Error';
		const lines: string[] = [
			`> [!danger] ${errorLabel}: \`${diag.code}\`${locSuffix}`,
			`> ${diag.issue}`,
		];

		if (diag.span) {
			const targetSource = diagFile ? fileSources?.get(diagFile) : source;
			if (typeof targetSource === 'string') {
				const snippet = formatSourceCaretSnippet(targetSource, diag.span);
				lines.push('>', '> ```text', `> ${snippet}`, '> ```');
			}
		}

		if (diag.hint) {
			lines.push('>', `> *Fix*: ${diag.hint}`);
		}

		blocks.push(lines.join('\n'));
	}

	return blocks.join('\n\n');
}

/**
 * Builds a configured, vault-scoped `Liquid` instance whose `{% query %}` and `{% heading %}`
 * tags resolve their per-parse environment through `getBinding`.
 */
function buildRhizomeLiquidInstance(
	getBinding: () => QueryTagBinding,
	fileSources: Map<string, string>,
	folders?: TemplateFolderConfig,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
): Liquid {
	installTemporalTokenizerExtensions();
	const resolvedFolders = resolveTemplateFolders(folders);
	const fs = createVaultLiquidFs(resolvedFolders, readTemplateFile, fileSources);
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
	registerRhizomeCoreTagsAndPurge(liquid);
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
 * Creates a configured, vault-scoped `Liquid` instance with `{% query %}` registered and
 * partials/layouts locked down to the configured vault folders.
 */
export function createRhizomeLiquidInstance(
	env: QueryTagEnvironment,
	originalSource?: string,
	folders?: TemplateFolderConfig,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
): Liquid {
	return buildRhizomeLiquidInstance(
		() => ({ env, originalSource }),
		env.fileSources,
		folders,
		readTemplateFile,
	);
}

/**
 * Parsed LiquidJS template state produced by Pass 1 (`parseRhizomeTemplatePass1` or
 * `parseRhizomeTemplatePass1Async`), ready for one or more Pass 2 renders via
 * `renderParsedRhizomeTemplate`.
 */
export interface ParsedRhizomeTemplate {
	readonly liquid: Liquid;
	readonly env: QueryTagEnvironment;
	readonly templates: Template[] | null;
}

const RETIRED_FILTER_MIGRATION_HINTS: Readonly<Record<string, string>> = Object.freeze({
	upcase: "Use '| upper' instead of retired '| upcase'.",
	downcase: "Use '| lower' instead of retired '| downcase'.",
	strip: "Use '| trim' instead of retired '| strip'.",
	lstrip: "Use '| trim: side: \"left\"' instead of retired '| lstrip'.",
	rstrip: "Use '| trim: side: \"right\"' instead of retired '| rstrip'.",
	normalize_whitespace: "Use '| squish' instead of retired '| normalize_whitespace'.",
	strip_newlines: "Use '| squish' or '| remove: \"\\n\"' instead of retired '| strip_newlines'.",
	replace_first: "Use '| replace: old, new, at: \"first\"' instead of retired '| replace_first'.",
	replace_last: "Use '| replace: old, new, at: \"last\"' instead of retired '| replace_last'.",
	remove_first: "Use '| remove: sub, at: \"first\"' instead of retired '| remove_first'.",
	remove_last: "Use '| remove: sub, at: \"last\"' instead of retired '| remove_last'.",
	truncatewords: "Use '| truncate: N, by: \"words\"' instead of retired '| truncatewords'.",
	slugify: "Use '| slug' instead of retired '| slugify'.",
	url_encode: "Use '| uri' instead of retired '| url_encode'.",
	url_decode:
		"'| url_decode' is retired in Rhizome; '| uri' supports encoding modes '\"component\"' and '\"full\"' only.",
	uri_escape: "Use '| uri: mode: \"full\"' instead of retired '| uri_escape'.",
	cgi_escape: "Use '| uri' instead of retired '| cgi_escape'.",
	group_by: "Use '| group: ...' instead of retired '| group_by'.",
	sort_natural:
		"Use '| sort: ...' (natural collation is now the default) instead of '| sort_natural'.",
	uniq: "Use '| unique' instead of retired '| uniq'.",
	find: "Use '| where: (...) | first' instead of retired '| find'.",
	find_index:
		"Use '| where: (...)' or '{% for %}' with '@loop.index0' instead of retired '| find_index'.",
	compact: "Use '| where: (@item is not null)' instead of retired '| compact'.",
	link_paths: "Use '| targets' instead of retired '| link_paths'.",
	agg: "Use '| sum', '| avg', '| min', '| max', '| group' rollups (e.g. '| group: .status, sum: .hours'), or '| cumulative' instead of retired '| agg'.",
	aggregate:
		"Use '| sum', '| avg', '| min', '| max', '| group' rollups, or '| cumulative' instead of retired '| aggregate'.",
	merge: "Use '| pick', '| table', '| lookup ... as ...', '| inside ... as ...', '| encloses ... as ...', or '| cumulative' instead of retired '| merge'.",
	prune: "Use '| pick' to project the fields you want to keep instead of retired '| prune'.",
	locations:
		"Read '.locations.tags', '.locations.aliases', or '.locations.properties' directly (plus '| flatten' across note arrays) instead of retired '| locations'.",
	percent:
		"Use '| number: style: \"percent\"' (for 0..1 ratios) or infix '* 100' arithmetic (e.g. '{{ val / total * 100 | round: 1 }}') instead of retired '| percent'.",
	percentage:
		"Use '| number: style: \"percent\"' (for 0..1 ratios) or infix '* 100' arithmetic (e.g. '{{ val / total * 100 | round: 1 }}') instead of retired '| percentage'.",
	int: "Use '| round', '| floor', or '| ceil' instead of retired '| int'.",
	to_integer: "Use '| round', '| floor', or '| ceil' instead of retired '| to_integer'.",
	body: "Use '| content' instead of retired '| body'.",
	subpath: "Read '.subpath' on link records instead of retired '| subpath'.",
	extension: "Read 'file.extension' on note records instead of retired '| extension'.",
	segments: "Use '| path | split: \"/\"' instead of retired '| segments'.",
	push: "Use '| concat: [item]' instead of retired '| push'.",
	pop: "Use '| slice: 0, -1' instead of retired '| pop'.",
	shift: "Use '| slice: 1, (arr | size)' instead of retired '| shift'.",
	unshift: "Use '[item] | concat: arr' instead of retired '| unshift'.",
	sample: "'| sample' is retired in Rhizome because template rendering is deterministic.",
	array_to_sentence_string: "Use '| sentence' instead of retired '| array_to_sentence_string'.",
	jsonify: "Use '| json' instead of retired '| jsonify'.",
	inspect: "Use '| json' instead of retired '| inspect'.",
	plus: "Use infix '+' arithmetic (e.g. '{{ a + b }}') instead of retired '| plus'.",
	minus: "Use infix '-' arithmetic with spaces (e.g. '{{ a - b }}') instead of retired '| minus'.",
	times: "Use infix '*' arithmetic (e.g. '{{ a * b }}') instead of retired '| times'.",
	divided_by: "Use infix '/' arithmetic (e.g. '{{ a / b }}') instead of retired '| divided_by'.",
	modulo: "Use infix '%' arithmetic (e.g. '{{ a % b }}') instead of retired '| modulo'.",
	at_least: "Use '| clamp: min: N' instead of retired '| at_least'.",
	at_most: "Use '| clamp: max: N' instead of retired '| at_most'.",
	date_to_xmlschema: "Use '| date: \"iso\"' instead of retired '| date_to_xmlschema'.",
	date_to_rfc822:
		"Use '| date: \"ddd, DD MMM YYYY HH:mm:ss ZZ\"' instead of retired '| date_to_rfc822'.",
	date_to_string: "Use '| date: \"medium\"' instead of retired '| date_to_string'.",
	date_to_long_string: "Use '| date: \"long\"' instead of retired '| date_to_long_string'.",
});

const THIS_QUERY_REF_RE = /(?:^|[^\p{L}\p{N}_@.-])this(?![\p{L}\p{N}_-])/u;
const LIQUID_TAG_OR_OUTPUT_RE = /\{%-?([\s\S]*?)-?%\}|\{\{-?([\s\S]*?)-?\}\}/g;
const LIQUID_QUOTED_STRING_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
const THIS_IDENTIFIER_RE = /(?:^|[^\p{L}\p{N}_@.-])this(?![\p{L}\p{N}_-])/u;
const LOCATIONS_QUERY_REF_RE =
	/(?:^|[^\p{L}\p{N}_@.-])(?:this|query\.[a-zA-Z_][a-zA-Z0-9_-]*)\.locations(?![a-zA-Z0-9_-])/iu;
const LOCATIONS_LIQUID_REF_RE =
	/(?:^|[^a-zA-Z0-9_-])locations(?![a-zA-Z0-9_-])|\[\s*['"]locations['"]\s*\]/;
const SPATIAL_FILTER_REF_RE = /\|\s*(?:inside|encloses)(?![a-zA-Z0-9_-])/;
const LOOP_TAG_RE = /\{%-?\s*for\b|\{%-?\s*rhizome\b[\s\S]*?\bfor\s+[a-zA-Z_][a-zA-Z0-9_-]*\s+in\b/;

function skipOutputTokenEnd(text: string, openOffset: number): number {
	let quote: '"' | "'" | null = null;
	for (let i = openOffset + 2; i < text.length; i++) {
		const ch = text[i]!;
		if (quote !== null) {
			if (ch === '\\') {
				i++;
				continue;
			}
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '}' && text[i + 1] === '}') {
			return i + 2;
		}
	}
	return text.length;
}

function maskRangesPreservingNewlines(
	text: string,
	baseStart: number,
	baseEnd: number,
	ranges: ReadonlyArray<readonly [number, number]>,
): string {
	if (ranges.length === 0) return text.slice(baseStart, baseEnd);
	let out = '';
	let cursor = baseStart;
	for (const [start, end] of ranges) {
		const clampedStart = Math.max(cursor, start);
		const clampedEnd = Math.min(baseEnd, end);
		if (clampedStart > cursor) {
			out += text.slice(cursor, clampedStart);
		}
		for (let k = clampedStart; k < clampedEnd; k++) {
			const ch = text[k]!;
			out += ch === '\n' || ch === '\r' ? ch : ' ';
		}
		if (clampedEnd > cursor) cursor = clampedEnd;
	}
	if (cursor < baseEnd) {
		out += text.slice(cursor, baseEnd);
	}
	return out;
}

function stripLiquidRawAndComments(source: string): string {
	const masked = maskQueryBlockBodies(source);
	let out = '';
	let cursor = 0;
	while (cursor < masked.length) {
		const tagOpen = masked.indexOf('{%', cursor);
		if (tagOpen === -1) {
			out += masked.slice(cursor);
			break;
		}
		const outOpen = masked.indexOf('{{', cursor);
		if (outOpen !== -1 && outOpen < tagOpen) {
			const outEnd = skipOutputTokenEnd(masked, outOpen);
			out += masked.slice(cursor, outEnd);
			cursor = outEnd;
			continue;
		}
		out += masked.slice(cursor, tagOpen);
		const tagClose = masked.indexOf('%}', tagOpen + 2);
		if (tagClose === -1) {
			out += masked.slice(tagOpen);
			break;
		}
		const tagName = readUndelimitedLiquidTagName(masked, tagOpen + 2, tagClose);
		if (tagName === 'raw') {
			const rawEnd = scanLiquidRawBlockEnd(masked, tagOpen);
			if (rawEnd !== null) {
				cursor = rawEnd;
				continue;
			}
		} else if (tagName === '#') {
			cursor = tagClose + 2;
			continue;
		} else if (tagName === 'rhizome') {
			const openPrefix = /^\{%-?\s*rhizome/.exec(masked.slice(tagOpen, tagClose));
			const scriptBodyStart = openPrefix ? tagOpen + openPrefix[0].length : tagOpen + 2;
			const scriptBodyEnd = masked[tagClose - 1] === '-' ? tagClose - 1 : tagClose;
			const scriptComments = scanRhizomeScriptCommentSpansInRange(
				masked,
				scriptBodyStart,
				scriptBodyEnd,
				{ includeHashLines: true },
			);
			out += maskRangesPreservingNewlines(masked, tagOpen, tagClose + 2, scriptComments);
			cursor = tagClose + 2;
			continue;
		}
		out += masked.slice(tagOpen, tagClose + 2);
		cursor = tagClose + 2;
	}
	return out;
}

function liquidSourceReferencesThis(rawSource: string): boolean {
	if (!rawSource.includes('this')) {
		return false;
	}
	const cleaned = stripLiquidRawAndComments(rawSource);
	LIQUID_TAG_OR_OUTPUT_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LIQUID_TAG_OR_OUTPUT_RE.exec(cleaned)) !== null) {
		const inner = (match[1] ?? match[2] ?? '').replace(LIQUID_QUOTED_STRING_RE, ' ');
		if (THIS_IDENTIFIER_RE.test(inner)) {
			return true;
		}
	}
	return false;
}

/**
 * Checks whether a parsed template, any of its referenced partial/layout files, or any of its
 * extracted `{% query %}` blocks reference the hosting note via `this` or `@this`.
 */
export function parsedTemplateReferencesHost(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	for (const q of parsed.env.queries) {
		if (THIS_QUERY_REF_RE.test(q.query)) {
			return true;
		}
	}
	if (liquidSourceReferencesThis(source)) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (liquidSourceReferencesThis(fileSource)) {
			return true;
		}
	}
	return false;
}

/**
 * Checks whether the stripped root template or any of its referenced partial/layout files
 * contains a Liquid loop tag (`{% for %}`, `{% tablerow %}`, or `{% render '...' for ... %}`).
 */
export function parsedTemplateHasLoopTag(
	rawSource: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	if (LOOP_TAG_RE.test(stripLiquidRawAndComments(rawSource))) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (LOOP_TAG_RE.test(stripLiquidRawAndComments(fileSource))) {
			return true;
		}
	}
	return false;
}

function liquidSourceReferencesLocations(rawSource: string): boolean {
	const cleaned = stripLiquidRawAndComments(rawSource);
	LIQUID_TAG_OR_OUTPUT_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LIQUID_TAG_OR_OUTPUT_RE.exec(cleaned)) !== null) {
		const rawInner = match[1] ?? match[2] ?? '';
		if (/\[\s*['"]locations['"]\s*\]/.test(rawInner)) {
			return true;
		}
		const inner = rawInner.replace(LIQUID_QUOTED_STRING_RE, ' ');
		if (LOCATIONS_LIQUID_REF_RE.test(inner)) {
			return true;
		}
	}
	return false;
}

function liquidSourceReferencesSpatialTopology(rawSource: string): boolean {
	const cleaned = stripLiquidRawAndComments(rawSource);
	LIQUID_TAG_OR_OUTPUT_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LIQUID_TAG_OR_OUTPUT_RE.exec(cleaned)) !== null) {
		const inner = (match[1] ?? match[2] ?? '').replace(LIQUID_QUOTED_STRING_RE, ' ');
		if (SPATIAL_FILTER_REF_RE.test(inner)) {
			return true;
		}
	}
	return false;
}

/**
 * Checks whether a parsed template, any of its partials/layouts, or any extracted `{% query %}`
 * block accesses Stage-2 provenance (`.locations`).
 */
export function parsedTemplateReferencesLocations(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	for (const q of parsed.env.queries) {
		if (LOCATIONS_QUERY_REF_RE.test(q.query)) {
			return true;
		}
	}
	if (liquidSourceReferencesLocations(source)) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (liquidSourceReferencesLocations(fileSource)) {
			return true;
		}
	}
	return false;
}

/**
 * Checks whether a parsed template or any of its partials/layouts invokes spatial containment
 * filters (`| inside` or `| encloses`).
 */
export function parsedTemplateReferencesSpatialTopology(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	if (liquidSourceReferencesSpatialTopology(source)) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (liquidSourceReferencesSpatialTopology(fileSource)) {
			return true;
		}
	}
	return false;
}

const CONTENT_FILTER_REF_RE = /\|\s*content(?![a-zA-Z0-9_-])/;

function liquidSourceReferencesContent(rawSource: string): boolean {
	if (!rawSource.includes('content')) {
		return false;
	}
	const cleaned = stripLiquidRawAndComments(rawSource);
	LIQUID_TAG_OR_OUTPUT_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = LIQUID_TAG_OR_OUTPUT_RE.exec(cleaned)) !== null) {
		const inner = (match[1] ?? match[2] ?? '').replace(LIQUID_QUOTED_STRING_RE, ' ');
		if (CONTENT_FILTER_REF_RE.test(inner)) {
			return true;
		}
	}
	return false;
}

/**
 * Checks whether a parsed template or any of its partials/layouts invokes the `| content` filter.
 */
export function parsedTemplateReferencesContent(
	source: string,
	parsed: ParsedRhizomeTemplate,
): boolean {
	if (liquidSourceReferencesContent(source)) {
		return true;
	}
	for (const fileSource of parsed.env.fileSources.values()) {
		if (liquidSourceReferencesContent(fileSource)) {
			return true;
		}
	}
	return false;
}

/**
 * Returns `true` when `diagnostics` contains at least one fatal `'error'` diagnostic
 * (as opposed to non-fatal `'warning'` or `'hint'` items).
 */
export function hasFatalTemplateDiagnostics(
	diagnostics: readonly { readonly severity: string }[],
): boolean {
	return diagnostics.some((d) => d.severity === 'error');
}

export interface Pass1ParseOptions {
	readonly fromPath?: string | null | undefined;
}

/**
 * Parses the masked root source, validates static partial/layout filenames, and records any
 * Liquid parse error in `env.diagnostics`. Shared by the synchronous Pass 1 entry points so
 * analyzer and render diagnostics cannot drift.
 */
function parseAndValidateRoot(
	liquid: Liquid,
	source: string,
	env: QueryTagEnvironment,
	options?: Pass1ParseOptions,
): Template[] | null {
	let templates: Template[] | null = null;

	try {
		templates = liquid.parse(maskQueryBlockBodies(source));
		validateStaticPartialAndLayoutFilenames(source, env, templates, null);
		validateQueriesNotInLoop(source, env, templates, null, false);
		validateDirectInteractiveTagsNotInLoop(source, env, templates, null, false);
		validateNoTargetTagWithPinnedFrom(source, env, templates, null, options?.fromPath);
	} catch (err: unknown) {
		env.diagnostics.push(
			extractLiquidErrorDiagnostic(
				source,
				err,
				'TEMPLATE_SYNTAX_ERROR',
				'Check that all Liquid tags (`{% ... %}`) and output expressions (`{{ ... }}`) are balanced and closed.',
				env.fileSources,
			),
		);
	}

	return templates;
}

/**
 * Runs synchronous root Pass 1 (static Liquid parse and `{% query %}` block extraction
 * on the root codeblock source only) without executing any vault queries or loading
 * external partial/layout files. Used by the synchronous CodeMirror 6 editor analyzer.
 */
export function parseRhizomeTemplatePass1(
	source: string,
	folders?: TemplateFolderConfig,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
	options?: Pass1ParseOptions,
): ParsedRhizomeTemplate {
	const env = createQueryTagEnvironment();
	const liquid = createRhizomeLiquidInstance(env, source, folders, readTemplateFile);
	const templates = parseAndValidateRoot(liquid, source, env, options);

	return { liquid, env, templates };
}

interface AnalysisLiquidCache {
	readonly liquid: Liquid;
}

let analysisLiquidCache: AnalysisLiquidCache | null = null;
let analysisBinding: QueryTagBinding | null = null;

/**
 * Runs the synchronous root Pass 1 used by the CodeMirror 6 editor analyzer, reusing one
 * configured `Liquid` instance across calls so keystroke-driven analysis does not rebuild the
 * filesystem, operators, tokenizer extensions, tags, and filters on every cache miss.
 */
export function parseRhizomeTemplatePass1ForAnalysis(
	source: string,
	options?: Pass1ParseOptions,
): ParsedRhizomeTemplate {
	const env = createQueryTagEnvironment();
	analysisBinding = { env, originalSource: source };

	if (analysisLiquidCache === null) {
		const fileSources = new Map<string, string>();
		analysisLiquidCache = {
			liquid: buildRhizomeLiquidInstance(() => {
				if (analysisBinding === null) {
					throw new Error('Analysis Liquid binding was not initialized.');
				}
				return analysisBinding;
			}, fileSources),
		};
	}

	const liquid = analysisLiquidCache.liquid;
	const templates = parseAndValidateRoot(liquid, source, env, options);

	return { liquid, env, templates };
}

interface InspectableTag {
	readonly name: string;
	readonly token: Tag['token'];
	readonly file?: unknown;
	readonly forBinding?: unknown;
	readonly templates?: Template[];
	readonly branches?: unknown;
	readonly elseTemplates?: Template[];
}

function getInFileChildTemplates(tag: InspectableTag): Template[] {
	const children: Template[] = [];
	if (Array.isArray(tag.templates)) {
		children.push(...tag.templates);
	}
	if (Array.isArray(tag.branches)) {
		for (const rawBranch of tag.branches as unknown[]) {
			if (rawBranch && typeof rawBranch === 'object') {
				const branchTemplates = (rawBranch as { templates?: unknown }).templates;
				if (Array.isArray(branchTemplates)) {
					children.push(...(branchTemplates as Template[]));
				}
			}
		}
	}
	if (Array.isArray(tag.elseTemplates)) {
		children.push(...tag.elseTemplates);
	}
	return children;
}

export function normalizeLookupCacheKey(kind: 'layout' | 'render', rawFile: string): string {
	const trimmed = rawFile.trim().replace(/\\/g, '/').replace(/^\/+/, '');
	const withoutExt = trimmed.toLowerCase().endsWith('.md')
		? trimmed.slice(0, trimmed.length - 3)
		: trimmed;
	return `${kind}:${withoutExt}`;
}

function writeLiquidLookupAliasCache(
	liquid: Liquid,
	kind: 'layout' | 'render',
	rawFile: string,
	templates: Template[],
): void {
	const cache = (liquid.options as { cache?: { write?: (k: string, v: unknown) => void } }).cache;
	if (!cache || typeof cache.write !== 'function') {
		return;
	}
	const lookupPrefix = kind === 'layout' ? 'layouts' : 'partials';
	cache.write(`${lookupPrefix}:${rawFile}`, templates);
}

function resolveTemplateNodeFileSpan(
	rootSource: string,
	env: QueryTagEnvironment,
	currentFile: string | null,
	token: { begin?: unknown; end?: unknown; input?: unknown } | undefined,
): SourceSpan | null {
	if (!token || typeof token.begin !== 'number' || typeof token.end !== 'number') {
		return null;
	}
	const targetSource =
		currentFile !== null
			? (env.fileSources.get(currentFile) ??
				(typeof token.input === 'string' ? token.input : null))
			: rootSource;
	if (typeof targetSource !== 'string') {
		return null;
	}
	return offsetRangeToSourceSpan(targetSource, token.begin, Math.max(token.begin + 1, token.end));
}

function recordDynamicFilenameDiagnostic(
	rootSource: string,
	env: QueryTagEnvironment,
	currentFile: string | null,
	tag: InspectableTag,
): void {
	const span = resolveTemplateNodeFileSpan(rootSource, env, currentFile, tag.token);
	const inFileSuffix = currentFile !== null ? ` (in '${currentFile}')` : '';
	const alreadyReported = env.diagnostics.some(
		(d) => d.file === currentFile && d.span?.startOffset === span?.startOffset,
	);
	if (!alreadyReported) {
		env.diagnostics.push(
			Object.freeze({
				code: 'TEMPLATE_SYNTAX_ERROR',
				severity: 'error',
				issue: `Dynamic or variable filename in '${tag.token.getText()}' is not supported; '{% ${tag.name} %}' requires a static quoted string filename${inFileSuffix}.`,
				hint: `Pass a static quoted string literal to '{% ${tag.name} '...' %}'.`,
				span,
				file: currentFile,
			}),
		);
	}
}

function validateStaticPartialAndLayoutFilenames(
	rootSource: string,
	env: QueryTagEnvironment,
	templates: readonly Template[],
	currentFile: string | null,
): void {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) {
			continue;
		}
		const tag = tpl as unknown as InspectableTag;
		if (tag.name === 'layout' || tag.name === 'render') {
			if (tag.name === 'layout' && Array.isArray(tag.templates)) {
				validateStaticPartialAndLayoutFilenames(
					rootSource,
					env,
					tag.templates,
					currentFile,
				);
			}
			if (tag.file !== undefined && typeof tag.file !== 'string') {
				recordDynamicFilenameDiagnostic(rootSource, env, currentFile, tag);
			}
			continue;
		}
		const nested = getInFileChildTemplates(tag);
		if (nested.length > 0) {
			validateStaticPartialAndLayoutFilenames(rootSource, env, nested, currentFile);
		}
	}
}

function findFirstTargetTagNode(templates: readonly Template[]): InspectableTag | null {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) {
			continue;
		}
		const tag = tpl as unknown as InspectableTag;
		if (tag.name === 'target') {
			return tag;
		}
		const children = getInFileChildTemplates(tag);
		if (children.length > 0) {
			const hit = findFirstTargetTagNode(children);
			if (hit !== null) {
				return hit;
			}
		}
	}
	return null;
}

/**
 * Returns `true` when `parsed` is a `CreateBlock` — i.e., its compiled root template tree
 * or any transitively referenced `{% layout %}` / `{% render %}` file contains at least one
 * `{% target %}` tag.
 */
export function parsedTemplateHasTargetTag(parsed: ParsedRhizomeTemplate): boolean {
	if (parsed.templates !== null && findFirstTargetTagNode(parsed.templates) !== null) {
		return true;
	}
	for (const entry of parsed.env.visitedFiles.values()) {
		if (findFirstTargetTagNode(entry.templates) !== null) {
			return true;
		}
	}
	return false;
}

function validateNoTargetTagWithPinnedFrom(
	rootSource: string,
	env: QueryTagEnvironment,
	templates: readonly Template[],
	currentFile: string | null,
	fromPath: string | null | undefined,
): void {
	if (typeof fromPath !== 'string' || fromPath.trim().length === 0) {
		return;
	}
	const targetTag = findFirstTargetTagNode(templates);
	if (targetTag === null) {
		return;
	}
	const span = resolveTemplateNodeFileSpan(rootSource, env, currentFile, targetTag.token);
	const inFileSuffix = currentFile !== null ? ` (in '${currentFile}')` : '';
	const already = env.diagnostics.some(
		(d) =>
			d.code === 'TEMPLATE_SYNTAX_ERROR' &&
			d.file === currentFile &&
			d.span?.startOffset === span?.startOffset,
	);
	if (!already) {
		env.diagnostics.push(
			Object.freeze({
				code: 'TEMPLATE_SYNTAX_ERROR',
				severity: 'error',
				issue: `Cannot combine opening-fence 'from "${fromPath}"' with '{% target %}'${inFileSuffix}.`,
				hint: "Remove 'from \"...\"' from the opening fence to create/edit a target note, or remove '{% target %}' to render with a pinned 'this' host.",
				span,
				file: currentFile,
			}),
		);
	}
}

async function walkTemplateTreePass1(
	rootSource: string,
	parsed: ParsedRhizomeTemplate,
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
		if (!(tpl instanceof Tag)) {
			continue;
		}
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
			if (rawFile === undefined) {
				// e.g. {% layout none %}
				continue;
			}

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
				const isMissingFile =
					err instanceof Error &&
					(err.message.includes('ENOENT') ||
						err.message.includes('Failed to lookup') ||
						err.message.includes('illegal file path'));
				const diagCode: TemplateDiagnosticCode = isMissingFile
					? 'TEMPLATE_RENDER_ERROR'
					: 'TEMPLATE_SYNTAX_ERROR';
				const rawErrFile =
					LiquidError.is(err) &&
					err.token &&
					typeof (err.token as { file?: unknown }).file === 'string' &&
					(err.token as { file: string }).file.trim().length > 0
						? (err.token as { file: string }).file.trim()
						: null;
				const diag = extractLiquidErrorDiagnostic(
					rootSource,
					err,
					diagCode,
					diagCode === 'TEMPLATE_RENDER_ERROR'
						? 'Verify the referenced template file exists inside the configured vault folder.'
						: 'Check that all Liquid tags (`{% ... %}`) and output expressions (`{{ ... }}`) are balanced and closed.',
					parsed.env.fileSources,
					rawErrFile ?? currentFile,
				);
				const fallbackSpan =
					diag.span ??
					resolveTemplateNodeFileSpan(rootSource, parsed.env, currentFile, tag.token);
				parsed.env.diagnostics.push(
					Object.freeze({
						...diag,
						span: fallbackSpan,
						file: diag.file ?? currentFile,
					}),
				);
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
				const entry = {
					templates: childTemplates,
					resolvedFile: resolvedChildFile,
				};
				if (childIndirectLoop) {
					indirectLoopFiles.set(canonicalKey, entry);
				}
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
	const parsed = parseRhizomeTemplatePass1(source, folders, readTemplateFile, options);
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
	parsed.env.pass1Complete = true;
	return parsed;
}

const parsedTemplateRenderChains = new WeakMap<ParsedRhizomeTemplate, Promise<unknown>>();

/**
 * Optional hooks and mode flags for `renderParsedRhizomeTemplate` used by `rhizome-sample`.
 */
export interface RenderParsedTemplateOptions {
	/**
	 * When `true` (`rhizome-sample` mode), query compilation/DAG errors do not abort Pass 2;
	 * failed queries bind to `[]` so healthy queries and the template body still render.
	 */
	readonly allowFailedQueries?: boolean | undefined;
	/**
	 * Optional sampled static query payload bound into Liquid root scope after `uncutQueryPaths`
	 * have been recorded from the full unsampled `payload`.
	 */
	readonly effectiveStaticPayload?: Readonly<Record<string, unknown[]>> | undefined;
	/**
	 * Optional Pass-1.5 cutoff callout override (`""` or pre-formatted callouts) used when
	 * `rhizome-sample` has already applied effective cutoff vs. sample precedence.
	 */
	readonly precomputedStaticCalloutsMarkdown?: string | undefined;
	/**
	 * Optional Pass-2 lazy row transformer used by `rhizome-sample` to sample lazy `@this`
	 * queries against `LinkedPaths` and control cutoff callout emission.
	 */
	readonly transformLazyRows?:
		| ((
				queryBlock: ExtractedQueryBlock,
				rawRows: unknown[],
				lazyOptions: TemplateLazyQueryOptions,
		  ) => {
				readonly effectiveRows: unknown[];
				readonly calloutMarkdown: string;
		  })
		| undefined;
	/**
	 * When `true`, `pass15Queries` have already been compiled and DAG-validated upstream by
	 * `runVaultQuery` (`allExtractedQueriesExecutable`), skipping redundant re-compilation.
	 */
	readonly staticQueriesPrevalidated?: boolean | undefined;
	/**
	 * Optional AST-keyed size and partial error stack collector attached during `rhizome-sample` Pass 2.
	 */
	readonly telemetry?: RenderTelemetryCollector | undefined;
}

/**
 * Runs Pass 2 (Liquid template rendering against a pre-fetched query `payload`) using
 * the AST and environment produced by `parseRhizomeTemplatePass1`.
 *
 * @remarks
 * (spec-change, 2026-11-24) Per `docs/spec/Extended Explain Plan.md` §2.2, production renders
 * short-circuit with `ok: false` whenever any static or reached lazy query fails compilation
 * or DAG validation, while `rhizome-sample` (`allowFailedQueries: true`) binds failed queries
 * to `[]` so Sample Preview still renders.
 *
 * SUPERSEDED (bugfix, 2026-10-30): Serializes concurrent Pass 2 renders on the same
 * `ParsedRhizomeTemplate` instance via a `WeakMap` promise chain so overlapping
 * async renders cannot clobber `parsed.env.payload` while awaiting partials or layouts.
 */
export async function renderParsedRhizomeTemplate(
	source: string,
	parsed: ParsedRhizomeTemplate,
	payload: Readonly<Record<string, unknown[]>>,
	runtimeContext?: TemplateRuntimeContext,
	lazyRunQueries?: (
		queries: Readonly<Record<string, string>>,
		lazyOptions?: TemplateLazyQueryOptions,
	) => Promise<Record<string, unknown[]>>,
	options?: RenderParsedTemplateOptions,
): Promise<TemplateRenderResult> {
	const queries: readonly ExtractedQueryBlock[] = Object.freeze([...parsed.env.queries]);

	if (hasFatalTemplateDiagnostics(parsed.env.diagnostics) || parsed.templates === null) {
		const frozenDiags = Object.freeze([...parsed.env.diagnostics]);
		return Object.freeze({
			ok: false,
			markdown: formatTemplateDiagnosticsMarkdown(
				source,
				frozenDiags,
				parsed.env.fileSources,
			),
			queries,
			diagnostics: frozenDiags,
		});
	}

	const templates = parsed.templates;
	const previousRender = parsedTemplateRenderChains.get(parsed) ?? Promise.resolve();
	const allowFailedQueries = options?.allowFailedQueries === true;

	const executePass2 = async (): Promise<TemplateRenderResult> => {
		const activeBudget = resolveTemplateRenderBudget(runtimeContext);
		parsed.env.uncutQueryPaths.clear();
		parsed.env.lazyCutoffCallouts.length = 0;
		parsed.env.lazyQueryNames = null;
		parsed.env.runLazyQuery = null;

		let rootScope: Record<string, unknown> | null = null;
		try {
			const rawSafePayload: Readonly<Record<string, unknown[]>> =
				payload && typeof payload === 'object' ? payload : Object.freeze({});
			const isNewNoteLazyMode =
				runtimeContext?.trigger === 'newNote' &&
				runtimeContext?.hostPinned !== true &&
				typeof lazyRunQueries === 'function';
			const partitioned = isNewNoteLazyMode ? partitionNewNoteQueries(queries) : null;
			const pass15Queries = partitioned ? partitioned.staticQueries : queries;

			const hasLazyQueries = Boolean(partitioned && partitioned.lazyQueryNames.size > 0);
			const skipStaticRecompile =
				options?.staticQueriesPrevalidated === true && !hasLazyQueries;

			const queryErrorsByName =
				!allowFailedQueries && !skipStaticRecompile && queries.length > 0
					? analyzeExtractedQueryErrorsByName(
							source,
							queries,
							parsed.env.fileSources,
							runtimeContext,
						)
					: null;

			if (!allowFailedQueries && queryErrorsByName !== null) {
				const staticErrors = flattenQueryErrors(pass15Queries, queryErrorsByName);
				if (staticErrors.length > 0) {
					return Object.freeze({
						ok: false,
						markdown: formatTemplateDiagnosticsMarkdown(
							source,
							staticErrors,
							parsed.env.fileSources,
						),
						queries,
						diagnostics: staticErrors,
					});
				}
				const omittedStaticDiags: TemplateDiagnostic[] = [];
				for (const q of pass15Queries) {
					if (!Object.prototype.hasOwnProperty.call(rawSafePayload, q.name)) {
						omittedStaticDiags.push(createOmittedQueryDiagnostic(q));
					}
				}
				if (omittedStaticDiags.length > 0) {
					const frozenOmitted = Object.freeze(omittedStaticDiags);
					return Object.freeze({
						ok: false,
						markdown: formatTemplateDiagnosticsMarkdown(
							source,
							frozenOmitted,
							parsed.env.fileSources,
						),
						queries,
						diagnostics: frozenOmitted,
					});
				}
			}

			const emptyFrozenRows: unknown[] = Object.freeze([]) as unknown as unknown[];
			let safePayload = rawSafePayload;
			if (allowFailedQueries && pass15Queries.length > 0) {
				let needsFallback = false;
				for (const q of pass15Queries) {
					if (!Object.prototype.hasOwnProperty.call(rawSafePayload, q.name)) {
						needsFallback = true;
						break;
					}
				}
				if (needsFallback) {
					const normalizedPayload = Object.assign(
						Object.create(null) as Record<string, unknown[]>,
						rawSafePayload,
					);
					for (const q of pass15Queries) {
						if (!Object.prototype.hasOwnProperty.call(normalizedPayload, q.name)) {
							normalizedPayload[q.name] = emptyFrozenRows;
						}
					}
					safePayload = Object.freeze(normalizedPayload);
				}
			}

			for (const q of pass15Queries) {
				if (Object.prototype.hasOwnProperty.call(safePayload, q.name)) {
					parsed.env.uncutQueryPaths.set(
						q.name,
						extractMatchedDocumentPaths(safePayload[q.name]),
					);
				}
			}

			let staticInputForLiquid = options?.effectiveStaticPayload ?? safePayload;
			if (allowFailedQueries && options?.effectiveStaticPayload && pass15Queries.length > 0) {
				const withFallbacks = Object.assign(
					Object.create(null) as Record<string, unknown[]>,
					options.effectiveStaticPayload,
				);
				for (const q of pass15Queries) {
					if (!Object.prototype.hasOwnProperty.call(withFallbacks, q.name)) {
						withFallbacks[q.name] = emptyFrozenRows;
					}
				}
				staticInputForLiquid = Object.freeze(withFallbacks);
			}

			let resolvedPass15Queries: readonly ExtractedQueryBlock[] = pass15Queries;
			if (parsed.env.dynamicCutoffExprs.size > 0 && pass15Queries.length > 0) {
				const evalRootScope = buildRhizomeTemplateContext(
					staticInputForLiquid,
					runtimeContext,
				);
				const evalCtx = new Context(
					evalRootScope,
					parsed.liquid.options,
					{ globals: evalRootScope },
					{ liquid: parsed.liquid },
				);
				const nextQueries: ExtractedQueryBlock[] = [];
				for (const q of pass15Queries) {
					const dynExpr = parsed.env.dynamicCutoffExprs.get(q.name);
					if (dynExpr !== undefined) {
						const dynCutoff = await resolveDynamicQueryCutoff(
							dynExpr,
							evalCtx,
							q.name,
							q.headerSpan,
							q.file ?? null,
						);
						nextQueries.push(Object.freeze({ ...q, cutoff: dynCutoff }));
					} else {
						nextQueries.push(q);
					}
				}
				resolvedPass15Queries = nextQueries;
			}

			const cutoffApp =
				options?.precomputedStaticCalloutsMarkdown !== undefined
					? {
							effectivePayload: staticInputForLiquid,
							calloutsMarkdown: options.precomputedStaticCalloutsMarkdown,
						}
					: applyQueryCutoffs(
							resolvedPass15Queries,
							staticInputForLiquid,
							runtimeContext,
						);
			const baseEffectivePayload = cutoffApp.effectivePayload;
			const calloutsMarkdown = cutoffApp.calloutsMarkdown;

			let effectivePayload = baseEffectivePayload;
			if (partitioned && partitioned.lazyQueryNames.size > 0) {
				const seededPayload: Record<string, unknown[]> = Object.assign(
					Object.create(null) as Record<string, unknown[]>,
					baseEffectivePayload,
				);
				for (const lazyName of partitioned.lazyQueryNames) {
					seededPayload[lazyName] = emptyFrozenRows;
				}
				effectivePayload = Object.freeze(seededPayload);
			}
			parsed.env.payload = extractUserQueryMap(effectivePayload);

			if (partitioned && partitioned.lazyQueryNames.size > 0 && lazyRunQueries) {
				const queryBlockByName = new Map<string, ExtractedQueryBlock>();
				for (const q of queries) {
					queryBlockByName.set(q.name, q);
				}
				parsed.env.lazyQueryNames = partitioned.lazyQueryNames;
				parsed.env.runLazyQuery = async (name, queryText, lazyOpts) => {
					const qBlock = queryBlockByName.get(name);
					if (!allowFailedQueries && queryErrorsByName !== null) {
						const lazyErrs = queryErrorsByName.get(name);
						if (lazyErrs && lazyErrs.length > 0) {
							throw new MultiTemplateDiagnosticError(lazyErrs);
						}
					}
					const rawRes = await lazyRunQueries(
						Object.freeze({ [name]: queryText }),
						lazyOpts,
					);
					if (
						!rawRes ||
						typeof rawRes !== 'object' ||
						!Object.prototype.hasOwnProperty.call(rawRes, name)
					) {
						if (!allowFailedQueries && qBlock) {
							throw new MultiTemplateDiagnosticError([
								createOmittedQueryDiagnostic(qBlock),
							]);
						}
						return {
							matched: false,
							rawRows: [],
							effectiveRows: emptyFrozenRows,
							calloutMarkdown: '',
						};
					}
					const candidateRows = rawRes[name];
					const rawRows = Array.isArray(candidateRows) ? candidateRows : [];
					parsed.env.uncutQueryPaths.set(name, extractMatchedDocumentPaths(rawRows));
					if (!qBlock) {
						return {
							matched: true,
							rawRows,
							effectiveRows: rawRows,
							calloutMarkdown: '',
						};
					}
					if (options?.transformLazyRows) {
						const transformed = options.transformLazyRows(qBlock, rawRows, lazyOpts);
						return {
							matched: true,
							rawRows,
							effectiveRows: transformed.effectiveRows,
							calloutMarkdown: transformed.calloutMarkdown,
						};
					}
					const effectiveQBlock =
						lazyOpts.cutoffOverride !== undefined
							? Object.freeze({ ...qBlock, cutoff: lazyOpts.cutoffOverride })
							: qBlock;
					const cutoffRes = applyQueryCutoffs(
						[effectiveQBlock],
						{ [name]: rawRows },
						runtimeContext,
					);
					const effectiveRows = cutoffRes.effectivePayload[name] ?? rawRows;
					return {
						matched: true,
						rawRows,
						effectiveRows,
						calloutMarkdown: cutoffRes.calloutsMarkdown,
					};
				};
			}

			rootScope = buildRhizomeTemplateContext(effectivePayload, runtimeContext);
			if (options?.telemetry) {
				attachRenderTelemetryCollector(rootScope, options.telemetry);
			}
			const renderedRaw: unknown = await parsed.liquid.render(templates, rootScope, {
				globals: rootScope,
				renderLimit: activeBudget.renderLimitMs,
				memoryLimit: activeBudget.memoryLimit,
			});
			const renderedMarkdown = typeof renderedRaw === 'string' ? renderedRaw : '';
			const allCallouts = [calloutsMarkdown, ...parsed.env.lazyCutoffCallouts]
				.filter((s) => s.length > 0)
				.join('\n\n');
			const finalMarkdown =
				allCallouts.length === 0
					? renderedMarkdown
					: renderedMarkdown.trim().length === 0
						? allCallouts
						: `${allCallouts}\n\n${renderedMarkdown}`;
			checkFilterOutputSize(finalMarkdown.length, activeBudget.maxOutputChars);

			const targetState = readTemplateTargetState(rootScope);
			let finalCursorSelections: readonly CursorSelectionRange[] | undefined;
			if (targetState && !targetState.isReactive) {
				const rawRanges = targetState.cursorSelections;
				if (allCallouts.length === 0 || rawRanges.length === 0) {
					finalCursorSelections = rawRanges;
				} else if (renderedMarkdown.trim().length === 0) {
					const clamped = Object.freeze({
						anchor: allCallouts.length,
						head: allCallouts.length,
					});
					finalCursorSelections = Object.freeze(rawRanges.map(() => clamped));
				} else {
					const prefixDelta = allCallouts.length + 2;
					finalCursorSelections = Object.freeze(
						rawRanges.map((r) =>
							Object.freeze({
								anchor: r.anchor + prefixDelta,
								head: r.head + prefixDelta,
							}),
						),
					);
				}
				targetState.cursorSelections = finalCursorSelections;
			}
			if (targetState?.hasFrontmatterMutations) {
				const stagedFmChars = measureSerializedFrontmatterCharsBounded(
					targetState.frontmatterSnapshot,
					activeBudget.maxOutputChars,
				);
				checkFilterOutputSize(
					finalMarkdown.length + stagedFmChars,
					activeBudget.maxOutputChars,
				);
			}
			const newNoteFields =
				targetState?.trigger === 'newNote'
					? {
							targetPath: targetState.targetPath,
							tabMode: targetState.tabMode,
							targetReached: targetState.targetReached,
							targetMode: targetState.targetMode,
							targetMarkers: targetState.targetMarkers,
							targetSkipped: targetState.targetSkipped,
							frontmatter: targetState.frontmatterSnapshot,
							hasFrontmatterMutations: targetState.hasFrontmatterMutations,
						}
					: {};

			const pass1NonFatal = parsed.env.diagnostics.filter((d) => d.severity !== 'error');
			const runtimeDiags = targetState?.runtimeDiagnostics ?? [];
			const mergedNonFatal =
				runtimeDiags.length > 0 ? [...pass1NonFatal, ...runtimeDiags] : pass1NonFatal;
			const contentReadPathsField =
				targetState && targetState.contentReadPaths.size > 0
					? { contentReadPaths: Object.freeze([...targetState.contentReadPaths]) }
					: {};
			const cursorSelectionsField =
				finalCursorSelections !== undefined
					? { cursorSelections: finalCursorSelections }
					: {};
			return Object.freeze({
				ok: true,
				markdown: finalMarkdown,
				queries,
				diagnostics: Object.freeze(mergedNonFatal),
				...newNoteFields,
				...contentReadPathsField,
				...cursorSelectionsField,
			});
		} catch (err: unknown) {
			if (isTemplateInteractiveCancelledError(err)) {
				const cancelledTarget = rootScope ? readTemplateTargetState(rootScope) : null;
				cancelledTarget?.claimRegistry?.release?.(cancelledTarget.blockIndex);
				return Object.freeze({
					ok: false,
					cancelled: true,
					markdown: '',
					queries,
					diagnostics: Object.freeze([]),
				});
			}
			const unwrappedMulti =
				err instanceof MultiTemplateDiagnosticError
					? err
					: LiquidError.is(err) &&
						  err.originalError instanceof MultiTemplateDiagnosticError
						? err.originalError
						: null;
			if (unwrappedMulti !== null) {
				const frozenDiags = unwrappedMulti.templateDiagnostics;
				return Object.freeze({
					ok: false,
					markdown: formatTemplateDiagnosticsMarkdown(
						source,
						frozenDiags,
						parsed.env.fileSources,
					),
					queries,
					diagnostics: frozenDiags,
				});
			}
			const renderDiag = extractLiquidErrorDiagnostic(
				source,
				err,
				'TEMPLATE_RENDER_ERROR',
				'Verify the template expressions and filter arguments inside this codeblock.',
				parsed.env.fileSources,
				null,
				activeBudget,
			);
			const frozenDiags = Object.freeze([renderDiag]);
			return Object.freeze({
				ok: false,
				markdown: formatTemplateDiagnosticsMarkdown(
					source,
					frozenDiags,
					parsed.env.fileSources,
				),
				queries,
				diagnostics: frozenDiags,
			});
		} finally {
			parsed.env.lazyQueryNames = null;
			parsed.env.runLazyQuery = null;
			parsed.env.lazyCutoffCallouts.length = 0;
			parsed.env.uncutQueryPaths.clear();
		}
	};

	const currentRender = previousRender.then(executePass2, executePass2);
	parsedTemplateRenderChains.set(parsed, currentRender);
	return currentRender;
}

/**
 * Executes a `rhizome` LiquidJS template in two passes:
 * 1. **Pass 1 (Static Parse & Extract):** Parses the Liquid AST across the root codeblock and any
 *    referenced `{% layout %}` / `{% render %}` files, validates `{% query <name> [cutoff: <int>] %}`
 *    blocks, and rejects duplicate `<name>` definitions, loop-nested queries, or circular file
 *    references before touching the vault.
 * 2. **Pass 2 (Single-Pass / Hybrid Lazy Vault Query & Render):** Validates static query compilation
 *    and DAG dependencies, executes static queries in Pass 1.5 (and in `"newNote"` mode defers
 *    `@this.*` queries and their `@query.*` dependents to Pass 2), then renders the Liquid template.
 */
/**
 * Executes Pass 1.5 (static queries) and Pass 2 (rendering) on an already Pass-1-parsed
 * {@link ParsedRhizomeTemplate}.
 */
export async function renderPreparsedRhizomeTemplate(
	source: string,
	parsed: ParsedRhizomeTemplate,
	callbacks: TemplateExecutionCallbacks,
): Promise<TemplateRenderResult> {
	const queries: readonly ExtractedQueryBlock[] = Object.freeze([...parsed.env.queries]);

	if (hasFatalTemplateDiagnostics(parsed.env.diagnostics) || parsed.templates === null) {
		const frozenDiags = Object.freeze([...parsed.env.diagnostics]);
		return Object.freeze({
			ok: false,
			markdown: formatTemplateDiagnosticsMarkdown(
				source,
				frozenDiags,
				parsed.env.fileSources,
			),
			queries,
			diagnostics: frozenDiags,
		});
	}

	try {
		const hasPinnedFrom =
			callbacks.runtimeContext?.hostPinned === true ||
			(typeof callbacks.fromPath === 'string' && callbacks.fromPath.length > 0);
		const isNewNoteVirtualHost =
			callbacks.runtimeContext?.trigger === 'newNote' && !hasPinnedFrom;
		const pass15Queries = isNewNoteVirtualHost
			? partitionNewNoteQueries(queries).staticQueries
			: queries;

		if (pass15Queries.length > 0) {
			const queryErrorsByName = analyzeExtractedQueryErrorsByName(
				source,
				queries,
				parsed.env.fileSources,
				callbacks.runtimeContext,
			);
			const staticErrors = flattenQueryErrors(pass15Queries, queryErrorsByName);
			if (staticErrors.length > 0) {
				return Object.freeze({
					ok: false,
					markdown: formatTemplateDiagnosticsMarkdown(
						source,
						staticErrors,
						parsed.env.fileSources,
					),
					queries,
					diagnostics: staticErrors,
				});
			}
		}

		const payload: Record<string, unknown[]> = Object.create(null) as Record<string, unknown[]>;
		const queryMap = Object.create(null) as Record<string, string>;
		for (const q of pass15Queries) {
			queryMap[q.name] = q.query;
		}
		const sourcePath =
			typeof callbacks.fromPath === 'string' && callbacks.fromPath.length > 0
				? callbacks.fromPath
				: callbacks.runtimeContext?.sourcePath;
		const hasSourcePath =
			!isNewNoteVirtualHost && typeof sourcePath === 'string' && sourcePath.length > 0;
		const hasQueries = Object.keys(queryMap).length > 0;

		if (typeof callbacks.resolveHost === 'function') {
			if (hasQueries) {
				const rawPayload = await callbacks.runQueries(Object.freeze(queryMap));
				if (rawPayload && typeof rawPayload === 'object') {
					Object.assign(payload, rawPayload);
				}
			}
			if (hasSourcePath) {
				const hostMatch = await callbacks.resolveHost(sourcePath);
				payload[HOST_QUERY_KEY] = hostMatch ? [hostMatch] : [];
			}
		} else if (hasQueries || hasSourcePath) {
			const rawPayload = await callbacks.runQueries(Object.freeze(queryMap));
			if (rawPayload && typeof rawPayload === 'object') {
				Object.assign(payload, rawPayload);
			}
		}

		const baseRuntimeCtx =
			hasPinnedFrom && callbacks.runtimeContext
				? { ...callbacks.runtimeContext, hostPinned: true }
				: callbacks.runtimeContext;
		const effectiveRuntimeContext =
			callbacks.folders !== undefined
				? {
						...baseRuntimeCtx,
						...(baseRuntimeCtx?.rhizomeFolder === undefined &&
						callbacks.folders.rhizomeFolder !== undefined
							? { rhizomeFolder: callbacks.folders.rhizomeFolder }
							: {}),
						...(baseRuntimeCtx?.configDir === undefined &&
						callbacks.folders.configDir !== undefined
							? { configDir: callbacks.folders.configDir }
							: {}),
					}
				: baseRuntimeCtx;

		return await renderParsedRhizomeTemplate(
			source,
			parsed,
			payload,
			effectiveRuntimeContext,
			isNewNoteVirtualHost
				? (qMap, lazyOpts) => callbacks.runQueries(qMap, lazyOpts)
				: undefined,
		);
	} catch (err: unknown) {
		const renderDiag = extractLiquidErrorDiagnostic(
			source,
			err,
			'TEMPLATE_RENDER_ERROR',
			'Verify the template expressions and filter arguments inside this codeblock.',
			parsed.env.fileSources,
			null,
			resolveTemplateRenderBudget(callbacks.runtimeContext),
		);
		const frozenDiags = Object.freeze([renderDiag]);
		return Object.freeze({
			ok: false,
			markdown: formatTemplateDiagnosticsMarkdown(
				source,
				frozenDiags,
				parsed.env.fileSources,
			),
			queries,
			diagnostics: frozenDiags,
		});
	}
}

export async function renderRhizomeTemplate(
	source: string,
	callbacks: TemplateExecutionCallbacks,
): Promise<TemplateRenderResult> {
	const parsed = await parseRhizomeTemplatePass1Async(
		source,
		callbacks.folders,
		callbacks.readTemplateFile,
		callbacks.fromPath !== undefined ? { fromPath: callbacks.fromPath } : undefined,
	);
	return renderPreparsedRhizomeTemplate(source, parsed, callbacks);
}
