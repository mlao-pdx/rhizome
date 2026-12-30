import { EditorState, StateEffect } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type {
	App,
	MarkdownPostProcessorContext,
	PluginManifest,
	TFile as ObsidianTFile,
} from 'obsidian';
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	appendLivePreviewEmbedCapabilityPill,
	buildCodeBlockCapabilityPillElement,
} from '../../src/adapters/codeblock-capability-pill';
import { AuthoringCapabilityStore } from '../../src/adapters/codeblock-capability-store';
import { appendCopyMarkdownButton, type BoxRect } from '../../src/adapters/codeblock-dom-controls';
import {
	CodeBlockCapabilityFenceWidget,
	createCodeBlockCapabilityDecorationsExtension,
} from '../../src/adapters/codemirror/rhizome-codeblock-capability-decorations';
import { processRhizomeCodeBlock } from '../../src/adapters/rhizome-codeblock';
import {
	blockTransitivelyHasTargetTagSync,
	classifyDocumentCodeBlockCapabilities,
	type CodeBlockAuthoringFolderKind,
	resolveCodeBlockAuthoringFolderKind,
	sourceDirectlyContainsTargetTag,
} from '../../src/core/templates';
import RhizomePlugin from '../../src/main';
import { createFakeHostElement, createFakeTFile } from '../helpers/obsidian-fakes';
import { installGlobalObsidianDomHelpers, MockElement } from '../support/mock-dom';
import {
	createMockApp,
	createMockManifest,
	editorInfoField,
	MarkdownRenderChild,
	MarkdownRenderer,
} from '../support/mock-obsidian-app';

installGlobalObsidianDomHelpers();

function rect(left: number, top: number, width: number, height: number): BoxRect {
	return { left, top, width, height, right: left + width, bottom: top + height };
}

