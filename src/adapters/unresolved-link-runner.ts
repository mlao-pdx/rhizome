import { Notice, type PaneType, type TFile, type WorkspaceLeaf } from 'obsidian';
import {
	type ClassifiedInternalLinkTarget,
	resolveMappedTemplateForFolder,
	resolveTemplateFolders,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { openModalWithUnloadSignal } from '../ui/modal-lifecycle';
import { discoverExecutableTemplates, TemplatePickerModal } from '../ui/template-picker-modal';
import { trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';
import {
	evaluateTemplateSingleNoteEligibility,
	resolveExecutableMappedTemplateFile,
} from './template-mapping-resolver';
import { readPartialOrLayoutFile } from './template-session';
import {
	executeNewNoteFromUnresolvedLinkTemplate,
	type UnresolvedLinkExecutionContext,
	type UnresolvedLinkTemplateOutcome,
} from './unresolved-link-preflight';
import {
	resolveUnresolvedLinkTargetForFile,
	type UnresolvedLinkObstructionReason,
} from './vault-target-tree';

export type UnresolvedLinkInvocationKind = 'click' | 'menu' | 'command';

export interface TriggerNewNoteFromUnresolvedLinkRequest {
	readonly sourceFile: TFile;
	readonly sourceLeaf?: WorkspaceLeaf | null | undefined;
	readonly target: Extract<ClassifiedInternalLinkTarget, { readonly kind: 'note' }>;
	readonly invocation: UnresolvedLinkInvocationKind;
	readonly mode?: 'default' | 'picker' | undefined;
	readonly newLeaf?: PaneType | boolean | undefined;
}

export type TriggerUnresolvedLinkOutcome =
	| { readonly kind: 'aborted' }
	| { readonly kind: 'obstructed'; readonly reason: UnresolvedLinkObstructionReason }
	| { readonly kind: 'openedExistingNote'; readonly path: string }
	| { readonly kind: 'delegatedToObsidian' }
	| { readonly kind: 'noEligibleTemplates' }
	| { readonly kind: 'pickerOpened'; readonly itemCount: number }
	| { readonly kind: 'executed'; readonly outcome: UnresolvedLinkTemplateOutcome };

async function runTriggerUnresolvedLinkImpl(
	plugin: RhizomePlugin,
	request: TriggerNewNoteFromUnresolvedLinkRequest,
): Promise<TriggerUnresolvedLinkOutcome> {
	if (plugin.isUnloaded) {
		return { kind: 'aborted' };
	}
	const { folderConfig, resolution } = resolveUnresolvedLinkTargetForFile(
		plugin,
		request.sourceFile,
		request.target,
	);

	if (resolution.kind === 'obstructed') {
		plugin.loggerAdapter?.log(
			'error',
			`Cannot create note from unresolved link ${markSensitive(request.target.rawLinktext)}: ${markSensitive(resolution.message)}`,
			{
				source: 'template.run',
				trigger: 'unresolvedLink',
				reason: resolution.reason,
			},
		);
		new Notice(resolution.message);
		return { kind: 'obstructed', reason: resolution.reason };
	}

	if (resolution.kind === 'openExistingNote') {
		await plugin.app.workspace.openLinkText(
			`${resolution.existingPath}${request.target.subpath}`,
			request.sourceFile.path,
			request.newLeaf ?? false,
		);
		return { kind: 'openedExistingNote', path: resolution.existingPath };
	}

	const execCtx: UnresolvedLinkExecutionContext = {
		sourceFile: request.sourceFile,
		sourceLeaf: request.sourceLeaf,
		targetPath: resolution.targetPath,
		subpath: request.target.subpath,
	};
	const readTemplateFile = (relPath: string): Promise<string | null> =>
		readPartialOrLayoutFile(plugin.app, relPath);

	let matchedMapping = false;
	if ((request.mode ?? 'default') === 'default') {
		const mapped = resolveMappedTemplateForFolder(
			resolution.parentFolder,
			plugin.settings.templateMappings,
			folderConfig,
		);
		if (mapped !== null) {
			matchedMapping = true;
			const lookup = await resolveExecutableMappedTemplateFile(
				plugin.app,
				mapped.template,
				folderConfig,
			);
			if (plugin.isUnloaded) return { kind: 'aborted' };
			if (lookup.ok) {
				const elig = await evaluateTemplateSingleNoteEligibility(
					plugin.app,
					lookup.file,
					folderConfig,
					readTemplateFile,
				);
				if (plugin.isUnloaded) return { kind: 'aborted' };
				if (elig.eligible) {
					const outcome = await executeNewNoteFromUnresolvedLinkTemplate(
						plugin,
						lookup.file,
						execCtx,
					);
					return { kind: 'executed', outcome };
				}
				plugin.loggerAdapter?.log(
					'warn',
					`Folder template ${markSensitive(mapped.template)} mapped for ${markSensitive(mapped.folder)} is ineligible for unresolved link (${elig.reason}); opening template picker`,
					{
						source: 'template.run',
						trigger: 'unresolvedLink',
						folder: markSensitive(mapped.folder),
						template: markSensitive(mapped.template),
						reason: elig.reason,
					},
				);
				new Notice(
					`Folder template "${mapped.template}" for "${mapped.folder}" creates multiple notes and cannot be used for an unresolved link. Select a template instead.`,
				);
			} else {
				plugin.loggerAdapter?.log(
					'warn',
					`Folder template ${markSensitive(mapped.template)} mapped for ${markSensitive(mapped.folder)} could not be run (${lookup.reason}); opening template picker`,
					{
						source: 'template.run',
						trigger: 'unresolvedLink',
						folder: markSensitive(mapped.folder),
						template: markSensitive(mapped.template),
						reason: lookup.reason,
					},
				);
				new Notice(
					`Folder template "${mapped.template}" for "${mapped.folder}" is unavailable: ${lookup.message} Select a template instead.`,
				);
			}
		}
	}

	const items = await discoverExecutableTemplates(plugin.app, folderConfig, {
		singleNoteOnly: true,
		readTemplateFile,
	});
	if (plugin.isUnloaded) return { kind: 'aborted' };
	if (items.length === 0) {
		if (request.invocation === 'click' && !matchedMapping) {
			await plugin.app.workspace.openLinkText(
				request.target.rawLinktext,
				request.sourceFile.path,
				request.newLeaf ?? false,
			);
			return { kind: 'delegatedToObsidian' };
		}
		const resolved = resolveTemplateFolders(folderConfig);
		const anyExecutable = await discoverExecutableTemplates(plugin.app, folderConfig, {
			readTemplateFile,
		});
		if (plugin.isUnloaded) return { kind: 'aborted' };
		const msg =
			anyExecutable.length > 0
				? `No single-note templates found in "${resolved.templatesFolder}" — templates that create multiple notes cannot be used for an unresolved link.`
				: `No templates with a \`\`\`rhizome or \`\`\`rhizome-sample codeblock found in "${resolved.templatesFolder}".`;
		const logMsg =
			anyExecutable.length > 0
				? `No single-note templates found in ${markSensitive(resolved.templatesFolder)} — templates that create multiple notes cannot be used for an unresolved link.`
				: `No templates with a \`\`\`rhizome or \`\`\`rhizome-sample codeblock found in ${markSensitive(resolved.templatesFolder)}.`;
		plugin.loggerAdapter?.log('warn', logMsg, {
			source: 'template.run',
			trigger: 'unresolvedLink',
			reason: anyExecutable.length > 0 ? 'only_multi_note_templates' : 'no_templates',
		});
		new Notice(msg);
		return { kind: 'noEligibleTemplates' };
	}

	openModalWithUnloadSignal(
		new TemplatePickerModal(plugin.app, items, 'newNote', (chosen) => {
			if (plugin.isUnloaded) return;
			void executeNewNoteFromUnresolvedLinkTemplate(plugin, chosen.file, execCtx);
		}),
		plugin.unloadSignal,
	);
	return { kind: 'pickerOpened', itemCount: items.length };
}

/**
 * Initiates `NewNoteFromUnresolvedLink` (Steps 1–8), resolving `TargetNote`, matching
 * `TemplateMapping` or opening `TemplatePickerModal` (`singleNoteOnly: true`), and delegating
 * transparently to `workspace.openLinkText` when clicked in a vault with zero eligible templates.
 */
export function triggerNewNoteFromUnresolvedLink(
	plugin: RhizomePlugin,
	request: TriggerNewNoteFromUnresolvedLinkRequest,
): Promise<TriggerUnresolvedLinkOutcome> {
	const promise = runTriggerUnresolvedLinkImpl(plugin, request);
	return __DEV__
		? trackDevPromise(plugin.app, promise, 'template.triggerUnresolvedLink')
		: promise;
}
