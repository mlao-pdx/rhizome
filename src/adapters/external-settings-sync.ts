import type RhizomePlugin from '../main';
import { trackDevPromise } from './dev-quiescence';
import { areStringArraysEqual, areStringRecordsEqual } from './plugin-data-store';
import { ensureRhizomeAuthoringFolders } from './rhizome-folder-provisioner';
import type { VaultIndexCoordinator } from './vault-index-coordinator';
import { runFolderExclusionReconcile, type VaultIndexEventContext } from './vault-index-events';

/**
 * Reconciles externally synced `data.json` changes (`Plugin.onExternalSettingsChange`) across
 * caches, folder exclusions, editor appearance, `TemplateCommandRegistrar`, and logging state
 * without issuing echo `saveData` writes back to disk.
 */
export function handleExternalSettingsSync(
	plugin: RhizomePlugin,
	coordinator: VaultIndexCoordinator,
	eventCtx: VaultIndexEventContext,
	signal: AbortSignal | null,
): Promise<void> {
	if (plugin.isUnloaded || signal?.aborted) return Promise.resolve();
	const run = reconcileExternalSettingsImpl(plugin, coordinator, eventCtx, signal);
	return __DEV__ ? trackDevPromise(plugin.app, run, 'plugin.onExternalSettingsChange') : run;
}

async function reconcileExternalSettingsImpl(
	plugin: RhizomePlugin,
	coordinator: VaultIndexCoordinator,
	eventCtx: VaultIndexEventContext,
	signal: AbortSignal | null,
): Promise<void> {
	const reload = await plugin.dataStore.reloadExternalSettings(plugin.settings);
	if (plugin.isUnloaded || signal?.aborted || reload.skippedCorrupt || !reload.changed) {
		return;
	}

	const prev = reload.previous;
	const next = reload.current;
	plugin.settings = next;

	const rhizomeFolderChanged = next.rhizomeFolder !== prev.rhizomeFolder;
	const initializedFlippedTrue =
		Boolean(next.rhizomeFolderInitialized) && !prev.rhizomeFolderInitialized;
	const excludedFoldersChanged = !areStringArraysEqual(
		next.excludedFolders,
		prev.excludedFolders,
	);
	const defaultRungChanged = next.newNoteDefaultFolderRung !== prev.newNoteDefaultFolderRung;
	const fallbackFolderChanged = next.newNoteFallbackFolder !== prev.newNoteFallbackFolder;
	const commandIdsChanged = !areStringRecordsEqual(
		next.templateCommandIds,
		prev.templateCommandIds,
	);
	const collapseCommentsChanged = next.collapsePlainComments !== prev.collapsePlainComments;
	const loggingChanged = next.loggingEnabled !== prev.loggingEnabled;

	if (
		(rhizomeFolderChanged || initializedFlippedTrue) &&
		(coordinator.isReady || Boolean(plugin.app.workspace.layoutReady))
	) {
		await ensureRhizomeAuthoringFolders(
			plugin.app,
			plugin.getTemplateFolderConfig(),
			plugin.loggerAdapter,
			signal,
		);
	}

	if (rhizomeFolderChanged) {
		plugin.previewInputStore?.pruneOutsideTemplateFolders(plugin.getTemplateFolderConfig());
		coordinator.capabilityStore.handleFolderConfigChanged(signal ?? undefined);
		plugin.diagnosticsPanel?.sync();
		if (next.loggingEnabled && !loggingChanged) {
			await plugin.loggerAdapter?.ensureLogsDirectory();
		}
	}

	if (rhizomeFolderChanged || commandIdsChanged) {
		coordinator.templateCommandRegistrar.reconcileAll({
			pruneMissingFiles: false,
			persistIds: false,
		});
	}

	if (rhizomeFolderChanged || excludedFoldersChanged) {
		await runFolderExclusionReconcile(eventCtx, 'plugin.onExternalSettingsChange.exclusions');
	} else if (defaultRungChanged || fallbackFolderChanged) {
		plugin.codeBlockRenderCache?.clear();
		plugin.activeQueryRoster?.resetAll();
	}

	if (!rhizomeFolderChanged && (commandIdsChanged || collapseCommentsChanged)) {
		plugin.handleEditorAppearanceSettingsChanged();
	}

	if (loggingChanged) {
		await plugin.loggerAdapter?.recordLoggingStateChange(next.loggingEnabled);
	}

	if (!plugin.isUnloaded && !signal?.aborted) {
		plugin.diagnosticsPanel?.sync();
		plugin.settingTab?.update();
	}
}
