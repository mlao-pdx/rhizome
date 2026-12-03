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
import { defineProbe, ProbeError, requireDevRhizomePlugin } from './probe-harness';

const NON_LOGGING_KEYS: ReadonlyArray<keyof RhizomeSettings> = [
	'rhizomeFolder',
	'newNoteDefaultFolderRung',
	'excludedFolders',
	'logLevel',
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
	readonly trackedAuthorFolders: readonly string[];
	readonly authorFolderDigests: Readonly<Record<string, string>>;
	readonly baselineDocumentCacheDigest: string;
	readonly baselineDocumentCacheSize: number;
}

/** Output returned by `bdd-lifecycle` `afterEach`. */
export interface BddLifecycleAfterEachOutput {
	readonly action: 'afterEach';
	readonly closedModals: number;
	readonly detachedLeaves: number;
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
	readonly trashedPaths: readonly string[];
}

/** Union of outputs produced by `bdd-lifecycle`. */
export type BddLifecycleOutput =
	BddLifecycleSetupOutput | BddLifecycleAfterEachOutput | BddLifecycleTeardownOutput;

export default defineProbe<BddLifecycleInput, BddLifecycleOutput>(async ({ app, input }) => {
	const plugin = requireDevRhizomePlugin(app);

	if (input.action === 'setup') {
		await plugin.devFlushAndSettle();
		const preRunSettings = cloneRhizomeSettings(plugin.settings);
		const wasMobile = Boolean((app as { isMobile?: unknown }).isMobile);
		const preRunActiveFilePath = app.workspace.getActiveFile()?.path ?? null;

		dismissOpenModals();
		if (plugin.settings.loggingEnabled) {
			await plugin.settingTab.setControlValue('loggingEnabled', false);
		}
		await plugin.loggerAdapter.flush();

		const quarantinedPrefixes = preRunSettings.excludedFolders.filter(
			(folder) => folder === 'Test' || folder.startsWith('Test/'),
		);
		await detachScenarioLeaves(app);
		await trashNonQuarantinedTestEntries(app, quarantinedPrefixes);

		const baselineExcluded = [...preRunSettings.excludedFolders];
		if (!baselineExcluded.includes('Documentation')) {
			baselineExcluded.push('Documentation');
		}
		const baselineSettings: RhizomeSettings = {
			...preRunSettings,
			excludedFolders: baselineExcluded,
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

		return {
			action: 'setup',
			preRunSettings,
			baselineSettings: cloneRhizomeSettings(plugin.settings),
			quarantinedPrefixes,
			wasMobile,
			preRunActiveFilePath,
			trackedAuthorFolders,
			authorFolderDigests,
			baselineDocumentCacheDigest: plugin.documentCache.digest(),
			baselineDocumentCacheSize: plugin.documentCache.size,
		};
	}

	if (input.action === 'afterEach') {
		const closedModals = dismissOpenModals();
		const detachedLeaves = await detachScenarioLeaves(app);
		await applySettingsViaSettingTab(plugin, input.baselineSettings, ALL_SETTINGS_KEYS);
		const trashedPaths = await trashNonQuarantinedTestEntries(app, input.quarantinedPrefixes);

		await plugin.devFlushAndSettle();
		await plugin.query({});

		const leakedTestCachePaths = [...plugin.documentCache.keys()].filter(
			(cachedPath) =>
				cachedPath.startsWith('Test/') &&
				!isQuarantinedTestPath(cachedPath, input.quarantinedPrefixes),
		);

		return {
			action: 'afterEach',
			closedModals,
			detachedLeaves,
			trashedPaths,
			documentCacheDigest: plugin.documentCache.digest(),
			documentCacheSize: plugin.documentCache.size,
			leakedTestCachePaths,
		};
	}

	if (input.action === 'teardown') {
		dismissOpenModals();
		await detachScenarioLeaves(app);

		if (input.preRunActiveFilePath !== null) {
			app.workspace.iterateAllLeaves((leaf) => {
				const viewFile = (leaf.view as { file?: { path?: string } | null }).file;
				if (viewFile?.path === input.preRunActiveFilePath) {
					app.workspace.setActiveLeaf(leaf, { focus: false });
				}
			});
		}

		const trashedPaths = await trashNonQuarantinedTestEntries(app, input.quarantinedPrefixes);
		if (plugin.settings.loggingEnabled) {
			await plugin.settingTab.setControlValue('loggingEnabled', false);
		}
		await applySettingsViaSettingTab(plugin, input.preRunSettings, NON_LOGGING_KEYS);
		await plugin.devFlushAndSettle();
		await plugin.query({});
		await plugin.loggerAdapter.flush();

		if (input.preRunSettings.loggingEnabled) {
			await plugin.settingTab.setControlValue('loggingEnabled', true);
		}
		const finalSettings = cloneRhizomeSettings(plugin.settings);
		const authorFolderDigests = await computeVaultFolderDigests(
			app,
			input.trackedAuthorFolders,
		);

		return {
			action: 'teardown',
			finalSettings,
			finalIsMobile: Boolean((app as { isMobile?: unknown }).isMobile),
			authorFolderDigests,
			trashedPaths,
		};
	}

	throw new ProbeError(
		'INVALID_INPUT',
		`Unsupported bdd-lifecycle action: ${JSON.stringify(input)}`,
	);
});
