import type { SourceSpan } from '@core/search';
import type { TemplateDiagnostic } from './types';
import { resolveTemplateFolders } from './folder-paths';

const ILLEGAL_PATH_CHAR_RE = /[\\:*?"<>|]/;
const NBSP_CHAR_RE = /[\u00A0\u202F]/g;

/**
 * Error wrapper carrying a structured `TemplateDiagnostic` from Pass 2 rendering or
 * target-path preflight up to `extractLiquidErrorDiagnostic`.
 */
export class TaggedTemplateDiagnosticError extends Error {
	public readonly templateDiagnostic: TemplateDiagnostic;

	public constructor(diagnostic: TemplateDiagnostic) {
		super(diagnostic.issue);
		this.name = 'TaggedTemplateDiagnosticError';
		this.templateDiagnostic = diagnostic;
	}
}

export type VaultPathEntryKind = 'file' | 'folder';

export interface VaultPathInspection {
	readonly canonicalPath: string;
	readonly kind: VaultPathEntryKind;
}

/** Pure callback inspecting whether a vault-relative prefix matches an on-disk file or folder. */
export type InspectVaultPathFn = (normalizedPrefix: string) => VaultPathInspection | null;

/** Optional source location metadata attached to `INVALID_TARGET_PATH` diagnostics. */
export interface TargetClaimDiagnosticSite {
	readonly span?: SourceSpan | null | undefined;
	readonly file?: string | null | undefined;
}

export interface TargetPathClaimRegistryOptions {
	readonly inspectVaultPath?: InspectVaultPathFn | undefined;
}

/** Callback returning existing vault paths directly inside `parentDir` (`""` for vault root). */
export type ReadDirectoryChildrenFn = (parentDir: string) => Iterable<string>;

export type ClaimIfMissingResult =
	| { readonly claimed: true; readonly path: string }
	| { readonly claimed: false; readonly existingPath: string };

export interface OccupyExactResult {
	readonly path: string;
	readonly existedPriorToBlock: boolean;
}

/** Port interface for stateful per-invocation `{% target %}` collision and occupation resolution. */
export interface TargetPathClaimPort {
	claim(blockIndex: number, normalizedPath: string, site?: TargetClaimDiagnosticSite): string;
	release?(blockIndex: number): void;
	claimIfMissing?(
		blockIndex: number,
		normalizedPath: string,
		site?: TargetClaimDiagnosticSite,
	): ClaimIfMissingResult;
	occupyExact?(
		blockIndex: number,
		normalizedPath: string,
		site?: TargetClaimDiagnosticSite,
	): OccupyExactResult;
}

function hasControlCharacters(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) {
			return true;
		}
	}
	return false;
}

/**
 * Options for validating a vault-relative target note path.
 */
export interface TargetPathValidationOptions {
	readonly configDir?: string | null | undefined;
	readonly rhizomeFolder?: string | null | undefined;
	readonly span?: SourceSpan | null | undefined;
	readonly file?: string | null | undefined;
}

/**
 * Result of normalizing and validating a candidate target note path.
 */
export type TargetPathValidationResult =
	| { readonly ok: true; readonly path: string }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic };

function failTargetPath(
	issue: string,
	hint: string,
	options?: TargetPathValidationOptions,
): TargetPathValidationResult {
	return {
		ok: false,
		diagnostic: Object.freeze({
			code: 'INVALID_TARGET_PATH',
			severity: 'error',
			issue,
			hint,
			span: options?.span ?? null,
			file: options?.file ?? null,
		}),
	};
}

/**
 * Normalizes and validates a vault-relative target note path for `"newNote"` creation:
 * - Normalizes non-breaking spaces and collapses repeated `/` separators.
 * - Strips leading `/` (so `{{ @template.folders.default }}/Note` works when the folder is `""`).
 * - Appends `.md` if missing (case-insensitive canonicalization to `.md`).
 * - Rejects control characters, OS-illegal filename characters (`\ : * ? " < > |`), traversal (`..`),
 *   dot-prefixed/suffixed segments, `configDir`, and `<rhizomeFolder>/logs`.
 */
