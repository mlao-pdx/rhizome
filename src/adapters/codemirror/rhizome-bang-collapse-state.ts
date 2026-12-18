import {
	findClusterBreak,
	type EditorState,
	type RangeSet,
	RangeSetBuilder,
	RangeValue,
	type Text,
	Transaction,
} from '@codemirror/state';
import type { TextRange } from '@core/scanner';

class BangAtomValue extends RangeValue {}
const BANG_ATOM_VALUE = new BangAtomValue();

/** Empty `RangeSet` used when no collapsed `!` clusters are active. */
export const EMPTY_ATOMIC_BANG_RANGES: RangeSet<RangeValue> =
	new RangeSetBuilder<RangeValue>().finish();

/**
 * Returns `true` when any selection range overlaps `(from, to)` as a non-empty range or enters
 * `(from, to)` strictly with a bare caret (`r.head > from && r.head < to`).
 */
export function selectionStrictlyEntersOrRangeOverlaps(
	state: EditorState,
	from: number,
	to: number,
): boolean {
	const ranges = state.selection.ranges;
	for (let i = 0; i < ranges.length; i++) {
		const r = ranges[i]!;
		if (!r.empty) {
			if (r.from < to && r.to > from) return true;
		} else if (r.head > from && r.head < to) {
			return true;
		}
	}
	return false;
}

function selectionTouchesInclusive(state: EditorState, from: number, to: number): boolean {
	const ranges = state.selection.ranges;
	for (let i = 0; i < ranges.length; i++) {
		const r = ranges[i]!;
		if (r.from <= to && r.to >= from) return true;
	}
	return false;
}

/**
 * Computes initial collapsed `!` ranges on state creation or `Source -> Live Preview` transition.
 */
export function computeInitialCollapsedBangRanges(
	state: EditorState,
	bangRanges: readonly TextRange[],
): readonly TextRange[] {
	if (bangRanges.length === 0) return [];
	const out: TextRange[] = [];
	for (let i = 0; i < bangRanges.length; i++) {
		const r = bangRanges[i]!;
		if (r.to > r.from && !selectionStrictlyEntersOrRangeOverlaps(state, r.from, r.to)) {
			out.push({ from: r.from, to: r.to });
		}
	}
	return out;
}

/**
 * Reconciles collapsed `!` ranges across `tr`: previously collapsed spans untouched internally by
 * `tr.changes` stay collapsed on outer boundaries and open only on strict caret entry or range
 * overlap; newly created, internally edited, or previously open spans stay open while touched.
 */
export function computeUpdatedCollapsedBangRanges(
	tr: Transaction,
	prevCollapsed: readonly TextRange[],
	nextBangRanges: readonly TextRange[],
): readonly TextRange[] {
	if (nextBangRanges.length === 0) return [];
	let preserved: readonly TextRange[] = prevCollapsed;
	if (tr.docChanged && prevCollapsed.length > 0) {
		const mapped: TextRange[] = [];
		for (let i = 0; i < prevCollapsed.length; i++) {
			const prev = prevCollapsed[i]!;
			let editedInside = false;
			tr.changes.iterChangedRanges((fromA, toA) => {
				if (fromA < prev.to && toA > prev.from) {
					editedInside = true;
				}
			});
			if (!editedInside) {
				mapped.push({
					from: tr.changes.mapPos(prev.from, 1),
					to: tr.changes.mapPos(prev.to, -1),
				});
			}
		}
		preserved = mapped;
	}

	const out: TextRange[] = [];
	let pIdx = 0;
	for (let i = 0; i < nextBangRanges.length; i++) {
		const r = nextBangRanges[i]!;
		if (r.to <= r.from) continue;
		while (
			pIdx < preserved.length &&
			(preserved[pIdx]!.from < r.from ||
				(preserved[pIdx]!.from === r.from && preserved[pIdx]!.to < r.to))
		) {
			pIdx++;
		}
		const wasCollapsed =
			pIdx < preserved.length &&
			preserved[pIdx]!.from === r.from &&
			preserved[pIdx]!.to === r.to;
		const keepCollapsed = wasCollapsed
			? !selectionStrictlyEntersOrRangeOverlaps(tr.state, r.from, r.to)
			: !selectionTouchesInclusive(tr.state, r.from, r.to);
		if (keepCollapsed) {
			out.push({ from: r.from, to: r.to });
		}
	}
	return out;
}

/** Maps collapsed `!` ranges across `changes` while IME composition is frozen. */
export function mapCollapsedBangRangesOnFreeze(
	prevCollapsed: readonly TextRange[],
	changes: Transaction['changes'],
): readonly TextRange[] {
	if (prevCollapsed.length === 0) return prevCollapsed;
	const out: TextRange[] = [];
	for (let i = 0; i < prevCollapsed.length; i++) {
		const r = prevCollapsed[i]!;
		const from = changes.mapPos(r.from, 1);
		const to = changes.mapPos(r.to, -1);
		if (to > from) out.push({ from, to });
	}
	return out;
}

/** Structural equality check for sorted `TextRange[]` arrays. */
export function areTextRangeArraysEqual(a: readonly TextRange[], b: readonly TextRange[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i]!.from !== b[i]!.from || a[i]!.to !== b[i]!.to) return false;
	}
	return true;
}

