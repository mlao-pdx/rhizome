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
import {
	executeCreateNoteFromTemplate,
	executeInsertFromTemplate,
	openCreateNoteFromTemplatePicker,
	runNewNoteFromTemplateCommand,
} from '../../src/adapters/template-runner';
import RhizomePlugin from '../../src/main';
import type { RhizomeSettingTab } from '../../src/settings';
import { discoverExecutableTemplates } from '../../src/ui/template-picker-modal';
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

interface InMemoryVaultHarness {
	app: App;
	plugin: RhizomePlugin;
	files: ObsidianTFile[];
	folders: Set<string>;
	contents: Map<string, string>;
	frontmatters: Map<string, Record<string, unknown>>;
	fileCaches: Map<string, Record<string, unknown>>;
	openedTabs: Array<{ path: string; active: boolean }>;
	putNote: (path: string, body: string, cache?: Record<string, unknown>) => ObsidianTFile;
}

async function createRunnerHarness(activeFilePath?: string): Promise<InMemoryVaultHarness> {
	const files: ObsidianTFile[] = [];
	const folders = new Set<string>();
	const contents = new Map<string, string>();
	const frontmatters = new Map<string, Record<string, unknown>>();
	const fileCaches = new Map<string, Record<string, unknown>>();
	const openedTabs: Array<{ path: string; active: boolean }> = [];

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
		if (!existing) {
			files.push(tf);
		}
		contents.set(path, body);
		fileCaches.set(path, cache);
		if (cache.frontmatter && typeof cache.frontmatter === 'object') {
			frontmatters.set(path, { ...(cache.frontmatter as Record<string, unknown>) });
		}
		const slash = path.lastIndexOf('/');
		if (slash > 0) {
			const parts = path.slice(0, slash).split('/');
			let acc = '';
			for (const p of parts) {
				acc = acc ? `${acc}/${p}` : p;
				folders.add(acc);
			}
		}
		return tf;
	};

	rawApp.vault['read'] = async (file: ObsidianTFile) => contents.get(file.path) ?? '';
	rawApp.vault['cachedRead'] = async (file: ObsidianTFile) => contents.get(file.path) ?? '';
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
	rawApp.vault['create'] = async (p: string, data: string) => {
		return putNote(p, data, {});
	};
	rawApp.fileManager = {
		processFrontMatter: async (
			file: ObsidianTFile,
			fn: (fm: Record<string, unknown>) => void,
		): Promise<void> => {
			const fm = frontmatters.get(file.path) ?? {};
			fn(fm);
			frontmatters.set(file.path, fm);
			fileCaches.set(file.path, { ...(fileCaches.get(file.path) ?? {}), frontmatter: fm });
		},
	};
	let currentActiveLeaf: {
		path: string | null;
		openFile?: (file: ObsidianTFile, state?: { active?: boolean }) => Promise<void>;
	} = { path: activeFilePath ?? null };
	rawApp.workspace['getActiveFile'] = () =>
		currentActiveLeaf.path
			? (files.find((f) => f.path === currentActiveLeaf.path) ?? null)
			: null;
	rawApp.workspace['getMostRecentLeaf'] = () => currentActiveLeaf;
	rawApp.workspace['setActiveLeaf'] = (leaf: typeof currentActiveLeaf) => {
		currentActiveLeaf = leaf;
	};
	rawApp.workspace['getLeaf'] = () => {
		const createdLeaf: typeof currentActiveLeaf = {
			path: null,
			openFile: async (file: ObsidianTFile, state?: { active?: boolean }) => {
				createdLeaf.path = file.path;
				openedTabs.push({ path: file.path, active: state?.active === true });
				if (state?.active === true) {
					currentActiveLeaf = createdLeaf;
				}
			},
		};
		// Simulate Obsidian's default `focusNewTab: true` activating newly created tabs immediately.
		currentActiveLeaf = createdLeaf;
		return createdLeaf;
	};

	const baseApp = rawApp as unknown as App;
	const plugin = new RhizomePlugin(baseApp, createMockManifest() as PluginManifest);
	await plugin.onload();

	return {
		app: baseApp,
		plugin,
		files,
		folders,
		contents,
		frontmatters,
		fileCaches,
		openedTabs,
		putNote,
	};
}

