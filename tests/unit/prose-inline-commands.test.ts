import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { Command, Editor, MarkdownFileInfo, TFile as ObsidianTFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	registerProseInlineCommands,
	runOrCheckCycleInlineVisibilityMode,
	runOrCheckWrapSelectionInlineProperty,
	runTogglePlainCommentCollapse,
} from '../../src/adapters/prose-inline-commands';
import type RhizomePlugin from '../../src/main';
import { DEFAULT_SETTINGS } from '../../src/settings';
import { TFile } from '../support/mock-obsidian-app';

function createCmBackedMockEditor(initialText: string, selFrom: number, selTo = selFrom) {
	let state = EditorState.create({
		doc: initialText,
		selection: { anchor: selFrom, head: selTo },
	});
	let dispatchCount = 0;

	const cm = {
		get state() {
			return state;
		},
		dispatch: (spec: TransactionSpec) => {
			dispatchCount++;
			state = state.update(spec).state;
		},
	};

	const editor = {
		cm,
		getValue: () => state.doc.toString(),
	} as unknown as Editor;

	return {
		editor,
		getDispatchCount: () => dispatchCount,
		snapshot(): string {
			const pos = state.selection.main.head;
			const raw = state.doc.toString();
			return `${raw.slice(0, pos)}^${raw.slice(pos)}`;
		},
		setSelection(from: number, to = from) {
			state = state.update({ selection: { anchor: from, head: to } }).state;
		},
	};
}

function makeMdFile(path = 'Notes/Demo.md'): ObsidianTFile {
	const f = new TFile();
	f.path = path;
	f.extension = path.endsWith('.canvas') ? 'canvas' : 'md';
	return f as unknown as ObsidianTFile;
}

