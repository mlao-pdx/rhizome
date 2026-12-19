import { type Editor, Notice, type TFile } from 'obsidian';
import {
	resolveMappedTemplateForFolder,
	resolveTemplateFolders,
	type TemplateFolderConfig,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { openModalWithUnloadSignal } from '../ui/modal-lifecycle';
import { discoverExecutableTemplates, TemplatePickerModal } from '../ui/template-picker-modal';
import { trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';
import { resolveTemplateFolderLadder } from './template-folder-ladder';
import { resolveExecutableMappedTemplateFile } from './template-mapping-resolver';
import { executeCreateNoteFromTemplate, executeInsertFromTemplate } from './template-runner';
import { readPartialOrLayoutFile } from './template-session';

/** Discovers executable templates in `<rhizomeFolder>/templates` and opens `TemplatePickerModal` for `"newNote"`. */
export function openCreateNoteFromTemplatePicker(
	plugin: RhizomePlugin,
	activeFileOverride?: TFile | null,
): Promise<void> {
	const activeFileAtTrigger =
		activeFileOverride !== undefined
			? activeFileOverride
			: plugin.app.workspace.getActiveFile();
	const run = async (): Promise<void> => {
		if (plugin.isUnloaded) return;
		const folderConfig: TemplateFolderConfig = {
			rhizomeFolder: plugin.settings.rhizomeFolder,
			configDir: plugin.app.vault.configDir,
		};
		const items = await discoverExecutableTemplates(plugin.app, folderConfig);
		if (plugin.isUnloaded) return;
		if (items.length === 0) {
			const resolved = resolveTemplateFolders(folderConfig);
			new Notice(
				`No templates with a \`\`\`rhizome or \`\`\`rhizome-sample codeblock found in "${resolved.templatesFolder}".`,
			);
			return;
		}
		openModalWithUnloadSignal(
			new TemplatePickerModal(plugin.app, items, 'newNote', (chosen) => {
				if (plugin.isUnloaded) return;
				void executeCreateNoteFromTemplate(plugin, chosen.file, activeFileAtTrigger);
			}),
			plugin.unloadSignal,
		);
	};
	const promise = run();
	return __DEV__ ? trackDevPromise(plugin.app, promise, 'template.openCreatePicker') : promise;
}

/**
 * Runs **Create new note from template** (`mode === 'default'`, checking longest-prefix
 * `templateMappings` first with graceful `Notice` + picker fallback) or
 * **Create new note from chosen template** (`mode === 'picker'`, always opening `TemplatePickerModal`).
 */
export function runNewNoteFromTemplateCommand(
	plugin: RhizomePlugin,
	mode: 'default' | 'picker',
): Promise<void> {
	const activeFileAtTrigger = plugin.app.workspace.getActiveFile();
	if (mode === 'picker') {
		return openCreateNoteFromTemplatePicker(plugin, activeFileAtTrigger);
	}
	const run = async (): Promise<void> => {
		const folderConfig: TemplateFolderConfig = {
			rhizomeFolder: plugin.settings.rhizomeFolder,
			configDir: plugin.app.vault.configDir,
		};
		const ladder = resolveTemplateFolderLadder(
			plugin.app,
			folderConfig,
			plugin.settings.newNoteDefaultFolderRung,
			activeFileAtTrigger,
			plugin.settings.newNoteFallbackFolder,
		);
		const mapped = resolveMappedTemplateForFolder(
			ladder.default,
			plugin.settings.templateMappings,
			folderConfig,
		);
		if (mapped !== null) {
			const lookup = await resolveExecutableMappedTemplateFile(
				plugin.app,
				mapped.template,
				folderConfig,
			);
			if (plugin.isUnloaded) return;
			if (lookup.ok) {
				await executeCreateNoteFromTemplate(plugin, lookup.file, activeFileAtTrigger);
				return;
			}
			plugin.loggerAdapter?.log(
				'warn',
				`Folder template ${markSensitive(mapped.template)} mapped for ${markSensitive(mapped.folder)} could not be run (${lookup.reason}); opening template picker`,
				{
					source: 'template.run',
					trigger: 'newNote',
					folder: markSensitive(mapped.folder),
					template: markSensitive(mapped.template),
					reason: lookup.reason,
				},
			);
			new Notice(
				`Folder template "${mapped.template}" for "${mapped.folder}" is unavailable: ${lookup.message} Select a template instead.`,
			);
		}
		await openCreateNoteFromTemplatePicker(plugin, activeFileAtTrigger);
	};
	const promise = run();
	return __DEV__ ? trackDevPromise(plugin.app, promise, 'template.runNewNoteCommand') : promise;
}

/** Discovers eligible templates (`>= 1` `InsertBlock`) in `<rhizomeFolder>/templates` and opens `TemplatePickerModal` for `"atCursor"`. */
export function openInsertFromTemplatePicker(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile | null,
): Promise<void> {
	const run = async (): Promise<void> => {
		if (!hostFile || hostFile.extension.toLowerCase() !== 'md') {
			new Notice(
				'Open a Markdown note in an active editor before inserting from a template.',
			);
			return;
		}
		const folderConfig: TemplateFolderConfig = {
			rhizomeFolder: plugin.settings.rhizomeFolder,
			configDir: plugin.app.vault.configDir,
		};
		const readTemplateFile = (relPath: string): Promise<string | null> =>
			readPartialOrLayoutFile(plugin.app, relPath);
		const items = await discoverExecutableTemplates(plugin.app, folderConfig, {
			requireInsertBlock: true,
			readTemplateFile,
		});
		if (plugin.isUnloaded) return;
		if (items.length === 0) {
			const resolved = resolveTemplateFolders(folderConfig);
			const anyExecutable = await discoverExecutableTemplates(plugin.app, folderConfig, {
				readTemplateFile,
			});
			if (plugin.isUnloaded) return;
			if (anyExecutable.length > 0) {
				new Notice(
					`No insertable templates found in "${resolved.templatesFolder}" — templates where every codeblock uses {% target %} only create notes.`,
				);
			} else {
				new Notice(
					`No templates with a \`\`\`rhizome or \`\`\`rhizome-sample codeblock found in "${resolved.templatesFolder}".`,
				);
			}
			return;
		}
		openModalWithUnloadSignal(
			new TemplatePickerModal(plugin.app, items, 'atCursor', (chosen) => {
				if (plugin.isUnloaded) return;
				void executeInsertFromTemplate(plugin, editor, hostFile, chosen.file);
			}),
			plugin.unloadSignal,
		);
	};
	const promise = run();
	return __DEV__ ? trackDevPromise(plugin.app, promise, 'template.openInsertPicker') : promise;
}
