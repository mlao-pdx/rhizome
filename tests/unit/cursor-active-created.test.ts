import { EditorState } from '@codemirror/state';
import type { App, Editor, PluginManifest, TFile as ObsidianTFile } from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { scanNoteBody } from '@core/scanner';
import { initEngineConfig, normalizeObsidianMetadata } from '@core/search';
import {
	analyzeRhizomeCodeBlock,
	buildTemplateExplainPlanCallout,
	computeDocumentBodyStartOffset,
	joinRenderedBlocksWithCursors,
	parseRhizomeTemplatePass1Async,
	projectVaultQueryMatch,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
} from '@core/templates';
import {
	executeCreateNoteFromTemplate,
	executeInsertFromTemplate,
	openCreateNoteFromTemplatePicker,
} from '../../src/adapters/template-runner';
import RhizomePlugin from '../../src/main';
import {
	createMockApp,
	createMockManifest,
	noticeMessages,
	openedModals,
	TFile,
	TFolder,
} from '../support/mock-obsidian-app';

const REF_MS = Date.UTC(2026, 11, 12, 12, 0, 0);

function getUtcConfig() {
	const r = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!r.ok) throw new Error('Failed UTC config');
	return r.config;
}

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
	f.stat = { ctime: REF_MS, mtime: REF_MS, size: 120 };
	return f as unknown as ObsidianTFile;
}

function createRealCmMockView(initialText: string) {
	let state = EditorState.create({
		doc: initialText,
		extensions: [EditorState.allowMultipleSelections.of(true)],
	});
	const dispatchedSpecs: Array<Record<string, unknown>> = [];
	let focused = false;
	return {
		get state() {
			return state;
		},
		get dispatchedSpecs() {
			return dispatchedSpecs;
		},
		get focused() {
			return focused;
		},
		dispatch(spec: Record<string, unknown>) {
			dispatchedSpecs.push(spec);
			state = state.update(spec).state;
		},
		focus() {
			focused = true;
		},
		selectedTexts(): string[] {
			return state.selection.ranges.map((r) => state.doc.sliceString(r.from, r.to));
		},
	};
}