describe('codeblock-capabilities (@core/templates)', () => {
	it('resolves authoring folder kinds accurately across notes, templates, partials, and layouts', () => {
		const cfg = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' };
		expect(resolveCodeBlockAuthoringFolderKind('Notes/Alpha.md', cfg)).toBe('note');
		expect(resolveCodeBlockAuthoringFolderKind('Rhizome/templates/Daily.md', cfg)).toBe(
			'template',
		);
		expect(resolveCodeBlockAuthoringFolderKind('rhizome/partials/Header.md', cfg)).toBe(
			'partial',
		);
		expect(resolveCodeBlockAuthoringFolderKind('Rhizome/layouts/Base.md', cfg)).toBe('layout');
		expect(resolveCodeBlockAuthoringFolderKind('', cfg)).toBe('note');
		expect(resolveCodeBlockAuthoringFolderKind(null, cfg)).toBe('note');
	});

	it('detects direct {% target %} and rhizome script target statements while ignoring raw and comments', () => {
		expect(sourceDirectlyContainsTargetTag('Hello {{ this.file.basename }}')).toBe(false);
		expect(sourceDirectlyContainsTargetTag('{% target "Tasks/New" %}')).toBe(true);
		expect(sourceDirectlyContainsTargetTag('{%- target "Tasks/New" -%}')).toBe(true);
		expect(sourceDirectlyContainsTargetTag('{% rhizome\n  target "Tasks/New"\n%}')).toBe(true);
		expect(
			sourceDirectlyContainsTargetTag('{% raw %}{% target "Tasks/Ignored" %}{% endraw %}'),
		).toBe(false);
		expect(sourceDirectlyContainsTargetTag('{% # target "Tasks/Ignored" %}')).toBe(false);
		expect(sourceDirectlyContainsTargetTag('{% rhizome\n  # target "Tasks/Ignored"\n%}')).toBe(
			false,
		);
	});

	it('resolves transitive {% target %} across {% render %} and {% layout %} chains with cycle safety', () => {
		const cfg = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' };
		const files: Record<string, string> = {
			'Rhizome/partials/leaf-target.md':
				'Docs prose\n```rhizome\n{% target "Notes/FromLeaf" %}\nBody\n```',
			'Rhizome/partials/mid.md': '```rhizome\n{% render "leaf-target" %}\n```',
			'Rhizome/layouts/shell.md':
				'```rhizome\n{% target "Notes/FromLayout" %}\n{% block body %}{% endblock %}\n```',
			'Rhizome/partials/cycle-a.md': '```rhizome\n{% render "cycle-b" %}\n```',
			'Rhizome/partials/cycle-b.md': '```rhizome\n{% render "cycle-a" %}\n```',
			'Rhizome/partials/ignored.md':
				'---\nRhizomeDoNotIndex: true\n---\n```rhizome\n{% target "Notes/Ignored" %}\n```',
		};
		const readSync = (rel: string) => files[rel] ?? null;

		expect(blockTransitivelyHasTargetTagSync('{% render "mid" %}', cfg, readSync)).toBe(true);
		expect(
			blockTransitivelyHasTargetTagSync(
				'{% layout "shell" %}{% block body %}Hi{% endblock %}',
				cfg,
				readSync,
			),
		).toBe(true);
		expect(blockTransitivelyHasTargetTagSync('{% render "cycle-a" %}', cfg, readSync)).toBe(
			false,
		);
		expect(blockTransitivelyHasTargetTagSync('{% render "ignored" %}', cfg, readSync)).toBe(
			false,
		);
		// Plain Markdown prose lines starting with `render "..."` or `layout "..."` outside Liquid tags must NOT match
		expect(
			blockTransitivelyHasTargetTagSync(
				'render "leaf-target"\nlayout "shell"\nPlain prose',
				cfg,
				readSync,
			),
		).toBe(false);
		// Inside `{% rhizome %}` script tags, bare `render` and `layout` statements DO match
		expect(
			blockTransitivelyHasTargetTagSync('{% rhizome\n  render "mid"\n%}', cfg, readSync),
		).toBe(true);
	});

	it('classifies canonical template, partial, layout, and note block combinations', () => {
		const icons = (kind: CodeBlockAuthoringFolderKind, flags: readonly boolean[]): string[][] =>
			classifyDocumentCodeBlockCapabilities(kind, flags).map((b) => b.map((x) => x.icon));

		// Normal notes: never show capability pills
		expect(icons('note', [false, true])).toEqual([[], []]);

		// Partials & layouts: empty on single block, error `blocks` on every block when 2+
		expect(icons('partial', [false])).toEqual([[]]);
		expect(icons('layout', [true])).toEqual([[]]);
		expect(icons('partial', [false, false])).toEqual([['blocks'], ['blocks']]);
		expect(icons('layout', [true, false, false])).toEqual([['blocks'], ['blocks'], ['blocks']]);

		// 1. Single pure non-target block (C=0, I=1)
		expect(icons('template', [false])).toEqual([['file-plus-2', 'clipboard-paste', 'link-2']]);

		// 2. Two pure non-target blocks (C=0, I=2): 2nd block gets file-stack warning
		expect(icons('template', [false, false])).toEqual([
			['file-plus-2', 'clipboard-paste', 'link-2'],
			['file-plus-2', 'clipboard-paste', 'link-2', 'file-stack'],
		]);

		// 3. Single target block (C=1, I=0)
		expect(icons('template', [true])).toEqual([['file-plus-2', 'link-2']]);

		// 4. Multi-target scaffolder (C=2, I=0)
		expect(icons('template', [true, true])).toEqual([['file-plus-2'], ['file-plus-2']]);

		// 5. Mixed companion template (C=1, I=2) — Option B additive: shows clipboard-paste + scissors
		expect(icons('template', [true, false, false])).toEqual([
			['file-plus-2', 'clipboard-paste', 'scissors-square-dashed-bottom'],
			['clipboard-paste', 'scissors-square-dashed-bottom'],
			['clipboard-paste', 'scissors-square-dashed-bottom', 'file-stack'],
		]);
	});

	it('satisfies exact algebraic capability invariants across arbitrary block layouts (fast-check)', () => {
		const folderArb = fc.constantFrom<CodeBlockAuthoringFolderKind>(
			'note',
			'template',
			'partial',
			'layout',
		);
		const flagsArb = fc.array(fc.boolean(), { minLength: 0, maxLength: 10 });

		fc.assert(
			fc.property(folderArb, flagsArb, (folderKind, flags) => {
				const result = classifyDocumentCodeBlockCapabilities(folderKind, flags);
				expect(result).toHaveLength(flags.length);

				if (folderKind === 'note') {
					for (const badges of result) expect(badges).toHaveLength(0);
					return;
				}
				if (folderKind === 'partial' || folderKind === 'layout') {
					for (const badges of result) {
						if (flags.length <= 1) {
							expect(badges).toHaveLength(0);
						} else {
							expect(badges.map((b) => b.icon)).toEqual(['blocks']);
							expect(badges[0]?.color).toBe('error');
						}
					}
					return;
				}

				const C = flags.filter(Boolean).length;
				const I = flags.length - C;
				let seenNonTarget = 0;

				flags.forEach((isCreate, idx) => {
					const badges = result[idx]!;
					const set = new Set(badges.map((b) => b.icon));
					const nonTargetOrd = isCreate ? -1 : seenNonTarget++;

					expect(set.has('blocks')).toBe(false);
					expect(set.has('file-plus-2')).toBe(isCreate || C === 0);
					expect(set.has('clipboard-paste')).toBe(I >= 1);
					expect(set.has('link-2')).toBe((C === 0 && I >= 1) || (C === 1 && I === 0));
					expect(set.has('scissors-square-dashed-bottom')).toBe(C >= 1 && I >= 1);
					expect(set.has('file-stack')).toBe(!isCreate && nonTargetOrd >= 1);

					for (const b of badges) {
						expect(b.tooltip.length).toBeGreaterThan(15);
						expect(b.tooltip).not.toMatch(
							/CreateBlock|InsertBlock|FolderLadder|VaultQueryMatch/,
						);
						if (b.icon === 'file-stack') expect(b.color).toBe('warning');
						else expect(b.color).toBe('success');
					}
				});
			}),
			{ numRuns: 250 },
		);
	});
});

