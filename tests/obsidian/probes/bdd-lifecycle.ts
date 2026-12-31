import type { App } from 'obsidian';
import type { RhizomeSettings } from '../../../src/settings';
import {
	applySettingsViaSettingTab,
	cloneRhizomeSettings,
	computeVaultFolderDigests,
	detachScenarioLeaves,
	dismissOpenModals,
	isQuarantinedTestPath,
	trashNonQuarantinedTestEntries,
} from './bdd-probe-helpers';
import {
	installBddClipboardShim,
	resetBddCodeblockTestState,
	restoreBddClipboardShim,
} from './bdd-codeblock-helpers';
import { computeTypesJsonDigest, purgeSeededPropertyTypes } from './bdd-property-type-helpers';
import { getEditorSuggestManager, getSettingManager } from './bdd-settings-ui-helpers';
import { dismissBenignStartupOverlays } from './bdd-startup-modal-guard';
import { restoreNotebookNavigatorBaselineIfDirty } from './bdd-tree-order-helpers';
import { purgeSeededSentinels } from './bdd-workbench-helpers';
import { defineProbe, ProbeError, requireDevRhizomePlugin } from './probe-harness';

const NON_LOGGING_KEYS: ReadonlyArray<keyof RhizomeSettings> = [
	'rhizomeFolder',
	'newNoteDefaultFolderRung',
	'newNoteFallbackFolder',
	'templateMappings',
	'templateCommandIds',
	'excludedFolders',
	'collapsePlainComments',
	'autoFormatCodeBlocks',
];
const ALL_SETTINGS_KEYS: ReadonlyArray<keyof RhizomeSettings> = [
	...NON_LOGGING_KEYS,
	'loggingEnabled',
];

/** Discriminated input union for `bdd-lifecycle`. */
export type BddLifecycleInput =
	| { readonly action: 'setup' }
	| {
			readonly action: 'afterEach';
			readonly baselineSettings: RhizomeSettings;
			readonly quarantinedPrefixes: readonly string[];
	  }
	| {
			readonly action: 'teardown';
			readonly preRunSettings: RhizomeSettings;
			readonly quarantinedPrefixes: readonly string[];
			readonly preRunActiveFilePath: string | null;
			readonly trackedAuthorFolders: readonly string[];
	  };

/** Output returned by `bdd-lifecycle` `setup`. */
export interface BddLifecycleSetupOutput {
	readonly action: 'setup';
	readonly preRunSettings: RhizomeSettings;
	readonly baselineSettings: RhizomeSettings;
	readonly quarantinedPrefixes: readonly string[];
	readonly wasMobile: boolean;
	readonly preRunActiveFilePath: string | null;
	readonly dismissedStartupModals: readonly string[];
	readonly trackedAuthorFolders: readonly string[];
	readonly authorFolderDigests: Readonly<Record<string, string>>;
	readonly typesJsonDigest: string;
	readonly baselineDocumentCacheDigest: string;
	readonly baselineDocumentCacheSize: number;
}

/** Output returned by `bdd-lifecycle` `afterEach`. */
export interface BddLifecycleAfterEachOutput {
	readonly action: 'afterEach';
	readonly closedSuggests: number;
	readonly closedSettings: boolean;
	readonly closedModals: number;
	readonly detachedLeaves: number;
	readonly purgedSentinels: number;
	readonly purgedPropertyTypes: number;
	readonly remainingModals: number;
	readonly remainingSuggests: number;
	readonly trashedPaths: readonly string[];
	readonly documentCacheDigest: string;
	readonly documentCacheSize: number;
	readonly leakedTestCachePaths: readonly string[];
}

/** Output returned by `bdd-lifecycle` `teardown`. */
export interface BddLifecycleTeardownOutput {
	readonly action: 'teardown';
	readonly finalSettings: RhizomeSettings;
	readonly finalIsMobile: boolean;
	readonly authorFolderDigests: Readonly<Record<string, string>>;
	readonly typesJsonDigest: string;
	readonly trashedPaths: readonly string[];
}

/** Union of outputs produced by `bdd-lifecycle`. */
export type BddLifecycleOutput =
	BddLifecycleSetupOutput | BddLifecycleAfterEachOutput | BddLifecycleTeardownOutput;

