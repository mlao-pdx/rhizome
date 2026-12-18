import { Decoration, type DecorationSet } from '@codemirror/view';
import type { EditorState, Range } from '@codemirror/state';
import type { TextRange } from '@core/scanner';
import { getOrBuildInlinePropertyDecorationPlan } from './rhizome-inline-property-plan';
import {
	EmptyPairValueWidget,
	formatDotPropertyTooltip,
	formatPositionMarkerTooltip,
	InlinePropertyDotWidget,
	PlainCommentBadgeWidget,
	PositionMarkerBadgeWidget,
} from './rhizome-inline-property-widgets';

const PAIR_CONTENT_MARK = Decoration.mark({ class: 'cm-rhizome-prop-pair-content' });
const BARE_CONTENT_MARK = Decoration.mark({ class: 'cm-rhizome-prop-bare-content' });
const BARE_EMPTY_MARK = Decoration.mark({ class: 'cm-rhizome-prop-bare-empty' });
const HIDDEN_DELIMITER_REPLACE = Decoration.replace({ rhizomeKind: 'pair-delim' });
const BANG_PROP_REPLACE = Decoration.replace({ rhizomeKind: 'bang-prop' });
const BANG_MARKER_REPLACE = Decoration.replace({ rhizomeKind: 'bang-marker' });

/** Returns `true` when any selection range touches `[from, to]` inclusively. */
export function selectionTouchesRange(state: EditorState, from: number, to: number): boolean {
	const ranges = state.selection.ranges;
	for (let i = 0; i < ranges.length; i++) {
		const r = ranges[i]!;
		if (r.from <= to && r.to >= from) return true;
	}
	return false;
}

/** Returns `true` if inclusive caret/selection touch state changed on any range in `ranges`. */
export function didTouchedRangesChange(
	prevState: EditorState,
	nextState: EditorState,
	ranges: readonly TextRange[],
): boolean {
	for (let i = 0; i < ranges.length; i++) {
		const r = ranges[i]!;
		if (
			selectionTouchesRange(prevState, r.from, r.to) !==
			selectionTouchesRange(nextState, r.from, r.to)
		) {
			return true;
		}
	}
	return false;
}

function isRangeInSortedList(list: readonly TextRange[], from: number, to: number): boolean {
	let lo = 0;
	let hi = list.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const cur = list[mid]!;
		if (cur.from === from && cur.to === to) return true;
		if (cur.from < from || (cur.from === from && cur.to < to)) lo = mid + 1;
		else hi = mid - 1;
	}
	return false;
}

/**
 * Builds the sorted Live Preview `DecorationSet` for `~`, `.`, collapsed `!`, `bare`,
 * `PositionMarkers`, and opt-in plain single-line comments.
 */
export function buildInlinePropertyDecorations(
	state: EditorState,
	collapsePlainComments: boolean,
	collapsedBangRanges: readonly TextRange[],
): DecorationSet {
	const plan = getOrBuildInlinePropertyDecorationPlan(state.doc);
	const items: Array<Range<Decoration>> = [];

	for (const prop of plan.pairProps) {
		const headerTouched = selectionTouchesRange(
			state,
			prop.headerRange.from,
			prop.headerRange.to,
		);
		const trailerTouched = selectionTouchesRange(
			state,
			prop.trailerRange.from,
			prop.trailerRange.to,
		);
		if (!headerTouched && prop.headerRange.to > prop.headerRange.from) {
			items.push(HIDDEN_DELIMITER_REPLACE.range(prop.headerRange.from, prop.headerRange.to));
		}
		if (prop.contentRange.to > prop.contentRange.from) {
			items.push(PAIR_CONTENT_MARK.range(prop.contentRange.from, prop.contentRange.to));
		}
		if (!trailerTouched && prop.trailerRange.to > prop.trailerRange.from) {
			if (!headerTouched && prop.contentRange.from === prop.contentRange.to) {
				const widget = new EmptyPairValueWidget({
					tooltipText: formatDotPropertyTooltip(prop),
					trailerFrom: prop.trailerRange.from,
					trailerTo: prop.trailerRange.to,
				});
				items.push(
					Decoration.replace({ widget }).range(
						prop.trailerRange.from,
						prop.trailerRange.to,
					),
				);
			} else {
				items.push(
					HIDDEN_DELIMITER_REPLACE.range(prop.trailerRange.from, prop.trailerRange.to),
				);
			}
		}
	}

	for (const prop of plan.dotProps) {
		if (selectionTouchesRange(state, prop.range.from, prop.range.to)) continue;
		const widget = new InlinePropertyDotWidget({
			tooltipText: formatDotPropertyTooltip(prop),
			spanFrom: prop.range.from,
			spanTo: prop.range.to,
			revealOffset: Math.max(0, prop.contentRange.from - prop.range.from),
		});
		items.push(Decoration.replace({ widget }).range(prop.range.from, prop.range.to));
	}

	for (const span of plan.bangRanges) {
		if (!isRangeInSortedList(collapsedBangRanges, span.from, span.to)) continue;
		const deco = span.kind === 'bang-marker' ? BANG_MARKER_REPLACE : BANG_PROP_REPLACE;
		items.push(deco.range(span.from, span.to));
	}

	for (const mark of plan.bareMarks) {
		if (mark.to > mark.from) {
			items.push(
				(mark.empty ? BARE_EMPTY_MARK : BARE_CONTENT_MARK).range(mark.from, mark.to),
			);
		}
	}

	for (const marker of plan.dotMarkers) {
		if (selectionTouchesRange(state, marker.range.from, marker.range.to)) continue;
		const widget = new PositionMarkerBadgeWidget({
			kind: marker.kind,
			sigil: '.',
			tooltipText: formatPositionMarkerTooltip(marker),
			spanFrom: marker.range.from,
			spanTo: marker.range.to,
			revealOffset: 3,
		});
		items.push(Decoration.replace({ widget }).range(marker.range.from, marker.range.to));
	}

	if (collapsePlainComments) {
		for (const marker of plan.plainMarkers) {
			if (selectionTouchesRange(state, marker.range.from, marker.range.to)) continue;
			const widget = new PositionMarkerBadgeWidget({
				kind: marker.kind,
				sigil: null,
				tooltipText: formatPositionMarkerTooltip(marker),
				spanFrom: marker.range.from,
				spanTo: marker.range.to,
				revealOffset: 2,
			});
			items.push(Decoration.replace({ widget }).range(marker.range.from, marker.range.to));
		}
		for (const comment of plan.plainComments) {
			if (selectionTouchesRange(state, comment.from, comment.to)) continue;
			const widget = new PlainCommentBadgeWidget({
				tooltipText: comment.tooltipText,
				spanFrom: comment.from,
				spanTo: comment.to,
				revealOffset: comment.payloadFrom - comment.from,
			});
			items.push(Decoration.replace({ widget }).range(comment.from, comment.to));
		}
	}

	return items.length === 0 ? Decoration.none : Decoration.set(items, true);
}
