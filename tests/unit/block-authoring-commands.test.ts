import { EditorState, StateEffect, Text, type TransactionSpec } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	computeFormatRhizomeCodeblockPlan,
	computeToggleBlockCommentEdit,
	computeToggleSampleWorkbenchEdit,
	computeToggleWhitespaceTrimmingEdit,
	registerBlockAuthoringCommands,
} from '../../src/adapters/block-authoring-commands';
import { createRhizomeAutoFormatController } from '../../src/adapters/codemirror/rhizome-codeblock-auto-format';
import { setCompositionFrozenEffect } from '../../src/adapters/codemirror/rhizome-composition-freeze';
import { createInlinePropertyLivePreviewExtension } from '../../src/adapters/codemirror/rhizome-inline-property-live-preview';
import type RhizomePlugin from '../../src/main';

function runPureEdit(
	docWithCaret: string,
	compute: (
		doc: Text,
		selFrom: number,
		selTo: number,
	) => { from: number; to: number; insert: string; selAnchor: number; selHead: number } | null,
): string | null {
	const firstCaret = docWithCaret.indexOf('^');
	if (firstCaret === -1) throw new Error('Expected ^ caret marker');
	const withoutFirst = docWithCaret.slice(0, firstCaret) + docWithCaret.slice(firstCaret + 1);
	const secondCaret = withoutFirst.indexOf('^');
	const raw =
		secondCaret === -1
			? withoutFirst
			: withoutFirst.slice(0, secondCaret) + withoutFirst.slice(secondCaret + 1);
	const selFrom = firstCaret;
	const selTo = secondCaret === -1 ? firstCaret : secondCaret;
	const doc = Text.of(raw.split('\n'));
	const edit = compute(doc, selFrom, selTo);
	if (!edit) return null;
	const updated = raw.slice(0, edit.from) + edit.insert + raw.slice(edit.to);
	if (edit.selAnchor === edit.selHead) {
		return `${updated.slice(0, edit.selAnchor)}^${updated.slice(edit.selAnchor)}`;
	}
	return `${updated.slice(0, edit.selAnchor)}^${updated.slice(edit.selAnchor, edit.selHead)}^${updated.slice(edit.selHead)}`;
}

