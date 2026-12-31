import type { App, PluginManifest, SettingDefinitionRender, SettingGroup } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import {
	planRhizomeFolderChangeConsequences,
	validateRhizomeFolderSelection,
	type VaultPathInspection,
} from '../../src/core/templates';
import { mergeSettings, PluginDataStore } from '../../src/adapters/plugin-data-store';
import { ensureRhizomeAuthoringFolders } from '../../src/adapters/rhizome-folder-provisioner';
import RhizomePlugin from '../../src/main';
import { DEFAULT_SETTINGS, type RhizomeSettings } from '../../src/settings';
import { createInMemoryPluginData } from '../support/plugin-data-fake';
import {
	ConfirmationModal,
	createMockApp,
	createMockManifest,
	openedModals,
	Setting,
	TFile,
	TFolder,
} from '../support/mock-obsidian-app';

function createVaultHarness(initialFolders: readonly string[], initialFiles: readonly string[]) {
	const files: TFile[] = initialFiles.map((p) => {
		const f = new TFile();
		f.path = p;
		f.name = p.slice(p.lastIndexOf('/') + 1);
		return f;
	});
	const folders: TFolder[] = initialFolders.map((p) => {
		const d = new TFolder();
		d.path = p;
		d.name = p.slice(p.lastIndexOf('/') + 1);
		return d;
	});
	const createdFolderCalls: string[] = [];
	const app = createMockApp({ files, folders }) as App;
	(app.vault as unknown as Record<string, unknown>)['createFolder'] = async (p: string) => {
		createdFolderCalls.push(p);
		const d = new TFolder();
		d.path = p;
		d.name = p.slice(p.lastIndexOf('/') + 1);
		folders.push(d);
		return d;
	};
	return { app, files, folders, createdFolderCalls };
}