async function createRunnerHarness(activeFilePath?: string) {
	const files: ObsidianTFile[] = [];
	const folders = new Set<string>();
	const contents = new Map<string, string>();
	const frontmatters = new Map<string, Record<string, unknown>>();
	const fileCaches = new Map<string, Record<string, unknown>>();
	const cmByPath = new Map<string, ReturnType<typeof createRealCmMockView>>();
	const openLeaves: Array<{
		path: string | null;
		view?: { file?: ObsidianTFile | null; editor?: unknown };
		openFile?: (file: ObsidianTFile, state?: { active?: boolean }) => Promise<void>;
	}> = [];

	const rawApp = createMockApp({
		files,
		markdownFiles: files,
		fileCache: fileCaches,
	}) as {
		vault: Record<string, unknown>;
		workspace: Record<string, unknown>;
		fileManager?: Record<string, unknown>;
	};

	const serializeWithYaml = (fm: Record<string, unknown>, body: string): string => {
		const keys = Object.keys(fm);
		if (keys.length === 0) return body;
		const yamlLines = keys.map((k) => `${k}: ${JSON.stringify(fm[k])}`);
		return `---\n${yamlLines.join('\n')}\n---\n${body}`;
	};

	const stripLeadingYaml = (raw: string): string => {
		const m = /^---\n[\s\S]*?\n---\n?/.exec(raw);
		return m ? raw.slice(m[0].length) : raw;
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
		const updated = fn(contents.get(file.path) ?? '');
		contents.set(file.path, updated);
		return updated;
	};
	rawApp.fileManager = {
		processFrontMatter: async (
			file: ObsidianTFile,
			fn: (fm: Record<string, unknown>) => void,
		): Promise<void> => {
			const fm = { ...(frontmatters.get(file.path) ?? {}) };
			fn(fm);
			frontmatters.set(file.path, fm);
			const bodyOnly = stripLeadingYaml(contents.get(file.path) ?? '');
			contents.set(file.path, serializeWithYaml(fm, bodyOnly));
			fileCaches.set(file.path, { ...(fileCaches.get(file.path) ?? {}), frontmatter: fm });
		},
	};

	const ensureLeafCm = (path: string) => {
		let cm = cmByPath.get(path);
		if (!cm) {
			cm = createRealCmMockView(contents.get(path) ?? '');
			cmByPath.set(path, cm);
		}
		return cm;
	};

	let currentActiveLeaf: (typeof openLeaves)[number] = {
		path: activeFilePath ?? null,
		...(activeFilePath ? { view: { file: makeFile(activeFilePath) } } : {}),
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
				const cm = ensureLeafCm(file.path);
				createdLeaf.view = { file, editor: { cm } };
				if (state?.active === true) currentActiveLeaf = createdLeaf;
			},
		};
		openLeaves.push(createdLeaf);
		currentActiveLeaf = createdLeaf;
		return createdLeaf;
	};

	const openPreexistingTab = (file: ObsidianTFile) => {
		const cm = ensureLeafCm(file.path);
		const leaf: (typeof openLeaves)[number] = {
			path: file.path,
			view: { file, editor: { cm } },
		};
		openLeaves.push(leaf);
		currentActiveLeaf = leaf;
		return { leaf, cm };
	};

	const baseApp = rawApp as unknown as App;
	const plugin = new RhizomePlugin(baseApp, createMockManifest() as PluginManifest);
	await plugin.onload();

	return {
		app: baseApp,
		plugin,
		files,
		contents,
		frontmatters,
		cmByPath,
		openLeaves,
		getActiveLeaf: () => currentActiveLeaf,
		setActivePath: (p: string | null) => {
			currentActiveLeaf = {
				path: p,
				...(p ? { view: { file: files.find((f) => f.path === p) ?? makeFile(p) } } : {}),
			};
		},
		openPreexistingTab,
		putNote,
	};
}