describe('template-runner, Live Preview simulation & template-folder index exclusion', () => {
	beforeEach(() => {
		openedModals.length = 0;
		noticeMessages.length = 0;
	});

	it('creates multiple notes from a multi-block template, auto-creates parent folders, writes frontmatter via processFrontMatter, and focuses only the final active tab', async () => {
		const h = await createRunnerHarness('Projects/Current/Context.md');
		h.putNote('Projects/Current/Context.md', 'active context');
		h.putNote('Projects/Current/Existing.md', 'body', {
			tags: [{ tag: '#seed', position: {} }],
		});
		h.putNote('Projects/Current/Alpha.md', 'already exists');

		const tpl = h.putNote(
			'◊Rhizome/templates/Project Pack.md',
			[
				'---',
				'tags:',
				'  - pack',
				'---',
				'Documentation ignored outside fences.',
				'````markdown',
				'```rhizome',
				'Ignored example block',
				'```',
				'````',
				'',
				'```rhizome active',
				'{%- target (@template.folders.default | append: "/Alpha") -%}',
				'{%- frontmatter @template.tags as tags, "p1" as tier -%}',
				'First={{ this.file.basename }}.{{ this.file.extension }}|trigger={{ @trigger }}',
				'```',
				'',
				'```rhizome closed',
				'{%- target "Projects/Current/Sub/Beta" -%}',
				'Closed={{ this.file.path }}',
				'```',
				'',
				'```rhizome active',
				'{%- target "Projects/Current/Gamma" -%}',
				'{%- frontmatter "seed" as tags -%}',
				'{%- query related -%}tags == this.tags{%- endquery -%}',
				'Related={{ query.related[0].file.basename }}',
				'```',
			].join('\n'),
			{
				frontmatter: { tags: ['pack'] },
			},
		);

		const res = await executeCreateNoteFromTemplate(h.plugin, tpl);
		expect(res.ok).toBe(true);
		expect(res.createdFiles.map((f) => f.path)).toEqual([
			'Projects/Current/Alpha 1.md',
			'Projects/Current/Sub/Beta.md',
			'Projects/Current/Gamma.md',
		]);
		expect(h.folders.has('Projects/Current/Sub')).toBe(true);
		expect(h.contents.get('Projects/Current/Alpha 1.md')).toBe(
			'First=Alpha 1.md|trigger=newNote',
		);
		expect(h.frontmatters.get('Projects/Current/Alpha 1.md')).toEqual({
			tags: ['pack'],
			tier: 'p1',
		});
		expect(h.contents.get('Projects/Current/Gamma.md')).toContain('Related=Existing');

		// Block 0 (active, earlier) opens inactive; Block 1 (closed) opens no tab; Block 2 (final active) opens active!
		expect(h.openedTabs).toEqual([
			{ path: 'Projects/Current/Alpha 1.md', active: false },
			{ path: 'Projects/Current/Gamma.md', active: true },
		]);
		expect(h.app.workspace.getActiveFile()?.path).toBe('Projects/Current/Gamma.md');
	});

	it('preserves the prior active leaf when all created notes use background or closed tab modes under focusNewTab', async () => {
		const h = await createRunnerHarness('Projects/Current/Context.md');
		h.putNote('Projects/Current/Context.md', 'active context');
		const tpl = h.putNote(
			'◊Rhizome/templates/Background Pack.md',
			[
				'```rhizome',
				'{%- target "Projects/Current/BgOne" -%}',
				'Background one',
				'```',
				'',
				'```rhizome closed',
				'{%- target "Projects/Current/ClosedTwo" -%}',
				'Closed two',
				'```',
			].join('\n'),
		);

		const res = await executeCreateNoteFromTemplate(h.plugin, tpl);
		expect(res.ok).toBe(true);
		expect(h.openedTabs).toEqual([{ path: 'Projects/Current/BgOne.md', active: false }]);
		expect(h.app.workspace.getActiveFile()?.path).toBe('Projects/Current/Context.md');
	});

	it('aborts all-or-nothing during preflight when a later block fails, writing zero files and opening TemplateErrorModal', async () => {
		const h = await createRunnerHarness();
		const tpl = h.putNote(
			'◊Rhizome/templates/Broken Multi.md',
			[
				'```rhizome',
				'{% target "NewFolder/ShouldNotBeCreated" %}',
				'Valid block 1',
				'```',
				'',
				'```rhizome',
				'{% target "../IllegalTraversal" %}',
				'Broken block 2',
				'```',
			].join('\n'),
		);

		const res = await executeCreateNoteFromTemplate(h.plugin, tpl);
		expect(res.ok).toBe(false);
		expect(res.createdFiles).toHaveLength(0);
		expect(h.folders.has('NewFolder')).toBe(false);
		expect(h.contents.has('NewFolder/ShouldNotBeCreated.md')).toBe(false);
		expect(openedModals).toHaveLength(1);
		expect(openedModals[0]?.title).toBe('Cannot create note from template');
	});

	it('executes CreateBlocks and joins InsertBlocks with \\n\\n in atCursor mode while staging frontmatter onto ActiveNote', async () => {
		const h = await createRunnerHarness('Notes/Host.md');
		const hostFile = h.putNote('Notes/Host.md', '## Section\n\n', {
			frontmatter: { status: 'draft', keep: 'yes' },
			headings: [{ heading: 'Section', level: 2, position: { start: { line: 0 } } }],
		});
		h.putNote('Projects/Pinned.md', 'body', {
			frontmatter: { status: 'pinned-live' },
		});
		const tpl = h.putNote(
			'◊Rhizome/templates/Snippet.md',
			[
				'```rhizome closed',
				'{%- target "Companions/SideNote" -%}',
				'Companion for {{ @active.file.basename }}',
				'```',
				'',
				'```rhizome',
				'{%- frontmatter "mutated" as status -%}',
				'{%- heading "demote" -%}{{ "Part 1 for " | append: this.file.basename | append: " (" | append: this.properties.status | append: ")" | heading }}{%- endheading -%}',
				'```',
				'',
				'```rhizome from "Projects/Pinned"',
				'Part 2 ({{ @trigger }} from {{ @template.file.basename }} pinned={{ this.file.basename }}:{{ this.properties.status }} created={{ @created[0].file.basename }})',
				'```',
			].join('\n'),
		);

		let replacedText: string | null = null;
		const fakeEditor = {
			getCursor: () => ({ line: 2, ch: 0 }),
			replaceSelection: (txt: string) => {
				replacedText = txt;
			},
		} as unknown as Editor;

		const res = await executeInsertFromTemplate(h.plugin, fakeEditor, hostFile, tpl);
		expect(res.ok).toBe(true);
		expect(h.contents.get('Companions/SideNote.md')?.trim()).toBe('Companion for Host');
		expect(replacedText).toBe(
			'\n### Part 1 for Host (mutated)\n\n\nPart 2 (atCursor from Snippet pinned=Pinned:pinned-live created=SideNote)',
		);
		expect(h.frontmatters.get('Notes/Host.md')).toEqual({ status: 'mutated', keep: 'yes' });
		expect(h.frontmatters.get('Projects/Pinned.md')).toEqual({ status: 'pinned-live' });
	});

	it('discovers only templates with >= 1 top-level rhizome block in TemplatePickerModal', async () => {
		const h = await createRunnerHarness();
		h.putNote(
			'◊Rhizome/templates/DocsOnly.md',
			'# Just docs\n````md\n```rhizome\nx\n```\n````',
		);
		h.putNote('◊Rhizome/templates/Sub/Executable.md', '```rhizome\nHi\n```');

		await openCreateNoteFromTemplatePicker(h.plugin);
		expect(openedModals).toHaveLength(1);
		const picker = openedModals[0] as unknown as {
			getItems: () => Array<{ displayPath: string; blockCount: number }>;
		};
		expect(picker.getItems()).toEqual([
			expect.objectContaining({ displayPath: 'Sub/Executable', blockCount: 1 }),
		]);
	});

	it('simulates newNote mode in Live Preview inside templatesFolder without creating files', async () => {
		const h = await createRunnerHarness();
		h.putNote('Notes/RealProject.md', 'body', {
			tags: [{ tag: '#simtag', position: {} }],
		});
		const blockSource = [
			'{% target "SimFolder/PreviewNote" %}',
			'{% frontmatter "simtag" as tags %}',
			'{% query q %}tags == this.tags{% endquery %}',
			'{{ @trigger }}|{{ this.file.path }}|{{ query.q[0].file.basename }}',
		].join('\n');
		h.putNote('◊Rhizome/templates/LiveSim.md', `\`\`\`rhizome\n${blockSource}\n\`\`\``);

		let renderedMarkdown = '';
		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, md) => {
				renderedMarkdown = md;
			});

		try {
			const container = new MockElement('div') as unknown as HTMLElement;
			const postCtx = {
				sourcePath: '◊Rhizome/templates/LiveSim.md',
				addChild: () => {},
				getSectionInfo: () => null,
			} as unknown as MarkdownPostProcessorContext;

			await processRhizomeCodeBlock(blockSource, container, postCtx, h.plugin);

			expect(renderedMarkdown.trim()).toBe('newNote|SimFolder/PreviewNote.md|RealProject');
			expect(h.contents.has('SimFolder/PreviewNote.md')).toBe(false);
			expect(h.folders.has('SimFolder')).toBe(false);
		} finally {
			renderSpy.mockRestore();
		}
	});

	it('excludes template/partial/layout folders from queries & caches and evicts/indexes live when rhizomeFolder changes', async () => {
		const h = await createRunnerHarness();
		h.putNote('Notes/Normal.md', '- [ ] normal task', {
			tags: [{ tag: '#shared', position: {} }],
		});
		h.putNote('◊Rhizome/templates/Tpl.md', '- [ ] tpl task', {
			tags: [{ tag: '#shared', position: {} }],
		});
		h.putNote('◊Rhizome/partials/Part.md', '- [ ] part task', {
			tags: [{ tag: '#shared', position: {} }],
		});
		h.putNote('◊Rhizome/layouts/Lay.md', '- [ ] lay task', {
			tags: [{ tag: '#shared', position: {} }],
		});
		h.putNote('◊Rhizome/Templates/Sub/MixedCase.md', '```rhizome\nok\n```', {
			tags: [{ tag: '#shared', position: {} }],
		});
		h.putNote('CustomRhizome/templates/FutureTpl.md', '- [ ] future tpl', {
			tags: [{ tag: '#shared', position: {} }],
		});
		h.putNote('CustomRhizome/partials/FuturePart.md', '- [ ] future part', {
			tags: [{ tag: '#shared', position: {} }],
		});

		const beforeChange = await h.plugin.query({ shared: '#shared' }, { timeZone: 'UTC' });
		expect(beforeChange['shared']?.map((m) => m.file.path).sort()).toEqual([
			'CustomRhizome/partials/FuturePart.md',
			'CustomRhizome/templates/FutureTpl.md',
			'Notes/Normal.md',
		]);
		expect(h.plugin.documentCache.get('◊Rhizome/templates/Tpl.md')).toBeUndefined();
		expect(h.plugin.documentCache.get('◊Rhizome/Templates/Sub/MixedCase.md')).toBeUndefined();
		expect(h.plugin.documentCache.get('CustomRhizome/templates/FutureTpl.md')).toBeDefined();

		const discoveredBefore = await discoverExecutableTemplates(
			h.plugin.app,
			h.plugin.getTemplateFolderConfig(),
		);
		expect(discoveredBefore.map((d) => d.displayPath)).toContain('Sub/MixedCase');

		// Change rhizomeFolder in Settings -> CustomRhizome/{templates,partials,layouts} evicted immediately,
		// and ◊Rhizome/* notes become regular indexed notes!
		const settingTab = (h.plugin as unknown as { settingTabs: RhizomeSettingTab[] })
			.settingTabs[0]!;
		await settingTab.setControlValue('rhizomeFolder', 'CustomRhizome');

		expect(h.plugin.documentCache.get('CustomRhizome/templates/FutureTpl.md')).toBeUndefined();
		expect(h.plugin.documentCache.get('CustomRhizome/partials/FuturePart.md')).toBeUndefined();

		const afterChange = await h.plugin.query({ shared: '#shared' }, { timeZone: 'UTC' });
		expect(afterChange['shared']?.map((m) => m.file.path).sort()).toEqual([
			'Notes/Normal.md',
			'◊Rhizome/Templates/Sub/MixedCase.md',
			'◊Rhizome/layouts/Lay.md',
			'◊Rhizome/partials/Part.md',
			'◊Rhizome/templates/Tpl.md',
		]);
	});

	it('marks activeQueryRoster dirty when an indexed note without outgoing links is renamed into templatesFolder', async () => {
		const h = await createRunnerHarness();
		const movingFile = h.putNote('Notes/Standalone.md', 'plain body', {
			tags: [{ tag: '#standalone', position: {} }],
		});

		let latestPaths: string[] = [];
		const initial = await h.plugin.query(
			{ q: '#standalone' },
			{ timeZone: 'UTC' },
			(updated) => {
				latestPaths = updated['q']?.map((m) => m.file.path) ?? [];
			},
		);
		latestPaths = initial['q']?.map((m) => m.file.path) ?? [];
		expect(latestPaths).toEqual(['Notes/Standalone.md']);

		// Rename 'Notes/Standalone.md' -> '◊Rhizome/templates/Standalone.md'
		const oldPath = movingFile.path;
		movingFile.path = '◊Rhizome/templates/Standalone.md';
		(movingFile as unknown as { parent: { path: string } }).parent = {
			path: '◊Rhizome/templates',
		};
		const cbs = h.fileCaches.get(oldPath) ?? {};
		h.fileCaches.set(movingFile.path, cbs);
		h.fileCaches.delete(oldPath);

		const vaultWithTrigger = h.app.vault as unknown as {
			trigger: (event: string, ...args: unknown[]) => void;
		};
		vaultWithTrigger.trigger('rename', movingFile, oldPath);

		await h.plugin.activeQueryRoster.nudge(Date.now(), { onlyIfChanged: true });
		expect(latestPaths).toEqual([]);
	});

	it('discovers rhizome-sample blocks in TemplatePickerModal, inserts inline [!danger] callouts in atCursor without opening TemplateErrorModal, and opens TemplateErrorModal on query errors in newNote', async () => {
		const h = await createRunnerHarness('Notes/Host.md');
		const hostFile = h.putNote('Notes/Host.md', 'Host body\n');
		const sampleTpl = h.putNote(
			'◊Rhizome/templates/SampleAuthored.md',
			[
				'```rhizome-sample',
				'{% target "Created/FromSample" %}',
				'Hello from rhizome-sample!',
				'```',
			].join('\n'),
		);

		await openCreateNoteFromTemplatePicker(h.plugin);
		expect(openedModals).toHaveLength(1);
		const picker = openedModals[0] as unknown as {
			getItems: () => Array<{ displayPath: string; blockCount: number }>;
		};
		expect(picker.getItems()).toEqual([
			expect.objectContaining({ displayPath: 'SampleAuthored', blockCount: 1 }),
		]);
		openedModals.length = 0;

		// Full execution in newNote creates the note cleanly from a rhizome-sample block without explain callouts
		const createOk = await executeCreateNoteFromTemplate(h.plugin, sampleTpl);
		expect(createOk.ok).toBe(true);
		expect(h.contents.get('Created/FromSample.md')?.trim()).toBe('Hello from rhizome-sample!');

		// Query error in newNote aborts with 0 disk mutations and opens TemplateErrorModal
		const brokenQueryTpl = h.putNote(
			'◊Rhizome/templates/BrokenQuery.md',
			[
				'```rhizome-sample',
				'{% target "Created/NeverWritten" %}',
				'{% query q %}[unclosed_filter{% endquery %}',
				'Body {{ query.q.size }}',
				'```',
			].join('\n'),
		);
		const createFail = await executeCreateNoteFromTemplate(h.plugin, brokenQueryTpl);
		expect(createFail.ok).toBe(false);
		expect(h.contents.has('Created/NeverWritten.md')).toBe(false);
		expect(openedModals).toHaveLength(1);
		expect(openedModals[0]?.title).toBe('Cannot create note from template');
		expect(createFail.errorGroups[0]?.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		openedModals.length = 0;

		// atCursor with a valid block + broken block aborts all-or-nothing in preflight and opens TemplateErrorModal
		const mixedAtCursorTpl = h.putNote(
			'◊Rhizome/templates/MixedInsert.md',
			[
				'```rhizome',
				'Healthy Block 1',
				'```',
				'',
				'```rhizome-sample',
				'{% query bad %}[broken{% endquery %}',
				'```',
			].join('\n'),
		);
		let replaceCalls = 0;
		const fakeEditor = {
			getCursor: () => ({ line: 0, ch: 0 }),
			replaceSelection: () => {
				replaceCalls++;
			},
		} as unknown as Editor;

		const insertRes = await executeInsertFromTemplate(
			h.plugin,
			fakeEditor,
			hostFile,
			mixedAtCursorTpl,
		);
		expect(insertRes.ok).toBe(false);
		expect(replaceCalls).toBe(0);
		expect(openedModals).toHaveLength(1);
		expect(openedModals[0]?.title).toBe('Cannot insert from template');
		expect(insertRes.errorGroups[0]?.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
	});

	it('applies InteractiveRenderBudget (3.25 MiB) to reactive previews & atCursor, and scales LongFormRenderBudget (8.00 MiB mobile vs 16.00 MiB desktop) with zero-write abort in newNote', async () => {
		const h = await createRunnerHarness('Notes/Host.md');
		const hostFile = h.putNote('Notes/Host.md', 'Host body\n');

		// Build a fast 65,536-char chunk in Liquid (`16 * 2^12`) and emit `N` copies in a bounded loop
		const buildSizedBlock = (targetPath: string, copies64k: number) =>
			[
				`{%- target "${targetPath}" -%}`,
				'{%- assign chunk = "0123456789abcdef" -%}',
				'{%- for i in (1..12) -%}{%- assign chunk = chunk | append: chunk -%}{%- endfor -%}',
				`mobile={{ @platform.isMobile }}|{%- for i in (1..${copies64k}) -%}{{ chunk }}{%- endfor -%}`,
			].join('\n');

		// 1. ~4.0 MiB (`64 * 65,536 = 4,194,304` chars):
		//    - Reactive preview inside templatesFolder fails at 3.25 MiB
		//    - atCursor insertion fails at 3.25 MiB (inline [!danger] callout, no modal)
		//    - One-time newNote succeeds under LongFormRenderBudget
		const block4M = buildSizedBlock('Created/FourMiB', 64);
		const tpl4M = h.putNote(
			'◊Rhizome/templates/FourMiB.md',
			`\`\`\`rhizome closed\n${block4M}\n\`\`\``,
		);

		let previewMarkdown = '';
		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, md) => {
				previewMarkdown = md;
			});
		try {
			const container = new MockElement('div') as unknown as HTMLElement;
			const postCtx = {
				sourcePath: '◊Rhizome/templates/FourMiB.md',
				addChild: () => {},
				getSectionInfo: () => null,
			} as unknown as MarkdownPostProcessorContext;
			await processRhizomeCodeBlock(block4M, container, postCtx, h.plugin);
			expect(previewMarkdown).toContain('TEMPLATE_RENDER_ERROR');
			expect(previewMarkdown).toContain('3.25 MiB');
			expect(h.contents.has('Created/FourMiB.md')).toBe(false);
		} finally {
			renderSpy.mockRestore();
		}

		const insertBlock4M = [
			'{%- assign chunk = "0123456789abcdef" -%}',
			'{%- for i in (1..12) -%}{%- assign chunk = chunk | append: chunk -%}{%- endfor -%}',
			'{%- for i in (1..64) -%}{{ chunk }}{%- endfor -%}',
		].join('\n');
		const insertTpl4M = h.putNote(
			'◊Rhizome/templates/InsertFourMiB.md',
			`\`\`\`rhizome\n${insertBlock4M}\n\`\`\``,
		);
		let inserted4M = '';
		const fakeEditor = {
			getCursor: () => ({ line: 0, ch: 0 }),
			replaceSelection: (txt: string) => {
				inserted4M = txt;
			},
		} as unknown as Editor;
		openedModals.length = 0;
		const atCursorRes = await executeInsertFromTemplate(
			h.plugin,
			fakeEditor,
			hostFile,
			insertTpl4M,
		);
		expect(atCursorRes.ok).toBe(false);
		expect(inserted4M).toBe('');
		expect(openedModals).toHaveLength(1);
		expect(openedModals[0]?.title).toBe('Cannot insert from template');
		expect(atCursorRes.errorGroups[0]?.diagnostics[0]?.issue).toContain('3.25 MiB');
		openedModals.length = 0;

		const create4M = await executeCreateNoteFromTemplate(h.plugin, tpl4M);
		expect(create4M.ok).toBe(true);
		expect(h.contents.get('Created/FourMiB.md')?.startsWith('mobile=false|')).toBe(true);
		expect(h.contents.get('Created/FourMiB.md')?.length).toBeGreaterThan(4_194_304);

		// 2. Mobile emulation (`app.isMobile = true`): ~9.0 MiB (`144 * 65,536`) aborts preflight
		//    with zero vault writes across multi-block templates and cites `8.00 MiB`
		(h.app as unknown as { isMobile: boolean }).isMobile = true;
		const tpl9M = h.putNote(
			'◊Rhizome/templates/NineMiB.md',
			[
				'```rhizome closed',
				'{% target "Created/MobileSiblingNeverWritten" %}',
				'Healthy sibling',
				'```',
				'',
				'```rhizome closed',
				buildSizedBlock('Created/MobileOverflow', 144),
				'```',
			].join('\n'),
		);

		const mobileFail = await executeCreateNoteFromTemplate(h.plugin, tpl9M);
		expect(mobileFail.ok).toBe(false);
		expect(mobileFail.createdFiles).toHaveLength(0);
		expect(h.contents.has('Created/MobileSiblingNeverWritten.md')).toBe(false);
		expect(h.contents.has('Created/MobileOverflow.md')).toBe(false);
		expect(openedModals).toHaveLength(1);
		expect(openedModals[0]?.title).toBe('Cannot create note from template');
		expect(mobileFail.errorGroups[0]?.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(mobileFail.errorGroups[0]?.diagnostics[0]?.issue).toContain(
			'8.00 MiB (8,388,608 character)',
		);
		openedModals.length = 0;

		// 3. Desktop (`app.isMobile = false`): ~9.0 MiB succeeds, while ~17.0 MiB (`272 * 65,536`)
		//    aborts preflight with zero vault writes and cites `16.00 MiB`
		(h.app as unknown as { isMobile: boolean }).isMobile = false;
		const desktop9MOk = await executeCreateNoteFromTemplate(h.plugin, tpl9M);
		expect(desktop9MOk.ok).toBe(true);
		expect(desktop9MOk.createdFiles).toHaveLength(2);
		expect(h.contents.has('Created/MobileSiblingNeverWritten.md')).toBe(true);
		expect(h.contents.get('Created/MobileOverflow.md')?.startsWith('mobile=false|')).toBe(true);

		const tpl17M = h.putNote(
			'◊Rhizome/templates/SeventeenMiB.md',
			[
				'```rhizome closed',
				'{% target "Created/DesktopSiblingNeverWritten" %}',
				'Healthy sibling',
				'```',
				'',
				'```rhizome closed',
				buildSizedBlock('Created/DesktopOverflow', 272),
				'```',
			].join('\n'),
		);
		const desktopFail = await executeCreateNoteFromTemplate(h.plugin, tpl17M);
		expect(desktopFail.ok).toBe(false);
		expect(desktopFail.createdFiles).toHaveLength(0);
		expect(h.contents.has('Created/DesktopSiblingNeverWritten.md')).toBe(false);
		expect(h.contents.has('Created/DesktopOverflow.md')).toBe(false);
		expect(openedModals).toHaveLength(1);
		expect(desktopFail.errorGroups[0]?.diagnostics[0]?.issue).toContain(
			'16.00 MiB (16,777,216 character)',
		);
	});

	it('canonicalizes existing folders without EEXIST and routes unexpected commit I/O failures through LoggerPort + TemplateErrorModal', async () => {
		const h = await createRunnerHarness();
		openedModals.length = 0;

		h.putNote('Projects/Sub/Existing.md', 'seed');
		const createFolderCalls: string[] = [];
		const origCreateFolder = h.app.vault.createFolder.bind(h.app.vault);
		(h.app.vault as unknown as Record<string, unknown>)['createFolder'] = async (p: string) => {
			createFolderCalls.push(p);
			return origCreateFolder(p);
		};

		const tplCaseMismatch = h.putNote(
			'◊Rhizome/templates/CaseMismatch.md',
			[
				'```rhizome closed',
				'{% target "projects/sub/deep/Kickoff" %}',
				'Path={{ this.file.path }}',
				'```',
			].join('\n'),
		);

		const okRes = await executeCreateNoteFromTemplate(h.plugin, tplCaseMismatch);
		expect(okRes.ok).toBe(true);
		expect(okRes.createdFiles.map((f) => f.path)).toEqual(['Projects/Sub/deep/Kickoff.md']);
		expect(h.contents.get('Projects/Sub/deep/Kickoff.md')?.trim()).toBe(
			'Path=Projects/Sub/deep/Kickoff.md',
		);
		expect(createFolderCalls).toEqual(['Projects/Sub/deep']);

		// Now simulate an unexpected disk full failure during vault.create
		const logEntries: Array<{ level: string; message: string; meta: Record<string, unknown> }> =
			[];
		(h.plugin as unknown as Record<string, unknown>)['loggerAdapter'] = {
			log: (level: string, message: string, meta: Record<string, unknown>) => {
				logEntries.push({ level, message, meta });
			},
		};
		(h.app.vault as unknown as Record<string, unknown>)['create'] = async () => {
			throw new Error('ENOSPC: no space left on device');
		};

		const tplDiskFail = h.putNote(
			'◊Rhizome/templates/DiskFail.md',
			['```rhizome closed', '{% target "Projects/Sub/OutOfSpace" %}', 'Body', '```'].join(
				'\n',
			),
		);
		const failRes = await executeCreateNoteFromTemplate(h.plugin, tplDiskFail);
		expect(failRes.ok).toBe(false);
		expect(failRes.createdFiles).toHaveLength(0);
		expect(openedModals).toHaveLength(1);
		expect(openedModals[0]?.title).toBe('Cannot create note from template');
		expect(failRes.errorGroups[0]?.diagnostics[0]?.issue).toContain('ENOSPC');
		expect(
			logEntries.some((e) => e.level === 'error' && e.meta['source'] === 'template.commit'),
		).toBe(true);
		expect(logEntries.find((e) => e.meta['source'] === 'template.commit')?.message).toContain(
			'‼️Projects/Sub/OutOfSpace.md‼️',
		);
	});

	it('concatenates multi-InsertBlock templates into one note (sharing heading state, staged frontmatter on this/@frontmatter, TabMode precedence, and cursor offsets) while ignoring InsertBlocks when any CreateBlock is present', async () => {
		const h = await createRunnerHarness();
		h.putNote('Projects/Ref.md', 'Ref body', { frontmatter: { owner: 'Ada' } });
		await h.plugin.rebuildIndex();

		// 1. Multi-InsertBlock concatenation: block 0 (closed) + block 1 (from "Projects/Ref.md") + block 2 (active)
		const multiInsertTpl = h.putNote(
			'◊Rhizome/templates/MultiInsert.md',
			[
				'```rhizome closed',
				'{%- frontmatter "Draft" as status, ["#alpha"] as tags -%}',
				'{%- heading "demote" -%}{{ "Section One" | heading }}{%- endheading -%}',
				'Lead {% cursor "one" %} ({{ this.file.basename }})',
				'```',
				'',
				'```rhizome from "Projects/Ref.md" closed',
				'{%- frontmatter this.properties.owner as owner -%}',
				'Pinned={{ this.file.basename }}|FmStatus={{ @frontmatter.status }}',
				'```',
				'',
				'```rhizome active',
				'{{ "Sub" | heading }}',
				'Merged={{ this.properties.status }}/{{ this.properties.owner }}|Tags={{ this.tags | join: "," }}|{% cursor "two" %}',
				'```',
			].join('\n'),
		);

		const res1 = await executeCreateNoteFromTemplate(h.plugin, multiInsertTpl);
		expect(res1.ok).toBe(true);
		expect(res1.createdFiles.map((f) => f.path)).toEqual(['untitled.md']);
		// Combined TabMode: closed + closed + active => active!
		expect(h.openedTabs).toEqual([{ path: 'untitled.md', active: true }]);
		expect(h.frontmatters.get('untitled.md')).toEqual({
			status: 'Draft',
			tags: ['#alpha'],
			owner: 'Ada',
		});
		expect(h.contents.get('untitled.md')).toBe(
			[
				'\n# Section One\nLead one (untitled)',
				'Pinned=Ref|FmStatus=Draft',
				'\n# Sub\n\nMerged=Draft/Ada|Tags=alpha|two',
			].join('\n\n'),
		);

		// 2. Second run collides against untitled.md -> claims untitled 1.md once across all InsertBlocks!
		//    Also test closed + closed => closed (no tab opened)
		const allClosedTpl = h.putNote(
			'◊Rhizome/templates/AllClosedInsert.md',
			[
				'```rhizome closed',
				'A={{ this.file.basename }}',
				'```',
				'',
				'```rhizome closed',
				'B={{ this.file.basename }}',
				'```',
			].join('\n'),
		);
		h.openedTabs.length = 0;
		const res2 = await executeCreateNoteFromTemplate(h.plugin, allClosedTpl);
		expect(res2.ok).toBe(true);
		expect(res2.createdFiles.map((f) => f.path)).toEqual(['untitled 1.md']);
		expect(h.openedTabs).toEqual([]);
		expect(h.contents.get('untitled 1.md')).toBe('A=untitled 1\n\nB=untitled 1');

		// 3. Mixed CreateBlock + InsertBlock: InsertBlock is ignored even when CreateBlock skips via if_missing
		const mixedTpl = h.putNote(
			'◊Rhizome/templates/MixedCreateInsert.md',
			[
				'```rhizome closed',
				'{% target "untitled", mode: "if_missing" %}',
				'Skipped create block',
				'```',
				'',
				'```rhizome active',
				'Ignored insert block',
				'```',
			].join('\n'),
		);
		const resMixed = await executeCreateNoteFromTemplate(h.plugin, mixedTpl);
		expect(resMixed.ok).toBe(true);
		expect(resMixed.createdFiles).toEqual([]);
		expect(h.contents.has('untitled 2.md')).toBe(false);
	});

	it('auto-selects longest-prefix templateMappings on Create new note from template, falls back with Notice + warn on missing/ineligible templates, and always opens picker for Create new note from chosen template', async () => {
		const h = await createRunnerHarness('Projects/2026/Q4/Kickoff.md');
		h.putNote('Projects/2026/Q4/Kickoff.md', '# Kickoff');
		h.putNote(
			'◊Rhizome/templates/ProjectNote.md',
			'```rhizome closed\nParent={{ this.file.path }}\n```',
		);
		h.putNote(
			'◊Rhizome/templates/AnnualNote.md',
			'```rhizome closed\nDeep={{ this.file.path }}\n```',
		);

		const commands = (h.plugin as unknown as { _commands?: Array<Record<string, unknown>> })
			._commands;
		if (Array.isArray(commands)) {
			for (const cmd of commands) {
				expect(cmd['hotkeys']).toBeUndefined();
			}
		}

		await h.plugin.settingTab.setControlValue('newNoteDefaultFolderRung', 'activeNote');
		await h.plugin.settingTab.setControlValue('templateMappings', [
			{ folder: 'Projects', template: 'ProjectNote' },
			{ folder: 'Projects/2026', template: 'AnnualNote' },
		]);

		// 1. Default mode picks deepest matching prefix (`Projects/2026` -> `AnnualNote`) without opening picker
		openedModals.length = 0;
		await runNewNoteFromTemplateCommand(h.plugin, 'default');
		expect(openedModals).toHaveLength(0);
		expect(h.contents.get('Projects/2026/Q4/untitled.md')).toBe(
			'Deep=Projects/2026/Q4/untitled.md',
		);

		// 2. Explicit picker mode (`Create new note from chosen template`) opens TemplatePickerModal even in mapped folder
		await runNewNoteFromTemplateCommand(h.plugin, 'picker');
		expect(openedModals).toHaveLength(1);
		openedModals.length = 0;

		// 3. Missing mapped template logs warn, emits Notice, preserves templateMappings, and falls back to picker
		const warnLogs: Array<{ level: string; message: string; meta: Record<string, unknown> }> =
			[];
		(h.plugin as unknown as Record<string, unknown>)['loggerAdapter'] = {
			log: (level: string, message: string, meta: Record<string, unknown>) => {
				warnLogs.push({ level, message, meta });
			},
		};
		await h.plugin.settingTab.setControlValue('newNoteDefaultFolderRung', 'fallback');
		await h.plugin.settingTab.setControlValue('newNoteFallbackFolder', 'Inbox');
		await h.plugin.settingTab.setControlValue('templateMappings', [
			{ folder: 'Inbox', template: 'DeletedTemplate' },
		]);
		noticeMessages.length = 0;
		await runNewNoteFromTemplateCommand(h.plugin, 'default');
		expect(noticeMessages.some((m) => m.includes('DeletedTemplate'))).toBe(true);
		expect(
			warnLogs.some((e) => e.level === 'warn' && e.meta['source'] === 'template.run'),
		).toBe(true);
		expect(h.plugin.settings.templateMappings).toEqual([
			{ folder: 'Inbox', template: 'DeletedTemplate' },
		]);
		expect(openedModals).toHaveLength(1);
	});
});
