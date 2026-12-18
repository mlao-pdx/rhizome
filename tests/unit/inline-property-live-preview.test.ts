import { EditorState, StateEffect } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	attachIdempotentCompositionListeners,
	setCompositionFrozenEffect,
} from '../../src/adapters/codemirror/rhizome-inline-live-preview';
import {
	createInlinePropertyLivePreviewExtension,
	EmptyPairValueWidget,
	getInlinePropertyLivePreviewDecorations,
	InlinePropertyDotWidget,
	PlainCommentBadgeWidget,
	PositionMarkerBadgeWidget,
} from '../../src/adapters/codemirror/rhizome-inline-property-live-preview';
import {
	createMockElement,
	installGlobalObsidianDomHelpers,
	type MockElement,
} from '../support/mock-dom';
import { editorLivePreviewField, setMockLivePreviewEffect } from '../support/mock-obsidian-app';

installGlobalObsidianDomHelpers();

interface CollectedDeco {
	readonly from: number;
	readonly to: number;
	readonly text: string;
	readonly kind:
		| 'pair-hidden-delim'
		| 'pair-content'
		| 'pair-empty'
		| 'dot-prop'
		| 'bang-prop'
		| 'bang-marker'
		| 'bare-content'
		| 'bare-empty'
		| 'position-marker'
		| 'plain-comment'
		| 'other';
	readonly widget: unknown;
}

function collectDecos(state: EditorState): CollectedDeco[] {
	const set = getInlinePropertyLivePreviewDecorations(state);
	const out: CollectedDeco[] = [];
	set.between(0, state.doc.length, (from, to, deco) => {
		const spec = deco.spec as { class?: string; widget?: unknown; rhizomeKind?: string };
		const text = state.doc.sliceString(from, to);
		let kind: CollectedDeco['kind'] = 'other';
		if (spec.widget instanceof InlinePropertyDotWidget) {
			kind = 'dot-prop';
		} else if (spec.widget instanceof PositionMarkerBadgeWidget) {
			kind = 'position-marker';
		} else if (spec.widget instanceof PlainCommentBadgeWidget) {
			kind = 'plain-comment';
		} else if (spec.widget instanceof EmptyPairValueWidget) {
			kind = 'pair-empty';
		} else if (spec.class === 'cm-rhizome-prop-pair-content') {
			kind = 'pair-content';
		} else if (spec.class === 'cm-rhizome-prop-bare-content') {
			kind = 'bare-content';
		} else if (spec.class === 'cm-rhizome-prop-bare-empty') {
			kind = 'bare-empty';
		} else if (!spec.widget && !spec.class) {
			if (spec.rhizomeKind === 'bang-prop') {
				kind = 'bang-prop';
			} else if (spec.rhizomeKind === 'bang-marker') {
				kind = 'bang-marker';
			} else {
				kind = 'pair-hidden-delim';
			}
		}
		out.push({ from, to, text, kind, widget: spec.widget });
	});
	return out;
}

