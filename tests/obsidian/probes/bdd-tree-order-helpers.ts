import type { App } from 'obsidian';
import type RhizomePlugin from '../../../src/main';
import { ProbeError } from './probe-harness';

const NN_ID = 'notebook-navigator';

interface InternalPluginManager {
	readonly enabledPlugins?: Set<string>;
	readonly plugins?: Record<string, unknown>;
	enablePlugin?: (id: string) => Promise<void>;
	disablePlugin?: (id: string) => Promise<void>;
}

interface InternalNnPlugin {
	settings?: Record<string, unknown>;
	hasStartedWithSettings?: boolean;
	saveSettingsAndUpdate?: () => Promise<void>;
	saveSettings?: () => Promise<void>;
}

interface BddNnBaselineSnapshot {
	readonly wasEnabled: boolean;
	readonly dataJsonExisted: boolean;
	readonly dataJsonText: string | null;
	readonly settingsClone: Record<string, unknown> | null;
	readonly leftSplitCollapsed: boolean;
	readonly nnLeafCount: number;
}

interface WindowWithNnBaseline {
	__rhizomeBddNnBaseline?: BddNnBaselineSnapshot | null;
}

export interface BddTreeOrderConfigureInput {
	readonly folderChildOrder?: Readonly<Record<string, readonly string[]>> | undefined;
	readonly folderSortOverrides?: Readonly<Record<string, unknown>> | undefined;
	readonly enableFolderNotes?: boolean | undefined;
	readonly folderNoteNamePattern?: string | undefined;
	readonly useFrontmatterMetadata?: boolean | undefined;
	readonly frontmatterNameField?: string | undefined;
	readonly manualSortPropertyKey?: string | undefined;
	readonly defaultFolderSort?: string | undefined;
	readonly defaultFolderSortPropertyKey?: string | undefined;
}

function getWindowSlot(): WindowWithNnBaseline {
	return (typeof window !== 'undefined' ? window : globalThis) as WindowWithNnBaseline;
}

function getPluginsManager(app: App): InternalPluginManager {
	const mgr = (app as { plugins?: InternalPluginManager }).plugins;
	if (!mgr) throw new ProbeError('INVARIANT_FAILED', 'app.plugins manager is unavailable.');
	return mgr;
}

function getNnPlugin(app: App): InternalNnPlugin | null {
	const mgr = getPluginsManager(app);
	const raw = mgr.plugins?.[NN_ID];
	return typeof raw === 'object' && raw !== null ? raw : null;
}

function resolveNnDataJsonPath(app: App): string {
	return `${(app.vault.configDir || '.obsidian').replace(/\/+$/g, '')}/plugins/${NN_ID}/data.json`;
}

function cloneJsonRecord(val: Record<string, unknown> | undefined): Record<string, unknown> | null {
	if (!val) return null;
	return JSON.parse(JSON.stringify(val)) as Record<string, unknown>;
}

async function captureBaselineIfNeeded(app: App): Promise<void> {
	const slot = getWindowSlot();
	if (slot.__rhizomeBddNnBaseline !== undefined && slot.__rhizomeBddNnBaseline !== null) {
		return;
	}
	const mgr = getPluginsManager(app);
	const wasEnabled = Boolean(mgr.enabledPlugins?.has(NN_ID));
	const dataPath = resolveNnDataJsonPath(app);
	const dataJsonExisted = await app.vault.adapter.exists(dataPath);
	const dataJsonText = dataJsonExisted ? await app.vault.adapter.read(dataPath) : null;
	const nn = getNnPlugin(app);
	const leftSplit = (app.workspace as { leftSplit?: { collapsed?: boolean } }).leftSplit;
	slot.__rhizomeBddNnBaseline = {
		wasEnabled,
		dataJsonExisted,
		dataJsonText,
		settingsClone: cloneJsonRecord(nn?.settings),
		leftSplitCollapsed: Boolean(leftSplit?.collapsed),
		nnLeafCount: app.workspace.getLeavesOfType(NN_ID).length,
	};
}

