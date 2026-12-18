import {
	EditorSelection,
	EditorState,
	type SelectionRange,
	type TransactionSpec,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	runBangHorizontalArrow,
	stepVisibleBackward,
	stepVisibleForward,
} from '../../src/adapters/codemirror/rhizome-bang-atomic-caret';
import { setCompositionFrozenEffect } from '../../src/adapters/codemirror/rhizome-inline-live-preview';
import {
	createInlinePropertyLivePreviewExtension,
	getCollapsedBangClusters,
	getInlinePropertyLivePreviewDecorations,
	isInlinePropertyCompositionFrozen,
} from '../../src/adapters/codemirror/rhizome-inline-property-live-preview';
import { installGlobalObsidianDomHelpers } from '../support/mock-dom';
import { editorLivePreviewField, setMockLivePreviewEffect } from '../support/mock-obsidian-app';

installGlobalObsidianDomHelpers();

interface FakeAtomicEditor {
	readonly getState: () => EditorState;
	readonly setState: (s: EditorState) => void;
	readonly pressArrow: (forward: boolean) => void;
	readonly pressBackspace: () => void;
	readonly pressDelete: () => void;
	readonly typeAtDomBoundary: (text: string, domOffset: number) => void;
}

function skipAtomic(state: EditorState, view: EditorView, pos: number, bias: -1 | 1): number {
	const sets = state.facet(EditorView.atomicRanges).map((fn) => fn(view));
	let cur = pos;
	for (;;) {
		let moved = 0;
		for (const set of sets) {
			set.between(cur - 1, cur + 1, (from, to) => {
				if (cur > from && cur < to) {
					const side = moved || bias;
					cur = side < 0 ? from : to;
					moved = side;
				}
			});
		}
		if (!moved) return cur;
	}
}

function createFakeAtomicEditor(
	doc: string,
	initialAnchor = 0,
	livePreview = true,
	composingRef: { composing: boolean } = { composing: false },
): FakeAtomicEditor {
	let state = EditorState.create({
		doc,
		selection: { anchor: initialAnchor },
		extensions: [
			editorLivePreviewField.init(() => livePreview),
			createInlinePropertyLivePreviewExtension(),
		],
	});

	const fakeView = {
		get state() {
			return state;
		},
		get composing() {
			return composingRef.composing;
		},
		moveByChar(r: SelectionRange, forward: boolean): SelectionRange {
			const raw = forward
				? stepVisibleForward(state.doc, r.head)
				: stepVisibleBackward(state.doc, r.head);
			const skipped = skipAtomic(state, fakeView, raw, forward ? 1 : -1);
			return EditorSelection.cursor(skipped, forward ? -1 : 1);
		},
		dispatch(...specs: TransactionSpec[]) {
			state = state.update(...specs).state;
		},
	} as unknown as EditorView;

	const accessors = {
		isLivePreviewActive: (s: EditorState) => s.field(editorLivePreviewField, false) === true,
		isCompositionFrozen: (s: EditorState) => isInlinePropertyCompositionFrozen(s),
		getClusters: (s: EditorState) => getCollapsedBangClusters(s),
		getAtomicRangeSet: (s: EditorState) =>
			s.facet(EditorView.atomicRanges)[0]?.(fakeView) ??
			EditorView.atomicRanges.of(() => {
				throw new Error('unreachable');
			}),
	} as Parameters<typeof runBangHorizontalArrow>[2];

	return {
		getState: () => state,
		setState: (s) => {
			state = s;
		},
		pressArrow(forward: boolean) {
			const handled = runBangHorizontalArrow(fakeView, forward, accessors);
			if (!handled) {
				const next = state.selection.ranges.map((r) =>
					r.empty
						? fakeView.moveByChar(r, forward)
						: EditorSelection.cursor(forward ? r.to : r.from, forward ? -1 : 1),
				);
				state = state.update({
					selection: EditorSelection.create(next, state.selection.mainIndex),
					userEvent: 'select',
				}).state;
			}
		},
		pressBackspace() {
			const changes = state.selection.ranges.flatMap((r) => {
				if (!r.empty) return [{ from: r.from, to: r.to, insert: '' }];
				if (r.head === 0) return [];
				const prev = stepVisibleBackward(state.doc, r.head);
				return [{ from: prev, to: r.head, insert: '' }];
			});
			if (changes.length === 0) return;
			const cs = state.changes(changes);
			const nextSel = state.selection.ranges.map((r) =>
				EditorSelection.cursor(cs.mapPos(r.from, -1), -1),
			);
			state = state.update({
				changes: cs,
				selection: EditorSelection.create(nextSel, state.selection.mainIndex),
				userEvent: 'delete.backward',
			}).state;
		},
		pressDelete() {
			const changes = state.selection.ranges.flatMap((r) => {
				if (!r.empty) return [{ from: r.from, to: r.to, insert: '' }];
				if (r.head >= state.doc.length) return [];
				const next = stepVisibleForward(state.doc, r.head);
				return [{ from: r.head, to: next, insert: '' }];
			});
			if (changes.length === 0) return;
			const cs = state.changes(changes);
			const nextSel = state.selection.ranges.map((r) =>
				EditorSelection.cursor(cs.mapPos(r.from, -1), 1),
			);
			state = state.update({
				changes: cs,
				selection: EditorSelection.create(nextSel, state.selection.mainIndex),
				userEvent: 'delete.forward',
			}).state;
		},
		typeAtDomBoundary(text: string, domOffset: number) {
			state = state.update({
				changes: { from: domOffset, to: domOffset, insert: text },
				selection: EditorSelection.cursor(domOffset + text.length, -1),
				userEvent: 'input.type',
			}).state;
		},
	};
}

