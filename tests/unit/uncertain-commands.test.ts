import { EditorState, Text, type TransactionSpec } from '@codemirror/state';
import type { App, Command, Editor } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	ALL_CALIBRATION_DECKS_ID,
	BUILTIN_CALIBRATION_DECK_ID,
	DEFAULT_CALIBRATION_FILENAME,
	getAllCalibrationFactoids,
} from '@core/uncertain';
import {
	createDefaultCalibrationNoteInVault,
	loadVaultCalibrationCatalog,
} from '../../src/adapters/calibration-deck-loader';
import {
	applyVerifiedUncertainEditorReplace,
	registerUncertainCommands,
	resolveUncertainCursorTargetPlan,
} from '../../src/adapters/uncertain-commands';
import type RhizomePlugin from '../../src/main';
import {
	CALIBRATION_STORAGE_KEY,
	LEGACY_CALIBRATION_STORAGE_KEY,
	loadVaultCalibrationHistory,
	saveVaultCalibrationHistory,
} from '../../src/ui/calibration-results-view';
import { UncertainCalibrationModal } from '../../src/ui/uncertain-calibration-modal';
import { createMockApp, TFile, TFolder } from '../support/mock-obsidian-app';
import type { MockElement } from '../support/mock-dom';

function makeFile(path: string): TFile {
	const f = new TFile();
	f.path = path;
	const slash = path.lastIndexOf('/');
	f.name = slash === -1 ? path : path.slice(slash + 1);
	const dot = f.name.lastIndexOf('.');
	f.basename = dot === -1 ? f.name : f.name.slice(0, dot);
	f.extension = dot === -1 ? '' : f.name.slice(dot + 1);
	return f;
}

