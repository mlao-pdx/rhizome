import {
	type EditorState,
	type Extension,
	Facet,
	Prec,
	type RangeSet,
	type RangeValue,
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
import { createBangAtomicCaretExtension } from './rhizome-bang-atomic-caret';
import {
	areTextRangeArraysEqual,
	buildAtomicBangRangeSet,
	coalesceCollapsedBangClusters,
	computeInitialCollapsedBangRanges,
	computeUpdatedCollapsedBangRanges,
	EMPTY_ATOMIC_BANG_RANGES,
	mapCollapsedBangRangesOnFreeze,
} from './rhizome-bang-collapse-state';
import {
	attachIdempotentCompositionListeners,
	setCompositionFrozenEffect,
} from './rhizome-inline-live-preview';
import {
	buildInlinePropertyDecorations,
	didTouchedRangesChange,
} from './rhizome-inline-property-decorations';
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

/**
 * Value held by `inlinePropertyLivePreviewField`, pairing the active inline-property / comment
 * `DecorationSet` with collapsed `!` cluster state and the per-editor IME composition freeze flag.
 */
export interface InlinePropertyLivePreviewFieldValue {
	readonly decorations: DecorationSet;
	readonly collapsedBangRanges: readonly TextRange[];
	readonly collapsedBangClusters: readonly TextRange[];
	readonly atomicBangRanges: RangeSet<RangeValue>;
	readonly compositionFrozen: boolean;
}

const inlinePropertyDecorationsFacet = Facet.define<DecorationSet, DecorationSet>({
	combine: (values) => values[0] ?? Decoration.none,
});

const collapsedBangClustersFacet = Facet.define<readonly TextRange[], readonly TextRange[]>({
	combine: (values) => values[0] ?? [],
});

const inlinePropertyCompositionFrozenFacet = Facet.define<boolean, boolean>({
	combine: (values) => values.some(Boolean),
});

/** Reads the active inline-property / comment Live Preview `DecorationSet` from `state`. */
export function getInlinePropertyLivePreviewDecorations(state: EditorState): DecorationSet {
	return state.facet(inlinePropertyDecorationsFacet);
}

/** Reads the active coalesced collapsed `!` clusters from `state` (`[]` in Source mode). */
export function getCollapsedBangClusters(state: EditorState): readonly TextRange[] {
	return state.facet(collapsedBangClustersFacet);
}

/** Reads whether IME composition freeze is currently active on `state`. */
export function isInlinePropertyCompositionFrozen(state: EditorState): boolean {
	return state.facet(inlinePropertyCompositionFrozenFacet);
}

function isLivePreviewActive(state: EditorState): boolean {
	return state.field(editorLivePreviewField, false) === true;
}

function makeFieldValue(
	state: EditorState,
	collapsePlain: boolean,
	collapsedBangRanges: readonly TextRange[],
	compositionFrozen: boolean,
): InlinePropertyLivePreviewFieldValue {
	const collapsedBangClusters = coalesceCollapsedBangClusters(collapsedBangRanges);
	return {
		decorations: buildInlinePropertyDecorations(state, collapsePlain, collapsedBangRanges),
		collapsedBangRanges,
		collapsedBangClusters,
		atomicBangRanges: buildAtomicBangRangeSet(collapsedBangClusters),
		compositionFrozen,
	};
}

/**
 * Creates the CodeMirror 6 Live Preview `StateField`, collapsed-`!` atomic caret extension, and
 * idempotent IME composition bridge for Rhizome inline properties, `PositionMarkers`, and comments.
 */
export function createInlinePropertyLivePreviewExtension(options?: {
	readonly getCollapsePlainComments?: (() => boolean) | undefined;
	readonly configRefreshEffect?: StateEffectType<void> | undefined;
}): Extension {
	const readCollapsePlain = options?.getCollapsePlainComments ?? (() => false);
	const configRefreshEffect = options?.configRefreshEffect;

	const inlinePropertyLivePreviewField = StateField.define<InlinePropertyLivePreviewFieldValue>({
		create(state) {
			if (!isLivePreviewActive(state)) {
				return {
					decorations: Decoration.none,
					collapsedBangRanges: [],
					collapsedBangClusters: [],
					atomicBangRanges: EMPTY_ATOMIC_BANG_RANGES,
					compositionFrozen: false,
				};
			}
			const plan = getOrBuildInlinePropertyDecorationPlan(state.doc);
			const collapsedBangRanges = computeInitialCollapsedBangRanges(state, plan.bangRanges);
			return makeFieldValue(state, readCollapsePlain(), collapsedBangRanges, false);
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
			const freezeActive = compositionFrozen || tr.isUserEvent('input.type.compose');

			const livePreviewNow = isLivePreviewActive(tr.state);
			if (!livePreviewNow) {
				if (
					prev.decorations === Decoration.none &&
					prev.collapsedBangRanges.length === 0 &&
					prev.compositionFrozen === compositionFrozen
				) {
					return prev;
				}
				return {
					decorations: Decoration.none,
					collapsedBangRanges: [],
					collapsedBangClusters: [],
					atomicBangRanges: EMPTY_ATOMIC_BANG_RANGES,
					compositionFrozen,
				};
			}

			if (freezeActive) {
				if (!tr.docChanged) {
					return prev.compositionFrozen === compositionFrozen
						? prev
						: { ...prev, compositionFrozen };
				}
				const mappedDecos = prev.decorations.map(tr.changes);
				const mappedBang = mapCollapsedBangRangesOnFreeze(
					prev.collapsedBangRanges,
					tr.changes,
				);
				const mappedClusters = coalesceCollapsedBangClusters(mappedBang);
				return {
					decorations: mappedDecos,
					collapsedBangRanges: mappedBang,
					collapsedBangClusters: mappedClusters,
					atomicBangRanges: buildAtomicBangRangeSet(mappedClusters),
					compositionFrozen,
				};
			}

			const livePreviewWas = isLivePreviewActive(tr.startState);
			const unfroze = prev.compositionFrozen && !compositionFrozen;
			const collapsePlain = readCollapsePlain();
			const plan = getOrBuildInlinePropertyDecorationPlan(tr.state.doc);
			const nextCollapsedBang = !livePreviewWas
				? computeInitialCollapsedBangRanges(tr.state, plan.bangRanges)
				: computeUpdatedCollapsedBangRanges(tr, prev.collapsedBangRanges, plan.bangRanges);

			if (!tr.docChanged && !configChanged && !unfroze && livePreviewWas === livePreviewNow) {
				if (tr.selection === undefined) {
					return prev;
				}
				const alwaysChanged = didTouchedRangesChange(
					tr.startState,
					tr.state,
					plan.alwaysTouchRanges,
				);
				const plainChanged =
					collapsePlain &&
					didTouchedRangesChange(tr.startState, tr.state, plan.plainTouchRanges);
				const bangChanged = !areTextRangeArraysEqual(
					prev.collapsedBangRanges,
					nextCollapsedBang,
				);
				if (!alwaysChanged && !plainChanged && !bangChanged) {
					return prev;
				}
			}

			return makeFieldValue(tr.state, collapsePlain, nextCollapsedBang, compositionFrozen);
		},
		provide: (field) => [
			Prec.highest(EditorView.decorations.from(field, (val) => val.decorations)),
			inlinePropertyDecorationsFacet.from(field, (val) => val.decorations),
			collapsedBangClustersFacet.from(field, (val) => val.collapsedBangClusters),
			inlinePropertyCompositionFrozenFacet.from(field, (val) => val.compositionFrozen),
		],
	});

	const bangAtomicCaretExtension = createBangAtomicCaretExtension({
		isLivePreviewActive,
		isCompositionFrozen: (state) =>
			state.field(inlinePropertyLivePreviewField).compositionFrozen,
		getClusters: (state) => state.field(inlinePropertyLivePreviewField).collapsedBangClusters,
		getAtomicRangeSet: (state) => state.field(inlinePropertyLivePreviewField).atomicBangRanges,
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

	return [inlinePropertyLivePreviewField, bangAtomicCaretExtension, compositionBridgePlugin];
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
