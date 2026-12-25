import { formatSourceCaretSnippet, type SourceSpan } from '@core/search';
import { LiquidError } from 'liquidjs';
import { isQueryDiagnosticCode } from './query-diagnostics';
import { offsetRangeToSourceSpan } from './query-tag';
import {
	formatMemoryLimitMessage,
	formatRenderTimeLimitMessage,
	TEMPLATE_MEMORY_LIMIT_HINT,
	TEMPLATE_RENDER_TIME_LIMIT_HINT,
} from './render-limits';
import { TaggedTemplateDiagnosticError } from './target-tag';
import type { RenderBudget, TemplateDiagnostic, TemplateDiagnosticCode } from './types';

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
	strikethrough: "Use '| strike' instead of '| strikethrough'.",
});

function resolveRetiredSyntaxHint(rawMessage: string): string | null {
	const retiredTagMatch = /tag "([^"]+)" not found/i.exec(rawMessage);
	if (retiredTagMatch) {
		const unknownTag = retiredTagMatch[1]!;
		if (unknownTag === 'liquid')
			return "Use '{% rhizome %}' instead of retired '{% liquid %}'.";
		if (unknownTag === 'include') {
			return "Use '{% render \"...\" %}' instead of retired '{% include %}'.";
		}
		if (unknownTag === 'unless' || unknownTag === 'endunless') {
			return "Use '{% if not (...) %}' instead of retired '{% unless %}'.";
		}
		if (unknownTag === 'case' || unknownTag === 'when' || unknownTag === 'endcase') {
			return "Use '{% if ... %} ... {% elsif ... %} ... {% else %}' instead of retired '{% case %}' / '{% when %}'.";
		}
		if (unknownTag === 'comment' || unknownTag === 'endcomment') {
			return "Use inline '{% # ... %}' comments (or '# ...' lines inside '{% rhizome %}') instead of retired '{% comment %}'.";
		}
		if (unknownTag === 'endrhizome') {
			return "'{% rhizome ... %}' is a single multi-line tag closed by '%}', not '{% endrhizome %}'.";
		}
		if (unknownTag === 'targetPath') {
			return "Use '{% target ... %}' instead of '{% targetPath %}', and move 'active' / 'closed' onto the opening '```rhizome' fence.";
		}
		if (
			unknownTag === 'tablerow' ||
			unknownTag === 'cycle' ||
			unknownTag === 'increment' ||
			unknownTag === 'decrement'
		) {
			return `'${unknownTag}' is retired in Rhizome; use '{% for %}' with '@loop' or '{% assign (x + 1) as x %}' arithmetic.`;
		}
	}
	const undefinedFilterMatch = /undefined filter:\s*([a-zA-Z0-9_-]+)/i.exec(rawMessage);
	if (undefinedFilterMatch) {
		return RETIRED_FILTER_MIGRATION_HINTS[undefinedFilterMatch[1]!] ?? null;
	}
	return null;
}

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
			rawMessage = LiquidError.is(err.originalError)
				? err.originalError.message
						.replace(/,\s*(?:file:[^,]+,\s*)?line:\d+,\s*col:\d+\s*$/, '')
						.trim()
				: err.originalError.message.trim();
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
		const undefinedFilterMatch = /^undefined filter:\s*([a-zA-Z0-9_-]+)\.?$/i.exec(rawMessage);
		if (undefinedFilterMatch?.[1] === 'strikethrough') {
			rawMessage = "Filter 'strikethrough' is not supported.";
			resolvedHint = RETIRED_FILTER_MIGRATION_HINTS.strikethrough ?? null;
		} else {
			const retiredHint = resolveRetiredSyntaxHint(rawMessage);
			if (retiredHint !== null) {
				resolvedHint = retiredHint;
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

export function resolveFileLineOffset(
	file: string | null | undefined,
	fileLineOffsets?: ReadonlyMap<string, number>,
): number {
	if (typeof file !== 'string' || file.trim().length === 0 || !fileLineOffsets) {
		return 0;
	}
	const offset = fileLineOffsets.get(file.trim());
	return typeof offset === 'number' && offset > 0 ? offset : 0;
}

export function formatOffsetCaretSnippet(
	blockSource: string,
	span: SourceSpan,
	lineOffset: number = 0,
): string {
	if (lineOffset <= 0) {
		return formatSourceCaretSnippet(blockSource, span);
	}
	return formatSourceCaretSnippet('\n'.repeat(lineOffset) + blockSource, {
		...span,
		startLine: span.startLine + lineOffset,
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
	fileLineOffsets?: ReadonlyMap<string, number>,
): string {
	const blocks: string[] = [];
	for (const diag of diagnostics) {
		const diagFile =
			typeof diag.file === 'string' && diag.file.trim().length > 0 ? diag.file.trim() : null;
		const lineOffset = resolveFileLineOffset(diagFile, fileLineOffsets);
		let locSuffix = '';
		if (diagFile && diag.span) {
			locSuffix = ` (in '${diagFile}', line ${diag.span.startLine + lineOffset}, column ${diag.span.startColumn})`;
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
				lines.push(
					'>',
					'> ```text',
					`> ${formatOffsetCaretSnippet(targetSource, diag.span, lineOffset)}`,
					'> ```',
				);
			}
		}
		if (diag.hint) {
			lines.push('>', `> *Fix*: ${diag.hint}`);
		}
		blocks.push(lines.join('\n'));
	}
	return blocks.join('\n\n');
}

export function hasFatalTemplateDiagnostics(
	diagnostics: readonly { readonly severity: string }[],
): boolean {
	return diagnostics.some((d) => d.severity === 'error');
}
