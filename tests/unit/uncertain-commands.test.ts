import { EditorState, Text, type TransactionSpec } from '@codemirror/state';
import type { App, Command, Editor } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	applyVerifiedUncertainEditorReplace,
	registerUncertainCommands,
	resolveUncertainCursorTargetPlan,
} from '../../src/adapters/uncertain-commands';
import {
	CALIBRATION_STORAGE_KEY,
	loadVaultCalibrationHistory,
	saveVaultCalibrationHistory,
} from '../../src/ui/calibration-results-view';
import { UncertainCalibrationModal } from '../../src/ui/uncertain-calibration-modal';
import type RhizomePlugin from '../../src/main';

function planAtCaret(docWithCaret: string) {
	const caret = docWithCaret.indexOf('^');
	if (caret === -1) throw new Error('Expected ^ caret');
	const raw = docWithCaret.slice(0, caret) + docWithCaret.slice(caret + 1);
	const second = raw.indexOf('^');
	const clean = second === -1 ? raw : raw.slice(0, second) + raw.slice(second + 1);
	const selFrom = caret;
	const selTo = second === -1 ? caret : second;
	return resolveUncertainCursorTargetPlan(Text.of(clean.split('\n')), selFrom, selTo, {
		configDir: '.obsidian',
		timeZone: 'UTC',
	});
}

