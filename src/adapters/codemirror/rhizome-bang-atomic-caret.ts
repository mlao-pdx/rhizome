import {
	type ChangeSpec,
	EditorSelection,
	EditorState,
	type Extension,
	Prec,
	type RangeSet,
	type RangeValue,
	type SelectionRange,
} from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { TextRange } from '@core/scanner';
import {
	EMPTY_ATOMIC_BANG_RANGES,
	findClusterForBackward,
	findClusterForForward,
	isWholeLineDeletion,
	stepBackwardSkippingClusters,
	stepForwardSkippingClusters,
	stepVisibleBackward,
	stepVisibleForward,
} from './rhizome-bang-collapse-state';

export { stepVisibleBackward, stepVisibleForward };

function createSafeSelection(
	ranges: readonly SelectionRange[],
	preferredMainIndex: number,
): EditorSelection {
	const clamped = Math.max(0, Math.min(ranges.length - 1, preferredMainIndex));
	return EditorSelection.create(ranges, clamped);
}

/** Reader callbacks supplying collapsed `!` clusters, atomic `RangeSet`, and Live Preview / IME state. */
export interface BangAtomicCaretAccessors {
	readonly isLivePreviewActive: (state: EditorState) => boolean;
	readonly isCompositionFrozen: (state: EditorState) => boolean;
	readonly getClusters: (state: EditorState) => readonly TextRange[];
	readonly getAtomicRangeSet: (state: EditorState) => RangeSet<RangeValue>;
}

/**
 * Executes single-stop horizontal arrow motion across collapsed `!` clusters, returning `true`
 * when at least one empty cursor sat at or inside a collapsed `!` cluster boundary.
 */
export function runBangHorizontalArrow(
	view: EditorView,
	forward: boolean,
	accessors: BangAtomicCaretAccessors,
): boolean {
	const state = view.state;
	if (
		view.composing ||
		!accessors.isLivePreviewActive(state) ||
		accessors.isCompositionFrozen(state)
	) {
		return false;
	}
	const clusters = accessors.getClusters(state);
	if (clusters.length === 0) return false;

	let intercepted = false;
	const nextRanges: SelectionRange[] = [];
	for (let i = 0; i < state.selection.ranges.length; i++) {
		const r = state.selection.ranges[i]!;
		if (!r.empty) {
			nextRanges.push(view.moveByChar(r, forward));
			continue;
		}
		const cluster = forward
			? findClusterForForward(clusters, r.head)
			: findClusterForBackward(clusters, r.head);
		if (!cluster) {
			nextRanges.push(view.moveByChar(r, forward));
			continue;
		}
		intercepted = true;
		if (forward) {
			if (cluster.to >= state.doc.length) {
				nextRanges.push(EditorSelection.cursor(r.head, r.assoc));
			} else {
				const dest = stepForwardSkippingClusters(state.doc, cluster.to, clusters);
				nextRanges.push(EditorSelection.cursor(dest, -1));
			}
		} else if (cluster.from <= 0) {
			nextRanges.push(EditorSelection.cursor(r.head, r.assoc));
		} else {
			const dest = stepBackwardSkippingClusters(state.doc, cluster.from, clusters);
			nextRanges.push(EditorSelection.cursor(dest, 1));
		}
	}
	if (!intercepted) return false;
	view.dispatch({
		selection: createSafeSelection(nextRanges, state.selection.mainIndex),
		scrollIntoView: true,
		userEvent: 'select',
	});
	return true;
}

/**
 * Builds the `EditorView.atomicRanges`, `Prec.high(keymap)` single-stop `ArrowLeft`/`ArrowRight`,
 * and `EditorState.transactionFilter` (arrival-side typing, bare-caret `Backspace`/`Delete`,
 * pointer seam snap, and reveal-first sweeping delete guard) for collapsed `!` clusters.
 */
