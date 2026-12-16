import { EditorSelection, EditorState, Transaction } from '@codemirror/state';
import type { App, Editor, PluginManifest, TFile as ObsidianTFile } from 'obsidian';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	executeCreateNoteFromTemplate,
	executeInsertFromTemplate,
	openInsertFromTemplatePicker,
} from '../../src/adapters/template-runner';
import {
	buildTemplateExplainPlanCallout,
	isParsedBlockCreateBlock,
	parsedTemplateReferencesClipboard,
	parseRhizomeTemplatePass1,
	parseRhizomeTemplatePass1Async,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import RhizomePlugin from '../../src/main';
import { PromptModal } from '../../src/ui/prompt-modal';
import { discoverExecutableTemplates } from '../../src/ui/template-picker-modal';
import {
	createMockApp,
	createMockManifest,
	type Modal,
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
		ctime: Date.UTC(2026, 11, 15, 10, 0, 0),
		mtime: Date.UTC(2026, 11, 15, 12, 0, 0),
		size: 120,
	};
	return f as unknown as ObsidianTFile;
}

function serializeYamlFrontmatter(fm: Record<string, unknown>, body: string): string {
	const entries = Object.entries(fm);
	if (entries.length === 0) return body;
	const yamlLines = entries.map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
	return `---\n${yamlLines.join('\n')}\n---\n${body}`;
}

function stripFrontmatterBody(raw: string): string {
	const m = /^---\n[\s\S]*?\n---\n?/.exec(raw);
	return m ? raw.slice(m[0].length) : raw;
}

interface CmBackedEditor {
	readonly editor: Editor;
	getState(): EditorState;
	readonly transactions: Transaction[];
}

function createCmBackedEditor(
	initialDoc: string,
	ranges: ReadonlyArray<{ anchor: number; head: number }>,
): CmBackedEditor {
	let state = EditorState.create({
		doc: initialDoc,
		extensions: [EditorState.allowMultipleSelections.of(true)],
		selection: EditorSelection.create(
			ranges.map((r) => EditorSelection.range(r.anchor, r.head)),
			0,
		),
	});
	const transactions: Transaction[] = [];
	const cm = {
		get state() {
			return state;
		},
		dispatch(spec: Record<string, unknown>) {
			const tr = state.update(spec);
			transactions.push(tr);
			state = tr.state;
		},
		focus: vi.fn(),
	};
	const editor = {
		cm,
		getValue: () => state.doc.toString(),
	} as unknown as Editor;
	return {
		editor,
		getState: () => state,
		transactions,
	};
}

interface InsertTestHarness {
	readonly app: App;
	readonly plugin: RhizomePlugin;
	readonly contents: Map<string, string>;
	readonly frontmatters: Map<string, Record<string, unknown>>;
	readonly openedTabs: Array<{ path: string; active: boolean }>;
	readonly getActiveLeafPath: () => string | null;
	readonly putNote: (path: string, body: string, fm?: Record<string, unknown>) => ObsidianTFile;
}