function makeFolder(path: string): TFolder {
	const d = new TFolder();
	d.path = path;
	const slash = path.lastIndexOf('/');
	d.name = slash === -1 ? path : path.slice(slash + 1);
	return d;
}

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
		const prose = planAtCaret('Estimate is ^ right here');
		expect(prose.allowed).toBe(true);
		expect(prose.wrapInLozenge).toBe(true);
		expect(prose.isTableRow).toBe(false);
		expect(prose.isEditingExisting).toBe(false);

		const tableCell = planAtCaret('| Task |Effort |\n| --- | --- |\n| Alpha | ^ |');
		expect(tableCell.allowed).toBe(true);
		expect(tableCell.wrapInLozenge).toBe(true);
		expect(tableCell.isTableRow).toBe(true);

		const tableInlineProp = planAtCaret(
			'| Task | Effort |\n| --- | --- |\n| Alpha | %%.effort:: ^%% |',
		);
		expect(tableInlineProp.allowed).toBe(true);
		expect(tableInlineProp.wrapInLozenge).toBe(false);
		expect(tableInlineProp.isTableRow).toBe(false);

		const tableLozengeEdit = planAtCaret(
			'| Task | Effort |\n| --- | --- |\n| Alpha | `◊ ~0\\|10, ^30~` |',
		);
		expect(tableLozengeEdit.allowed).toBe(true);
		expect(tableLozengeEdit.isEditingExisting).toBe(true);
		expect(tableLozengeEdit.isTableRow).toBe(true);
		expect(tableLozengeEdit.initialDraft.minRaw).toBe('0');

		expect(planAtCaret('Use `const x = ^1` here').allowed).toBe(false);
		expect(planAtCaret('Formula $a + ^b$ inline').allowed).toBe(false);
		expect(planAtCaret('Before <!-- hidden ^html --> after').allowed).toBe(false);

		const fm = planAtCaret('---\neffort: ^\n---\nBody');
		expect(fm.allowed).toBe(true);
		expect(fm.wrapInLozenge).toBe(false);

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

		const block = planAtCaret('```rhizome\n{% assign ^ as x %}\n```');
		expect(block.allowed).toBe(true);
		expect(block.wrapInLozenge).toBe(false);

		const jsBlock = planAtCaret('```js\nconst x = ^;\n```');
		expect(jsBlock.allowed).toBe(false);

		const plainComment = planAtCaret('Prose %% hidden ^ comment %% tail');
		expect(plainComment.allowed).toBe(false);
	});

	it('persists v2 calibration state, migrates v1 seenIds cleanly, and clears both keys through app.loadLocalStorage / app.saveLocalStorage', () => {
		const store = new Map<string, unknown>();
		const fakeApp = {
			loadLocalStorage: (key: string) => store.get(key) ?? null,
			saveLocalStorage: (key: string, data: unknown) => {
				if (data === null) store.delete(key);
				else store.set(key, data);
			},
		} as unknown as App;

		expect(loadVaultCalibrationHistory(fakeApp)).toEqual({
			version: 2,
			seenKeys: [],
			rounds: [],
			selectedDeckId: null,
		});

		const builtIn = getAllCalibrationFactoids();

		// Legacy v1 state migrates transparently to v2 FNV-1a keys!
		store.set(LEGACY_CALIBRATION_STORAGE_KEY, {
			version: 1,
			seenIds: [1, 19],
			rounds: [{ timestampMs: 999, hits: 9, total: 10, tooLowMisses: 0, tooHighMisses: 1 }],
		});
		const migrated = loadVaultCalibrationHistory(fakeApp);
		expect(migrated.version).toBe(2);
		expect(migrated.seenKeys).toEqual([builtIn[0]!.key, builtIn[18]!.key]);

		saveVaultCalibrationHistory(fakeApp, {
			version: 2,
			seenKeys: [builtIn[4]!.key, builtIn[18]!.key],
			rounds: [{ timestampMs: 999, hits: 9, total: 10, tooLowMisses: 0, tooHighMisses: 1 }],
			selectedDeckId: DEFAULT_CALIBRATION_FILENAME,
		});
		expect(store.has(CALIBRATION_STORAGE_KEY)).toBe(true);
		// Non-null v2 saves immediately clear legacy v1 storage so resets on custom decks can never resurrect v1!
		expect(store.has(LEGACY_CALIBRATION_STORAGE_KEY)).toBe(false);
		expect(loadVaultCalibrationHistory(fakeApp).seenKeys).toEqual([
			builtIn[4]!.key,
			builtIn[18]!.key,
		]);
		expect(loadVaultCalibrationHistory(fakeApp).selectedDeckId).toBe(
			DEFAULT_CALIBRATION_FILENAME,
		);

		saveVaultCalibrationHistory(fakeApp, null);
		expect(store.has(CALIBRATION_STORAGE_KEY)).toBe(false);
		expect(store.has(LEGACY_CALIBRATION_STORAGE_KEY)).toBe(false);

		// Opening UncertainCalibrationModal when all 200 keys have been seen and closing without scoring must NOT wipe seenKeys
		const allKeys = builtIn.map((f) => f.key);
		saveVaultCalibrationHistory(fakeApp, {
			version: 2,
			seenKeys: allKeys,
			rounds: [{ timestampMs: 1000, hits: 18, total: 20, tooLowMisses: 1, tooHighMisses: 1 }],
			selectedDeckId: null,
		});
		const modal = new UncertainCalibrationModal(fakeApp);
		modal.onOpen();
		modal.onClose();
		expect(loadVaultCalibrationHistory(fakeApp).seenKeys).toHaveLength(200);
	});

	it('lazily loads vault calibration decks, disables selector on built-in fallback, creates DefaultQuestions.md on click, and switches decks cleanly', async () => {
		const folders: TFolder[] = [];
		const files: TFile[] = [];
		const contents = new Map<string, string>();
		const localStore = new Map<string, unknown>();

		const rawApp = createMockApp({ files, folders }) as App;
		(rawApp as unknown as Record<string, unknown>)['loadLocalStorage'] = (key: string) =>
			localStore.get(key) ?? null;
		(rawApp as unknown as Record<string, unknown>)['saveLocalStorage'] = (
			key: string,
			val: unknown,
		) => {
			if (val === null) localStore.delete(key);
			else localStore.set(key, val);
		};
		const addFolderToTree = (p: string): TFolder => {
			const existing = folders.find((d) => d.path === p);
			if (existing) return existing;
			const folder = makeFolder(p);
			const slash = p.lastIndexOf('/');
			if (slash !== -1) {
				const parent = addFolderToTree(p.slice(0, slash));
				parent.children.push(folder);
			}
			folders.push(folder);
			return folder;
		};
		const addFileToTree = (p: string, data: string): TFile => {
			const file = makeFile(p);
			const slash = p.lastIndexOf('/');
			if (slash !== -1) {
				const parent = addFolderToTree(p.slice(0, slash));
				parent.children.push(file);
			}
			files.push(file);
			contents.set(p, data);
			return file;
		};

		(rawApp.vault as unknown as Record<string, unknown>)['cachedRead'] = async (f: TFile) =>
			contents.get(f.path) ?? '';
		(rawApp.vault as unknown as Record<string, unknown>)['createFolder'] = async (p: string) =>
			addFolderToTree(p);
		(rawApp.vault as unknown as Record<string, unknown>)['create'] = async (
			p: string,
			data: string,
		) => addFileToTree(p, data);
		(rawApp.vault as unknown as Record<string, unknown>)['getMarkdownFiles'] = () => files;

		const folderCfg = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' };

		// 1. Empty vault -> built-in fallback, disabled dropdown, visible export button
		const initialCatalog = await loadVaultCalibrationCatalog(rawApp, folderCfg);
		expect(initialCatalog.usingBuiltInFallback).toBe(true);
		expect(initialCatalog.options[0]?.id).toBe(BUILTIN_CALIBRATION_DECK_ID);

		const modal = new UncertainCalibrationModal(rawApp, {
			catalog: initialCatalog,
			onCreateDefaultDeck: () => createDefaultCalibrationNoteInVault(rawApp, folderCfg),
		});
		modal.onOpen();

		const initialSelect = modal.contentEl.querySelector<HTMLSelectElement>(
			'.rhizome-calibration-deck-select',
		);
		expect(initialSelect).not.toBeNull();
		expect(initialSelect?.disabled).toBe(true);

		const exportBtn = modal.contentEl.querySelector<HTMLButtonElement>(
			'.rhizome-calibration-export-btn',
		);
		expect(exportBtn).not.toBeNull();
		expect(exportBtn?.textContent).toBe(`Create ${DEFAULT_CALIBRATION_FILENAME}`);

		// 2. Click "Create DefaultQuestions.md" -> creates Rhizome/calibration/DefaultQuestions.md, enables dropdown, hides button!
		(exportBtn as unknown as MockElement).dispatchEvent('click');
		await new Promise((r) => setTimeout(r, 0));

		expect(contents.has(`Rhizome/calibration/${DEFAULT_CALIBRATION_FILENAME}`)).toBe(true);
		const afterExportSelect = modal.contentEl.querySelector<HTMLSelectElement>(
			'.rhizome-calibration-deck-select',
		);
		expect(afterExportSelect?.disabled).toBe(false);
		expect(afterExportSelect?.value).toBe(DEFAULT_CALIBRATION_FILENAME);
		expect(modal.contentEl.querySelector('.rhizome-calibration-export-btn')).toBeNull();
		expect(loadVaultCalibrationHistory(rawApp).selectedDeckId).toBe(
			DEFAULT_CALIBRATION_FILENAME,
		);
		modal.onClose();

		// 3. Add a custom note with 1 valid row and 1 malformed row -> skipped-row warning renders, and switching decks updates active set
		const customPath = 'Rhizome/calibration/Engineering.md';
		addFileToTree(
			customPath,
			[
				'| Question | Answer | Unit |',
				'| --- | --- | --- |',
				'| TCP port for HTTPS | 443 | port |',
				'| Broken row | not-a-number | ms |',
			].join('\n'),
		);

		const multiCatalog = await loadVaultCalibrationCatalog(rawApp, folderCfg);
		expect(multiCatalog.options.map((o) => o.id)).toEqual([
			DEFAULT_CALIBRATION_FILENAME,
			'Engineering.md',
			ALL_CALIBRATION_DECKS_ID,
		]);
		expect(multiCatalog.totalSkippedRows).toBe(1);

		const modal2 = new UncertainCalibrationModal(rawApp, { catalog: multiCatalog });
		modal2.onOpen();
		const warningEl = modal2.contentEl.querySelector('.rhizome-calibration-warning-note');
		expect(warningEl?.textContent).toContain('Engineering.md (1 row)');

		const multiSelect = modal2.contentEl.querySelector<HTMLSelectElement>(
			'.rhizome-calibration-deck-select',
		)!;
		multiSelect.value = 'Engineering.md';
		(multiSelect as unknown as MockElement).dispatchEvent('change');
		expect(loadVaultCalibrationHistory(rawApp).selectedDeckId).toBe('Engineering.md');
		const rowsAfterSwitch = modal2.contentEl.querySelectorAll(
			'.rhizome-calibration-question-row',
		);
		expect(rowsAfterSwitch).toHaveLength(1);
		modal2.onClose();

		// 4. Aborted unloadSignal prevents createDefaultCalibrationNoteInVault from writing to disk
		const abortedController = new AbortController();
		abortedController.abort();
		const createSpy = vi.fn();
		(rawApp.vault as unknown as Record<string, unknown>)['create'] = createSpy;
		const abortedRes = await createDefaultCalibrationNoteInVault(
			rawApp,
			{ rhizomeFolder: 'AbortedFolder', configDir: '.obsidian' },
			undefined,
			abortedController.signal,
		);
		expect(abortedRes.ok).toBe(false);
		expect(createSpy).not.toHaveBeenCalled();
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
