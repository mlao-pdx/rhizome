import type { Diagnostic } from '@codemirror/lint';
import type { SelectionRange, Text } from '@codemirror/state';
import type { InlineParserFailureReport, ScannedInlineComment } from '@core/scanner';
import { hasDoNotIndexFrontmatterText } from '@core/templates';
import {
	type CachedInlineEditorDoc,
	getCachedInlineEditorDoc,
	hasPairCloserHazard,
	hasTwoPercentCloserHazard,
} from './rhizome-inline-doc-cache';
import {
	appendBlockCommentCandidates,
	canDeterministicallyMovePairValue,
	createInsertSpaceBeforeCloserAction,
	createMoveValueIntoPairQuickFix,
	createPositionMarkerQuickFixes,
	createSingleColonQuickFix,
	describeClassifierError,
	makeProseLintCandidate,
	type ProseInlineLintCandidate,
	renderRhizomeLintTooltipDom,
} from './rhizome-inline-lint-actions';

export { type ProseInlineLintCandidate, renderRhizomeLintTooltipDom };

const proseCandidateCache = new WeakMap<Text, readonly ProseInlineLintCandidate[]>();

function buildFailureCandidate(
	cached: CachedInlineEditorDoc,
	f: InlineParserFailureReport,
	out: ProseInlineLintCandidate[],
): void {
	const line = cached.inlineDoc.scan.lines[f.lineIndex];
	const lineEnd = line ? line.to : f.to;

	if (f.reason === 'unclosed') {
		out.push(
			makeProseLintCandidate(f.from, f.to, f.from, lineEnd, {
				severity: 'info',
				code: 'INLINE_PROPERTY_SYNTAX',
				issue: `Unclosed '${f.sigil ?? '.'}' inline property comment on this line.`,
				hint:
					f.sigil === '~'
						? 'Close the header with ::%% and end the value with %%%%.'
						: 'Add closing %% at the end of the inline property.',
			}),
		);
	} else if (f.reason === 'no-assignment') {
		out.push(
			makeProseLintCandidate(
				f.from,
				f.to,
				f.from,
				f.to,
				{
					severity: 'info',
					code: 'INLINE_PROPERTY_SYNTAX',
					issue: f.hasSingleColon
						? 'Inline property uses a single colon (no :: found).'
						: 'Inline property is missing :: after the property name (no :: found).',
					hint: f.hasSingleColon
						? "Use double colons '::' to assign the property value."
						: "Add '::' after the property name (for example %%.status:: draft%%).",
				},
				f.hasSingleColon ? [createSingleColonQuickFix()] : undefined,
			),
		);
	} else if (f.reason === 'text-after-header') {
		const actions = canDeterministicallyMovePairValue(cached, f)
			? [createMoveValueIntoPairQuickFix()]
			: undefined;
		out.push(
			makeProseLintCandidate(
				f.from,
				f.to,
				f.from,
				lineEnd,
				{
					severity: 'info',
					code: 'INLINE_PROPERTY_SYNTAX',
					issue: 'Move value after closing %%: %%~key::%%value%%%%.',
					hint: 'Keep only the property name inside %%~key::%% and place the visible text before %%%%.',
				},
				actions,
			),
		);
	} else if (f.reason === 'no-closer' || f.reason === 'bad-closer') {
		out.push(
			makeProseLintCandidate(f.from, f.to, f.from, lineEnd, {
				severity: 'info',
				code: 'INLINE_PROPERTY_SYNTAX',
				issue:
					f.reason === 'no-closer'
						? "Missing closing %%%% for '~' inline property on this line."
						: "Next comment on this line is not a valid '~' closer.",
				hint: 'Close the property value with %%%% or %%~note%% on the same line.',
			}),
		);
	} else if (f.reason === 'invalid-classifier') {
		const copy = describeClassifierError(f.classifierErrorReason);
		out.push(
			makeProseLintCandidate(f.from, f.to, f.from, f.to, {
				severity: 'info',
				code: 'INLINE_PROPERTY_SYNTAX',
				issue: copy.issue,
				hint: copy.hint,
			}),
		);
	} else if (f.reason === 'control-character') {
		out.push(
			makeProseLintCandidate(f.from, f.to, f.from, f.to, {
				severity: 'info',
				code: 'INLINE_PROPERTY_SYNTAX',
				issue: 'Inline property header cannot contain tab or control characters before ::.',
				hint: 'Replace tabs in the property header with spaces.',
			}),
		);
	} else if (f.reason === 'invalid-position-marker') {
		const actions = createPositionMarkerQuickFixes(cached, f);
		out.push(
			makeProseLintCandidate(
				f.from,
				f.to,
				f.from,
				f.to,
				{
					severity: 'info',
					code: 'POSITION_MARKER_SYNTAX',
					issue:
						actions.length > 0
							? "Unrecognized template marker directive (expected '◊prepend' or '◊append')."
							: 'Template position marker cannot contain tab or control characters.',
					hint:
						actions.length > 0
							? "Use '%% ◊prepend %%' or '%% ◊append %%'."
							: 'Use spaces instead of tabs inside the marker label.',
				},
				actions,
			),
		);
	} else if (f.reason === 'mid-line-position-marker') {
		out.push(
			makeProseLintCandidate(f.from, f.to, f.from, f.to, {
				severity: 'info',
				code: 'POSITION_MARKER_SYNTAX',
				issue: 'Template position markers must appear alone on a non-indented (0–3 spaces) line.',
				hint: 'Move %% ◊prepend %% or %% ◊append %% onto its own line.',
			}),
		);
	}
}

