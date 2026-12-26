import { EditorState, Prec, type TransactionSpec } from '@codemirror/state';
import { type EditorView, keymap } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	applyEmptyPairBackspace,
	applyProseInlineCharInput,
	applyRhizomeBlockEnter,
	applyStatelessTabHop,
	createRhizomeProseTypingAidsExtension,
} from '../../src/adapters/codemirror/rhizome-prose-typing-aids';

function createHarness(
	initialDocWithCaret: string,
	options?: {
		readonly isSuggestOpen?: () => boolean;
		readonly hostPath?: string | null;
	},
) {
	const caretIdx = initialDocWithCaret.indexOf('^');
	if (caretIdx === -1) throw new Error('Expected ^ caret marker');
	const doc = initialDocWithCaret.slice(0, caretIdx) + initialDocWithCaret.slice(caretIdx + 1);
	const hostContext = {
		hostPath: options?.hostPath ?? 'Notes/Test.md',
		folderConfig: { rhizomeFolder: 'Rhizome', configDir: '.obsidian' },
	};
	let state = EditorState.create({
		doc,
		selection: { anchor: caretIdx },
		extensions: [
			createRhizomeProseTypingAidsExtension({
				isSuggestOpen: options?.isSuggestOpen,
				resolveHostContext: () => hostContext,
			}),
		],
	});

	const view = {
		get state() {
			return state;
		},
		get composing() {
			return false;
		},
		dom: { ownerDocument: { getElementsByClassName: () => [] } },
		dispatch: (...specs: readonly TransactionSpec[]) => {
			state = state.update(...specs).state;
		},
	} as unknown as EditorView;

	return {
		type(chars: string) {
			for (const ch of chars) {
				const main = state.selection.main;
				const handled = applyProseInlineCharInput(view, main.from, main.to, ch);
				if (!handled) {
					state = state.update({
						changes: { from: main.from, to: main.to, insert: ch },
						selection: { anchor: main.from + ch.length },
					}).state;
				}
			}
		},
		select(from: number, to: number) {
			state = state.update({ selection: { anchor: from, head: to } }).state;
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
		enter(): boolean {
			return applyRhizomeBlockEnter(view, options?.isSuggestOpen, () => hostContext);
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

describe('Category 1 language-wide typing ergonomics (Chunk 5.6a)', () => {
	it('pairs {{ ^ }}, {{- ^ -}}, {% ^ %} (consuming auto-paired }), {%- ^ -%}, {% # ^ %}, and cleans them up on Backspace', () => {
		const hOut = createHarness('```rhizome\n{^}\n```');
		hOut.type('{');
		expect(hOut.snapshot()).toBe('```rhizome\n{{ ^ }}\n```');
		// Backspace inside {{ ^ }} deletes the whole pair
		expect(hOut.backspace()).toBe(true);
		expect(hOut.snapshot()).toBe('```rhizome\n^\n```');

		const hOutTrim = createHarness('```rhizome\n{^\n```');
		hOutTrim.type('{');
		// Move right after {{ to type `-`
		const hDash = createHarness('```rhizome\n{{^ }}\n```');
		hDash.type('-');
		expect(hDash.snapshot()).toBe('```rhizome\n{{- ^ -}}\n```');
		expect(hDash.backspace()).toBe(true);
		expect(hDash.snapshot()).toBe('```rhizome\n^\n```');

		const hTag = createHarness('```rhizome\n{^}\n```');
		hTag.type('%');
		expect(hTag.snapshot()).toBe('```rhizome\n{% ^ %}\n```');
		hTag.type('#');
		expect(hTag.snapshot()).toBe('```rhizome\n{% # ^ %}\n```');
		expect(hTag.backspace()).toBe(true);
		expect(hTag.snapshot()).toBe('```rhizome\n^\n```');

		const hTagTrim = createHarness('```rhizome\n{%^ %}\n```');
		hTagTrim.type('-');
		expect(hTagTrim.snapshot()).toBe('```rhizome\n{%- ^ -%}\n```');
		expect(hTagTrim.backspace()).toBe(true);
		expect(hTagTrim.snapshot()).toBe('```rhizome\n^\n```');
	});

	it('auto-closes the 8 paired block tags on Enter, suppresses {% query %} in partials/layouts, and expands single-tag {% rhizome %} to multi-line', () => {
		const hIf = createHarness('```rhizome\n  {%- if this.done -%}^\n```');
		expect(hIf.enter()).toBe(true);
		expect(hIf.snapshot()).toBe(
			'```rhizome\n  {%- if this.done -%}\n  \t^\n  {%- endif -%}\n```',
		);

		// Suppressed when matching closer already exists
		const hAlreadyClosed = createHarness('```rhizome\n{% if this.done %}^\n{% endif %}\n```');
		expect(hAlreadyClosed.enter()).toBe(false);

		// {% query %} auto-closes in normal notes, suppressed inside partials/ and layouts/
		const hQueryRoot = createHarness('```rhizome\n{% query q %}^\n```');
		expect(hQueryRoot.enter()).toBe(true);
		expect(hQueryRoot.snapshot()).toBe('```rhizome\n{% query q %}\n\t^\n{% endquery %}\n```');

		const hQueryPartial = createHarness('```rhizome\n{% query q %}^\n```', {
			hostPath: 'Rhizome/partials/card.md',
		});
		expect(hQueryPartial.enter()).toBe(false);

		// Single-tag {% rhizome^ %} expands to multi-line {% rhizome\n\t^\n%} (never {% endrhizome %})
		const hRhizome = createHarness('```rhizome\n{%- rhizome^ -%}\n```');
		expect(hRhizome.enter()).toBe(true);
		expect(hRhizome.snapshot()).toBe('```rhizome\n{%- rhizome\n\t^\n-%}\n```');

		// Delimiter-free script 7-tag subset
		const hScript = createHarness('```rhizome\n{% rhizome\n  for x in items^\n%}\n```');
		expect(hScript.enter()).toBe(true);
		expect(hScript.snapshot()).toBe(
			'```rhizome\n{% rhizome\n  for x in items\n  \t^\n  endfor\n%}\n```',
		);
	});

	it('inserts trailing space on `◊` inside empty backticks and auto-escapes `|` as `\\|` inside GFM table lozenges outside strings/regexes', () => {
		const hSignet = createHarness('Count: `^`');
		hSignet.type('◊');
		expect(hSignet.snapshot()).toBe('Count: `◊ ^`');
		expect(hSignet.backspace()).toBe(true);
		expect(hSignet.snapshot()).toBe('Count: ^');

		const hTable = createHarness('| Col |\n| --- |\n| `◊ this.title ^` |');
		hTable.type('|');
		expect(hTable.snapshot()).toBe('| Col |\n| --- |\n| `◊ this.title \\|^` |');

		// Inside string literal on table row: raw `|` is NOT escaped
		const hTableStr = createHarness('| Col |\n| --- |\n| `◊ "a^"` |');
		hTableStr.type('|');
		expect(hTableStr.snapshot()).toBe('| Col |\n| --- |\n| `◊ "a|^"` |');

		// Outside table row: raw `|` is NOT escaped
		const hProse = createHarness('Prose: `◊ this.title ^`');
		hProse.type('|');
		expect(hProse.snapshot()).toBe('Prose: `◊ this.title |^`');
	});

	it('pairs ~^~ in expressions, all Rhizome inline property carriers, and (Effort:^) without interfering with ~~strikethrough~~ in prose', () => {
		const hExpr = createHarness('```rhizome\n{{ ^ }}\n```');
		hExpr.type('~');
		expect(hExpr.snapshot()).toBe('```rhizome\n{{ ~^~ }}\n```');
		expect(hExpr.backspace()).toBe(true);
		expect(hExpr.snapshot()).toBe('```rhizome\n{{ ^ }}\n```');

		const hSingle = createHarness('%%.est:: ^%%');
		hSingle.type('~');
		expect(hSingle.snapshot()).toBe('%%.est:: ~^~%%');

		const hPair = createHarness('%%~est::%%^%%%%');
		hPair.type('~');
		expect(hPair.snapshot()).toBe('%%~est::%%~^~%%%%');

		const hBareArr = createHarness('- est:: [~1, 2~, ^]');
		hBareArr.type('~');
		expect(hBareArr.snapshot()).toBe('- est:: [~1, 2~, ~^~]');

		const hEffort = createHarness('- [ ] Ship feature (Effort:^)');
		hEffort.type('~');
		expect(hEffort.snapshot()).toBe('- [ ] Ship feature (Effort:~^~)');

		// Plain prose `~~strikethrough~~` never triggers `~^~`
		const hProseStrike = createHarness('Normal ^prose');
		hProseStrike.type('~~');
		expect(hProseStrike.snapshot()).toBe('Normal ~~^prose');
	});

	it('pairs /^/ after matches/?matches/exclude: (never on numeric division) and .( ^ ) on property paths', () => {
		const hRegex = createHarness(
			'```rhizome\n{% query q %}\n.title ?matches ^\n{% endquery %}\n```',
		);
		hRegex.type('/');
		expect(hRegex.snapshot()).toBe(
			'```rhizome\n{% query q %}\n.title ?matches /^/\n{% endquery %}\n```',
		);
		expect(hRegex.backspace()).toBe(true);
		expect(hRegex.snapshot()).toBe(
			'```rhizome\n{% query q %}\n.title ?matches ^\n{% endquery %}\n```',
		);

		const hExclude = createHarness('```rhizome\n{{ this | content: exclude: [^] }}\n```');
		hExclude.type('/');
		expect(hExclude.snapshot()).toBe('```rhizome\n{{ this | content: exclude: [/^/] }}\n```');

		// Division `10 / 2` never pairs `/^/`
		const hDiv = createHarness('```rhizome\n{{ 10 ^ }}\n```');
		hDiv.type('/');
		expect(hDiv.snapshot()).toBe('```rhizome\n{{ 10 /^ }}\n```');

		const hCls = createHarness('```rhizome\n{{ this.^ }}\n```');
		hCls.type('(');
		expect(hCls.snapshot()).toBe('```rhizome\n{{ this.(^) }}\n```');
		expect(hCls.backspace()).toBe(true);
		expect(hCls.snapshot()).toBe('```rhizome\n{{ this^ }}\n```');
	});

	it('performs eat-on-close overtype and popup-aware innermost-first stateless Tab delimiter hops', () => {
		const hEatOut = createHarness('```rhizome\n{{ this.title^ }}\n```');
		hEatOut.type('}}');
		expect(hEatOut.snapshot()).toBe('```rhizome\n{{ this.title }}^\n```');

		// Postfix `50%` inside `{% ... %}` is preserved and NOT eaten as `%}`
		const hPct = createHarness('```rhizome\n{% if .p >= 50^ %}\n```');
		hPct.type('%');
		expect(hPct.snapshot()).toBe('```rhizome\n{% if .p >= 50%^ %}\n```');

		// Innermost-first stateless Tab hop (`~...~` -> outer `{{ ... }}`) yielding when popup is open
		let suggestOpen = true;
		const hTab = createHarness('```rhizome\n{{ ~10, 20^~ }}\n```', {
			isSuggestOpen: () => suggestOpen,
		});
		expect(hTab.tab()).toBe(false);
		suggestOpen = false;
		expect(hTab.tab()).toBe(true);
		expect(hTab.snapshot()).toBe('```rhizome\n{{ ~10, 20~^ }}\n```');
		expect(hTab.tab()).toBe(true);
		expect(hTab.snapshot()).toBe('```rhizome\n{{ ~10, 20~ }}^\n```');
	});

	it('outranks Prec.high host auto-pair bracket keymaps on { and ( keystrokes', () => {
		const hostAutoPairKeymap = Prec.high(
			keymap.of([
				{
					key: '{',
					run: (view) => {
						const pos = view.state.selection.main.head;
						view.dispatch({
							changes: { from: pos, to: pos, insert: '{}' },
							selection: { anchor: pos + 1 },
						});
						return true;
					},
				},
			]),
		);
		let state = EditorState.create({
			doc: '```rhizome\n{}\n```',
			selection: { anchor: 12 },
			extensions: [hostAutoPairKeymap, createRhizomeProseTypingAidsExtension()],
		});
		const view = {
			get state() {
				return state;
			},
			get composing() {
				return false;
			},
			dom: { ownerDocument: { getElementsByClassName: () => [] } },
			dispatch: (...specs: readonly TransactionSpec[]) => {
				state = state.update(...specs).state;
			},
		} as unknown as EditorView;

		const keymaps = state.facet(keymap);
		let handled = false;
		for (const bindings of keymaps) {
			const hit = bindings.find((b) => b.key === '{');
			if (hit?.run?.(view)) {
				handled = true;
				break;
			}
		}
		expect(handled).toBe(true);
		expect(state.doc.toString()).toBe('```rhizome\n{{  }}\n```');
	});

	it('avoids ReDoS on long identifiers before (, skips ~^~ inside excluded code/comments, and restricts template-outer Tab hops to closing delimiters (#2, #13, #14)', () => {
		const longIdent = 'a'.repeat(500);
		const hLong = createHarness(`\`\`\`rhizome\n{{ ${longIdent}^ }}\n\`\`\``);
		const t0 = performance.now();
		hLong.type('(');
		const elapsedMs = performance.now() - t0;
		expect(elapsedMs).toBeLessThan(15);
		expect(hLong.snapshot()).toBe(`\`\`\`rhizome\n{{ ${longIdent}(^ }}\n\`\`\``);

		// Excluded inline code and plain comments containing `- key:: ` must not auto-pair `~^~`
		const hInlineCode = createHarness('Example `- est:: ^` in prose');
		hInlineCode.type('~');
		expect(hInlineCode.snapshot()).toBe('Example `- est:: ~^` in prose');

		const hPlainComment = createHarness('Note %% - est:: ^ %%');
		hPlainComment.type('~');
		expect(hPlainComment.snapshot()).toBe('Note %% - est:: ~^ %%');

		// Mid-expression or indented multi-line Tab inside template-outer returns false (#14)
		const hMidTab = createHarness('```rhizome\n{{ ^this.title }}\n```');
		expect(hMidTab.tab()).toBe(false);

		const hMultiLineTagTab = createHarness('```rhizome\n{% assign\n  ^1 as x\n%}\n```');
		expect(hMultiLineTagTab.tab()).toBe(false);
	});
});
