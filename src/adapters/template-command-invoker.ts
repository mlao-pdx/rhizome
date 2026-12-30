import { type Editor, normalizePath, Notice, type TFile } from 'obsidian';
import { hasRhizomeDoNotIndexFlag } from '@core/search';
import {
	extractTopLevelRhizomeBlocks,
	hasDoNotIndexFrontmatterText,
	isParsedBlockCreateBlock,
	isPathInTemplatesFolder,
	parseRhizomeTemplatePass1Async,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { markSensitive } from './logger-format';
import { executeCreateNoteFromTemplate, executeInsertFromTemplate } from './template-runner';
import { flushOpenMarkdownViewsForFile, readPartialOrLayoutFile } from './template-session';
import { readVaultNoteText } from './template-target-resolver';

function resolveValidTemplateFile(plugin: RhizomePlugin, filePath: string): TFile | null {
	const { app } = plugin;
	const folderConfig = plugin.getTemplateFolderConfig();
	const norm = normalizePath(filePath);
	if (!isPathInTemplatesFolder(norm, folderConfig)) return null;
	const file = app.vault.getFileByPath(norm);
	if (!file || (file as { deleted?: boolean }).deleted) return null;
	if (hasRhizomeDoNotIndexFlag(app.metadataCache.getFileCache(file)?.frontmatter)) {
		return null;
	}
	return file;
}

function warnAndNotifyUnavailable(
	plugin: RhizomePlugin,
	filePath: string,
	noticeText: string,
): void {
	plugin.loggerAdapter?.log(
		'warn',
		`Skipped RhizomeCommand execution for ${markSensitive(filePath)}`,
		{ source: 'template.commands', reason: markSensitive(noticeText) },
	);
	new Notice(noticeText);
}

/**
 * Lazily validates that `filePath` is an eligible `RhizomeCommand: create` template (`>= 1`
 * top-level `rhizome[-sample]` block, inside `templatesFolder`, not `RhizomeDoNotIndex: true`)
 * before invoking `executeCreateNoteFromTemplate` directly.
 */
export async function validateAndInvokeTemplateCreateCommand(
	plugin: RhizomePlugin,
	filePath: string,
): Promise<void> {
	const file = resolveValidTemplateFile(plugin, filePath);
	if (!file) {
		warnAndNotifyUnavailable(
			plugin,
			filePath,
			`Template "${filePath}" is missing or excluded via RhizomeDoNotIndex.`,
		);
		return;
	}
	await flushOpenMarkdownViewsForFile(plugin, file);
	const rawText = await readVaultNoteText(plugin.app, file);
	if (hasDoNotIndexFrontmatterText(rawText)) {
		warnAndNotifyUnavailable(
			plugin,
			file.path,
			`Template "${file.path}" is excluded via RhizomeDoNotIndex.`,
		);
		return;
	}
	const blocks = extractTopLevelRhizomeBlocks(rawText, {
		configDir: plugin.app.vault.configDir,
	});
	if (blocks.length === 0) {
		warnAndNotifyUnavailable(
			plugin,
			file.path,
			`Template "${file.path}" contains no rhizome or rhizome-sample codeblocks.`,
		);
		return;
	}
	await executeCreateNoteFromTemplate(plugin, file);
}

/**
 * Lazily validates that `filePath` is an eligible `RhizomeCommand: insert` template (`>= 1`
 * `InsertBlock` without direct or transitive `{% target %}`, inside `templatesFolder`, not
 * `RhizomeDoNotIndex: true`) before invoking `executeInsertFromTemplate` directly.
 */
export async function validateAndInvokeTemplateInsertCommand(
	plugin: RhizomePlugin,
	editor: Editor,
	activeFile: TFile,
	filePath: string,
): Promise<void> {
	const file = resolveValidTemplateFile(plugin, filePath);
	if (!file) {
		warnAndNotifyUnavailable(
			plugin,
			filePath,
			`Template "${filePath}" is missing or excluded via RhizomeDoNotIndex.`,
		);
		return;
	}
	await flushOpenMarkdownViewsForFile(plugin, file);
	const rawText = await readVaultNoteText(plugin.app, file);
	if (hasDoNotIndexFrontmatterText(rawText)) {
		warnAndNotifyUnavailable(
			plugin,
			file.path,
			`Template "${file.path}" is excluded via RhizomeDoNotIndex.`,
		);
		return;
	}
	const folderConfig = plugin.getTemplateFolderConfig();
	const blocks = extractTopLevelRhizomeBlocks(rawText, {
		configDir: folderConfig.configDir,
	});
	let hasInsertBlock = false;
	for (const block of blocks) {
		const parsed = await parseRhizomeTemplatePass1Async(
			block.source,
			folderConfig,
			(rel: string) => readPartialOrLayoutFile(plugin.app, rel),
			{
				...(block.fromPath !== null ? { fromPath: block.fromPath } : {}),
				sourcePath: file.path,
				folderConfig,
			},
		);
		if (!isParsedBlockCreateBlock(parsed, block.source)) {
			hasInsertBlock = true;
			break;
		}
	}
	if (!hasInsertBlock) {
		warnAndNotifyUnavailable(
			plugin,
			file.path,
			`Template "${file.path}" has no insertable codeblock without {% target %}.`,
		);
		return;
	}
	await executeInsertFromTemplate(plugin, editor, activeFile, file);
}
