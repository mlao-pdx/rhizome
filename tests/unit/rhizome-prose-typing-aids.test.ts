import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { setCompositionFrozenEffect } from '../../src/adapters/codemirror/rhizome-inline-live-preview';
import {
	applyEmptyPairBackspace,
	applyProseInlineCharInput,
	applyStatelessTabHop,
	createRhizomeProseTypingAidsExtension,
} from '../../src/adapters/codemirror/rhizome-prose-typing-aids';

function createStatefulViewHarness(
	initialDocWithCaret: string,
	options?: { readonly isSuggestOpen?: () => boolean; readonly composing?: boolean },
) {
	const caretIdx = initialDocWithCaret.indexOf('^');
	if (caretIdx === -1) {
		throw new Error('Expected ^ caret marker in initialDocWithCaret');
	}
	const doc = initialDocWithCaret.slice(0, caretIdx) + initialDocWithCaret.slice(caretIdx + 1);
	let state = EditorState.create({
		doc,
		selection: { anchor: caretIdx },
		extensions: [createRhizomeProseTypingAidsExtension(options?.isSuggestOpen)],
	});
	let composing = options?.composing ?? false;

	const view = {
		get state() {
			return state;
		},
		get composing() {
			return composing;
		},
		dom: { ownerDocument: { querySelector: () => null } },
		dispatch: (...specs: readonly TransactionSpec[]) => {
			state = state.update(...specs).state;
		},
	} as unknown as EditorView;

	return {
		view,
		setComposing(next: boolean) {
			composing = next;
		},
		dispatchEffect(frozen: boolean) {
			state = state.update({ effects: setCompositionFrozenEffect.of(frozen) }).state;
		},
		type(chars: string) {
			for (const ch of chars) {
				const pos = state.selection.main.head;
				const handled = applyProseInlineCharInput(view, pos, pos, ch);
				if (!handled) {
					state = state.update({
						changes: { from: pos, to: pos, insert: ch },
						selection: { anchor: pos + ch.length },
					}).state;
				}
			}
		},
		backspace(): boolean {
			const handled = applyEmptyPairBackspace(view);
			if (!handled) {
				const pos = state.selection.main.head;
				if (pos > 0) {
					state = state.update({
						changes: { from: pos - 1, to: pos, insert: '' },
						selection: { anchor: pos - 1 },
					}).state;
				}
			}
			return handled;
		},
		tab(): boolean {
			return applyStatelessTabHop(view, options?.isSuggestOpen);
		},
		snapshot(): string {
			const pos = state.selection.main.head;
			const raw = state.doc.toString();
			return `${raw.slice(0, pos)}^${raw.slice(pos)}`;
		},
	};
}

