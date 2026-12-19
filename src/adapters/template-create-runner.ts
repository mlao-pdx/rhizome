import type { TFile } from 'obsidian';
import { type InteractiveInputPort, TemplateInputState } from '@core/templates';
import type RhizomePlugin from '../main';
import { openModalWithUnloadSignal } from '../ui/modal-lifecycle';
import { TemplateErrorModal } from '../ui/template-error-modal';
import { markSensitive } from './logger-format';
import { commitStagedTargetNotes, type CreateRunnerOutcome } from './template-create-committer';
import {
	runTemplateMultiBlockPreflight,
	type TemplatePreflightSessionInput,
} from './template-preflight';

export type CreateRunnerSessionInput = TemplatePreflightSessionInput;

export interface CreateRunnerOptions {
	readonly inputPort?: InteractiveInputPort | undefined;
	readonly inputState?: TemplateInputState | undefined;
}

/**
 * Preflights all `CreateBlocks` (or promoted `InsertBlocks` when zero `CreateBlocks` exist)
 * in memory under `LongFormRenderBudget`, aborts silently on `Escape` or all-or-nothing via
 * {@link TemplateErrorModal} on error, and delegates atomic commits to {@link commitStagedTargetNotes}.
 */
export async function runCreateNoteFromTemplateSession(
	plugin: RhizomePlugin,
	templateFile: TFile,
	session: CreateRunnerSessionInput,
	options?: CreateRunnerOptions,
): Promise<CreateRunnerOutcome> {
	const preflight = await runTemplateMultiBlockPreflight(plugin, templateFile, session, {
		mode: 'create',
		inputPort: options?.inputPort,
		inputState: options?.inputState ?? new TemplateInputState(),
	});

	if (plugin.isUnloaded || preflight.cancelled) {
		return { ok: false, cancelled: true, createdFiles: [], errorGroups: [] };
	}

	if (!preflight.ok || preflight.errorGroups.length > 0) {
		plugin.loggerAdapter?.log(
			'warn',
			`Aborted new-note template execution due to preflight errors: ${markSensitive(templateFile.path)}`,
			{
				source: 'template.run',
				trigger: 'newNote',
				errorBlocks: preflight.errorGroups.length,
			},
		);
		openModalWithUnloadSignal(
			new TemplateErrorModal(plugin.app, {
				title: 'Cannot create note from template',
				templateFile,
				errorGroups: preflight.errorGroups,
			}),
			plugin.unloadSignal,
		);
		return { ok: false, createdFiles: [], errorGroups: preflight.errorGroups };
	}

	return commitStagedTargetNotes(
		plugin,
		templateFile,
		preflight.claimRegistry,
		preflight.stagedOrder,
	);
}