describe('Chunk 5.6e — validateRhizomeFolderSelection & planRhizomeFolderChangeConsequences (@core)', () => {
	it('rejects static path violations as well as case-insensitive on-disk TFile obstructions on root, ancestors, templates, partials, and layouts', () => {
		expect(validateRhizomeFolderSelection('')).toBeTruthy();
		expect(validateRhizomeFolderSelection('../escape')).toBeTruthy();
		expect(
			validateRhizomeFolderSelection('.obsidian', { configDir: '.obsidian' }),
		).toBeTruthy();

		const disk = new Map<string, VaultPathInspection>([
			['system', { canonicalPath: 'System', kind: 'folder' }],
			['system/archive', { canonicalPath: 'System/Archive', kind: 'file' }],
			['notes/rhizome', { canonicalPath: 'Notes/Rhizome', kind: 'file' }],
			['work/rhizome', { canonicalPath: 'Work/Rhizome', kind: 'folder' }],
			['work/rhizome/templates', { canonicalPath: 'Work/Rhizome/Templates', kind: 'file' }],
			['alt/rhizome/partials', { canonicalPath: 'Alt/Rhizome/partials', kind: 'file' }],
			['layoutclash/layouts', { canonicalPath: 'LayoutClash/layouts', kind: 'file' }],
			['clean/rhizome', { canonicalPath: 'Clean/Rhizome', kind: 'folder' }],
			[
				'clean/rhizome/templates',
				{ canonicalPath: 'Clean/Rhizome/Templates', kind: 'folder' },
			],
			// File at logs/ does NOT block authoring folder selection because logs/ is lazy
			['clean/rhizome/logs', { canonicalPath: 'Clean/Rhizome/logs', kind: 'file' }],
		]);
		const inspectVaultPath = (prefix: string) => disk.get(prefix.toLowerCase()) ?? null;

		// Ancestor segment obstructed by a file
		expect(
			validateRhizomeFolderSelection('system/archive/Rhizome', {
				configDir: '.obsidian',
				inspectVaultPath,
			}),
		).toContain('System/Archive');

		// Root itself obstructed by a file
		expect(
			validateRhizomeFolderSelection('notes/rhizome', {
				configDir: '.obsidian',
				inspectVaultPath,
			}),
		).toContain('Notes/Rhizome');

		// Required subfolders obstructed by files
		expect(
			validateRhizomeFolderSelection('Work/Rhizome', {
				configDir: '.obsidian',
				inspectVaultPath,
			}),
		).toContain('Work/Rhizome/Templates');
		expect(
			validateRhizomeFolderSelection('Alt/Rhizome', {
				configDir: '.obsidian',
				inspectVaultPath,
			}),
		).toContain('Alt/Rhizome/partials');
		expect(
			validateRhizomeFolderSelection('LayoutClash', {
				configDir: '.obsidian',
				inspectVaultPath,
			}),
		).toContain('LayoutClash/layouts');

		// Existing folders (including case-mismatched Templates) pass cleanly
		expect(
			validateRhizomeFolderSelection('  /Clean/Rhizome/  ', {
				configDir: '.obsidian',
				inspectVaultPath,
			}),
		).toBeUndefined();
		expect(
			validateRhizomeFolderSelection('BrandNew/Rhizome', {
				configDir: '.obsidian',
				inspectVaultPath,
			}),
		).toBeUndefined();
	});

	it('computes orphaned templateCommandIds and fallback/mapping folder overlaps accurately', () => {
		// Clean switch: all command templates exist in new folder, fallback is vault root "", mappings are outside
		const clean = planRhizomeFolderChangeConsequences({
			nextRhizomeFolder: 'Work/Rhizome',
			configDir: '.obsidian',
			templateCommandIds: { Daily: 'abc12345', 'Projects/Kickoff': 'def67890' },
			nextTemplatesFolderDisplayPaths: new Set(['Daily', 'Projects/Kickoff', 'Extra']),
			currentFallbackFolder: '',
			currentTemplateMappings: [{ folder: 'Projects', template: 'Projects/Kickoff' }],
		});
		expect(clean).toEqual({
			requiresConfirmation: false,
			orphanedCommandDisplayPaths: [],
			overlappingFallbackFolder: null,
			overlappingTemplateMappingFolders: [],
		});

		// Orphaned templateCommandIds + fallback overlap + mapping overlap (case-insensitive)
		const withWarnings = planRhizomeFolderChangeConsequences({
			nextRhizomeFolder: 'System/Templates',
			configDir: '.obsidian',
			templateCommandIds: {
				Meeting: '11111111',
				Daily: '22222222',
				'Sub/Scene': '33333333',
			},
			nextTemplatesFolderDisplayPaths: new Set(['Daily']),
			currentFallbackFolder: 'system/templates/Inbox',
			currentTemplateMappings: [
				{ folder: 'Projects', template: 'Daily' },
				{ folder: 'system/templates', template: 'Meeting' },
				{ folder: 'System/Templates/Notes', template: 'Daily' },
			],
		});
		expect(withWarnings.requiresConfirmation).toBe(true);
		expect(withWarnings.orphanedCommandDisplayPaths).toEqual(['Meeting', 'Sub/Scene']);
		expect(withWarnings.overlappingFallbackFolder).toBe('system/templates/Inbox');
		expect(withWarnings.overlappingTemplateMappingFolders).toEqual([
			'system/templates',
			'System/Templates/Notes',
		]);
	});
});

describe('Chunk 5.6e — PluginDataStore rhizomeFolderInitialized persistence & sync', () => {
	it('defaults rhizomeFolderInitialized to false when data.json is absent, and normalizes persisted/synced booleans cleanly', async () => {
		const freshData = createInMemoryPluginData(undefined);
		const freshStore = new PluginDataStore(
			freshData.loadData,
			freshData.saveData,
			DEFAULT_SETTINGS,
			undefined,
			'.obsidian',
		);
		const initial = await freshStore.loadSettings();
		expect(initial.rhizomeFolderInitialized).toBe(false);

		const initializedSettings: RhizomeSettings = {
			...initial,
			rhizomeFolder: 'CustomRhizome',
			rhizomeFolderInitialized: true,
		};
		await freshStore.saveSettings(initializedSettings);
		expect(await freshStore.loadSettings()).toMatchObject({
			rhizomeFolder: 'CustomRhizome',
			rhizomeFolderInitialized: true,
		});

		// Malformed non-boolean values coerce to false unless explicitly true
		const coercedFalse = mergeSettings(
			DEFAULT_SETTINGS,
			{ rhizomeFolderInitialized: 'yes' },
			'.obsidian',
		);
		expect(coercedFalse.rhizomeFolderInitialized).toBe(false);

		const preservedDefaultTrue = mergeSettings(
			{ ...DEFAULT_SETTINGS, rhizomeFolderInitialized: true },
			{},
			'.obsidian',
		);
		expect(preservedDefaultTrue.rhizomeFolderInitialized).toBe(true);
	});
});