function collectBangDecoTexts(state: EditorState): string[] {
	const set = getInlinePropertyLivePreviewDecorations(state);
	const out: string[] = [];
	set.between(0, state.doc.length, (from, to, deco) => {
		const rk = (deco.spec as { rhizomeKind?: string }).rhizomeKind;
		if (rk === 'bang-prop' || rk === 'bang-marker') {
			out.push(state.doc.sliceString(from, to));
		}
	});
	return out;
}

describe('Chunk 5.3 — Collapsed ! atomic caret stops, Backspace/Delete filters, and IME freeze', () => {
	it('steps one visible character across single and coalesced adjacent ! spans on ArrowRight/ArrowLeft and handles direction reversal', () => {
		const doc = 'ab%%!p1:: 1%%%%!p2:: 2%%cd';
		const ed = createFakeAtomicEditor(doc, 0);
		expect(getCollapsedBangClusters(ed.getState())).toEqual([{ from: 2, to: 24 }]);

		// Forward traversal: 0 ('|ab') -> 1 ('a|b') -> 2 ('ab|cd') -> 25 ('abc|d') -> 26 ('abcd|')
		const forwardStops: number[] = [ed.getState().selection.main.head];
		for (let i = 0; i < 4; i++) {
			ed.pressArrow(true);
			forwardStops.push(ed.getState().selection.main.head);
		}
		expect(forwardStops).toEqual([0, 1, 2, 25, 26]);
		expect(collectBangDecoTexts(ed.getState())).toEqual(['%%!p1:: 1%%', '%%!p2:: 2%%']);

		// Backward traversal: 26 ('abcd|') -> 25 ('abc|d') -> 24 ('ab|cd') -> 1 ('a|b') -> 0 ('|ab')
		const backwardStops: number[] = [ed.getState().selection.main.head];
		for (let i = 0; i < 4; i++) {
			ed.pressArrow(false);
			backwardStops.push(ed.getState().selection.main.head);
		}
		expect(backwardStops).toEqual([26, 25, 24, 1, 0]);

		// Direction reversal at left boundary (head=2, press ArrowLeft -> 1) and right boundary (head=24, press ArrowRight -> 25)
		ed.pressArrow(true); // 1
		ed.pressArrow(true); // 2 (at F)
		ed.pressArrow(false); // 1 (steps left from F)
		expect(ed.getState().selection.main.head).toBe(1);

		ed.setState(ed.getState().update({ selection: { anchor: 25 } }).state);
		ed.pressArrow(false); // 24 (at T)
		expect(ed.getState().selection.main.head).toBe(24);
		ed.pressArrow(true); // 25 (steps right from T)
		expect(ed.getState().selection.main.head).toBe(25);
	});

	it('steps across standalone-line ! PositionMarkers while preserving surrounding indentation and line breaks', () => {
		const doc = 'Top\n%%! ◊append — slot %%\nBottom';
		const markerEnd = 'Top\n%%! ◊append — slot %%'.length;
		const ed = createFakeAtomicEditor(doc, 3); // end of 'Top'

		// ArrowRight crosses `\n` onto line 1 col 0 (which is `F === 4`)
		ed.pressArrow(true);
		expect(ed.getState().selection.main.head).toBe(4);
		// Next ArrowRight steps over the entire `!` marker AND the trailing `\n` onto 'Bottom' (offset markerEnd + 1)
		ed.pressArrow(true);
		expect(ed.getState().selection.main.head).toBe(markerEnd + 1);
		expect(ed.getState().doc.sliceString(ed.getState().selection.main.head)).toBe('Bottom');

		// ArrowLeft from start of 'Bottom' steps across `\n` to `T === markerEnd`, then next ArrowLeft steps across `\n` back to end of 'Top' (3)
		ed.pressArrow(false);
		expect(ed.getState().selection.main.head).toBe(markerEnd);
		ed.pressArrow(false);
		expect(ed.getState().selection.main.head).toBe(3);

		// Joining prose onto a standalone `!` PositionMarker line reveals it visibly without deleting marker characters
		ed.pressDelete(); // deletes `\n` at 3 -> 'Top%%! ◊append — slot %%\nBottom'
		expect(ed.getState().doc.toString()).toBe('Top%%! ◊append — slot %%\nBottom');
		expect(collectBangDecoTexts(ed.getState())).toEqual([]);
	});

	it('pins typed text to the arrival side even when DOM contenteditable normalizes insertion to the opposite boundary', () => {
		const doc = 'a%%!k:: v%%b';
		const ed = createFakeAtomicEditor(doc, 0);
		ed.pressArrow(true); // arrives from left -> head === 1 (F)
		expect(ed.getState().selection.main.head).toBe(1);

		// Simulate Chromium DOM inserting at T (11) while CM6 selection head is at F (1)
		ed.typeAtDomBoundary('X', 11);
		expect(ed.getState().doc.toString()).toBe('aX%%!k:: v%%b');
		expect(ed.getState().selection.main.head).toBe(2);
		expect(collectBangDecoTexts(ed.getState())).toEqual(['%%!k:: v%%']);

		// Arrive from right -> head === T (12)
		ed.setState(ed.getState().update({ selection: { anchor: 13 } }).state);
		ed.pressArrow(false);
		expect(ed.getState().selection.main.head).toBe(12);

		// Simulate Chromium DOM inserting at F (2) while CM6 selection head is at T (12)
		ed.typeAtDomBoundary('Y', 2);
		expect(ed.getState().doc.toString()).toBe('aX%%!k:: v%%Yb');
		expect(ed.getState().selection.main.head).toBe(13);
		expect(collectBangDecoTexts(ed.getState())).toEqual(['%%!k:: v%%']);
	});

	it('deletes visible characters beyond collapsed ! spans on bare-caret Backspace/Delete, respects BOF/EOF no-ops, and handles newly coalesced seams', () => {
		// BOF / EOF boundaries
		const bofEof = createFakeAtomicEditor('%%!only:: 1%%', 13);
		bofEof.pressBackspace(); // F === 0 -> no-op, ! stays intact!
		expect(bofEof.getState().doc.toString()).toBe('%%!only:: 1%%');
		bofEof.setState(bofEof.getState().update({ selection: { anchor: 0 } }).state);
		bofEof.pressDelete(); // T === doc.length -> no-op, ! stays intact!
		expect(bofEof.getState().doc.toString()).toBe('%%!only:: 1%%');

		// Deleting visible 'b' between two `!` spans creates a newly coalesced cluster with caret at the seam
		const seamEd = createFakeAtomicEditor('a%%!p1:: 1%%b%%!p2:: 2%%c', 13); // after 'b'
		seamEd.pressBackspace();
		expect(seamEd.getState().doc.toString()).toBe('a%%!p1:: 1%%%%!p2:: 2%%c');
		expect(seamEd.getState().selection.main.head).toBe(12); // interior seam
		expect(getCollapsedBangClusters(seamEd.getState())).toEqual([{ from: 1, to: 23 }]);

		// Another Backspace at seam 12 deletes 'a' before F=1 rather than corrupting p1!
		seamEd.pressBackspace();
		expect(seamEd.getState().doc.toString()).toBe('%%!p1:: 1%%%%!p2:: 2%%c');
		expect(seamEd.getState().selection.main.head).toBe(0);

		// Forward Delete from F=0 deletes 'c' after T=22!
		seamEd.pressDelete();
		expect(seamEd.getState().doc.toString()).toBe('%%!p1:: 1%%%%!p2:: 2%%');

		// Pointer click landing on an interior seam snaps to the nearest outer cluster boundary, including multi-cursor merges
		const snapped = seamEd.getState().update({
			selection: EditorSelection.create(
				[EditorSelection.cursor(0), EditorSelection.cursor(11)],
				1,
			),
			userEvent: 'select.pointer',
		}).state;
		expect([0, 22]).toContain(snapped.selection.main.head);

		// Multi-cursor bare-caret Backspace where two cursors coalesce onto offset 0 does not throw RangeError on mainIndex
		const multiEd = createFakeAtomicEditor('x%%!p:: 1%%', 0);
		multiEd.setState(
			multiEd.getState().update({
				selection: EditorSelection.create(
					[EditorSelection.cursor(1), EditorSelection.cursor(11)],
					1,
				),
			}).state,
		);
		multiEd.pressBackspace();
		expect(multiEd.getState().doc.toString()).toBe('%%!p:: 1%%');
		expect(multiEd.getState().selection.ranges.length).toBe(1);
		expect(multiEd.getState().selection.main.head).toBe(0);
	});

	it('converts sweeping non-whole-line deletes across collapsed ! into reveal-first selection with directional head, while permitting explicit whole-line Delete Line', () => {
		const doc = 'keep\nlead %%!secret:: 42%% tail\nafter';
		const ed = createFakeAtomicEditor(doc, 0);

		// Simulate Mod+Backspace (`userEvent: 'delete.backward'` deleting from start of line 2 to end of line 2)
		const line2 = ed.getState().doc.line(2);
		ed.setState(ed.getState().update({ selection: EditorSelection.cursor(line2.to) }).state);
		const afterSweep = ed.getState().update({
			changes: { from: line2.from, to: line2.to, insert: '' },
			selection: EditorSelection.cursor(line2.from),
			userEvent: 'delete.backward',
		}).state;
		ed.setState(afterSweep);

		// Text is NOT deleted; instead, the spanned range is selected with backward orientation (anchor=to, head=from) and `!` reveals!
		expect(ed.getState().doc.toString()).toBe(doc);
		expect(ed.getState().selection.main.anchor).toBe(line2.to);
		expect(ed.getState().selection.main.head).toBe(line2.from);
		expect(collectBangDecoTexts(ed.getState())).toEqual([]);

		// Collapses again once selection leaves, and forward sweeping delete (`delete.forward`) keeps forward orientation (anchor=from, head=to)
		ed.setState(ed.getState().update({ selection: EditorSelection.cursor(line2.from) }).state);
		expect(collectBangDecoTexts(ed.getState())).toEqual(['%%!secret:: 42%%']);
		const afterForwardSweep = ed.getState().update({
			changes: { from: line2.from, to: line2.to, insert: '' },
			selection: EditorSelection.cursor(line2.from),
			userEvent: 'delete.forward',
		}).state;
		expect(afterForwardSweep.selection.main.anchor).toBe(line2.from);
		expect(afterForwardSweep.selection.main.head).toBe(line2.to);
		ed.setState(afterForwardSweep);

		// Collapses again once selection leaves
		ed.setState(ed.getState().update({ selection: { anchor: 0 } }).state);
		expect(collectBangDecoTexts(ed.getState())).toEqual(['%%!secret:: 42%%']);

		// Explicit whole-line Delete Line (`userEvent: 'delete'`, deleting `[line2.from, line2.to + 1]`) succeeds immediately
		const afterDeleteLine = ed.getState().update({
			changes: { from: line2.from, to: line2.to + 1, insert: '' },
			selection: EditorSelection.cursor(line2.from),
			userEvent: 'delete',
		}).state;
		expect(afterDeleteLine.doc.toString()).toBe('keep\nafter');
	});

	it('reveals ! on programmatic jump, range overlap, and live creation at the caret, and freezes collapse/reveal during IME composition', () => {
		const doc = 'Lead %%!hidden:: val%% tail';
		const bangFrom = doc.indexOf('%%!hidden:: val%%');
		const bangTo = bangFrom + '%%!hidden:: val%%'.length;
		const ed = createFakeAtomicEditor(doc, 0);
		expect(collectBangDecoTexts(ed.getState())).toEqual(['%%!hidden:: val%%']);

		// Programmatic jump strictly inside (e.g., search / sidebar click-to-jump) reveals and keeps sticky-open until caret leaves `[from, to]`
		ed.setState(ed.getState().update({ selection: { anchor: bangFrom + 3 } }).state);
		expect(collectBangDecoTexts(ed.getState())).toEqual([]);
		// Moving to outer boundary `bangTo` while sticky-open keeps it open until caret leaves `[bangFrom, bangTo]`
		ed.setState(ed.getState().update({ selection: { anchor: bangTo } }).state);
		expect(collectBangDecoTexts(ed.getState())).toEqual([]);
		// Moving outside collapses again
		ed.setState(ed.getState().update({ selection: { anchor: bangTo + 1 } }).state);
		expect(collectBangDecoTexts(ed.getState())).toEqual(['%%!hidden:: val%%']);

		// Live creation at the caret stays open while caret touches it, then collapses when caret leaves
		let liveState = EditorState.create({
			doc: 'Start ',
			selection: { anchor: 6 },
			extensions: [
				editorLivePreviewField.init(() => true),
				createInlinePropertyLivePreviewExtension(),
			],
		});
		liveState = liveState.update({
			changes: { from: 6, to: 6, insert: '%%!fresh:: 1%%' },
			selection: { anchor: 6 + '%%!fresh:: 1'.length },
			userEvent: 'input.type',
		}).state;
		expect(collectBangDecoTexts(liveState)).toEqual([]);
		liveState = liveState.update({
			changes: { from: liveState.doc.length, to: liveState.doc.length, insert: ' ok' },
			selection: { anchor: liveState.doc.length + 3 },
		}).state;
		expect(collectBangDecoTexts(liveState)).toEqual(['%%!fresh:: 1%%']);

		// IME composition freeze preserves collapsed `!` state across preedit updates and reconciles on `compositionend`
		ed.setState(ed.getState().update({ selection: { anchor: bangFrom } }).state);
		ed.setState(ed.getState().update({ effects: setCompositionFrozenEffect.of(true) }).state);
		expect(isInlinePropertyCompositionFrozen(ed.getState())).toBe(true);
		ed.setState(
			ed.getState().update({
				changes: { from: bangFrom, to: bangFrom, insert: 'にほん' },
				selection: { anchor: bangFrom + 5 },
				userEvent: 'input.type.compose',
			}).state,
		);
		// Caret is strictly inside mapped `!` range during preedit, yet `!` remains frozen collapsed!
		expect(collectBangDecoTexts(ed.getState())).toEqual(['%%!hidden:: val%%']);
		// Unfreezing reconciles immediately (caret is inside -> opens!)
		ed.setState(ed.getState().update({ effects: setCompositionFrozenEffect.of(false) }).state);
		expect(isInlinePropertyCompositionFrozen(ed.getState())).toBe(false);
		expect(collectBangDecoTexts(ed.getState())).toEqual([]);

		// Source mode disables atomic clusters completely
		ed.setState(ed.getState().update({ effects: setMockLivePreviewEffect.of(false) }).state);
		expect(getCollapsedBangClusters(ed.getState())).toEqual([]);
	});

	it('preserves collapsed ! property payloads intact across arbitrary bare-caret ArrowLeft/ArrowRight/Backspace/Delete sequences (fast-check)', () => {
		const atoms = ['a', 'é', '🙂', '\n', '%%!k1:: v1%%', '%%!k2:: v2%%'] as const;

		fc.assert(
			fc.property(
				fc.array(fc.constantFrom(...atoms), { minLength: 1, maxLength: 8 }),
				fc.array(fc.constantFrom('left', 'right', 'backspace', 'delete'), {
					minLength: 1,
					maxLength: 25,
				}),
				(parts, ops) => {
					const doc = parts.join('');
					const ed = createFakeAtomicEditor(doc, 0);
					const initialBangTexts = collectBangDecoTexts(ed.getState());

					for (const op of ops) {
						if (op === 'left') ed.pressArrow(false);
						else if (op === 'right') ed.pressArrow(true);
						else if (op === 'backspace') ed.pressBackspace();
						else ed.pressDelete();

						const s = ed.getState();
						const head = s.selection.main.head;
						for (const c of getCollapsedBangClusters(s)) {
							expect(c.to).toBeGreaterThan(c.from);
						}
						// Every originally collapsed `!` inline property remains verbatim and collapsed
						expect(collectBangDecoTexts(s)).toEqual(initialBangTexts);
						expect(head).toBeGreaterThanOrEqual(0);
						expect(head).toBeLessThanOrEqual(s.doc.length);
					}
				},
			),
			{ numRuns: 150 },
		);
	});
});
