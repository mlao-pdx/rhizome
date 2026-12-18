import type { Text } from '@codemirror/state';
import type {
	ParsedPositionMarker,
	ParsedRhizomeProperty,
	ScannedInlineComment,
	TextRange,
} from '@core/scanner';
import { hasDoNotIndexFrontmatterText } from '@core/templates';
import { type CachedInlineEditorDoc, getCachedInlineEditorDoc } from './rhizome-inline-doc-cache';
import { formatPlainCommentTooltip } from './rhizome-inline-property-widgets';

/** Precomputed plain single-line comment candidate eligible for opt-in collapsing. */
export interface PlainCommentCandidate {
	readonly from: number;
	readonly to: number;
	readonly payloadFrom: number;
	readonly tooltipText: string;
}

/** Memoized per-`Text` inline property, PositionMarker, and plain-comment decoration plan. */
export interface InlinePropertyDecorationPlan {
	readonly pairProps: readonly ParsedRhizomeProperty[];
	readonly dotProps: readonly ParsedRhizomeProperty[];
	readonly bareMarks: ReadonlyArray<{
		readonly from: number;
		readonly to: number;
		readonly empty: boolean;
	}>;
	readonly dotMarkers: readonly ParsedPositionMarker[];
	readonly plainMarkers: readonly ParsedPositionMarker[];
	readonly plainComments: readonly PlainCommentCandidate[];
	readonly alwaysTouchRanges: readonly TextRange[];
	readonly plainTouchRanges: readonly TextRange[];
}

const decorationPlanCache = new WeakMap<Text, InlinePropertyDecorationPlan>();

function hasTwoPercentCloserHazard(comment: ScannedInlineComment | undefined): boolean {
	return comment !== undefined && (comment.closerPercentRunLength >= 3 || comment.closerEscaped);
}

function hasPairCloserHazard(comment: ScannedInlineComment | undefined): boolean {
	if (!comment) return false;
	if (comment.payloadFrom === comment.payloadTo) {
		return comment.closerPercentRunLength >= 3;
	}
	return hasTwoPercentCloserHazard(comment);
}

function computeBareMarkRange(
	rawText: string,
	prop: ParsedRhizomeProperty,
): { readonly from: number; readonly to: number; readonly empty: boolean } | null {
	let start = prop.contentRange.from;
	let end = prop.contentRange.to;
	while (
		start < end &&
		(rawText.charCodeAt(start) === 0x20 || rawText.charCodeAt(start) === 0x09)
	) {
		start++;
	}
	while (
		end > start &&
		(rawText.charCodeAt(end - 1) === 0x20 || rawText.charCodeAt(end - 1) === 0x09)
	) {
		end--;
	}
	if (start < end) {
		return { from: start, to: end, empty: false };
	}
	const colonFrom = prop.headerRange.to - 2;
	if (colonFrom >= prop.headerRange.from && prop.headerRange.to > colonFrom) {
		return { from: colonFrom, to: prop.headerRange.to, empty: true };
	}
	return null;
}

function overlapsHtmlOrMath(cached: CachedInlineEditorDoc, from: number, to: number): boolean {
	for (const hm of cached.htmlAndMathRanges) {
		if (from < hm.to && to > hm.from) {
			return true;
		}
	}
	return false;
}

/**
 * Returns the memoized {@link InlinePropertyDecorationPlan} for an immutable CM6 `Text` document.
 */
