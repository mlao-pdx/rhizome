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
}

/**
 * Updated Markdown string and ordered non-overlapping UTF-16 edits produced by
 * {@link applyPositionMarkerEditsToExistingNote}.
 */
export interface PositionMarkerEditResult {
	readonly markdown: string;
	readonly edits: readonly PositionMarkerTextEdit[];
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
	if (mode.kind !== 'edit' || (!mode.prepend && !mode.append)) {
		return rendered;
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

	return `${prefix}${rendered}${suffix}`;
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
	if (mode.kind !== 'edit' || (!mode.prepend && !mode.append)) {
		return { markdown: existingMarkdown, edits: EMPTY_FROZEN_ARRAY };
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
	const edits: PositionMarkerTextEdit[] = [];

	for (const marker of parsed.positionMarkers) {
		if (mode.prepend && matchesMarkerFilter(marker, 'prepend', allowedLowerLabels)) {
			prependMatchedCount++;
			const markerLine = existingMarkdown.slice(marker.lineRange.from, marker.lineRange.to);
			edits.push({
				from: marker.lineRange.from,
				to: marker.lineRange.to,
				insert: `${markerLine}${eol}${rendered}`,
			});
		} else if (mode.append && matchesMarkerFilter(marker, 'append', allowedLowerLabels)) {
			appendMatchedCount++;
			const markerLine = existingMarkdown.slice(marker.lineRange.from, marker.lineRange.to);
			edits.push({
				from: marker.lineRange.from,
				to: marker.lineRange.to,
				insert: `${rendered}${eol}${markerLine}`,
			});
		}
	}

	const needPrependFallback = mode.prepend && prependMatchedCount === 0;
	const needAppendFallback = mode.append && appendMatchedCount === 0;

	if (needPrependFallback || needAppendFallback) {
		const renderedParsed = primaryLabel !== null ? parseInlineDocument(rendered) : null;
		const firstExcl = parsed.scan.excludedRanges[0];
		const fmEndLine =
			firstExcl?.kind === 'frontmatter'
				? parsed.scan.lines[firstExcl.endLineIndex]
				: undefined;
		const bodyStartOffset = fmEndLine !== undefined ? fmEndLine.lineBreakEnd : 0;
		const closingFmWithoutNewline =
			fmEndLine !== undefined && fmEndLine.to === fmEndLine.lineBreakEnd;
		const existingBody = existingMarkdown.slice(bodyStartOffset);

		if (needPrependFallback) {
			const hasExplicitPrepend =
				renderedParsed !== null &&
				renderedParsed.positionMarkers.some((m) =>
					matchesMarkerFilter(m, 'prepend', allowedLowerLabels),
				);
			const prependChunk =
				primaryLabel !== null && !hasExplicitPrepend
					? `${formatDefaultPositionMarker('prepend', primaryLabel)}${eol}${rendered}`
					: rendered;
			const leadingSep = closingFmWithoutNewline ? eol : '';
			const trailingSep = existingBody.length > 0 ? eol : '';
			edits.unshift({
				from: bodyStartOffset,
				to: bodyStartOffset,
				insert: `${leadingSep}${prependChunk}${trailingSep}`,
			});
		}

		if (needAppendFallback) {
			const hasExplicitAppend =
				renderedParsed !== null &&
				renderedParsed.positionMarkers.some((m) =>
					matchesMarkerFilter(m, 'append', allowedLowerLabels),
				);
			const appendChunk =
				primaryLabel !== null && !hasExplicitAppend
					? `${rendered}${eol}${formatDefaultPositionMarker('append', primaryLabel)}`
					: rendered;
			const prependInsertedIntoEmptyBody = existingBody.length === 0 && needPrependFallback;
			const bodyEndsWithLineBreak =
				existingBody.endsWith('\n') || existingBody.endsWith('\r');
			const needsLeadingNewline = prependInsertedIntoEmptyBody
				? !edits[0]!.insert.endsWith('\n') && !edits[0]!.insert.endsWith('\r')
				: existingBody.length > 0
					? !bodyEndsWithLineBreak
					: closingFmWithoutNewline;
			edits.push({
				from: existingMarkdown.length,
				to: existingMarkdown.length,
				insert: `${needsLeadingNewline ? eol : ''}${appendChunk}`,
			});
		}
	}

	let out = '';
	let cursor = 0;
	const frozenEdits: PositionMarkerTextEdit[] = [];
	for (const edit of edits) {
		out += existingMarkdown.slice(cursor, edit.from) + edit.insert;
		cursor = edit.to;
		frozenEdits.push(Object.freeze(edit));
	}
	out += existingMarkdown.slice(cursor);

	return { markdown: out, edits: Object.freeze(frozenEdits) };
}
