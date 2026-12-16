import { parseInlineDocument, type ParsedPositionMarker } from '@core/scanner';
import { EMPTY_FROZEN_ARRAY } from '@core/search';
import type { NormalizedTargetMode, TargetEditDirection } from './target-mode-options';

/**
 * Single half-open UTF-16 replacement `[from, to)` against a pre-edit Markdown snapshot.
 */
export interface PositionMarkerTextEdit {
	readonly from: number;
	readonly to: number;
	readonly insert: string;
	readonly assoc?: 'before' | 'after' | undefined;
}

/**
 * UTF-16 half-open span `[from, to)` in the post-edit Markdown where an inserted copy of
 * `rendered` landed.
 */
export interface InsertedBodySpan {
	readonly from: number;
	readonly to: number;
}

/**
 * Updated Markdown string, ordered non-overlapping UTF-16 edits, and post-edit `rendered` spans
 * produced by {@link applyPositionMarkerEditsToExistingNote}.
 */
export interface PositionMarkerEditResult {
	readonly markdown: string;
	readonly edits: readonly PositionMarkerTextEdit[];
	readonly insertedBodySpans: readonly InsertedBodySpan[];
}

/**
 * Finalized Markdown and seeded leading `◊prepend` prefix UTF-16 length for a brand-new `TargetNote`.
 */
export interface FinalizedCreatedNoteResult {
	readonly markdown: string;
	readonly prefixLength: number;
}

/**
 * Checks whether a scanned standalone `PositionMarker` matches `kind` and optional `marker:` filter.
 */
export function matchesMarkerFilter(
	marker: ParsedPositionMarker,
	kind: TargetEditDirection,
	allowedLowerLabels: ReadonlySet<string> | null,
): boolean {
	if (marker.kind !== kind) {
		return false;
	}
	return allowedLowerLabels === null || allowedLowerLabels.has(marker.label.toLowerCase());
}

/**
 * Formats a newly seeded plain `PositionMarker` line (`%% ◊prepend [<primaryLabel>] %%` or `%% ◊append [<primaryLabel>] %%`).
 */
export function formatDefaultPositionMarker(
	kind: TargetEditDirection,
	primaryLabel: string | null,
): string {
	return primaryLabel !== null && primaryLabel.length > 0
		? `%% ◊${kind} ${primaryLabel} %%`
		: `%% ◊${kind} %%`;
}

const FRONTMATTER_OPEN_RE = /^---[ \t]*$/;
const FRONTMATTER_CLOSE_RE = /^(?:---|\.\.\.)[ \t]*$/;

/**
 * Returns the UTF-16 character offset where the Markdown body starts (immediately after any
 * leading YAML frontmatter block, or `0` when no leading frontmatter exists) without scanning
 * inline properties, tasks, or markers across the note body.
 */
export function computeDocumentBodyStartOffset(markdown: string): number {
	if (!markdown.startsWith('---')) {
		return 0;
	}
	let pos = 0;
	let lineIdx = 0;
	const len = markdown.length;
	while (pos < len) {
		let lineEnd = pos;
		while (lineEnd < len) {
			const c = markdown.charCodeAt(lineEnd);
			if (c === 0x0a || c === 0x0d) break;
			lineEnd++;
		}
		let lineBreakEnd = lineEnd;
		if (lineBreakEnd < len) {
			if (
				markdown.charCodeAt(lineBreakEnd) === 0x0d &&
				lineBreakEnd + 1 < len &&
				markdown.charCodeAt(lineBreakEnd + 1) === 0x0a
			) {
				lineBreakEnd += 2;
			} else {
				lineBreakEnd += 1;
			}
		}
		const lineText = markdown.slice(pos, lineEnd);
		if (lineIdx === 0) {
			if (!FRONTMATTER_OPEN_RE.test(lineText)) {
				return 0;
			}
		} else if (FRONTMATTER_CLOSE_RE.test(lineText)) {
			return lineBreakEnd;
		}
		pos = lineBreakEnd;
		lineIdx++;
	}
	return 0;
}

function buildLabelFilter(markers: readonly string[] | null | undefined): {
	readonly allowedLowerLabels: ReadonlySet<string> | null;
	readonly primaryLabel: string | null;
} {
	if (!markers || markers.length === 0) {
		return { allowedLowerLabels: null, primaryLabel: null };
	}
	const lowerSet = new Set<string>();
	for (const label of markers) {
		lowerSet.add(label.toLowerCase());
	}
	return { allowedLowerLabels: lowerSet, primaryLabel: markers[0]! };
}

/**
 * Finalizes rendered Markdown when creating a brand-new `TargetNote`, returning both the
 * finalized Markdown and the UTF-16 length of any seeded leading `%% ◊prepend [<label>] %%\n` line.
 */
