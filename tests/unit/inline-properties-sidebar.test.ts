import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { App, Editor, TFile as ObsidianTFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	createInlinePropertyLivePreviewExtension,
	getCollapsedBangClusters,
} from '../../src/adapters/codemirror/rhizome-inline-property-live-preview';
import type RhizomePlugin from '../../src/main';
import {
	areSidebarRowListsEqual,
	extractInlinePropertySidebarRows,
	findActiveSidebarRowIndices,
	offsetToLineChPosition,
} from '../../src/ui/inline-properties-sidebar-model';
import {
	INLINE_PROPERTIES_VIEW_TYPE,
	InlinePropertiesSidebarView,
	registerInlinePropertiesSidebar,
	revealInlinePropertiesSidebar,
	type SidebarEditorUpdateListener,
} from '../../src/ui/inline-properties-sidebar-view';
import { installGlobalObsidianDomHelpers, type MockElement } from '../support/mock-dom';
import {
	createMockApp,
	editorLivePreviewField,
	MarkdownView,
	Plugin,
	TFile,
} from '../support/mock-obsidian-app';

installGlobalObsidianDomHelpers();

function makeMdFile(path: string): ObsidianTFile {
	const file = new TFile();
	file.path = path;
	file.extension = 'md';
	const fileName = path.split('/').pop() ?? path;
	file.name = fileName;
	file.basename = fileName.replace(/\.md$/i, '');
	return file as unknown as ObsidianTFile;
}

function createCmBackedEditor(
	initialDoc: string,
	onUpdate: SidebarEditorUpdateListener,
	livePreview = true,
) {
	let state = EditorState.create({
		doc: initialDoc,
		selection: { anchor: 0 },
		extensions: [
			editorLivePreviewField.init(() => livePreview),
			createInlinePropertyLivePreviewExtension(),
		],
	});
	let focusCalls = 0;

	const cmView = {
		get state() {
			return state;
		},
		dispatch: (spec: TransactionSpec) => {
			const tr = state.update(spec);
			state = tr.state;
			if (tr.docChanged || tr.selection !== undefined) {
				onUpdate(
					cmView as unknown as EditorView,
					tr.docChanged,
					tr.selection !== undefined,
				);
			}
		},
		focus: () => {
			focusCalls++;
		},
	};

	const editor = {
		cm: cmView,
		getValue: () => state.doc.toString(),
	} as unknown as Editor;

	return {
		cmView: cmView as unknown as EditorView,
		editor,
		getState: () => state,
		getFocusCalls: () => focusCalls,
		snapshotCaret(): string {
			const head = state.selection.main.head;
			const raw = state.doc.toString();
			return `${raw.slice(0, head)}^${raw.slice(head)}`;
		},
	};
}

function readRenderedRows(contentEl: MockElement) {
	return contentEl.querySelectorAll('.rhizome-inline-properties-row').map((tr) => {
		const cells = tr.querySelectorAll('td');
		return {
			line: cells[0]?.textContent ?? '',
			key: cells[1]?.textContent ?? '',
			contexts: cells[2]?.textContent ?? '',
			value: cells[3]?.textContent ?? '',
			isNull: cells[3]?.classList.contains('is-null') ?? false,
			isActive: tr.classList.contains('is-active'),
		};
	});
}