async function waitForNnReady(app: App, timeoutMs = 5_000): Promise<InternalNnPlugin> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const nn = getNnPlugin(app);
		if (
			nn &&
			nn.settings &&
			typeof nn.settings === 'object' &&
			nn.hasStartedWithSettings !== false
		) {
			return nn;
		}
		await new Promise<void>((resolve) => setTimeout(resolve, 50));
	}
	throw new ProbeError(
		'TIMEOUT',
		'Timed out waiting for Notebook Navigator plugin settings to initialize.',
	);
}

export async function ensureBddNotebookNavigatorEnabled(
	app: App,
	plugin: RhizomePlugin,
): Promise<InternalNnPlugin> {
	await captureBaselineIfNeeded(app);
	const mgr = getPluginsManager(app);
	if (!mgr.enabledPlugins?.has(NN_ID) || getNnPlugin(app) === null) {
		if (typeof mgr.enablePlugin !== 'function') {
			throw new ProbeError('INVARIANT_FAILED', 'app.plugins.enablePlugin is unavailable.');
		}
		mgr.enabledPlugins?.add(NN_ID);
		await mgr.enablePlugin(NN_ID);
	}
	const nn = await waitForNnReady(app);
	plugin.indexCoordinator.treeOrderAdapter.notifyExternalStateMaybeChanged();
	await plugin.devFlushAndSettle?.();
	return nn;
}

export async function setBddNotebookNavigatorEnabled(
	app: App,
	plugin: RhizomePlugin,
	enabled: boolean,
): Promise<boolean> {
	await captureBaselineIfNeeded(app);
	const mgr = getPluginsManager(app);
	const isLoaded = Boolean(mgr.enabledPlugins?.has(NN_ID) && getNnPlugin(app) !== null);
	if (enabled && !isLoaded) {
		if (typeof mgr.enablePlugin !== 'function') {
			throw new ProbeError('INVARIANT_FAILED', 'app.plugins.enablePlugin is unavailable.');
		}
		mgr.enabledPlugins?.add(NN_ID);
		await mgr.enablePlugin(NN_ID);
		await waitForNnReady(app);
	} else if (!enabled && (mgr.enabledPlugins?.has(NN_ID) || getNnPlugin(app) !== null)) {
		if (typeof mgr.disablePlugin !== 'function') {
			throw new ProbeError('INVARIANT_FAILED', 'app.plugins.disablePlugin is unavailable.');
		}
		await mgr.disablePlugin(NN_ID);
		mgr.enabledPlugins?.delete(NN_ID);
	}
	plugin.indexCoordinator.treeOrderAdapter.notifyExternalStateMaybeChanged();
	plugin.treeOrderIndex.reconcileNow();
	await plugin.devFlushAndSettle?.();
	return plugin.treeOrderIndex.isActive;
}

export async function configureBddNotebookNavigator(
	app: App,
	plugin: RhizomePlugin,
	patch: BddTreeOrderConfigureInput,
): Promise<void> {
	const nn = await ensureBddNotebookNavigatorEnabled(app, plugin);
	const settings = nn.settings!;

	if (patch.folderChildOrder !== undefined) {
		const existing =
			typeof settings['folderChildOrder'] === 'object' &&
			settings['folderChildOrder'] !== null &&
			!Array.isArray(settings['folderChildOrder'])
				? { ...(settings['folderChildOrder'] as Record<string, unknown>) }
				: {};
		for (const [parentKey, children] of Object.entries(patch.folderChildOrder)) {
			existing[parentKey] = [...children];
		}
		settings['folderChildOrder'] = existing;
	}
	if (patch.folderSortOverrides !== undefined) {
		const existing =
			typeof settings['folderSortOverrides'] === 'object' &&
			settings['folderSortOverrides'] !== null &&
			!Array.isArray(settings['folderSortOverrides'])
				? { ...(settings['folderSortOverrides'] as Record<string, unknown>) }
				: {};
		for (const [folderPath, rule] of Object.entries(patch.folderSortOverrides)) {
			existing[folderPath] = rule;
		}
		settings['folderSortOverrides'] = existing;
	}
	if (patch.enableFolderNotes !== undefined) {
		settings['enableFolderNotes'] = patch.enableFolderNotes;
	}
	if (patch.folderNoteNamePattern !== undefined) {
		settings['folderNoteNamePattern'] = patch.folderNoteNamePattern;
	}
	if (patch.useFrontmatterMetadata !== undefined) {
		settings['useFrontmatterMetadata'] = patch.useFrontmatterMetadata;
	}
	if (patch.frontmatterNameField !== undefined) {
		settings['frontmatterNameField'] = patch.frontmatterNameField;
	}
	if (patch.manualSortPropertyKey !== undefined) {
		settings['manualSortPropertyKey'] = patch.manualSortPropertyKey;
	}
	if (patch.defaultFolderSort !== undefined) {
		settings['defaultFolderSort'] = patch.defaultFolderSort;
	}
	if (patch.defaultFolderSortPropertyKey !== undefined) {
		settings['defaultFolderSortPropertyKey'] = patch.defaultFolderSortPropertyKey;
	}

	if (typeof nn.saveSettingsAndUpdate === 'function') {
		await nn.saveSettingsAndUpdate();
	} else if (typeof nn.saveSettings === 'function') {
		await nn.saveSettings();
		plugin.indexCoordinator.treeOrderAdapter.notifyExternalStateMaybeChanged();
	} else {
		plugin.indexCoordinator.treeOrderAdapter.notifyExternalStateMaybeChanged();
	}
	await plugin.treeOrderIndex.flushAsync();
	await plugin.devFlushAndSettle?.();
}

