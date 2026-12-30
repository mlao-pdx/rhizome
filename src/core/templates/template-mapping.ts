import {
	DEFAULT_RHIZOME_FOLDER,
	isContainedInVaultFolder,
	normalizeRhizomeFolderPath,
	parseCandidateFolderSegments,
	resolveTemplateFolders,
} from './folder-paths';
import { compareFolderPathsNaturally } from './folder-sort';
import type { TemplateFolderConfig } from './types';

export { compareFolderPathsNaturally };

const FORBIDDEN_RECORD_KEYS: ReadonlySet<string> = new Set([
	'__proto__',
	'constructor',
	'prototype',
]);

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const ILLEGAL_PATH_CHAR_RE = /[:*?"<>|]/;
const NBSP_CHAR_RE = /[\u00A0\u202F]/g;

function hasControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

function hasCaseInsensitiveSegmentPrefix(
	pathSegs: readonly string[],
	prefixSegs: readonly string[],
): boolean {
	if (pathSegs.length < prefixSegs.length) return false;
	for (let i = 0; i < prefixSegs.length; i++) {
		if (pathSegs[i]!.toLowerCase() !== prefixSegs[i]!.toLowerCase()) return false;
	}
	return true;
}

function isNormalizedFolderInsideRhizome(
	normFolder: string,
	folderConfig?: TemplateFolderConfig,
): boolean {
	const resolved = resolveTemplateFolders(folderConfig);
	return hasCaseInsensitiveSegmentPrefix(
		normFolder.split('/'),
		resolved.rhizomeFolder.split('/'),
	);
}

/**
 * Extracts a file's relative path under `rootFolder` using `/` segment boundaries
 * (immune to Unicode `.toLowerCase()` code-unit length changes), optionally stripping `.md`.
 */
export function extractFolderRelativeDisplayPath(
	filePath: string,
	rootFolder: string,
	options?: { readonly stripMarkdownExtension?: boolean },
): string {
	const cleanFile = filePath.replace(/^\/+|\/+$/g, '');
	const cleanRoot = rootFolder.replace(/^\/+|\/+$/g, '');
	const fileSegs = cleanFile.split('/');
	const prefixSegs = cleanRoot.length > 0 ? cleanRoot.split('/') : [];
	const relWithExt =
		prefixSegs.length > 0 &&
		fileSegs.length > prefixSegs.length &&
		hasCaseInsensitiveSegmentPrefix(fileSegs, prefixSegs)
			? fileSegs.slice(prefixSegs.length).join('/')
			: (fileSegs[fileSegs.length - 1] ?? cleanFile);
	if (options?.stripMarkdownExtension && relWithExt.toLowerCase().endsWith('.md')) {
		return relWithExt.slice(0, -3);
	}
	return relWithExt;
}

/**
 * Extracts a template's relative display/persisted identifier under `templatesFolder` without `.md`
 * using `/` segment boundaries (immune to Unicode `.toLowerCase()` code-unit length changes).
 */
export function extractTemplateDisplayPath(filePath: string, templatesFolder: string): string {
	return extractFolderRelativeDisplayPath(filePath, templatesFolder, {
		stripMarkdownExtension: true,
	});
}

/** Persisted folder-to-template mapping (`template` relative to `<rhizomeFolder>/templates` without `.md`). */
export interface TemplateFolderMapping {
	readonly folder: string;
	readonly template: string;
}

/**
 * Validates a candidate `TemplateMapping` folder path for Settings UI submission (`undefined` when valid).
 * Rejects vault root, dot-segments, illegal/control characters, `configDir`, and `rhizomeFolder` subtrees.
 */
export function validateTemplateMappingFolder(
	rawFolder: unknown,
	rhizomeFolder: string,
	configDir?: string,
): string | undefined {
	if (typeof rawFolder !== 'string') {
		return 'Enter a non-empty folder name (cannot be the vault root).';
	}
	const parsed = parseCandidateFolderSegments(rawFolder, configDir, {
		allowParentOfConfigDir: true,
	});
	if (!parsed.ok) {
		return parsed.reason;
	}
	const resolvedRhizome = normalizeRhizomeFolderPath(
		rhizomeFolder,
		DEFAULT_RHIZOME_FOLDER,
		configDir,
	);
	if (
		isNormalizedFolderInsideRhizome(parsed.joined, {
			rhizomeFolder: resolvedRhizome,
			configDir,
		})
	) {
		return `Folder path cannot be inside the Rhizome folder ("${resolvedRhizome}").`;
	}
	return undefined;
}

/**
 * Normalizes a persisted `TemplateMapping` folder path for static legality without rejecting
 * `rhizomeFolder` overlaps (preserving mappings across intermediate `rhizomeFolder` keystrokes).
 */
export function normalizeTemplateMappingFolder(
	rawFolder: unknown,
	configDir?: string,
): string | null {
	if (typeof rawFolder !== 'string') {
		return null;
	}
	const parsed = parseCandidateFolderSegments(rawFolder, configDir, {
		allowParentOfConfigDir: true,
	});
	return parsed.ok ? parsed.joined : null;
}

/**
 * Normalizes a template identifier relative to `<rhizomeFolder>/templates` without `.md`,
 * forgivingly stripping a leading `<templatesFolder>/` prefix or trailing `.md` extension.
 */
export function normalizeTemplateMappingTarget(
	rawTemplate: unknown,
	folderConfig?: TemplateFolderConfig,
): string | null {
	if (typeof rawTemplate !== 'string' || hasControlChars(rawTemplate)) {
		return null;
	}
	const trimmed = rawTemplate
		.replace(NBSP_CHAR_RE, ' ')
		.trim()
		.replace(/\\/g, '/')
		.replace(/\/+/g, '/')
		.replace(/^\/+|\/+$/g, '');
	if (
		trimmed.length === 0 ||
		URL_SCHEME_RE.test(trimmed) ||
		WINDOWS_DRIVE_RE.test(trimmed) ||
		ILLEGAL_PATH_CHAR_RE.test(trimmed)
	) {
		return null;
	}

	const folders = resolveTemplateFolders(folderConfig);
	const trimmedSegs = trimmed.split('/');
	const templatesSegs = folders.templatesFolder.split('/');
	let relCandidate = trimmed;
	if (
		trimmedSegs.length > templatesSegs.length &&
		hasCaseInsensitiveSegmentPrefix(trimmedSegs, templatesSegs)
	) {
		relCandidate = trimmedSegs.slice(templatesSegs.length).join('/');
	} else if (
		(trimmedSegs.length === templatesSegs.length &&
			hasCaseInsensitiveSegmentPrefix(trimmedSegs, templatesSegs)) ||
		(trimmedSegs.length === folders.rhizomeFolder.split('/').length &&
			hasCaseInsensitiveSegmentPrefix(trimmedSegs, folders.rhizomeFolder.split('/'))) ||
		hasCaseInsensitiveSegmentPrefix(trimmedSegs, folders.partialsFolder.split('/')) ||
		hasCaseInsensitiveSegmentPrefix(trimmedSegs, folders.layoutsFolder.split('/')) ||
		hasCaseInsensitiveSegmentPrefix(trimmedSegs, folders.logsFolder.split('/'))
	) {
		return null;
	}

	const withoutExt = relCandidate.toLowerCase().endsWith('.md')
		? relCandidate.slice(0, -3)
		: relCandidate;
	if (withoutExt.trim().length === 0) {
		return null;
	}
	const segments = withoutExt.split('/').map((seg) => seg.trim());
	if (
		segments.length === 0 ||
		segments.some((seg) => seg.length === 0 || seg.startsWith('.') || seg.endsWith('.'))
	) {
		return null;
	}
	const joined = segments.join('/');
	const lowerJoined = joined.toLowerCase();
	if (lowerJoined === 'logs' || lowerJoined.startsWith('logs/')) {
		return null;
	}
	const fullCandidate = `${folders.templatesFolder}/${joined}.md`;
	if (
		!isContainedInVaultFolder(
			folders.templatesFolder,
			fullCandidate,
			folders.configDir,
			folders.logsFolder,
		)
	) {
		return null;
	}
	return joined;
}

/**
 * Normalizes, case-insensitively deduplicates (last-entry-wins), naturally sorts, and freezes
 * persisted `templateMappings` from an array of `{ folder, template }` objects or legacy plain record.
 */
export function normalizeTemplateMappings(
	raw: unknown,
	fallback: readonly TemplateFolderMapping[] = [],
	folderConfig?: TemplateFolderConfig,
): readonly TemplateFolderMapping[] {
	const rawPairs: Array<{ readonly folder: unknown; readonly template: unknown }> = [];
	if (Array.isArray(raw)) {
		for (const item of raw) {
			if (item && typeof item === 'object' && !Array.isArray(item)) {
				const rec = item as { folder?: unknown; template?: unknown };
				rawPairs.push({ folder: rec.folder, template: rec.template });
			}
		}
	} else if (raw !== null && typeof raw === 'object') {
		for (const [folder, template] of Object.entries(raw as Record<string, unknown>)) {
			if (!FORBIDDEN_RECORD_KEYS.has(folder)) {
				rawPairs.push({ folder, template });
			}
		}
	} else {
		for (const item of fallback) {
			rawPairs.push({ folder: item.folder, template: item.template });
		}
	}

	const byLowerFolder = new Map<string, TemplateFolderMapping>();
	for (const pair of rawPairs) {
		const folder = normalizeTemplateMappingFolder(pair.folder, folderConfig?.configDir);
		const template = normalizeTemplateMappingTarget(pair.template, folderConfig);
		if (folder !== null && template !== null) {
			byLowerFolder.set(folder.toLowerCase(), Object.freeze({ folder, template }));
		}
	}

	const sorted = [...byLowerFolder.values()].sort((a, b) =>
		compareFolderPathsNaturally(a.folder, b.folder),
	);
	return Object.freeze(sorted);
}

/**
 * Resolves the deepest (longest-prefix) case-insensitive `TemplateFolderMapping` for a non-root
 * `targetParentFolder` outside `rhizomeFolder` and `configDir`, or `null` when unmapped.
 */
export function resolveMappedTemplateForFolder(
	targetParentFolder: string,
	mappings: readonly TemplateFolderMapping[],
	folderConfig: TemplateFolderConfig,
): TemplateFolderMapping | null {
	if (mappings.length === 0 || typeof targetParentFolder !== 'string') {
		return null;
	}
	const normTarget = normalizeTemplateMappingFolder(targetParentFolder, folderConfig.configDir);
	if (normTarget === null || isNormalizedFolderInsideRhizome(normTarget, folderConfig)) {
		return null;
	}
	const targetSegs = normTarget.split('/');
	let best: TemplateFolderMapping | null = null;
	let bestSegCount = -1;
	for (const mapping of mappings) {
		const mapFolder = normalizeTemplateMappingFolder(mapping.folder, folderConfig.configDir);
		if (mapFolder === null || isNormalizedFolderInsideRhizome(mapFolder, folderConfig)) {
			continue;
		}
		const mapTemplate = normalizeTemplateMappingTarget(mapping.template, folderConfig);
		if (mapTemplate === null) {
			continue;
		}
		const mapSegs = mapFolder.split('/');
		if (hasCaseInsensitiveSegmentPrefix(targetSegs, mapSegs) && mapSegs.length > bestSegCount) {
			best = Object.freeze({ folder: mapFolder, template: mapTemplate });
			bestSegCount = mapSegs.length;
		}
	}
	return best;
}