export function createBangAtomicCaretExtension(accessors: BangAtomicCaretAccessors): Extension {
	const txFilter = EditorState.transactionFilter.of((tr) => {
		const startState = tr.startState;
		if (
			!accessors.isLivePreviewActive(startState) ||
			accessors.isCompositionFrozen(startState) ||
			tr.isUserEvent('input.type.compose')
		) {
			return tr;
		}
		const clusters = accessors.getClusters(startState);
		if (clusters.length === 0) return tr;

		if (!tr.docChanged) {
			if (!tr.isUserEvent('select.pointer') || tr.selection === undefined) return tr;
			let snapped: SelectionRange[] | null = null;
			for (let i = 0; i < tr.newSelection.ranges.length; i++) {
				const r = tr.newSelection.ranges[i]!;
				if (!r.empty) continue;
				const hit = clusters.find((c) => r.head > c.from && r.head < c.to);
				if (hit) {
					if (!snapped) snapped = tr.newSelection.ranges.slice();
					const pos = r.head - hit.from <= hit.to - r.head ? hit.from : hit.to;
					snapped[i] = EditorSelection.cursor(pos, -1);
				}
			}
			return snapped
				? [
						tr,
						{
							selection: createSafeSelection(snapped, tr.newSelection.mainIndex),
						},
					]
				: tr;
		}

		const edits: Array<{ fromA: number; toA: number; inserted: string }> = [];
		tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
			edits.push({ fromA, toA, inserted: inserted.toString() });
		});

		if (
			tr.isUserEvent('input.type') &&
			edits.length === 1 &&
			startState.selection.ranges.length === 1 &&
			startState.selection.main.empty
		) {
			const e = edits[0]!;
			const head = startState.selection.main.head;
			if (e.fromA === e.toA && e.inserted.length > 0 && e.fromA !== head) {
				const pinned = clusters.some(
					(c) =>
						(head === c.from && e.fromA === c.to) ||
						(head === c.to && e.fromA === c.from),
				);
				if (pinned) {
					return {
						changes: { from: head, to: head, insert: e.inserted },
						selection: EditorSelection.cursor(head + e.inserted.length, -1),
						effects: tr.effects,
						scrollIntoView: tr.scrollIntoView,
						userEvent: 'input.type',
					};
				}
			}
		}

		const allEmpty = startState.selection.ranges.every((r) => r.empty);
		if (
			allEmpty &&
			(tr.isUserEvent('delete.backward') || tr.isUserEvent('delete.forward')) &&
			edits.every((e) => e.inserted.length === 0 && e.toA > e.fromA)
		) {
			const backward = tr.isUserEvent('delete.backward');
			let intercepted = false;
			const rewrittenSpecs: ChangeSpec[] = [];
			const usedEdits = new Set<number>();

			for (let i = 0; i < startState.selection.ranges.length; i++) {
				const r = startState.selection.ranges[i]!;
				const cluster = backward
					? findClusterForBackward(clusters, r.head)
					: findClusterForForward(clusters, r.head);
				const editIdx = edits.findIndex(
					(e, idx) =>
						!usedEdits.has(idx) &&
						(backward
							? e.toA === r.head && (cluster ? e.fromA >= cluster.from : true)
							: e.fromA === r.head && (cluster ? e.toA <= cluster.to : true)),
				);
				if (cluster && editIdx !== -1) {
					usedEdits.add(editIdx);
					intercepted = true;
					if (backward) {
						if (cluster.from > 0) {
							const prev = stepVisibleBackward(startState.doc, cluster.from);
							rewrittenSpecs.push({ from: prev, to: cluster.from, insert: '' });
						}
					} else if (cluster.to < startState.doc.length) {
						const next = stepVisibleForward(startState.doc, cluster.to);
						rewrittenSpecs.push({ from: cluster.to, to: next, insert: '' });
					}
				} else if (editIdx !== -1) {
					usedEdits.add(editIdx);
					const e = edits[editIdx]!;
					rewrittenSpecs.push({ from: e.fromA, to: e.toA, insert: '' });
				}
			}

			if (intercepted) {
				const nextChanges = startState.changes(rewrittenSpecs);
				const nextRanges = startState.selection.ranges.map((r) => {
					const cluster = backward
						? findClusterForBackward(clusters, r.head)
						: findClusterForForward(clusters, r.head);
					if (!cluster) return r.map(nextChanges);
					if (backward) {
						const prev =
							cluster.from > 0
								? stepVisibleBackward(startState.doc, cluster.from)
								: 0;
						return EditorSelection.cursor(nextChanges.mapPos(prev, -1), -1);
					}
					return EditorSelection.cursor(nextChanges.mapPos(cluster.to, -1), 1);
				});
				return {
					changes: nextChanges,
					selection: createSafeSelection(nextRanges, startState.selection.mainIndex),
					effects: tr.effects,
					scrollIntoView: true,
					userEvent: backward ? 'delete.backward' : 'delete.forward',
				};
			}
		}

		if (
			tr.isUserEvent('delete') &&
			!isWholeLineDeletion(
				tr,
				edits.map((e) => ({
					fromA: e.fromA,
					toA: e.toA,
					insertedLen: e.inserted.length,
				})),
			)
		) {
			const backwardSweep = tr.isUserEvent('delete.backward');
			const mainHead = startState.selection.main.head;
			const revealRanges: SelectionRange[] = [];
			let revealMainIdx = 0;
			let overlapsCollapsedBang = false;
			for (let i = 0; i < edits.length; i++) {
				const e = edits[i]!;
				if (e.toA <= e.fromA) continue;
				let spanFrom = e.fromA;
				let spanTo = e.toA;
				let hit = false;
				for (let j = 0; j < clusters.length; j++) {
					const c = clusters[j]!;
					if (e.fromA < c.to && e.toA > c.from) {
						hit = true;
						if (c.from < spanFrom) spanFrom = c.from;
						if (c.to > spanTo) spanTo = c.to;
					}
				}
				if (hit) overlapsCollapsedBang = true;
				if (mainHead >= e.fromA && mainHead <= e.toA) {
					revealMainIdx = revealRanges.length;
				}
				revealRanges.push(
					backwardSweep
						? EditorSelection.range(spanTo, spanFrom)
						: EditorSelection.range(spanFrom, spanTo),
				);
			}
			if (overlapsCollapsedBang && revealRanges.length > 0) {
				return {
					selection: createSafeSelection(revealRanges, revealMainIdx),
					effects: tr.effects,
					scrollIntoView: true,
					userEvent: 'select',
				};
			}
		}

		return tr;
	});

	return [
		EditorView.atomicRanges.of((view) =>
			accessors.isLivePreviewActive(view.state)
				? accessors.getAtomicRangeSet(view.state)
				: EMPTY_ATOMIC_BANG_RANGES,
		),
		Prec.high(
			keymap.of([
				{ key: 'ArrowRight', run: (view) => runBangHorizontalArrow(view, true, accessors) },
				{ key: 'ArrowLeft', run: (view) => runBangHorizontalArrow(view, false, accessors) },
			]),
		),
		txFilter,
	];
}
