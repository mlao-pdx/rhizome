import type { FS } from 'liquidjs';
import { maskQueryBlockBodies } from './query-tag';
import type { TemplateFolderConfig } from './types';

export const DEFAULT_RHIZOME_FOLDER = '◊Rhizome';

const DEFAULT_LOGS_FOLDER = `${DEFAULT_RHIZOME_FOLDER}/logs`;
const BLOCKED_PATH_SENTINEL = '__rhizome_blocked_path__';
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const ILLEGAL_FOLDER_CHAR_RE = /[:*?"<>|]/;
const NBSP_CHAR_RE = /[\u00A0\u202F]/g;
const FRONTMATTER_OPEN_RE = /^---\r?\n/;
const FRONTMATTER_CLOSE_RE = /\r?\n---(?:\r?\n|$)/;
const FRONTMATTER_DO_NOT_INDEX_RE =
	/(?:^|\r?\n)◊Rhizome\s*:\s*(?:\r?\n[ \t]+["']?001["']?\s*:|\{[^\r\n}]*["']?001["']?\s*:)/;

function hasDoNotIndexFrontmatterText(raw: string): boolean {
	const openMatch = FRONTMATTER_OPEN_RE.exec(raw);
	if (!openMatch) {
		return false;
	}
	const afterOpen = openMatch[0].length;
	if (raw.startsWith('---', afterOpen)) {
		return false;
	}
	const closeMatch = FRONTMATTER_CLOSE_RE.exec(raw.slice(afterOpen));
	if (!closeMatch) {
		return false;
	}
	const frontmatterBody = raw.slice(afterOpen, afterOpen + closeMatch.index);
	return FRONTMATTER_DO_NOT_INDEX_RE.test(frontmatterBody);
}

function hasControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) {
			return true;
		}
	}
	return false;
}

/**
 * Resolved, normalized vault-relative folder paths owned underneath `rhizomeFolder`.
 */
export interface ResolvedTemplateFolders {
	readonly rhizomeFolder: string;
	readonly templatesFolder: string;
	readonly partialsFolder: string;
	readonly layoutsFolder: string;
	readonly logsFolder: string;
	readonly configDir: string | null;
}

function parseCandidateFolderSegments(
	rawFolder: string,
	configDir?: string,
):
	| { readonly ok: true; readonly joined: string }
	| { readonly ok: false; readonly reason: string } {
	if (hasControlChars(rawFolder)) {
		return { ok: false, reason: 'Folder path contains control characters.' };
	}
	const trimmed = rawFolder
		.replace(NBSP_CHAR_RE, ' ')
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '');
	if (trimmed.length === 0) {
		return {
			ok: false,
			reason: 'Enter a non-empty folder name (cannot be the vault root).',
		};
	}
	if (
		URL_SCHEME_RE.test(trimmed) ||
		WINDOWS_DRIVE_RE.test(trimmed) ||
		ILLEGAL_FOLDER_CHAR_RE.test(trimmed)
	) {
		return { ok: false, reason: 'Folder path contains invalid characters.' };
	}
	const segments = trimmed
		.split('/')
		.map((seg) => seg.trim())
		.filter((seg) => seg.length > 0);
	if (segments.length === 0 || segments.some((seg) => seg.startsWith('.') || seg.endsWith('.'))) {
		return {
			ok: false,
			reason: 'Folder path cannot contain "." or ".." segments or hidden dot-folders.',
		};
	}
	const joined = segments.join('/');
	const normConfigDir =
		typeof configDir === 'string'
			? configDir
					.trim()
					.replace(/\\/g, '/')
					.replace(/^\/+|\/+$/g, '')
					.toLowerCase()
			: '';
	const joinedLower = joined.toLowerCase();
	if (
		normConfigDir.length > 0 &&
		(joinedLower === normConfigDir ||
			joinedLower.startsWith(`${normConfigDir}/`) ||
			normConfigDir.startsWith(`${joinedLower}/`))
	) {
		return {
			ok: false,
			reason: `Folder path cannot overlap with the vault configuration folder ("${configDir ?? ''}").`,
		};
	}
	return { ok: true, joined };
}

/**
 * Validates a candidate `rhizomeFolder` setting value. Returns `undefined` when valid or a
 * concise human-readable error message suitable for Obsidian's declarative settings `validate`.
 */
export function validateRhizomeFolderPath(
	rawFolder: unknown,
	configDir?: string,
): string | undefined {
	if (typeof rawFolder !== 'string') {
		return 'Enter a non-empty folder name (cannot be the vault root).';
	}
	const res = parseCandidateFolderSegments(rawFolder, configDir);
	return res.ok ? undefined : res.reason;
}

/**
 * Normalizes a vault-relative `rhizomeFolder` path, rejecting the vault root (`""` or `"/"`),
 * traversal segments (`..`), hidden dot-directories, illegal filename characters, and `configDir`
 * by falling back to `defaultFolder` (or `DEFAULT_RHIZOME_FOLDER`).
 */
export function normalizeRhizomeFolderPath(
	rawFolder: string | undefined,
	defaultFolder: string = DEFAULT_RHIZOME_FOLDER,
	configDir?: string,
): string {
	if (typeof rawFolder === 'string') {
		const parsed = parseCandidateFolderSegments(rawFolder, configDir);
		if (parsed.ok) {
			return parsed.joined;
		}
	}
	const fallback = parseCandidateFolderSegments(defaultFolder, configDir);
	return fallback.ok ? fallback.joined : DEFAULT_RHIZOME_FOLDER;
}

