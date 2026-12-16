import type {
	App,
	PluginManifest,
	SettingDefinitionGroup,
	SettingDefinitionPage,
	SettingDefinitionRender,
	SettingGroup,
	TFile as ObsidianTFile,
} from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { resolveTemplateFolderLadder } from '../../src/adapters/template-folder-ladder';
import { initEngineConfig } from '../../src/core/search';
import {
	buildQueryExplainCallouts,
	parseRhizomeTemplatePass1,
	type QuerySampleMetrics,
} from '../../src/core/templates';
import RhizomePlugin from '../../src/main';
import type { RhizomeSettings, RhizomeSettingTab } from '../../src/settings';
import type { VaultFolderSuggest } from '../../src/ui/excluded-folders-setting';
import { MockElement } from '../support/mock-dom';
import {
	createdInputSuggests,
	createdSettings,
	createMockApp,
	createMockManifest,
	Setting,
	TFile,
	TFolder,
} from '../support/mock-obsidian-app';

function makeFile(path: string, mtime = 1_700_000_000_000, size = 120): ObsidianTFile {
	const slash = path.lastIndexOf('/');
	const name = slash === -1 ? path : path.slice(slash + 1);
	const dot = name.lastIndexOf('.');
	const f = new TFile();
	f.path = path;
	f.name = name;
	f.basename = dot === -1 ? name : name.slice(0, dot);
	f.extension = dot === -1 ? '' : name.slice(dot + 1);
	f.parent = { path: slash === -1 ? '' : path.slice(0, slash) };
	f.stat = { ctime: 1_700_000_000_000, mtime, size };
	return f as unknown as ObsidianTFile;
}

function makeFolder(path: string): TFolder {
	const slash = path.lastIndexOf('/');
	const folder = new TFolder();
	folder.path = path;
	folder.name = slash === -1 ? path : path.slice(slash + 1);
	return folder;
}

