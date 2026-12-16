import type {
	App,
	Editor,
	MarkdownPostProcessorContext,
	PluginManifest,
	TFile as ObsidianTFile,
} from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { processRhizomeCodeBlock } from '../../src/adapters/rhizome-codeblock';
import { executeCreateNoteFromTemplate } from '../../src/adapters/template-runner';
import RhizomePlugin from '../../src/main';
import {
	createFakeEditorWithCm6,
	createFakeHostElement,
	createFakeMarkdownLeaf,
	createFakeTFile,
} from '../helpers/obsidian-fakes';
import {
	createMockApp,
	createMockManifest,
	MarkdownRenderer,
	noticeMessages,
	openedModals,
	TFolder,
} from '../support/mock-obsidian-app';

const makeFile = (path: string): ObsidianTFile => createFakeTFile(path);

async function createEditRunnerHarness(activeFilePath?: string) {
	const files: ObsidianTFile[] = [];
	const folders = new Set<string>();
	const contents = new Map<string, string>();
	const frontmatters = new Map<string, Record<string, unknown>>();
	const fileCaches = new Map<string, Record<string, unknown>>();
	const openedTabs: Array<{ path: string; active: boolean }> = [];
	const openLeaves: Array<{
		path: string | null;
		view?: { file?: ObsidianTFile | null };
		openFile?: (file: ObsidianTFile, state?: { active?: boolean }) => Promise<void>;
	}> = [];
	const processCalls: string[] = [];
	let modifyCalls = 0;

	const rawApp = createMockApp({
		files,
		markdownFiles: files,
		fileCache: fileCaches,
	}) as {
		vault: Record<string, unknown>;
		workspace: Record<string, unknown>;
		fileManager?: Record<string, unknown>;
	};

	const putNote = (
		path: string,
		body: string,
		cache: Record<string, unknown> = {},
	): ObsidianTFile => {
		const existing = files.find((x) => x.path === path);
		const tf = existing ?? makeFile(path);
		if (!existing) files.push(tf);
		contents.set(path, body);
		fileCaches.set(path, cache);
		if (cache.frontmatter && typeof cache.frontmatter === 'object') {
			frontmatters.set(path, { ...(cache.frontmatter as Record<string, unknown>) });
		}
		const slash = path.lastIndexOf('/');
		if (slash > 0) {
			let acc = '';
			for (const p of path.slice(0, slash).split('/')) {
				acc = acc ? `${acc}/${p}` : p;
				folders.add(acc);
			}
		}
		return tf;
	};

	rawApp.vault['read'] = async (file: ObsidianTFile) => contents.get(file.path) ?? '';
	rawApp.vault['cachedRead'] = async (file: ObsidianTFile) => contents.get(file.path) ?? '';
	rawApp.vault['getFileByPath'] = (p: string) => files.find((x) => x.path === p) ?? null;
	rawApp.vault['getAllLoadedFiles'] = () => [
		...files,
		...[...folders].map((p) => {
			const fld = new TFolder();
			fld.path = p;
			return fld;
		}),
	];
	rawApp.vault['getAbstractFileByPath'] = (p: string) => {
		const f = files.find((x) => x.path === p);
		if (f) return f;
		if (folders.has(p)) {
			const fld = new TFolder();
			fld.path = p;
			return fld;
		}
		return null;
	};
	rawApp.vault['createFolder'] = async (p: string) => {
		folders.add(p);
		const fld = new TFolder();
		fld.path = p;
		return fld;
	};
	rawApp.vault['create'] = async (p: string, data: string) => putNote(p, data, {});
	rawApp.vault['process'] = async (file: ObsidianTFile, fn: (data: string) => string) => {
		processCalls.push(file.path);
		const updated = fn(contents.get(file.path) ?? '');
		contents.set(file.path, updated);
		return updated;
	};
	rawApp.vault['modify'] = async () => {
		modifyCalls++;
		throw new Error('Vault.modify() must never be called');
	};
	rawApp.fileManager = {
		processFrontMatter: async (
			file: ObsidianTFile,
			fn: (fm: Record<string, unknown>) => void,
		): Promise<void> => {
			const fm = { ...(frontmatters.get(file.path) ?? {}) };
			fn(fm);
			frontmatters.set(file.path, fm);
			fileCaches.set(file.path, { ...(fileCaches.get(file.path) ?? {}), frontmatter: fm });
		},
	};

	let currentActiveLeaf = createFakeMarkdownLeaf(
		activeFilePath ? makeFile(activeFilePath) : null,
	) as unknown as (typeof openLeaves)[number];
	currentActiveLeaf.path = activeFilePath ?? null;
	if (activeFilePath) {
		openLeaves.push(currentActiveLeaf);
	}
	rawApp.workspace['getActiveFile'] = () => currentActiveLeaf.view?.file ?? null;
	rawApp.workspace['getMostRecentLeaf'] = () => currentActiveLeaf;
	rawApp.workspace['getLeavesOfType'] = (t: string) => (t === 'markdown' ? openLeaves : []);
	rawApp.workspace['setActiveLeaf'] = (leaf: typeof currentActiveLeaf) => {
		currentActiveLeaf = leaf;
	};
	rawApp.workspace['getLeaf'] = () => {
		const createdLeaf = createFakeMarkdownLeaf(null, {
			onOpenFile: (file: ObsidianTFile, state?: { active?: boolean }) => {
				createdLeaf.path = file.path;
				openedTabs.push({ path: file.path, active: state?.active === true });
				if (state?.active === true) currentActiveLeaf = createdLeaf;
			},
		}) as unknown as (typeof openLeaves)[number];
		createdLeaf.path = null;
		openLeaves.push(createdLeaf);
		currentActiveLeaf = createdLeaf;
		return createdLeaf;
	};

	const baseApp = rawApp as unknown as App;
	const plugin = new RhizomePlugin(baseApp, createMockManifest() as PluginManifest);
	await plugin.onload();

	return {
		app: baseApp,
		plugin,
		rawWorkspace: rawApp.workspace,
		files,
		folders,
		contents,
		frontmatters,
		openedTabs,
		openLeaves,
		processCalls,
		getModifyCalls: () => modifyCalls,
		putNote,
	};
}

