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
import { MockElement } from '../support/mock-dom';
import {
	createMockApp,
	createMockManifest,
	MarkdownRenderer,
	noticeMessages,
	openedModals,
	TFile,
	TFolder,
} from '../support/mock-obsidian-app';

function makeFile(path: string): ObsidianTFile {
	const slash = path.lastIndexOf('/');
	const name = slash === -1 ? path : path.slice(slash + 1);
	const dot = name.lastIndexOf('.');
	const f = new TFile();
	f.path = path;
	f.name = name;
	f.basename = dot === -1 ? name : name.slice(0, dot);
	f.extension = dot === -1 ? '' : name.slice(dot + 1);
	f.parent = { path: slash === -1 ? '' : path.slice(0, slash) };
	f.stat = {
		ctime: Date.UTC(2026, 10, 20, 10, 0, 0),
		mtime: Date.UTC(2026, 10, 21, 12, 0, 0),
		size: 120,
	};
	return f as unknown as ObsidianTFile;
}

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

	let currentActiveLeaf = {
		path: activeFilePath ?? null,
	};
	if (activeFilePath) {
		openLeaves.push(currentActiveLeaf);
	}
	rawApp.workspace['getActiveFile'] = () =>
		currentActiveLeaf.path
			? (files.find((f) => f.path === currentActiveLeaf.path) ?? null)
			: null;
	rawApp.workspace['getMostRecentLeaf'] = () => currentActiveLeaf;
	rawApp.workspace['getLeavesOfType'] = (t: string) => (t === 'markdown' ? openLeaves : []);
	rawApp.workspace['setActiveLeaf'] = (leaf: typeof currentActiveLeaf) => {
		currentActiveLeaf = leaf;
	};
	rawApp.workspace['getLeaf'] = () => {
		const createdLeaf: (typeof openLeaves)[number] = {
			path: null,
			openFile: async (file: ObsidianTFile, state?: { active?: boolean }) => {
				createdLeaf.path = file.path;
				createdLeaf.view = { file };
				openedTabs.push({ path: file.path, active: state?.active === true });
				if (state?.active === true) currentActiveLeaf = createdLeaf;
			},
		};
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
				new MockElement('div') as unknown as HTMLElement,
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
});