export function getOrBuildInlinePropertyDecorationPlan(doc: Text): InlinePropertyDecorationPlan {
	const existing = decorationPlanCache.get(doc);
	if (existing !== undefined) {
		return existing;
	}

	const cached = getCachedInlineEditorDoc(doc);
	const { rawText, inlineDoc } = cached;
	if (hasDoNotIndexFrontmatterText(rawText)) {
		const emptyPlan: InlinePropertyDecorationPlan = {
			pairProps: [],
			dotProps: [],
			bareMarks: [],
			dotMarkers: [],
			plainMarkers: [],
			plainComments: [],
			alwaysTouchRanges: [],
			plainTouchRanges: [],
		};
		decorationPlanCache.set(doc, emptyPlan);
		return emptyPlan;
	}

	const pairProps: ParsedRhizomeProperty[] = [];
	const dotProps: ParsedRhizomeProperty[] = [];
	const bareMarks: Array<{
		readonly from: number;
		readonly to: number;
		readonly empty: boolean;
	}> = [];
	const dotMarkers: ParsedPositionMarker[] = [];
	const plainMarkers: ParsedPositionMarker[] = [];
	const alwaysTouchRanges: TextRange[] = [];
	const plainTouchRanges: TextRange[] = [];

	const commentByFrom = new Map<number, ScannedInlineComment>();
	for (const c of inlineDoc.scan.inlineComments) {
		commentByFrom.set(c.from, c);
	}

	const claimedStarts = new Set<number>();
	const bareLineIndices = new Set<number>();

	for (const prop of inlineDoc.properties) {
		if (prop.carrier === 'pair') {
			claimedStarts.add(prop.headerRange.from);
			claimedStarts.add(prop.trailerRange.from);
			if (overlapsHtmlOrMath(cached, prop.range.from, prop.range.to)) continue;
			if (hasPairCloserHazard(commentByFrom.get(prop.trailerRange.from))) continue;
			pairProps.push(prop);
			alwaysTouchRanges.push(prop.headerRange, prop.trailerRange);
		} else if (prop.carrier === 'single') {
			claimedStarts.add(prop.range.from);
			if (
				prop.sigil === '.' &&
				!overlapsHtmlOrMath(cached, prop.range.from, prop.range.to) &&
				!hasTwoPercentCloserHazard(commentByFrom.get(prop.range.from))
			) {
				dotProps.push(prop);
				alwaysTouchRanges.push(prop.range);
			}
		} else if (prop.carrier === 'bare') {
			bareLineIndices.add(prop.lineIndex);
			if (!overlapsHtmlOrMath(cached, prop.range.from, prop.range.to)) {
				const mark = computeBareMarkRange(rawText, prop);
				if (mark !== null) bareMarks.push(mark);
			}
		}
	}

	for (const marker of inlineDoc.positionMarkers) {
		claimedStarts.add(marker.range.from);
		if (overlapsHtmlOrMath(cached, marker.range.from, marker.range.to)) continue;
		if (hasTwoPercentCloserHazard(commentByFrom.get(marker.range.from))) continue;
		if (marker.sigil === '.') {
			dotMarkers.push(marker);
			alwaysTouchRanges.push(marker.range);
		} else if (marker.sigil === null) {
			plainMarkers.push(marker);
			plainTouchRanges.push(marker.range);
		}
	}

	for (const failure of inlineDoc.failures) {
		claimedStarts.add(failure.from);
	}

	const plainComments: PlainCommentCandidate[] = [];
	for (const comment of inlineDoc.scan.inlineComments) {
		if (claimedStarts.has(comment.from) || bareLineIndices.has(comment.lineIndex)) continue;
		if (overlapsHtmlOrMath(cached, comment.from, comment.to)) continue;
		const first = rawText[comment.payloadFrom];
		if (
			(first === '.' || first === '!' || first === '~') &&
			hasTwoPercentCloserHazard(comment)
		) {
			continue;
		}
		const tooltipText = formatPlainCommentTooltip(
			rawText.slice(comment.payloadFrom, comment.payloadTo),
		);
		plainComments.push({
			from: comment.from,
			to: comment.to,
			payloadFrom: comment.payloadFrom,
			tooltipText,
		});
		plainTouchRanges.push({ from: comment.from, to: comment.to });
	}

	const plan: InlinePropertyDecorationPlan = {
		pairProps,
		dotProps,
		bareMarks,
		dotMarkers,
		plainMarkers,
		plainComments,
		alwaysTouchRanges,
		plainTouchRanges,
	};
	decorationPlanCache.set(doc, plan);
	return plan;
}
