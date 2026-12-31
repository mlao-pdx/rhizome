import type {
	App,
	PluginManifest,
	SettingDefinitionControl,
	SettingDefinitionGroup,
	SettingDefinitionPage,
	SettingDefinitionRender,
	SettingGroup,
} from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import RhizomePlugin from '../../src/main';
import type { RhizomeSettings, RhizomeSettingTab } from '../../src/settings';
import type { MockElement } from '../support/mock-dom';
import {
	createMockApp,
	createMockManifest,
	noticeMessages,
	openedModals,
	Setting,
	TFile,
} from '../support/mock-obsidian-app';

function createPlugin(): RhizomePlugin {
	const app = createMockApp() as App;
	const manifest = createMockManifest() as PluginManifest;
	return new RhizomePlugin(app, manifest);
}

describe('RhizomePlugin lifecycle (smoke)', () => {
	it('onload() does not throw', async () => {
		const plugin = createPlugin();
		await plugin.onload();
	});

	it('onunload() does not throw', async () => {
		const plugin = createPlugin();
		await plugin.onload();
		expect(() => plugin.onunload()).not.toThrow();
	});

	it('settings load with defaults when loadData() resolves undefined', async () => {
		openedModals.length = 0;
		const plugin = createPlugin();
		await plugin.onload();
		expect(plugin.settings.loggingEnabled).toBe(false);
		expect(plugin.settings.collapsePlainComments).toBe(false);
		expect(plugin.settings.excludedFolders).toEqual([]);
		expect(openedModals).toHaveLength(0);
	});

	it('constructs a loggerAdapter during onload()', async () => {
		const plugin = createPlugin();
		await plugin.onload();
		expect(plugin.loggerAdapter).toBeDefined();
	});

	it('derives the pure-ASCII default log folder path from the manifest name', async () => {
		const plugin = createPlugin();
		await plugin.onload();
		expect(plugin.loggerAdapter.logsFolderPath).toBe('Rhizome/logs');
	});

	it('mounts non-modal DiagnosticsLoggingPanel on layout ready when loggingEnabled is true, records verbatim step markers, and unmounts on stop or unload', async () => {
		openedModals.length = 0;
		noticeMessages.length = 0;
		const plugin = createPlugin();
		plugin.loadData = async () => ({
			settings: { loggingEnabled: true },
		});
		const savedData: unknown[] = [];
		plugin.saveData = async (data: unknown) => {
			savedData.push(data);
		};

		await plugin.onload();

		// Never opens a blocking startup modal
		expect(openedModals).toHaveLength(0);
		expect(plugin.diagnosticsPanel.isVisible).toBe(true);

		const container = plugin.app.workspace.containerEl as unknown as MockElement;
		const panelEl = container.querySelector('.rhizome-log-panel');
		expect(panelEl).not.toBeNull();
		expect(panelEl?.querySelector('.rhizome-log-panel-path')?.textContent).toBe(
			'Rhizome/logs/',
		);

		// Entering a step marker writes a user.note row verbatim and clears the input
		const markerSpy = vi.spyOn(plugin.loggerAdapter, 'recordUserMarker');
		const inputEl = panelEl?.querySelector('.rhizome-log-panel-input');
		expect(inputEl).not.toBeNull();
		inputEl!.value = '  Clicked rebuild index now  ';
		inputEl!.dispatchEvent('keydown', { key: 'Enter', isComposing: false });
		await vi.waitFor(() => {
			expect(markerSpy).toHaveBeenCalledWith('Clicked rebuild index now');
			expect(noticeMessages).toContain('Added step marker to diagnostic log.');
		});
		expect(inputEl!.value).toBe('');

		// If saveData rejects when clicking Turn off logging, logging remains enabled and the floating bar stays mounted
		let failNextSave = true;
		plugin.saveData = async (data: unknown) => {
			if (failNextSave) {
				failNextSave = false;
				throw new Error('Disk full');
			}
			savedData.push(data);
		};
		const buttons = panelEl?.querySelectorAll('button') ?? [];
		expect(buttons.map((b) => b.textContent)).toEqual([
			'Reveal logs',
			'Turn off logging',
			'Add note',
		]);
		const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			buttons[1]!.dispatchEvent('click');
			await vi.waitFor(() => {
				expect(errSpy).toHaveBeenCalled();
			});
			expect(plugin.settings.loggingEnabled).toBe(true);
			expect(plugin.diagnosticsPanel.isVisible).toBe(true);
		} finally {
			errSpy.mockRestore();
		}

		// Subsequent Turn off logging succeeds cleanly through settingTab.setControlValue
		const currentPanel = container.querySelector('.rhizome-log-panel');
		currentPanel?.querySelectorAll('button')[1]!.dispatchEvent('click');
		await vi.waitFor(() => {
			expect(savedData).toHaveLength(1);
		});
		expect(plugin.settings.loggingEnabled).toBe(false);
		expect(plugin.diagnosticsPanel.isVisible).toBe(false);
		expect(container.querySelector('.rhizome-log-panel')).toBeNull();
	});

	it('registers a declarative RhizomeSettingTab with the Diagnostics sub-page bar anchored at the bottom of the opening page', async () => {
		const plugin = createPlugin();
		plugin.loadData = async () => ({
			settings: { loggingEnabled: false },
		});
		const savedData: unknown[] = [];
		plugin.saveData = async (data: unknown) => {
			savedData.push(data);
		};

		await plugin.onload();

		const settingTab = (plugin as unknown as { settingTabs: RhizomeSettingTab[] })
			.settingTabs[0]!;
		expect(settingTab).toBeDefined();

		const definitions = settingTab.getSettingDefinitions();
		expect(definitions.length).toBeGreaterThanOrEqual(3);

		const rhizomeFolderDef = definitions[0] as SettingDefinitionControl<keyof RhizomeSettings>;
		expect(rhizomeFolderDef.name).toBe('Rhizome folder');
		expect(rhizomeFolderDef.control.key).toBe('rhizomeFolder');
		const validateFolder = rhizomeFolderDef.control.validate as
			((val: string) => string | void) | undefined;
		expect(validateFolder?.('◊Rhizome')).toBeUndefined();
		expect(validateFolder?.('System/Rhizome')).toBeUndefined();
		expect(typeof validateFolder?.('')).toBe('string');
		expect(typeof validateFolder?.('/')).toBe('string');
		expect(typeof validateFolder?.('../escape')).toBe('string');

		const templatesGroup = definitions[1] as SettingDefinitionGroup<keyof RhizomeSettings>;
		expect(templatesGroup.type).toBe('group');
		expect(templatesGroup.heading).toBe('Templates');
		expect(templatesGroup.items?.map((item) => item.name)).toEqual([
			'Default new-note folder',
			'Fallback new-note folder',
			'Folder templates',
		]);

		const indexingGroup = definitions[2] as SettingDefinitionGroup<keyof RhizomeSettings>;
		expect(indexingGroup.type).toBe('group');
		expect(indexingGroup.heading).toBe('Indexing');
		expect(indexingGroup.items?.map((item) => item.name)).toEqual([
			'Excluded folders',
			'Rebuild index',
		]);

		const editorGroup = definitions[3] as SettingDefinitionGroup<keyof RhizomeSettings>;
		expect(editorGroup.type).toBe('group');
		expect(editorGroup.heading).toBe('Editor');
		expect(editorGroup.items?.map((item) => item.name)).toEqual([
			'Collapse plain comments in Live Preview',
			'Auto-format codeblocks',
		]);

		// Ordering invariant: the Diagnostics sub-page entry bar must always be the final item.
		const lastItem = definitions.at(-1) as SettingDefinitionPage<keyof RhizomeSettings>;
		expect(lastItem.type).toBe('page');
		expect(lastItem.name).toBe('Diagnostics');

		const resolveDisplayValue = () =>
			typeof lastItem.displayValue === 'function'
				? lastItem.displayValue()
				: lastItem.displayValue;
		const resolveStatus = () =>
			typeof lastItem.status === 'function' ? lastItem.status() : lastItem.status;

		expect(resolveDisplayValue()).toBe('Off');
		expect(resolveStatus()).toBeNull();

		const pageItems = lastItem.items ?? [];
		expect(pageItems.map((item) => ('name' in item ? item.name : undefined))).toEqual([
			'Write diagnostic logs to vault',
			'Reveal log folder',
			'Clear logs',
		]);

		// Folder path normalization, live logsFolderPath update, and PluginDataStore persistence
		expect(settingTab.getControlValue('rhizomeFolder')).toBe('Rhizome');
		await settingTab.setControlValue('rhizomeFolder', '  /Custom/Rhizome/ ');
		expect(settingTab.getControlValue('rhizomeFolder')).toBe('Custom/Rhizome');
		expect(plugin.loggerAdapter.logsFolderPath).toBe('Custom/Rhizome/logs');
		const lastSaved = savedData.at(-1) as {
			settings: RhizomeSettings;
		};
		expect(lastSaved.settings.rhizomeFolder).toBe('Custom/Rhizome');

		// Empty/vault-root folder input falls back to default Rhizome
		await settingTab.setControlValue('rhizomeFolder', ' / ');
		expect(settingTab.getControlValue('rhizomeFolder')).toBe('Rhizome');
		expect(plugin.loggerAdapter.logsFolderPath).toBe('Rhizome/logs');

		// Explicit user-configured '◊Rhizome' is preserved cleanly
		await settingTab.setControlValue('rhizomeFolder', '◊Rhizome');
		expect(settingTab.getControlValue('rhizomeFolder')).toBe('◊Rhizome');
		expect(plugin.loggerAdapter.logsFolderPath).toBe('◊Rhizome/logs');
		await settingTab.setControlValue('rhizomeFolder', 'Rhizome');

		// Toggling collapsePlainComments persists and notifies editor appearance refresh
		const appearanceSpy = vi.spyOn(plugin, 'handleEditorAppearanceSettingsChanged');
		await settingTab.setControlValue('collapsePlainComments', true);
		expect(plugin.settings.collapsePlainComments).toBe(true);
		expect(appearanceSpy).toHaveBeenCalledTimes(1);

		// Toggling autoFormatCodeBlocks persists cleanly
		expect(settingTab.getControlValue('autoFormatCodeBlocks')).toBe(false);
		await settingTab.setControlValue('autoFormatCodeBlocks', true);
		expect(plugin.settings.autoFormatCodeBlocks).toBe(true);

		// Toggling loggingEnabled records lifecycle state change, updates bar status, and calls update()
		const stateChangeSpy = vi.spyOn(plugin.loggerAdapter, 'recordLoggingStateChange');
		const updateSpy = vi.spyOn(settingTab, 'update');
		await settingTab.setControlValue('loggingEnabled', true);
		expect(stateChangeSpy).toHaveBeenCalledWith(true);
		expect(updateSpy).toHaveBeenCalledTimes(1);
		expect(resolveDisplayValue()).toBe('On');
		expect(resolveStatus()).toBe('warning');
		expect(plugin.diagnosticsPanel.isVisible).toBe(true);

		// Reveal log folder and Clear logs action buttons on the Diagnostics sub-page
		const revealSpy = vi
			.spyOn(plugin.loggerAdapter, 'revealLogFolder')
			.mockResolvedValue(undefined);
		const clearSpy = vi.spyOn(plugin.loggerAdapter, 'clearLogs').mockResolvedValue(undefined);

		const revealItem = pageItems[1] as SettingDefinitionRender;
		const revealSetting = new Setting({});
		revealItem.render(revealSetting as never, {} as SettingGroup);
		expect(revealSetting.buttons[0]?.buttonText).toBe('Reveal log folder');
		revealSetting.buttons[0]?.clickHandler?.({} as MouseEvent);
		expect(revealSpy).toHaveBeenCalledTimes(1);

		const clearItem = pageItems[2] as SettingDefinitionRender;
		const clearSetting = new Setting({});
		clearItem.render(clearSetting as never, {} as SettingGroup);
		expect(clearSetting.buttons[0]?.buttonText).toBe('Clear logs');
		expect(clearSetting.buttons[0]?.isDestructive).toBe(true);
		await clearSetting.buttons[0]?.clickHandler?.({} as MouseEvent);
		expect(clearSpy).toHaveBeenCalledTimes(1);
	});

	it('query() evaluates against the vault and returns matched note payloads keyed by query name', async () => {
		const app = createMockApp() as App;
		const mockFile = {
			path: 'notes/alpha.md',
			name: 'alpha.md',
			basename: 'alpha',
			extension: 'md',
			parent: { path: 'notes' },
			stat: { ctime: 1700000000000, mtime: 1700000000000, size: 120 },
		};
		app.vault.getMarkdownFiles = () => [mockFile as never];
		app.metadataCache.getFileCache = () => ({
			frontmatter: { status: 'active' },
			tags: [{ tag: '#project', position: {} as never }],
		});

		const manifest = createMockManifest() as PluginManifest;
		const plugin = new RhizomePlugin(app, manifest);
		await plugin.onload();

		const result = await plugin.query(
			{
				activeProjects: '#project .status == "active"',
				allNotes: '',
			},
			{
				timeZone: 'UTC',
				referenceTimeMs: 1700000000000,
			},
		);
		expect(Object.keys(result)).toEqual(['activeProjects', 'allNotes']);
		expect(result['activeProjects']).toHaveLength(1);
		expect(result['allNotes']).toHaveLength(1);
		expect(result['activeProjects']?.[0]).toBe(result['allNotes']?.[0]);
		expect(result['activeProjects']?.[0]?.file.path).toBe('notes/alpha.md');
		expect('tagLocations' in (result['activeProjects']?.[0] ?? {})).toBe(false);
		expect(result['activeProjects']?.[0]?.locations.tags).toEqual([
			{
				tag: 'project',
				source: 'inline',
				origin: 'notes/alpha.md',
			},
		]);
		expect('normalizationFingerprint' in (result['activeProjects']?.[0] ?? {})).toBe(false);
		expect('propertyOccurrences' in (result['activeProjects']?.[0] ?? {})).toBe(false);
		expect('context' in result).toBe(false);
		expect('diagnostics' in result).toBe(false);
		expect('matches' in result).toBe(false);
		expect('paths' in result).toBe(false);
		expect('propertyDiagnostics' in result).toBe(false);

		const emptyResult = await plugin.query();
		expect(emptyResult).toEqual({});
	});

	it('registers both rhizome and rhizome-sample codeblock processors on onload and retires plugin.explainQuery()', async () => {
		const plugin = createPlugin();
		await plugin.onload();

		expect('explainQuery' in plugin).toBe(false);
		const processors = (
			plugin as unknown as {
				codeBlockProcessors: Map<
					string,
					(source: string, el: HTMLElement, ctx: unknown) => Promise<void>
				>;
			}
		).codeBlockProcessors;
		expect(processors.has('rhizome')).toBe(true);
		expect(processors.has('rhizome-sample')).toBe(true);
	});

	it('debounces reactive query nudges by 500 ms on .md metadataCache.changed, metadataCache.deleted, and vault.rename events', async () => {
		vi.useFakeTimers();
		try {
			const app = createMockApp() as App & {
				vault: { trigger: (event: string, ...args: unknown[]) => void };
				metadataCache: { trigger: (event: string, ...args: unknown[]) => void };
			};
			let notes = [
				{
					path: 'notes/alpha.md',
					name: 'alpha.md',
					basename: 'alpha',
					extension: 'md',
					parent: { path: 'notes' },
					stat: { ctime: 1700000000000, mtime: 1700000000000, size: 120 },
				},
			];
			app.vault.getMarkdownFiles = () => notes as never;
			app.metadataCache.getFileCache = () => ({
				tags: [{ tag: '#project', position: {} as never }],
			});

			const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
			await plugin.onload();

			const updates: unknown[] = [];
			await plugin.query(
				{ projects: '#project' },
				{ timeZone: 'UTC', referenceTimeMs: 1700000000000 },
				(next) => {
					updates.push(next);
				},
			);
			expect(plugin.activeQueryRoster.size).toBe(1);

			const nudgeSpy = vi.spyOn(plugin.activeQueryRoster, 'nudge');

			// Non-markdown events can still change backlink sources (for example a canvas edit),
			// so they schedule one pass, but no subscriber payload changes.
			app.metadataCache.trigger('changed', { path: 'assets/image.png' });
			app.metadataCache.trigger('deleted', { path: 'docs/manual.pdf' });
			app.vault.trigger('rename', { path: 'assets/new.png' }, 'assets/old.png');
			await vi.advanceTimersByTimeAsync(600);
			expect(nudgeSpy).toHaveBeenCalledTimes(1);
			expect(updates).toHaveLength(0);
			nudgeSpy.mockClear();

			// Rapid burst of .md events coalesces into a single 500 ms trailing nudge
			notes = [
				...notes,
				{
					path: 'notes/beta.md',
					name: 'beta.md',
					basename: 'beta',
					extension: 'md',
					parent: { path: 'notes' },
					stat: { ctime: 1700000000000, mtime: 1700000000000, size: 120 },
				},
			];
			app.metadataCache.trigger('changed', { path: 'notes/beta.md' });
			await vi.advanceTimersByTimeAsync(200);
			app.vault.trigger('rename', { path: 'notes/beta.md' }, 'notes/draft.md');
			await vi.advanceTimersByTimeAsync(200);
			app.metadataCache.trigger('deleted', { path: 'notes/temp.md' });

			// Only 400 ms since first, 0 ms since last -> not fired yet
			expect(nudgeSpy).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(500);
			expect(nudgeSpy).toHaveBeenCalledTimes(1);
			expect(updates).toHaveLength(1);

			// Notes with RhizomeDoNotIndex: true outside rhizomeFolder are ignored
			nudgeSpy.mockClear();
			const doNotIndexCache = {
				frontmatter: {
					RhizomeDoNotIndex: true,
				},
			};
			app.metadataCache.getFileCache = (file) =>
				file?.path?.startsWith('Documentation/')
					? doNotIndexCache
					: { tags: [{ tag: '#project', position: {} as never }] };

			app.metadataCache.trigger(
				'changed',
				{ path: 'Documentation/Guide-1.md' },
				'',
				doNotIndexCache,
			);
			app.metadataCache.trigger('changed', { path: 'Documentation/Guide-2.md' });
			app.metadataCache.trigger(
				'deleted',
				{ path: 'Documentation/Guide-1.md' },
				doNotIndexCache,
			);
			app.vault.trigger(
				'rename',
				{ path: 'Documentation/Guide-3.md' },
				'Documentation/Guide-2.md',
			);
			await vi.advanceTimersByTimeAsync(600);
			expect(nudgeSpy).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('builds the backlink index lazily on the first query and decorates the payload', async () => {
		const target = makeTFile('notes/target.md');
		const source = makeTFile('notes/source.md');
		const app = createMockApp({
			files: [target, source],
			markdownFiles: [target],
			resolvedLinks: { 'notes/source.md': { 'notes/target.md': 2 } },
		}) as App;

		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		await plugin.onload();
		expect(plugin.backlinkIndex.isBuilt).toBe(false);

		const result = await plugin.query(
			{ all: '' },
			{ timeZone: 'UTC', referenceTimeMs: 1700000000000 },
		);
		expect(plugin.backlinkIndex.isBuilt).toBe(true);
		expect(result['all']?.[0]?.backlinks).toEqual([
			{ path: 'notes/source.md', count: 2, origin: 'notes/source.md' },
		]);
	});

	it('refreshes on metadataCache.resolve for normal files and skips internal notes', async () => {
		vi.useFakeTimers();
		try {
			const target = makeTFile('notes/target.md');
			const source = makeTFile('notes/source.md');
			const logNote = makeTFile('◊Rhizome/logs/1700000000000.md');
			const resolvedLinks: Record<string, Record<string, number>> = {
				'notes/source.md': { 'notes/target.md': 1 },
			};
			const fileCache = new Map<string, unknown>([
				[
					logNote.path,
					{
						frontmatter: {
							RhizomeDoNotIndex: true,
						},
					},
				],
			]);
			const app = createMockApp({
				files: [target, source],
				markdownFiles: [target, source],
				resolvedLinks,
				fileCache,
			}) as App & {
				metadataCache: { trigger: (event: string, ...args: unknown[]) => void };
			};

			const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
			await plugin.onload();
			await plugin.query(
				{ all: '' },
				{ timeZone: 'UTC', referenceTimeMs: 1700000000000 },
				() => {},
			);
			expect(plugin.activeQueryRoster.size).toBe(1);

			const nudgeSpy = vi.spyOn(plugin.activeQueryRoster, 'nudge');

			// A no-op resolve where resolvedLinks did not change does not schedule a refresh
			app.metadataCache.trigger('resolve', source);
			await vi.advanceTimersByTimeAsync(600);
			expect(nudgeSpy).not.toHaveBeenCalled();

			// Changing resolvedLinks for source triggers a debounced refresh
			resolvedLinks['notes/source.md'] = { 'notes/target.md': 3 };
			app.metadataCache.trigger('resolve', source);
			await vi.advanceTimersByTimeAsync(600);
			expect(nudgeSpy).toHaveBeenCalledTimes(1);

			// Ignored diagnostic log notes are skipped on resolve
			nudgeSpy.mockClear();
			app.metadataCache.trigger('resolve', logNote);
			await vi.advanceTimersByTimeAsync(600);
			expect(nudgeSpy).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('updates backlinks across cross-file create, rename, and delete lifecycle events', async () => {
		vi.useFakeTimers();
		try {
			const target = makeTFile('notes/target.md');
			const files = [target];
			const resolvedLinks: Record<string, Record<string, number>> = {};
			const app = createMockApp({
				files,
				markdownFiles: files,
				resolvedLinks,
			}) as App & {
				metadataCache: { trigger: (event: string, ...args: unknown[]) => void };
				vault: { trigger: (event: string, ...args: unknown[]) => void };
			};

			const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
			await plugin.onload();
			const updates: unknown[] = [];
			await plugin.query(
				{ all: '' },
				{ timeZone: 'UTC', referenceTimeMs: 1700000000000 },
				(next) => {
					updates.push(next);
				},
			);

			// Create a source note whose previously unresolved link now resolves.
			const source = makeTFile('notes/source.md');
			files.push(source);
			resolvedLinks['notes/source.md'] = { 'notes/target.md': 1 };
			app.metadataCache.trigger('changed', source);
			await vi.advanceTimersByTimeAsync(600);
			expect(updates).toHaveLength(1);
			expect(
				(updates[0] as Record<string, Array<{ backlinks: unknown[] }>>)['all']?.[0]
					?.backlinks,
			).toEqual([{ path: 'notes/source.md', count: 1, origin: 'notes/source.md' }]);

			// Rename the source note in place; paths materialize at projection time.
			const oldPath = source.path;
			source.path = 'notes/renamed.md';
			resolvedLinks['notes/renamed.md'] = resolvedLinks[oldPath]!;
			delete resolvedLinks[oldPath];
			app.vault.trigger('rename', source, oldPath);
			await vi.advanceTimersByTimeAsync(600);
			expect(updates).toHaveLength(2);
			expect(
				(updates[1] as Record<string, Array<{ backlinks: unknown[] }>>)['all']?.[0]
					?.backlinks,
			).toEqual([{ path: 'notes/renamed.md', count: 1, origin: 'notes/renamed.md' }]);

			// Delete the source note; its backlink disappears after the debounced refresh.
			files.splice(files.indexOf(source), 1);
			delete resolvedLinks['notes/renamed.md'];
			app.metadataCache.trigger('deleted', source);
			await vi.advanceTimersByTimeAsync(600);
			expect(updates).toHaveLength(3);
			expect(
				(updates[2] as Record<string, Array<{ backlinks: unknown[] }>>)['all']?.[0]
					?.backlinks,
			).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('registers inline post-processor, EditorSuggest, and insert-inline-expression command without default hotkeys, and disposes inlineHostResolver on cleanup', async () => {
		const plugin = createPlugin();
		await plugin.onload();

		expect(plugin.inlineHostResolver).toBeDefined();
		const mockPlugin = plugin as unknown as {
			postProcessors: unknown[];
			editorSuggests: unknown[];
			commands: Array<{
				id: string;
				name: string;
				hotkeys?: unknown;
				editorCallback?: unknown;
				editorCheckCallback?: (checking: boolean, ed: unknown, ctx: unknown) => boolean;
			}>;
			registeredCleanups: Array<() => unknown>;
		};

		expect(mockPlugin.postProcessors).toHaveLength(1);
		expect(mockPlugin.editorSuggests).toHaveLength(3);
		expect(mockPlugin.editorSuggests.map((s) => (s as object).constructor.name)).toEqual([
			'RhizomeIconSuggest',
			'RhizomeInlineSuggest',
			'RhizomeLanguageSuggest',
		]);
		const inlineCmd = mockPlugin.commands.find((c) => c.id === 'insert-inline-expression');
		expect(inlineCmd).toBeDefined();
		expect(inlineCmd?.name).toBe('Insert inline expression');
		expect(inlineCmd?.hotkeys).toBeUndefined();
		expect(typeof inlineCmd?.editorCallback).toBe('function');

		const createNoteCmd = mockPlugin.commands.find((c) => c.id === 'create-note-from-template');
		expect(createNoteCmd).toBeDefined();
		expect(createNoteCmd?.name).toBe('Create new note from template');
		expect(createNoteCmd?.hotkeys).toBeUndefined();

		const insertFromTplCmd = mockPlugin.commands.find((c) => c.id === 'insert-from-template');
		expect(insertFromTplCmd).toBeDefined();
		expect(insertFromTplCmd?.name).toBe('Insert from template');
		expect(insertFromTplCmd?.hotkeys).toBeUndefined();
		expect(typeof insertFromTplCmd?.editorCheckCallback).toBe('function');
		expect(insertFromTplCmd?.editorCheckCallback?.(true, {}, { file: null })).toBe(false);
		expect(
			insertFromTplCmd?.editorCheckCallback?.(
				true,
				{},
				{ file: makeTFile('notes/active.md') },
			),
		).toBe(true);

		const unsub = plugin.inlineHostResolver.subscribe('notes/a.md', { onChange: () => {} });
		expect(plugin.inlineHostResolver.activePathCount).toBe(1);

		// Verify `metadataCache.on('resolve')` forwards link resolution to `inlineHostResolver.notifyLinksResolved`
		const hostTarget = makeTFile('notes/target.md');
		const linkSource = makeTFile('notes/source.md');
		const resolvedLinks: Record<string, Record<string, number>> = {
			'notes/source.md': {},
		};
		const linkApp = createMockApp({
			files: [hostTarget, linkSource],
			fileCache: { 'notes/target.md': {}, 'notes/source.md': {} },
			resolvedLinks,
		});
		const linkPlugin = new RhizomePlugin(
			linkApp as App,
			createMockManifest() as PluginManifest,
		);
		await linkPlugin.onload();
		(
			linkApp as { metadataCache: { trigger: (e: string, ...a: unknown[]) => void } }
		).metadataCache.trigger('resolved');

		let targetChanges = 0;
		linkPlugin.inlineHostResolver.subscribe('notes/target.md', {
			onChange: () => {
				targetChanges++;
			},
		});
		resolvedLinks['notes/source.md'] = { 'notes/target.md': 1 };
		(
			linkApp as { metadataCache: { trigger: (e: string, ...a: unknown[]) => void } }
		).metadataCache.trigger('resolve', linkSource);
		expect(targetChanges).toBe(1);

		for (const cleanup of mockPlugin.registeredCleanups) {
			cleanup();
		}
		expect(plugin.inlineHostResolver.activePathCount).toBe(0);
		unsub();
	});

	it('excludes the entire rhizomeFolder (including uncached logs during debug flushes) without triggering index/backlink loops or template resets', async () => {
		vi.useFakeTimers();
		try {
			const hostNote = makeTFile('notes/host.md');
			const customNote = makeTFile('Custom/Rhizome/README.md');
			const customLog = makeTFile('Custom/Rhizome/logs/1700000000000.md');
			const logNote = makeTFile('Rhizome/logs/1700000000001.md');
			const rootRhizomeNote = makeTFile('Rhizome/scratch.md');
			const files = [hostNote, customNote, customLog, logNote, rootRhizomeNote];

			// Simulate MetadataCache worker race: getFileCache returns null for logNote & rootRhizomeNote
			const fileCache = new Map<string, unknown>([
				[hostNote.path, { frontmatter: { status: 'active' } }],
				[customNote.path, { frontmatter: { status: 'active' } }],
				[customLog.path, null],
				[logNote.path, null],
				[rootRhizomeNote.path, null],
			]);

			const app = createMockApp({
				files,
				markdownFiles: files,
				fileCache,
			}) as App & {
				metadataCache: { trigger: (event: string, ...args: unknown[]) => void };
				vault: { trigger: (event: string, ...args: unknown[]) => void };
			};

			const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
			plugin.loadData = async () => ({
				settings: { loggingEnabled: true },
			});
			await plugin.onload();
			app.metadataCache.trigger('resolved');

			let resetCalls = 0;
			const initial = await plugin.query(
				{ all: '' },
				{
					timeZone: 'UTC',
					referenceTimeMs: 1700000000000,
					onReset: () => {
						resetCalls++;
					},
				},
				() => {},
			);
			const unsubInline = plugin.inlineHostResolver.subscribe(hostNote.path, {
				onChange: () => {},
			});

			// Rhizome/logs and Rhizome/scratch.md are excluded even with getFileCache === null;
			// Custom/Rhizome/* is initially indexed while rhizomeFolder is still "Rhizome".
			expect((initial['all'] ?? []).map((m) => m.file.path).sort()).toEqual([
				'Custom/Rhizome/README.md',
				'Custom/Rhizome/logs/1700000000000.md',
				'notes/host.md',
			]);
			expect(plugin.documentCache.get(logNote.path)).toBeUndefined();
			expect(plugin.documentCache.get(rootRhizomeNote.path)).toBeUndefined();

			const nudgeSpy = vi.spyOn(plugin.activeQueryRoster, 'nudge');
			const reconcileSpy = vi.spyOn(plugin.backlinkIndex, 'reconcile');

			// Rapid 50 ms append events on uncached logNote must not schedule refreshes,
			// reconcile backlinks, or trigger template resets.
			for (let tick = 0; tick < 5; tick++) {
				logNote.stat.mtime += 50;
				logNote.stat.size += 250;
				app.metadataCache.trigger('changed', logNote, '| row |\n', null);
				app.metadataCache.trigger('resolve', logNote);
				await vi.advanceTimersByTimeAsync(50);
			}
			await vi.advanceTimersByTimeAsync(600);

			expect(nudgeSpy).not.toHaveBeenCalled();
			expect(reconcileSpy).not.toHaveBeenCalled();
			expect(resetCalls).toBe(0);
			expect(plugin.documentCache.get(logNote.path)).toBeUndefined();

			// Switching rhizomeFolder to "Custom/Rhizome" immediately evicts both Custom/Rhizome/* notes.
			await plugin.settingTab.setControlValue('rhizomeFolder', 'Custom/Rhizome');
			expect(plugin.documentCache.get(customNote.path)).toBeUndefined();
			expect(plugin.documentCache.get(customLog.path)).toBeUndefined();

			unsubInline();
		} finally {
			vi.useRealTimers();
		}
	});

	it('resolves onload() immediately while startup hydration/reconciliation is still pending and aborts cleanly on onunload()', async () => {
		const note = makeTFile('notes/slow.md');
		let releaseRead!: (text: string) => void;
		const readGate = new Promise<string>((resolve) => {
			releaseRead = resolve;
		});
		const app = createMockApp({
			files: [note],
			markdownFiles: [note],
		}) as App & {
			vault: { cachedRead: (f: TFile) => Promise<string> };
		};
		app.vault.cachedRead = () => readGate;

		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		let onloadSettled = false;
		const onloadPromise = plugin.onload().then(() => {
			onloadSettled = true;
		});

		await onloadPromise;
		expect(onloadSettled).toBe(true);
		// Body scan is still pending behind readGate while onload() already resolved!
		expect(plugin.bodyScanCache.getEntry('notes/slow.md')).toBeUndefined();

		const notifyRebuiltSpy = vi.spyOn(plugin.inlineHostResolver, 'notifyIndexRebuilt');
		plugin.onunload();

		releaseRead('[status:: done]\nBody after unload');
		await new Promise((r) => setTimeout(r, 10));
		expect(notifyRebuiltSpy).not.toHaveBeenCalled();
	});

	it('onExternalSettingsChange() reconciles synced settings, ExportGraph exclusions, and RhizomeCommand IDs live without echo writes or corrupt clobbering', async () => {
		const noteActive = makeTFile('Notes/Active.md');
		const noteExportOnly = makeTFile('Archive/Rates.md');
		const templateCmd = makeTFile('SyncedRhizome/templates/Daily.md');
		const files = [noteActive, noteExportOnly, templateCmd];
		const contents = new Map<string, string>([
			['Notes/Active.md', 'Active prose'],
			['Archive/Rates.md', '```rhizome\n{% export 42 as shared.answer %}\n```'],
			[
				'SyncedRhizome/templates/Daily.md',
				'---\nRhizomeCommand: create\n---\n```rhizome\nHi\n```',
			],
		]);
		const caches = new Map<string, Record<string, unknown>>([
			['Notes/Active.md', {}],
			['Archive/Rates.md', {}],
			['SyncedRhizome/templates/Daily.md', { frontmatter: { RhizomeCommand: 'create' } }],
		]);

		const app = createMockApp({
			files,
			markdownFiles: files,
		}) as App & {
			vault: { cachedRead: (f: TFile) => Promise<string> };
		};
		app.vault.cachedRead = async (f: TFile) => contents.get(f.path) ?? '';
		app.metadataCache.getFileCache = (f: TFile) => caches.get(f.path) ?? null;

		let externalDiskData: unknown = {
			settings: {
				rhizomeFolder: 'Rhizome',
				excludedFolders: [],
			},
		};
		const saveCalls: unknown[] = [];
		const plugin = new RhizomePlugin(app, createMockManifest() as PluginManifest);
		plugin.loadData = async () => externalDiskData;
		plugin.saveData = async (d: unknown) => {
			saveCalls.push(d);
			externalDiskData = d;
		};

		await plugin.onload();
		await plugin.waitForVaultReady();
		await plugin.bodyScanCache.reconcileVaultBodies();

		// Initially Archive/Rates.md is indexed and owns export 'shared.answer'
		expect(plugin.exportGraph.getAllHealthyOwners().has('shared.answer')).toBe(true);
		saveCalls.length = 0;

		const appearanceSpy = vi.spyOn(plugin, 'handleEditorAppearanceSettingsChanged');
		const logStateSpy = vi.spyOn(plugin.loggerAdapter, 'recordLoggingStateChange');
		const updateSpy = vi.spyOn(plugin.settingTab, 'update');

		// Simulate Obsidian Sync delivering updated data.json from another device
		externalDiskData = {
			settings: {
				rhizomeFolder: 'SyncedRhizome',
				newNoteDefaultFolderRung: 'fallback',
				newNoteFallbackFolder: 'Inbox',
				templateMappings: [{ folder: 'Projects', template: 'Daily' }],
				templateCommandIds: { Daily: 'syncid01' },
				excludedFolders: ['Archive'],
				collapsePlainComments: true,
				loggingEnabled: true,
			},
		};

		await plugin.onExternalSettingsChange();

		// Zero echo writes back to data.json during external sync reload
		expect(saveCalls).toEqual([]);
		expect(plugin.settings.rhizomeFolder).toBe('SyncedRhizome');
		expect(plugin.settings.newNoteDefaultFolderRung).toBe('fallback');
		expect(plugin.settings.newNoteFallbackFolder).toBe('Inbox');
		expect(plugin.settings.templateMappings).toEqual([
			{ folder: 'Projects', template: 'Daily' },
		]);
		expect(plugin.settings.templateCommandIds).toEqual({ Daily: 'syncid01' });
		expect(plugin.settings.excludedFolders).toEqual(['Archive']);
		expect(plugin.settings.collapsePlainComments).toBe(true);
		expect(plugin.settings.loggingEnabled).toBe(true);

		// ExportGraph evicted Archive/Rates.md, TemplateCommandRegistrar registered synced stableId, and UI/logging reconciled
		expect(plugin.exportGraph.getAllHealthyOwners().has('shared.answer')).toBe(false);
		const registeredIds = (
			plugin as unknown as { commands: Array<{ id: string }> }
		).commands.map((c) => c.id);
		expect(registeredIds).toContain('template:create:syncid01');
		expect(appearanceSpy).toHaveBeenCalled();
		expect(logStateSpy).toHaveBeenCalledWith(true);
		expect(updateSpy).toHaveBeenCalled();

		// Updating both templateCommandIds and collapsePlainComments (without rhizomeFolder change) refreshes appearance once, not twice
		appearanceSpy.mockClear();
		externalDiskData = {
			settings: {
				rhizomeFolder: 'SyncedRhizome',
				newNoteDefaultFolderRung: 'fallback',
				newNoteFallbackFolder: 'Inbox',
				templateMappings: [{ folder: 'Projects', template: 'Daily' }],
				templateCommandIds: { Daily: 'syncid02' },
				excludedFolders: ['Archive'],
				collapsePlainComments: false,
				loggingEnabled: true,
			},
		};
		await plugin.onExternalSettingsChange();
		expect(appearanceSpy).toHaveBeenCalledTimes(1);

		// Simulate a half-synced corrupt data.json arriving next: settings & commands remain intact
		externalDiskData = 'truncated-sync-payload';
		await plugin.onExternalSettingsChange();
		expect(plugin.settings.rhizomeFolder).toBe('SyncedRhizome');
		expect(plugin.settings.excludedFolders).toEqual(['Archive']);
		expect(saveCalls).toEqual([]);

		plugin.onunload();
	});
});

function makeTFile(path: string): TFile {
	const slashIdx = path.lastIndexOf('/');
	const name = slashIdx === -1 ? path : path.slice(slashIdx + 1);
	const dotIdx = name.lastIndexOf('.');
	const file = new TFile();
	file.path = path;
	file.name = name;
	file.basename = dotIdx === -1 ? name : name.slice(0, dotIdx);
	file.extension = dotIdx === -1 ? '' : name.slice(dotIdx + 1);
	file.parent = { path: slashIdx === -1 ? '' : path.slice(0, slashIdx) };
	file.stat = { ctime: 1700000000000, mtime: 1700000000000, size: 100 };
	return file;
}