export function normalizeAndValidateTargetPath(
	rawPath: unknown,
	options?: TargetPathValidationOptions,
): TargetPathValidationResult {
	if (typeof rawPath !== 'string') {
		return failTargetPath(
			'Target path must evaluate to a non-empty string.',
			"Pass a vault-relative path string to '{% target ... %}', e.g., '{% target \"Projects/Kickoff\" %}'.",
			options,
		);
	}

	if (hasControlCharacters(rawPath)) {
		return failTargetPath(
			'Target path contains control characters or line breaks.',
			'Remove newlines, tabs, and control characters from the target path expression.',
			options,
		);
	}

	if (ILLEGAL_PATH_CHAR_RE.test(rawPath)) {
		return failTargetPath(
			`Target path '${rawPath}' contains characters that are illegal in vault filenames ('\\', ':', '*', '?', '"', '<', '>', '|').`,
			"Strip or replace illegal filename characters before passing the value to '{% target %}'.",
			options,
		);
	}

	const collapsed = rawPath
		.replace(NBSP_CHAR_RE, ' ')
		.trim()
		.replace(/\/+/g, '/')
		.replace(/^\/+/, '');

	if (collapsed.length === 0 || collapsed.endsWith('/')) {
		return failTargetPath(
			`Target path '${rawPath}' does not specify a note filename.`,
			"Include a note name at the end of the path, e.g., 'Projects/Meeting Notes'.",
			options,
		);
	}

	const rawSegments = collapsed.split('/');
	const cleanSegments: string[] = [];

	for (let i = 0; i < rawSegments.length; i++) {
		const seg = rawSegments[i]!.trim();
		const isLast = i === rawSegments.length - 1;

		if (seg.length === 0) {
			return failTargetPath(
				`Target path '${rawPath}' contains an empty path segment.`,
				'Ensure every folder and filename segment in the path is non-empty.',
				options,
			);
		}

		if (seg === '.' || seg === '..') {
			return failTargetPath(
				`Target path '${rawPath}' cannot contain '.' or '..' traversal segments.`,
				'Specify a clean vault-relative path without relative traversal segments.',
				options,
			);
		}

		if (isLast) {
			const hasMdExt = seg.toLowerCase().endsWith('.md');
			const stem = hasMdExt ? seg.slice(0, -3).trim() : seg;
			if (stem.length === 0) {
				return failTargetPath(
					`Target path '${rawPath}' has an empty note name before '.md'.`,
					"Provide a non-empty note name, e.g., 'Untitled.md'.",
					options,
				);
			}
			if (stem.startsWith('.') || stem.endsWith('.')) {
				return failTargetPath(
					`Target note name '${stem}' cannot start or end with a dot ('.').`,
					'Choose a note name that does not begin or end with a period.',
					options,
				);
			}
			cleanSegments.push(`${stem}.md`);
		} else {
			if (seg.startsWith('.') || seg.endsWith('.')) {
				return failTargetPath(
					`Target folder segment '${seg}' in '${rawPath}' cannot start or end with a dot ('.').`,
					'Hidden dot-directories and trailing-dot folder names are not permitted.',
					options,
				);
			}
			cleanSegments.push(seg);
		}
	}

	const joined = cleanSegments.join('/');
	const lowerJoined = joined.toLowerCase();

	const normConfigDir =
		typeof options?.configDir === 'string'
			? options.configDir
					.trim()
					.replace(/\\/g, '/')
					.replace(/^\/+|\/+$/g, '')
					.toLowerCase()
			: '';

	if (
		normConfigDir.length > 0 &&
		(lowerJoined === normConfigDir || lowerJoined.startsWith(`${normConfigDir}/`))
	) {
		return failTargetPath(
			`Target path '${joined}' points inside Obsidian's configuration folder ('${options?.configDir ?? ''}').`,
			'Choose a note path outside the vault configuration directory.',
			options,
		);
	}

	const { logsFolder } = resolveTemplateFolders({
		...(options?.rhizomeFolder != null ? { rhizomeFolder: options.rhizomeFolder } : {}),
		...(options?.configDir != null ? { configDir: options.configDir } : {}),
	});
	const logsFolderLower = logsFolder.toLowerCase();

	if (lowerJoined === logsFolderLower || lowerJoined.startsWith(`${logsFolderLower}/`)) {
		return failTargetPath(
			`Target path '${joined}' points inside Rhizome's protected diagnostic logs folder ('${logsFolder}').`,
			`Choose a target folder outside '${logsFolder}'.`,
			options,
		);
	}

	return { ok: true, path: joined };
}

export {
	type PinnedFromPathValidationResult,
	validateAndNormalizePinnedFromPath,
	type ValidatePinnedFromPathOptions,
} from './pinned-from-path';

/**
 * Builds the default initial `"newNote"` seed path (`<folder>/untitled.md`, or `untitled.md` at vault root)
 * and claims a canonicalized collision-free path for `blockIndex` when `claimRegistry` is provided.
 */
export function resolveInitialNewNoteTargetPath(
	defaultFolder: string,
	blockIndex: number = 0,
	claimRegistry?: TargetPathClaimPort,
	configDir?: string | null,
	rhizomeFolder?: string | null,
): string {
	const rawSeed =
		defaultFolder.trim().length > 0 ? `${defaultFolder}/untitled.md` : 'untitled.md';
	const validated = normalizeAndValidateTargetPath(rawSeed, { configDir, rhizomeFolder });
	const cleanSeed = validated.ok ? validated.path : 'untitled.md';
	return claimRegistry ? claimRegistry.claim(blockIndex, cleanSeed) : cleanSeed;
}

/** Normalizes an existing vault file or folder path for case-insensitive occupation tracking. */
export function normalizeExistingPathCanonical(rawPath: string): string {
	return rawPath
		.replace(NBSP_CHAR_RE, ' ')
		.trim()
		.replace(/\\/g, '/')
		.replace(/\/+/g, '/')
		.replace(/^\/+|\/+$/g, '');
}

/** Throws a structured `INVALID_TARGET_PATH` diagnostic error for Pass 2 claim preflight. */
export function throwTargetClaimError(
	issue: string,
	hint: string,
	site?: TargetClaimDiagnosticSite,
): never {
	throw new TaggedTemplateDiagnosticError(
		Object.freeze({
			code: 'INVALID_TARGET_PATH',
			severity: 'error',
			issue,
			hint,
			span: site?.span ?? null,
			file: site?.file ?? null,
		}),
	);
}
