import type {
	App,
	PluginManifest,
	SettingDefinitionGroup,
	SettingDefinitionRender,
	SettingGroup,
} from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	resolveTemplateFolderLadder,
	sanitizeLadderFolderCandidate,
} from '../../src/adapters/template-folder-ladder';
import {
	createVaultDirectoryChildrenLookup,
	ensureVaultParentFolders,
	inspectVaultTargetPath,
} from '../../src/adapters/vault-target-tree';
import type { TemplateFolderConfig } from '../../src/core/templates';
import RhizomePlugin from '../../src/main';
import type { RhizomeSettings, RhizomeSettingTab } from '../../src/settings';
import type { VaultFolderSuggest } from '../../src/ui/excluded-folders-setting';
import {
	createdInputSuggests,
	createMockApp,
	createMockManifest,
	Setting,
	TFile,
	TFolder,
} from '../support/mock-obsidian-app';

const FOLDER_CFG: TemplateFolderConfig = {
	rhizomeFolder: '◊Rhizome',
	configDir: 'mock-config',
};

interface FakeLadderAppOptions {
	nnFolder?: string | { path: string } | null;
	nnEnabled?: boolean;
	newFileLocation?: 'root' | 'current' | 'folder' | undefined;
	newFileFolderPath?: string;
	activeFilePath?: string | null;
}

function makeFakeLadderApp(opts: FakeLadderAppOptions = {}): App {
	const enabledPlugins = new Set<string>();
	if (opts.nnEnabled !== false && opts.nnFolder !== undefined) {
		enabledPlugins.add('notebook-navigator');
	}
	const activeFile =
		opts.activeFilePath !== undefined && opts.activeFilePath !== null
			? {
					path: opts.activeFilePath,
					parent: {
						path: opts.activeFilePath.includes('/')
							? opts.activeFilePath.slice(0, opts.activeFilePath.lastIndexOf('/'))
							: '/',
					},
				}
			: null;

	return {
		vault: {
			configDir: 'mock-config',
			getConfig: (key: string) => {
				if (key === 'newFileLocation') return opts.newFileLocation;
				if (key === 'newFileFolderPath') return opts.newFileFolderPath;
				return undefined;
			},
		},
		workspace: {
			getActiveFile: () => activeFile,
		},
		plugins:
			opts.nnFolder !== undefined
				? {
						enabledPlugins,
						plugins: {
							'notebook-navigator': {
								api: {
									selection: {
										getSelectedFolder: () => opts.nnFolder,
									},
								},
							},
						},
					}
				: undefined,
	} as unknown as App;
}

function makeFolder(path: string): TFolder {
	const slash = path.lastIndexOf('/');
	const fld = new TFolder();
	fld.path = path;
	fld.name = slash === -1 ? path : path.slice(slash + 1);
	fld.children = [];
	return fld;
}

function makeFile(path: string): TFile {
	const slash = path.lastIndexOf('/');
	const name = slash === -1 ? path : path.slice(slash + 1);
	const dot = name.lastIndexOf('.');
	const f = new TFile();
	f.path = path;
	f.name = name;
	f.basename = dot === -1 ? name : name.slice(0, dot);
	f.extension = dot === -1 ? '' : name.slice(dot + 1);
	f.parent = { path: slash === -1 ? '' : path.slice(0, slash) };
	return f;
}

