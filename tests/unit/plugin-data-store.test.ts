import { describe, expect, it } from 'vitest';
import {
	isPathInExcludedFolders,
	normalizeExcludedFolderPath,
	normalizeExcludedFolders,
	validateExcludedFolderPath,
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
	excludedFolders: Object.freeze([]),
	loggingEnabled: false,
	logLevel: 'warn',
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
			logLevel: 'debug',
		});
	});

	it('falls back to the default logLevel when a legacy or invalid logLevel is persisted', async () => {
		const { store } = createStore({
			settings: { loggingEnabled: true, logLevel: 'info' },
		});
		expect(await store.loadSettings()).toEqual({
			...DEFAULTS,
			loggingEnabled: true,
			logLevel: 'warn',
		});
	});

	it('treats garbage as defaults rather than throwing', async () => {
		const { store } = createStore('not-an-object');
		expect(await store.loadSettings()).toEqual(DEFAULTS);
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

	it('preserves valid newNoteDefaultFolderRung values and falls back to notebookNavigator when invalid', async () => {
		const valid = createStore({ settings: { newNoteDefaultFolderRung: 'activeNote' } });
		expect((await valid.store.loadSettings()).newNoteDefaultFolderRung).toBe('activeNote');

		const invalid = createStore({ settings: { newNoteDefaultFolderRung: 'unknownRung' } });
		expect((await invalid.store.loadSettings()).newNoteDefaultFolderRung).toBe(
			'notebookNavigator',
		);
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
			'Documentation/Guides',
			'Test',
			'Test/branch-0',
			'test',
			'Archive 2025',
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
			store.saveSettings({ ...DEFAULTS, loggingEnabled: true, logLevel: 'debug' }),
		]);
		const last = data.writes[data.writes.length - 1] as PluginData;
		expect(last.settings.logLevel).toBe('debug');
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
		await store.saveSettings({ ...DEFAULTS, logLevel: 'debug' });
		expect(data.writes).toHaveLength(1);
		expect((data.writes[0] as PluginData).settings.logLevel).toBe('debug');
	});
});
