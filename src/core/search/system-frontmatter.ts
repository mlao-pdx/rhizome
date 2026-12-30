/**
 * Pure-ASCII YAML checkbox property opting a vault note out of Rhizome indexing, queries,
 * `ExportGraph`, `| content`, `{% target %}` overwrites, and authoring-folder pickers/lints.
 */
export const RHIZOME_DO_NOT_INDEX_KEY = 'RhizomeDoNotIndex';

/**
 * Pure-ASCII YAML `text` / `multitext` property registering zero-default-hotkey Command Palette
 * commands (`"create"`, `"insert"`, or `["create", "insert"]`) for templates in `<rhizomeFolder>/templates`.
 */
export const RHIZOME_COMMAND_KEY = 'RhizomeCommand';

export type RhizomeCommandMode = 'create' | 'insert';

interface ParsedRhizomeCommandFrontmatter {
	readonly present: boolean;
	readonly modes: readonly RhizomeCommandMode[];
	readonly invalidEntries: readonly string[];
}

const EMPTY_COMMAND_MODES: readonly RhizomeCommandMode[] = Object.freeze([]);
const EMPTY_INVALID_ENTRIES: readonly string[] = Object.freeze([]);

export function isRhizomeDoNotIndexKey(rawKey: string): boolean {
	if (typeof rawKey !== 'string') return false;
	const norm = rawKey.trim().toLowerCase();
	return norm === 'rhizomedonotindex' || norm === 'rhizome-do-not-index';
}

export function isRhizomeCommandKey(rawKey: string): boolean {
	if (typeof rawKey !== 'string') return false;
	const norm = rawKey.trim().toLowerCase();
	return norm === 'rhizomecommand' || norm === 'rhizome-command';
}

export function isReservedRhizomeFrontmatterKey(rawKey: string): boolean {
	return isRhizomeDoNotIndexKey(rawKey) || isRhizomeCommandKey(rawKey);
}

/**
 * Returns `true` when `frontmatter` sets `RhizomeDoNotIndex` (or `rhizome-do-not-index`,
 * matched case-insensitively) to boolean `true` or case-insensitive `"true"`.
 */
export function hasRhizomeDoNotIndexFlag(
	frontmatter: Readonly<Record<string, unknown>> | null | undefined,
): boolean {
	if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) {
		return false;
	}
	let matched = false;
	for (const key of Object.keys(frontmatter)) {
		if (!isRhizomeDoNotIndexKey(key)) continue;
		const val = frontmatter[key];
		matched = val === true || (typeof val === 'string' && val.trim().toLowerCase() === 'true');
	}
	return matched;
}

function classifyCommandModeEntry(
	rawVal: unknown,
):
	| { readonly ok: true; readonly mode: RhizomeCommandMode }
	| { readonly ok: false; readonly raw: string } {
	if (typeof rawVal === 'string') {
		const trimmed = rawVal.trim();
		const lower = trimmed.toLowerCase();
		if (lower === 'create' || lower === 'insert') {
			return { ok: true, mode: lower };
		}
		return { ok: false, raw: trimmed.length > 0 ? trimmed : '""' };
	}
	if (rawVal === null) return { ok: false, raw: 'null' };
	if (rawVal === undefined) return { ok: false, raw: 'undefined' };
	if (typeof rawVal === 'number' || typeof rawVal === 'boolean' || typeof rawVal === 'bigint') {
		return { ok: false, raw: String(rawVal) };
	}
	if (typeof rawVal === 'object') {
		try {
			return { ok: false, raw: JSON.stringify(rawVal) };
		} catch {
			return { ok: false, raw: '[object]' };
		}
	}
	return { ok: false, raw: typeof rawVal };
}

/**
 * Parses `RhizomeCommand` (or `rhizome-command`, case-insensitively) from a frontmatter record,
 * deduplicating recognized `"create"` and `"insert"` modes in canonical `create` then `insert` order
 * while collecting any unrecognized or malformed entries.
 */
export function parseRhizomeCommandFrontmatter(
	frontmatter: Readonly<Record<string, unknown>> | null | undefined,
): ParsedRhizomeCommandFrontmatter {
	if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) {
		return Object.freeze({
			present: false,
			modes: EMPTY_COMMAND_MODES,
			invalidEntries: EMPTY_INVALID_ENTRIES,
		});
	}
	let matchedKey: string | null = null;
	for (const key of Object.keys(frontmatter)) {
		if (isRhizomeCommandKey(key)) {
			matchedKey = key;
		}
	}
	if (matchedKey === null) {
		return Object.freeze({
			present: false,
			modes: EMPTY_COMMAND_MODES,
			invalidEntries: EMPTY_INVALID_ENTRIES,
		});
	}

	const rawValue = frontmatter[matchedKey];
	let hasCreate = false;
	let hasInsert = false;
	const invalidEntries: string[] = [];

	if (Array.isArray(rawValue)) {
		if (rawValue.length === 0) {
			invalidEntries.push('[]');
		} else {
			for (const item of rawValue) {
				const res = classifyCommandModeEntry(item);
				if (res.ok) {
					if (res.mode === 'create') hasCreate = true;
					else hasInsert = true;
				} else {
					invalidEntries.push(res.raw);
				}
			}
		}
	} else {
		const res = classifyCommandModeEntry(rawValue);
		if (res.ok) {
			if (res.mode === 'create') hasCreate = true;
			else hasInsert = true;
		} else {
			invalidEntries.push(res.raw);
		}
	}

	const modes: RhizomeCommandMode[] = [];
	if (hasCreate) modes.push('create');
	if (hasInsert) modes.push('insert');
	return Object.freeze({
		present: true,
		modes: modes.length === 0 ? EMPTY_COMMAND_MODES : Object.freeze(modes),
		invalidEntries:
			invalidEntries.length === 0 ? EMPTY_INVALID_ENTRIES : Object.freeze(invalidEntries),
	});
}