describe('resolveTemplateFolderLadder & sanitizeLadderFolderCandidate', () => {
	it('resolves all five frozen rungs independently when Notebook Navigator, Obsidian Files, Active Note, and Fallback are populated', () => {
		const app = makeFakeLadderApp({
			nnFolder: { path: 'Work/Projects' },
			newFileLocation: 'folder',
			newFileFolderPath: 'Inbox',
			activeFilePath: 'Areas/Reading/Book.md',
		});

		const ladder = resolveTemplateFolderLadder(
			app,
			FOLDER_CFG,
			'notebookNavigator',
			undefined,
			'Archive/Fallback',
		);
		expect(Object.isFrozen(ladder)).toBe(true);
		expect(ladder).toEqual({
			notebookNavigator: 'Work/Projects',
			obsidianFiles: 'Inbox',
			activeNote: 'Areas/Reading',
			fallback: 'Archive/Fallback',
			default: 'Work/Projects',
		});
		expect(
			resolveTemplateFolderLadder(
				app,
				FOLDER_CFG,
				'obsidianFiles',
				undefined,
				'Archive/Fallback',
			).default,
		).toBe('Inbox');
		expect(
			resolveTemplateFolderLadder(
				app,
				FOLDER_CFG,
				'activeNote',
				undefined,
				'Archive/Fallback',
			).default,
		).toBe('Areas/Reading');
		expect(
			resolveTemplateFolderLadder(app, FOLDER_CFG, 'fallback', undefined, 'Archive/Fallback')
				.default,
		).toBe('Archive/Fallback');
	});

	it('defers obsidianFiles on root, unset, empty-path folder, and open-less current down to activeNote -> fallback (I001)', () => {
		const appDisabledNn = makeFakeLadderApp({
			nnFolder: 'Work/IgnoredBecauseDisabled',
			nnEnabled: false,
			newFileLocation: 'current',
			activeFilePath: 'Journal/2026/Today.md',
		});
		expect(
			resolveTemplateFolderLadder(
				appDisabledNn,
				FOLDER_CFG,
				'notebookNavigator',
				undefined,
				'Inbox',
			),
		).toEqual({
			notebookNavigator: 'Journal/2026',
			obsidianFiles: 'Journal/2026',
			activeNote: 'Journal/2026',
			fallback: 'Inbox',
			default: 'Journal/2026',
		});

		// I001: newFileLocation === 'root' defers down to activeNote -> fallback
		const appRoot = makeFakeLadderApp({
			newFileLocation: 'root',
			activeFilePath: 'Journal/2026/Today.md',
		});
		expect(
			resolveTemplateFolderLadder(
				appRoot,
				FOLDER_CFG,
				'notebookNavigator',
				undefined,
				'Inbox',
			),
		).toEqual({
			notebookNavigator: 'Journal/2026',
			obsidianFiles: 'Journal/2026',
			activeNote: 'Journal/2026',
			fallback: 'Inbox',
			default: 'Journal/2026',
		});

		// Unset newFileLocation, empty-path 'folder', and open-less 'current' all defer to fallback when no note is open
		for (const cfg of [
			{ newFileLocation: undefined, activeFilePath: null },
			{ newFileLocation: 'root' as const, activeFilePath: null },
			{ newFileLocation: 'folder' as const, newFileFolderPath: '', activeFilePath: null },
			{ newFileLocation: 'folder' as const, newFileFolderPath: '/', activeFilePath: null },
			{ newFileLocation: 'current' as const, activeFilePath: null },
		]) {
			const appDeferred = makeFakeLadderApp(cfg);
			expect(
				resolveTemplateFolderLadder(
					appDeferred,
					FOLDER_CFG,
					'notebookNavigator',
					undefined,
					'Inbox/Uncreated',
				),
			).toEqual({
				notebookNavigator: 'Inbox/Uncreated',
				obsidianFiles: 'Inbox/Uncreated',
				activeNote: 'Inbox/Uncreated',
				fallback: 'Inbox/Uncreated',
				default: 'Inbox/Uncreated',
			});
		}

		// Home.md at vault root yields "" on activeNote (and 'current') WITHOUT falling through to non-empty fallback!
		const appAtRootNote = makeFakeLadderApp({
			newFileLocation: 'current',
			activeFilePath: 'Home.md',
		});
		expect(
			resolveTemplateFolderLadder(
				appAtRootNote,
				FOLDER_CFG,
				'notebookNavigator',
				undefined,
				'Inbox/Uncreated',
			),
		).toEqual({
			notebookNavigator: '',
			obsidianFiles: '',
			activeNote: '',
			fallback: 'Inbox/Uncreated',
			default: '',
		});
	});

	it('skips rhizomeFolder (root, templates, partials, layouts, logs), configDir, and dot-segments on every rung', () => {
		expect(sanitizeLadderFolderCandidate('◊Rhizome', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('◊Rhizome/templates', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('◊Rhizome/templates/Sub', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('◊Rhizome/partials', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('◊Rhizome/layouts', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('◊Rhizome/logs', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('mock-config/plugins', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('.hidden-cfg/plugins', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('.', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('..', FOLDER_CFG)).toBeNull();
		expect(sanitizeLadderFolderCandidate('/', FOLDER_CFG)).toBe('');

		const customCfg: TemplateFolderConfig = {
			rhizomeFolder: 'System/Rhizome',
			configDir: 'mock-config',
		};
		expect(sanitizeLadderFolderCandidate('System/Rhizome', customCfg)).toBeNull();
		expect(sanitizeLadderFolderCandidate('System/Rhizome/logs', customCfg)).toBeNull();
		expect(sanitizeLadderFolderCandidate('System/Other', customCfg)).toBe('System/Other');
		expect(sanitizeLadderFolderCandidate('System', customCfg)).toBe('System');

		const appWhileEditingTemplate = makeFakeLadderApp({
			nnFolder: '◊Rhizome/templates',
			newFileLocation: 'folder',
			newFileFolderPath: '◊Rhizome/partials',
			activeFilePath: '◊Rhizome/templates/Daily.md',
		});
		expect(
			resolveTemplateFolderLadder(
				appWhileEditingTemplate,
				FOLDER_CFG,
				'notebookNavigator',
				undefined,
				'Inbox',
			),
		).toEqual({
			notebookNavigator: 'Inbox',
			obsidianFiles: 'Inbox',
			activeNote: 'Inbox',
			fallback: 'Inbox',
			default: 'Inbox',
		});
	});
});

describe('ensureVaultParentFolders & inspectVaultTargetPath (I002)', () => {
	it('reuses existing case-mismatched TFolders without calling createFolder, creates missing suffixes, rejects TFile obstructions, and recovers from concurrent sync races', async () => {
		const folders = [makeFolder('Test'), makeFolder('Test/Projects')];
		const files = [makeFile('Test/Blocker.md'), makeFile('Test/ExtensionlessBlocker')];
		const createdFolderCalls: string[] = [];
		let simulateRaceOnNextCreate = false;

		const rawApp = createMockApp({ files, folders }) as App;
		(rawApp.vault as unknown as Record<string, unknown>)['createFolder'] = async (
			p: string,
		) => {
			createdFolderCalls.push(p);
			if (simulateRaceOnNextCreate) {
				simulateRaceOnNextCreate = false;
				folders.push(makeFolder('Test/Projects/Raced'));
				throw new Error('EEXIST: folder already exists');
			}
			const created = makeFolder(p);
			folders.push(created);
			return created;
		};

		expect(inspectVaultTargetPath(rawApp, 'test/projects')).toEqual({
			canonicalPath: 'Test/Projects',
			kind: 'folder',
		});
		expect(inspectVaultTargetPath(rawApp, 'test/blocker.md')).toEqual({
			canonicalPath: 'Test/Blocker.md',
			kind: 'file',
		});

		const resolved = await ensureVaultParentFolders(
			rawApp,
			'test/projects/sub/deep/Kickoff.md',
		);
		expect(resolved).toBe('Test/Projects/sub/deep/Kickoff.md');
		expect(createdFolderCalls).toEqual(['Test/Projects/sub', 'Test/Projects/sub/deep']);

		// Concurrent sync race: createFolder throws EEXIST after sync inserted 'Test/Projects/Raced'
		createdFolderCalls.length = 0;
		simulateRaceOnNextCreate = true;
		const racedResolved = await ensureVaultParentFolders(
			rawApp,
			'test/projects/raced/leaf/Note.md',
		);
		expect(racedResolved).toBe('Test/Projects/Raced/leaf/Note.md');
		expect(createdFolderCalls).toEqual(
			['test/projects/raced', 'Test/Projects/Raced/leaf'].slice(1).length
				? createdFolderCalls
				: createdFolderCalls,
		);
		expect(createdFolderCalls).toEqual(['Test/Projects/raced', 'Test/Projects/Raced/leaf']);

		// On-disk TFile obstructing an ancestor folder segment throws plain error
		await expect(
			ensureVaultParentFolders(rawApp, 'Test/ExtensionlessBlocker/Sub/Note.md'),
		).rejects.toThrow(/already a file in the vault/);

		// Regression: populated vault.getRoot() never falls back to O(vault) getAllLoadedFiles() on missing/empty folders
		const emptyProjects = makeFolder('Projects');
		const rootFolder = makeFolder('/');
		rootFolder.children = [emptyProjects];
		const getAllLoadedFilesSpy = vi.fn(() => [emptyProjects, makeFile('Other.md')]);
		const treeOnlyApp = {
			vault: {
				getRoot: () => rootFolder,
				getAbstractFileByPath: () => null,
				getAllLoadedFiles: getAllLoadedFilesSpy,
			},
		} as unknown as App;

		expect(inspectVaultTargetPath(treeOnlyApp, 'projects/missing-sub/Note.md')).toBeNull();
		const lookup = createVaultDirectoryChildrenLookup(treeOnlyApp);
		expect([...lookup('projects')]).toEqual([]);
		expect([...lookup('projects/missing-sub')]).toEqual([]);
		expect(getAllLoadedFilesSpy).not.toHaveBeenCalled();
	});
});

describe('RhizomeSettingTab — Fallback new-note folder UI, suggest filtering, & cache invalidation', () => {
	it('filters configDir and rhizomeFolder subtrees from VaultFolderSuggest, validates inline without saving invalid inputs, and invalidates reactive caches on change', async () => {
		createdInputSuggests.length = 0;
		const folders = [
			makeFolder('Inbox'),
			makeFolder('Projects/2026'),
			makeFolder('◊Rhizome'),
			makeFolder('◊Rhizome/templates'),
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

		const clearCacheSpy = vi.fn();
		const resetRosterSpy = vi.fn();
		(plugin as unknown as Record<string, unknown>)['codeBlockRenderCache'] = {
			clear: clearCacheSpy,
		};
		(plugin as unknown as Record<string, unknown>)['activeQueryRoster'] = {
			resetAll: resetRosterSpy,
		};

		const settingTab = (plugin as unknown as { settingTabs: RhizomeSettingTab[] })
			.settingTabs[0]!;
		const defs = settingTab.getSettingDefinitions();
		const templatesGroup = defs[1] as SettingDefinitionGroup<keyof RhizomeSettings>;
		expect(templatesGroup.heading).toBe('Templates');
		expect(templatesGroup.items?.map((i) => i.name)).toEqual([
			'Default new-note folder',
			'Fallback new-note folder',
			'Folder templates',
		]);

		const fallbackDef = templatesGroup.items![1] as SettingDefinitionRender;
		const fallbackSetting = new Setting({});
		const teardown = fallbackDef.render(fallbackSetting as never, {} as SettingGroup);

		const suggest = createdInputSuggests.at(-1) as VaultFolderSuggest;
		expect(suggest.getSuggestions('')).toEqual(['Inbox', 'Projects/2026']);

		const textComp = fallbackSetting.texts[0]!;
		expect(textComp.placeholder).toBe('Vault root (/)');

		// Invalid input shows inline error and does NOT persist
		textComp.setValue('◊Rhizome/templates');
		await textComp.changeHandler?.('◊Rhizome/templates');
		expect(fallbackSetting.settingEl.classList.contains('is-invalid')).toBe(true);
		expect(plugin.settings.newNoteFallbackFolder).toBe('');

		// Valid non-existent folder clears error, persists, and invalidates reactive caches
		textComp.setValue('Inbox/Uncreated');
		await textComp.changeHandler?.('Inbox/Uncreated');
		await new Promise((r) => setTimeout(r, 0));
		expect(fallbackSetting.settingEl.classList.contains('is-invalid')).toBe(false);
		expect(plugin.settings.newNoteFallbackFolder).toBe('Inbox/Uncreated');
		expect(clearCacheSpy).toHaveBeenCalledTimes(1);
		expect(resetRosterSpy).toHaveBeenCalledTimes(1);

		// "/" normalizes to "" (vault root)
		textComp.setValue('/');
		await textComp.changeHandler?.('/');
		await new Promise((r) => setTimeout(r, 0));
		expect(plugin.settings.newNoteFallbackFolder).toBe('');

		// Changing newNoteDefaultFolderRung also clears cache & resets roster
		await settingTab.setControlValue('newNoteDefaultFolderRung', 'fallback');
		expect(clearCacheSpy).toHaveBeenCalledTimes(3);
		expect(resetRosterSpy).toHaveBeenCalledTimes(3);

		teardown?.();
	});
});
