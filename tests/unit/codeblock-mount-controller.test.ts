import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb';
import type {
	App,
	MarkdownPostProcessorContext,
	PluginManifest,
	TFile as ObsidianTFile,
} from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { processRhizomeCodeBlock } from '../../src/adapters/rhizome-codeblock';
import { RenderSentinelIdbStore } from '../../src/adapters/render-sentinel-idb';
import {
	computeCodeBlockSentinelHash,
	RenderSentinelStore,
} from '../../src/adapters/render-sentinel-store';
import RhizomePlugin from '../../src/main';
import {
	createFakeHostElement,
	createFakeTFile,
	createFakeVaultAdapter,
} from '../helpers/obsidian-fakes';
import type { MockElement } from '../support/mock-dom';
import {
	createMockApp,
	createMockManifest,
	type MarkdownRenderChild,
	MarkdownRenderer,
} from '../support/mock-obsidian-app';

function flushAsyncCycles(ms = 25): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

async function createControllerHarness() {
	const files: ObsidianTFile[] = [
		createFakeTFile('Notes/Host.md'),
		createFakeTFile('Notes/Item.md'),
	];
	const fileCache = new Map<string, Record<string, unknown>>([
		['Notes/Host.md', {}],
		['Notes/Item.md', { tags: [{ tag: '#item', position: {} }] }],
	]);
	const contents = new Map<string, string>([
		['Notes/Host.md', '# Host'],
		['Notes/Item.md', '# Item #item'],
	]);
	const adapterCtrl = createFakeVaultAdapter({
		'Notes/Host.md': '# Host',
		'Notes/Item.md': '# Item #item',
	});

	const app = createMockApp({ files, markdownFiles: files, fileCache }) as App;
	Object.assign(app.vault, {
		adapter: adapterCtrl.adapter,
		cachedRead: async (f: ObsidianTFile) => contents.get(f.path) ?? '',
		getFileByPath: (p: string) => files.find((f) => f.path === p) ?? null,
	});

	const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
	await plugin.onload();

	vi.spyOn(MarkdownRenderer, 'render').mockImplementation(async (_app, md, targetEl) => {
		(targetEl as MockElement).createDiv({ cls: 'rendered-md', text: md });
	});

	const putVaultNote = (path: string, body: string, cache: Record<string, unknown> = {}) => {
		let found = files.find((f) => f.path === path);
		if (!found) {
			found = createFakeTFile(path);
			files.push(found);
		}
		contents.set(path, body);
		fileCache.set(path, cache);
		adapterCtrl.setFile(path, body);
		return found;
	};

	const makeCtx = (sourcePath = 'Notes/Host.md') => {
		const children: MarkdownRenderChild[] = [];
		const ctx = {
			sourcePath,
			addChild: (c: MarkdownRenderChild) => children.push(c),
			getSectionInfo: () => null,
		} as unknown as MarkdownPostProcessorContext;
		return { ctx, children };
	};

	return { app, plugin, putVaultNote, makeCtx };
}