describe('Chunk 0.1 — excludedFolders settings UI, indexing planes, and live eviction', () => {
	it('renders Excluded folders above Rebuild index and Diagnostics, filters VaultFolderSuggest, validates inline, and persists add/remove', async () => {
		createdSettings.length = 0;
		createdInputSuggests.length = 0;

		const folders = [
			makeFolder('/'),
			makeFolder('Notes'),
			makeFolder('Documentation'),
			makeFolder('Documentation/Guides'),
			makeFolder('Archive/2025'),
			makeFolder('.hidden'),
			makeFolder('mock-config'),
			makeFolder('mock-config/plugins'),
		];
		const app = createMockApp({ folders }) as App;
		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		const savedSnapshots: RhizomeSettings[] = [];
		plugin.saveData = async (data: unknown) => {
			savedSnapshots.push((data as { settings: RhizomeSettings }).settings);
		};
		await plugin.onload();

		const settingTab = (plugin as unknown as { settingTabs: RhizomeSettingTab[] })
			.settingTabs[0]!;
		const updateSpy = vi.spyOn(settingTab, 'update');
		const changedSpy = vi.spyOn(plugin, 'handleExcludedFoldersChanged');

		const defs0 = settingTab.getSettingDefinitions();
		const indexing0 = defs0[2] as SettingDefinitionGroup<keyof RhizomeSettings>;
		expect(indexing0.heading).toBe('Indexing');
		expect(indexing0.items?.map((item) => item.name)).toEqual([
			'Excluded folders',
			'Rebuild index',
		]);
		const last0 = defs0.at(-1) as SettingDefinitionPage<keyof RhizomeSettings>;
		expect(last0.type).toBe('page');
		expect(last0.name).toBe('Diagnostics');

		// Render the primary Excluded folders row
		const addRowDef = indexing0.items![0] as SettingDefinitionRender;
		const addSetting = new Setting({});
		const cleanup = addRowDef.render(addSetting as never, {} as SettingGroup);

		expect(addSetting.texts).toHaveLength(1);
		expect(addSetting.buttons[0]?.buttonText).toBe('Add');
		const textComp = addSetting.texts[0]!;
		expect(textComp.placeholder).toBe('e.g. Documentation or Archive/2025');

		const suggest = createdInputSuggests.at(-1) as VaultFolderSuggest;
		expect(suggest.getSuggestions('')).toEqual([
			'Archive/2025',
			'Documentation',
			'Documentation/Guides',
			'Notes',
		]);
		expect(suggest.getSuggestions('doc')).toEqual(['Documentation', 'Documentation/Guides']);

		// Selecting a suggestion populates the input and closes the popover
		suggest.open();
		expect((suggest as unknown as { isOpen: boolean }).isOpen).toBe(true);
		const renderedEl = new MockElement('div') as unknown as HTMLElement;
		suggest.renderSuggestion('Documentation', renderedEl);
		expect(renderedEl.textContent).toBe('Documentation');
		suggest.selectSuggestion('Documentation', {} as MouseEvent);
		expect(textComp.getValue()).toBe('Documentation');
		expect((suggest as unknown as { isOpen: boolean }).isOpen).toBe(false);

		// Invalid inputs show an inline error element under settingEl and do not persist
		for (const bad of ['', ' / ', '../escape', '.hidden', 'mock-config']) {
			textComp.setValue(bad);
			await addSetting.buttons[0]!.clickHandler?.({} as MouseEvent);
			const errEl = addSetting.settingEl.querySelector('.rhizome-setting-validation-error');
			expect(errEl).not.toBeNull();
			expect((errEl?.textContent ?? '').length).toBeGreaterThan(0);
			expect(addSetting.settingEl.classList.contains('is-invalid')).toBe(true);
			expect(savedSnapshots).toHaveLength(0);
		}

		// Editing the input clears the inline validation error
		textComp.setValue('Test');
		textComp.onChanged();
		expect(addSetting.settingEl.querySelector('.rhizome-setting-validation-error')).toBeNull();
		expect(addSetting.settingEl.classList.contains('is-invalid')).toBe(false);

		// IME composition Enter does NOT submit
		const imeDispatch = textComp.inputEl.dispatchEvent('keydown', {
			key: 'Enter',
			isComposing: true,
		});
		expect(imeDispatch.defaultPrevented).toBe(false);
		expect(plugin.settings.excludedFolders).toEqual([]);

		// Non-composing Enter submits non-existent sandbox folder prefix 'Test'
		textComp.setValue('  \\Test/branch-0/  ');
		const enterDispatch = textComp.inputEl.dispatchEvent('keydown', {
			key: 'Enter',
			isComposing: false,
		});
		expect(enterDispatch.defaultPrevented).toBe(true);
		await vi.waitFor(() => {
			expect(plugin.settings.excludedFolders).toEqual(['Test/branch-0']);
			expect(updateSpy).toHaveBeenCalledTimes(1);
			expect(changedSpy).toHaveBeenCalledTimes(1);
		});
		expect(textComp.getValue()).toBe('');

		// Add existing folder 'Documentation' via Add button (sorted naturally before 'Test/branch-0')
		textComp.setValue('Documentation');
		await addSetting.buttons[0]!.clickHandler?.({} as MouseEvent);
		expect(plugin.settings.excludedFolders).toEqual(['Documentation', 'Test/branch-0']);
		expect(suggest.getSuggestions('doc')).toEqual(['Documentation/Guides']);

		// Re-adding an already-present folder clears the input without calling onChange/handleExcludedFoldersChanged
		textComp.setValue('  /Documentation/ ');
		await addSetting.buttons[0]!.clickHandler?.({} as MouseEvent);
		expect(textComp.getValue()).toBe('');
		expect(changedSpy).toHaveBeenCalledTimes(2);

		// Dynamic per-folder rows have searchable: false and sit above Rebuild index and Diagnostics
		const defsAfterAdd = settingTab.getSettingDefinitions();
		const indexingAfterAdd = defsAfterAdd[2] as SettingDefinitionGroup<keyof RhizomeSettings>;
		expect(indexingAfterAdd.items?.map((item) => item.name)).toEqual([
			'Excluded folders',
			'Documentation',
			'Test/branch-0',
			'Rebuild index',
		]);
		const folderRowDef = indexingAfterAdd.items![2] as SettingDefinitionRender;
		expect(folderRowDef.searchable).toBe(false);
		expect((defsAfterAdd.at(-1) as SettingDefinitionPage<keyof RhizomeSettings>).name).toBe(
			'Diagnostics',
		);

		// Clicking the trash-2 extra button removes 'Test/branch-0'
		const folderRowSetting = new Setting({});
		folderRowDef.render(folderRowSetting as never, {} as SettingGroup);
		expect(folderRowSetting.extraButtons[0]?.icon).toBe('trash-2');
		expect(folderRowSetting.extraButtons[0]?.tooltip).toBe('Remove Test/branch-0');
		await folderRowSetting.extraButtons[0]!.clickHandler?.();
		expect(plugin.settings.excludedFolders).toEqual(['Documentation']);
		expect(savedSnapshots.at(-1)?.excludedFolders).toEqual(['Documentation']);

		if (typeof cleanup === 'function') {
			cleanup();
		}

		// Minimal app without vault.getAllFolders falls back safely to []
		const minimalApp = createMockApp() as App;
		const minimalPlugin = new RhizomePlugin(minimalApp, createMockManifest() as PluginManifest);
		await minimalPlugin.onload();
		const minimalTab = (minimalPlugin as unknown as { settingTabs: RhizomeSettingTab[] })
			.settingTabs[0]!;
		const minimalIndexing = minimalTab.getSettingDefinitions()[2] as SettingDefinitionGroup<
			keyof RhizomeSettings
		>;
		const minimalSetting = new Setting({});
		(minimalIndexing.items![0] as SettingDefinitionRender).render(
			minimalSetting as never,
			{} as SettingGroup,
		);
		const minimalSuggest = createdInputSuggests.at(-1) as VaultFolderSuggest;
		expect(minimalSuggest.getSuggestions('anything')).toEqual([]);
	});

	it('evicts and reconciles all four indexing planes live on setControlValue("excludedFolders", ...) without rebuildIndex()', async () => {
		const noteKeep = makeFile('Notes/Alpha.md', 1_700_000_000_000, 90);
		const noteDoc = makeFile('Documentation/Spec.md', 1_700_000_000_000, 110);
		const files = [noteKeep, noteDoc];
		const contents = new Map<string, string>([
			['Notes/Alpha.md', '[stage:: live]\n- [ ] Alpha task\nshared token neural'],
			['Documentation/Spec.md', '[stage:: internal]\n- [ ] Spec task\nshared token neural'],
		]);
		const fileCaches = new Map<string, Record<string, unknown>>([
			['Notes/Alpha.md', { tags: [{ tag: '#item', position: {} }] }],
			[
				'Documentation/Spec.md',
				{
					tags: [{ tag: '#item', position: {} }],
					links: [
						{ link: 'Notes/Alpha.md', original: '[[Notes/Alpha.md]]', position: {} },
					],
				},
			],
		]);
		const resolvedLinks: Record<string, Record<string, number>> = {
			'Documentation/Spec.md': { 'Notes/Alpha.md': 1 },
		};

		const app = createMockApp({
			files,
			markdownFiles: files,
			fileCache: fileCaches,
			resolvedLinks,
		}) as App & {
			vault: { cachedRead: (f: ObsidianTFile) => Promise<string> };
		};
		app.vault.cachedRead = async (f: ObsidianTFile) => contents.get(f.path) ?? '';

		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		await plugin.onload();
		await vi.waitFor(() => {
			expect(plugin.bodyScanCache.getEntry('Documentation/Spec.md')).toBeDefined();
			expect(plugin.bodyScanCache.getEntry('Notes/Alpha.md')).toBeDefined();
		});
		const settingTab = (plugin as unknown as { settingTabs: RhizomeSettingTab[] })
			.settingTabs[0]!;
		const rebuildSpy = vi.spyOn(plugin, 'rebuildIndex');

		let inlineNotifications = 0;
		const unsubDocHost = plugin.inlineHostResolver.subscribe('Documentation/Spec.md', {
			onChange: () => {
				inlineNotifications++;
			},
		});
		let resetCount = 0;

		// Initial state: Documentation is NOT excluded -> both notes indexed across all 4 planes
		const initialRes = await plugin.query(
			{
				tagged: '#item',
				inlineStage: '.stage == "internal"',
				prose: 'search("neural")',
			},
			{
				timeZone: 'UTC',
				referenceTimeMs: 1_700_000_000_000,
				onReset: () => {
					resetCount++;
				},
			},
		);
		expect(initialRes['tagged']?.map((m) => m.file.path).sort()).toEqual([
			'Documentation/Spec.md',
			'Notes/Alpha.md',
		]);
		expect(initialRes['inlineStage']?.map((m) => m.file.path)).toEqual([
			'Documentation/Spec.md',
		]);
		expect(initialRes['prose']?.map((m) => m.file.path).sort()).toEqual([
			'Documentation/Spec.md',
			'Notes/Alpha.md',
		]);
		const alphaInitial = initialRes['tagged']?.find((m) => m.file.path === 'Notes/Alpha.md');
		expect(alphaInitial?.backlinks.map((b) => b.path)).toEqual(['Documentation/Spec.md']);
		expect(plugin.documentCache.get('Documentation/Spec.md')).toBeDefined();
		expect(
			plugin.inlineHostResolver.resolveSync('Documentation/Spec.md').hostMatch,
		).not.toBeNull();

		// Exclude 'Documentation' live via setControlValue
		await settingTab.setControlValue('excludedFolders', ['Documentation']);
		expect(rebuildSpy).not.toHaveBeenCalled();
		expect(resetCount).toBeGreaterThanOrEqual(1);
		expect(inlineNotifications).toBeGreaterThanOrEqual(1);

		// Plane 1 & DocumentCache: Documentation/Spec.md evicted synchronously
		expect(plugin.documentCache.get('Documentation/Spec.md')).toBeUndefined();
		expect(plugin.bodyScanCache.getEntry('Documentation/Spec.md')).toBeUndefined();

		// Plane 4 (InlineHostResolver): resolveSync returns hostMatch: null for excluded host; Alpha loses backlink from Documentation
		expect(plugin.inlineHostResolver.resolveSync('Documentation/Spec.md').hostMatch).toBeNull();
		expect(
			plugin.inlineHostResolver.resolveSync('Notes/Alpha.md').hostMatch?.backlinks,
		).toEqual([]);

		// Planes 1, 2 (ProseIndex), & 3 (BacklinkIndex) in plugin.query()
		const afterExclude = await plugin.query(
			{
				tagged: '#item',
				inlineStage: '.stage == "internal"',
				prose: 'search("neural")',
			},
			{ timeZone: 'UTC', referenceTimeMs: 1_700_000_000_000 },
		);
		expect(afterExclude['tagged']?.map((m) => m.file.path)).toEqual(['Notes/Alpha.md']);
		expect(afterExclude['inlineStage']).toEqual([]);
		expect(afterExclude['prose']?.map((m) => m.file.path)).toEqual(['Notes/Alpha.md']);
		expect(afterExclude['tagged']?.[0]?.backlinks).toEqual([]);

		// Un-exclude 'Documentation' live via setControlValue -> scans inline properties, tasks, prose, & backlinks
		const notificationsBeforeUnexclude = inlineNotifications;
		await settingTab.setControlValue('excludedFolders', []);
		expect(rebuildSpy).not.toHaveBeenCalled();
		expect(inlineNotifications).toBeGreaterThan(notificationsBeforeUnexclude);

		const restoredHost =
			plugin.inlineHostResolver.resolveSync('Documentation/Spec.md').hostMatch;
		expect(restoredHost).not.toBeNull();
		expect(restoredHost?.properties['stage']).toBe('internal');
		expect(restoredHost?.tasks).toHaveLength(1);
		expect(
			plugin.inlineHostResolver
				.resolveSync('Notes/Alpha.md')
				.hostMatch?.backlinks.map((b) => b.path),
		).toEqual(['Documentation/Spec.md']);

		const afterUnexclude = await plugin.query(
			{
				tagged: '#item',
				inlineStage: '.stage == "internal"',
				prose: 'search("neural")',
			},
			{ timeZone: 'UTC', referenceTimeMs: 1_700_000_000_000 },
		);
		expect(afterUnexclude['tagged']?.map((m) => m.file.path).sort()).toEqual([
			'Documentation/Spec.md',
			'Notes/Alpha.md',
		]);
		expect(afterUnexclude['inlineStage']?.map((m) => m.file.path)).toEqual([
			'Documentation/Spec.md',
		]);
		expect(afterUnexclude['prose']?.map((m) => m.file.path).sort()).toEqual([
			'Documentation/Spec.md',
			'Notes/Alpha.md',
		]);
		expect(
			afterUnexclude['tagged']
				?.find((m) => m.file.path === 'Notes/Alpha.md')
				?.backlinks.map((b) => b.path),
		).toEqual(['Documentation/Spec.md']);

		// Multi-batch (>25 notes) un-exclusion coalesces post-reconciliation resets instead of resetting per batch
		for (let i = 0; i < 30; i++) {
			const batchPath = `Batch/Note-${i}.md`;
			files.push(makeFile(batchPath, 1_700_000_000_000, 64));
			contents.set(batchPath, `[idx:: ${i}]`);
			fileCaches.set(batchPath, {});
		}
		await settingTab.setControlValue('excludedFolders', ['Batch']);
		const resetAllSpy = vi.spyOn(plugin.activeQueryRoster, 'resetAll');
		const notifyRebuiltSpy = vi.spyOn(plugin.inlineHostResolver, 'notifyIndexRebuilt');
		await settingTab.setControlValue('excludedFolders', []);
		// At most 2 resets: 1 immediate sync eviction pass + 1 settled post-reconcile pass (not 2+ batch passes)
		expect(resetAllSpy.mock.calls.length).toBeLessThanOrEqual(2);
		expect(notifyRebuiltSpy.mock.calls.length).toBeLessThanOrEqual(2);

		unsubDocHost();
	});

	it('does not run cold bodyScanCache.reconcileVaultBodies() when handleExcludedFoldersChanged runs before vaultReady', async () => {
		const app = createMockApp() as App & {
			workspace: { onLayoutReady: (cb: () => unknown) => void };
		};
		// Defer layoutReady so onload finishes with vaultReady === false
		app.workspace.onLayoutReady = () => {};

		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		await plugin.onload();
		const reconcileSpy = vi.spyOn(plugin.bodyScanCache, 'reconcileVaultBodies');
		const settingTab = (plugin as unknown as { settingTabs: RhizomeSettingTab[] })
			.settingTabs[0]!;

		await settingTab.setControlValue('excludedFolders', ['Test']);
		expect(reconcileSpy).not.toHaveBeenCalled();
	});

	it('isolates metadataCache and vault events inside excludedFolders and indexes notes renamed out of excludedFolders without resetting templates', async () => {
		vi.useFakeTimers();
		try {
			const noteAlpha = makeFile('Notes/Alpha.md');
			const noteSandbox = makeFile('Test/Sandbox.md');
			const files: ObsidianTFile[] = [noteAlpha, noteSandbox];
			const contents = new Map<string, string>([
				['Notes/Alpha.md', 'Alpha body'],
				['Test/Sandbox.md', '[movedProp:: yes]\nSandbox body'],
			]);
			const fileCaches = new Map<string, Record<string, unknown>>([
				['Notes/Alpha.md', { tags: [{ tag: '#live', position: {} }] }],
				['Test/Sandbox.md', { tags: [{ tag: '#live', position: {} }] }],
			]);

			const app = createMockApp({
				files,
				markdownFiles: files,
				fileCache: fileCaches,
			}) as App & {
				vault: {
					cachedRead: (f: ObsidianTFile) => Promise<string>;
					trigger: (event: string, ...args: unknown[]) => void;
				};
				metadataCache: {
					trigger: (event: string, ...args: unknown[]) => void;
				};
			};
			app.vault.cachedRead = async (f: ObsidianTFile) => contents.get(f.path) ?? '';

			const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
			plugin.loadData = async () => ({
				settings: { excludedFolders: ['Test'] },
			});
			await plugin.onload();

			const updates: unknown[] = [];
			let resets = 0;
			await plugin.query(
				{ live: '#live', moved: '.movedProp == "yes"' },
				{
					timeZone: 'UTC',
					referenceTimeMs: 1_700_000_000_000,
					onReset: () => {
						resets++;
					},
				},
				(next) => {
					updates.push(next);
				},
			);

			const nudgeSpy = vi.spyOn(plugin.activeQueryRoster, 'nudge');

			// Events wholly inside excluded folder 'Test' do NOT schedule query refreshes
			app.metadataCache.trigger('changed', noteSandbox, contents.get('Test/Sandbox.md'), {
				tags: [{ tag: '#live', position: {} }],
			});
			app.metadataCache.trigger('resolve', noteSandbox);
			app.vault.trigger('rename', noteSandbox, 'Test/OldSandbox.md');
			app.metadataCache.trigger('deleted', { path: 'Test/Temp.md' }, {});
			await vi.advanceTimersByTimeAsync(600);
			expect(nudgeSpy).not.toHaveBeenCalled();
			expect(resets).toBe(0);

			// Rename noteSandbox OUT of 'Test' into 'Notes/Promoted.md' -> scans body, updates query, does NOT reset templates
			const oldSandboxPath = noteSandbox.path;
			noteSandbox.path = 'Notes/Promoted.md';
			(noteSandbox as { parent: { path: string } }).parent = { path: 'Notes' };
			contents.set('Notes/Promoted.md', '[movedProp:: yes]\nSandbox body');
			fileCaches.set('Notes/Promoted.md', { tags: [{ tag: '#live', position: {} }] });

			app.vault.trigger('rename', noteSandbox, oldSandboxPath);
			await vi.advanceTimersByTimeAsync(600);
			expect(resets).toBe(0);
			expect(nudgeSpy).toHaveBeenCalled();
			const latestAfterPromote = updates.at(-1) as Record<
				string,
				Array<{ file: { path: string } }>
			>;
			expect(latestAfterPromote['live']?.map((m) => m.file.path).sort()).toEqual([
				'Notes/Alpha.md',
				'Notes/Promoted.md',
			]);
			expect(latestAfterPromote['moved']?.map((m) => m.file.path)).toEqual([
				'Notes/Promoted.md',
			]);

			// Rename 'Notes/Promoted.md' back INTO excluded folder 'Test/Returned.md' -> evicts from caches & updates subscribers
			noteSandbox.path = 'Test/Returned.md';
			(noteSandbox as { parent: { path: string } }).parent = { path: 'Test' };
			fileCaches.set('Test/Returned.md', { tags: [{ tag: '#live', position: {} }] });

			app.vault.trigger('rename', noteSandbox, 'Notes/Promoted.md');
			await vi.advanceTimersByTimeAsync(600);
			expect(plugin.documentCache.get('Notes/Promoted.md')).toBeUndefined();
			expect(plugin.documentCache.get('Test/Returned.md')).toBeUndefined();
			expect(plugin.bodyScanCache.getEntry('Test/Returned.md')).toBeUndefined();
			const latestAfterReturn = updates.at(-1) as Record<
				string,
				Array<{ file: { path: string } }>
			>;
			expect(latestAfterReturn['live']?.map((m) => m.file.path)).toEqual(['Notes/Alpha.md']);
			expect(latestAfterReturn['moved']).toEqual([]);
			expect(resets).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('leaves FolderLadder and Explain Plan folder-exclusion hints unchanged when excludedFolders is populated', async () => {
		const docNote = makeFile('Documentation/Guide.md');
		const tplNote = makeFile('◊Rhizome/templates/Daily.md');
		const app = createMockApp({
			files: [docNote, tplNote],
			markdownFiles: [docNote, tplNote],
		}) as App;

		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		plugin.loadData = async () => ({
			settings: { excludedFolders: ['Documentation', 'Test'] },
		});
		await plugin.onload();

		// 1. FolderLadder still resolves activeNote inside an excluded folder, while skipping rhizomeFolder
		const ladderInExcluded = resolveTemplateFolderLadder(
			app,
			plugin.getTemplateFolderConfig(),
			'activeNote',
			docNote,
		);
		expect(ladderInExcluded.activeNote).toBe('Documentation');
		expect(ladderInExcluded.default).toBe('Documentation');

		const ladderInTemplates = resolveTemplateFolderLadder(
			app,
			plugin.getTemplateFolderConfig(),
			'activeNote',
			tplNote,
		);
		expect(ladderInTemplates.activeNote).toBe('');

		// 2. Explain Plan callouts only emit template-folder exclusion hints for rhizomeFolder, not excludedFolders
		const cfg = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} }).config!;
		const parsedTpl = parseRhizomeTemplatePass1(
			[
				'{% query docNotes %}file.parent == "Documentation"{% endquery %}',
				'{% query tplNotes %}file.parent == "◊Rhizome/templates"{% endquery %}',
			].join('\n'),
		);
		const zeroMetric: QuerySampleMetrics = {
			matchedCount: 0,
			sampledCount: 0,
			baseStrideCount: 0,
			referentialTopUpCount: 0,
			downsampled: false,
			effectiveCutoff: 500,
			cutoffBound: false,
			exceedsProductionCutoff: false,
		};
		const metrics = new Map<string, QuerySampleMetrics>([
			['docNotes', zeroMetric],
			['tplNotes', zeroMetric],
		]);

		const explainResult = buildQueryExplainCallouts({
			queries: parsedTpl.env.queries,
			resolvedConfig: cfg,
			referenceTimeMs: 1_700_000_000_000,
			folderConfig: plugin.getTemplateFolderConfig(),
			hostDoc: null,
			isNewNoteMode: false,
			metricsByName: metrics,
		});
		const docCallout = explainResult.callouts[0] ?? '';
		const tplCallout = explainResult.callouts[1] ?? '';

		expect(docCallout).toContain('docNotes');
		expect(docCallout).not.toContain('Template folder exclusion');
		expect(docCallout).not.toContain('excluded from the query index');
		expect(tplCallout).toContain('tplNotes');
		expect(tplCallout).toContain('◊Rhizome/templates');
	});
});
