import { describe, expect, it } from 'vitest';
import {
	isPathInExcludedFolders,
	normalizeExcludedFolderPath,
	normalizeExcludedFolders,
	normalizeFallbackFolderPath,
	validateExcludedFolderPath,
	validateFallbackFolderPath,
} from '../../src/core/templates';
import type { RhizomeSettings } from '../../src/settings';
import {
	mergeSettings,
	PluginDataStore,
	type PluginData,
} from '../../src/adapters/plugin-data-store';
import { createInMemoryPluginData } from '../support/plugin-data-fake';

const DEFAULTS: RhizomeSettings = {
	rhizomeFolder: '◊Rhizome',
	newNoteDefaultFolderRung: 'notebookNavigator',
	newNoteFallbackFolder: '',
	templateMappings: Object.freeze([]),
	templateCommandIds: Object.freeze({}),
	excludedFolders: Object.freeze([]),
	collapsePlainComments: false,
	autoFormatCodeBlocks: false,
	loggingEnabled: false,
};

function createStore(initial?: unknown, configDir?: string) {
	const data = createInMemoryPluginData(initial);
	const store = new PluginDataStore(data.loadData, data.saveData, DEFAULTS, undefined, configDir);
	return { data, store };
}

describe('PluginDataStore.loadSettings', () => {
	it('resolves defaults when loadData resolves undefined', async () => {
		const { store } = createStore();
		expect(await store.loadSettings()).toEqual(DEFAULTS);
	});

	it('reads the structured { settings } shape', async () => {
		const { store } = createStore({
			settings: { loggingEnabled: true },
		});
		expect(await store.loadSettings()).toEqual({ ...DEFAULTS, loggingEnabled: true });
	});

	it('forgivingly reads the legacy flat settings shape instead of discarding it', async () => {
		const { store } = createStore({ loggingEnabled: true, logLevel: 'debug' });
		expect(await store.loadSettings()).toEqual({
			...DEFAULTS,
			loggingEnabled: true,
		});
	});

	it('harmlessly ignores legacy logLevel fields persisted in older data.json files', async () => {
		const { store } = createStore({
			settings: { loggingEnabled: true, logLevel: 'error' },
		});
		expect(await store.loadSettings()).toEqual({
			...DEFAULTS,
			loggingEnabled: true,
		});
	});

	it('treats garbage as defaults rather than throwing', async () => {
		const { store } = createStore('not-an-object');
		expect(await store.loadSettings()).toEqual(DEFAULTS);
	});

	it('normalizes collapsePlainComments to boolean with false default', async () => {
		const enabled = createStore({ settings: { collapsePlainComments: true } });
		expect((await enabled.store.loadSettings()).collapsePlainComments).toBe(true);

		const invalid = createStore({ settings: { collapsePlainComments: 'yes' } });
		expect((await invalid.store.loadSettings()).collapsePlainComments).toBe(false);

		const mergedWithTrueDefault = mergeSettings(
			{ ...DEFAULTS, collapsePlainComments: true },
			{},
		);
		expect(mergedWithTrueDefault.collapsePlainComments).toBe(true);
	});

	it('normalizes autoFormatCodeBlocks to boolean with false default', async () => {
		const enabled = createStore({ settings: { autoFormatCodeBlocks: true } });
		expect((await enabled.store.loadSettings()).autoFormatCodeBlocks).toBe(true);

		const invalid = createStore({ settings: { autoFormatCodeBlocks: 'yes' } });
		expect((await invalid.store.loadSettings()).autoFormatCodeBlocks).toBe(false);
	});

	it('normalizes valid rhizomeFolder paths and falls back to ◊Rhizome for vault root, traversal, or dot-folders', async () => {
		const valid = createStore({
			settings: {
				rhizomeFolder: '  /System/Rhizome/ ',
			},
		});
		expect(await valid.store.loadSettings()).toEqual({
			...DEFAULTS,
			rhizomeFolder: 'System/Rhizome',
		});

		for (const bad of ['', '   ', '/', '///', '../escape', '.hidden/Rhizome', 'foo:bar']) {
			const invalid = createStore({ settings: { rhizomeFolder: bad } });
			expect((await invalid.store.loadSettings()).rhizomeFolder).toBe('◊Rhizome');
		}
	});

	it('preserves valid newNoteDefaultFolderRung values, migrates legacy vaultRoot -> fallback, and falls back to notebookNavigator when invalid', async () => {
		const valid = createStore({ settings: { newNoteDefaultFolderRung: 'activeNote' } });
		expect((await valid.store.loadSettings()).newNoteDefaultFolderRung).toBe('activeNote');

		const fallbackRung = createStore({ settings: { newNoteDefaultFolderRung: 'fallback' } });
		expect((await fallbackRung.store.loadSettings()).newNoteDefaultFolderRung).toBe('fallback');

		const legacyVaultRoot = createStore({
			settings: { newNoteDefaultFolderRung: 'vaultRoot' },
		});
		expect((await legacyVaultRoot.store.loadSettings()).newNoteDefaultFolderRung).toBe(
			'fallback',
		);

		const invalid = createStore({ settings: { newNoteDefaultFolderRung: 'unknownRung' } });
		expect((await invalid.store.loadSettings()).newNoteDefaultFolderRung).toBe(
			'notebookNavigator',
		);
	});

	it('normalizes newNoteFallbackFolder and degrades it to vault root when rhizomeFolder moves onto or above it', async () => {
		const valid = createStore(
			{ settings: { newNoteFallbackFolder: '  /Inbox/Uncreated/  ' } },
			'mock-config',
		);
		expect((await valid.store.loadSettings()).newNoteFallbackFolder).toBe('Inbox/Uncreated');

		const slashRoot = createStore({ settings: { newNoteFallbackFolder: '/' } }, 'mock-config');
		expect((await slashRoot.store.loadSettings()).newNoteFallbackFolder).toBe('');

		// Parent folder above a nested rhizomeFolder is valid
		const parentAboveRhizome = mergeSettings(
			DEFAULTS,
			{ rhizomeFolder: 'System/Rhizome', newNoteFallbackFolder: 'System' },
			'mock-config',
		);
		expect(parentAboveRhizome.newNoteFallbackFolder).toBe('System');

		// Moving rhizomeFolder onto or above newNoteFallbackFolder degrades it to ""
		const degradedExact = mergeSettings(
			DEFAULTS,
			{ rhizomeFolder: 'Inbox', newNoteFallbackFolder: 'Inbox' },
			'mock-config',
		);
		expect(degradedExact.newNoteFallbackFolder).toBe('');

		const degradedSubtree = mergeSettings(
			DEFAULTS,
			{ rhizomeFolder: 'Inbox', newNoteFallbackFolder: 'Inbox/Uncreated' },
			'mock-config',
		);
		expect(degradedSubtree.newNoteFallbackFolder).toBe('');
	});

	it('normalizes excludedFolders, deduplicates exact case-sensitive prefixes while keeping nested entries, and drops invalid or configDir-overlapping entries', async () => {
		const { store } = createStore(
			{
				settings: {
					excludedFolders: [
						'  /Documentation//Guides/  ',
						'Test',
						'Test/branch-0',
						'\\Test\\',
						'test',
						'Archive\u00A02025',
						'',
						'   ',
						'/',
						'///',
						'.',
						'..',
						'../escape',
						'.hidden',
						'Notes/.secret',
						'Trailing.',
						'bad:char',
						'https://example.com/foo',
						'C:\\Windows',
						'ctrl\x00char',
						'mock-config',
						'MOCK-CONFIG/plugins',
						123,
						null,
						{},
					],
				},
			},
			'mock-config',
		);

		const loaded = await store.loadSettings();
		expect(loaded.excludedFolders).toEqual([
			'Archive 2025',
			'Documentation/Guides',
			'Test',
			'test',
			'Test/branch-0',
		]);
		expect(Object.isFrozen(loaded.excludedFolders)).toBe(true);

		// Also reject parent folders that enclose a nested configDir
		const nestedCfgMerged = mergeSettings(
			DEFAULTS,
			{ excludedFolders: ['System', 'System/Obsidian/plugins', 'Valid'] },
			'System/Obsidian',
		);
		expect(nestedCfgMerged.excludedFolders).toEqual(['Valid']);

		// Non-array excludedFolders falls back to defaults and remains frozen
		const nonArray = mergeSettings(
			{ ...DEFAULTS, excludedFolders: ['  /Fallback/  '] },
			{ excludedFolders: 'not-an-array' },
			'mock-config',
		);
		expect(nonArray.excludedFolders).toEqual(['Fallback']);
		expect(Object.isFrozen(nonArray.excludedFolders)).toBe(true);

		const garbage = mergeSettings(
			{ ...DEFAULTS, excludedFolders: ['  /Fallback/  ', 'mock-config'] },
			null,
			'mock-config',
		);
		expect(garbage.excludedFolders).toEqual(['Fallback']);
		expect(Object.isFrozen(garbage.excludedFolders)).toBe(true);
	});
});

