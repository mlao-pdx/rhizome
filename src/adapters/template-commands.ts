import { MarkdownView, type TFile } from 'obsidian';
import { hasInternalRhizomeFlag, INTERNAL_RHIZOME_CODES } from '@core/search';
import { isPathInTemplateFolders } from '@core/templates';
import type RhizomePlugin from '../main';
import { registerBlockAuthoringCommands } from './block-authoring-commands';
import { registerProseInlineCommands } from './prose-inline-commands';
import { insertInlineExpressionAtSelection } from './rhizome-inline-suggest';
import {
	executeCollectTemplateInputs,
	executeResetTemplatePreviewInputs,
} from './template-preview-collector';
import { openInsertFromTemplatePicker, runNewNoteFromTemplateCommand } from './template-runner';
import { findOpenMarkdownLeafForPath } from './template-target-resolver';
import { registerUncertainCommands } from './uncertain-commands';
import { findUnresolvedInternalLinkAtEditorCursor } from './unresolved-link-adapter';
import { triggerNewNoteFromUnresolvedLink } from './unresolved-link-runner';

function resolveActiveAuthoringTemplateFile(plugin: RhizomePlugin): TFile | null {
	const file = plugin.app.workspace.getActiveFile();
	if (!file || typeof file.path !== 'string' || !file.path.toLowerCase().endsWith('.md')) {
		return null;
	}
	if (!isPathInTemplateFolders(file.path, plugin.getTemplateFolderConfig())) {
		return null;
	}
	const cache = plugin.app.metadataCache.getFileCache(file);
	if (hasInternalRhizomeFlag(cache?.frontmatter, INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY)) {
		return null;
	}
	return file;
}

/** Returns `true` when **Collect template inputs** is active for the current workspace note. */
export function canCollectTemplateInputs(plugin: RhizomePlugin): boolean {
	return resolveActiveAuthoringTemplateFile(plugin) !== null;
}

/** Returns `true` when **Reset template preview inputs** is active for the current workspace note. */
export function canResetTemplatePreviewInputs(plugin: RhizomePlugin): boolean {
	const file = plugin.app.workspace.getActiveFile();
	if (!file || typeof file.path !== 'string' || !file.path.toLowerCase().endsWith('.md')) {
		return false;
	}
	if (!isPathInTemplateFolders(file.path, plugin.getTemplateFolderConfig())) {
		return false;
	}
	return plugin.previewInputStore?.has(file.path) ?? false;
}

/** Registers all Rhizome commands on `plugin` (zero default hotkeys). */
export function registerRhizomeCommands(plugin: RhizomePlugin): void {
	plugin.addCommand({
		id: 'create-note-from-template',
		name: 'Create new note from template',
		callback: () => void runNewNoteFromTemplateCommand(plugin, 'default'),
	});
	plugin.addCommand({
		id: 'create-note-from-chosen-template',
		name: 'Create new note from chosen template',
		callback: () => void runNewNoteFromTemplateCommand(plugin, 'picker'),
	});
	plugin.addCommand({
		id: 'insert-from-template',
		name: 'Insert from template',
		editorCheckCallback: (checking, ed, ctx) => {
			const file = ctx.file;
			if (
				!file ||
				typeof file.extension !== 'string' ||
				file.extension.toLowerCase() !== 'md'
			) {
				return false;
			}
			if (!checking) {
				void openInsertFromTemplatePicker(plugin, ed, file);
			}
			return true;
		},
	});
	plugin.addCommand({
		id: 'create-note-from-unresolved-link',
		name: 'Create new note from unresolved link',
		editorCheckCallback: (checking, ed, ctx) => {
			const found = findUnresolvedInternalLinkAtEditorCursor(plugin, ed, ctx.file);
			if (!found || !ctx.file) return false;
			if (!checking) {
				const sourceLeaf =
					ctx instanceof MarkdownView
						? ctx.leaf
						: findOpenMarkdownLeafForPath(plugin.app, ctx.file.path);
				void triggerNewNoteFromUnresolvedLink(plugin, {
					sourceFile: ctx.file,
					sourceLeaf,
					target: found.link.target,
					invocation: 'command',
					mode: 'default',
				});
			}
			return true;
		},
	});
	plugin.addCommand({
		id: 'insert-inline-expression',
		name: 'Insert inline expression',
		editorCallback: (ed) => insertInlineExpressionAtSelection(ed),
	});
	registerProseInlineCommands(plugin);
	plugin.addCommand({
		id: 'collect-template-inputs',
		name: 'Collect template inputs',
		checkCallback: (checking) => {
			const file = resolveActiveAuthoringTemplateFile(plugin);
			if (!file) return false;
			if (!checking) void executeCollectTemplateInputs(plugin, file);
			return true;
		},
	});
	plugin.addCommand({
		id: 'reset-template-preview-inputs',
		name: 'Reset template preview inputs',
		checkCallback: (checking) => {
			if (!canResetTemplatePreviewInputs(plugin)) return false;
			if (!checking) executeResetTemplatePreviewInputs(plugin);
			return true;
		},
	});
	registerBlockAuthoringCommands(plugin);
	registerUncertainCommands(plugin);
}
