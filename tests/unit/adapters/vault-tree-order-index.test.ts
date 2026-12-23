import type { App, PluginManifest, TFile as ObsidianTFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { SCANNER_SCHEMA_VERSION } from '../../../src/adapters/body-scan-idb';
import { VaultTreeOrderIndex } from '../../../src/adapters/vault-tree-order-index';
import RhizomePlugin from '../../../src/main';
import type {
	TreeOrderChangeListener,
	TreeOrderPort,
	TreeOrderSnapshot,
} from '../../../src/ports/tree-order-port';
import { createFakeVaultAdapter } from '../../helpers/obsidian-fakes';
import { createMockApp, createMockManifest, TFile } from '../../support/mock-obsidian-app';

vi.mock('obsidian', async () => await import('../../support/mock-obsidian-app'));

function makeMarkdownFile(path: string, mtime = 1_700_000_000_000): ObsidianTFile {
	const file = new TFile();
	file.path = path;
	const slash = path.lastIndexOf('/');
	file.name = slash === -1 ? path : path.slice(slash + 1);
	file.basename = file.name.replace(/\.md$/i, '');
	file.extension = 'md';
	file.parent = slash === -1 ? { path: '' } : { path: path.slice(0, slash) };
	file.stat = { ctime: mtime, mtime, size: 64 };
	return file as unknown as ObsidianTFile;
}

class ControllableTreeOrderPort implements TreeOrderPort {
	public computeCalls = 0;
	private snapshot: TreeOrderSnapshot;
	private readonly listeners = new Set<TreeOrderChangeListener>();

	public constructor(initial: TreeOrderSnapshot) {
		this.snapshot = initial;
	}

	public isActive(): boolean {
		return this.snapshot.active;
	}

	public computeOrder(): TreeOrderSnapshot {
		this.computeCalls++;
		return this.snapshot;
	}

	public setSnapshot(next: TreeOrderSnapshot): void {
		this.snapshot = next;
		for (const l of [...this.listeners]) l();
	}

	public subscribe(listener: TreeOrderChangeListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	public dispose(): void {
		this.listeners.clear();
	}
}

describe('VaultTreeOrderIndex & Selective Tree-Order Invalidation', () => {
	it('bumps SCANNER_SCHEMA_VERSION to >= 8 for persisted ScannedExportedCodeblock.usesTreeOrder', () => {
		expect(SCANNER_SCHEMA_VERSION).toBeGreaterThanOrEqual(8);
	});

	it('coalesces rapid scheduleRecompute() calls onto a single microtask and emits 0 callbacks when orderDigest is unchanged', async () => {
		const port = new ControllableTreeOrderPort({
			active: true,
			providerId: 'notebook-navigator',
			ranks: new Map([
				['Book/A.md', 1],
				['Book/B.md', 2],
			]),
		});
		let changeEvents = 0;
		const index = new VaultTreeOrderIndex(port, {
			onOrderChanged: () => {
				changeEvents++;
			},
		});

		expect(index.reconcileNow()).toBe(true);
		expect(index.getRank('Book/A.md')).toBe(1);
		expect(index.getRank('Book/B.md')).toBe(2);
		expect(index.getRank('Missing.md')).toBeNull();
		expect(index.orderDigest).toMatch(/^[0-9a-f]{16}$/);
		const initialCalls = port.computeCalls;
		const initialEvents = changeEvents;

		// Burst 5 recomputes with identical order -> 1 microtask compute, 0 change events!
		for (let i = 0; i < 5; i++) index.scheduleRecompute();
		await index.flushAsync();
		expect(port.computeCalls).toBe(initialCalls + 1);
		expect(changeEvents).toBe(initialEvents);

		// Mutate order -> 1 change event and distinct digest
		const prevDigest = index.orderDigest;
		port.setSnapshot({
			active: true,
			providerId: 'notebook-navigator',
			ranks: new Map([
				['Book/B.md', 1],
				['Book/A.md', 2],
			]),
		});
		await index.flushAsync();
		expect(changeEvents).toBe(initialEvents + 1);
		expect(index.orderDigest).not.toBe(prevDigest);
		expect(index.getRank('Book/B.md')).toBe(1);
		expect(index.getRank('Book/A.md')).toBe(2);

		index.dispose();
	});

	it('invalidates only usesTreeOrder queries and @export/@import producers on tree reorder with 0 NormalizedDocumentCache mutations', async () => {
		const sceneA = makeMarkdownFile('Book/SceneA.md');
		const sceneB = makeMarkdownFile('Book/SceneB.md');
		const producerTree = makeMarkdownFile('Dash/TreeExport.md');
		const producerPlain = makeMarkdownFile('Dash/PlainExport.md');
		const files = [sceneA, sceneB, producerTree, producerPlain];

		const contentMap: Record<string, string> = {
			'Book/SceneA.md': '---\nsort_index: 1\ntags: [scene]\n---\nAlpha',
			'Book/SceneB.md': '---\nsort_index: 2\ntags: [scene]\n---\nBeta',
			'Dash/TreeExport.md':
				'```rhizome\n{% query q %} #scene and file.nnOrder == 1 {% endquery %}\n{% export query.q[0].file.basename as leader %}\n```',
			'Dash/PlainExport.md':
				'```rhizome\n{% query q %} #scene {% endquery %}\n{% export query.q.length as total %}\n```',
		};
		const fakeAdapter = createFakeVaultAdapter({
			...contentMap,
			'mock-config/types.json': JSON.stringify({ types: { sort_index: 'number' } }),
		});
		const fileCache = new Map<string, unknown>([
			['Book/SceneA.md', { frontmatter: { sort_index: 1, tags: ['scene'] } }],
			['Book/SceneB.md', { frontmatter: { sort_index: 2, tags: ['scene'] } }],
			['Dash/TreeExport.md', { frontmatter: {} }],
			['Dash/PlainExport.md', { frontmatter: {} }],
		]);

		let nnListener: (() => void) | undefined;
		const nnSettings: Record<string, unknown> = {
			manualSortPropertyKey: 'sort_index',
			defaultFolderSort: 'property-asc',
			defaultFolderSortPropertyKey: 'sort_index',
		};

		const rawApp = createMockApp({
			files: files as unknown as TFile[],
			markdownFiles: files as unknown as TFile[],
			fileCache,
		}) as App & {
			vault: { adapter: unknown; cachedRead: (f: ObsidianTFile) => Promise<string> };
			plugins?: unknown;
		};
		rawApp.vault.adapter = fakeAdapter.adapter;
		rawApp.vault.cachedRead = async (f: ObsidianTFile) => contentMap[f.path] ?? '';
		rawApp.plugins = {
			enabledPlugins: new Set(['notebook-navigator']),
			plugins: {
				'notebook-navigator': {
					settings: nnSettings,
					hasStartedWithSettings: true,
					registerSettingsUpdateListener: (_id: string, cb: () => void) => {
						nnListener = cb;
					},
					unregisterSettingsUpdateListener: () => {
						nnListener = undefined;
					},
				},
			},
		};

		const plugin = new RhizomePlugin(rawApp, createMockManifest() as PluginManifest);
		await plugin.onload();
		await plugin.waitForVaultReady();

		// Subscribe one tree-order query and one plain query on ActiveQueryRoster
		let treeSubUpdates = 0;
		let plainSubUpdates = 0;
		let latestTreeMatches: string[] = [];

		const initialTree = await plugin.query({ first: '#scene and file.nnOrder == 1' });
		expect(initialTree['first']?.map((m) => m.file.path)).toEqual(['Book/SceneA.md']);
		const unsubTree = plugin.activeQueryRoster.register(
			{ first: '#scene and file.nnOrder == 1' },
			undefined,
			initialTree,
			(res) => {
				treeSubUpdates++;
				latestTreeMatches = (res['first'] ?? []).map((m) => m.file.path);
			},
		);

		const initialPlain = await plugin.query({ all: '#scene' });
		const unsubPlain = plugin.activeQueryRoster.register(
			{ all: '#scene' },
			undefined,
			initialPlain,
			() => {
				plainSubUpdates++;
			},
		);

		await plugin.exportValueCache.ensureForImportSegments([['leader'], ['total']], Date.now());
		expect(
			plugin.exportValueCache.buildTemplateImportSnapshot().leaves.get('leader')?.value,
		).toBe('SceneA');
		expect(
			plugin.exportValueCache.buildTemplateImportSnapshot().leaves.get('total')?.value,
		).toBe(2);

		// Subscribe both a tree-order inline span and a plain inline span on SceneA
		let inlineTreeUpdates = 0;
		let inlinePlainUpdates = 0;
		const unsubInlineTree = plugin.inlineHostResolver.subscribe('Book/SceneA.md', {
			onChange: () => {
				inlineTreeUpdates++;
			},
			usesTreeOrder: true,
		});
		const unsubInlinePlain = plugin.inlineHostResolver.subscribe('Book/SceneA.md', {
			onChange: () => {
				inlinePlainUpdates++;
			},
			usesTreeOrder: false,
		});

		const docRevBeforeReorder = plugin.documentCache.mutationRevision;

		// Flip Book folder sort override in Notebook Navigator to title-desc WITHOUT touching any file!
		nnSettings['folderSortOverrides'] = { Book: 'title-desc' };
		nnListener?.();
		await plugin.treeOrderIndex.flushAsync();
		await plugin.activeQueryRoster.nudge(Date.now(), { onlyIfChanged: true });

		// Zero NormalizedDocumentCache mutations!
		expect(plugin.documentCache.mutationRevision).toBe(docRevBeforeReorder);
		// Tree-order subscriber received the updated #1 note (SceneB), while plain `#scene` subscriber was NOT updated!
		expect(treeSubUpdates).toBe(1);
		expect(latestTreeMatches).toEqual(['Book/SceneB.md']);
		expect(plainSubUpdates).toBe(0);
		// Only the tree-order inline subscriber fired; the plain inline subscriber received 0 updates!
		expect(inlineTreeUpdates).toBe(1);
		expect(inlinePlainUpdates).toBe(0);

		unsubInlineTree();
		unsubInlinePlain();

		// Tree-order @export (`leader`) was invalidated while plain @export (`total`) remained cached!
		const plainReevaluated = await plugin.exportValueCache.ensureForImportSegments(
			[['total']],
			Date.now(),
		);
		expect(plainReevaluated).toBe(false);
		const treeReevaluated = await plugin.exportValueCache.ensureForImportSegments(
			[['leader']],
			Date.now(),
		);
		expect(treeReevaluated).toBe(true);
		expect(
			plugin.exportValueCache.buildTemplateImportSnapshot().leaves.get('leader')?.value,
		).toBe('SceneB');

		unsubTree();
		unsubPlain();
		plugin.unload();
	});
});