describe('Inline property & plain-comment Live Preview StateField decorations', () => {
	it('returns Decoration.none in Source mode and decorates ~, ., !, bare, and ./! PositionMarkers in Live Preview', () => {
		const doc = [
			'Safe line',
			'Lead %%~role::%%Scout%%%% and %%.status > review:: draft%% and %%!secret:: hidden%%.',
			'- Author::   Ursula K. Le Guin  ',
			'- Empty::   ',
			'  %%. ◊prepend — top entries %%',
			'  %%! ◊append — hidden anchor %%',
		].join('\n');

		let state = EditorState.create({
			doc,
			selection: { anchor: 0 },
			extensions: [
				editorLivePreviewField.init(() => false),
				createInlinePropertyLivePreviewExtension(),
			],
		});
		expect(collectDecos(state)).toEqual([]);

		state = state.update({ effects: setMockLivePreviewEffect.of(true) }).state;
		const decos = collectDecos(state);

		expect(decos.map((d) => ({ kind: d.kind, text: d.text }))).toEqual([
			{ kind: 'pair-hidden-delim', text: '%%~role::%%' },
			{ kind: 'pair-content', text: 'Scout' },
			{ kind: 'pair-hidden-delim', text: '%%%%' },
			{ kind: 'dot-prop', text: '%%.status > review:: draft%%' },
			{ kind: 'bang-prop', text: '%%!secret:: hidden%%' },
			{ kind: 'bare-content', text: 'Ursula K. Le Guin' },
			{ kind: 'bare-empty', text: '::' },
			{ kind: 'position-marker', text: '%%. ◊prepend — top entries %%' },
			{ kind: 'bang-marker', text: '%%! ◊append — hidden anchor %%' },
		]);

		// Verify surrounding indentation and newline around standalone PositionMarkers are untouched
		const markerDeco = decos.find((d) => d.kind === 'position-marker')!;
		expect(state.doc.sliceString(markerDeco.from - 2, markerDeco.from)).toBe('  ');
		expect(state.doc.sliceString(markerDeco.to, markerDeco.to + 1)).toBe('\n');
		const bangMarkerDeco = decos.find((d) => d.kind === 'bang-marker')!;
		expect(state.doc.sliceString(bangMarkerDeco.from - 2, bangMarkerDeco.from)).toBe('  ');
		expect(bangMarkerDeco.to).toBe(doc.length);

		// Verify `.` property widget DOM, tooltip, aria-label, and click-to-reveal
		const dotDeco = decos.find((d) => d.kind === 'dot-prop')!;
		const dotWidget = dotDeco.widget as InlinePropertyDotWidget;
		expect(dotWidget.tooltipText).toBe('status > review: draft');

		let revealedCaret: number | null = null;
		let focused = false;
		const fakeView = {
			state,
			posAtDOM: () => dotDeco.from,
			dispatch: (spec: { selection?: { anchor: number } }) => {
				if (spec.selection) revealedCaret = spec.selection.anchor;
			},
			focus: () => {
				focused = true;
			},
		} as unknown as EditorView;

		const dotDom = dotWidget.toDOM(fakeView) as unknown as MockElement;
		expect(dotDom.classList.contains('cm-rhizome-prop-dot-badge')).toBe(true);
		expect(dotDom.textContent).toBe('·');
		expect(dotDom.getAttribute('aria-label')).toBe('Inline property status > review: draft');
		expect(dotDom.getAttribute('data-tooltip')).toBe('status > review: draft');
		expect(dotDom.getAttribute('data-tooltip-position')).toBe('top');
		expect(dotDom.getAttribute('data-tooltip-delay')).toBe('100');

		dotDom.dispatchEvent('mousedown', { button: 0 });
		expect(focused).toBe(true);
		expect(state.doc.sliceString(dotDeco.from, revealedCaret!)).toBe('%%.status > review::');
		dotWidget.destroy(dotDom as unknown as HTMLElement);

		// Verify `.` PositionMarker badge DOM & tooltip
		const markerWidget = markerDeco.widget as PositionMarkerBadgeWidget;
		expect(markerWidget.tooltipText).toBe('◊prepend — top entries');
		const markerDom = markerWidget.toDOM(fakeView) as unknown as MockElement;
		expect(markerDom.classList.contains('cm-rhizome-position-marker-badge')).toBe(true);
		expect(markerDom.textContent).toBe('◊');
		expect(markerDom.getAttribute('data-tooltip')).toBe('◊prepend — top entries');
		markerWidget.destroy(markerDom as unknown as HTMLElement);
	});

	it('reveals ~ header and closer independently on caret touch and renders EmptyPairValueWidget when ~ content is empty', () => {
		const doc = 'Lead %%~role::%%Scout%%%% mid %%~empty::%%%%%% end';
		let state = EditorState.create({
			doc,
			selection: { anchor: 0 },
			extensions: [
				editorLivePreviewField.init(() => true),
				createInlinePropertyLivePreviewExtension(),
			],
		});

		const initial = collectDecos(state);
		expect(initial.map((d) => ({ kind: d.kind, text: d.text }))).toEqual([
			{ kind: 'pair-hidden-delim', text: '%%~role::%%' },
			{ kind: 'pair-content', text: 'Scout' },
			{ kind: 'pair-hidden-delim', text: '%%%%' },
			{ kind: 'pair-hidden-delim', text: '%%~empty::%%' },
			{ kind: 'pair-empty', text: '%%%%' },
		]);

		// Moving cursor between two prose offsets (0 -> 2) preserves exact DecorationSet identity
		const beforeProseMove = getInlinePropertyLivePreviewDecorations(state);
		state = state.update({ selection: { anchor: 2 } }).state;
		expect(getInlinePropertyLivePreviewDecorations(state)).toBe(beforeProseMove);

		// Caret inside `~` header (`%%~ro^le::%%`) reveals ONLY header; content underline and closer stay active
		const headerIdx = doc.indexOf('%%~role::%%');
		state = state.update({ selection: { anchor: headerIdx + 5 } }).state;
		expect(
			collectDecos(state)
				.filter((d) => d.to <= doc.indexOf(' mid '))
				.map((d) => ({ kind: d.kind, text: d.text })),
		).toEqual([
			{ kind: 'pair-content', text: 'Scout' },
			{ kind: 'pair-hidden-delim', text: '%%%%' },
		]);

		// Caret strictly inside content (`Sc^out`, not touching header.to or closer.from) keeps BOTH delimiters collapsed
		const contentIdx = doc.indexOf('Scout');
		state = state.update({ selection: { anchor: contentIdx + 2 } }).state;
		expect(
			collectDecos(state)
				.filter((d) => d.to <= doc.indexOf(' mid '))
				.map((d) => ({ kind: d.kind, text: d.text })),
		).toEqual([
			{ kind: 'pair-hidden-delim', text: '%%~role::%%' },
			{ kind: 'pair-content', text: 'Scout' },
			{ kind: 'pair-hidden-delim', text: '%%%%' },
		]);

		// Caret at `content.to === trailer.from` (`Scout^%%%%`, simulating typing right before closer)
		// keeps header collapsed while revealing closer independently!
		state = state.update({ selection: { anchor: contentIdx + 'Scout'.length } }).state;
		expect(
			collectDecos(state)
				.filter((d) => d.to <= doc.indexOf(' mid '))
				.map((d) => ({ kind: d.kind, text: d.text })),
		).toEqual([
			{ kind: 'pair-hidden-delim', text: '%%~role::%%' },
			{ kind: 'pair-content', text: 'Scout' },
		]);

		// Caret at `%%~empty::%%^%%%%` touches both headerRange.to and trailerRange.from -> both revealed
		const emptyContentPos = doc.indexOf('%%~empty::%%') + '%%~empty::%%'.length;
		const emptyPairDeco = initial.find((d) => d.kind === 'pair-empty')!;
		const emptyPairWidget = emptyPairDeco.widget as EmptyPairValueWidget;
		expect(emptyPairWidget.tooltipText).toBe('empty: null');

		// Clicking EmptyPairValueWidget lands in the empty content slot (`%%~empty::%%^%%%%`), even if posAtDOM returns trailerTo
		for (const reportedPos of [emptyPairDeco.from, emptyPairDeco.to]) {
			let clickedCaret: number | null = null;
			const fakeEmptyView = {
				state,
				posAtDOM: () => reportedPos,
				dispatch: (spec: { selection?: { anchor: number } }) => {
					if (spec.selection) clickedCaret = spec.selection.anchor;
				},
				focus: () => {},
			} as unknown as EditorView;
			const emptyDom = emptyPairWidget.toDOM(fakeEmptyView) as unknown as MockElement;
			emptyDom.dispatchEvent('mousedown', { button: 0 });
			expect(clickedCaret).toBe(emptyContentPos);
			emptyPairWidget.destroy(emptyDom as unknown as HTMLElement);
		}

		state = state.update({ selection: { anchor: emptyContentPos } }).state;
		expect(
			collectDecos(state).filter((d) => d.from >= doc.indexOf('%%~empty::%%')),
		).toHaveLength(0);
	});

	it('respects collapsePlainComments toggle: collapses single-line plain comments and plain PositionMarkers while never collapsing multi-line block comments or malformed failures', () => {
		let collapsePlain = false;
		const refreshEffect = StateEffect.define<void>();
		const doc = [
			'Safe line',
			'Prose %% editorial note %% and %%%% tail',
			'%% ◊append   bottom slot %%',
			'%%.status: draft%%',
			'%% ◊preprend %%',
			'%%',
			'Multi-line block comment',
			'%%',
		].join('\n');

		let state = EditorState.create({
			doc,
			selection: { anchor: 0 },
			extensions: [
				editorLivePreviewField.init(() => true),
				createInlinePropertyLivePreviewExtension({
					getCollapsePlainComments: () => collapsePlain,
					configRefreshEffect: refreshEffect,
				}),
			],
		});

		// Off by default: zero decorations on plain comments, plain markers, failures, or block comments
		expect(collectDecos(state)).toEqual([]);

		// Turn on collapsePlainComments and dispatch configRefreshEffect
		collapsePlain = true;
		state = state.update({ effects: refreshEffect.of(undefined) }).state;
		const collapsed = collectDecos(state);

		expect(collapsed.map((d) => ({ kind: d.kind, text: d.text }))).toEqual([
			{ kind: 'plain-comment', text: '%% editorial note %%' },
			{ kind: 'plain-comment', text: '%%%%' },
			{ kind: 'position-marker', text: '%% ◊append   bottom slot %%' },
		]);

		const noteWidget = collapsed[0]!.widget as PlainCommentBadgeWidget;
		expect(noteWidget.tooltipText).toBe('editorial note');
		const emptyWidget = collapsed[1]!.widget as PlainCommentBadgeWidget;
		expect(emptyWidget.tooltipText).toBe('Empty comment');
		const plainMarkerWidget = collapsed[2]!.widget as PositionMarkerBadgeWidget;
		expect(plainMarkerWidget.tooltipText).toBe('◊append — bottom slot');
		expect(plainMarkerWidget.sigil).toBeNull();

		// Touching the plain comment reveals its raw syntax synchronously
		const commentFrom = doc.indexOf('%% editorial note %%');
		state = state.update({ selection: { anchor: commentFrom + 4 } }).state;
		expect(collectDecos(state).map((d) => d.text)).toEqual([
			'%%%%',
			'%% ◊append   bottom slot %%',
		]);
	});

	it('freezes decorations across edits while IME composition is active and suppresses decorations on ◊Rhizome 001 opted-out notes', () => {
		const doc = 'Lead %%.stage:: alpha%% end';
		let state = EditorState.create({
			doc,
			selection: { anchor: 0 },
			extensions: [
				editorLivePreviewField.init(() => true),
				createInlinePropertyLivePreviewExtension(),
			],
		});

		const initial = collectDecos(state);
		expect(initial).toHaveLength(1);
		const origFrom = initial[0]!.from;

		// Freeze IME composition and insert prefix + move cursor onto the shifted decoration:
		// decoration maps across tr.changes without revealing mid-composition!
		state = state.update({ effects: setCompositionFrozenEffect.of(true) }).state;
		state = state.update({
			changes: { from: 0, to: 0, insert: 'あいう ' },
			selection: { anchor: origFrom + 6 },
		}).state;
		const frozen = collectDecos(state);
		expect(frozen).toHaveLength(1);
		expect(frozen[0]!.from).toBe(origFrom + 4);

		// Ending composition re-evaluates touch-to-reveal immediately (caret is inside -> revealed!)
		state = state.update({ effects: setCompositionFrozenEffect.of(false) }).state;
		expect(collectDecos(state)).toHaveLength(0);

		// Moving caret away collapses again
		state = state.update({ selection: { anchor: 0 } }).state;
		expect(collectDecos(state)).toHaveLength(1);

		// Opted-out `◊Rhizome: {"001": true}` frontmatter suppresses decorations
		const optedOut = EditorState.create({
			doc: '---\n"◊Rhizome":\n  "001": true\n---\nBody %%.stage:: alpha%%',
			selection: { anchor: 0 },
			extensions: [
				editorLivePreviewField.init(() => true),
				createInlinePropertyLivePreviewExtension({ getCollapsePlainComments: () => true }),
			],
		});
		expect(collectDecos(optedOut)).toEqual([]);
	});

	it('leaves INLINE_CLOSER_HAZARD properties and PositionMarkers uncollapsed and reference-counts shared IME composition listeners', async () => {
		const hazardDoc = [
			'Safe line',
			'%%.progress:: 50%%%',
			'%%!progress:: 50%%%',
			'%%.escaped:: val\\%%',
			'%%!escaped:: val\\%%',
			'%%~rate::%%50%%%%%',
			'%%. ◊prepend \\%%',
			'%%! ◊prepend %%%%',
			'%% ◊append %%%%',
		].join('\n');

		const hazardState = EditorState.create({
			doc: hazardDoc,
			selection: { anchor: 0 },
			extensions: [
				editorLivePreviewField.init(() => true),
				createInlinePropertyLivePreviewExtension({ getCollapsePlainComments: () => true }),
			],
		});
		expect(collectDecos(hazardState)).toEqual([]);

		// Directly adjacent comments (including pair `%%%%` followed by `.`/`!` and `%%%%` empty comment) are NOT closer hazards
		const adjacentValidDoc =
			'Lead %%~role::%%Scout%%%%%%!secret:: 1%%%%%% and %%!tag:: a%%%%%%%%%%';
		const adjacentState = EditorState.create({
			doc: adjacentValidDoc,
			selection: { anchor: 0 },
			extensions: [
				editorLivePreviewField.init(() => true),
				createInlinePropertyLivePreviewExtension(),
			],
		});
		expect(collectDecos(adjacentState).map((d) => ({ kind: d.kind, text: d.text }))).toEqual([
			{ kind: 'pair-hidden-delim', text: '%%~role::%%' },
			{ kind: 'pair-content', text: 'Scout' },
			{ kind: 'pair-hidden-delim', text: '%%%%' },
			{ kind: 'bang-prop', text: '%%!secret:: 1%%' },
			{ kind: 'bang-prop', text: '%%!tag:: a%%' },
		]);

		// Reference-counted IME listener attachment across multiple ViewPlugins on one contentDOM
		const contentDOM = createMockElement('div') as unknown as MockElement;
		const dispatchedFrozen: boolean[] = [];
		const mockView = {
			contentDOM,
			dispatch: (spec: { effects?: unknown }) => {
				const eff = spec.effects as { is?: (t: unknown) => boolean; value?: boolean };
				if (eff && typeof eff.is === 'function' && eff.is(setCompositionFrozenEffect)) {
					dispatchedFrozen.push(Boolean(eff.value));
				}
			},
		} as unknown as EditorView;

		const releaseFirst = attachIdempotentCompositionListeners(mockView);
		const releaseSecond = attachIdempotentCompositionListeners(mockView);
		expect(releaseFirst).not.toBeNull();
		expect(releaseSecond).not.toBeNull();

		// Both plugins mounted -> dispatches once per composition event (no duplicates)
		contentDOM.dispatchEvent('compositionstart');
		expect(dispatchedFrozen).toEqual([true]);

		// Releasing the FIRST consumer leaves the SECOND consumer's IME listener intact!
		releaseFirst!();
		releaseFirst!(); // idempotent double-release guard
		contentDOM.dispatchEvent('compositionend');
		expect(dispatchedFrozen).toEqual([true, false]);

		// Releasing the LAST consumer detaches the DOM listeners cleanly
		releaseSecond!();
		contentDOM.dispatchEvent('compositionstart');
		expect(dispatchedFrozen).toEqual([true, false]);

		// Live DOM views (`view.dom` present) defer freeze dispatch to a microtask even when detached (`isConnected: false`)
		const liveContentDOM = createMockElement('div') as unknown as MockElement;
		const liveDispatched: boolean[] = [];
		const liveMockView = {
			dom: { isConnected: false },
			contentDOM: liveContentDOM,
			dispatch: (spec: { effects?: unknown }) => {
				const eff = spec.effects as { is?: (t: unknown) => boolean; value?: boolean };
				if (eff && typeof eff.is === 'function' && eff.is(setCompositionFrozenEffect)) {
					liveDispatched.push(Boolean(eff.value));
				}
			},
		} as unknown as EditorView;
		const releaseLive = attachIdempotentCompositionListeners(liveMockView);
		liveContentDOM.dispatchEvent('compositionstart');
		liveContentDOM.dispatchEvent('compositionend');
		expect(liveDispatched).toEqual([]); // deferred to microtask
		await Promise.resolve();
		expect(liveDispatched).toEqual([true, false]);
		releaseLive!();
	});
});