function buildCloserHazardCandidates(
	cached: CachedInlineEditorDoc,
	out: ProseInlineLintCandidate[],
): void {
	const { inlineDoc, rawText } = cached;
	const commentByFrom = new Map<number, ScannedInlineComment>();
	for (const c of inlineDoc.scan.inlineComments) commentByFrom.set(c.from, c);

	const checkedStarts = new Set<number>();
	const emitTwoPercentHazard = (c: ScannedInlineComment): void => {
		if (checkedStarts.has(c.from) || !hasTwoPercentCloserHazard(c, commentByFrom)) return;
		checkedStarts.add(c.from);
		const runEnd = c.to - 2 + c.closerPercentRunLength;
		out.push(
			makeProseLintCandidate(
				c.from,
				runEnd,
				c.from,
				runEnd,
				{
					severity: 'info',
					code: 'INLINE_CLOSER_HAZARD',
					issue: c.closerEscaped
						? "Trailing '\\' immediately before closing %% escapes the closer."
						: 'Trailing % touches closing %% and forms an ambiguous %%% run.',
					hint: 'Add a space before closing %% (for example 50% %%).',
				},
				[createInsertSpaceBeforeCloserAction(2)],
			),
		);
	};

	for (const prop of inlineDoc.properties) {
		if (prop.carrier === 'single') {
			const c = commentByFrom.get(prop.range.from);
			if (c) emitTwoPercentHazard(c);
		} else if (prop.carrier === 'pair') {
			const closer = commentByFrom.get(prop.trailerRange.from);
			if (!closer) continue;
			if (
				closer.payloadFrom === closer.payloadTo &&
				hasPairCloserHazard(closer, commentByFrom)
			) {
				checkedStarts.add(closer.from);
				const runEnd = closer.to - 2 + closer.closerPercentRunLength;
				out.push(
					makeProseLintCandidate(
						prop.range.from,
						runEnd,
						prop.range.from,
						runEnd,
						{
							severity: 'info',
							code: 'INLINE_CLOSER_HAZARD',
							issue: 'Trailing % touches closing %%%% and splits the percentage from the value.',
							hint: 'Add a space before closing %%%%.',
						},
						[createInsertSpaceBeforeCloserAction(4)],
					),
				);
			} else if (closer.payloadFrom < closer.payloadTo) {
				emitTwoPercentHazard(closer);
			}
		}
	}

	for (const marker of inlineDoc.positionMarkers) {
		const c = commentByFrom.get(marker.range.from);
		if (c) emitTwoPercentHazard(c);
	}
	for (const c of inlineDoc.scan.inlineComments) {
		const first = rawText[c.payloadFrom];
		if (first === '.' || first === '!' || first === '~') emitTwoPercentHazard(c);
	}
}

/**
 * Computes and memoizes all prose inline lint candidates for `doc` (`[]` when opted out via `001`).
 */
export function getCachedProseInlineLintCandidates(doc: Text): readonly ProseInlineLintCandidate[] {
	const existing = proseCandidateCache.get(doc);
	if (existing !== undefined) return existing;

	const cached = getCachedInlineEditorDoc(doc);
	if (hasDoNotIndexFrontmatterText(cached.rawText)) {
		const empty: readonly ProseInlineLintCandidate[] = [];
		proseCandidateCache.set(doc, empty);
		return empty;
	}

	const out: ProseInlineLintCandidate[] = [];
	for (const block of cached.inlineDoc.scan.blockComments)
		appendBlockCommentCandidates(cached, block, out);
	for (const failure of cached.inlineDoc.failures) buildFailureCandidate(cached, failure, out);
	buildCloserHazardCandidates(cached, out);
	proseCandidateCache.set(doc, out);
	return out;
}

function rangesTouch(ranges: readonly SelectionRange[], from: number, to: number): boolean {
	for (const r of ranges) {
		if (r.from <= to && r.to >= from) return true;
	}
	return false;
}

/**
 * Filters prose inline lint candidates against `selectionRanges` (suppressing any candidate
 * currently touched by the caret). When `selectionRanges` is omitted, returns all candidates.
 */
export function collectActiveProseInlineLintDiagnostics(
	doc: Text,
	selectionRanges?: readonly SelectionRange[],
): readonly Diagnostic[] {
	const candidates = getCachedProseInlineLintCandidates(doc);
	if (candidates.length === 0) return [];
	if (!selectionRanges || selectionRanges.length === 0)
		return candidates.map((c) => c.diagnostic);
	return candidates
		.filter((c) => !rangesTouch(selectionRanges, c.suppressionFrom, c.suppressionTo))
		.map((c) => c.diagnostic);
}

/**
 * Returns `true` when a selection-only update on `doc` changes which prose inline lint candidates
 * are suppressed by caret-touch.
 */
export function didProseLintSuppressionChange(
	doc: Text,
	prevRanges: readonly SelectionRange[],
	nextRanges: readonly SelectionRange[],
): boolean {
	for (const cand of getCachedProseInlineLintCandidates(doc)) {
		if (
			rangesTouch(prevRanges, cand.suppressionFrom, cand.suppressionTo) !==
			rangesTouch(nextRanges, cand.suppressionFrom, cand.suppressionTo)
		) {
			return true;
		}
	}
	return false;
}