describe('Inline Properties Sidebar pure row model', () => {
	it('interleaves single, pair, bare, and dataview carriers in document order while expanding multi-entry ~ and omitting PositionMarkers', () => {
		const doc = [
			'---',
			'title: Demo',
			'---',
			'Lead %%.owner:: Ada%% mid [legacy:: 42] tail %%!secret > ops:: hush #sec%%',
			'%% ◊prepend %%',
			'%%. ◊append — log %%',
			'%%~highlight > (Chapter 1 | systems)::%%Resilient%%%%',
			'- progress:: 75%',
			'- blank::   ',
			'(note:: parenthesis)',
			'%%.malformed without colons%%',
		].join('\n');

		const rows = extractInlinePropertySidebarRows(doc);
		expect(
			rows.map((r) => ({
				carrier: r.carrier,
				sigil: r.sigil,
				line: r.lineNumber,
				key: r.key,
				contexts: r.contexts,
				value: r.value,
				atJump: `${doc.slice(Math.max(0, r.jumpOffset - 3), r.jumpOffset)}^${doc.slice(r.jumpOffset, r.jumpOffset + 4)}`,
			})),
		).toEqual([
			{
				carrier: 'single',
				sigil: '.',
				line: 4,
				key: 'owner',
				contexts: [],
				value: 'Ada',
				atJump: '%%.^owne',
			},
			{
				carrier: 'dataview',
				sigil: null,
				line: 4,
				key: 'legacy',
				contexts: [],
				value: '42',
				atJump: 'd [^lega',
			},
			{
				carrier: 'single',
				sigil: '!',
				line: 4,
				key: 'secret',
				contexts: ['ops'],
				value: 'hush #sec',
				atJump: '%%!^secr',
			},
			{
				carrier: 'pair',
				sigil: '~',
				line: 7,
				key: 'highlight',
				contexts: ['Chapter 1'],
				value: 'Resilient',
				atJump: '%%~^high',
			},
			{
				carrier: 'pair',
				sigil: '~',
				line: 7,
				key: 'highlight',
				contexts: ['systems'],
				value: 'Resilient',
				atJump: '%%~^high',
			},
			{
				carrier: 'bare',
				sigil: null,
				line: 8,
				key: 'progress',
				contexts: [],
				value: '75%',
				atJump: 's::^ 75%',
			},
			{
				carrier: 'bare',
				sigil: null,
				line: 9,
				key: 'blank',
				contexts: [],
				value: null,
				atJump: 'k::^   \n',
			},
			{
				carrier: 'dataview',
				sigil: null,
				line: 10,
				key: 'note',
				contexts: [],
				value: 'parenthesis',
				atJump: ' \n(^note',
			},
		]);
	});

	it('returns empty rows for empty text or ◊Rhizome 001 opt-out frontmatter', () => {
		expect(extractInlinePropertySidebarRows('')).toEqual([]);
		const optedOut = ['---', '◊Rhizome:', '  "001": true', '---', '%%.owner:: Ada%%'].join(
			'\n',
		);
		expect(extractInlinePropertySidebarRows(optedOut)).toEqual([]);
	});

	it('omits properties inside HTML comments or LaTeX math and skips task-line Dataview signifiers while keeping non-signifier fields', () => {
		const doc = [
			'<!-- %%.commented:: hidden%% [dvComment:: nope] -->',
			'Inline math $x + %%.math:: 1%% = y$ and visible %%.kept:: yes%%',
			'$$',
			'%%.displayMath:: 2%%',
			'[dvMath:: 3]',
			'$$',
			'- [ ] Ship release [due:: 2026-12-20] [priority:: high] [owner:: Grace] %%.reviewer:: Lin%%',
		].join('\n');

		const rows = extractInlinePropertySidebarRows(doc);
		expect(rows.map((r) => ({ line: r.lineNumber, key: r.key, value: r.value }))).toEqual([
			{ line: 2, key: 'kept', value: 'yes' },
			{ line: 7, key: 'owner', value: 'Grace' },
			{ line: 7, key: 'reviewer', value: 'Lin' },
		]);
	});

	it('evaluates structural row equality, active caret row indices, and UTF-16 offset conversion', () => {
		const a = extractInlinePropertySidebarRows(
			'Prefix %%.owner:: Ada%%\n%%~tag > (a | b)::%%x%%%%',
		);
		const b = extractInlinePropertySidebarRows(
			'Longer prefix %%.owner:: Ada%%\n%%~tag > (a | b)::%%x%%%%',
		);
		const c = extractInlinePropertySidebarRows(
			'\nPrefix %%.owner:: Ada%%\n%%~tag > (a | b)::%%x%%%%',
		);

		expect(areSidebarRowListsEqual(a, b)).toBe(true);
		expect(areSidebarRowListsEqual(a, c)).toBe(false);
		expect(findActiveSidebarRowIndices(a, null)).toEqual([]);
		expect(findActiveSidebarRowIndices(a, 1)).toEqual([0]);
		expect(findActiveSidebarRowIndices(a, 2)).toEqual([1, 2]);
		expect(findActiveSidebarRowIndices(a, 99)).toEqual([]);
		expect(offsetToLineChPosition('ab\ncde\nf', 5)).toEqual({ line: 1, ch: 2 });
	});
});