describe('Chunk 3.3 — {% cursor %}, @active, @created, & Template Walkthrough', () => {
	beforeEach(() => {
		openedModals.length = 0;
		noticeMessages.length = 0;
	});

	it('records UTF-16 ranges for bare {% cursor %}, scalars, TemporalDrop, loops, partials, and layouts while ignoring {% capture %} and orphaned layout prose', async () => {
		const fsMap = new Map<string, string>([
			['◊Rhizome/partials/badge.md', '```rhizome\n[{% cursor label %}]\n```'],
			[
				'◊Rhizome/layouts/named.md',
				'```rhizome\nHEAD:{% block body %}{% endblock %}:TAIL\n```',
			],
			['◊Rhizome/layouts/anon.md', '```rhizome\nWRAP({% block %}{% endblock %})\n```'],
		]);
		const readTpl = async (p: string) => fsMap.get(p) ?? null;

		const res = await renderRhizomeTemplate(
			[
				'{% capture ignored %}secret {% cursor "NOPE" %}{% endcapture -%}',
				'Start {% cursor %} | Date: {% cursor @today %} | ',
				'{% for n in [1, 2] %}{% render "badge", label: ("item-" | append: n) %}{% endfor %}',
			].join(''),
			{
				runQueries: async () => ({}),
				readTemplateFile: readTpl,
				runtimeContext: {
					trigger: 'newNote',
					isReactive: false,
					referenceTimeMs: REF_MS,
					timeZone: 'UTC',
				},
			},
		);
		expect(res.ok).toBe(true);
		expect(res.markdown).toBe('Start  | Date: 2026-12-12 | [item-1][item-2]');
		const slices = res.cursorSelections!.map((r) => res.markdown.slice(r.anchor, r.head));
		expect(slices).toEqual(['', '2026-12-12', 'item-1', 'item-2']);
		expect(res.cursorSelections![0]).toEqual({ anchor: 6, head: 6 });

		// Named layout: orphaned cursor outside {% block body %} is discarded; named block cursor is kept
		const namedRes = await renderRhizomeTemplate(
			'{% layout "named" %}Orphan {% cursor "DROP" %}{% block body %}Kept {% cursor "HIT" %}{% endblock %}',
			{
				runQueries: async () => ({}),
				readTemplateFile: readTpl,
				runtimeContext: { trigger: 'atCursor', isReactive: false },
			},
		);
		expect(namedRes.ok).toBe(true);
		expect(namedRes.markdown).toBe('HEAD:Kept HIT:TAIL');
		expect(
			namedRes.cursorSelections!.map((r) => namedRes.markdown.slice(r.anchor, r.head)),
		).toEqual(['HIT']);

		// Anonymous layout: top-level child cursors forward into anonymous {% block %}{% endblock %}
		const anonRes = await renderRhizomeTemplate(
			'{% layout "anon" %}Inner {% cursor "ANON" %}!',
			{
				runQueries: async () => ({}),
				readTemplateFile: readTpl,
				runtimeContext: { trigger: 'atCursor', isReactive: false },
			},
		);
		expect(anonRes.ok).toBe(true);
		expect(anonRes.markdown).toBe('WRAP(Inner ANON!)');
		expect(
			anonRes.cursorSelections!.map((r) => anonRes.markdown.slice(r.anchor, r.head)),
		).toEqual(['ANON']);
	});

	it('shifts inner {% cursor %} ranges across single, nested, CRLF, blank-line, multi-line, and empty-body {% callout %} blocks', async () => {
		const nested = await renderRhizomeTemplate(
			[
				'Before\n',
				'{% callout "warning", "Outer", fold: "open" -%}\n',
				'Line 1: {% cursor "first" %}\r\n',
				'\r\n',
				'{% callout "tip" -%}\n',
				'Deep {% cursor ("multi\\n\\nspan") %} end\n',
				'{%- endcallout %}\n',
				'{%- endcallout %}',
			].join(''),
			{
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'atCursor', isReactive: false },
			},
		);
		expect(nested.ok).toBe(true);
		const slices = nested.cursorSelections!.map((r) => nested.markdown.slice(r.anchor, r.head));
		expect(slices).toEqual(['first', 'multi\n> >\n> > span']);

		// Empty-body callout with {%- ... -%} clamps cursor to headerLine.length without overflowing
		const emptyCallout = await renderRhizomeTemplate(
			'{% callout "note", "Solo" -%}{% cursor %}{%- endcallout %}',
			{
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', isReactive: false },
			},
		);
		expect(emptyCallout.ok).toBe(true);
		expect(emptyCallout.markdown).toBe('> [!note] Solo');
		expect(emptyCallout.cursorSelections).toEqual([
			{ anchor: '> [!note] Solo'.length, head: '> [!note] Solo'.length },
		]);
	});

	it('rejects invalid {% cursor %} arguments with INVALID_CURSOR_TAG_ARGS and shifts concatenated InsertBlocks accurately', async () => {
		for (const bad of [
			'{% cursor "a", "b" %}',
			'{% cursor mode: "x" %}',
			'{% cursor title asc %}',
			'{% cursor title as out %}',
		]) {
			const res = await renderRhizomeTemplate(bad, {
				runQueries: async () => ({}),
				runtimeContext: { trigger: 'newNote', isReactive: false },
			});
			expect(res.ok).toBe(false);
			expect(res.diagnostics[0]?.code).toBe('INVALID_CURSOR_TAG_ARGS');
		}

		const joined = joinRenderedBlocksWithCursors([
			{ markdown: 'Alpha {%}', cursorSelections: [{ anchor: 6, head: 9 }] },
			{ markdown: 'Beta Value', cursorSelections: [{ anchor: 5, head: 10 }] },
		]);
		expect(joined.markdown).toBe('Alpha {%}\n\nBeta Value');
		expect(joined.cursorSelections.map((r) => joined.markdown.slice(r.anchor, r.head))).toEqual(
			['{%}', 'Value'],
		);
	});

	it('emits <Expr> as a cursor no-op when isReactive === true, highlights cursor as liquid-keyword, and scopes Walkthrough warnings to outside templates/', async () => {
		const cfg = getUtcConfig();
		const source =
			'Hello {% cursor ("Draft" | upper) %} ({{ @active.file.basename | default: "none" }} / {{ @created | size }})';

		const analysis = analyzeRhizomeCodeBlock(source, cfg, REF_MS);
		const cursorTok = analysis.tokens.find(
			(t) => source.slice(t.startOffset, t.endOffset) === 'cursor',
		);
		expect(cursorTok?.kind).toBe('liquid-keyword');

		const parsed = await parseRhizomeTemplatePass1Async(source);
		const reactiveRes = await renderParsedRhizomeTemplate(
			source,
			parsed,
			{},
			{ trigger: 'dynamicCodeblock', isReactive: true, referenceTimeMs: REF_MS },
		);
		expect(reactiveRes.ok).toBe(true);
		expect(reactiveRes.markdown).toBe('Hello DRAFT (none / 0)');
		expect(reactiveRes.cursorSelections).toBeUndefined();

		const livePlan = buildTemplateExplainPlanCallout({
			source,
			parsed,
			renderResult: reactiveRes,
			runtimeContext: { trigger: 'dynamicCodeblock', isReactive: true },
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(livePlan.hasWarnings).toBe(true);
		expect(livePlan.calloutMarkdown).toContain('**Select output in editor**');
		expect(livePlan.calloutMarkdown).toContain('**Mode Mismatch (`{% cursor %}`)**');
		expect(livePlan.calloutMarkdown).toContain('**Null `@active` Read**');
		expect(livePlan.calloutMarkdown).toContain('**Empty `@created` Read**');
		expect(livePlan.triggeredConcepts.has('template-modes-virtual-this')).toBe(true);

		const templatePreviewRes = await renderParsedRhizomeTemplate(
			source,
			parsed,
			{},
			{ trigger: 'newNote', isReactive: true, referenceTimeMs: REF_MS },
		);
		const templatePlan = buildTemplateExplainPlanCallout({
			source,
			parsed,
			renderResult: templatePreviewRes,
			runtimeContext: { trigger: 'newNote', isReactive: true },
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(templatePlan.hasWarnings).toBe(false);
		expect(templatePlan.calloutMarkdown).toContain('> [!check]- Template Walkthrough');
		expect(templatePlan.calloutMarkdown).not.toContain('Mode Mismatch');
	});

	it('exposes @active with leading-dot and classifier selectors in one-time runs, blocks shadowing/assignment, and snapshots ActiveNote before modal selection', async () => {
		const cfg = getUtcConfig();
		const activeBody = 'Project kick-off [status:: active] %%.Role > Lead:: Alice%%';
		const scanned = scanNoteBody(activeBody);
		const rawDoc = normalizeObsidianMetadata(
			makeFile('Projects/Alpha.md'),
			{ frontmatter: { priority: 2, '@active': 'SHADOW_ATTEMPT' } },
			cfg,
			scanned.inlineProperties,
			undefined,
			scanned.tasks,
		);
		const activeMatch = projectVaultQueryMatch(rawDoc);

		const directRes = await renderRhizomeTemplate(
			'{{ @active.file.basename }}|{{ [@active] | map: .status | first }}|{{ @active.(Role > Lead) }}|{{ [@active] | map: (@active.properties.priority) | first }}',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					trigger: 'newNote',
					isReactive: false,
					activeNote: activeMatch,
					referenceTimeMs: REF_MS,
				},
			},
		);
		expect(directRes.ok).toBe(true);
		expect(directRes.markdown).toBe('Alpha|active|Alice|2');

		const assignActiveErr = await renderRhizomeTemplate('{% assign @active = "x" %}', {
			runQueries: async () => ({}),
			runtimeContext: { trigger: 'newNote', isReactive: false },
		});
		expect(assignActiveErr.ok).toBe(false);

		const assignCreatedErr = await renderRhizomeTemplate('{% assign @created = [] %}', {
			runQueries: async () => ({}),
			runtimeContext: { trigger: 'newNote', isReactive: false },
		});
		expect(assignCreatedErr.ok).toBe(false);

		// Verify openCreateNoteFromTemplatePicker captures ActiveNote BEFORE modal callback fires
		// AND normalizes notes in excludedFolders without polluting documentCache
		const h = await createRunnerHarness('Archive/FocusedHost.md');
		h.plugin.settings.excludedFolders = ['Archive'];
		h.putNote('Archive/FocusedHost.md', 'Body [owner:: Beppie]', {
			frontmatter: { area: 'Ops' },
		});
		h.putNote(
			'◊Rhizome/templates/FromActive.md',
			[
				'```rhizome closed',
				'{% target "Out/Child" -%}',
				'From={{ @active.file.basename }} Area={{ @active.properties.area }} Owner={{ @active.properties.owner }}',
				'```',
			].join('\n'),
		);

		await openCreateNoteFromTemplatePicker(h.plugin);
		expect(openedModals).toHaveLength(1);
		// Simulate focus changing while modal is open
		h.setActivePath(null);
		const modal = openedModals[0] as unknown as {
			onChooseItem: (item: { file: ObsidianTFile }) => void;
			getItems: () => Array<{ file: ObsidianTFile }>;
		};
		const chosenItem = modal.getItems()[0]!;
		modal.onChooseItem(chosenItem);
		await new Promise((r) => setTimeout(r, 25));

		expect(h.contents.get('Out/Child.md')).toBe('From=FocusedHost Area=Ops Owner=Beppie');
		expect(h.plugin.documentCache?.get('Archive/FocusedHost.md')).toBeUndefined();
	});

	it('maintains deduplicated in-place @created across collision renames, skipped blocks, and prepend/append updates, and places post-frontmatter CM6 selections', async () => {
		const h = await createRunnerHarness();
		h.putNote('Projects/Task.md', 'Existing task');
		h.putNote('Projects/SkipMe.md', 'Already here');
		// Pre-open Hub.md with stale pre-frontmatter buffer to verify post-processFrontMatter CM6 sync + offset shift
		const hubFile = h.putNote('Projects/Hub.md', '%% ◊append log %%');
		const { cm: hubCm } = h.openPreexistingTab(hubFile);

		const tpl = h.putNote(
			'◊Rhizome/templates/MultiBatch.md',
			[
				'```rhizome closed',
				'{% target "Projects/Hub", mode: "append", marker: "log" %}',
				'{% frontmatter "hub" as kind %}',
				'Seeded hub [phase:: 1]',
				'```',
				'',
				'```rhizome closed',
				'{% target "Projects/Task" %}',
				'Collision-renamed child',
				'```',
				'',
				'```rhizome closed',
				'{% if false %}{% target "Projects/Never" %}{% endif %}',
				'Bypassed block',
				'```',
				'',
				'```rhizome closed',
				'{% target "Projects/SkipMe", mode: "if_missing" %}',
				'Skipped existing note',
				'```',
				'',
				'```rhizome active',
				'{% target "Projects/Hub", mode: "append", marker: "log" %}',
				'{% frontmatter "ready" as status %}',
				'Batch ({{ @created | size }}): {{ @created | map: (@item | wikilink) | join: ", " }} — Next: {% cursor "Review now" %}!',
				'```',
			].join('\n'),
		);

		const res = await executeCreateNoteFromTemplate(h.plugin, tpl);
		expect(res.ok).toBe(true);
		const hubDisk = h.contents.get('Projects/Hub.md')!;
		expect(hubDisk).toContain('kind: "hub"');
		expect(hubDisk).toContain('status: "ready"');
		// @created has exactly 2 entries (Hub + collision-renamed Task 1), no duplicates, no skipped blocks
		expect(hubDisk).toContain(
			'Batch (2): [[Projects/Hub.md|Hub]], [[Projects/Task 1.md|Task 1]] — Next: Review now!',
		);
		expect(hubCm.state.doc.toString()).toBe(hubDisk);
		expect(hubCm.selectedTexts()).toEqual(['Review now']);
		expect(hubCm.focused).toBe(true);
	});

	it('dispatches concatenated InsertBlock insertions + nested callout cursors in a single atomic CM6 transaction in atCursor mode', async () => {
		const h = await createRunnerHarness('Daily/2026-12-12.md');
		const hostFile = h.putNote('Daily/2026-12-12.md', 'Header\n\n');
		const cm = createRealCmMockView('Header\n\n');
		// Place initial cursor at end of 'Header\n\n' (offset 8)
		cm.dispatch({ selection: { anchor: 8, head: 8 } });
		cm.dispatchedSpecs.length = 0;

		const tpl = h.putNote(
			'◊Rhizome/templates/InsertSnippet.md',
			[
				'```rhizome',
				'Owner: {% cursor @active.file.basename %}',
				'```',
				'',
				'```rhizome',
				'{% callout "tip", "Action" -%}',
				'Check {% cursor "item" %} soon',
				'{%- endcallout %}',
				'```',
			].join('\n'),
		);

		const fakeEditor = {
			cm,
			getCursor: () => ({ line: 2, ch: 0 }),
			replaceSelection: () => {
				throw new Error('Should use single atomic cm.dispatch when cursors exist');
			},
		} as unknown as Editor;

		const insRes = await executeInsertFromTemplate(h.plugin, fakeEditor, hostFile, tpl);
		expect(insRes.ok).toBe(true);
		// Single atomic CM6 dispatch (one undo step)
		expect(cm.dispatchedSpecs).toHaveLength(1);
		expect(cm.dispatchedSpecs[0]?.userEvent).toBe('input');
		expect(cm.selectedTexts()).toEqual(['2026-12-12', 'item']);
	});

	it('preserves unsaved edits in pre-existing open background tabs, recomputes live cursor offsets, and scans frontmatter offsets cleanly', async () => {
		expect(computeDocumentBodyStartOffset('Plain body')).toBe(0);
		expect(computeDocumentBodyStartOffset('---\na: 1\n---\nBody')).toBe(13);
		expect(computeDocumentBodyStartOffset('---\r\na: 1\r\n...\r\nBody')).toBe(16);
		expect(computeDocumentBodyStartOffset('---\nunclosed yaml')).toBe(0);

		const h = await createRunnerHarness('Notes/OtherFocused.md');
		h.putNote('Notes/OtherFocused.md', 'Focused elsewhere');
		const bgFile = h.putNote('Notes/DirtyOpen.md', 'Saved line\n%% ◊append entries %%');
		const { cm: bgCm } = h.openPreexistingTab(bgFile);
		// Switch focus away so DirtyOpen.md is a background open tab, and type unsaved text into its CM6 buffer!
		h.setActivePath('Notes/OtherFocused.md');
		bgCm.dispatch({
			changes: {
				from: 0,
				to: 'Saved line'.length,
				insert: 'Saved line + UNSAVED DRAFT LINE WITH EXTRA LENGTH',
			},
		});

		const tpl = h.putNote(
			'◊Rhizome/templates/AppendToDirty.md',
			[
				'```rhizome active',
				'{%- target "Notes/DirtyOpen.md", mode: "append", marker: "entries" -%}',
				'{%- frontmatter "updated" as stage -%}',
				'Added: {% cursor "Live Target" %}!',
				'```',
			].join('\n'),
		);

		const res = await executeCreateNoteFromTemplate(h.plugin, tpl);
		expect(res.ok).toBe(true);
		const finalDoc = bgCm.state.doc.toString();
		expect(finalDoc).toContain('stage: "updated"');
		expect(finalDoc).toContain('UNSAVED DRAFT LINE WITH EXTRA LENGTH');
		expect(bgCm.selectedTexts()).toEqual(['Live Target']);
	});
});