/** Coalesces directly adjacent collapsed `!` ranges (`a.to === b.from`) into contiguous clusters. */
export function coalesceCollapsedBangClusters(
	collapsedRanges: readonly TextRange[],
): readonly TextRange[] {
	if (collapsedRanges.length === 0) return [];
	const clusters: TextRange[] = [];
	let curFrom = collapsedRanges[0]!.from;
	let curTo = collapsedRanges[0]!.to;
	for (let i = 1; i < collapsedRanges.length; i++) {
		const next = collapsedRanges[i]!;
		if (next.from <= curTo) {
			if (next.to > curTo) curTo = next.to;
		} else {
			clusters.push({ from: curFrom, to: curTo });
			curFrom = next.from;
			curTo = next.to;
		}
	}
	clusters.push({ from: curFrom, to: curTo });
	return clusters;
}

/** Builds a CM6 `RangeSet` from coalesced collapsed `!` clusters for `EditorView.atomicRanges`. */
export function buildAtomicBangRangeSet(clusters: readonly TextRange[]): RangeSet<RangeValue> {
	if (clusters.length === 0) return EMPTY_ATOMIC_BANG_RANGES;
	const builder = new RangeSetBuilder<RangeValue>();
	for (let i = 0; i < clusters.length; i++) {
		const c = clusters[i]!;
		if (c.to > c.from) builder.add(c.from, c.to, BANG_ATOM_VALUE);
	}
	return builder.finish();
}

/** Steps one visible grapheme cluster or `\n` line break forward from `pos`. */
export function stepVisibleForward(doc: Text, pos: number): number {
	if (pos >= doc.length) return doc.length;
	const line = doc.lineAt(pos);
	if (pos < line.to) {
		return line.from + findClusterBreak(line.text, pos - line.from, true);
	}
	return Math.min(doc.length, pos + 1);
}

/** Steps one visible grapheme cluster or `\n` line break backward from `pos`. */
export function stepVisibleBackward(doc: Text, pos: number): number {
	if (pos <= 0) return 0;
	const line = doc.lineAt(pos);
	if (pos > line.from) {
		return line.from + findClusterBreak(line.text, pos - line.from, false);
	}
	return Math.max(0, pos - 1);
}

/** Finds a collapsed `!` cluster `[F, T]` matching forward motion/deletion (`F <= head < T`). */
export function findClusterForForward(
	clusters: readonly TextRange[],
	head: number,
): TextRange | null {
	for (let i = 0; i < clusters.length; i++) {
		const c = clusters[i]!;
		if (c.from <= head && head < c.to) return c;
	}
	return null;
}

/** Finds a collapsed `!` cluster `[F, T]` matching backward motion/deletion (`F < head <= T`). */
export function findClusterForBackward(
	clusters: readonly TextRange[],
	head: number,
): TextRange | null {
	for (let i = 0; i < clusters.length; i++) {
		const c = clusters[i]!;
		if (c.from < head && head <= c.to) return c;
	}
	return null;
}

/** Steps one visible character forward from `pos`, skipping strictly inside any collapsed `!` cluster. */
export function stepForwardSkippingClusters(
	doc: Text,
	pos: number,
	clusters: readonly TextRange[],
): number {
	let cur = stepVisibleForward(doc, pos);
	for (;;) {
		const hit = clusters.find((c) => cur > c.from && cur < c.to);
		if (!hit) return cur;
		cur = hit.to;
	}
}

/** Steps one visible character backward from `pos`, skipping strictly inside any collapsed `!` cluster. */
export function stepBackwardSkippingClusters(
	doc: Text,
	pos: number,
	clusters: readonly TextRange[],
): number {
	let cur = stepVisibleBackward(doc, pos);
	for (;;) {
		const hit = clusters.find((c) => cur > c.from && cur < c.to);
		if (!hit) return cur;
		cur = hit.from;
	}
}

/** Returns `true` when `tr` is an explicit whole-line deletion (`Delete Line`). */
export function isWholeLineDeletion(
	tr: Transaction,
	edits: ReadonlyArray<{ fromA: number; toA: number; insertedLen: number }>,
): boolean {
	if (tr.annotation(Transaction.userEvent) !== 'delete' || edits.length === 0) return false;
	const doc = tr.startState.doc;
	for (let i = 0; i < edits.length; i++) {
		const e = edits[i]!;
		if (e.insertedLen !== 0 || e.toA <= e.fromA) return false;
		if (e.fromA === 0 && e.toA === doc.length) continue;
		const startLine = doc.lineAt(e.fromA);
		if (e.fromA === startLine.from) {
			if (e.toA <= doc.length && e.toA > startLine.to) {
				const endLine = doc.lineAt(e.toA - 1);
				if (e.toA === endLine.to + 1) continue;
			}
		} else if (e.fromA > 0) {
			const prevLine = doc.lineAt(e.fromA - 1);
			const endLine = doc.lineAt(e.toA);
			if (e.fromA === prevLine.to && e.toA === endLine.to && endLine.to === doc.length) {
				continue;
			}
		}
		return false;
	}
	return true;
}
