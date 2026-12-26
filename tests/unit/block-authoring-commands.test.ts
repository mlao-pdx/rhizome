import { Text } from '@codemirror/state';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	computeToggleBlockCommentEdit,
	computeToggleSampleWorkbenchEdit,
	computeToggleWhitespaceTrimmingEdit,
	registerBlockAuthoringCommands,
} from '../../src/adapters/block-authoring-commands';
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
	it('registers all 3 commands with exact IDs, sentence-case names, and zero default hotkeys', () => {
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
});