/**
 * Resolves `TemplateFolderConfig` into the fixed subdirectory layout under `rhizomeFolder`
 * (`<rhizomeFolder>/{templates,partials,layouts,logs}`).
 */
export function resolveTemplateFolders(config?: TemplateFolderConfig): ResolvedTemplateFolders {
	const rawConfigDir =
		typeof config?.configDir === 'string'
			? config.configDir
					.trim()
					.replace(/\\/g, '/')
					.replace(/^\/+|\/+$/g, '')
			: '';
	const configDir = rawConfigDir.length > 0 ? rawConfigDir : null;
	const rhizomeFolder = normalizeRhizomeFolderPath(
		config?.rhizomeFolder,
		DEFAULT_RHIZOME_FOLDER,
		configDir ?? undefined,
	);
	return Object.freeze({
		rhizomeFolder,
		templatesFolder: `${rhizomeFolder}/templates`,
		partialsFolder: `${rhizomeFolder}/partials`,
		layoutsFolder: `${rhizomeFolder}/layouts`,
		logsFolder: `${rhizomeFolder}/logs`,
		configDir,
	});
}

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

function isContainedInVaultFolder(
	root: string,
	file: string,
	configDir: string | null,
	logsFolder: string = DEFAULT_LOGS_FOLDER,
): boolean {
	if (
		file === BLOCKED_PATH_SENTINEL ||
		file.includes('\0') ||
		root.includes('\0') ||
		file.startsWith('/') ||
		URL_SCHEME_RE.test(file)
	) {
		return false;
	}
	const normRoot = root
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '');
	const normFile = file
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '');
	if (normRoot.length === 0 || normFile.length <= normRoot.length + 1) {
		return false;
	}
	const lowerRoot = normRoot.toLowerCase();
	const lowerFile = normFile.toLowerCase();
	if (!lowerFile.startsWith(`${lowerRoot}/`)) {
		return false;
	}
	const segments = normFile.split('/');
	if (segments.some((seg) => seg.length === 0 || seg.startsWith('.'))) {
		return false;
	}
	if (
		configDir &&
		(lowerFile === configDir.toLowerCase() ||
			lowerFile.startsWith(`${configDir.toLowerCase()}/`))
	) {
		return false;
	}
	const lowerLogs = logsFolder.toLowerCase();
	if (lowerFile === lowerLogs || lowerFile.startsWith(`${lowerLogs}/`)) {
		return false;
	}
	return true;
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
		.trim()
		.replace(/\\/g, '/')
		.replace(/^\/+|\/+$/g, '')
		.toLowerCase();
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
 * (used for template discovery and `"newNote"` Live Preview simulation).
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
 * Creates a strictly sandboxed, vault-scoped LiquidJS `FS` implementation that:
 * - Never touches Node `fs` or browser `XMLHttpRequest`.
 * - Enforces containment inside `<rhizomeFolder>/{templates,partials,layouts}`.
 * - Blocks path traversal (`..`), hidden dot-directories, absolute paths, URL schemes, `configDir`,
 *   `<rhizomeFolder>/logs/`, and notes marked with `◊Rhizome` code `"001"`.
 * - Masks `{% query %} ... {% endquery %}` block bodies in returned file text while storing raw
 *   unmasked text in `fileSources` so `QueryBlockTag` and diagnostic formatters slice exact coordinates.
 */
export function createVaultLiquidFs(
	folders: ResolvedTemplateFolders,
	readTemplateFile?: (vaultRelativePath: string) => Promise<string | null>,
	fileSources?: Map<string, string>,
): FS {
	const allowedRoots = [folders.templatesFolder, folders.partialsFolder, folders.layoutsFolder];
	const fileCache = new Map<string, Promise<string | null>>();

	const isAllowedFile = (filepath: string): boolean =>
		allowedRoots.some((root) =>
			isContainedInVaultFolder(root, filepath, folders.configDir, folders.logsFolder),
		);

	const loadSafeFile = (filepath: string): Promise<string | null> => {
		if (!readTemplateFile || !isAllowedFile(filepath)) {
			return Promise.resolve(null);
		}
		let pending = fileCache.get(filepath);
		if (!pending) {
			pending = Promise.resolve()
				.then(() => readTemplateFile(filepath))
				.then((content) => {
					if (typeof content !== 'string') {
						return null;
					}
					if (hasDoNotIndexFrontmatterText(content)) {
						return null;
					}
					fileSources?.set(filepath, content);
					return content;
				})
				.catch(() => null);
			fileCache.set(filepath, pending);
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
			const content = await loadSafeFile(filepath);
			return content !== null;
		},
		existsSync(_filepath: string): boolean {
			return false;
		},
		async readFile(filepath: string): Promise<string> {
			const content = await loadSafeFile(filepath);
			if (content === null) {
				throw new Error(
					`ENOENT: Template file '${filepath}' does not exist in allowed vault template folders.`,
				);
			}
			return maskQueryBlockBodies(content);
		},
		readFileSync(filepath: string): string {
			throw new Error(
				`Synchronous template file access is disabled for '${filepath}'; use async rendering.`,
			);
		},
	};
}