describe('Chunk 5.6e — ensureRhizomeAuthoringFolders (@adapters)', () => {
	it('creates missing <rhizomeFolder> and {templates,partials,layouts} case-insensitively without creating logs/ or calibration/, and recovers from sync races', async () => {
		// 1. Completely missing nested folder tree creates ancestor, root, and all 3 authoring subfolders
		const fresh = createVaultHarness(['system'], []);
		const freshResult = await ensureRhizomeAuthoringFolders(fresh.app, {
			rhizomeFolder: 'System/Rhizome',
			configDir: 'mock-config',
		});
		expect(freshResult).toEqual({
			rhizomeFolder: 'system/Rhizome',
			templatesFolder: 'system/Rhizome/templates',
			partialsFolder: 'system/Rhizome/partials',
			layoutsFolder: 'system/Rhizome/layouts',
		});
		expect(fresh.createdFolderCalls).toEqual([
			'system/Rhizome',
			'system/Rhizome/templates',
			'system/Rhizome/partials',
			'system/Rhizome/layouts',
		]);

		// 2. Existing case-mismatched subfolder ('system/Rhizome/Templates') is reused; only missing siblings are created
		const h = createVaultHarness(['system', 'system/Rhizome', 'system/Rhizome/Templates'], []);
		const result = await ensureRhizomeAuthoringFolders(h.app, {
			rhizomeFolder: 'System/Rhizome',
			configDir: 'mock-config',
		});

		expect(result).toEqual({
			rhizomeFolder: 'system/Rhizome',
			templatesFolder: 'system/Rhizome/Templates',
			partialsFolder: 'system/Rhizome/partials',
			layoutsFolder: 'system/Rhizome/layouts',
		});
		expect(h.createdFolderCalls).toEqual(['system/Rhizome/partials', 'system/Rhizome/layouts']);
		expect(h.createdFolderCalls.some((p) => p.includes('logs'))).toBe(false);
		expect(h.createdFolderCalls.some((p) => p.includes('calibration'))).toBe(false);

		// Calling again is a pure idempotent no-op (zero createFolder calls)
		h.createdFolderCalls.length = 0;
		const second = await ensureRhizomeAuthoringFolders(h.app, {
			rhizomeFolder: 'System/Rhizome',
			configDir: 'mock-config',
		});
		expect(second).toEqual(result);
		expect(h.createdFolderCalls).toEqual([]);
	});

	it('logs a warning and returns null without throwing when an on-disk TFile obstructs provisioning', async () => {
		const h = createVaultHarness(['Blocked'], ['Blocked/partials']);
		const logs: Array<{ level: string; message: string; meta: Record<string, unknown> }> = [];
		const res = await ensureRhizomeAuthoringFolders(
			h.app,
			{ rhizomeFolder: 'Blocked', configDir: 'mock-config' },
			{
				log(level, message, meta) {
					logs.push({ level, message, meta });
				},
			},
		);
		expect(res).toBeNull();
		expect(
			logs.some((l) => l.level === 'warn' && l.meta['source'] === 'template.folders'),
		).toBe(true);
	});
});

