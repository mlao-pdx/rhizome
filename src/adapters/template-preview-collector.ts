import type { TFile } from 'obsidian';
import { isPathInTemplateFolders, TemplateInputState } from '@core/templates';
import type RhizomePlugin from '../main';
import { openModalWithUnloadSignal } from '../ui/modal-lifecycle';
import { type TemplateBlockErrorGroup, TemplateErrorModal } from '../ui/template-error-modal';
import { type DevTrackedCycle, startDevTrackedCycle } from './dev-quiescence';
import { markSensitive } from './logger-format';
import { runTemplateMultiBlockPreflight } from './template-preflight';
import {
	buildFenceInfoDiagnostic,
	createSessionInputPort,
	prepareTemplateSessionOutcome,
	readPartialOrLayoutFile,
} from './template-session';

export interface CollectTemplateInputsResult {
	readonly ok: boolean;
	readonly cancelled: boolean;
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

async function executeCollectTemplateInputsImpl(
	plugin: RhizomePlugin,
	targetFile: TFile | null,
	devCycle: DevTrackedCycle | null,
): Promise<CollectTemplateInputsResult> {
	const activeFile = targetFile ?? plugin.app.workspace.getActiveFile();
	if (
		!activeFile ||
		!isPathInTemplateFolders(activeFile.path, plugin.getTemplateFolderConfig())
	) {
		return { ok: false, cancelled: false, errorGroups: [] };
	}

	const prepared = await prepareTemplateSessionOutcome(plugin, activeFile, {
		activeFileOverride: activeFile,
		flushOpenEditors: true,
		validatePartialOrLayoutSingleBlock: true,
	});
	if (plugin.isUnloaded || prepared.kind === 'aborted') {
		return { ok: false, cancelled: plugin.isUnloaded, errorGroups: [] };
	}
	if (prepared.kind === 'validationFailed') {
		openModalWithUnloadSignal(
			new TemplateErrorModal(plugin.app, {
				title: 'Cannot collect template inputs',
				templateFile: activeFile,
				errorGroups: prepared.errorGroups,
			}),
			plugin.unloadSignal,
		);
		return { ok: false, cancelled: false, errorGroups: prepared.errorGroups };
	}

	const prior = plugin.previewInputStore?.get(activeFile.path);
	const inputState = TemplateInputState.withPriorDefaults(prior?.input);
	const preflight = await runTemplateMultiBlockPreflight(
		plugin,
		activeFile,
		{
			...prepared.session,
			readPartialOrLayoutFile: (relPath) => readPartialOrLayoutFile(plugin.app, relPath),
			buildFenceInfoDiagnostic,
		},
		{
			mode: 'preview',
			renderBudget: 'interactive',
			cachedReadOnly: true,
			inputPort: createSessionInputPort(plugin, devCycle),
			inputState,
		},
	);

	if (plugin.isUnloaded || preflight.cancelled) {
		return { ok: false, cancelled: true, errorGroups: [] };
	}
	if (!preflight.ok || preflight.errorGroups.length > 0) {
		plugin.loggerAdapter?.log(
			'warn',
			`Aborted template preview input collection due to errors: ${markSensitive(activeFile.path)}`,
			{
				source: 'template.preview',
				errorBlocks: preflight.errorGroups.length,
			},
		);
		openModalWithUnloadSignal(
			new TemplateErrorModal(plugin.app, {
				title: 'Cannot collect template inputs',
				templateFile: activeFile,
				errorGroups: preflight.errorGroups,
			}),
			plugin.unloadSignal,
		);
		return { ok: false, cancelled: false, errorGroups: preflight.errorGroups };
	}

	plugin.previewInputStore?.set(activeFile.path, {
		input: inputState.snapshot,
		stagedBlocks: preflight.stagedPreviewBlocks,
		finalCreated: preflight.finalCreated,
	});
	plugin.codeBlockRenderCache?.deleteForSourcePath(activeFile.path);
	plugin.activeQueryRoster?.resetForMountedPath(activeFile.path);

	plugin.loggerAdapter?.log(
		'debug',
		`Collected template preview inputs for ${markSensitive(activeFile.path)}`,
		{ source: 'template.preview', count: prepared.session.blocks.length },
	);
	return { ok: true, cancelled: false, errorGroups: [] };
}

/**
 * Executes **Collect template inputs** on `activeFile` (`templates/`, `partials/`, or `layouts/`),
 * storing `@input` and simulated `@created` in `plugin.previewInputStore` with zero disk writes.
 */
export function executeCollectTemplateInputs(
	plugin: RhizomePlugin,
	activeFile?: TFile | null,
): Promise<CollectTemplateInputsResult> {
	if (__DEV__) {
		return (async () => {
			const dc = startDevTrackedCycle(plugin.app, 'template.collectPreviewInputs');
			try {
				return await executeCollectTemplateInputsImpl(plugin, activeFile ?? null, dc);
			} finally {
				dc.finish();
			}
		})();
	}
	return executeCollectTemplateInputsImpl(plugin, activeFile ?? null, null);
}

/**
 * Executes **Reset template preview inputs** on `activeFile`, clearing any stored preview snapshot
 * and refreshing open reactive panes in place without stealing tab focus.
 */
export function executeResetTemplatePreviewInputs(
	plugin: RhizomePlugin,
	activeFile?: TFile | null,
): boolean {
	const targetFile = activeFile ?? plugin.app.workspace.getActiveFile();
	if (!targetFile) return false;
	const removed = plugin.previewInputStore?.delete(targetFile.path) ?? false;
	if (removed) {
		plugin.codeBlockRenderCache?.deleteForSourcePath(targetFile.path);
		plugin.activeQueryRoster?.resetForMountedPath(targetFile.path);
		plugin.loggerAdapter?.log(
			'debug',
			`Reset template preview inputs for ${markSensitive(targetFile.path)}`,
			{ source: 'template.preview' },
		);
	}
	return removed;
}