export async function restoreNotebookNavigatorBaselineIfDirty(
	app: App,
	plugin: RhizomePlugin,
): Promise<boolean> {
	const slot = getWindowSlot();
	const baseline = slot.__rhizomeBddNnBaseline;
	if (!baseline) return false;
	slot.__rhizomeBddNnBaseline = null;

	const mgr = getPluginsManager(app);
	const dataPath = resolveNnDataJsonPath(app);

	if (baseline.dataJsonExisted && baseline.dataJsonText !== null) {
		await app.vault.adapter.write(dataPath, baseline.dataJsonText);
	}

	const isLoaded = Boolean(mgr.enabledPlugins?.has(NN_ID) && getNnPlugin(app) !== null);
	if (baseline.wasEnabled && !isLoaded && typeof mgr.enablePlugin === 'function') {
		mgr.enabledPlugins?.add(NN_ID);
		await mgr.enablePlugin(NN_ID);
		await waitForNnReady(app);
	} else if (
		!baseline.wasEnabled &&
		(mgr.enabledPlugins?.has(NN_ID) || getNnPlugin(app) !== null) &&
		typeof mgr.disablePlugin === 'function'
	) {
		await mgr.disablePlugin(NN_ID);
		mgr.enabledPlugins?.delete(NN_ID);
	}

	if (baseline.wasEnabled) {
		const nn = getNnPlugin(app);
		if (nn?.settings) {
			const restoredObj =
				baseline.settingsClone ??
				(baseline.dataJsonText
					? (JSON.parse(baseline.dataJsonText) as Record<string, unknown>)
					: null);
			if (restoredObj) {
				for (const key of Object.keys(nn.settings)) {
					if (!Object.prototype.hasOwnProperty.call(restoredObj, key)) {
						delete nn.settings[key];
					}
				}
				Object.assign(nn.settings, cloneJsonRecord(restoredObj));
				if (typeof nn.saveSettingsAndUpdate === 'function') {
					await nn.saveSettingsAndUpdate();
				} else if (typeof nn.saveSettings === 'function') {
					await nn.saveSettings();
				}
			}
			if (baseline.dataJsonExisted && baseline.dataJsonText !== null) {
				await app.vault.adapter.write(dataPath, baseline.dataJsonText);
			}
		}
	}

	if (baseline.nnLeafCount === 0 && app.workspace.getLeavesOfType(NN_ID).length > 0) {
		app.workspace.detachLeavesOfType(NN_ID);
	}
	const leftSplit = (
		app.workspace as {
			leftSplit?: { collapsed?: boolean; collapse?: () => void; expand?: () => void };
		}
	).leftSplit;
	if (baseline.leftSplitCollapsed && leftSplit && !leftSplit.collapsed) {
		leftSplit.collapse?.();
	} else if (!baseline.leftSplitCollapsed && leftSplit?.collapsed) {
		leftSplit.expand?.();
	}

	plugin.indexCoordinator.treeOrderAdapter.notifyExternalStateMaybeChanged();
	plugin.treeOrderIndex.reconcileNow();
	await plugin.devFlushAndSettle?.();
	return true;
}