describe('CodeBlockMountController shared lifecycle invariants', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('quarantines both flavors on crashed sentinels and recovers cleanly on Retry (including pre-populated rhizome-sample DOM)', async () => {
		const { app, plugin, makeCtx } = await createControllerHarness();
		const idbStore = new RenderSentinelIdbStore(
			'rhizome-sentinels-ctrl-test',
			new FakeIDBFactory(),
		);
		const source = '{% query q %}#item{% endquery %}Count={{ query.q.size }}';

		// 1. Mount rhizome-sample normally first so domView caches previewMarkdown + explainMarkdown
		const sampleEl = createFakeHostElement();
		const { ctx: sampleCtx } = makeCtx('Notes/Host.md');
		await processRhizomeCodeBlock(source, sampleEl, sampleCtx, plugin, 'rhizome-sample');
		expect(sampleEl.querySelector('.rhizome-sample-workbench')).not.toBeNull();
		expect(sampleEl.querySelector('.rhizome-sample-explain-stack')).not.toBeNull();
		expect(sampleEl.textContent).toContain('Count=1');

		// 2. Seed orphaned running sentinels for BOTH flavors and reset open mounts into quarantine
		const rhizomeHash = computeCodeBlockSentinelHash(
			'Notes/Host.md',
			source,
			new Map(),
			'rhizome',
		);
		const sampleHash = computeCodeBlockSentinelHash(
			'Notes/Host.md',
			source,
			new Map(),
			'rhizome-sample',
		);
		for (const hash of [rhizomeHash, sampleHash]) {
			await idbStore.put({
				hash,
				status: 'running',
				runId: 'crashed-session',
				records: 18_000,
				outputChars: 900_000,
				outputLines: 14_000,
				lastOkDurationMs: null,
				lastOkChars: null,
				lastOkLines: null,
				updatedAt: 1_000,
			});
		}
		plugin.renderSentinelStore = new RenderSentinelStore(app, plugin.loggerAdapter, {
			idbStore,
			runId: 'active-session',
		});
		await plugin.renderSentinelStore.hydrate();

		const rhizomeEl = createFakeHostElement();
		const { ctx: rhizomeCtx } = makeCtx('Notes/Host.md');
		await processRhizomeCodeBlock(source, rhizomeEl, rhizomeCtx, plugin, 'rhizome');
		plugin.activeQueryRoster.resetAll();
		await flushAsyncCycles();

		// Both elements now display the quarantine callout + Retry button (workbench DOM cleared)
		expect(rhizomeEl.textContent).toContain('Render paused after a previous crash');
		expect(sampleEl.textContent).toContain('Render paused after a previous crash');
		expect(sampleEl.querySelector('.rhizome-sample-workbench')).toBeNull();

		// 3. Click Retry on both flavors -> promotes to probation, renders live output, clears probation
		const rhizomeRetry = (rhizomeEl as unknown as MockElement).querySelector('button.mod-cta')!;
		const sampleRetry = (sampleEl as unknown as MockElement).querySelector('button.mod-cta')!;
		expect(rhizomeRetry.dispatchEvent('click').propagationStopped).toBe(true);
		expect(sampleRetry.dispatchEvent('click').propagationStopped).toBe(true);
		await flushAsyncCycles();

		expect(rhizomeEl.textContent).toContain('Count=1');
		expect(sampleEl.textContent).toContain('Count=1');
		expect(sampleEl.querySelector('.rhizome-sample-workbench')).not.toBeNull();
		expect(sampleEl.querySelector('.rhizome-sample-explain-stack')).not.toBeNull();
		expect(plugin.renderSentinelStore.getRecord(rhizomeHash)).toBeUndefined();
		expect(plugin.renderSentinelStore.getRecord(sampleHash)).toBeUndefined();
	});

	it('recovers from fatal Pass-1 syntax diagnostics on template change and evicts old sourcePath cache on rename across both flavors', async () => {
		const { plugin, putVaultNote, makeCtx } = await createControllerHarness();
		putVaultNote('◊Rhizome/partials/card.md', '```rhizome\n{% if unclosed %}\n```');
		const source = '{% render "card" %}';

		const rhizomeEl = createFakeHostElement();
		const sampleEl = createFakeHostElement();
		await processRhizomeCodeBlock(
			source,
			rhizomeEl,
			makeCtx('Notes/Host.md').ctx,
			plugin,
			'rhizome',
		);
		await processRhizomeCodeBlock(
			source,
			sampleEl,
			makeCtx('Notes/Host.md').ctx,
			plugin,
			'rhizome-sample',
		);

		expect(rhizomeEl.textContent).toContain('TEMPLATE_SYNTAX_ERROR');
		expect(sampleEl.textContent).toContain('Sample preview unavailable');
		expect(plugin.activeQueryRoster.size).toBe(2);

		// Fix the partial syntax error and reset roster -> both flavors recover
		putVaultNote('◊Rhizome/partials/card.md', '```rhizome\nRecoveredCard={{ 2 + 3 }}\n```');
		plugin.activeQueryRoster.resetAll();
		await flushAsyncCycles();

		expect(rhizomeEl.textContent).toContain('RecoveredCard=5');
		expect(sampleEl.textContent).toContain('RecoveredCard=5');

		// Verify cache entries exist before rename, then rename host note -> old path evicted
		const folderCfg = {
			rhizomeFolder: plugin.settings.rhizomeFolder,
			configDir: plugin.app.vault.configDir,
		};
		expect(
			plugin.codeBlockRenderCache.getRemountHit(
				'Notes/Host.md',
				source,
				0,
				folderCfg,
				plugin.activeQueryRoster.templateRevision,
				plugin.activeQueryRoster.stateRevision,
				'rhizome',
			),
		).toBeDefined();
		expect(
			plugin.codeBlockRenderCache.getRemountHit(
				'Notes/Host.md',
				source,
				0,
				folderCfg,
				plugin.activeQueryRoster.templateRevision,
				plugin.activeQueryRoster.stateRevision,
				'rhizome-sample',
			),
		).toBeDefined();

		plugin.activeQueryRoster.handleFileRename('Notes/Host.md', 'Notes/Renamed.md');
		expect(
			plugin.codeBlockRenderCache.getRemountHit(
				'Notes/Host.md',
				source,
				0,
				folderCfg,
				plugin.activeQueryRoster.templateRevision,
				plugin.activeQueryRoster.stateRevision,
				'rhizome',
			),
		).toBeUndefined();
		expect(
			plugin.codeBlockRenderCache.getRemountHit(
				'Notes/Host.md',
				source,
				0,
				folderCfg,
				plugin.activeQueryRoster.templateRevision,
				plugin.activeQueryRoster.stateRevision,
				'rhizome-sample',
			),
		).toBeUndefined();
	});

	it('serves remount cache hits without re-running plugin.query and disposes roster entries on unload symmetrically', async () => {
		const { plugin, makeCtx } = await createControllerHarness();
		const source = '{% query q %}#item{% endquery %}Items={{ query.q.size }}';
		const querySpy = vi.spyOn(plugin, 'query');

		const r1 = makeCtx('Notes/Host.md');
		const s1 = makeCtx('Notes/Host.md');
		await processRhizomeCodeBlock(source, createFakeHostElement(), r1.ctx, plugin, 'rhizome');
		await processRhizomeCodeBlock(
			source,
			createFakeHostElement(),
			s1.ctx,
			plugin,
			'rhizome-sample',
		);
		expect(querySpy).toHaveBeenCalledTimes(2);
		expect(plugin.activeQueryRoster.size).toBe(2);

		// Unloading both outer MarkdownRenderChild instances cleans up both roster entries
		r1.children[0]!.unload();
		s1.children[0]!.unload();
		expect(plugin.activeQueryRoster.size).toBe(0);

		// Remounting at the same stateRevision hits CodeBlockRenderCache with 0 new plugin.query calls
		querySpy.mockClear();
		const remountRhizomeEl = createFakeHostElement();
		const remountSampleEl = createFakeHostElement();
		const r2 = makeCtx('Notes/Host.md');
		const s2 = makeCtx('Notes/Host.md');
		await processRhizomeCodeBlock(source, remountRhizomeEl, r2.ctx, plugin, 'rhizome');
		await processRhizomeCodeBlock(source, remountSampleEl, s2.ctx, plugin, 'rhizome-sample');

		expect(querySpy).not.toHaveBeenCalled();
		expect(remountRhizomeEl.textContent).toContain('Items=1');
		expect(remountSampleEl.textContent).toContain('Items=1');
		expect(plugin.activeQueryRoster.size).toBe(2);

		r2.children[0]!.unload();
		s2.children[0]!.unload();
		expect(plugin.activeQueryRoster.size).toBe(0);
	});

	it('mounts standalone previews inside partials/ and layouts/ with simulated newNote context (and honors explicit from "<path>" pins)', async () => {
		const { plugin, putVaultNote, makeCtx } = await createControllerHarness();
		putVaultNote(
			'◊Rhizome/partials/preview-card.md',
			'```rhizome\ntrigger={{ @trigger }}|self={{ this.file.basename }}|tpl={{ @template.file.basename }}\n```',
		);
		putVaultNote(
			'◊Rhizome/layouts/preview-layout.md',
			'```rhizome-sample\nlayoutTrigger={{ @trigger }}|self={{ this.file.basename }}|tpl={{ @template.file.basename }}\n```',
		);

		const partialEl = createFakeHostElement();
		await processRhizomeCodeBlock(
			'{% target "Out/SimulatedTarget" %}trigger={{ @trigger }}|self={{ this.file.basename }}|tpl={{ @template.file.basename }}',
			partialEl,
			makeCtx('◊Rhizome/partials/preview-card.md').ctx,
			plugin,
			'rhizome',
		);
		expect(partialEl.textContent).toContain(
			'trigger=newNote|self=SimulatedTarget|tpl=preview-card',
		);

		const layoutSampleEl = createFakeHostElement();
		await processRhizomeCodeBlock(
			'layoutTrigger={{ @trigger }}|self={{ this.file.basename }}|tpl={{ @template.file.basename }}',
			layoutSampleEl,
			makeCtx('◊Rhizome/layouts/preview-layout.md').ctx,
			plugin,
			'rhizome-sample',
		);
		expect(layoutSampleEl.textContent).toContain(
			'layoutTrigger=newNote|self=untitled|tpl=preview-layout',
		);

		// Explicit from "Notes/Host.md" on the opening fence resolves against Host.md instead of simulated newNote
		const pinnedEl = createFakeHostElement();
		const pinnedCtx = {
			sourcePath: '◊Rhizome/partials/preview-card.md',
			addChild: () => {},
			getSectionInfo: () => ({
				text: '```rhizome from "Notes/Host.md"\nself={{ this.file.basename }}\n```',
				lineStart: 0,
				lineEnd: 2,
			}),
		} as unknown as MarkdownPostProcessorContext;
		await processRhizomeCodeBlock(
			'self={{ this.file.basename }}|trigger={{ @trigger }}',
			pinnedEl,
			pinnedCtx,
			plugin,
			'rhizome',
		);
		expect(pinnedEl.textContent).toContain('self=Host|trigger=dynamicCodeblock');
	});
});
