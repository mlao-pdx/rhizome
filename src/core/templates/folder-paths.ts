import { compareFolderPathsNaturally } from './folder-sort';
import type { TemplateFolderConfig } from './types';

export const DEFAULT_RHIZOME_FOLDER = 'Rhizome';
export const BLOCKED_PATH_SENTINEL = '__rhizome_blocked_path__';

const DEFAULT_LOGS_FOLDER = `${DEFAULT_RHIZOME_FOLDER}/logs`;
const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const ILLEGAL_FOLDER_CHAR_RE = /[:*?"<>|]/;
const NBSP_CHAR_RE = /[\u00A0\u202F]/g;

function hasControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

/** Parses and normalizes a non-root vault-relative folder path into `/`-joined segments. */
export function parseCandidateFolderSegments(
	rawFolder: string,
	configDir?: string,
	options?: { readonly allowParentOfConfigDir?: boolean },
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
			(!options?.allowParentOfConfigDir && normConfigDir.startsWith(`${joinedLower}/`)))
	) {
		return {
			ok: false,
			reason: `Folder path cannot overlap with the vault configuration folder ("${configDir ?? ''}").`,
		};
	}
	return { ok: true, joined };
}

/** Validates a candidate `rhizomeFolder` setting value (`undefined` when valid). */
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

/** Normalizes `rhizomeFolder`, falling back to `defaultFolder` on invalid/root inputs. */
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
 * Validates a candidate `excludedFolders` folder prefix using the shared `rhizomeFolder`
 * path-validation rules. Returns `undefined` when valid or a human-readable error message.
 */
export function validateExcludedFolderPath(
	rawFolder: unknown,
	configDir?: string,
): string | undefined {
	return validateRhizomeFolderPath(rawFolder, configDir);
}

/**
 * Normalizes a single candidate `excludedFolders` folder prefix to clean `/`-joined segments,
 * or returns `null` when invalid.
 */
export function normalizeExcludedFolderPath(rawFolder: unknown, configDir?: string): string | null {
	if (typeof rawFolder !== 'string') {
		return null;
	}
	const parsed = parseCandidateFolderSegments(rawFolder, configDir);
	return parsed.ok ? parsed.joined : null;
}

/**
 * Normalizes, deduplicates (exact case-sensitive), naturally sorts, and freezes `excludedFolders`
 * (falling back to `fallback` when `raw` is not an array and silently dropping invalid entries).
 */
export function normalizeExcludedFolders(
	raw: unknown,
	fallback: readonly string[] = [],
	configDir?: string,
): readonly string[] {
	const source: readonly unknown[] = Array.isArray(raw) ? raw : fallback;
	const seen = new Set<string>();
	const result: string[] = [];
	for (const item of source) {
		const normalized = normalizeExcludedFolderPath(item, configDir);
		if (normalized !== null && !seen.has(normalized)) {
			seen.add(normalized);
			result.push(normalized);
		}
	}
	result.sort(compareFolderPathsNaturally);
	return Object.freeze(result);
}

function hasNonCanonicalVaultPathChars(path: string): boolean {
	const len = path.length;
	if (len === 0) {
		return false;
	}
	const first = path.charCodeAt(0);
	const last = path.charCodeAt(len - 1);
	if (
		first <= 0x20 ||
		first === 0x2f ||
		last <= 0x20 ||
		last === 0x2f ||
		(first > 0x7f && path.trimStart().length !== len) ||
		(last > 0x7f && path.trimEnd().length !== len)
	) {
		return true;
	}
	return (
		path.includes('\\') ||
		path.includes('//') ||
		path.includes('\u00A0') ||
		path.includes('\u202F')
	);
}

/**
 * Checks whether a vault-relative file path resides strictly inside any folder prefix in
 * `excludedFolders` using exact case-sensitive segment prefix matching.
 */
