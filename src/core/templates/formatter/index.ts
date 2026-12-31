import { EMPTY_FROZEN_ARRAY, parseQuery } from '@core/search';
import type { Pass1ParseOptions } from '../liquid-factory';
import { hasFatalTemplateDiagnostics } from '../template-error-formatting';
import { parseRhizomeTemplatePass1ForAnalysis } from '../template-pass1';
import { areParsedCodeblocksAstEquivalent } from './ast-equivalence';
import { formatOuterRhizomeScriptTag } from './script-formatter';
import { scanFormattableSpans } from './span-scanner';
import { formatOuterOutputTag, formatOuterQueryBlock, formatOuterSingleTag } from './tag-formatter';

/**
 * Surgical UTF-16 character replacement within a codeblock body `[from, to)`.
 */
export interface CodeblockFormatEdit {
	readonly from: number;
	readonly to: number;
	readonly insert: string;
}

/**
 * Options controlling `formatRhizomeCodeblock`.
 */
export interface FormatRhizomeOptions extends Pass1ParseOptions {
	/**
	 * Optional inclusive-start / exclusive-end range `[from, to)` inside `source` restricting
	 * output edits to spans intersecting that range (used for Tier-1 delimiter-exit formatting).
	 */
	readonly onlyRange?: { readonly from: number; readonly to: number } | undefined;
}

/**
 * Deterministic formatting outcome returned by `formatRhizomeCodeblock`.
 */
export interface FormatRhizomeResult {
	/** True when `source` parsed cleanly in Pass 1 and passed the AST/comment equivalence gate. */
	readonly ok: boolean;
	/** True when at least one non-empty replacement was produced. */
	readonly changed: boolean;
	/** Full formatted codeblock body (`=== source` when `!ok` or `!changed`). */
	readonly formatted: string;
	/** Non-overlapping ascending UTF-16 replacements relative to `source`. */
	readonly edits: readonly CodeblockFormatEdit[];
}

/**
 * Canonical print width (`70` columns) matching Obsidian's readable line width with codeblock line numbers.
 */
const RHIZOME_FORMAT_PRINT_WIDTH = 70;

function makeUnchangedFailure(source: string): FormatRhizomeResult {
	return Object.freeze({
		ok: false,
		changed: false,
		formatted: source,
		edits: EMPTY_FROZEN_ARRAY,
	});
}

function rangesOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number): boolean {
	return aFrom <= bTo && bFrom <= aTo;
}

/**
 * Formats all `{{ ... }}` output tags, `{% ... %}` tag headers, `{% rhizome ... %}` script bodies,
 * and `{% query ... %}...{% endquery %}` bodies inside a Rhizome codeblock `source` while leaving
 * outer Markdown prose and `{% raw %}...{% endraw %}` byte-for-byte untouched.
 */
export function formatRhizomeCodeblock(
	source: string,
	options?: FormatRhizomeOptions,
): FormatRhizomeResult {
	const pass1Opts: Pass1ParseOptions | undefined = options
		? {
				...(options.fromPath !== undefined ? { fromPath: options.fromPath } : {}),
				...(options.sourcePath !== undefined ? { sourcePath: options.sourcePath } : {}),
				...(options.folderConfig !== undefined
					? { folderConfig: options.folderConfig }
					: {}),
			}
		: undefined;

	const beforeParsed = parseRhizomeTemplatePass1ForAnalysis(source, pass1Opts);
	if (hasFatalTemplateDiagnostics(beforeParsed.env.diagnostics)) {
		return makeUnchangedFailure(source);
	}
	for (const q of beforeParsed.env.queries) {
		if (parseQuery(q.query).diagnostics.some((d) => d.severity === 'error')) {
			return makeUnchangedFailure(source);
		}
	}

	const spans = scanFormattableSpans(source);
	if (spans.length === 0) {
		return Object.freeze({
			ok: true,
			changed: false,
			formatted: source,
			edits: EMPTY_FROZEN_ARRAY,
		});
	}

	const onlyRange = options?.onlyRange;
	const edits: CodeblockFormatEdit[] = [];
	let runningPrefix = '';
	let prevCursor = 0;

	try {
		for (const span of spans) {
			runningPrefix += source.slice(prevCursor, span.from);
			prevCursor = span.to;

			const raw = source.slice(span.from, span.to);
			if (onlyRange && !rangesOverlap(span.from, span.to, onlyRange.from, onlyRange.to)) {
				runningPrefix += raw;
				continue;
			}

			const contextAtSpanStart = runningPrefix;
			const spanStartInContext = runningPrefix.length;
			let replacement: string | null = null;

			switch (span.kind) {
				case 'output':
					replacement = formatOuterOutputTag(
						raw,
						contextAtSpanStart,
						spanStartInContext,
						RHIZOME_FORMAT_PRINT_WIDTH,
					);
					break;
				case 'tag':
					replacement = formatOuterSingleTag(
						raw,
						contextAtSpanStart,
						spanStartInContext,
						RHIZOME_FORMAT_PRINT_WIDTH,
					);
					break;
				case 'rhizome-script':
					replacement = formatOuterRhizomeScriptTag(
						raw,
						contextAtSpanStart,
						spanStartInContext,
						RHIZOME_FORMAT_PRINT_WIDTH,
					);
					break;
				case 'query-block': {
					const header = source.slice(span.from, span.queryHeaderEnd);
					const body = source.slice(span.queryHeaderEnd, span.queryCloseStart);
					const close = source.slice(span.queryCloseStart, span.to);
					replacement = formatOuterQueryBlock(
						header,
						body,
						close,
						contextAtSpanStart,
						spanStartInContext,
						RHIZOME_FORMAT_PRINT_WIDTH,
					);
					break;
				}
			}

			if (replacement === null) {
				return makeUnchangedFailure(source);
			}
			runningPrefix += replacement;
			if (replacement !== raw) {
				edits.push(
					Object.freeze({
						from: span.from,
						to: span.to,
						insert: replacement,
					}),
				);
			}
		}
	} catch {
		return makeUnchangedFailure(source);
	}

	if (edits.length === 0) {
		return Object.freeze({
			ok: true,
			changed: false,
			formatted: source,
			edits: EMPTY_FROZEN_ARRAY,
		});
	}

	let formatted = '';
	let cursor = 0;
	for (const edit of edits) {
		formatted += source.slice(cursor, edit.from) + edit.insert;
		cursor = edit.to;
	}
	formatted += source.slice(cursor);

	const afterParsed = parseRhizomeTemplatePass1ForAnalysis(formatted, pass1Opts);
	if (hasFatalTemplateDiagnostics(afterParsed.env.diagnostics)) {
		return makeUnchangedFailure(source);
	}
	if (!areParsedCodeblocksAstEquivalent(source, beforeParsed, formatted, afterParsed)) {
		return makeUnchangedFailure(source);
	}

	return Object.freeze({
		ok: true,
		changed: true,
		formatted,
		edits: Object.freeze(edits),
	});
}
