import type { App, PluginManifest, TFile as ObsidianTFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import RhizomePlugin from '../../src/main';
import { createFakeVaultAdapter } from '../helpers/obsidian-fakes';
import { createMockApp, createMockManifest, TFile } from '../support/mock-obsidian-app';

vi.mock('obsidian', async () => await import('../support/mock-obsidian-app'));

function makeMarkdownFile(path: string, mtime = 1_700_000_000_000): ObsidianTFile {
	const file = new TFile();
	file.path = path;
	const slash = path.lastIndexOf('/');
	file.name = slash === -1 ? path : path.slice(slash + 1);
	file.basename = file.name.replace(/\.md$/i, '');
	file.extension = 'md';
	file.parent = slash === -1 ? null : { path: path.slice(0, slash) };
	file.stat = { ctime: mtime, mtime, size: 32 };
	return file as unknown as ObsidianTFile;
}

describe('VaultIndexCoordinator', () => {
	it('pre-hydrates VaultPropertyTypeStore before transitioning markVaultReady()', async () => {
		let resolveStatGate!: () => void;
		const statGate = new Promise<void>((r) => {
			resolveStatGate = r;
		});
		const fakeAdapter = createFakeVaultAdapter({
			'mock-config/types.json': JSON.stringify({ types: { due: 'date' } }),
		});
		const origStat = fakeAdapter.adapter.stat.bind(fakeAdapter.adapter);
		fakeAdapter.adapter.stat = async (p: string) => {
			await statGate;
			return origStat(p);
		};

		let layoutReadyCb: (() => void) | null = null;
		const rawApp = createMockApp() as App & {
			vault: { adapter: unknown };
			workspace: { onLayoutReady: (cb: () => void) => void };
		};
		rawApp.vault.adapter = fakeAdapter.adapter;
		rawApp.workspace.onLayoutReady = (cb: () => void) => {
			layoutReadyCb = cb;
		};

		const plugin = new RhizomePlugin(rawApp, createMockManifest() as PluginManifest);
		await plugin.onload();

		expect(plugin.indexCoordinator.isReady).toBe(false);
		expect(plugin.documentCache.isReady).toBe(false);
		expect(plugin.propertyTypeStore.isHydrated).toBe(false);

		// Trigger onLayoutReady while types.json stat is still gated
		layoutReadyCb!();
		const readyPromise = plugin.waitForVaultReady();
		await Promise.resolve();
		expect(plugin.indexCoordinator.isReady).toBe(false);
		expect(plugin.documentCache.isReady).toBe(false);

		// Release stat gate -> VaultPropertyTypeStore finishes hydrating BEFORE ready transitions true
		resolveStatGate();
		await readyPromise;

		expect(plugin.propertyTypeStore.isHydrated).toBe(true);
		expect({ ...plugin.propertyTypeStore.getRegistry() }).toEqual({ due: 'date' });
		expect(plugin.indexCoordinator.isReady).toBe(true);
		expect(plugin.documentCache.isReady).toBe(true);
		plugin.unload();
	});

	it('enforces canonical isIndexExcluded(path) and symmetric changed/deleted/rename/resolve routing', async () => {
		const noteEligible = makeMarkdownFile('Notes/Eligible.md');
		const noteExcludedFolder = makeMarkdownFile('Sandbox/Ignored.md');
		const noteOptOut = makeMarkdownFile('Notes/OptOut.md');
		const noteRhizome = makeMarkdownFile('Rhizome/logs/2026.md');

		const fileCache = new Map<string, unknown>([
			['Notes/Eligible.md', { frontmatter: { status: 'open' } }],
			['Sandbox/Ignored.md', { frontmatter: { status: 'open' } }],
			['Notes/OptOut.md', { frontmatter: { '◊Rhizome': { '001': 'Do not index' } } }],
			['Rhizome/logs/2026.md', { frontmatter: {} }],
		]);
		const fakeAdapter = createFakeVaultAdapter({
			'mock-config/types.json': JSON.stringify({ types: { score: 'number' } }),
		});
		const files = [noteEligible, noteExcludedFolder, noteOptOut, noteRhizome];
		const rawApp = createMockApp({
			files: files as unknown as TFile[],
			markdownFiles: files as unknown as TFile[],
			fileCache,
		}) as App & {
			vault: { adapter: unknown; trigger: (e: string, ...a: unknown[]) => void };
			metadataCache: { trigger: (e: string, ...a: unknown[]) => void };
			workspace: { trigger: (e: string, ...a: unknown[]) => void };
		};
		rawApp.vault.adapter = fakeAdapter.adapter;

		const plugin = new RhizomePlugin(rawApp, createMockManifest() as PluginManifest);
		await plugin.onload();
		await plugin.waitForVaultReady();
		plugin.settings.excludedFolders = ['Sandbox'];

		// 1. Canonical isIndexExcluded predicate (false iff QueryEligibleNote)
		expect(plugin.indexCoordinator.isIndexExcluded('Notes/Eligible.md')).toBe(false);
		expect(plugin.indexCoordinator.isIndexExcluded('Sandbox/Ignored.md')).toBe(true);
		expect(plugin.indexCoordinator.isIndexExcluded('Notes/OptOut.md')).toBe(true);
		expect(plugin.indexCoordinator.isIndexExcluded('Rhizome/logs/2026.md')).toBe(true);
		expect(plugin.indexCoordinator.isIndexExcluded('mock-config/plugins/x.md')).toBe(true);

		// 2. Untracked excluded notes are ignored symmetrically across changed, deleted, rename, and resolve
		const notifyMetaSpy = vi.spyOn(plugin.inlineHostResolver, 'notifyMetadataChanged');
		const notifyLinksSpy = vi.spyOn(plugin.inlineHostResolver, 'notifyLinksResolved');
		const notifyRefreshSpy = vi.spyOn(plugin.activeQueryRoster, 'notifyRefreshScheduled');

		rawApp.metadataCache.trigger('changed', noteExcludedFolder, 'body', { frontmatter: {} });
		rawApp.metadataCache.trigger(
			'changed',
			noteOptOut,
			'body',
			fileCache.get('Notes/OptOut.md'),
		);
		rawApp.metadataCache.trigger('deleted', noteExcludedFolder, { frontmatter: {} });
		rawApp.metadataCache.trigger('resolve', noteExcludedFolder);
		const renamedStillExcluded = makeMarkdownFile('Sandbox/RenamedIgnored.md');
		rawApp.vault.trigger('rename', renamedStillExcluded, 'Sandbox/Ignored.md');

		expect(notifyMetaSpy).not.toHaveBeenCalled();
		expect(notifyLinksSpy).not.toHaveBeenCalled();
		expect(notifyRefreshSpy).not.toHaveBeenCalled();

		// 3. Tracked excluded note (active inline host subscriber) DOES receive changed + resolve (bypassing fast-reject!)
		const unsubInline = plugin.inlineHostResolver.subscribe('Sandbox/Ignored.md', {
			onChange: () => {},
		});
		// Build backlinkIndex so backlinkIndex.isBuilt === true during resolve fast-reject check
		plugin.backlinkIndex.reconcile();
		expect(plugin.backlinkIndex.isBuilt).toBe(true);

		rawApp.metadataCache.trigger('changed', noteExcludedFolder, 'updated', { frontmatter: {} });
		expect(notifyMetaSpy).toHaveBeenCalledWith('Sandbox/Ignored.md');
		expect(notifyRefreshSpy).toHaveBeenCalledTimes(1);

		rawApp.metadataCache.trigger('resolve', noteExcludedFolder);
		expect(notifyLinksSpy).toHaveBeenCalledTimes(1);
		expect(notifyRefreshSpy).toHaveBeenCalledTimes(2);
		unsubInline();

		// 3b. Diagnostic log segments under `<rhizomeFolder>/logs/` never trigger query refresh feedback loops even when an active extraHash subscriber exists:
		const extraSubSpy = vi
			.spyOn(plugin.activeQueryRoster, 'hasExtraHashSubscriber')
			.mockReturnValue(true);
		notifyRefreshSpy.mockClear();
		rawApp.metadataCache.trigger('changed', noteRhizome, '| log |', { frontmatter: {} });
		rawApp.metadataCache.trigger('deleted', noteRhizome, { frontmatter: {} });
		rawApp.metadataCache.trigger('resolve', noteRhizome);
		expect(notifyRefreshSpy).not.toHaveBeenCalled();
		extraSubSpy.mockRestore();

		// 4. Eligible-to-eligible rename, demotion to excluded folder, and deletion evict documentCache immediately
		await plugin.query({ all: '.status == "open"' });
		expect(plugin.documentCache.get('Notes/Eligible.md')).toBeDefined();
		const renamedEligible = makeMarkdownFile('Notes/RenamedEligible.md');
		fileCache.set('Notes/RenamedEligible.md', { frontmatter: { status: 'open' } });
		files[0] = renamedEligible;
		rawApp.vault.trigger('rename', renamedEligible, 'Notes/Eligible.md');
		expect(plugin.documentCache.get('Notes/Eligible.md')).toBeUndefined();

		await plugin.query({ all: '.status == "open"' });
		expect(plugin.documentCache.get('Notes/RenamedEligible.md')).toBeDefined();
		rawApp.metadataCache.trigger('deleted', renamedEligible, {
			frontmatter: { status: 'open' },
		});
		expect(plugin.documentCache.get('Notes/RenamedEligible.md')).toBeUndefined();

		files[0] = noteEligible;
		await plugin.query({ all: '.status == "open"' });
		expect(plugin.documentCache.get('Notes/Eligible.md')).toBeDefined();
		const movedToSandbox = makeMarkdownFile('Sandbox/Demoted.md');
		fileCache.set('Sandbox/Demoted.md', { frontmatter: { status: 'open' } });
		rawApp.vault.trigger('rename', movedToSandbox, 'Notes/Eligible.md');
		expect(plugin.documentCache.get('Notes/Eligible.md')).toBeUndefined();
		expect(plugin.documentCache.get('Sandbox/Demoted.md')).toBeUndefined();

		// 5. Window focus and active-leaf-change schedule debounced propertyTypeStore.ensureFresh()
		vi.useFakeTimers();
		try {
			const resetSpy = vi.spyOn(plugin.activeQueryRoster, 'resetAll');
			fakeAdapter.setFile(
				'mock-config/types.json',
				JSON.stringify({ types: { score: 'text' } }),
			);
			const focusEntry = (
				plugin as unknown as { domEvents: Array<{ type: string; callback: () => void }> }
			).domEvents.find((d) => d.type === 'focus');
			expect(focusEntry).toBeDefined();
			focusEntry!.callback();
			await vi.advanceTimersByTimeAsync(550);
			expect({ ...plugin.propertyTypeStore.getRegistry() }).toEqual({ score: 'text' });
			expect(resetSpy).toHaveBeenCalledTimes(1);

			fakeAdapter.setFile(
				'mock-config/types.json',
				JSON.stringify({ types: { score: 'number' } }),
			);
			rawApp.workspace.trigger('active-leaf-change', null);
			await vi.advanceTimersByTimeAsync(550);
			expect({ ...plugin.propertyTypeStore.getRegistry() }).toEqual({ score: 'number' });
			expect(resetSpy).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
			plugin.unload();
		}
	});
});