describe('Prose inline property authoring commands', () => {
	it('registers wrap-selection-inline-property and cycle-inline-visibility-mode with zero default hotkeys and .md gating', () => {
		const commands: Command[] = [];
		const plugin = {
			addCommand: (cmd: Command) => {
				commands.push(cmd);
				return cmd;
			},
		} as unknown as RhizomePlugin;

		registerProseInlineCommands(plugin);
		expect(commands.map((c) => ({ id: c.id, name: c.name, hotkeys: c.hotkeys }))).toEqual([
			{
				id: 'wrap-selection-inline-property',
				name: 'Wrap selection as inline property',
				hotkeys: undefined,
			},
			{
				id: 'cycle-inline-visibility-mode',
				name: 'Cycle inline visibility mode',
				hotkeys: undefined,
			},
			{
				id: 'toggle-plain-comment-collapse',
				name: 'Toggle plain comment collapsing in Live Preview',
				hotkeys: undefined,
			},
			{
				id: 'show-inline-properties',
				name: 'Show inline properties',
				hotkeys: undefined,
			},
		]);

		const h = createCmBackedMockEditor('Lead Scout tail', 5, 10);
		const wrapCmd = commands[0]!;
		expect(
			wrapCmd.editorCheckCallback!(true, h.editor, {
				file: makeMdFile('Board.canvas'),
			} as MarkdownFileInfo),
		).toBe(false);
		expect(
			wrapCmd.editorCheckCallback!(true, h.editor, {
				file: makeMdFile('Notes/Demo.md'),
			} as MarkdownFileInfo),
		).toBe(true);
	});

	it('wraps non-empty single-line prose selections as %%~^::%%<sel>%%%% and inserts %%.^%% on empty cursors in one Undo step', () => {
		const hSel = createCmBackedMockEditor('Lead Ursula K. Le Guin tail', 5, 22);
		expect(runOrCheckWrapSelectionInlineProperty(true, hSel.editor)).toBe(true);
		expect(hSel.getDispatchCount()).toBe(0);

		expect(runOrCheckWrapSelectionInlineProperty(false, hSel.editor)).toBe(true);
		expect(hSel.getDispatchCount()).toBe(1);
		expect(hSel.snapshot()).toBe('Lead %%~^::%%Ursula K. Le Guin%%%% tail');

		const hEmpty = createCmBackedMockEditor('Lead  tail', 5);
		expect(runOrCheckWrapSelectionInlineProperty(false, hEmpty.editor)).toBe(true);
		expect(hEmpty.getDispatchCount()).toBe(1);
		expect(hEmpty.snapshot()).toBe('Lead %%.^%% tail');

		const hAutoPaired = createCmBackedMockEditor('Lead %%%% tail', 7);
		expect(runOrCheckWrapSelectionInlineProperty(false, hAutoPaired.editor)).toBe(true);
		expect(hAutoPaired.snapshot()).toBe('Lead %%.^%% tail');

		const hTrailingPct = createCmBackedMockEditor('Rate 50% done', 5, 8);
		expect(runOrCheckWrapSelectionInlineProperty(false, hTrailingPct.editor)).toBe(true);
		expect(hTrailingPct.snapshot()).toBe('Rate %%~^::%%50% %%%% done');

		const hTrailingBackslash = createCmBackedMockEditor('Path C:\\ end', 5, 8);
		expect(runOrCheckWrapSelectionInlineProperty(false, hTrailingBackslash.editor)).toBe(true);
		expect(hTrailingBackslash.snapshot()).toBe('Path %%~^::%%C:\\ %%%% end');
	});

	it('disables wrap-selection-inline-property on multi-line, nested %%, excluded scanner ranges, bare lines, and PositionMarkers', () => {
		const multiLine = createCmBackedMockEditor('Line one\nLine two', 2, 12);
		expect(runOrCheckWrapSelectionInlineProperty(true, multiLine.editor)).toBe(false);

		const nestedComment = createCmBackedMockEditor('Text %%note%% more', 2, 16);
		expect(runOrCheckWrapSelectionInlineProperty(true, nestedComment.editor)).toBe(false);

		const frontmatter = createCmBackedMockEditor('---\ntitle: Demo\n---\nBody', 8, 12);
		expect(runOrCheckWrapSelectionInlineProperty(true, frontmatter.editor)).toBe(false);

		const codeFence = createCmBackedMockEditor('```ts\nconst x = 1;\n```', 8, 13);
		expect(runOrCheckWrapSelectionInlineProperty(true, codeFence.editor)).toBe(false);

		const inlineCode = createCmBackedMockEditor('Prose `code` end', 8, 10);
		expect(runOrCheckWrapSelectionInlineProperty(true, inlineCode.editor)).toBe(false);

		const bareLine = createCmBackedMockEditor('- status:: active', 11, 17);
		expect(runOrCheckWrapSelectionInlineProperty(true, bareLine.editor)).toBe(false);

		const markerLine = createCmBackedMockEditor('%% ◊append %%', 0, 0);
		expect(runOrCheckWrapSelectionInlineProperty(true, markerLine.editor)).toBe(false);
	});

	it('cycles inline properties and PositionMarkers in a single Undo transaction and disables on plain prose', () => {
		const hProp = createCmBackedMockEditor('Plain and %%.Cost (USD):: 50%%', 2);
		expect(runOrCheckCycleInlineVisibilityMode(true, hProp.editor)).toBe(false);

		hProp.setSelection(14);
		expect(runOrCheckCycleInlineVisibilityMode(true, hProp.editor)).toBe(true);
		expect(runOrCheckCycleInlineVisibilityMode(false, hProp.editor)).toBe(true);
		expect(hProp.getDispatchCount()).toBe(1);
		expect(hProp.snapshot()).toBe('Plain and %%!^Cost (USD):: 50%%');

		expect(runOrCheckCycleInlineVisibilityMode(false, hProp.editor)).toBe(true);
		expect(hProp.getDispatchCount()).toBe(2);
		expect(hProp.snapshot()).toBe('Plain and %%~^Cost \\(USD\\)::%%50%%%%');

		expect(runOrCheckCycleInlineVisibilityMode(false, hProp.editor)).toBe(true);
		expect(hProp.getDispatchCount()).toBe(3);
		expect(hProp.snapshot()).toBe('Plain and %%.^Cost (USD):: 50%%');
	});

	it('toggles collapsePlainComments, persists settings, refreshes editors, and updates RhizomeSettingTab', async () => {
		const callOrder: string[] = [];
		const plugin = {
			settings: { ...DEFAULT_SETTINGS, collapsePlainComments: false },
			saveSettings: async () => {
				callOrder.push('save');
			},
			handleEditorAppearanceSettingsChanged: () => {
				callOrder.push('refresh');
			},
			settingTab: {
				refreshDomState: () => {
					callOrder.push('refreshDomState');
				},
			},
		} as unknown as RhizomePlugin;

		await runTogglePlainCommentCollapse(plugin);
		expect(plugin.settings.collapsePlainComments).toBe(true);
		expect(callOrder).toEqual(['save', 'refresh', 'refreshDomState']);

		// Also delegates to settingTab.setControlValue when available
		const delegatedKeys: Array<[string, unknown]> = [];
		const withTabSetControl = {
			settings: { ...DEFAULT_SETTINGS, collapsePlainComments: true },
			settingTab: {
				setControlValue: async (key: string, val: unknown) => {
					delegatedKeys.push([key, val]);
					withTabSetControl.settings = {
						...withTabSetControl.settings,
						collapsePlainComments: Boolean(val),
					};
				},
				refreshDomState: () => {
					delegatedKeys.push(['refreshDomState', true]);
				},
			},
		} as unknown as RhizomePlugin;

		await runTogglePlainCommentCollapse(withTabSetControl);
		expect(withTabSetControl.settings.collapsePlainComments).toBe(false);
		expect(delegatedKeys).toEqual([
			['collapsePlainComments', false],
			['refreshDomState', true],
		]);
	});
});