export function finalizeCreatedNoteWithPositionMarkersDetailed(
	rendered: string,
	mode: NormalizedTargetMode,
	markers?: readonly string[] | null,
): FinalizedCreatedNoteResult {
	if (mode.kind !== 'edit' || (!mode.prepend && !mode.append)) {
		return { markdown: rendered, prefixLength: 0 };
	}
	const { allowedLowerLabels, primaryLabel } = buildLabelFilter(markers);
	const parsed = parseInlineDocument(rendered);

	const hasExplicitPrepend =
		mode.prepend &&
		parsed.positionMarkers.some((m) => matchesMarkerFilter(m, 'prepend', allowedLowerLabels));
	const hasExplicitAppend =
		mode.append &&
		parsed.positionMarkers.some((m) => matchesMarkerFilter(m, 'append', allowedLowerLabels));

	const prefix =
		mode.prepend && !hasExplicitPrepend
			? `${formatDefaultPositionMarker('prepend', primaryLabel)}\n`
			: '';
	const suffix =
		mode.append && !hasExplicitAppend
			? `\n${formatDefaultPositionMarker('append', primaryLabel)}`
			: '';

	return {
		markdown: `${prefix}${rendered}${suffix}`,
		prefixLength: prefix.length,
	};
}

/**
 * Finalizes rendered Markdown when creating a brand-new `TargetNote`:
 * - `create` / `if_missing`: returns `rendered` unchanged.
 * - `edit` (`prepend` / `append`): preserves explicit matching `PositionMarkers` inside `rendered`
 *   without duplication, and seeds a default plain edge marker (`%% ◊prepend [<primaryLabel>] %%` /
 *   `%% ◊append [<primaryLabel>] %%`) only for active directions lacking an explicit match.
 */
export function finalizeCreatedNoteWithPositionMarkers(
	rendered: string,
	mode: NormalizedTargetMode,
	markers?: readonly string[] | null,
): string {
	return finalizeCreatedNoteWithPositionMarkersDetailed(rendered, mode, markers).markdown;
}

/**
 * Applies `prepend` and/or `append` whole-block edits to an existing or staged `TargetNote`
 * using the Stage-1 Unified Scanner (`parseInlineDocument`):
 * - Replaces every matching standalone `PositionMarker` once while preserving its `0..3` leading
 *   `U+0020` spaces, `.`/`!` visibility sigil, and explanation text.
 * - Falls back once to top-of-body (immediately after leading YAML frontmatter) when `prepend` is
 *   active and zero `◊prepend` markers matched, and once to EOF when `append` is active and zero
 *   `◊append` markers matched (seeding `%% ◊prepend <primaryLabel> %%` / `%% ◊append <primaryLabel> %%`
 *   when `marker:` was specified).
 */
