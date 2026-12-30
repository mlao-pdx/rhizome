import type { FS } from 'liquidjs';
import {
	BLOCKED_PATH_SENTINEL,
	isContainedInVaultFolder,
	type ResolvedTemplateFolders,
	resolveTemplateFolders,
} from './folder-paths';
import {
	extractSinglePartialOrLayoutBlock,
	resolvePartialOrLayoutKind,
} from './partial-layout-block';
import { maskQueryBlockBodies } from './query-tag';
import { hasDoNotIndexFrontmatterText } from './system-frontmatter-yaml';
import { TaggedTemplateDiagnosticError } from './target-tag';
import type { TemplateFolderConfig } from './types';

export { type ResolvedTemplateFolders, resolveTemplateFolders };

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const NBSP_CHAR_RE = /[\u00A0\u202F]/g;

function normalizeRelativeFilePath(dir: string, file: string, ext: string): string {
	if (
		typeof dir !== 'string' ||
		typeof file !== 'string' ||
		file.includes('\0') ||
		dir.includes('\0')
	) {
		return BLOCKED_PATH_SENTINEL;
	}
	const trimmedFile = file.trim();
	if (
		trimmedFile.length === 0 ||
		trimmedFile.startsWith('/') ||
		trimmedFile.startsWith('\\') ||
		URL_SCHEME_RE.test(trimmedFile) ||
		WINDOWS_DRIVE_RE.test(trimmedFile)
	) {
		return BLOCKED_PATH_SENTINEL;
	}

	const normalizedFile = trimmedFile.replace(/\\/g, '/');
	const fileSegments = normalizedFile.split('/');
	if (fileSegments.some((seg) => seg.length === 0 || seg.startsWith('.'))) {
		return BLOCKED_PATH_SENTINEL;
	}

	const normalizedDir = dir
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '');
	if (normalizedDir.length === 0) {
		return BLOCKED_PATH_SENTINEL;
	}
	const dirSegments = normalizedDir.split('/');
	if (dirSegments.some((seg) => seg.length === 0 || seg.startsWith('.'))) {
		return BLOCKED_PATH_SENTINEL;
	}

	let relPath = `${dirSegments.join('/')}/${fileSegments.join('/')}`;
	if (ext && !relPath.toLowerCase().endsWith(ext.toLowerCase())) {
		relPath += ext;
	}
	return relPath;
}

/**
 * Resolves a partial or layout reference (`file`) against its root folder (`dir`) and extension (`ext`)
 * using the same normalization rules as `VaultLiquidFs.resolve()`.
 */
export function normalizeTemplateLookupPath(
	dir: string,
	file: string,
	ext: string = '.md',
): string {
	return normalizeRelativeFilePath(dir, file, ext);
}

/**
 * Checks whether a vault-relative folder or file path equals or resides inside the configured
 * `rhizomeFolder` root directory.
 */
export function isPathInRhizomeFolder(vaultPath: unknown, config?: TemplateFolderConfig): boolean {
	if (typeof vaultPath !== 'string' || vaultPath.length === 0) {
		return false;
	}
	const resolved = resolveTemplateFolders(config);
	const normPath = vaultPath
		.replace(NBSP_CHAR_RE, ' ')
		.trim()
		.replace(/\\/g, '/')
		.replace(/\/+/g, '/')
		.replace(/^\/+|\/+$/g, '')
		.toLowerCase();
	if (normPath.length === 0) {
		return false;
	}
	const lowerRoot = resolved.rhizomeFolder.toLowerCase();
	return normPath === lowerRoot || normPath.startsWith(`${lowerRoot}/`);
}

/**
 * Checks whether a vault-relative file path resides inside any of the owned
 * `<rhizomeFolder>/{templates,partials,layouts}` directories.
 */
export function isPathInTemplateFolders(
	vaultPath: unknown,
	config?: TemplateFolderConfig,
): boolean {
	if (typeof vaultPath !== 'string' || vaultPath.length === 0) {
		return false;
	}
	const resolved = resolveTemplateFolders(config);
	const allowedRoots = [
		resolved.templatesFolder,
		resolved.partialsFolder,
		resolved.layoutsFolder,
	];
	return allowedRoots.some((root) =>
		isContainedInVaultFolder(root, vaultPath, resolved.configDir, resolved.logsFolder),
	);
}

/**
 * Checks whether a vault-relative file path resides specifically inside `<rhizomeFolder>/templates`
 * (used for `TemplatePicker` and `TemplateMapping` discovery).
 */
export function isPathInTemplatesFolder(
	vaultPath: unknown,
	config?: TemplateFolderConfig,
): boolean {
	if (typeof vaultPath !== 'string' || vaultPath.length === 0) {
		return false;
	}
	const resolved = resolveTemplateFolders(config);
	return isContainedInVaultFolder(
		resolved.templatesFolder,
		vaultPath,
		resolved.configDir,
		resolved.logsFolder,
	);
}

/**
 * Checks whether a vault-relative file path resides specifically inside `<rhizomeFolder>/calibration`.
 */