async function createInsertHarness(activeFilePath: string): Promise<InsertTestHarness> {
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
		metadataCache: Record<string, unknown>;
		fileManager?: Record<string, unknown>;
	};

	const putNote = (
		path: string,
		rawOrBody: string,
		fm?: Record<string, unknown>,
	): ObsidianTFile => {
		const existing = files.find((x) => x.path === path);
		const tf = existing ?? makeFile(path);
		if (!existing) files.push(tf);
		const fullText = fm ? serializeYamlFrontmatter(fm, rawOrBody) : rawOrBody;
		contents.set(path, fullText);
		const nextFm = fm ? { ...fm } : frontmatters.get(path);
		if (nextFm) {
			frontmatters.set(path, nextFm);
			fileCaches.set(path, { ...(fileCaches.get(path) ?? {}), frontmatter: nextFm });
		} else {
			fileCaches.set(path, fileCaches.get(path) ?? {});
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
	rawApp.vault['process'] = async (file: ObsidianTFile, fn: (data: string) => string) => {
		const next = fn(contents.get(file.path) ?? '');
		contents.set(file.path, next);
		return next;
	};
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
	rawApp.vault['create'] = async (p: string, data: string) => putNote(p, data);
	rawApp.vault['adapter'] = {
		read: async (p: string) => {
			if (!contents.has(p)) throw new Error(`ENOENT: ${p}`);
			return contents.get(p)!;
		},
	};
	rawApp.metadataCache['getFirstLinkpathDest'] = (rawTarget: string) => {
		const cleaned = rawTarget.replace(/\.md$/i, '');
		return (
			files.find(
				(f) => f.path === `${cleaned}.md` || f.basename === cleaned || f.path === rawTarget,
			) ?? null
		);
	};
	rawApp.fileManager = {
		processFrontMatter: async (
			file: ObsidianTFile,
			fn: (fm: Record<string, unknown>) => void,
		): Promise<void> => {
			const curRaw = contents.get(file.path) ?? '';
			const body = stripFrontmatterBody(curRaw);
			const fm = { ...(frontmatters.get(file.path) ?? {}) };
			fn(fm);
			frontmatters.set(file.path, fm);
			contents.set(file.path, serializeYamlFrontmatter(fm, body));
			fileCaches.set(file.path, { ...(fileCaches.get(file.path) ?? {}), frontmatter: fm });
		},
	};

	interface MockLeaf {
		path: string | null;
		view?: { file?: ObsidianTFile | null; editor?: Editor };
		openFile?: (file: ObsidianTFile, state?: { active?: boolean }) => Promise<void>;
	}
	const hostLeaf: MockLeaf = { path: activeFilePath };
	const markdownLeaves: MockLeaf[] = [hostLeaf];
	let currentActiveLeaf: MockLeaf = hostLeaf;

	rawApp.workspace['getActiveFile'] = () =>
		currentActiveLeaf.path
			? (files.find((f) => f.path === currentActiveLeaf.path) ?? null)
			: null;
	rawApp.workspace['getMostRecentLeaf'] = () => currentActiveLeaf;
	rawApp.workspace['setActiveLeaf'] = (leaf: MockLeaf) => {
		currentActiveLeaf = leaf;
	};
	rawApp.workspace['getLeavesOfType'] = (type: string) =>
		type === 'markdown'
			? markdownLeaves.map((l) => ({
					...l,
					view: {
						file: l.path ? (files.find((f) => f.path === l.path) ?? null) : null,
						...(l.view ?? {}),
					},
				}))
			: [];
	rawApp.workspace['getLeaf'] = () => {
		const createdLeaf: MockLeaf = {
			path: null,
			openFile: async (file: ObsidianTFile, state?: { active?: boolean }) => {
				createdLeaf.path = file.path;
				createdLeaf.view = { file };
				openedTabs.push({ path: file.path, active: state?.active === true });
				if (state?.active === true) currentActiveLeaf = createdLeaf;
			},
		};
		markdownLeaves.push(createdLeaf);
		currentActiveLeaf = createdLeaf;
		return createdLeaf;
	};

	const app = rawApp as unknown as App;
	const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
	await plugin.onload();

	return {
		app,
		plugin,
		contents,
		frontmatters,
		openedTabs,
		getActiveLeafPath: () => currentActiveLeaf.path,
		putNote,
	};
}

describe('Chunk 4.4 — InsertTemplateAtSelections, @selections, @selection, and @clipboard', () => {
	const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(
		globalThis.navigator ?? {},
		'clipboard',
	);

	beforeEach(() => {
		openedModals.length = 0;
		noticeMessages.length = 0;
	});

	afterEach(() => {
		if (typeof navigator !== 'undefined') {
			if (originalClipboardDescriptor) {
				Object.defineProperty(navigator, 'clipboard', originalClipboardDescriptor);
			} else {
				Reflect.deleteProperty(navigator, 'clipboard');
			}
		}
	});

	it('keeps @selections, @selection, and @clipboard inert in reactive mode, protects @ scope from shadowing, and enforces Pass-1 {% frontmatter @selection as ... %}', async () => {
		const reactiveRes = await renderRhizomeTemplate(
			'{{ @selections | size }}|{{ @selection }}|{{ @clipboard }}',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					trigger: 'dynamicCodeblock',
					isReactive: true,
					selections: ['leaked'],
					selection: 'leaked',
					clipboard: 'leaked',
				},
			},
		);
		expect(reactiveRes.ok).toBe(true);
		expect(reactiveRes.markdown).toBe('0||');

		const scopedRes = await renderRhizomeTemplate(
			'{% assign rows = "x" | split: "," %}{% for selection in rows %}{{ @selections | join: "+" }}|{{ @selection }}|{{ @clipboard }}{% endfor %}',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					trigger: 'atCursor',
					isReactive: false,
					selections: ['A', 'B'],
					selection: 'B',
					clipboard: 'CLIP',
				},
			},
		);
		expect(scopedRes.ok).toBe(true);
		expect(scopedRes.markdown).toBe('A+B|B|CLIP');

		const badFm = parseRhizomeTemplatePass1('{% frontmatter @selection %}');
		expect(badFm.env.diagnostics.some((d) => d.code === 'INVALID_FRONTMATTER_TAG_ARGS')).toBe(
			true,
		);
		const goodFm = parseRhizomeTemplatePass1('{% frontmatter @selection as title %}');
		expect(goodFm.env.diagnostics).toHaveLength(0);
	});

	it('scans @clipboard accurately across partials/layouts while ignoring strings, raw blocks, and comments, and surfaces live explain notices', async () => {
		const files: Record<string, string> = {
			'◊Rhizome/partials/clip-part.md': '```rhizome\nFrom partial: {{ @clipboard }}\n```',
			'◊Rhizome/partials/inert-part.md':
				'```rhizome\n{% raw %}{{ @clipboard }}{% endraw %}{% # @clipboard %}{{ "a }} @clipboard" }}\n```',
		};
		const folderCfg = { rhizomeFolder: '◊Rhizome' };
		const reader = async (p: string) => files[p] ?? null;

		const inertSrc =
			'{% render "clip-part" %}{% raw %}{{ @clipboard }}{% endraw %}{{ "@clipboard" }}';
		const inertOnlySrc =
			'{% render "inert-part" %}{% rhizome\n# @clipboard comment\nassign x = "}} @clipboard"\n%}';
		const parsedWithPart = await parseRhizomeTemplatePass1Async(inertSrc, folderCfg, reader);
		const parsedInert = await parseRhizomeTemplatePass1Async(inertOnlySrc, folderCfg, reader);
		expect(parsedTemplateReferencesClipboard(parsedWithPart, inertSrc)).toBe(true);
		expect(parsedTemplateReferencesClipboard(parsedInert, inertOnlySrc)).toBe(false);

		// Broken CreateBlock vs Broken InsertBlock classification
		const brokenCreateSrc = '{% target "Out/Broken" %}\n{% if unclosed %}';
		const brokenInsertSrc = 'Hello\n{% if unclosed %}';
		const parsedBrokenCreate = await parseRhizomeTemplatePass1Async(
			brokenCreateSrc,
			folderCfg,
			reader,
		);
		const parsedBrokenInsert = await parseRhizomeTemplatePass1Async(
			brokenInsertSrc,
			folderCfg,
			reader,
		);
		expect(isParsedBlockCreateBlock(parsedBrokenCreate, brokenCreateSrc)).toBe(true);
		expect(isParsedBlockCreateBlock(parsedBrokenInsert, brokenInsertSrc)).toBe(false);

		// Explain walkthrough notices outside vs inside templatesFolder
		const explainFiles: Record<string, string> = {
			...files,
			'◊Rhizome/partials/use-sel.md': '```rhizome\n{{ @selection }}\n```',
		};
		const sampleSrc =
			'{{ @selection }}|{{ @selections | size }}|{{ @clipboard }}{% render "use-sel" %}';
		const parsedSample = await parseRhizomeTemplatePass1Async(
			sampleSrc,
			folderCfg,
			async (p) => explainFiles[p] ?? null,
		);
		const renderedSample = await renderRhizomeTemplate(sampleSrc, {
			folders: folderCfg,
			readTemplateFile: async (p) => explainFiles[p] ?? null,
			runQueries: async () => ({}),
			runtimeContext: { trigger: 'dynamicCodeblock', isReactive: true },
		});
		const emptyExplainMetrics = {
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set<string>(),
			telemetry: undefined,
			stagedYamlChars: 0,
			pinnedFromPath: null,
			pinnedFromMissing: false,
		};
		const outsideMd = buildTemplateExplainPlanCallout({
			source: sampleSrc,
			parsed: parsedSample,
			renderResult: renderedSample,
			runtimeContext: {
				trigger: 'dynamicCodeblock',
				isReactive: true,
				template: null,
			},
			...emptyExplainMetrics,
			fileSources: parsedSample.env.fileSources,
			fileLineOffsets: parsedSample.env.fileLineOffsets,
		}).calloutMarkdown;
		expect(outsideMd).toContain('Empty `@selection` Read');
		expect(outsideMd).toContain('Empty `@selections` Read');
		expect(outsideMd).toContain('Empty `@clipboard` Read');
		expect(outsideMd).toContain('Partial [[◊Rhizome/partials/use-sel.md]] reads `@selection`');

		const insideMd = buildTemplateExplainPlanCallout({
			source: sampleSrc,
			parsed: parsedSample,
			renderResult: renderedSample,
			runtimeContext: {
				trigger: 'newNote',
				isReactive: true,
			},
			...emptyExplainMetrics,
			fileSources: parsedSample.env.fileSources,
			fileLineOffsets: parsedSample.env.fileLineOffsets,
		}).calloutMarkdown;
		expect(insideMd).not.toContain('Empty `@selection` Read');
		expect(insideMd).not.toContain('Empty `@selections` Read');
		expect(insideMd).not.toContain('Empty `@clipboard` Read');
	});

	it('filters pure-CreateBlock templates out of Insert TemplatePicker while keeping pure-Insert and mixed templates', async () => {
		const h = await createInsertHarness('Notes/Host.md');
		h.putNote(
			'◊Rhizome/partials/target-helper.md',
			'```rhizome\n{% target "Notes/ViaPartial" %}\n```',
		);
		h.putNote('◊Rhizome/templates/PureCreate.md', '```rhizome\n{% target "Notes/Out" %}\n```');
		h.putNote(
			'◊Rhizome/templates/PartialCreate.md',
			'```rhizome\n{% render "target-helper" %}\n```',
		);
		h.putNote(
			'◊Rhizome/templates/BrokenCreate.md',
			'```rhizome\n{% target "Notes/Broken" %}\n{% if unclosed %}\n```',
		);
		h.putNote('◊Rhizome/templates/PureInsert.md', '```rhizome\nHello {{ @selection }}\n```');
		h.putNote(
			'◊Rhizome/templates/MixedBoth.md',
			'```rhizome closed\n{% target "Notes/Child" %}\n```\n\n```rhizome\nLink\n```',
		);

		const folderCfg = { rhizomeFolder: '◊Rhizome', configDir: '.obsidian' };
		const createItems = await discoverExecutableTemplates(h.app, folderCfg);
		expect(createItems.map((i) => i.displayPath)).toEqual([
			'BrokenCreate',
			'MixedBoth',
			'PartialCreate',
			'PureCreate',
			'PureInsert',
		]);

		const insertItems = await discoverExecutableTemplates(h.app, folderCfg, {
			requireInsertBlock: true,
		});
		expect(insertItems.map((i) => i.displayPath)).toEqual(['MixedBoth', 'PureInsert']);

		const hostFile = h.putNote('Notes/Host.md', 'Body');
		const cm = createCmBackedEditor('Body', [{ anchor: 0, head: 0 }]);
		await openInsertFromTemplatePicker(h.plugin, cm.editor, hostFile);
		expect(openedModals).toHaveLength(1);
		const modalItems = (
			openedModals[0] as unknown as { getItems: () => Array<{ displayPath: string }> }
		)
			.getItems()
			.map((i) => i.displayPath);
		expect(modalItems).toEqual(['MixedBoth', 'PureInsert']);
	});

	it('executes multi-selection CreateBlocks + InsertBlocks in ascending order, shifts cursors after YAML expansion (including dirty buffer and offset 0), and reads @clipboard lazily once', async () => {
		const h = await createInsertHarness('Notes/Host.md');
		const readTextSpy = vi.fn(async () => 'CLIP-VAL');
		Object.defineProperty(globalThis.navigator, 'clipboard', {
			configurable: true,
			value: { readText: readTextSpy },
		});

		// Host note starts WITHOUT frontmatter on disk; editor buffer has unsaved edits + 2 reversed selections!
		const hostFile = h.putNote('Notes/Host.md', 'Old disk text');
		const liveBuffer = ['## Alpha H2', 'first_sel', '### Beta H3', 'second_sel'].join('\n');
		const firstFrom = liveBuffer.indexOf('first_sel');
		const firstTo = firstFrom + 'first_sel'.length;
		const secondFrom = liveBuffer.indexOf('second_sel');
		const secondTo = secondFrom + 'second_sel'.length;

		// Pass ranges in reverse order to EditorSelection; CM6 normalizes & captureEditorSelections sorts ascending
		const cm = createCmBackedEditor(liveBuffer, [
			{ anchor: secondTo, head: secondFrom },
			{ anchor: firstFrom, head: firstTo },
		]);

		const tpl = h.putNote(
			'◊Rhizome/templates/MultiSpawn.md',
			[
				'```rhizome closed',
				'{%- prompt label -%}',
				'{%- target ("Tasks/" | append: @selection) -%}',
				'Task={{ @input.label }}|Clip={{ @clipboard }}|All={{ @selections | join: "," }}|Trigger={{ @trigger }}',
				'```',
				'',
				'```rhizome closed',
				'{%- target "Tasks/Hub", mode: "append" -%}',
				'- {{ @created[0] | wikilink }}',
				'```',
				'',
				'```rhizome',
				'{%- frontmatter (@selections | size) as count, @selection as last_sel -%}',
				'{%- heading "demote" -%}{{ @input.label | heading }}{%- endheading -%}',
				'Link={{ @created[0] | wikilink }}|Edit={% cursor @selection %}|PrevLast={{ this.properties.last_sel }}',
				'```',
			].join('\n'),
		);

		const runPromise = executeInsertFromTemplate(h.plugin, cm.editor, hostFile, tpl);

		// Selection 0 PromptModal ("first_sel")
		await vi.waitFor(() => expect(openedModals).toHaveLength(1));
		expect(openedModals[0]).toBeInstanceOf(PromptModal);
		const p0 = openedModals[0] as Modal;
		const in0 = p0.contentEl.querySelector('input')!;
		in0.value = 'One';
		in0.dispatchEvent('keydown', { key: 'Enter', shiftKey: false, isComposing: false });

		// Selection 1 PromptModal ("second_sel") — @input was reset cleanly!
		await vi.waitFor(() => expect(openedModals).toHaveLength(2));
		const p1 = openedModals[1] as Modal;
		const in1 = p1.contentEl.querySelector('input')!;
		expect(in1.value).toBe('');
		in1.value = 'Two';
		in1.dispatchEvent('keydown', { key: 'Enter', shiftKey: false, isComposing: false });

		const res = await runPromise;
		expect(res.ok).toBe(true);
		// @clipboard read ONLY ONCE across 2 selections * 3 blocks!
		expect(readTextSpy).toHaveBeenCalledTimes(1);

		// Verify CreateBlocks committed
		expect(h.contents.get('Tasks/first_sel.md')?.trim()).toBe(
			'Task=One|Clip=CLIP-VAL|All=first_sel,second_sel|Trigger=atCursor',
		);
		expect(h.contents.get('Tasks/second_sel.md')?.trim()).toBe(
			'Task=Two|Clip=CLIP-VAL|All=first_sel,second_sel|Trigger=atCursor',
		);
		expect(h.contents.get('Tasks/Hub.md')).toContain('[[Tasks/first_sel.md|first_sel]]');
		expect(h.contents.get('Tasks/Hub.md')).toContain('[[Tasks/second_sel.md|second_sel]]');

		// Verify ActiveNote frontmatter + dirty buffer preserved + relative heading levels (H3 under H2, H4 under H3)
		expect(h.frontmatters.get('Notes/Host.md')).toEqual({
			count: 2,
			last_sel: 'second_sel',
		});
		const finalDoc = cm.getState().doc.toString();
		expect(finalDoc).toContain('---\ncount: 2\nlast_sel: "second_sel"\n---\n');
		expect(finalDoc).toContain('### One');
		expect(finalDoc).toContain('#### Two');
		expect(finalDoc).toContain('PrevLast=first_sel');
		expect(finalDoc).toContain('PrevLast=second_sel');
		expect(finalDoc).not.toContain('Old disk text');

		// Verify post-frontmatter cursor selections match exact "first_sel" and "second_sel" spans!
		const selectedTexts = cm
			.getState()
			.selection.ranges.map((r) => cm.getState().doc.sliceString(r.from, r.to));
		expect(selectedTexts).toEqual(['first_sel', 'second_sel']);

		// Exactly 2 CM6 dispatches: 1 addToHistory:false YAML sync + 1 userEvent:'input' single-Undo body edit on top
		expect(cm.transactions).toHaveLength(2);
		expect(cm.transactions[0]!.annotation(Transaction.addToHistory)).toBe(false);
		expect(cm.transactions[1]!.annotation(Transaction.addToHistory)).not.toBe(false);
		expect(h.getActiveLeafPath()).toBe('Notes/Host.md');
	});

	it('never calls navigator.clipboard.readText when unreferenced, and aborts all-or-nothing on 2nd-selection error or active-tab CreateBlock focus', async () => {
		const h = await createInsertHarness('Notes/Host.md');
		const readTextSpy = vi.fn(async () => 'NEVER');
		Object.defineProperty(globalThis.navigator, 'clipboard', {
			configurable: true,
			value: { readText: readTextSpy },
		});

		const hostFile = h.putNote('Notes/Host.md', 'ok_sel bad/path');
		const cm = createCmBackedEditor('ok_sel bad/path', [
			{ anchor: 0, head: 6 },
			{ anchor: 7, head: 15 },
		]);

		// Second selection triggers illegal path "../bad/path" error in CreateBlock!
		const failSecondTpl = h.putNote(
			'◊Rhizome/templates/FailOnSecond.md',
			[
				'```rhizome closed',
				'{% if @selection contains "/" %}{% target "../EscapeVault" %}{% else %}{% target ("Valid/" | append: @selection) %}{% endif %}',
				'Body',
				'```',
				'',
				'```rhizome',
				'Inserted {{ @selection }}',
				'```',
			].join('\n'),
		);

		const failRes = await executeInsertFromTemplate(
			h.plugin,
			cm.editor,
			hostFile,
			failSecondTpl,
		);
		expect(failRes.ok).toBe(false);
		expect(readTextSpy).not.toHaveBeenCalled();
		expect(cm.transactions).toHaveLength(0);
		expect(cm.getState().doc.toString()).toBe('ok_sel bad/path');
		expect(h.contents.has('Valid/ok_sel.md')).toBe(false);
		expect(openedModals).toHaveLength(1);
		expect(openedModals[0]?.title).toBe('Cannot insert from template');

		// Active TabMode on CreateBlock focuses the newly created note after inserting into ActiveNote
		openedModals.length = 0;
		const activeCreateTpl = h.putNote(
			'◊Rhizome/templates/ActiveSpawn.md',
			[
				'```rhizome active',
				'{% target ("Spawned/" | append: @selection) %}',
				'Spawned {% cursor "Here" %}',
				'```',
				'',
				'```rhizome',
				'Replaced {{ @selection }}',
				'```',
			].join('\n'),
		);
		const okRes = await executeInsertFromTemplate(
			h.plugin,
			cm.editor,
			hostFile,
			activeCreateTpl,
		);
		expect(okRes.ok).toBe(true);
		expect(cm.getState().doc.toString()).toBe('Replaced ok_sel Replaced bad/path');
		expect(h.getActiveLeafPath()).toBe('Spawned/bad/path.md');

		// Also verify NewNoteFromTemplate exposes @clipboard when referenced
		const clipCreateTpl = h.putNote(
			'◊Rhizome/templates/ClipNote.md',
			'```rhizome closed\n{% target "Clipped/Note" %}\nClip={{ @clipboard }}\n```',
		);
		const createClipRes = await executeCreateNoteFromTemplate(
			h.plugin,
			clipCreateTpl,
			hostFile,
		);
		expect(createClipRes.ok).toBe(true);
		expect(readTextSpy).toHaveBeenCalledTimes(1);
		expect(h.contents.get('Clipped/Note.md')?.trim()).toBe('Clip=NEVER');
	});

	it('preserves self-targeting CreateBlock prepend edits + frontmatter + cursor alignment, reads unsaved inline properties & resolves staged frontmatter links, and enforces cumulative CreateBlock budget + hidden-folder partial reader', async () => {
		const h = await createInsertHarness('Notes/SelfHost.md');
		h.putNote('Refs/DestNote.md', '# Destination');
		// Disk has stale body; live editor buffer has unsaved inline property + tag + selection!
		const hostFile = h.putNote('Notes/SelfHost.md', 'stale disk');
		const liveBuffer = '%%.draft_prop:: live-val%% #live_tag [[DestNote]]\nreplace_me';
		const selFrom = liveBuffer.indexOf('replace_me');
		const selTo = selFrom + 'replace_me'.length;
		const cm = createCmBackedEditor(liveBuffer, [{ anchor: selFrom, head: selTo }]);

		const selfMixedTpl = h.putNote(
			'◊Rhizome/templates/SelfMixed.md',
			[
				'```rhizome closed',
				'{%- target @active.file.path, mode: "prepend" -%}',
				'PREPENDED BANNER',
				'```',
				'',
				'```rhizome',
				'{%- frontmatter "[[DestNote]]" as related -%}',
				'Prop={{ this.properties.draft_prop }}|Tags={{ this.tags | join: "," }}|LinkPath={{ this.links[0].path }}|{% cursor "CARET_HERE" %}',
				'```',
			].join('\n'),
		);

		const selfRes = await executeInsertFromTemplate(
			h.plugin,
			cm.editor,
			hostFile,
			selfMixedTpl,
		);
		expect(selfRes.ok).toBe(true);
		const finalDoc = cm.getState().doc.toString();
		expect(finalDoc).toContain('related: "[[DestNote]]"');
		expect(finalDoc).toContain('PREPENDED BANNER');
		expect(finalDoc).toContain(
			'Prop=live-val|Tags=live_tag|LinkPath=Refs/DestNote.md|CARET_HERE',
		);
		expect(finalDoc).not.toContain('stale disk');
		const selected = cm
			.getState()
			.selection.ranges.map((r) => cm.getState().doc.sliceString(r.from, r.to));
		expect(selected).toEqual(['CARET_HERE']);

		// Unindexed on-disk partial fallback via vault.adapter.read in discoverExecutableTemplates without explicit readTemplateFile
		h.contents.set(
			'◊Rhizome/partials/unindexed-target.md',
			'```rhizome\n{% target "Notes/ViaUnindexed" %}\n```',
		);
		const unindexedOnlyTpl = h.putNote(
			'◊Rhizome/templates/UnindexedPureTarget.md',
			'```rhizome\n{% render "unindexed-target" %}\n```',
		);
		expect(unindexedOnlyTpl.path).toBe('◊Rhizome/templates/UnindexedPureTarget.md');
		const insertItemsWithFallback = await discoverExecutableTemplates(
			h.app,
			{ rhizomeFolder: '◊Rhizome', configDir: '.obsidian' },
			{ requireInsertBlock: true },
		);
		expect(insertItemsWithFallback.map((i) => i.displayPath)).toEqual(['SelfMixed']);

		// Cumulative CreateBlock InteractiveRenderBudget across multiple selections (> 3.25 MiB combined while < 3.25 MiB each)
		openedModals.length = 0;
		const twoSelsDoc = 'selA selB';
		const cmBudget = createCmBackedEditor(twoSelsDoc, [
			{ anchor: 0, head: 4 },
			{ anchor: 5, head: 9 },
		]);
		const create2MiBPerSel = [
			'```rhizome closed',
			'{%- target ("Big/" | append: @selection) -%}',
			'{%- assign chunk = "0123456789abcdef" -%}',
			'{%- for i in (1..12) -%}{%- assign chunk = chunk | append: chunk -%}{%- endfor -%}',
			'{%- for i in (1..30) -%}{{ chunk }}{%- endfor -%}',
			'```',
			'',
			'```rhizome',
			'Small {{ @selection }}',
			'```',
		].join('\n');
		const budgetTpl = h.putNote(
			'◊Rhizome/templates/CumulativeCreateBudget.md',
			create2MiBPerSel,
		);
		const budgetRes = await executeInsertFromTemplate(
			h.plugin,
			cmBudget.editor,
			hostFile,
			budgetTpl,
		);
		expect(budgetRes.ok).toBe(false);
		expect(h.contents.has('Big/selA.md')).toBe(false);
		expect(h.contents.has('Big/selB.md')).toBe(false);
		expect(cmBudget.transactions).toHaveLength(0);
		expect(openedModals).toHaveLength(1);
		expect(budgetRes.errorGroups[0]?.diagnostics[0]?.issue).toContain('3.25 MiB');
	});
});