function dismissAllOpenOverlays(app: App): {
	readonly closedSuggests: number;
	readonly closedSettings: boolean;
	readonly closedModals: number;
} {
	let closedSuggests = 0;
	const es = getEditorSuggestManager(app);
	if (es?.currentSuggest) {
		es.currentSuggest.close?.();
		closedSuggests++;
	}
	for (const s of es?.suggests ?? []) s.close?.();
	if (typeof document !== 'undefined') {
		for (const el of Array.from(
			document.querySelectorAll<HTMLElement>('.suggestion-container, .menu, .tooltip'),
		)) {
			closedSuggests++;
			el.remove();
		}
	}
	const setting = getSettingManager(app);
	const closedSettings = Boolean(setting?.isOpen);
	if (closedSettings) setting?.close();
	const closedModals = dismissOpenModals();
	return { closedSuggests, closedSettings, closedModals };
}

export default defineProbe<BddLifecycleInput, BddLifecycleOutput>(async ({ app, input, cdp }) => {
	const plugin = requireDevRhizomePlugin(app);

	if (input.action === 'setup') {
		resetBddCodeblockTestState(plugin);
		installBddClipboardShim();
		await plugin.devFlushAndSettle();
		const preRunSettings = cloneRhizomeSettings(plugin.settings);
		const wasMobile = Boolean((app as { isMobile?: unknown }).isMobile);
		const preRunActiveFilePath = app.workspace.getActiveFile()?.path ?? null;

		const dismissedStartupModals = dismissBenignStartupOverlays(app);
		await cdp?.cancelIme?.();
		await cdp?.cleanup();
		if (plugin.settings.loggingEnabled) {
			await plugin.settingTab.setControlValue('loggingEnabled', false);
		}
		await plugin.loggerAdapter.flush();

		const quarantinedPrefixes = preRunSettings.excludedFolders.filter((folder) =>
			folder.startsWith('Test/'),
		);
		await detachScenarioLeaves(app, quarantinedPrefixes);
		await purgeSeededSentinels(plugin);
		await purgeSeededPropertyTypes(app, plugin);
		await trashNonQuarantinedTestEntries(app, quarantinedPrefixes);

		const baselineExcluded = preRunSettings.excludedFolders.filter(
			(folder) => folder !== 'Test',
		);
		// Defensive guard in case a legacy Documentation/ folder still exists locally in obsidian-narradin.
		if (!baselineExcluded.includes('Documentation')) {
			baselineExcluded.push('Documentation');
		}
		const baselineSettings: RhizomeSettings = {
			...preRunSettings,
			rhizomeFolderInitialized: true,
			excludedFolders: baselineExcluded,
			collapsePlainComments: false,
			autoFormatCodeBlocks: false,
			loggingEnabled: false,
		};
		await applySettingsViaSettingTab(plugin, baselineSettings, ALL_SETTINGS_KEYS);
		await plugin.devFlushAndSettle();
		await plugin.query({});
		await plugin.loggerAdapter.flush();

		const trackedAuthorFolders = [
			...new Set([preRunSettings.rhizomeFolder, '◊Rhizome', 'Rhizome']),
		];
		const authorFolderDigests = await computeVaultFolderDigests(app, trackedAuthorFolders);
		const typesJsonDigest = await computeTypesJsonDigest(app);

		return {
			action: 'setup',
			preRunSettings,
			baselineSettings: cloneRhizomeSettings(plugin.settings),
			quarantinedPrefixes,
			wasMobile,
			preRunActiveFilePath,
			dismissedStartupModals,
			trackedAuthorFolders,
			authorFolderDigests,
			typesJsonDigest,
			baselineDocumentCacheDigest: plugin.documentCache.digest(),
			baselineDocumentCacheSize: plugin.documentCache.size,
		};
	}

	if (input.action === 'afterEach') {
		await plugin.devFlushAndSettle();
		installBddClipboardShim();
		resetBddCodeblockTestState(plugin);
		const { closedSuggests, closedSettings, closedModals } = dismissAllOpenOverlays(app);
		await cdp?.cancelIme?.();
		const detachedLeaves = await detachScenarioLeaves(app, input.quarantinedPrefixes);
		const purgedSentinels = await purgeSeededSentinels(plugin);
		await cdp?.cleanup();

		if (plugin.settings.loggingEnabled) {
			await plugin.settingTab.setControlValue('loggingEnabled', false);
		}
		await plugin.loggerAdapter.flush();
		if (plugin.settings.rhizomeFolder.startsWith('Test/')) {
			await plugin.loggerAdapter.clearLogs();
		}
		const purgedPropertyTypes = await purgeSeededPropertyTypes(app, plugin);
		await restoreNotebookNavigatorBaselineIfDirty(app, plugin);
		await applySettingsViaSettingTab(plugin, input.baselineSettings, NON_LOGGING_KEYS);
		if (input.baselineSettings.loggingEnabled) {
			await plugin.settingTab.setControlValue('loggingEnabled', true);
		}
		const trashedPaths = await trashNonQuarantinedTestEntries(app, input.quarantinedPrefixes);

		await plugin.devFlushAndSettle();
		await plugin.query({});

		const leakedTestCachePaths = [...plugin.documentCache.keys()].filter(
			(cachedPath) =>
				cachedPath.startsWith('Test/') &&
				!isQuarantinedTestPath(cachedPath, input.quarantinedPrefixes),
		);
		const remainingModals =
			typeof document !== 'undefined'
				? document.querySelectorAll('.modal-container').length
				: 0;
		const remainingSuggests =
			typeof document !== 'undefined'
				? document.querySelectorAll('.suggestion-container').length
				: 0;

		return {
			action: 'afterEach',
			closedSuggests,
			closedSettings,
			closedModals,
			detachedLeaves,
			purgedSentinels,
			purgedPropertyTypes,
			remainingModals,
			remainingSuggests,
			trashedPaths,
			documentCacheDigest: plugin.documentCache.digest(),
			documentCacheSize: plugin.documentCache.size,
			leakedTestCachePaths,
		};
	}

	if (input.action === 'teardown') {
		restoreBddClipboardShim(plugin);
		dismissAllOpenOverlays(app);
		await cdp?.cancelIme?.();
		await detachScenarioLeaves(app, input.quarantinedPrefixes);
		await purgeSeededSentinels(plugin);
		await cdp?.cleanup();

		if (input.preRunActiveFilePath !== null) {
			app.workspace.iterateAllLeaves((leaf) => {
				const viewFile = (leaf.view as { file?: { path?: string } | null }).file;
				if (viewFile?.path === input.preRunActiveFilePath) {
					app.workspace.setActiveLeaf(leaf, { focus: false });
				}
			});
		}

		if (plugin.settings.loggingEnabled) {
			await plugin.settingTab.setControlValue('loggingEnabled', false);
		}
		await plugin.loggerAdapter.flush();
		if (plugin.settings.rhizomeFolder.startsWith('Test/')) {
			await plugin.loggerAdapter.clearLogs();
		}
		await purgeSeededPropertyTypes(app, plugin);
		await restoreNotebookNavigatorBaselineIfDirty(app, plugin);
		const trashedPaths = await trashNonQuarantinedTestEntries(app, input.quarantinedPrefixes);
		await applySettingsViaSettingTab(plugin, input.preRunSettings, NON_LOGGING_KEYS);
		await plugin.devFlushAndSettle();
		await plugin.query({});
		await plugin.loggerAdapter.flush();

		const authorFolderDigests = await computeVaultFolderDigests(
			app,
			input.trackedAuthorFolders,
		);
		const typesJsonDigest = await computeTypesJsonDigest(app);

		if (input.preRunSettings.loggingEnabled) {
			await plugin.settingTab.setControlValue('loggingEnabled', true);
		}
		const finalSettings = cloneRhizomeSettings(plugin.settings);

		return {
			action: 'teardown',
			finalSettings,
			finalIsMobile: Boolean((app as { isMobile?: unknown }).isMobile),
			authorFolderDigests,
			typesJsonDigest,
			trashedPaths,
		};
	}

	throw new ProbeError(
		'INVALID_INPUT',
		`Unsupported bdd-lifecycle action: ${JSON.stringify(input)}`,
	);
});