describe('Chunk 5.6e — First-use onboarding, commit-on-blur/Enter, ConfirmationModal, and external sync', () => {
	it('opens Settings -> Rhizome on fresh install with pulsing border, avoids folder spam while typing, and finalizes on hide() or commit', async () => {
		openedModals.length = 0;
		const h = createVaultHarness(['Existing', 'BlockedParent'], ['BlockedParent/templates']);
		const openCalls: string[] = [];
		(h.app as unknown as { setting?: unknown }).setting = {
			open: () => openCalls.push('open'),
			openTabById: (id: string) => openCalls.push(`tab:${id}`),
		};

		let persistedData: unknown = undefined;
		const plugin = new RhizomePlugin(h.app, createMockManifest() as PluginManifest);
		plugin.loadData = async () => persistedData;
		plugin.saveData = async (d: unknown) => {
			persistedData = d;
		};

		await plugin.onload();

		// Fresh install: Settings modal opened to 'rhizome' tab, onboarding pulse active, zero folders created yet!
		expect(openCalls).toEqual(['open', 'tab:rhizome']);
		expect(plugin.settingTab.isRhizomeFolderOnboardingActive).toBe(true);
		expect(plugin.settings.rhizomeFolderInitialized).toBe(false);
		expect(h.createdFolderCalls).toEqual([]);

		// Render the Rhizome folder setting row and verify the onboarding pulse class is attached
		const rhizomeDef = plugin.settingTab.getSettingDefinitions()[0] as SettingDefinitionRender;
		const rowSetting = new Setting({});
		const cleanup = rhizomeDef.render(rowSetting as never, {} as SettingGroup);
		const textComp = rowSetting.texts[0]!;
		expect(textComp.inputEl.classList.contains('rhizome-folder-onboarding-pulse')).toBe(true);

		// Typing character-by-character ('S', 'Sy', 'Sys') MUST NOT commit or create folders!
		for (const partial of ['S', 'Sy', 'Sys', 'System', 'System/Rhizome']) {
			textComp.setValue(partial);
			textComp.onChanged();
		}
		expect(h.createdFolderCalls).toEqual([]);
		expect(plugin.settings.rhizomeFolder).toBe('Rhizome');

		// Entering a path obstructed by an on-disk TFile shows inline error and rejects on Enter
		textComp.setValue('BlockedParent');
		textComp.inputEl.dispatchEvent('keydown', { key: 'Enter', isComposing: false });
		await new Promise((r) => setTimeout(r, 5));
		expect(rowSetting.settingEl.classList.contains('is-invalid')).toBe(true);
		expect(
			rowSetting.settingEl.querySelector('.rhizome-setting-validation-error')?.textContent,
		).toContain('BlockedParent/templates');
		expect(plugin.settings.rhizomeFolder).toBe('Rhizome');
		expect(h.createdFolderCalls).toEqual([]);

		// Suppose user restores default "Rhizome" and closes Settings modal -> hide() finalizes onboarding and creates Rhizome/{templates,partials,layouts}!
		textComp.setValue('Rhizome');
		textComp.onChanged();
		expect(rowSetting.settingEl.classList.contains('is-invalid')).toBe(false);

		plugin.settingTab.hide();
		await vi.waitFor(() => {
			expect(plugin.settings.rhizomeFolderInitialized).toBe(true);
			expect(plugin.settingTab.isRhizomeFolderOnboardingActive).toBe(false);
		});
		expect(h.createdFolderCalls).toEqual([
			'Rhizome',
			'Rhizome/templates',
			'Rhizome/partials',
			'Rhizome/layouts',
		]);

		cleanup?.();
		plugin.onunload();
	});

	it('prompts ConfirmationModal when templateCommandIds or fallback/mapping folders are affected, reverts on Cancel, and provisions new folder on Confirm without moving old files', async () => {
		openedModals.length = 0;

		const h = createVaultHarness(
			['Rhizome', 'Rhizome/templates', 'Rhizome/partials', 'Rhizome/layouts'],
			['Rhizome/templates/Daily.md'],
		);

		let persistedData: unknown = {
			settings: {
				rhizomeFolder: 'Rhizome',
				rhizomeFolderInitialized: true,
				newNoteFallbackFolder: 'AltRhizome/Inbox',
				templateMappings: [{ folder: 'AltRhizome/Projects', template: 'Daily' }],
				templateCommandIds: { Daily: 'keepid01' },
			},
		};
		const plugin = new RhizomePlugin(h.app, createMockManifest() as PluginManifest);
		plugin.loadData = async () => persistedData;
		plugin.saveData = async (d: unknown) => {
			persistedData = d;
		};

		await plugin.onload();
		expect(h.createdFolderCalls).toEqual([]);

		const rhizomeDef = plugin.settingTab.getSettingDefinitions()[0] as SettingDefinitionRender;
		const rowSetting = new Setting({});
		const cleanup = rhizomeDef.render(rowSetting as never, {} as SettingGroup);
		const textComp = rowSetting.texts[0]!;

		// Attempt switching to 'AltRhizome' via blur -> opens ConfirmationModal listing both consequences
		textComp.setValue('AltRhizome');
		textComp.inputEl.dispatchEvent('blur');

		await vi.waitFor(() => {
			expect(openedModals.some((m) => m instanceof ConfirmationModal)).toBe(true);
		});
		const modal1 = openedModals.find(
			(m): m is ConfirmationModal => m instanceof ConfirmationModal,
		)!;
		expect(modal1.paragraphs.some((p) => p.includes('Daily'))).toBe(true);
		expect(modal1.paragraphs.some((p) => p.includes('AltRhizome/Inbox'))).toBe(true);
		expect(modal1.paragraphs.some((p) => p.includes('AltRhizome/Projects'))).toBe(true);

		// Cancel -> reverts input to 'Rhizome' and creates zero folders
		const cancelBtn = modal1.buttons.find((b) => b.isCancel)!;
		await cancelBtn.trigger();
		await new Promise((r) => setTimeout(r, 5));
		expect(plugin.settings.rhizomeFolder).toBe('Rhizome');
		expect(textComp.getValue()).toBe('Rhizome');
		expect(h.createdFolderCalls).toEqual([]);

		// Try again and click 'Change folder' -> commits 'AltRhizome', resets fallback to "", creates AltRhizome/{templates,partials,layouts}, and leaves Rhizome/templates/Daily.md untouched!
		openedModals.length = 0;
		textComp.setValue('  /AltRhizome/ ');
		textComp.inputEl.dispatchEvent('keydown', { key: 'Enter', isComposing: false });

		await vi.waitFor(() => {
			expect(openedModals.some((m) => m instanceof ConfirmationModal)).toBe(true);
		});
		const modal2 = openedModals.find(
			(m): m is ConfirmationModal => m instanceof ConfirmationModal,
		)!;
		const confirmBtn = modal2.buttons.find((b) => b.buttonText === 'Change folder')!;
		await confirmBtn.trigger();

		await vi.waitFor(() => {
			expect(plugin.settings.rhizomeFolder).toBe('AltRhizome');
			expect(h.createdFolderCalls).toEqual([
				'AltRhizome',
				'AltRhizome/templates',
				'AltRhizome/partials',
				'AltRhizome/layouts',
			]);
		});
		expect(plugin.settings.newNoteFallbackFolder).toBe('');
		expect(textComp.getValue()).toBe('AltRhizome');
		// Old folder file remains untouched in place
		expect(h.app.vault.getFileByPath('Rhizome/templates/Daily.md')).not.toBeNull();

		// External sync to 'SyncedSet' on another device also provisions SyncedSet/{templates,partials,layouts}
		h.createdFolderCalls.length = 0;
		persistedData = {
			settings: {
				rhizomeFolder: 'SyncedSet',
				rhizomeFolderInitialized: true,
			},
		};
		await plugin.onExternalSettingsChange();
		expect(plugin.settings.rhizomeFolder).toBe('SyncedSet');
		expect(h.createdFolderCalls).toEqual([
			'SyncedSet',
			'SyncedSet/templates',
			'SyncedSet/partials',
			'SyncedSet/layouts',
		]);

		cleanup?.();
		plugin.onunload();
	});

	it('flushes uncommitted onboarding input when hide() runs before blur so the default Rhizome folder is never created instead of the typed path', async () => {
		const h = createVaultHarness([], []);
		(h.app as unknown as { setting?: unknown }).setting = {
			open: () => {},
			openTabById: () => {},
		};
		let persistedData: unknown = undefined;
		const plugin = new RhizomePlugin(h.app, createMockManifest() as PluginManifest);
		plugin.loadData = async () => persistedData;
		plugin.saveData = async (d: unknown) => {
			persistedData = d;
		};

		await plugin.onload();
		expect(plugin.settingTab.isRhizomeFolderOnboardingActive).toBe(true);

		const rhizomeDef = plugin.settingTab.getSettingDefinitions()[0] as SettingDefinitionRender;
		const rowSetting = new Setting({});
		const cleanup = rhizomeDef.render(rowSetting as never, {} as SettingGroup);
		const textComp = rowSetting.texts[0]!;

		// User types 'Work/Rhizome' during first-use onboarding and immediately closes Settings (hide() fires without blur)
		textComp.setValue('Work/Rhizome');
		textComp.onChanged();
		expect(h.createdFolderCalls).toEqual([]);

		plugin.settingTab.hide();
		await vi.waitFor(() => {
			expect(plugin.settings.rhizomeFolderInitialized).toBe(true);
			expect(plugin.settings.rhizomeFolder).toBe('Work/Rhizome');
			expect(plugin.settingTab.isRhizomeFolderOnboardingActive).toBe(false);
		});
		expect(h.createdFolderCalls).toEqual([
			'Work',
			'Work/Rhizome',
			'Work/Rhizome/templates',
			'Work/Rhizome/partials',
			'Work/Rhizome/layouts',
		]);
		expect(h.createdFolderCalls.some((p) => p === 'Rhizome' || p.startsWith('Rhizome/'))).toBe(
			false,
		);

		cleanup?.();
		plugin.onunload();
	});

	it('defers external-sync folder provisioning until workspace layoutReady so early pre-boot sync does not inspect an unpopulated vault tree', async () => {
		const h = createVaultHarness([], []);
		const layoutCallbacks: Array<() => unknown> = [];
		(h.app.workspace as unknown as { layoutReady: boolean }).layoutReady = false;
		(
			h.app.workspace as unknown as { onLayoutReady: (cb: () => unknown) => void }
		).onLayoutReady = (cb) => {
			layoutCallbacks.push(cb);
		};

		let persistedData: unknown = undefined;
		const plugin = new RhizomePlugin(h.app, createMockManifest() as PluginManifest);
		plugin.loadData = async () => persistedData;
		plugin.saveData = async (d: unknown) => {
			persistedData = d;
		};

		await plugin.onload();
		expect(h.createdFolderCalls).toEqual([]);

		// External sync arrives before layoutReady while vault tree is still unpopulated
		persistedData = {
			settings: {
				rhizomeFolder: 'SyncedBeforeBoot',
				rhizomeFolderInitialized: true,
			},
		};
		await plugin.onExternalSettingsChange();
		expect(plugin.settings.rhizomeFolder).toBe('SyncedBeforeBoot');
		expect(plugin.settings.rhizomeFolderInitialized).toBe(true);
		expect(h.createdFolderCalls).toEqual([]);

		// Now populate a case-variant folder on disk and fire layoutReady -> provisions using canonical casing!
		const existingTemplates = new TFolder();
		existingTemplates.path = 'SyncedBeforeBoot/Templates';
		existingTemplates.name = 'Templates';
		const existingRoot = new TFolder();
		existingRoot.path = 'SyncedBeforeBoot';
		existingRoot.name = 'SyncedBeforeBoot';
		h.folders.push(existingRoot, existingTemplates);

		(h.app.workspace as unknown as { layoutReady: boolean }).layoutReady = true;
		for (const cb of layoutCallbacks) {
			cb();
		}
		await vi.waitFor(() => {
			expect(h.createdFolderCalls).toEqual([
				'SyncedBeforeBoot/partials',
				'SyncedBeforeBoot/layouts',
			]);
		});

		plugin.onunload();
	});
});
