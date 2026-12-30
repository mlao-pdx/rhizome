import { type App, normalizePath } from 'obsidian';
import {
	extractFolderRelativeDisplayPath,
	isPathInCalibrationFolder,
	resolveTemplateFolders,
	type TemplateFolderConfig,
} from '@core/templates';
import {
	buildCalibrationDeckCatalog,
	type CalibrationDeckCatalog,
	DEFAULT_CALIBRATION_FILENAME,
	formatDefaultCalibrationMarkdown,
	getAllCalibrationFactoids,
	type ParsedCalibrationNote,
	parseCalibrationNoteMarkdown,
} from '@core/uncertain';
import type { LoggerPort } from '@ports/logger-port';
import { markSensitive } from './logger-format';
import { collectMarkdownFilesInVaultSubfolder } from './template-mapping-resolver';
import { ensureVaultParentFolders, inspectVaultTargetPath } from './vault-target-tree';

export async function loadVaultCalibrationCatalog(
	app: App,
	folderConfig: TemplateFolderConfig,
	logger?: LoggerPort,
	signal?: AbortSignal | null,
): Promise<CalibrationDeckCatalog> {
	const resolved = resolveTemplateFolders(folderConfig);
	const files = [
		...collectMarkdownFilesInVaultSubfolder(app, resolved.calibrationFolder, (path) =>
			isPathInCalibrationFolder(path, folderConfig),
		),
	].sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }));
	const parsedNotes: ParsedCalibrationNote[] = [];

	for (const file of files) {
		if (signal?.aborted) break;
		const displayPath = extractFolderRelativeDisplayPath(file.path, resolved.calibrationFolder);
		try {
			const content = await app.vault.cachedRead(file);
			if (signal?.aborted) break;
			const parsed = parseCalibrationNoteMarkdown(content, displayPath);
			parsedNotes.push(parsed);
			if (parsed.skippedCount > 0) {
				logger?.log('warn', 'Skipped malformed rows in calibration deck note', {
					source: 'calibration.loader',
					path: markSensitive(file.path),
					skippedCount: parsed.skippedCount,
					validCount: parsed.questions.length,
				});
			}
		} catch (err: unknown) {
			logger?.log('warn', 'Failed to read calibration deck note', {
				source: 'calibration.loader',
				path: markSensitive(file.path),
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	return buildCalibrationDeckCatalog(parsedNotes, getAllCalibrationFactoids());
}

export async function createDefaultCalibrationNoteInVault(
	app: App,
	folderConfig: TemplateFolderConfig,
	logger?: LoggerPort,
	signal?: AbortSignal | null,
): Promise<
	| {
			readonly ok: true;
			readonly createdPath: string;
			readonly alreadyExisted: boolean;
			readonly catalog: CalibrationDeckCatalog;
	  }
	| { readonly ok: false; readonly error: string }
> {
	if (signal?.aborted) {
		return { ok: false, error: 'Plugin unloaded.' };
	}
	const resolved = resolveTemplateFolders(folderConfig);
	const desiredPath = normalizePath(
		`${resolved.calibrationFolder}/${DEFAULT_CALIBRATION_FILENAME}`,
	);
	try {
		const canonicalPath = await ensureVaultParentFolders(app, desiredPath, signal);
		if (signal?.aborted) {
			return { ok: false, error: 'Plugin unloaded.' };
		}
		const existing = inspectVaultTargetPath(app, canonicalPath);
		if (existing?.kind === 'folder') {
			return {
				ok: false,
				error: `Cannot create "${canonicalPath}" because a folder already exists at that path.`,
			};
		}
		if (existing?.kind === 'file') {
			const catalog = await loadVaultCalibrationCatalog(app, folderConfig, logger, signal);
			return {
				ok: true,
				createdPath: existing.canonicalPath,
				alreadyExisted: true,
				catalog,
			};
		}

		const markdown = formatDefaultCalibrationMarkdown(getAllCalibrationFactoids());
		await app.vault.create(canonicalPath, markdown);
		const catalog = await loadVaultCalibrationCatalog(app, folderConfig, logger, signal);
		return {
			ok: true,
			createdPath: canonicalPath,
			alreadyExisted: false,
			catalog,
		};
	} catch (err: unknown) {
		const message = err instanceof Error ? err.message : String(err);
		logger?.log('warn', 'Failed to create DefaultQuestions.md calibration note', {
			source: 'calibration.loader',
			path: markSensitive(desiredPath),
			error: message,
		});
		return { ok: false, error: message };
	}
}