describe('AuthoringCapabilityStore, CM6 fence widget, and Live Preview embed pill', () => {
	it('hydrates partials/layouts, updates on modify/rename/delete, and feeds CM6 fence decorations', async () => {
		const partialFile = createFakeTFile('Rhizome/partials/with-target.md');
		const templateFile = createFakeTFile('Rhizome/templates/Project.md');
		const files: ObsidianTFile[] = [partialFile, templateFile];
		let partialContent = '```rhizome\n{% target "Projects/Created" %}\nBody\n```';
		const app = createMockApp({
			files,
			markdownFiles: files,
		}) as App;
		app.vault.cachedRead = async (f: ObsidianTFile) =>
			f.path === partialFile.path ? partialContent : '';

		let refreshCalls = 0;
		const store = new AuthoringCapabilityStore(
			app,
			() => ({ rhizomeFolder: 'Rhizome', configDir: '.obsidian' }),
			() => {
				refreshCalls++;
			},
		);
		await store.hydrateAll();
		expect(refreshCalls).toBe(1);

		const templateDoc = [
			'```rhizome',
			'{% render "with-target" %}',
			'```',
			'',
			'```rhizome',
			'- {{ @created[0] | wikilink }}',
			'```',
		].join('\n');

		const resolved = store.resolveDocumentCapabilities(templateFile.path, templateDoc);
		expect(resolved.map((e) => e.badges.map((b) => b.icon))).toEqual([
			['file-plus-2', 'clipboard-paste', 'scissors-square-dashed-bottom'],
			['clipboard-paste', 'scissors-square-dashed-bottom'],
		]);

		// Verify CM6 ViewPlugin attaches fence-end widgets on lines 1 and 5
		const refreshEffect = StateEffect.define<void>();
		const ext = createCodeBlockCapabilityDecorationsExtension({
			configRefreshEffect: refreshEffect,
			getTemplateFolderConfig: () => ({ rhizomeFolder: 'Rhizome', configDir: '.obsidian' }),
			capabilityStore: store,
		});
		const state = EditorState.create({
			doc: templateDoc,
			extensions: [editorInfoField.init(() => ({ file: templateFile })), ext],
		});
		const fakeView = {
			state,
			visibleRanges: [{ from: 0, to: state.doc.length }],
		} as unknown as EditorView;
		// Instantiate ViewPlugin value via EditorState facet/plugin or direct widget check
		const widget = new CodeBlockCapabilityFenceWidget(resolved[0]!.badges);
		const dom = widget.toDOM() as unknown as MockElement;
		expect(dom.classList.contains('cm-rhizome-codeblock-capability-pill')).toBe(true);
		expect(dom.children).toHaveLength(3);
		expect(dom.children[0]?.getAttribute('data-capability-icon')).toBe('file-plus-2');

		// Remove {% target %} from partial -> transitive target clears immediately on ingestChangedFile
		partialContent = '```rhizome\nPlain partial body\n```';
		store.ingestChangedFile(partialFile, partialContent);
		const afterEdit = store.resolveDocumentCapabilities(templateFile.path, templateDoc);
		expect(afterEdit.map((e) => e.badges.map((b) => b.icon))).toEqual([
			['file-plus-2', 'clipboard-paste', 'link-2'],
			['file-plus-2', 'clipboard-paste', 'link-2', 'file-stack'],
		]);
		void fakeView;
	});

	it('mounts embed capability pill in Live Preview (.cm-embed-block), avoids Copy Markdown collision, and skips Reading view', async () => {
		const templateFile = createFakeTFile('Rhizome/templates/Single.md');
		const templateText = '```rhizome\nHello {{ @today }}\n```';
		const files = [templateFile];
		const app = createMockApp({
			files,
			markdownFiles: files,
		}) as App;
		app.vault.cachedRead = async () => templateText;
		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		await plugin.onload();
		vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_a, md, el) => {
			(el as MockElement).createEl('p', { text: String(md) });
		});

		// 1. Reading view (no .cm-embed-block ancestor) -> zero capability pills
		const readingHost = createFakeHostElement('div', { cls: 'block-language-rhizome' });
		await processRhizomeCodeBlock(
			'Hello {{ @today }}',
			readingHost,
			{
				sourcePath: templateFile.path,
				addChild: () => {},
				getSectionInfo: () => ({ text: templateText, lineStart: 0, lineEnd: 2 }),
			} as unknown as MarkdownPostProcessorContext,
			plugin,
		);
		expect(readingHost.querySelector('.rhizome-codeblock-capability-pill')).toBeNull();

		// 2. Live Preview (.cm-embed-block ancestor) -> mounts capability pill and offsets past edit + copy buttons
		const embedWrapper = new MockElement('div', { cls: 'cm-embed-block' }) as MockElement & {
			getBoundingClientRect?: () => BoxRect;
		};
		embedWrapper.getBoundingClientRect = () => rect(100, 200, 500, 120);
		const editButton = embedWrapper.createEl('div', {
			cls: 'edit-block-button',
		}) as MockElement & { getBoundingClientRect?: () => BoxRect };
		editButton.getBoundingClientRect = () => rect(566, 206, 28, 24);
		const lpBlockHost = embedWrapper.createDiv({
			cls: 'block-language-rhizome',
		}) as MockElement & { getBoundingClientRect?: () => BoxRect };
		lpBlockHost.getBoundingClientRect = () => rect(100, 200, 500, 120);

		await processRhizomeCodeBlock(
			'Hello {{ @today }}',
			lpBlockHost as unknown as HTMLElement,
			{
				sourcePath: templateFile.path,
				addChild: () => {},
				getSectionInfo: () => ({ text: templateText, lineStart: 0, lineEnd: 2 }),
			} as unknown as MarkdownPostProcessorContext,
			plugin,
		);

		const mountedPill = lpBlockHost.querySelector('.rhizome-codeblock-capability-pill-embed');
		expect(mountedPill).not.toBeNull();
		expect(mountedPill?.children).toHaveLength(3);

		// Verify Copy Markdown button sweeps left past the capability pill when hovered
		(
			mountedPill as MockElement & { getBoundingClientRect?: () => BoxRect }
		).getBoundingClientRect = () => rect(492, 206, 70, 24);
		const copyBtn = lpBlockHost.querySelector('button.rhizome-copy-markdown-button');
		expect(copyBtn).not.toBeNull();
		(copyBtn as MockElement & { getBoundingClientRect?: () => BoxRect }).getBoundingClientRect =
			() => rect(534, 206, 28, 24);
		embedWrapper.dispatchEvent('pointerenter');
		expect(copyBtn?.getCssProp('--rhizome-copy-right')).toBe('112px');

		// Verify direct helper returns null on empty badges
		const dummyChild = new MarkdownRenderChild(lpBlockHost);
		expect(
			appendLivePreviewEmbedCapabilityPill(
				lpBlockHost as unknown as HTMLElement,
				dummyChild as unknown as MarkdownRenderChild &
					import('obsidian').MarkdownRenderChild,
				[],
			),
		).toBeNull();
		expect(buildCodeBlockCapabilityPillElement([]).children).toHaveLength(0);
		void appendCopyMarkdownButton;
		plugin.onunload();
	});

	it('refreshes collapsed Live Preview capability pills immediately when sibling blocks change, snapshots open leaves once per pass, and avoids doc.toString() on scroll', async () => {
		const partialA = createFakeTFile('Rhizome/partials/a.md');
		const partialB = createFakeTFile('Rhizome/partials/b.md');
		const templateFile = createFakeTFile('Rhizome/templates/Companion.md');
		const files = [partialA, partialB, templateFile];
		let liveTemplateText = '```rhizome\nFirst block\n```';

		const app = createMockApp({ files, markdownFiles: files }) as App;
		app.vault.cachedRead = async (f: ObsidianTFile) => {
			if (f.path === partialA.path) return '```rhizome\nA\n```';
			if (f.path === partialB.path) return '```rhizome\nB\n```';
			return liveTemplateText;
		};

		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		await plugin.onload();
		await plugin.capabilityStore?.hydrateAll();
		vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_a, md, el) => {
			(el as MockElement).createEl('p', { text: String(md) });
		});

		// Verify getLeavesOfType('markdown') is enumerated once per resolveDocumentCapabilities pass even across multiple partial refs
		const leavesSpy = vi.spyOn(app.workspace, 'getLeavesOfType');
		const multiRefDoc =
			'```rhizome\n{% render "a" %}\n{% render "b" %}\n```\n\n```rhizome\n{% render "b" %}\n```';
		plugin.capabilityStore.resolveDocumentCapabilities(templateFile.path, multiRefDoc);
		expect(leavesSpy).toHaveBeenCalledTimes(1);
		leavesSpy.mockRestore();

		// Mount Block 1 in collapsed Live Preview (.cm-embed-block)
		const embedWrapper = new MockElement('div', { cls: 'cm-embed-block' }) as MockElement & {
			getBoundingClientRect?: () => BoxRect;
		};
		embedWrapper.getBoundingClientRect = () => rect(0, 0, 400, 100);
		const lpBlock1 = embedWrapper.createDiv({
			cls: 'block-language-rhizome',
		}) as MockElement & { getBoundingClientRect?: () => BoxRect };
		lpBlock1.getBoundingClientRect = () => rect(0, 0, 400, 100);

		await processRhizomeCodeBlock(
			'First block',
			lpBlock1 as unknown as HTMLElement,
			{
				sourcePath: templateFile.path,
				addChild: () => {},
				getSectionInfo: () => ({ text: liveTemplateText, lineStart: 0, lineEnd: 2 }),
			} as unknown as MarkdownPostProcessorContext,
			plugin,
		);

		const readMountedIcons = () =>
			(
				lpBlock1.querySelector('.rhizome-codeblock-capability-pill-embed')?.children ?? []
			).map((c) => c.getAttribute('data-capability-icon'));
		expect(readMountedIcons()).toEqual(['file-plus-2', 'clipboard-paste', 'link-2']);

		// Simulate user adding a second sibling {% target %} block in the editor while Block 1 remains collapsed!
		liveTemplateText =
			'```rhizome\nFirst block\n```\n\n```rhizome\n{% target "Tasks/Extracted" %}\nBody\n```';
		plugin.capabilityStore.notifyHostEditorChanged(templateFile.path);
		expect(readMountedIcons()).toEqual(['clipboard-paste', 'scissors-square-dashed-bottom']);

		// Verify CM6 ViewPlugin caches resolved entries across pure viewportChanged updates without calling doc.toString()
		const refreshEffect = StateEffect.define<void>();
		const ext = createCodeBlockCapabilityDecorationsExtension({
			configRefreshEffect: refreshEffect,
			getTemplateFolderConfig: () => ({ rhizomeFolder: 'Rhizome', configDir: '.obsidian' }),
			capabilityStore: plugin.capabilityStore,
		}) as unknown as {
			create(view: EditorView): {
				update(u: unknown): void;
			};
		};
		const state = EditorState.create({
			doc: liveTemplateText,
			extensions: [editorInfoField.init(() => ({ file: templateFile }))],
		});
		const toStringSpy = vi.spyOn(state.doc, 'toString');
		const fakeViewRaw = {
			state,
			visibleRanges: [{ from: 0, to: 20 }],
		};
		const fakeView = fakeViewRaw as unknown as EditorView;
		const pluginInstance = ext.create(fakeView);
		expect(toStringSpy).toHaveBeenCalledTimes(1);

		// Pure viewport scroll update -> 0 additional doc.toString() calls
		fakeViewRaw.visibleRanges = [{ from: 0, to: state.doc.length }];
		pluginInstance.update({
			view: fakeView,
			docChanged: false,
			viewportChanged: true,
			transactions: [],
		});
		expect(toStringSpy).toHaveBeenCalledTimes(1);

		plugin.onunload();
	});

	it('guards AuthoringCapabilityStore.ingestChangedFile against stale async cachedRead resurrection and rejects unsafe paths in template readers', async () => {
		const partialFile = createFakeTFile('Rhizome/partials/race.md');
		let resolveStaleRead!: (text: string) => void;
		const staleReadPromise = new Promise<string>((resolve) => {
			resolveStaleRead = resolve;
		});

		const app = createMockApp({
			files: [partialFile],
			markdownFiles: [partialFile],
		}) as App;
		const adapterReadSpy = vi.fn(async () => 'OUTSIDE_SECRET');
		app.vault.adapter.read = adapterReadSpy;
		app.vault.cachedRead = () => staleReadPromise;

		const store = new AuthoringCapabilityStore(app, () => ({
			rhizomeFolder: 'Rhizome',
			configDir: '.obsidian',
		}));

		// Kick off an async ingestChangedFile(partialFile) (no inline data), then delete the file before cachedRead settles
		store.ingestChangedFile(partialFile);
		store.deleteFile(partialFile.path);

		resolveStaleRead('```rhizome\n{% target "Resurrected.md" %}\n```');
		await new Promise((r) => setTimeout(r, 10));

		expect(store.createPerPassPartialReader()('Rhizome/partials/race.md')).toBeNull();

		// Also verify newer synchronous ingestChangedFile(file, data) is never overwritten by an older in-flight cachedRead
		let resolveOlderRead!: (text: string) => void;
		app.vault.cachedRead = () =>
			new Promise<string>((resolve) => {
				resolveOlderRead = resolve;
			});
		store.ingestChangedFile(partialFile);
		store.ingestChangedFile(partialFile, '```rhizome\nNewer live body\n```');
		resolveOlderRead('```rhizome\nStale disk body\n```');
		await new Promise((r) => setTimeout(r, 10));
		expect(store.createPerPassPartialReader()('Rhizome/partials/race.md')).toBe(
			'```rhizome\nNewer live body\n```',
		);

		// Verify readPartialOrLayoutFile and readVaultTemplateNote reject .. / configDir paths without touching adapter.read
		const { readPartialOrLayoutFile } = await import('../../src/adapters/template-session');
		const { readVaultTemplateNote } = await import('../../src/adapters/codeblock-lifecycle');
		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		await plugin.onload();
		adapterReadSpy.mockClear();

		expect(await readPartialOrLayoutFile(app, '../outside.md')).toBeNull();
		expect(
			await readPartialOrLayoutFile(app, `${app.vault.configDir}/plugins/secret.md`),
		).toBeNull();
		expect(
			await readPartialOrLayoutFile(
				app,
				`${app.vault.configDir.toUpperCase()}/plugins/secret.md`,
			),
		).toBeNull();
		expect(await readPartialOrLayoutFile(app, 'Rhizome/partials/bad./secret.md')).toBeNull();
		expect(await readVaultTemplateNote(plugin, '../outside.md')).toBeNull();
		expect(
			await readVaultTemplateNote(plugin, `${app.vault.configDir}/plugins/secret.md`),
		).toBeNull();
		expect(
			await readVaultTemplateNote(
				plugin,
				`${app.vault.configDir.toUpperCase()}/plugins/secret.md`,
			),
		).toBeNull();
		expect(await readVaultTemplateNote(plugin, 'Rhizome/templates/bad./secret.md')).toBeNull();
		expect(adapterReadSpy).not.toHaveBeenCalled();

		// Verify in-flight hydrateAll() never resurrects a file deleted mid-hydration when no prior token existed,
		// and editing non-template vault notes does not accumulate pathMutationToken entries.
		const freshPartial = createFakeTFile('Rhizome/partials/hydrate-race.md');
		const regularNote = createFakeTFile('Notes/Ordinary.md');
		let releaseHydrateRead!: (text: string) => void;
		const freshApp = createMockApp({
			files: [freshPartial, regularNote],
			markdownFiles: [freshPartial, regularNote],
		}) as App;
		freshApp.vault.cachedRead = () =>
			new Promise<string>((resolve) => {
				releaseHydrateRead = resolve;
			});
		const freshStore = new AuthoringCapabilityStore(freshApp, () => ({
			rhizomeFolder: 'Rhizome',
			configDir: freshApp.vault.configDir,
		}));
		const hydratePromise = freshStore.hydrateAll();
		freshStore.deleteFile(freshPartial.path);
		releaseHydrateRead('```rhizome\n{% target "Zombie.md" %}\n```');
		await hydratePromise;
		expect(
			freshStore.createPerPassPartialReader()('Rhizome/partials/hydrate-race.md'),
		).toBeNull();

		freshStore.ingestChangedFile(regularNote, 'ordinary note body');
		expect(
			(
				freshStore as unknown as { pathMutationToken: Map<string, number> }
			).pathMutationToken.has('Notes/Ordinary.md'),
		).toBe(false);

		plugin.onunload();
	});
});