describe('CodeMirror 6 prose inline typing aids', () => {
	it('expands %%., %%!, and %%~ both without and with Obsidian auto-paired %% (including line-start)', () => {
		const hDot = createStatefulViewHarness('Lead %%^');
		hDot.type('.');
		expect(hDot.snapshot()).toBe('Lead %%.^%%');

		const hDotPaired = createStatefulViewHarness('Lead %%^%% tail');
		hDotPaired.type('.');
		expect(hDotPaired.snapshot()).toBe('Lead %%.^%% tail');

		const hBangLineStart = createStatefulViewHarness('%%^');
		hBangLineStart.type('!');
		expect(hBangLineStart.snapshot()).toBe('%%!^%%');

		const hPairPaired = createStatefulViewHarness('%%^%%');
		hPairPaired.type('~');
		expect(hPairPaired.snapshot()).toBe('%%~^::%%%%%%');

		// Does not cannibalize an adjacent closed comment when auto-pair is OFF
		const hNeighbor = createStatefulViewHarness('%%^%%.other:: 1%%');
		hNeighbor.type('.');
		expect(hNeighbor.snapshot()).toBe('%%.^%%%%.other:: 1%%');
	});

	it('never expands sentence punctuation . or ! typed immediately after a closed %% comment', () => {
		const hAfterComment = createStatefulViewHarness('The hero arrived %%check timeline%%^');
		hAfterComment.type('.');
		expect(hAfterComment.snapshot()).toBe('The hero arrived %%check timeline%%.^');

		const hAfterProp = createStatefulViewHarness('Score %%.rating:: 5%%^');
		hAfterProp.type('!');
		expect(hAfterProp.snapshot()).toBe('Score %%.rating:: 5%%!^');

		const hAfterPair = createStatefulViewHarness('Lead %%~role::%%Scout%%%%^');
		hAfterPair.type('.');
		expect(hAfterPair.snapshot()).toBe('Lead %%~role::%%Scout%%%%.^');
	});

	it('suppresses sigiled opener expansion inside frontmatter, fenced code, inline code, math, HTML, and prior block comments', () => {
		const fm = createStatefulViewHarness('---\nnote: %%^\n---\n');
		fm.type('.');
		expect(fm.snapshot()).toBe('---\nnote: %%.^\n---\n');

		const fenced = createStatefulViewHarness('```md\n%%^\n```');
		fenced.type('~');
		expect(fenced.snapshot()).toBe('```md\n%%~^\n```');

		const inlineCode = createStatefulViewHarness('Code `%%^` here');
		inlineCode.type('!');
		expect(inlineCode.snapshot()).toBe('Code `%%!^` here');

		const math = createStatefulViewHarness('Math $x + %%^$');
		math.type('.');
		expect(math.snapshot()).toBe('Math $x + %%.^$');

		const escapedBackslashBeforeMath = createStatefulViewHarness('Math \\\\$x + %%^$');
		escapedBackslashBeforeMath.type('.');
		expect(escapedBackslashBeforeMath.snapshot()).toBe('Math \\\\$x + %%.^$');

		const blockComment = createStatefulViewHarness('%%\nInside block %%^\n%%');
		blockComment.type('.');
		expect(blockComment.snapshot()).toBe('%%\nInside block %%.^\n%%');
	});

	it('supports single colons in ns:key and jumps into content slot on :: or Tab inside ~ headers', () => {
		const h = createStatefulViewHarness('%%^%%');
		h.type('~');
		expect(h.snapshot()).toBe('%%~^::%%%%%%');

		h.type('ns:key');
		expect(h.snapshot()).toBe('%%~ns:key^::%%%%%%');

		h.type('::');
		expect(h.snapshot()).toBe('%%~ns:key::%%^%%%%');

		h.type('Lead');
		expect(h.snapshot()).toBe('%%~ns:key::%%Lead^%%%%');

		expect(h.tab()).toBe(true);
		expect(h.snapshot()).toBe('%%~ns:key::%%Lead%%%%^');

		const hTabHeader = createStatefulViewHarness('%%~role^::%%%%%%');
		expect(hTabHeader.tab()).toBe(true);
		expect(hTabHeader.snapshot()).toBe('%%~role::%%^%%%%');
	});

	it('inserts "% " after digits before closing %% in . / ! properties and steps 1 char per % on closers otherwise', () => {
		const hPct = createStatefulViewHarness('%%.progress:: 50^%%');
		hPct.type('%');
		expect(hPct.snapshot()).toBe('%%.progress:: 50% ^%%');

		// Subsequent manual %% overtypes the closer cleanly without producing %%%
		hPct.type('%%');
		expect(hPct.snapshot()).toBe('%%.progress:: 50% %%^');

		const hPairClose = createStatefulViewHarness('%%~role::%%Scout^%%%%');
		hPairClose.type('%%%%');
		expect(hPairClose.snapshot()).toBe('%%~role::%%Scout%%%%^');
	});

	it('deletes symmetric empty pairs on Backspace and hops closing ` on inline lozenge expressions via Tab unless suggest is open', () => {
		const hDot = createStatefulViewHarness('Lead %%.^%% tail');
		expect(hDot.backspace()).toBe(true);
		expect(hDot.snapshot()).toBe('Lead ^ tail');

		const hBang = createStatefulViewHarness('%%!^%%');
		expect(hBang.backspace()).toBe(true);
		expect(hBang.snapshot()).toBe('^');

		const hPair = createStatefulViewHarness('%%~^::%%%%%%');
		expect(hPair.backspace()).toBe(true);
		expect(hPair.snapshot()).toBe('^');

		let suggestOpen = true;
		const hLoz = createStatefulViewHarness('Title: `◊ this.file.basename^`', {
			isSuggestOpen: () => suggestOpen,
		});
		expect(hLoz.tab()).toBe(false);
		expect(hLoz.snapshot()).toBe('Title: `◊ this.file.basename^`');

		suggestOpen = false;
		expect(hLoz.tab()).toBe(true);
		expect(hLoz.snapshot()).toBe('Title: `◊ this.file.basename`^');
	});

	it('bails out cleanly during active IME composition or frozen composition state', () => {
		const h = createStatefulViewHarness('%%^', { composing: true });
		h.type('.');
		expect(h.snapshot()).toBe('%%.^');

		const hFrozen = createStatefulViewHarness('%%.^%%');
		hFrozen.dispatchEffect(true);
		expect(hFrozen.backspace()).toBe(false);
		expect(hFrozen.tab()).toBe(false);
	});
});