describe('folder-paths excluded-folder helpers', () => {
	it('validates and normalizes individual excluded folder candidates', () => {
		expect(validateExcludedFolderPath('Documentation', 'mock-config')).toBeUndefined();
		expect(validateExcludedFolderPath('  \\Archive/2025/ ', 'mock-config')).toBeUndefined();
		expect(normalizeExcludedFolderPath('  \\Archive/2025/ ', 'mock-config')).toBe(
			'Archive/2025',
		);

		for (const invalid of [
			'',
			'/',
			'.',
			'..',
			'.obsidian',
			'mock-config',
			'mock-config/plugins',
			'bad?name',
			42,
		]) {
			expect(typeof validateExcludedFolderPath(invalid, 'mock-config')).toBe('string');
			expect(normalizeExcludedFolderPath(invalid, 'mock-config')).toBeNull();
		}

		expect(normalizeExcludedFolders(['A', 'A/', 'B'], [], 'mock-config')).toEqual(['A', 'B']);
		expect(
			normalizeExcludedFolders(
				['Projects/Sprint 10', 'Projects/Sprint 2', 'Projects'],
				[],
				'mock-config',
			),
		).toEqual(['Projects', 'Projects/Sprint 2', 'Projects/Sprint 10']);
	});

	it('normalizes templateMappings naturally, deduplicates folders case-insensitively, and preserves mappings across intermediate rhizomeFolder keystrokes', async () => {
		const { store } = createStore(
			{
				settings: {
					templateMappings: [
						{ folder: 'Projects/Sprint 10', template: '◊Rhizome/templates/Sprint.md' },
						{ folder: 'projects/sprint 2', template: 'SprintTwo' },
						{ folder: 'Projects', template: 'OldProject' },
						{ folder: 'PROJECTS', template: '  /Project/  ' },
						{ folder: '/', template: 'Ignored' },
						{ folder: 'mock-config/sub', template: 'Ignored' },
						{ folder: 'Valid', template: '../escape' },
					],
				},
			},
			'mock-config',
		);
		const loaded = await store.loadSettings();
		expect(loaded.templateMappings).toEqual([
			{ folder: 'PROJECTS', template: 'Project' },
			{ folder: 'projects/sprint 2', template: 'SprintTwo' },
			{ folder: 'Projects/Sprint 10', template: 'Sprint' },
		]);
		expect(Object.isFrozen(loaded.templateMappings)).toBe(true);

		// Legacy plain-record migration shape
		const fromRecord = mergeSettings(
			DEFAULTS,
			{ templateMappings: { 'Inbox/2026': 'Daily.md', Inbox: 'Capture' } },
			'mock-config',
		);
		expect(fromRecord.templateMappings).toEqual([
			{ folder: 'Inbox', template: 'Capture' },
			{ folder: 'Inbox/2026', template: 'Daily' },
		]);

		// Intermediate rhizomeFolder keystroke ("Templates" on the way to "TemplatesStore") does NOT wipe templateMappings
		const midTyping = mergeSettings(
			DEFAULTS,
			{
				rhizomeFolder: 'Templates',
				templateMappings: [{ folder: 'Templates/Projects', template: 'Project' }],
			},
			'mock-config',
		);
		expect(midTyping.templateMappings).toEqual([
			{ folder: 'Templates/Projects', template: 'Project' },
		]);
	});

	it('matches vault paths against excludedFolders with exact case-sensitive segment boundaries', () => {
		const excluded = ['Documentation', 'Test/branch-0'];

		expect(isPathInExcludedFolders('Documentation/a.md', excluded)).toBe(true);
		expect(isPathInExcludedFolders('Documentation/sub/a.md', excluded)).toBe(true);
		expect(isPathInExcludedFolders('  \\Documentation\\sub//a.md  ', excluded)).toBe(true);
		expect(isPathInExcludedFolders('\tDocumentation/a.md\n', excluded)).toBe(true);
		expect(isPathInExcludedFolders('\u3000Documentation/a.md\u3000', excluded)).toBe(true);
		expect(isPathInExcludedFolders('Test/branch-0/note.md', excluded)).toBe(true);
		expect(isPathInExcludedFolders('◊Rhizome/sub/a.md', ['◊Rhizome'])).toBe(true);

		// Root file with same stem, sibling prefix, non-root segment, exact folder name, and wrong case do NOT match
		expect(isPathInExcludedFolders('Documentation.md', excluded)).toBe(false);
		expect(isPathInExcludedFolders('Documentation', excluded)).toBe(false);
		expect(isPathInExcludedFolders('DocumentationExtra/a.md', excluded)).toBe(false);
		expect(isPathInExcludedFolders('Notes/Documentation/a.md', excluded)).toBe(false);
		expect(isPathInExcludedFolders('documentation/a.md', excluded)).toBe(false);
		expect(isPathInExcludedFolders('Test/other.md', excluded)).toBe(false);
		expect(isPathInExcludedFolders('Test/branch-01/note.md', excluded)).toBe(false);

		expect(isPathInExcludedFolders('Documentation/a.md', [])).toBe(false);
		expect(isPathInExcludedFolders(null, excluded)).toBe(false);
		expect(isPathInExcludedFolders('   /   ', excluded)).toBe(false);
	});
	it('validates and normalizes fallback folder paths (accepting "" and "/" as vault root, non-existent folders, and rejecting dot/configDir/rhizomeFolder subtrees)', () => {
		expect(validateFallbackFolderPath('', '◊Rhizome', 'mock-config')).toBeUndefined();
		expect(validateFallbackFolderPath('/', '◊Rhizome', 'mock-config')).toBeUndefined();
		expect(validateFallbackFolderPath('  /  ', '◊Rhizome', 'mock-config')).toBeUndefined();
		expect(
			validateFallbackFolderPath('Inbox/Uncreated/Sub', '◊Rhizome', 'mock-config'),
		).toBeUndefined();
		expect(
			validateFallbackFolderPath('System', 'System/Rhizome', 'mock-config'),
		).toBeUndefined();
		expect(
			validateFallbackFolderPath('System', '◊Rhizome', 'System/obsidian-config'),
		).toBeUndefined();
		expect(normalizeFallbackFolderPath('System', '◊Rhizome', 'System/obsidian-config')).toBe(
			'System',
		);
		expect(
			typeof validateFallbackFolderPath(
				'System/obsidian-config',
				'◊Rhizome',
				'System/obsidian-config',
			),
		).toBe('string');

		expect(normalizeFallbackFolderPath('', '◊Rhizome', 'mock-config')).toBe('');
		expect(normalizeFallbackFolderPath('/', '◊Rhizome', 'mock-config')).toBe('');
		expect(
			normalizeFallbackFolderPath('  /Inbox//Uncreated/ ', '◊Rhizome', 'mock-config'),
		).toBe('Inbox/Uncreated');

		for (const bad of [
			'.',
			'..',
			'../outside',
			'.obsidian',
			'Notes/.hidden',
			'Trailing.',
			'mock-config',
			'MOCK-CONFIG/plugins',
			'◊Rhizome',
			'◊rhizome/templates',
			'◊Rhizome/logs',
			'bad:name',
			'ctrl\x00char',
			'//',
			123,
			null,
		]) {
			expect(typeof validateFallbackFolderPath(bad, '◊Rhizome', 'mock-config')).toBe(
				'string',
			);
			expect(normalizeFallbackFolderPath(bad, '◊Rhizome', 'mock-config')).toBe('');
		}
	});
});

