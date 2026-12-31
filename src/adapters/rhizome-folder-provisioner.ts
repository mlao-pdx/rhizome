import type { App } from 'obsidian';
import {
	resolveTemplateFolders,
	type TemplateFolderConfig,
	validateRhizomeFolderSelection,
} from '@core/templates';
import type { LoggerPort } from '@ports/logger-port';
import type RhizomePlugin from '../main';
import { trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';
import { createVaultTargetPathInspector, ensureVaultFolder } from './vault-target-tree';

export interface ProvisionedRhizomeFolders {
	readonly rhizomeFolder: string;
	readonly templatesFolder: string;
	readonly partialsFolder: string;
	readonly layoutsFolder: string;
}

interface InternalSettingModalManager {
	open?: () => void;
	openTabById?: (id: string) => void;
}

interface AppWithInternalSetting extends App {
	setting?: InternalSettingModalManager;
}

function getAppSettingManager(app: App): InternalSettingModalManager | null {
	const candidate = (app as AppWithInternalSetting).setting;
	return candidate && typeof candidate === 'object' ? candidate : null;
}

/**
 * Ensures `<rhizomeFolder>` and its three required authoring subdirectories
 * (`templates`, `partials`, `layouts`) exist on disk using case-insensitive `TFolder`
 * resolution (`ensureVaultFolder`), leaving `logs/` and `calibration/` lazy and never
 * moving or deleting contents of any previous `rhizomeFolder`.
 */
export async function ensureRhizomeAuthoringFolders(
	app: App,
	folderConfig: TemplateFolderConfig,
	logger?: LoggerPort,
	signal?: AbortSignal | null,
): Promise<ProvisionedRhizomeFolders | null> {
	if (signal?.aborted) {
		return null;
	}
	const resolved = resolveTemplateFolders(folderConfig);
	try {
		const rhizomeFolder = await ensureVaultFolder(app, resolved.rhizomeFolder, signal);
		const templatesFolder = await ensureVaultFolder(app, `${rhizomeFolder}/templates`, signal);
		const partialsFolder = await ensureVaultFolder(app, `${rhizomeFolder}/partials`, signal);
		const layoutsFolder = await ensureVaultFolder(app, `${rhizomeFolder}/layouts`, signal);
		return Object.freeze({
			rhizomeFolder,
			templatesFolder,
			partialsFolder,
			layoutsFolder,
		});
	} catch (err: unknown) {
		if (!signal?.aborted) {
			logger?.log('warn', 'Failed to provision Rhizome authoring folders', {
				source: 'template.folders',
				path: markSensitive(resolved.rhizomeFolder),
				error: err instanceof Error ? err.message : String(err),
			});
		}
		return null;
	}
}

/**
 * Finalizes `rhizomeFolderInitialized = true` (when not yet initialized and the active
 * `rhizomeFolder` is unobstructed on disk), persists `data.json`, and provisions
 * `<rhizomeFolder>/{templates,partials,layouts}`.
 */
export async function finalizeRhizomeFolderOnboarding(plugin: RhizomePlugin): Promise<boolean> {
	if (plugin.isUnloaded || plugin.settings.rhizomeFolderInitialized) {
		return true;
	}
	const inspectVaultPath = createVaultTargetPathInspector(plugin.app);
	const validationError = validateRhizomeFolderSelection(plugin.settings.rhizomeFolder, {
		configDir: plugin.app.vault.configDir,
		inspectVaultPath,
	});
	if (validationError !== undefined) {
		plugin.loggerAdapter?.log(
			'warn',
			'Deferred Rhizome folder initialization due to path conflict',
			{
				source: 'template.folders',
				path: markSensitive(plugin.settings.rhizomeFolder),
				error: validationError,
			},
		);
		return false;
	}

	const prevSettings = plugin.settings;
	const nextSettings = {
		...prevSettings,
		rhizomeFolderInitialized: true,
	};
	plugin.settings = nextSettings;
	try {
		await plugin.saveSettings();
	} catch {
		if (plugin.settings === nextSettings) {
			plugin.settings = prevSettings;
		}
		return false;
	}

	await ensureRhizomeAuthoringFolders(
		plugin.app,
		plugin.getTemplateFolderConfig(),
		plugin.loggerAdapter,
		plugin.unloadSignal,
	);
	return true;
}

/**
 * Runs on `workspace.onLayoutReady()`:
 * - When `rhizomeFolderInitialized` is `true`, ensures `<rhizomeFolder>/{templates,partials,layouts}` exist.
 * - When `false` (fresh install), opens **Settings → Rhizome** with `.rhizome-folder-onboarding-pulse`
 *   when Obsidian's settings manager is available.
 */
export function runLayoutReadyRhizomeFolderLifecycle(plugin: RhizomePlugin): Promise<void> {
	if (plugin.isUnloaded) {
		return Promise.resolve();
	}
	const run = (async (): Promise<void> => {
		if (plugin.settings.rhizomeFolderInitialized) {
			await ensureRhizomeAuthoringFolders(
				plugin.app,
				plugin.getTemplateFolderConfig(),
				plugin.loggerAdapter,
				plugin.unloadSignal,
			);
			return;
		}

		const settingMgr = getAppSettingManager(plugin.app);
		if (
			typeof settingMgr?.open === 'function' &&
			typeof settingMgr?.openTabById === 'function'
		) {
			plugin.settingTab?.beginRhizomeFolderOnboarding();
			settingMgr.open();
			settingMgr.openTabById(plugin.manifest.id);
			return;
		}
	})();

	return __DEV__ ? trackDevPromise(plugin.app, run, 'startup.rhizomeFolderLifecycle') : run;
}
