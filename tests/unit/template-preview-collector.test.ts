import type {
	App,
	Editor,
	MarkdownPostProcessorContext,
	PluginManifest,
	TFile as ObsidianTFile,
} from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { renderRhizomeTemplate } from '@core/templates';
import { processRhizomeCodeBlock } from '../../src/adapters/rhizome-codeblock';
import {
	canCollectTemplateInputs,
	canResetTemplatePreviewInputs,
} from '../../src/adapters/template-commands';
import {
	executeCollectTemplateInputs,
	executeResetTemplatePreviewInputs,
} from '../../src/adapters/template-preview-collector';
import {
	executeCreateNoteFromTemplate,
	executeInsertFromTemplate,
} from '../../src/adapters/template-runner';
import { toVaultQueryMatch } from '../../src/adapters/vault-query-runner';
import RhizomePlugin from '../../src/main';
import { PromptModal } from '../../src/ui/prompt-modal';
import { SuggestSingleModal } from '../../src/ui/suggest-modal';
import { TemplateErrorModal } from '../../src/ui/template-error-modal';
import { makeTestNote } from './template-input-state.arbitraries';
import { MockElement } from '../support/mock-dom';
import {
	createdSettings,
	createMockApp,
	createMockManifest,
	MarkdownRenderer,
	type Modal as MockModal,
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
		ctime: Date.UTC(2026, 11, 10, 10, 0, 0),
		mtime: Date.UTC(2026, 11, 15, 12, 0, 0),
		size: 160,
	};
	return f as unknown as ObsidianTFile;
}

async function createPreviewHarness() {
	const files: ObsidianTFile[] = [];
	const folders = new Set<string>();
	const contents = new Map<string, string>();
	const fileCaches = new Map<string, Record<string, unknown>>();
	const openLeaves: Array<{
		view: { file: ObsidianTFile | null; save?: () => Promise<void> };
		getViewState?: () => { state?: Record<string, unknown> };
	}> = [];
	let activePath: string | null = null;
	let vaultCreateCalls = 0;

	const rawApp = createMockApp({
		files,
		markdownFiles: files,
		fileCache: fileCaches,
	}) as {
		vault: Record<string, unknown> & { trigger: (evt: string, ...args: unknown[]) => void };
		workspace: Record<string, unknown> & { trigger: (evt: string, ...args: unknown[]) => void };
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
		const slash = path.lastIndexOf('/');
		if (slash > 0) {
			let acc = '';
			for (const seg of path.slice(0, slash).split('/')) {
				acc = acc ? `${acc}/${seg}` : seg;
				folders.add(acc);
			}
		}
		return tf;
	};

	rawApp.vault['read'] = async (file: ObsidianTFile) => contents.get(file.path) ?? '';
	rawApp.vault['cachedRead'] = async (file: ObsidianTFile) => contents.get(file.path) ?? '';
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
		vaultCreateCalls++;
		return putNote(p, data, {});
	};
	rawApp.fileManager = {
		processFrontMatter: async (
			file: ObsidianTFile,
			fn: (fm: Record<string, unknown>) => void,
		) => {
			const fm = {
				...((fileCaches.get(file.path)?.frontmatter as Record<string, unknown>) ?? {}),
			};
			fn(fm);
			fileCaches.set(file.path, { ...(fileCaches.get(file.path) ?? {}), frontmatter: fm });
		},
	};
	rawApp.workspace['getActiveFile'] = () =>
		activePath ? (files.find((f) => f.path === activePath) ?? null) : null;
	rawApp.workspace['getLeavesOfType'] = (type: string) => (type === 'markdown' ? openLeaves : []);

	const app = rawApp as unknown as App;
	const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
	await plugin.onload();
	await plugin.waitForVaultReady();

	return {
		app,
		rawApp,
		plugin,
		files,
		contents,
		fileCaches,
		openLeaves,
		putNote,
		setActivePath: (p: string | null) => {
			activePath = p;
		},
		getVaultCreateCalls: () => vaultCreateCalls,
	};
}