describe('PluginDataStore.saveSettings', () => {
	it('persists the full settings object under the settings key', async () => {
		const { data, store } = createStore();
		await store.saveSettings({ ...DEFAULTS, loggingEnabled: true });
		const written = data.writes[0] as PluginData;
		expect(written.settings.loggingEnabled).toBe(true);
	});

	it('concurrent settings saves are serialized in order', async () => {
		const { data, store } = createStore();
		await Promise.all([
			store.saveSettings({ ...DEFAULTS, loggingEnabled: true }),
			store.saveSettings({ ...DEFAULTS, rhizomeFolder: 'Custom/Rhizome' }),
		]);
		const last = data.writes[data.writes.length - 1] as PluginData;
		expect(last.settings.rhizomeFolder).toBe('Custom/Rhizome');
		expect(data.writes).toHaveLength(2);
	});

	it('a failed write rejects the caller but does not poison the queue', async () => {
		let failNext = true;
		const data = createInMemoryPluginData();
		const store = new PluginDataStore(
			data.loadData,
			async (value) => {
				if (failNext) {
					failNext = false;
					throw new Error('disk full');
				}
				await data.saveData(value);
			},
			DEFAULTS,
		);
		await expect(store.saveSettings({ ...DEFAULTS, loggingEnabled: true })).rejects.toThrow(
			'disk full',
		);
		await store.saveSettings({ ...DEFAULTS, rhizomeFolder: 'Custom/Rhizome' });
		expect(data.writes).toHaveLength(1);
		expect((data.writes[0] as PluginData).settings.rhizomeFolder).toBe('Custom/Rhizome');
	});

	it('logs source: datastore and refuses to overwrite corrupt or unreadable data.json with defaults until disk recovers', async () => {
		const logs: Array<{ level: string; message: string; meta: Record<string, unknown> }> = [];
		const logger = {
			log(level: string, message: string, meta?: Record<string, unknown>) {
				logs.push({ level, message, meta: meta ?? {} });
			},
		};

		for (const corruptPayload of ['half-synced-string', [1, 2, 3], 42, { settings: 'bad' }]) {
			logs.length = 0;
			let diskValue: unknown = corruptPayload;
			const writes: unknown[] = [];
			const store = new PluginDataStore(
				async () => diskValue,
				async (val) => {
					writes.push(val);
					diskValue = val;
				},
				DEFAULTS,
				logger,
				'mock-config',
			);

			// 1. Initial load falls back to DEFAULTS in memory, logs source: 'datastore', and does NOT write
			const initial = await store.loadSettings();
			expect(initial).toEqual(DEFAULTS);
			expect(writes).toEqual([]);
			expect(logs.some((l) => l.meta['source'] === 'datastore')).toBe(true);

			// 2. Subsequent saveSettings while disk is still corrupt refuses to clobber data.json
			await store.saveSettings({ ...DEFAULTS, loggingEnabled: true });
			expect(writes).toEqual([]);
			expect(diskValue).toBe(corruptPayload);

			// 3. Once sync finishes delivering valid JSON on disk, user saveSettings succeeds and preserves unknown top-level keys
			diskValue = {
				settings: { rhizomeFolder: 'SyncedFolder', excludedFolders: ['Archive'] },
				extraPluginKey: 'keep-me',
			};
			await store.saveSettings({ ...DEFAULTS, rhizomeFolder: 'UserExplicit' });
			expect(writes).toHaveLength(1);
			expect(writes[0]).toEqual({
				settings: { ...DEFAULTS, rhizomeFolder: 'UserExplicit' },
				extraPluginKey: 'keep-me',
			});
		}

		// Also verify thrown SyntaxError from loadData() never crashes loadSettings() and never clobbers disk
		logs.length = 0;
		let throwOnLoad = true;
		const thrownWrites: unknown[] = [];
		const throwingStore = new PluginDataStore(
			async () => {
				if (throwOnLoad) throw new SyntaxError('Unexpected end of JSON input');
				return { settings: { rhizomeFolder: 'Recovered' } };
			},
			async (val) => {
				thrownWrites.push(val);
			},
			DEFAULTS,
			logger,
		);
		expect(await throwingStore.loadSettings()).toEqual(DEFAULTS);
		expect(logs.some((l) => l.meta['source'] === 'datastore')).toBe(true);
		await throwingStore.saveSettings({ ...DEFAULTS, collapsePlainComments: true });
		expect(thrownWrites).toEqual([]);

		// Recover via reloadExternalSettings
		throwOnLoad = false;
		const reloadRes = await throwingStore.reloadExternalSettings(DEFAULTS);
		expect(reloadRes.skippedCorrupt).toBe(false);
		expect(reloadRes.changed).toBe(true);
		expect(reloadRes.current.rhizomeFolder).toBe('Recovered');
	});

	it('serializes reloadExternalSettings against in-flight saveSettings and preserves cached settings if sync delivers a half-written payload', async () => {
		const logs: Array<{ meta?: Record<string, unknown> }> = [];
		let diskData: unknown = { settings: { rhizomeFolder: 'Initial' } };
		let releaseSave!: () => void;
		const saveGate = new Promise<void>((resolve) => {
			releaseSave = resolve;
		});
		let blockNextSave = true;
		const events: string[] = [];

		const store = new PluginDataStore(
			async () => {
				events.push('load');
				return diskData;
			},
			async (val) => {
				events.push('save:start');
				if (blockNextSave) {
					blockNextSave = false;
					await saveGate;
				}
				diskData = val;
				events.push('save:done');
			},
			DEFAULTS,
			{
				log(_lvl, _msg, meta) {
					logs.push({ meta });
				},
			},
		);

		const loaded = await store.loadSettings();
		expect(loaded.rhizomeFolder).toBe('Initial');
		events.length = 0;

		const savePromise = store.saveSettings({ ...loaded, loggingEnabled: true });
		const reloadPromise = store.reloadExternalSettings(loaded);
		await new Promise((r) => setTimeout(r, 5));
		// reloadExternalSettings must wait behind the in-flight saveSettings write
		expect(events).toEqual(['save:start']);

		releaseSave();
		await savePromise;
		const afterSaveReload = await reloadPromise;
		expect(events).toEqual(['save:start', 'save:done', 'load']);
		expect(afterSaveReload.current.loggingEnabled).toBe(true);

		// Now simulate an external sync update followed by a local save: cached must reflect external sync
		diskData = {
			settings: {
				rhizomeFolder: 'RemoteSync',
				excludedFolders: ['Secret'],
				loggingEnabled: true,
			},
		};
		const synced = await store.reloadExternalSettings(afterSaveReload.current);
		expect(synced.changed).toBe(true);
		expect(synced.current.rhizomeFolder).toBe('RemoteSync');
		expect(synced.current.excludedFolders).toEqual(['Secret']);

		// Mid-session half-synced corrupt payload keeps synced.current intact and blocks clobbering
		diskData = '{half-written-json';
		const corruptReload = await store.reloadExternalSettings(synced.current);
		expect(corruptReload.skippedCorrupt).toBe(true);
		expect(corruptReload.changed).toBe(false);
		expect(corruptReload.current).toEqual(synced.current);
		expect(logs.some((l) => l.meta?.['source'] === 'datastore')).toBe(true);
	});

	it('serializes initial loadSettings() against concurrent save/reload and isolates cached settings from in-place caller mutation', async () => {
		let diskData: unknown = { settings: { rhizomeFolder: 'BootDisk', loggingEnabled: false } };
		let releaseInitialRead!: () => void;
		const initialGate = new Promise<void>((resolve) => {
			releaseInitialRead = resolve;
		});
		let gateFirstLoad = true;
		const store = new PluginDataStore(
			async () => {
				if (gateFirstLoad) {
					gateFirstLoad = false;
					await initialGate;
				}
				return diskData;
			},
			async (val) => {
				diskData = val;
			},
			DEFAULTS,
		);

		const bootPromise = store.loadSettings();
		// Issue saveSettings while initial loadSettings is still awaiting loadData()
		const saveDuringBoot = store.saveSettings({
			...DEFAULTS,
			rhizomeFolder: 'SavedDuringBoot',
		});

		releaseInitialRead();
		const bootRes = await bootPromise;
		await saveDuringBoot;

		expect(bootRes.rhizomeFolder).toBe('BootDisk');
		expect((await store.loadSettings()).rhizomeFolder).toBe('SavedDuringBoot');

		// Mutate returned settings object in place (mirroring DiagnosticsLoggingModal)
		const returned = await store.loadSettings();
		(returned as { loggingEnabled: boolean }).loggingEnabled = true;

		// Disk still has loggingEnabled: false; reloadExternalSettings with disk loggingEnabled: true MUST detect changed === true!
		diskData = { settings: { rhizomeFolder: 'SavedDuringBoot', loggingEnabled: true } };
		const extRes = await store.reloadExternalSettings(DEFAULTS);
		expect(extRes.previous.loggingEnabled).toBe(false);
		expect(extRes.changed).toBe(true);
	});
});
