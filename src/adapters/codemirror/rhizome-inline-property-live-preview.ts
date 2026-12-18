import {
	type EditorState,
	type Extension,
	Facet,
	Prec,
	type Range,
	type StateEffectType,
	StateField,
} from '@codemirror/state';
import {
	Decoration,
	type DecorationSet,
	EditorView,
	type PluginValue,
	ViewPlugin,
} from '@codemirror/view';
import { editorLivePreviewField } from 'obsidian';
import type { TextRange } from '@core/scanner';
import {
	attachIdempotentCompositionListeners,
	setCompositionFrozenEffect,
} from './rhizome-inline-live-preview';
import { getOrBuildInlinePropertyDecorationPlan } from './rhizome-inline-property-plan';
import {
	EmptyPairValueWidget,
	formatDotPropertyTooltip,
	formatPlainCommentTooltip,
	formatPositionMarkerTooltip,
	InlinePropertyDotWidget,
	PlainCommentBadgeWidget,
	PositionMarkerBadgeWidget,
} from './rhizome-inline-property-widgets';

const PAIR_CONTENT_MARK = Decoration.mark({ class: 'cm-rhizome-prop-pair-content' });
const BARE_CONTENT_MARK = Decoration.mark({ class: 'cm-rhizome-prop-bare-content' });
const BARE_EMPTY_MARK = Decoration.mark({ class: 'cm-rhizome-prop-bare-empty' });
const HIDDEN_DELIMITER_REPLACE = Decoration.replace({});

/**
 * Value held by `inlinePropertyLivePreviewField`, pairing the active inline-property / comment
 * `DecorationSet` with the per-editor IME composition freeze flag.
 */
export interface InlinePropertyLivePreviewFieldValue {
	readonly decorations: DecorationSet;
	readonly compositionFrozen: boolean;
}

const inlinePropertyDecorationsFacet = Facet.define<DecorationSet, DecorationSet>({
	combine: (values) => values[0] ?? Decoration.none,
});

/**
 * Reads the active inline-property / comment Live Preview `DecorationSet` from `state`
 * (`Decoration.none` in Source mode or when the extension is absent).
 */
export function getInlinePropertyLivePreviewDecorations(state: EditorState): DecorationSet {
	return state.facet(inlinePropertyDecorationsFacet);
}

function isLivePreviewActive(state: EditorState): boolean {
	return state.field(editorLivePreviewField, false) === true;
}

function selectionTouchesRange(state: EditorState, from: number, to: number): boolean {
	const ranges = state.selection.ranges;
	for (let i = 0; i < ranges.length; i++) {
		const r = ranges[i]!;
		if (r.from <= to && r.to >= from) {
			return true;
		}
	}
	return false;
}

function didTouchedRangesChange(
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

function buildInlinePropertyDecorations(
	state: EditorState,
	collapsePlainComments: boolean,
): DecorationSet {
	if (!isLivePreviewActive(state)) {
		return Decoration.none;
	}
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

/**
 * Creates the CodeMirror 6 Live Preview `StateField` and idempotent IME composition bridge for
 * Rhizome inline properties (`~`, `.`, `bare`), `.` `PositionMarkers`, and opt-in plain single-line
 * comment collapsing.
 */
export function createInlinePropertyLivePreviewExtension(options?: {
	readonly getCollapsePlainComments?: (() => boolean) | undefined;
	readonly configRefreshEffect?: StateEffectType<void> | undefined;
}): Extension {
	const readCollapsePlain = options?.getCollapsePlainComments ?? (() => false);
	const configRefreshEffect = options?.configRefreshEffect;

	const inlinePropertyLivePreviewField = StateField.define<InlinePropertyLivePreviewFieldValue>({
		create(state) {
			return {
				decorations: buildInlinePropertyDecorations(state, readCollapsePlain()),
				compositionFrozen: false,
			};
		},
		update(prev, tr) {
			let compositionFrozen = prev.compositionFrozen;
			let configChanged = false;
			for (let i = 0; i < tr.effects.length; i++) {
				const eff = tr.effects[i]!;
				if (eff.is(setCompositionFrozenEffect)) {
					compositionFrozen = eff.value;
				} else if (configRefreshEffect !== undefined && eff.is(configRefreshEffect)) {
					configChanged = true;
				}
			}

			const livePreviewNow = isLivePreviewActive(tr.state);
			if (!livePreviewNow) {
				if (
					prev.decorations === Decoration.none &&
					prev.compositionFrozen === compositionFrozen
				) {
					return prev;
				}
				return { decorations: Decoration.none, compositionFrozen };
			}

			if (compositionFrozen) {
				const mapped = tr.docChanged ? prev.decorations.map(tr.changes) : prev.decorations;
				if (mapped === prev.decorations && prev.compositionFrozen === compositionFrozen) {
					return prev;
				}
				return { decorations: mapped, compositionFrozen };
			}

			const livePreviewWas = isLivePreviewActive(tr.startState);
			const unfroze = prev.compositionFrozen && !compositionFrozen;
			const collapsePlain = readCollapsePlain();

			if (!tr.docChanged && !configChanged && !unfroze && livePreviewWas === livePreviewNow) {
				if (tr.selection === undefined) {
					return prev;
				}
				const plan = getOrBuildInlinePropertyDecorationPlan(tr.state.doc);
				const alwaysChanged = didTouchedRangesChange(
					tr.startState,
					tr.state,
					plan.alwaysTouchRanges,
				);
				const plainChanged =
					collapsePlain &&
					didTouchedRangesChange(tr.startState, tr.state, plan.plainTouchRanges);
				if (!alwaysChanged && !plainChanged) {
					return prev;
				}
			}

			return {
				decorations: buildInlinePropertyDecorations(tr.state, collapsePlain),
				compositionFrozen,
			};
		},
		provide: (field) => [
			Prec.highest(EditorView.decorations.from(field, (val) => val.decorations)),
			inlinePropertyDecorationsFacet.from(field, (val) => val.decorations),
		],
	});

	const compositionBridgePlugin = ViewPlugin.fromClass(
		class implements PluginValue {
			private cleanupComposition: (() => void) | null = null;

			constructor(view: EditorView) {
				this.cleanupComposition = attachIdempotentCompositionListeners(view);
			}

			destroy(): void {
				this.cleanupComposition?.();
				this.cleanupComposition = null;
			}
		},
	);

	return [inlinePropertyLivePreviewField, compositionBridgePlugin];
}

export {
	EmptyPairValueWidget,
	formatDotPropertyTooltip,
	formatPlainCommentTooltip,
	formatPositionMarkerTooltip,
	InlinePropertyDotWidget,
	PlainCommentBadgeWidget,
	PositionMarkerBadgeWidget,
};
