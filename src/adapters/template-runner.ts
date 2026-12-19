import type { Editor, TFile } from 'obsidian';
import { TemplateInputState } from '@core/templates';
import type RhizomePlugin from '../main';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import { type DevTrackedCycle, startDevTrackedCycle } from './dev-quiescence';
import { runCreateNoteFromTemplateSession } from './template-create-runner';
import { runInsertTemplateAtSelections } from './template-insert-runner';
import {
	buildFenceInfoDiagnostic,
	createSessionInputPort,
	prepareTemplateSession,
	readPartialOrLayoutFile,
} from './template-session';

export interface CreateNoteFromTemplateResult {
	readonly ok: boolean;
	readonly cancelled?: boolean | undefined;
	readonly createdFiles: readonly TFile[];
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

export interface InsertFromTemplateResult {
	readonly ok: boolean;
	readonly cancelled?: boolean | undefined;
	readonly insertedMarkdown: string;
	readonly createdFiles?: readonly TFile[] | undefined;
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

async function executeCreateNoteFromTemplateImpl(
	plugin: RhizomePlugin,
	templateFile: TFile,
	activeFileOverride: TFile | null | undefined,
	devCycle: DevTrackedCycle | null,
): Promise<CreateNoteFromTemplateResult> {
	if (plugin.isUnloaded) {
		return { ok: false, cancelled: true, createdFiles: [], errorGroups: [] };
	}
	const session = await prepareTemplateSession(plugin, templateFile, activeFileOverride);
	if (!session || plugin.isUnloaded) {
		return { ok: false, cancelled: plugin.isUnloaded, createdFiles: [], errorGroups: [] };
	}
	return runCreateNoteFromTemplateSession(
		plugin,
		templateFile,
		{
			...session,
			readPartialOrLayoutFile: (relPath) => readPartialOrLayoutFile(plugin.app, relPath),
			buildFenceInfoDiagnostic,
		},
		{
			inputPort: createSessionInputPort(plugin, devCycle),
			inputState: new TemplateInputState(),
		},
	);
}

/**
 * Executes `"newNote"` mode on `templateFile` under `LongFormRenderBudget` with interactive
 * `PromptModal` and `SuggestModal` prompts enabled, aborting with zero writes on error or `Escape`.
 */
export function executeCreateNoteFromTemplate(
	plugin: RhizomePlugin,
	templateFile: TFile,
	activeFileOverride?: TFile | null,
): Promise<CreateNoteFromTemplateResult> {
	if (__DEV__) {
		return (async () => {
			const dc = startDevTrackedCycle(plugin.app, 'template.createNote');
			try {
				return await executeCreateNoteFromTemplateImpl(
					plugin,
					templateFile,
					activeFileOverride,
					dc,
				);
			} finally {
				dc.finish();
			}
		})();
	}
	return executeCreateNoteFromTemplateImpl(plugin, templateFile, activeFileOverride, null);
}

/**
 * Executes `InsertTemplateAtSelections` (`"atCursor"`) on `templateFile` under `InteractiveRenderBudget`
 * across all selections in `editor`, aborting all-or-nothing on error or `Escape`.
 */
export function executeInsertFromTemplate(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile | null,
	templateFile: TFile,
): Promise<InsertFromTemplateResult> {
	if (__DEV__) {
		return (async () => {
			const dc = startDevTrackedCycle(plugin.app, 'template.insertAtCursor');
			try {
				return await runInsertTemplateAtSelections(
					plugin,
					editor,
					hostFile,
					templateFile,
					dc,
				);
			} finally {
				dc.finish();
			}
		})();
	}
	return runInsertTemplateAtSelections(plugin, editor, hostFile, templateFile, null);
}

export {
	openCreateNoteFromTemplatePicker,
	openInsertFromTemplatePicker,
	runNewNoteFromTemplateCommand,
} from './template-picker-runner';