describe('template-runner: Chunk 3.2 edit modes, bypassed/skipped CreateBlocks, multi-block chaining, and active-editor commits', () => {
	beforeEach(() => {
		openedModals.length = 0;
		noticeMessages.length = 0;
	});

	it('treats bypassed CreateBlocks and if_missing-skipped CreateBlocks as no-ops while ignoring sibling InsertBlocks and releasing tentative claims', async () => {
		const h = await createEditRunnerHarness();
		h.putNote('Logs/Once.md', 'Original once content');

		const tpl = h.putNote(
			'◊Rhizome/templates/BypassAndIfMissing.md',
			[
				'```rhizome',
				'{% if false %}{% target "Logs/NeverReached" %}{% endif %}',
				'Bypassed output',
				'```',
				'',
				'```rhizome',
				'{% target "Logs/Once", mode: "if_missing" %}',
				'Should skip existing',
				'```',
				'',
				'```rhizome',
				'Plain InsertBlock ignored because template has CreateBlocks',
				'```',
				'',
				'```rhizome closed',
				'{% target "untitled" %}',
				'Gets unsuffixed untitled.md because bypassed/skipped blocks released claims!',
				'```',
			].join('\n'),
		);

		const res = await executeCreateNoteFromTemplate(h.plugin, tpl);
		expect(res.ok).toBe(true);
		expect(res.createdFiles.map((f) => f.path)).toEqual(['untitled.md']);
		expect(h.contents.get('Logs/Once.md')).toBe('Original once content');
		expect(h.contents.has('Logs/NeverReached.md')).toBe(false);
		expect(h.contents.get('untitled.md')).toContain('Gets unsuffixed untitled.md');
	});

	it('chains multi-block creation + marker-scoped append/prepend on the same TargetNote and binds updated ThisNote across blocks', async () => {
		const h = await createEditRunnerHarness();
		const tpl = h.putNote(
			'◊Rhizome/templates/MultiSlotChain.md',
			[
				'```rhizome closed',
				'{%- target "Campaign/Session 1", mode: "if_missing" -%}',
				'{%- frontmatter "open" as status -%}',
				'# Session 1',
				'- [ ] Roll 🎲 `#decoy-tag` %% [[DecoyLink]] %% #real-tag',
				'%%.mood:: calm%%',
				'%%! ◊append scenes %%',
				'---',
				'%%! ◊append log %%',
				'```',
				'',
				'```rhizome closed',
				'{%- target "Campaign/Session 1", mode: "append", marker: "scenes" -%}',
				'Scene A (mood={{ this.properties.mood }}, status={{ this.properties.status }}, tags={{ this.tags | join: "," }}, links={{ this.links.size }})',
				'```',
				'',
				'```rhizome closed',
				'{%- target "Campaign/Session 1", mode: "append", marker: "log" -%}',
				'{%- frontmatter "closed" as status -%}',
				'Log 1 (after={{ this.properties.status }})',
				'```',
			].join('\n'),
		);

		const res = await executeCreateNoteFromTemplate(h.plugin, tpl);
		expect(res.ok).toBe(true);
		expect(res.createdFiles.map((f) => f.path)).toEqual(['Campaign/Session 1.md']);
		expect(h.contents.get('Campaign/Session 1.md')).toBe(
			[
				'# Session 1',
				'- [ ] Roll 🎲 `#decoy-tag` %% [[DecoyLink]] %% #real-tag',
				'%%.mood:: calm%%',
				'Scene A (mood=calm, status=open, tags=real-tag, links=0)',
				'%%! ◊append scenes %%',
				'---',
				'Log 1 (after=closed)',
				'%%! ◊append log %%',
			].join('\n'),
		);
		expect(h.frontmatters.get('Campaign/Session 1.md')).toEqual({ status: 'closed' });
		expect(h.getModifyCalls()).toBe(0);

		// Rejects modifying existing notes flagged with ◊Rhizome.001 (DO_NOT_INDEX_OR_QUERY)
		h.putNote('Logs/Protected.md', 'Original log content', {
			frontmatter: { '◊Rhizome': { '001': 'Do not index or query.' } },
		});
		const badTpl = h.putNote(
			'◊Rhizome/templates/BlockedFlag.md',
			'```rhizome\n{% target "Logs/Protected", mode: "append" %}\nInjected\n```',
		);
		const badRes = await executeCreateNoteFromTemplate(h.plugin, badTpl);
		expect(badRes.ok).toBe(false);
		expect(badRes.errorGroups[0]?.diagnostics[0]?.code).toBe('INVALID_TARGET_PATH');
		expect(h.contents.get('Logs/Protected.md')).toBe('Original log content');
	});

	it('commits via active Editor (+ save) when TargetNote is focused, via vault.process otherwise, deduplicates open tabs, and binds excludedFolders previews without cache pollution', async () => {
		const h = await createEditRunnerHarness('Notes/Focused.md');
		const focusedFile = h.putNote('Notes/Focused.md', '  %%. ◊prepend — top %%\nBody', {
			frontmatter: { count: 1 },
		});
		h.openLeaves[0]!.view = { file: focusedFile };

		h.plugin.settings.excludedFolders = ['Excluded'];
		h.putNote('Excluded/SecretLog.md', '%%.secret:: hidden-gem%%\n%% ◊append %%', {
			frontmatter: { owner: 'Beppie' },
		});

		let buffer = h.contents.get('Notes/Focused.md')!;
		let saveCalled = false;
		h.rawWorkspace['activeEditor'] = {
			file: focusedFile,
			editor: {
				getValue: () => buffer,
				setValue: (next: string) => {
					buffer = next;
				},
			} as unknown as Editor,
			save: async () => {
				saveCalled = true;
				h.contents.set('Notes/Focused.md', buffer);
			},
		};

		const tpl = h.putNote(
			'◊Rhizome/templates/EditBoth.md',
			[
				'```rhizome active',
				'{%- target "Notes/Focused", mode: "prepend" -%}',
				'Count={{ this.properties.count }}',
				'```',
				'',
				'```rhizome',
				'{%- target "Excluded/SecretLog", mode: "append" -%}',
				'Secret={{ this.properties.secret }}|Owner={{ this.properties.owner }}',
				'```',
			].join('\n'),
		);

		const res = await executeCreateNoteFromTemplate(h.plugin, tpl);
		expect(res.ok).toBe(true);
		expect(saveCalled).toBe(true);
		// Focused.md edited via activeEditor (NOT vault.process), Excluded/SecretLog.md edited via vault.process!
		expect(h.processCalls).toEqual(['Excluded/SecretLog.md']);
		expect(h.getModifyCalls()).toBe(0);
		expect(h.contents.get('Notes/Focused.md')).toBe('  %%. ◊prepend — top %%\nCount=1\nBody');
		expect(h.contents.get('Excluded/SecretLog.md')).toBe(
			'%%.secret:: hidden-gem%%\nSecret=hidden-gem|Owner=Beppie\n%% ◊append %%',
		);
		// Notes/Focused.md was ALREADY open, so only Excluded/SecretLog.md opened a new background tab!
		expect(h.openedTabs).toEqual([{ path: 'Excluded/SecretLog.md', active: false }]);
		// Excluded folder note was NOT inserted into plugin.documentCache
		expect(h.plugin.documentCache?.get('Excluded/SecretLog.md')).toBeUndefined();

		// Reactive preview in TemplateDirectory also binds existing TargetNote without writing to disk
		let previewMd = '';
		const spy = vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_a, md) => {
			previewMd = md;
		});
		try {
			const previewSrc =
				'{% target "Excluded/SecretLog", mode: "append" %}{{ this.properties.secret }}';
			await processRhizomeCodeBlock(
				previewSrc,
				createFakeHostElement(),
				{
					sourcePath: '◊Rhizome/templates/Preview.md',
					addChild: () => {},
					getSectionInfo: () => null,
				} as unknown as MarkdownPostProcessorContext,
				h.plugin,
			);
			expect(previewMd.trim()).toBe('hidden-gem');
		} finally {
			spy.mockRestore();
		}
	});

	it('dispatches a single CM6 transaction across disjoint markers and multi-block edits so one undo reverts the entire commit, with replaceRange fallback when editor.cm is absent', async () => {
		const h = await createEditRunnerHarness('Notes/MultiUndo.md');
		const initialText = ['# Log', '%%! ◊append scenes %%', '---', '%%! ◊append log %%'].join(
			'\n',
		);
		const multiFile = h.putNote('Notes/MultiUndo.md', initialText);
		const fakeCm = createFakeEditorWithCm6(initialText);
		let saves = 0;
		const openLeaf = createFakeMarkdownLeaf(multiFile, {
			editor: fakeCm.editor,
			save: async () => {
				saves += 1;
				h.contents.set(multiFile.path, fakeCm.getText());
			},
		});
		h.openLeaves.length = 0;
		h.openLeaves.push(openLeaf as unknown as (typeof h.openLeaves)[number]);
		h.rawWorkspace['activeEditor'] = openLeaf.view;

		const tpl = h.putNote(
			'◊Rhizome/templates/SingleUndoMulti.md',
			[
				'```rhizome closed',
				'{%- target "Notes/MultiUndo", mode: "append", marker: ["scenes", "log"] -%}',
				'Wave 1',
				'```',
				'',
				'```rhizome closed',
				'{%- target "Notes/MultiUndo", mode: "append", marker: "log" -%}',
				'Wave 2',
				'```',
			].join('\n'),
		);

		const res = await executeCreateNoteFromTemplate(h.plugin, tpl);
		expect(res.ok).toBe(true);
		expect(saves).toBe(1);
		// Primary path dispatched EXACTLY ONE transaction across both disjoint markers and both blocks!
		expect(fakeCm.cm.dispatchCount).toBe(1);
		expect(fakeCm.cm.undoDepth).toBe(1);
		expect(fakeCm.getText()).toBe(
			[
				'# Log',
				'Wave 1',
				'%%! ◊append scenes %%',
				'---',
				'Wave 1',
				'Wave 2',
				'%%! ◊append log %%',
			].join('\n'),
		);

		// A single undo reverts ALL marker insertions from both blocks atomically!
		expect(fakeCm.undo()).toBe(true);
		expect(fakeCm.getText()).toBe(initialText);

		// Fallback path when `editor.cm` is unavailable: single atomic `editor.transaction({ changes })`
		let fallbackDoc = 'Top\n%%! ◊append a %%\nMid\n%%! ◊append b %%';
		let transactionCalls = 0;
		const fallbackEditor = {
			getValue: () => fallbackDoc,
			offsetToPos: (off: number) => {
				const lines = fallbackDoc.slice(0, off).split('\n');
				return { line: lines.length - 1, ch: lines.at(-1)!.length };
			},
			transaction: (tx: {
				changes?: Array<{
					from: { line: number; ch: number };
					to?: { line: number; ch: number };
					text: string;
				}>;
			}) => {
				transactionCalls += 1;
				const base = fallbackDoc;
				const toOff = (pos: { line: number; ch: number }) => {
					const all = base.split('\n');
					let acc = 0;
					for (let i = 0; i < pos.line; i++) acc += all[i]!.length + 1;
					return acc + pos.ch;
				};
				const sorted = [...(tx.changes ?? [])].sort(
					(x, y) => toOff(y.from) - toOff(x.from),
				);
				for (const ch of sorted) {
					const start = toOff(ch.from);
					const end = ch.to ? toOff(ch.to) : start;
					fallbackDoc = fallbackDoc.slice(0, start) + ch.text + fallbackDoc.slice(end);
				}
			},
		} as unknown as Editor;

		const fbFile = h.putNote('Notes/FallbackRange.md', fallbackDoc);
		h.rawWorkspace['activeEditor'] = {
			file: fbFile,
			editor: fallbackEditor,
			save: async () => {
				h.contents.set(fbFile.path, fallbackDoc);
			},
		};
		const fbTpl = h.putNote(
			'◊Rhizome/templates/FallbackRangeTpl.md',
			'```rhizome closed\n{%- target "Notes/FallbackRange", mode: "append", marker: ["a", "b"] -%}\nHit\n```',
		);
		const fbRes = await executeCreateNoteFromTemplate(h.plugin, fbTpl);
		expect(fbRes.ok).toBe(true);
		expect(transactionCalls).toBe(1);
		expect(h.contents.get(fbFile.path)).toBe(
			'Top\nHit\n%%! ◊append a %%\nMid\nHit\n%%! ◊append b %%',
		);
	});

	it('skips Vault.process and CM6 dispatch on empty-body frontmatter-only prepend/append edits while updating YAML frontmatter and preserving zero body newlines', async () => {
		const h = await createEditRunnerHarness();

		// 1. Closed existing file: Vault.process is NOT called; body stays byte-identical; frontmatter updates
		const closedBody = '# Project Log\nExisting line without trailing newline';
		const closedFile = h.putNote('Notes/FrontmatterOnlyClosed.md', closedBody, {
			frontmatter: { status: 'open' },
		});
		h.processCalls.length = 0;

		const tplClosed = h.putNote(
			'◊Rhizome/templates/FmOnlyClosed.md',
			[
				'```rhizome closed',
				'{%- target "Notes/FrontmatterOnlyClosed", mode: "append", marker: "log" -%}',
				'{%- frontmatter "done" as status, 2 as priority -%}',
				'```',
			].join('\n'),
		);
		const resClosed = await executeCreateNoteFromTemplate(h.plugin, tplClosed);
		expect(resClosed.ok).toBe(true);
		expect(h.processCalls).toEqual([]);
		expect(h.contents.get(closedFile.path)).toBe(closedBody);
		expect(h.frontmatters.get(closedFile.path)).toEqual({ status: 'done', priority: 2 });

		// 2. Open CM6 editor: cm.dispatch and save() are NOT called for empty-body edit; frontmatter updates
		const openText = '# Active Note\nBody paragraph';
		const openFile = h.putNote('Notes/FrontmatterOnlyOpen.md', openText, {
			frontmatter: { reviewed: false },
		});
		const fakeCm = createFakeEditorWithCm6(openText);
		let saveCount = 0;
		const openLeaf = {
			path: openFile.path,
			view: {
				file: openFile,
				editor: fakeCm.editor,
				save: async () => {
					saveCount += 1;
				},
			},
			openFile: async () => undefined,
		};
		h.openLeaves.push(openLeaf);
		h.rawWorkspace['activeEditor'] = openLeaf.view;

		const tplOpen = h.putNote(
			'◊Rhizome/templates/FmOnlyOpen.md',
			[
				'```rhizome active',
				'{%- target "Notes/FrontmatterOnlyOpen", mode: "prepend" -%}',
				'{%- frontmatter true as reviewed -%}',
				'```',
			].join('\n'),
		);
		const resOpen = await executeCreateNoteFromTemplate(h.plugin, tplOpen);
		expect(resOpen.ok).toBe(true);
		expect(fakeCm.cm.undoDepth).toBe(0);
		expect(saveCount).toBe(0);
		expect(fakeCm.getText()).toBe(openText);
		expect(h.frontmatters.get(openFile.path)).toEqual({ reviewed: true });
	});
});