describe('Uncertain authoring & calibration commands', () => {
	it('registers insert-uncertain-range and calibrate-uncertain-estimation with sentence-case names and zero default hotkeys', () => {
		const commands: Command[] = [];
		const plugin = {
			app: { vault: { configDir: '.obsidian' } },
			unloadSignal: new AbortController().signal,
			addCommand: (cmd: Command) => {
				commands.push(cmd);
				return cmd;
			},
		} as unknown as RhizomePlugin;

		registerUncertainCommands(plugin);
		expect(commands.map((c) => ({ id: c.id, name: c.name, hotkeys: c.hotkeys }))).toEqual([
			{
				id: 'insert-uncertain-range',
				name: 'Insert uncertain range',
				hotkeys: undefined,
			},
			{
				id: 'calibrate-uncertain-estimation',
				name: 'Calibrate 90% range estimation',
				hotkeys: undefined,
			},
		]);
	});

	it('resolves cursor contexts accurately across plain prose, tables, frontmatter, inline properties, rhizome blocks, and existing ~...~ literals', () => {
		// Plain prose wraps in `◊ ~...~`
		const prose = planAtCaret('Estimate is ^ right here');
		expect(prose.allowed).toBe(true);
		expect(prose.wrapInLozenge).toBe(true);
		expect(prose.isTableRow).toBe(false);
		expect(prose.isEditingExisting).toBe(false);

		// Plain GFM table cell wraps in `◊ ~...~` AND flags table pipe escaping
		const tableCell = planAtCaret('| Task |Effort |\n| --- | --- |\n| Alpha | ^ |');
		expect(tableCell.allowed).toBe(true);
		expect(tableCell.wrapInLozenge).toBe(true);
		expect(tableCell.isTableRow).toBe(true);

		// Rhizome inline property inside a GFM table cell MUST NOT escape pipes (`parseInlineDocument` reads raw `%%...%%`)
		const tableInlineProp = planAtCaret(
			'| Task | Effort |\n| --- | --- |\n| Alpha | %%.effort:: ^%% |',
		);
		expect(tableInlineProp.allowed).toBe(true);
		expect(tableInlineProp.wrapInLozenge).toBe(false);
		expect(tableInlineProp.isTableRow).toBe(false);

		// Inline lozenge inside a GFM table cell unescapes existing `\|` and preserves `isTableRow: true` on update
		const tableLozengeEdit = planAtCaret(
			'| Task | Effort |\n| --- | --- |\n| Alpha | `◊ ~0\\|10, ^30~` |',
		);
		expect(tableLozengeEdit.allowed).toBe(true);
		expect(tableLozengeEdit.isEditingExisting).toBe(true);
		expect(tableLozengeEdit.isTableRow).toBe(true);
		expect(tableLozengeEdit.initialDraft.minRaw).toBe('0');

		// Disallows ordinary inline code spans, `$...$` math, and single-line HTML comments
		expect(planAtCaret('Use `const x = ^1` here').allowed).toBe(false);
		expect(planAtCaret('Formula $a + ^b$ inline').allowed).toBe(false);
		expect(planAtCaret('Before <!-- hidden ^html --> after').allowed).toBe(false);

		// Frontmatter value slot emits bare `~...~` without lozenge
		const fm = planAtCaret('---\neffort: ^\n---\nBody');
		expect(fm.allowed).toBe(true);
		expect(fm.wrapInLozenge).toBe(false);

		// Editing an existing `~...~` inside a Rhizome inline property pre-populates draft and replaces in place!
		const inlineEdit = planAtCaret('Task %%.effort:: ~0d|3d, ^5d, 14d~%% notes');
		expect(inlineEdit.allowed).toBe(true);
		expect(inlineEdit.wrapInLozenge).toBe(false);
		expect(inlineEdit.isEditingExisting).toBe(true);
		expect(inlineEdit.initialDraft).toEqual({
			kind: 'duration',
			minRaw: '0d',
			lowRaw: '3d',
			likelyRaw: '5d',
			highRaw: '14d',
			maxRaw: '',
		});

		// Inside a `rhizome` codeblock emits bare `~...~`
		const block = planAtCaret('```rhizome\n{% assign ^ as x %}\n```');
		expect(block.allowed).toBe(true);
		expect(block.wrapInLozenge).toBe(false);

		// Inside a non-Rhizome ```js codeblock is disallowed
		const jsBlock = planAtCaret('```js\nconst x = ^;\n```');
		expect(jsBlock.allowed).toBe(false);

		// Inside a plain non-property `%% comment %%` is disallowed
		const plainComment = planAtCaret('Prose %% hidden ^ comment %% tail');
		expect(plainComment.allowed).toBe(false);
	});

	it('persists and clears calibration state strictly through vault-scoped app.loadLocalStorage / app.saveLocalStorage', () => {
		const store = new Map<string, unknown>();
		const fakeApp = {
			loadLocalStorage: (key: string) => store.get(key) ?? null,
			saveLocalStorage: (key: string, data: unknown) => {
				if (data === null) store.delete(key);
				else store.set(key, data);
			},
		} as unknown as App;

		expect(loadVaultCalibrationHistory(fakeApp)).toEqual({
			version: 1,
			seenIds: [],
			rounds: [],
		});

		saveVaultCalibrationHistory(fakeApp, {
			version: 1,
			seenIds: [5, 19],
			rounds: [{ timestampMs: 999, hits: 9, total: 10, tooLowMisses: 0, tooHighMisses: 1 }],
		});
		expect(store.has(CALIBRATION_STORAGE_KEY)).toBe(true);
		expect(loadVaultCalibrationHistory(fakeApp).seenIds).toEqual([5, 19]);

		saveVaultCalibrationHistory(fakeApp, null);
		expect(store.has(CALIBRATION_STORAGE_KEY)).toBe(false);

		// Opening UncertainCalibrationModal when all 200 IDs have been seen and closing without scoring must NOT wipe seenIds
		const allIds = Array.from({ length: 200 }, (_, i) => i + 1);
		saveVaultCalibrationHistory(fakeApp, {
			version: 1,
			seenIds: allIds,
			rounds: [{ timestampMs: 1000, hits: 18, total: 20, tooLowMisses: 1, tooHighMisses: 1 }],
		});
		const modal = new UncertainCalibrationModal(fakeApp);
		modal.onOpen();
		modal.onClose();
		expect(loadVaultCalibrationHistory(fakeApp).seenIds).toHaveLength(200);
	});

	it('refuses to overwrite stale editor offsets when the document changed while the range modal was open', () => {
		let state = EditorState.create({ doc: 'Task %%.effort:: ~2d, 8d~%% end' });
		const editor = {
			cm: {
				get state() {
					return state;
				},
				dispatch: (spec: TransactionSpec) => {
					state = state.update(spec).state;
				},
			},
			getValue: () => state.doc.toString(),
		} as unknown as Editor;

		const from = state.doc.toString().indexOf('~2d');
		const to = from + '~2d, 8d~'.length;

		// Simulate concurrent edit before modal submits:
		state = state.update({ changes: { from: 0, to: 0, insert: 'Prefix inserted! ' } }).state;
		const appliedStale = applyVerifiedUncertainEditorReplace(
			editor,
			from,
			to,
			'~2d, 8d~',
			'~3d, 10d~',
		);
		expect(appliedStale).toBe(false);
		expect(state.doc.toString()).toBe('Prefix inserted! Task %%.effort:: ~2d, 8d~%% end');

		// Succeeds cleanly when expected slice still matches:
		const freshFrom = state.doc.toString().indexOf('~2d');
		const freshTo = freshFrom + '~2d, 8d~'.length;
		const appliedFresh = applyVerifiedUncertainEditorReplace(
			editor,
			freshFrom,
			freshTo,
			'~2d, 8d~',
			'~3d, 10d~',
		);
		expect(appliedFresh).toBe(true);
		expect(state.doc.toString()).toBe('Prefix inserted! Task %%.effort:: ~3d, 10d~%% end');
	});
});