describe('Chunk 4.2 — TemplatePreviewInputStore, CollectTemplateInputs, & Interactive Triggers', () => {
	beforeEach(() => {
		openedModals.length = 0;
		createdSettings.length = 0;
		noticeMessages.length = 0;
		MarkdownRenderer.render = async (_app, md, el) => {
			if (el instanceof MockElement) {
				el.createDiv({ cls: 'rendered-md', text: md });
			}
		};
	});

	it('gates commands accurately across templates/, partials/, and layouts/ with zero default hotkeys and manages snapshot lifecycle', async () => {
		const h = await createPreviewHarness();
		// Verify zero commands assign default hotkeys
		for (const cmd of (
			h.plugin as unknown as { commands?: Array<{ id: string; hotkeys?: unknown }> }
		).commands ?? []) {
			expect(cmd.hotkeys).toBeUndefined();
		}

		const tpl = h.putNote('◊Rhizome/templates/Scene.md', '```rhizome\nHi\n```');
		const partial = h.putNote('◊Rhizome/partials/Card.md', '```rhizome\nCard\n```');
		const layout = h.putNote(
			'◊Rhizome/layouts/Shell.md',
			'```rhizome\n{% block body %}{% endblock %}\n```',
		);
		const excluded = h.putNote('◊Rhizome/templates/Docs.md', '```rhizome\nHi\n```', {
			frontmatter: { '◊Rhizome': { '001': 'Do not index or query.' } },
		});
		const regular = h.putNote('Notes/Regular.md', '# Regular');

		for (const authoring of [tpl, partial, layout]) {
			h.setActivePath(authoring.path);
			expect(canCollectTemplateInputs(h.plugin)).toBe(true);
			expect(canResetTemplatePreviewInputs(h.plugin)).toBe(false);
		}

		h.setActivePath(excluded.path);
		expect(canCollectTemplateInputs(h.plugin)).toBe(false);
		h.setActivePath(regular.path);
		expect(canCollectTemplateInputs(h.plugin)).toBe(false);

		// Lifecycle: set -> rename inside templates/ -> layout-change eviction -> folder change prune -> unload
		const m1 = toVaultQueryMatch(makeTestNote('Out/One.md'));
		const m2 = toVaultQueryMatch(makeTestNote('Out/Two.md'));
		h.plugin.previewInputStore.set(tpl.path, {
			input: Object.freeze({ title: 'Draft' }),
			stagedBlocks: [
				{ fenceStartLine: 3, match: m1 },
				{ fenceStartLine: 10, match: m2 },
			],
			finalCreated: [m1, m2],
		});
		h.setActivePath(tpl.path);
		expect(canResetTemplatePreviewInputs(h.plugin)).toBe(true);
		expect(h.plugin.previewInputStore.resolveCreatedForFenceLine(tpl.path, 3)).toEqual([]);
		expect(h.plugin.previewInputStore.resolveCreatedForFenceLine(tpl.path, 8)).toEqual([m1]);
		expect(h.plugin.previewInputStore.resolveCreatedForFenceLine(tpl.path, 15)).toEqual([
			m1,
			m2,
		]);

		// Rename inside ◊Rhizome/partials/ migrates snapshot
		const oldPath = tpl.path;
		tpl.path = '◊Rhizome/partials/Renamed.md';
		h.setActivePath(tpl.path);
		h.rawApp.vault.trigger('rename', tpl, oldPath);
		expect(h.plugin.previewInputStore.has(oldPath)).toBe(false);
		expect(h.plugin.previewInputStore.has('◊Rhizome/partials/Renamed.md')).toBe(true);

		// Keep open leaf -> layout-change preserves snapshot; close all leaves -> evicts snapshot
		h.openLeaves.push({ view: { file: tpl } });
		h.setActivePath(null);
		h.rawApp.workspace.trigger('layout-change');
		expect(h.plugin.previewInputStore.has(tpl.path)).toBe(true);

		h.openLeaves.length = 0;
		h.rawApp.workspace.trigger('layout-change');
		expect(h.plugin.previewInputStore.has(tpl.path)).toBe(false);

		// Changing rhizomeFolder prunes snapshots outside new folder
		h.plugin.previewInputStore.set(partial.path, {
			input: Object.freeze({ x: 1 }),
			stagedBlocks: [],
			finalCreated: [],
		});
		h.plugin.settings.rhizomeFolder = 'OtherRhizome';
		h.plugin.handleRhizomeFolderChanged();
		expect(h.plugin.previewInputStore.has(partial.path)).toBe(false);
	});

	it('flushes dirty editor buffer, collects @input + simulated @created with zero disk writes, seeds prior defaults on re-run, preserves snapshot on Escape, and resets cleanly', async () => {
		const h = await createPreviewHarness();
		let flushedBuffer = false;
		const tplSource = [
			'```rhizome',
			'{%- prompt "Scene Alpha" as title -%}',
			'{%- target ("Scenes/" | append: @input.title) -%}',
			'# {{ @input.title }}',
			'```',
			'',
			'```rhizome',
			'Created so far: {{ @created | map: file.basename | join: ", " }}',
			'```',
		].join('\n');

		// Start with stale disk content and flush updated buffer on view.save()
		const tplFile = h.putNote('◊Rhizome/templates/Multi.md', '```rhizome\nStale\n```');
		h.openLeaves.push({
			view: {
				file: tplFile,
				save: async () => {
					flushedBuffer = true;
					h.contents.set(tplFile.path, tplSource);
				},
			},
		});
		h.setActivePath(tplFile.path);

		// Mount live reactive preview for Block 2 (starting at line 7)
		const block2El = new MockElement('div');
		let unloads: Array<() => void> = [];
		const ctx2 = {
			sourcePath: tplFile.path,
			addChild: (child: { onload?: () => void; unload: () => void }) => {
				child.onload?.();
				unloads.push(() => child.unload());
			},
			getSectionInfo: () => ({ text: tplSource, lineStart: 6, lineEnd: 8 }),
		} as unknown as MarkdownPostProcessorContext;

		await processRhizomeCodeBlock(
			'Created so far: {{ @created | map: file.basename | join: ", " }} | Title: {{ @input.title | default: "NONE" }}',
			block2El as unknown as HTMLElement,
			ctx2,
			h.plugin,
		);
		expect(block2El.textContent).toContain('Created so far:  | Title: NONE');

		// Run CollectTemplateInputs #1
		const run1 = executeCollectTemplateInputs(h.plugin, tplFile);
		await vi.waitFor(() => expect(openedModals.at(-1)).toBeInstanceOf(PromptModal));
		const prompt1 = openedModals.at(-1) as MockModal;
		const input1 = prompt1.contentEl.querySelector('input')!;
		expect(input1.value).toBe('Scene Alpha');
		input1.value = 'Scene Beta';
		input1.dispatchEvent('keydown', {
			key: 'Enter',
			shiftKey: false,
			isComposing: false,
		});

		const res1 = await run1;
		expect(res1.ok).toBe(true);
		expect(flushedBuffer).toBe(true);
		expect(h.getVaultCreateCalls()).toBe(0);

		// Wait for reactive pane reset to re-render with collected @input and simulated @created
		await vi.waitFor(() =>
			expect(block2El.textContent).toContain(
				'Created so far: Scene Beta | Title: Scene Beta',
			),
		);

		// Re-run #2: seeds prior default ("Scene Beta") into fresh untouched map; pressing Escape preserves prior snapshot!
		const run2 = executeCollectTemplateInputs(h.plugin, tplFile);
		await vi.waitFor(() => expect(openedModals.length).toBeGreaterThanOrEqual(2));
		const prompt2 = openedModals.at(-1) as MockModal;
		const input2 = prompt2.contentEl.querySelector('input')!;
		expect(input2.value).toBe('Scene Beta');
		prompt2.close();
		const res2 = await run2;
		expect(res2.cancelled).toBe(true);
		expect(h.plugin.previewInputStore.get(tplFile.path)?.input).toEqual({
			title: 'Scene Beta',
		});

		// Reset template preview inputs clears snapshot and reverts reactive pane to NONE / empty @created
		expect(executeResetTemplatePreviewInputs(h.plugin, tplFile)).toBe(true);
		await vi.waitFor(() =>
			expect(block2El.textContent).toContain('Created so far:  | Title: NONE'),
		);

		// Also verify standalone vs from-pinned @created rule in attachTemplateTargetState
		const pinnedPreview = await renderRhizomeTemplate('{{ @created | size }}', {
			runQueries: async () => ({}),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: true,
				hostPinned: true,
				createdNotes: [toVaultQueryMatch(makeTestNote('Scenes/Scene Beta.md'))],
			},
		});
		expect(pinnedPreview.markdown.trim()).toBe('0');

		for (const u of unloads) u();
	});

	it('opens TemplateErrorModal on 2-block partial cardinality violations and Pass-1 loop errors, and handles interactive Create/Insert + Escape cancellation', async () => {
		const h = await createPreviewHarness();
		h.putNote('Cast/Ada.md', '# Ada', { frontmatter: { tags: ['cast'] } });

		// 1. 2-block partial fails CollectTemplateInputs with TemplateErrorModal
		const badPartial = h.putNote(
			'◊Rhizome/partials/TwoBlocks.md',
			'```rhizome\nA\n```\n\n```rhizome\nB\n```',
		);
		const badRes = await executeCollectTemplateInputs(h.plugin, badPartial);
		expect(badRes.ok).toBe(false);
		expect(openedModals.at(-1)).toBeInstanceOf(TemplateErrorModal);

		// 2. Pass-1 loop rejection in NewNoteFromTemplate opens TemplateErrorModal with zero modals & zero writes
		const loopTpl = h.putNote(
			'◊Rhizome/templates/LoopErr.md',
			'```rhizome\n{% for x in [1, 2] %}{% prompt "x" as bad %}{% endfor %}\n```',
		);
		openedModals.length = 0;
		const loopRes = await executeCreateNoteFromTemplate(h.plugin, loopTpl, null);
		expect(loopRes.ok).toBe(false);
		expect(openedModals).toHaveLength(1);
		expect(openedModals[0]).toBeInstanceOf(TemplateErrorModal);
		expect(h.getVaultCreateCalls()).toBe(0);

		// 3. Interactive NewNoteFromTemplate with touched-field skipping across blocks + Escape vs Submit
		const createTpl = h.putNote(
			'◊Rhizome/templates/CastScene.md',
			[
				'```rhizome',
				'{%- prompt "Episode 1" as ep -%}',
				'{%- suggest ["Ada", "Bob"] as lead -%}',
				'{%- prompt "Ignored Second Default" as ep -%}',
				'{%- target ("Episodes/" | append: @input.ep) -%}',
				'Lead: {{ @input.lead }}',
				'```',
			].join('\n'),
		);

		// Escape on SuggestModal cancels entire run with zero files created
		openedModals.length = 0;
		const cancelRun = executeCreateNoteFromTemplate(h.plugin, createTpl, null);
		await vi.waitFor(() => expect(openedModals.at(-1)).toBeInstanceOf(PromptModal));
		const cPrompt = openedModals.at(-1) as MockModal;
		cPrompt.contentEl.querySelector('input')!.dispatchEvent('keydown', {
			key: 'Enter',
			shiftKey: false,
			isComposing: false,
		});
		await vi.waitFor(() => expect(openedModals.at(-1)).toBeInstanceOf(SuggestSingleModal));
		openedModals.at(-1)?.close();
		const cancelledCreate = await cancelRun;
		expect(cancelledCreate.cancelled).toBe(true);
		expect(h.getVaultCreateCalls()).toBe(0);

		// Full submit creates note and skips 2nd compatible `ep` prompt!
		openedModals.length = 0;
		const okRun = executeCreateNoteFromTemplate(h.plugin, createTpl, null);
		await vi.waitFor(() => expect(openedModals.at(-1)).toBeInstanceOf(PromptModal));
		const okPrompt = openedModals.at(-1) as MockModal;
		const epInput = okPrompt.contentEl.querySelector('input')!;
		epInput.value = 'Pilot';
		epInput.dispatchEvent('keydown', {
			key: 'Enter',
			shiftKey: false,
			isComposing: false,
		});
		await vi.waitFor(() => expect(openedModals.at(-1)).toBeInstanceOf(SuggestSingleModal));
		const sugModal = openedModals.at(-1) as unknown as SuggestSingleModal<string>;
		const matches = sugModal.getSuggestions('Bob');
		sugModal.selectSuggestion(matches[0]!, {} as KeyboardEvent);

		const createdRes = await okRun;
		expect(createdRes.ok).toBe(true);
		// Exactly 2 modals opened (PromptModal + SuggestSingleModal; 2nd PromptModal skipped!)
		expect(openedModals).toHaveLength(2);
		expect(h.contents.get('Episodes/Pilot.md')?.trim()).toBe('Lead: Bob');

		// 4. InsertFromTemplate aborts with zero editor replacements or vault writes when cancelled on Escape
		openedModals.length = 0;
		const hostFile = h.putNote('Notes/InsertHost.md', '# Host\n');
		const mixedInsertTpl = h.putNote(
			'◊Rhizome/templates/EpisodeInsert.md',
			[
				'```rhizome closed',
				'{% prompt ep %}',
				'{% target ("Episodes/" | append: @input.ep) %}',
				'Created episode {{ @input.ep }}',
				'```',
				'',
				'```rhizome',
				'Inserted link: {{ @created[0] | wikilink }}',
				'```',
			].join('\n'),
		);
		let editorReplaced = false;
		const fakeEditor = {
			getCursor: () => ({ line: 0, ch: 0 }),
			replaceSelection: () => {
				editorReplaced = true;
			},
		} as unknown as Editor;
		const insertCancelRun = executeInsertFromTemplate(
			h.plugin,
			fakeEditor,
			hostFile,
			mixedInsertTpl,
		);
		await vi.waitFor(() => expect(openedModals.at(-1)).toBeInstanceOf(PromptModal));
		openedModals.at(-1)?.close();
		const insertCancelRes = await insertCancelRun;
		expect(insertCancelRes.cancelled).toBe(true);
		expect(editorReplaced).toBe(false);
		expect(h.contents.has('Episodes/Untitled.md')).toBe(false);
	});
});