describe('Stage 5.6 block authoring commands (§4.1)', () => {
	it('registers all 4 commands with exact IDs, sentence-case names, and zero default hotkeys', () => {
		const registered: Array<{ id: string; name: string; hotkeys?: unknown }> = [];
		const fakePlugin = {
			app: { vault: { configDir: '.obsidian' } },
			addCommand: (cmd: { id: string; name: string; hotkeys?: unknown }) => {
				registered.push(cmd);
			},
		} as unknown as RhizomePlugin;

		registerBlockAuthoringCommands(fakePlugin);
		expect(registered.map((c) => ({ id: c.id, name: c.name, hotkeys: c.hotkeys }))).toEqual([
			{
				id: 'toggle-whitespace-trimming',
				name: 'Toggle template whitespace trimming',
				hotkeys: undefined,
			},
			{
				id: 'toggle-sample-workbench',
				name: 'Toggle sample workbench',
				hotkeys: undefined,
			},
			{
				id: 'toggle-block-comment',
				name: 'Toggle block comment',
				hotkeys: undefined,
			},
			{
				id: 'format-rhizome-codeblock',
				name: 'Format codeblock',
				hotkeys: undefined,
			},
		]);
	});

	it('cycles symmetric whitespace trimming on {{ ... }} and {% ... %} while preserving relative caret offset', () => {
		const step1 = runPureEdit(
			'```rhizome\nHello {{ this.^title }}!\n```',
			computeToggleWhitespaceTrimmingEdit,
		);
		expect(step1).toBe('```rhizome\nHello {{- this.^title -}}!\n```');

		const step2 = runPureEdit(step1!, computeToggleWhitespaceTrimmingEdit);
		expect(step2).toBe('```rhizome\nHello {{ this.^title }}!\n```');

		const tagStep = runPureEdit(
			'```rhizome\n^{% if this.done %}\n{% endif %}\n```',
			computeToggleWhitespaceTrimmingEdit,
		);
		expect(tagStep).toBe('```rhizome\n^{%- if this.done -%}\n{% endif %}\n```');

		// Inactive outside Zone 1 template tags
		expect(runPureEdit('Plain prose ^here', computeToggleWhitespaceTrimmingEdit)).toBeNull();
	});

	it('flips rhizome <-> rhizome-sample on the opening fence while preserving fence arguments and cursor position', () => {
		const toSample = runPureEdit(
			'```rhizome from "Notes/Host.md" active\n{{ ^this.title }}\n```',
			computeToggleSampleWorkbenchEdit,
		);
		expect(toSample).toBe(
			'```rhizome-sample from "Notes/Host.md" active\n{{ ^this.title }}\n```',
		);

		const backToRhizome = runPureEdit(toSample!, computeToggleSampleWorkbenchEdit);
		expect(backToRhizome).toBe(
			'```rhizome from "Notes/Host.md" active\n{{ ^this.title }}\n```',
		);

		expect(runPureEdit('Outside ^block', computeToggleSampleWorkbenchEdit)).toBeNull();
	});

	it('wraps/unwraps {% # ... %} in template-outer & query-body and toggles # prefixes inside {% rhizome ... %}', () => {
		const wrapOuter = runPureEdit(
			'```rhizome\n  {{ ^this.title }}\n```',
			computeToggleBlockCommentEdit,
		);
		expect(wrapOuter).toBe('```rhizome\n  {% # {{ ^this.title }} %}\n```');

		const unwrapOuter = runPureEdit(wrapOuter!, computeToggleBlockCommentEdit);
		expect(unwrapOuter).toBe('```rhizome\n  {{ ^this.title }}\n```');

		const wrapQueryMulti = runPureEdit(
			'```rhizome\n{% query q %}\n^#book\n.rating >= 4^\n{% endquery %}\n```',
			computeToggleBlockCommentEdit,
		);
		expect(wrapQueryMulti).toBe(
			'```rhizome\n{% query q %}\n^{% # #book %}\n{% # .rating >= 4 %}^\n{% endquery %}\n```',
		);
		expect(runPureEdit(wrapQueryMulti!, computeToggleBlockCommentEdit)).toBe(
			'```rhizome\n{% query q %}\n^#book\n.rating >= 4^\n{% endquery %}\n```',
		);

		const hashScript = runPureEdit(
			'```rhizome\n{% rhizome\n  ^assign 1 as x\n  echo x^\n%}\n```',
			computeToggleBlockCommentEdit,
		);
		expect(hashScript).toBe('```rhizome\n{% rhizome\n^  # assign 1 as x\n  # echo x^\n%}\n```');
		expect(runPureEdit(hashScript!, computeToggleBlockCommentEdit)).toBe(
			'```rhizome\n{% rhizome\n^  assign 1 as x\n  echo x^\n%}\n```',
		);

		// #10: refuses wrapping lines containing `%}` into `{% # ... %}` since Liquid closes at first `%}`
		expect(
			runPureEdit(
				'```rhizome\n{% if ^this.done %}ok{% endif %}\n```',
				computeToggleBlockCommentEdit,
			),
		).toBeNull();
	});

	it('gates Format Rhizome codeblock on closed Zone-1 blocks with valid Pass-1 syntax and applies surgical edits', () => {
		const outside = Text.of(['Outside', '```rhizome', '{{ .a|upper }}', '```']);
		expect(computeFormatRhizomeCodeblockPlan(outside, 2, 2)).toBeNull();

		const invalidBlock = Text.of(['```rhizome', '{{ .a | bogus_filter }}', '```']);
		expect(computeFormatRhizomeCodeblockPlan(invalidBlock, 15, 15)).toBeNull();

		const validDoc = Text.of([
			'Lead prose',
			'```rhizome',
			'Hello: {{ .title|trim|lower|slug }}!',
			'```',
		]);
		const caretInside = validDoc.toString().indexOf('slug');
		const plan = computeFormatRhizomeCodeblockPlan(validDoc, caretInside, caretInside);
		expect(plan).not.toBeNull();
		expect(plan!.ok).toBe(true);
		expect(plan!.changed).toBe(true);
		expect(plan!.changes).toHaveLength(1);
	});

	it('triggers Tier-1 delimiter-exit and Tier-2 block-exit auto-formatting while honoring Undo, IME, Suggest, and external-sync guards', async () => {
		let autoEnabled = true;
		let suggestOpen = false;
		const configRefreshEffect = StateEffect.define<void>();

		const initialDoc = [
			'Top line',
			'```rhizome',
			'{{ .a|upper }}',
			'{{ .b|lower }}',
			'```',
			'Bottom line',
		].join('\n');
		let state = EditorState.create({
			doc: initialDoc,
			selection: { anchor: initialDoc.indexOf('upper') },
			extensions: [createInlinePropertyLivePreviewExtension({ configRefreshEffect })],
		});
		const controller = createRhizomeAutoFormatController({
			isAutoFormatEnabled: () => autoEnabled,
			getTemplateFolderConfig: () => ({ configDir: '.obsidian' }),
			isSuggestOpen: () => suggestOpen,
		});

		const view = {
			get state() {
				return state;
			},
			composing: false,
			hasFocus: true,
			dom: { ownerDocument: { getElementsByClassName: () => [] } },
			dispatch: (...specs: readonly TransactionSpec[]) => {
				const tr = state.update(...specs);
				state = tr.state;
				controller.update?.({
					state,
					view,
					transactions: [tr],
					docChanged: tr.docChanged,
					selectionSet: tr.selection !== undefined,
					focusChanged: false,
				} as unknown as ViewUpdate);
			},
		} as unknown as EditorView;

		try {
			// 1. External non-user edit does NOT mark block dirty
			const bIdx = view.state.doc.toString().indexOf('lower');
			view.dispatch({
				changes: { from: bIdx, to: bIdx, insert: ' ' },
			});
			view.dispatch({ selection: { anchor: 0 } });
			await Promise.resolve();
			expect(view.state.doc.toString()).toContain('{{ .a|upper }}');

			// 2. Local user edit inside first `{{ ... }}` + Tab-hop to exact `delimiter.to` (`}}` end) triggers Tier 1 immediately!
			const posInFirst = view.state.doc.toString().indexOf('upper') + 5;
			const docBeforeAuto =
				'Top line\n```rhizome\n{{ .a|upper  }}\n{{ .b| lower }}\n```\nBottom line';
			view.dispatch({
				changes: { from: posInFirst, to: posInFirst, insert: ' ' },
				selection: { anchor: posInFirst + 1 },
				userEvent: 'input.type',
			});
			const exactAfterFirstDelim = view.state.doc.toString().indexOf('}}\n') + 2;
			view.dispatch({ selection: { anchor: exactAfterFirstDelim } });
			await Promise.resolve();
			expect(view.state.doc.toString()).toContain('{{ .a | upper }}');
			// Sibling unedited delimiter was NOT touched by Tier 1
			expect(view.state.doc.toString()).toContain('{{ .b| lower }}');

			// 3. Undo transaction reverts to pre-auto-format text and does NOT re-trigger an infinite Undo loop!
			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: docBeforeAuto },
				userEvent: 'undo',
			});
			await Promise.resolve();
			expect(view.state.doc.toString()).toContain('{{ .a|upper  }}');

			// 4. IME composition freeze & EditorSuggest popup suppress auto-format
			const editPos = view.state.doc.toString().indexOf('lower') + 5;
			view.dispatch({ effects: setCompositionFrozenEffect.of(true) });
			view.dispatch({
				changes: { from: editPos, to: editPos, insert: ' ' },
				selection: { anchor: editPos + 1 },
				userEvent: 'input.type',
			});
			suggestOpen = true;
			view.dispatch({ selection: { anchor: 0 } });
			await Promise.resolve();
			expect(view.state.doc.toString()).toContain('{{ .b| lower  }}');

			// 5. Clear IME + Suggest and perform Tier-2 block exit -> formats whole block cleanly!
			view.dispatch({ effects: setCompositionFrozenEffect.of(false) });
			suggestOpen = false;
			const insideAgain = view.state.doc.toString().indexOf('lower');
			view.dispatch({
				changes: { from: insideAgain, to: insideAgain, insert: '' },
				selection: { anchor: insideAgain },
				userEvent: 'input.type',
			});
			view.dispatch({ selection: { anchor: 0 } });
			await Promise.resolve();
			expect(view.state.doc.toString()).toContain('{{ .a | upper }}');
			expect(view.state.doc.toString()).toContain('{{ .b | lower }}');

			// 6. Editing inside `{% rhizome ... %}` + exiting `%}` into outer prose of the same block triggers Tier-1 script formatting!
			const scriptDoc = [
				'```rhizome',
				'{% rhizome',
				'\tassign [s1, s2] as items',
				'%}',
				'Prose inside block',
				'```',
			].join('\n');
			state = EditorState.create({
				doc: scriptDoc,
				selection: { anchor: scriptDoc.indexOf('items') },
				extensions: [createInlinePropertyLivePreviewExtension({ configRefreshEffect })],
			});
			const editInScript = state.doc.toString().indexOf('items') + 5;
			view.dispatch({
				changes: { from: editInScript, to: editInScript, insert: ' ' },
				selection: { anchor: editInScript + 1 },
				userEvent: 'input.type',
			});
			const proseLinePos = state.doc.toString().indexOf('Prose inside block');
			view.dispatch({ selection: { anchor: proseLinePos } });
			await Promise.resolve();
			expect(view.state.doc.toString()).toContain('  assign [s1, s2] as items');

			// 7. Toggle off -> never auto-formats
			autoEnabled = false;
			state = EditorState.create({
				doc: 'Top line\n```rhizome\n{{ .a | upper }}\n```\nBottom line',
				selection: { anchor: 25 },
				extensions: [createInlinePropertyLivePreviewExtension({ configRefreshEffect })],
			});
			const offPos = view.state.doc.toString().indexOf(' | upper');
			view.dispatch({
				changes: { from: offPos, to: offPos + 3, insert: '|' },
				selection: { anchor: offPos + 1 },
				userEvent: 'delete.backward',
			});
			view.dispatch({ selection: { anchor: 0 } });
			await Promise.resolve();
			expect(view.state.doc.toString()).toContain('{{ .a|upper }}');
		} finally {
			controller.destroy?.();
		}
	});
});