export function applyPositionMarkerEditsToExistingNote(
	existingMarkdown: string,
	rendered: string,
	mode: NormalizedTargetMode,
	markers?: readonly string[] | null,
): PositionMarkerEditResult {
	if (rendered.length === 0 || mode.kind !== 'edit' || (!mode.prepend && !mode.append)) {
		return {
			markdown: existingMarkdown,
			edits: EMPTY_FROZEN_ARRAY,
			insertedBodySpans: EMPTY_FROZEN_ARRAY,
		};
	}

	const { allowedLowerLabels, primaryLabel } = buildLabelFilter(markers);
	const parsed = parseInlineDocument(existingMarkdown);
	const firstLine = parsed.scan.lines[0];
	const eol =
		firstLine !== undefined &&
		existingMarkdown.slice(firstLine.to, firstLine.lineBreakEnd) === '\r\n'
			? '\r\n'
			: '\n';

	let prependMatchedCount = 0;
	let appendMatchedCount = 0;
	const internalEdits: Array<{
		readonly edit: PositionMarkerTextEdit;
		readonly renderedOffsetInInsert: number;
	}> = [];

	for (const marker of parsed.positionMarkers) {
		if (mode.prepend && matchesMarkerFilter(marker, 'prepend', allowedLowerLabels)) {
			prependMatchedCount++;
			const markerLine = existingMarkdown.slice(marker.lineRange.from, marker.lineRange.to);
			const prefix = `${markerLine}${eol}`;
			internalEdits.push({
				edit: {
					from: marker.lineRange.from,
					to: marker.lineRange.to,
					insert: `${prefix}${rendered}`,
				},
				renderedOffsetInInsert: prefix.length,
			});
		} else if (mode.append && matchesMarkerFilter(marker, 'append', allowedLowerLabels)) {
			appendMatchedCount++;
			const markerLine = existingMarkdown.slice(marker.lineRange.from, marker.lineRange.to);
			internalEdits.push({
				edit: {
					from: marker.lineRange.from,
					to: marker.lineRange.to,
					insert: `${rendered}${eol}${markerLine}`,
				},
				renderedOffsetInInsert: 0,
			});
		}
	}

	const needPrependFallback = mode.prepend && prependMatchedCount === 0;
	const needAppendFallback = mode.append && appendMatchedCount === 0;

	if (needPrependFallback || needAppendFallback) {
		const renderedParsed = primaryLabel !== null ? parseInlineDocument(rendered) : null;
		const bodyStartOffset = computeDocumentBodyStartOffset(existingMarkdown);
		const closingFmWithoutNewline =
			bodyStartOffset > 0 &&
			existingMarkdown.charCodeAt(bodyStartOffset - 1) !== 0x0a &&
			existingMarkdown.charCodeAt(bodyStartOffset - 1) !== 0x0d;
		const existingBody = existingMarkdown.slice(bodyStartOffset);

		if (needPrependFallback) {
			const hasExplicitPrepend =
				renderedParsed !== null &&
				renderedParsed.positionMarkers.some((m) =>
					matchesMarkerFilter(m, 'prepend', allowedLowerLabels),
				);
			const seededPrefix =
				primaryLabel !== null && !hasExplicitPrepend
					? `${formatDefaultPositionMarker('prepend', primaryLabel)}${eol}`
					: '';
			const leadingSep = closingFmWithoutNewline ? eol : '';
			const trailingSep = existingBody.length > 0 ? eol : '';
			internalEdits.unshift({
				edit: {
					from: bodyStartOffset,
					to: bodyStartOffset,
					insert: `${leadingSep}${seededPrefix}${rendered}${trailingSep}`,
					assoc: 'before',
				},
				renderedOffsetInInsert: leadingSep.length + seededPrefix.length,
			});
		}

		if (needAppendFallback) {
			const hasExplicitAppend =
				renderedParsed !== null &&
				renderedParsed.positionMarkers.some((m) =>
					matchesMarkerFilter(m, 'append', allowedLowerLabels),
				);
			const seededSuffix =
				primaryLabel !== null && !hasExplicitAppend
					? `${eol}${formatDefaultPositionMarker('append', primaryLabel)}`
					: '';
			const prependInsertedIntoEmptyBody = existingBody.length === 0 && needPrependFallback;
			const bodyEndsWithLineBreak =
				existingBody.endsWith('\n') || existingBody.endsWith('\r');
			const needsLeadingNewline = prependInsertedIntoEmptyBody
				? !internalEdits[0]!.edit.insert.endsWith('\n') &&
					!internalEdits[0]!.edit.insert.endsWith('\r')
				: existingBody.length > 0
					? !bodyEndsWithLineBreak
					: closingFmWithoutNewline;
			const leadingNewlineStr = needsLeadingNewline ? eol : '';
			internalEdits.push({
				edit: {
					from: existingMarkdown.length,
					to: existingMarkdown.length,
					insert: `${leadingNewlineStr}${rendered}${seededSuffix}`,
					assoc: 'after',
				},
				renderedOffsetInInsert: leadingNewlineStr.length,
			});
		}
	}

	let out = '';
	let cursor = 0;
	const frozenEdits: PositionMarkerTextEdit[] = [];
	const insertedBodySpans: InsertedBodySpan[] = [];
	for (const { edit, renderedOffsetInInsert } of internalEdits) {
		const prefixSlice = existingMarkdown.slice(cursor, edit.from);
		const renderedFrom = out.length + prefixSlice.length + renderedOffsetInInsert;
		insertedBodySpans.push(
			Object.freeze({
				from: renderedFrom,
				to: renderedFrom + rendered.length,
			}),
		);
		out += prefixSlice + edit.insert;
		cursor = edit.to;
		frozenEdits.push(Object.freeze(edit));
	}
	out += existingMarkdown.slice(cursor);

	return {
		markdown: out,
		edits: Object.freeze(frozenEdits),
		insertedBodySpans: Object.freeze(insertedBodySpans),
	};
}

/**
 * Shifts a pre-edit UTF-16 document offset across ordered non-overlapping `PositionMarker` edits.
 */
export function shiftOffsetAcrossPositionMarkerEdits(
	offset: number,
	edits: readonly PositionMarkerTextEdit[],
): number {
	let delta = 0;
	for (const edit of edits) {
		const editDelta = edit.insert.length - (edit.to - edit.from);
		if (edit.from < edit.to) {
			if (offset >= edit.to) {
				delta += editDelta;
			}
		} else if (edit.assoc === 'before') {
			if (offset >= edit.from) {
				delta += editDelta;
			}
		} else if (offset > edit.from) {
			delta += editDelta;
		}
	}
	return Math.max(0, offset + delta);
}