export function isPathInExcludedFolders(
	vaultPath: unknown,
	excludedFolders: readonly string[],
): boolean {
	if (excludedFolders.length === 0 || typeof vaultPath !== 'string' || vaultPath.length === 0) {
		return false;
	}
	const normPath = hasNonCanonicalVaultPathChars(vaultPath)
		? vaultPath
				.replace(NBSP_CHAR_RE, ' ')
				.trim()
				.replace(/\\/g, '/')
				.replace(/\/+/g, '/')
				.replace(/^\/+|\/+$/g, '')
		: vaultPath;
	if (normPath.length === 0) {
		return false;
	}
	for (const prefix of excludedFolders) {
		if (prefix.length > 0 && normPath.startsWith(`${prefix}/`)) {
			return true;
		}
	}
	return false;
}

/** Resolved, normalized vault-relative folder paths owned underneath `rhizomeFolder`. */
export interface ResolvedTemplateFolders {
	readonly rhizomeFolder: string;
	readonly templatesFolder: string;
	readonly partialsFolder: string;
	readonly layoutsFolder: string;
	readonly logsFolder: string;
	readonly calibrationFolder: string;
	readonly configDir: string | null;
}

/** Resolves `TemplateFolderConfig` into `<rhizomeFolder>/{templates,partials,layouts,logs,calibration}`. */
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
		calibrationFolder: `${rhizomeFolder}/calibration`,
		configDir,
	});
}

/**
 * Checks whether `file` is strictly contained inside vault-relative `root` while blocking
 * traversal/dot segments, URL schemes, `configDir`, and `logsFolder`.
 */
export function isContainedInVaultFolder(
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
	return !(lowerFile === lowerLogs || lowerFile.startsWith(`${lowerLogs}/`));
}

/** Validates a candidate `newNoteFallbackFolder` (`""` and `"/"` denote the vault root). */
export function validateFallbackFolderPath(
	rawFolder: unknown,
	rhizomeFolder?: string,
	configDir?: string,
): string | undefined {
	if (typeof rawFolder !== 'string') return 'Folder path must be a text string.';
	if (hasControlChars(rawFolder)) return 'Folder path contains control characters.';
	const trimmed = rawFolder.replace(NBSP_CHAR_RE, ' ').trim();
	if (trimmed === '' || trimmed === '/') return undefined;
	if (trimmed.replace(/[\\/]+/g, '') === '') return 'Use "/" or leave empty for the vault root.';
	const parsed = parseCandidateFolderSegments(rawFolder, configDir, {
		allowParentOfConfigDir: true,
	});
	if (!parsed.ok) return parsed.reason;
	const resolvedRhizome = normalizeRhizomeFolderPath(
		rhizomeFolder,
		DEFAULT_RHIZOME_FOLDER,
		configDir,
	);
	const lowerJoined = parsed.joined.toLowerCase();
	const lowerRhizome = resolvedRhizome.toLowerCase();
	if (lowerJoined === lowerRhizome || lowerJoined.startsWith(`${lowerRhizome}/`)) {
		return `Folder path cannot be inside the Rhizome folder ("${resolvedRhizome}").`;
	}
	return undefined;
}

/** Normalizes `newNoteFallbackFolder` to clean `/`-joined segments or `""` for vault root/invalid. */
export function normalizeFallbackFolderPath(
	rawFolder: unknown,
	rhizomeFolder?: string,
	configDir?: string,
): string {
	if (
		typeof rawFolder !== 'string' ||
		validateFallbackFolderPath(rawFolder, rhizomeFolder, configDir)
	) {
		return '';
	}
	const trimmed = rawFolder.replace(NBSP_CHAR_RE, ' ').trim();
	if (trimmed === '' || trimmed === '/') return '';
	const parsed = parseCandidateFolderSegments(rawFolder, configDir, {
		allowParentOfConfigDir: true,
	});
	return parsed.ok ? parsed.joined : '';
}