export function isPathInCalibrationFolder(
	vaultPath: unknown,
	config?: TemplateFolderConfig,
): boolean {
	if (typeof vaultPath !== 'string' || vaultPath.length === 0) {
		return false;
	}
	const resolved = resolveTemplateFolders(config);
	return isContainedInVaultFolder(
		resolved.calibrationFolder,
		vaultPath,
		resolved.configDir,
		resolved.logsFolder,
	);
}

/**
 * Checks whether a vault-relative folder or file path equals or resides inside `<rhizomeFolder>/logs`
 * (matched case-insensitively).
 */
export function isPathInLogsFolder(vaultPath: unknown, config?: TemplateFolderConfig): boolean {
	if (typeof vaultPath !== 'string' || vaultPath.length === 0) {
		return false;
	}
	const resolved = resolveTemplateFolders(config);
	const normPath = vaultPath
		.replace(NBSP_CHAR_RE, ' ')
		.trim()
		.replace(/\\/g, '/')
		.replace(/\/+/g, '/')
		.replace(/^\/+|\/+$/g, '')
		.toLowerCase();
	if (normPath.length === 0) {
		return false;
	}
	const lowerLogs = resolved.logsFolder.toLowerCase();
	return normPath === lowerLogs || normPath.startsWith(`${lowerLogs}/`);
}

/**
 * Creates a strictly sandboxed, vault-scoped LiquidJS `FS` implementation that:
 * - Never touches Node `fs` or browser `XMLHttpRequest`.
 * - Enforces containment inside `<rhizomeFolder>/{templates,partials,layouts}`.
 * - Blocks path traversal (`..`), hidden dot-directories, absolute paths, URL schemes, `configDir`,
 *   `<rhizomeFolder>/logs/`, and notes opted out via `RhizomeDoNotIndex: true`.
 * - Enforces the single-fenced-codeblock contract on `partials/` and `layouts/` in `readFile()`,
 *   storing extracted `block.source` in `fileSources` and `block.bodyStartLine - 1` in `fileLineOffsets`.
 */
export function createVaultLiquidFs(
	folders: ResolvedTemplateFolders,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
	fileSources?: Map<string, string>,
	fileLineOffsets?: Map<string, number>,
): FS {
	const allowedRoots = [folders.templatesFolder, folders.partialsFolder, folders.layoutsFolder];
	const rawFileCache = new Map<string, Promise<string | null>>();

	const isAllowedFile = (filepath: string): boolean =>
		allowedRoots.some((root) =>
			isContainedInVaultFolder(root, filepath, folders.configDir, folders.logsFolder),
		);

	const loadRawSafeFile = (filepath: string): Promise<string | null> => {
		if (!readTemplateFile || !isAllowedFile(filepath)) {
			return Promise.resolve(null);
		}
		let pending = rawFileCache.get(filepath);
		if (!pending) {
			pending = Promise.resolve()
				.then(() => readTemplateFile(filepath))
				.then((content) => {
					if (typeof content !== 'string' || hasDoNotIndexFrontmatterText(content)) {
						return null;
					}
					return content;
				})
				.catch(() => null);
			rawFileCache.set(filepath, pending);
		}
		return pending;
	};

	return {
		sep: '/',
		dirname(filepath: string): string {
			const idx = filepath.lastIndexOf('/');
			return idx <= 0 ? '' : filepath.slice(0, idx);
		},
		resolve(dir: string, file: string, ext: string): string {
			return normalizeRelativeFilePath(dir, file, ext);
		},
		contains(root: string, file: string): Promise<boolean> {
			return Promise.resolve(
				isContainedInVaultFolder(root, file, folders.configDir, folders.logsFolder),
			);
		},
		containsSync(root: string, file: string): boolean {
			return isContainedInVaultFolder(root, file, folders.configDir, folders.logsFolder);
		},
		async exists(filepath: string): Promise<boolean> {
			const content = await loadRawSafeFile(filepath);
			return content !== null;
		},
		existsSync(_filepath: string): boolean {
			return false;
		},
		async readFile(filepath: string): Promise<string> {
			const rawContent = await loadRawSafeFile(filepath);
			if (rawContent === null) {
				throw new Error(
					`ENOENT: Template file '${filepath}' does not exist in allowed vault template folders.`,
				);
			}
			const kind = resolvePartialOrLayoutKind(filepath, folders);
			if (kind !== null) {
				const extracted = extractSinglePartialOrLayoutBlock(rawContent, {
					filepath,
					kind,
					folderConfig: folders,
				});
				if (!extracted.ok) {
					fileSources?.set(filepath, rawContent);
					fileLineOffsets?.set(filepath, 0);
					throw new TaggedTemplateDiagnosticError(extracted.diagnostic);
				}
				fileSources?.set(filepath, extracted.block.source);
				fileLineOffsets?.set(filepath, Math.max(0, extracted.block.bodyStartLine - 1));
				return maskQueryBlockBodies(extracted.block.source);
			}
			fileSources?.set(filepath, rawContent);
			fileLineOffsets?.set(filepath, 0);
			return maskQueryBlockBodies(rawContent);
		},
		readFileSync(filepath: string): string {
			throw new Error(
				`Synchronous template file access is disabled for '${filepath}'; use async rendering.`,
			);
		},
	};
}