describe('InlinePropertiesSidebarView lifecycle, live CM6 updates, and row jump', () => {
	function setupHarness() {
		const rawApp = createMockApp() as {
			vault: { trigger: (event: string, ...args: unknown[]) => void };
			workspace: { trigger: (event: string, ...args: unknown[]) => void };
		};
		const app = rawApp as unknown as App;
		const mockPlugin = new Plugin(app, { id: 'rhizome', name: 'Rhizome' });
		const plugin = mockPlugin as unknown as RhizomePlugin;
		const onEditorUpdate = registerInlinePropertiesSidebar(plugin);
		return { rawApp, app, mockPlugin, plugin, onEditorUpdate };
	}

	it('opens idempotently in the right sidebar, updates live on docChanged/selectionSet without rebuilding unchanged DOM, and jumps into collapsed ! / . / ~ / bare / dataview spans', async () => {
		const { rawApp, app, plugin, onEditorUpdate } = setupHarness();
		const fileA = makeMdFile('Projects/Atlas.md');
		const docA = [
			'Safe intro line',
			'Lead %%!secret:: hidden%% tail',
			'%%~quote::%%Steady progress%%%%',
			'- status:: active',
			'Prose footer',
		].join('\n');

		const noteLeaf = app.workspace.getLeaf('tab');
		await noteLeaf.openFile(fileA, { active: true });
		const mdView = noteLeaf.view as unknown as MarkdownView;
		const cmA = createCmBackedEditor(docA, onEditorUpdate, true);
		mdView.editor = cmA.editor as unknown as MarkdownView['editor'];

		await revealInlinePropertiesSidebar(plugin);
		const sidebarLeaves = app.workspace.getLeavesOfType(INLINE_PROPERTIES_VIEW_TYPE);
		expect(sidebarLeaves).toHaveLength(1);
		await revealInlinePropertiesSidebar(plugin);
		expect(app.workspace.getLeavesOfType(INLINE_PROPERTIES_VIEW_TYPE)).toHaveLength(1);

		const sidebarView = sidebarLeaves[0]!.view as InlinePropertiesSidebarView;
		const contentEl = sidebarView.contentEl as unknown as MockElement;

		expect(contentEl.querySelector('.rhizome-inline-properties-note')?.textContent).toBe(
			'Atlas',
		);
		expect(readRenderedRows(contentEl)).toEqual([
			{
				line: '2',
				key: 'secret',
				contexts: '',
				value: 'hidden',
				isNull: false,
				isActive: false,
			},
			{
				line: '3',
				key: 'quote',
				contexts: '',
				value: 'Steady progress',
				isNull: false,
				isActive: false,
			},
			{
				line: '4',
				key: 'status',
				contexts: '',
				value: 'active',
				isNull: false,
				isActive: false,
			},
		]);

		const initialTrElements = contentEl.querySelectorAll('.rhizome-inline-properties-row');
		expect(initialTrElements).toHaveLength(3);

		// Selection-only move to line 3 highlights row 1 and scrolls into view without rebuilding <tr>
		const line3Start = cmA.getState().doc.line(3).from;
		cmA.cmView.dispatch({ selection: { anchor: line3Start } });
		expect(contentEl.querySelectorAll('.rhizome-inline-properties-row')[1]).toBe(
			initialTrElements[1],
		);
		expect(initialTrElements[1]!.classList.contains('is-active')).toBe(true);
		expect(initialTrElements[1]!.scrollIntoViewCalls).toEqual([{ block: 'nearest' }]);

		// Moving horizontally within the same line does not spam scrollIntoView
		cmA.cmView.dispatch({ selection: { anchor: line3Start + 2 } });
		expect(initialTrElements[1]!.scrollIntoViewCalls).toHaveLength(1);

		// Typing prose on line 1 (without adding a newline) skips <tbody> DOM rebuild while updating jumpOffsets
		cmA.cmView.dispatch({ changes: { from: 0, to: 0, insert: 'NEW ' } });
		expect(contentEl.querySelectorAll('.rhizome-inline-properties-row')[0]).toBe(
			initialTrElements[0],
		);

		// Clicking row 0 (collapsed `!` property) jumps inside %%!^secret:: hidden%% and reveals it in Live Preview
		expect(getCollapsedBangClusters(cmA.getState())).toHaveLength(1);
		initialTrElements[0]!.dispatchEvent('click', { button: 0 });
		await new Promise<void>((r) => setTimeout(r, 0));
		expect(cmA.snapshotCaret()).toContain('Lead %%!^secret:: hidden%% tail');
		expect(getCollapsedBangClusters(cmA.getState())).toHaveLength(0);
		expect(cmA.getFocusCalls()).toBe(1);

		// Editing an inline property value updates the table live without disk save
		const activeIdx = cmA.getState().doc.toString().indexOf('active');
		cmA.cmView.dispatch({
			changes: { from: activeIdx, to: activeIdx + 'active'.length, insert: 'shipped' },
		});
		expect(readRenderedRows(contentEl)[2]?.value).toBe('shipped');

		// Keyboard activation (`Enter`) on bare property row jumps right after `::`
		const updatedRows = contentEl.querySelectorAll('.rhizome-inline-properties-row');
		const enterResult = updatedRows[2]!.dispatchEvent('keydown', { key: 'Enter' });
		expect(enterResult.defaultPrevented).toBe(true);
		await new Promise<void>((r) => setTimeout(r, 0));
		expect(cmA.snapshotCaret()).toContain('- status::^ shipped');
		expect(rawApp.workspace).toBeDefined();
	});

	it('exits Reading mode preserving Live Preview vs Source flag on row click, retains trackedLeaf across sidebar clicks, switches on tab change, and clears on close', async () => {
		const { rawApp, app, mockPlugin, plugin, onEditorUpdate } = setupHarness();
		const fileA = makeMdFile('Notes/Alpha.md');
		const fileB = makeMdFile('Notes/Beta.md');

		const leafA = app.workspace.getLeaf('tab');
		await leafA.openFile(fileA, {
			active: true,
			state: { mode: 'preview', source: true },
		});
		const mdA = leafA.view as unknown as MarkdownView;
		const docA = 'Top\n%%.alpha:: one%%';
		const cmA = createCmBackedEditor(docA, onEditorUpdate, false);
		mdA.editor = cmA.editor as unknown as MarkdownView['editor'];
		mdA.data = docA;

		await revealInlinePropertiesSidebar(plugin);
		const sidebarLeaf = app.workspace.getLeavesOfType(INLINE_PROPERTIES_VIEW_TYPE)[0]!;
		const sidebarView = sidebarLeaf.view as InlinePropertiesSidebarView;
		const contentEl = sidebarView.contentEl as unknown as MockElement;

		// In Reading mode, rows render with no active caret highlight
		expect(readRenderedRows(contentEl)).toEqual([
			{ line: '2', key: 'alpha', contexts: '', value: 'one', isNull: false, isActive: false },
		]);

		// Clicking sidebar itself (firing active-leaf-change with sidebarLeaf) keeps Alpha pinned
		rawApp.workspace.trigger('active-leaf-change', sidebarLeaf);
		expect(contentEl.querySelector('.rhizome-inline-properties-note')?.textContent).toBe(
			'Alpha',
		);

		// Clicking row 0 in Reading mode switches leafA back to mode: 'source' while preserving source: true
		const alphaRow = contentEl.querySelectorAll('.rhizome-inline-properties-row')[0]!;
		alphaRow.dispatchEvent('click', { button: 0 });
		await new Promise<void>((r) => setTimeout(r, 0));
		expect(leafA.getViewState().state).toEqual({ mode: 'source', source: true });
		expect(cmA.snapshotCaret()).toBe('Top\n%%.^alpha:: one%%');

		// Switching to empty note Beta shows note-level empty state
		const leafB = app.workspace.getLeaf('tab');
		await leafB.openFile(fileB, { active: true });
		const mdB = leafB.view as unknown as MarkdownView;
		const cmB = createCmBackedEditor('Just plain prose.', onEditorUpdate, true);
		mdB.editor = cmB.editor as unknown as MarkdownView['editor'];
		rawApp.workspace.trigger('active-leaf-change', leafB);
		expect(contentEl.querySelector('.rhizome-inline-properties-note')?.textContent).toBe(
			'Beta',
		);
		expect(contentEl.querySelector('.rhizome-inline-properties-empty')?.textContent).toBe(
			'No inline properties in this note.',
		);

		// Renaming Beta updates the header immediately
		fileB.path = 'Notes/Gamma.md';
		(fileB as unknown as TFile).basename = 'Gamma';
		rawApp.vault.trigger('rename', fileB, 'Notes/Beta.md');
		expect(contentEl.querySelector('.rhizome-inline-properties-note')?.textContent).toBe(
			'Gamma',
		);

		// Closing both Markdown tabs transitions to the no-note empty state
		leafB.detach();
		leafA.detach();
		rawApp.workspace.trigger('layout-change');
		expect(contentEl.querySelector('.rhizome-inline-properties-empty')?.textContent).toBe(
			'Open a Markdown note to view its inline properties.',
		);

		// Unloading plugin leaves the sidebar leaf attached (no detachLeavesOfType) and cleans up listeners
		mockPlugin.unload();
		expect(app.workspace.getLeavesOfType(INLINE_PROPERTIES_VIEW_TYPE)).toHaveLength(1);
	});
});
