import {
	assessIsoTemporalString,
	EMPTY_FROZEN_ARRAY,
	getMatchDocument,
	parseFiniteJsonNumber,
	parseSingleTemporalAtom,
} from '@core/search';
import type { PromptFieldType, PromptScalarValue } from '@ports/interactive-input-port';
import { isDurationDropInstance } from './duration-drop';
import { formatEpochMsAtGrain, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { isRawNormalizedDocument, NULL_MATCH_PROTO, projectVaultQueryMatch } from './types';

const EXPLICIT_SECONDS_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/;

/**
 * Returns `true` when an already-touched `{% prompt %}` field of `existingType` satisfies
 * `requestedType` without re-prompting (`text` also satisfies `multiline`, never vice versa).
 */
export function isPromptTypeCompatible(
	existingType: PromptFieldType,
	requestedType: PromptFieldType,
): boolean {
	return (
		existingType === requestedType || (existingType === 'text' && requestedType === 'multiline')
	);
}

/** Returns the neutral empty scalar value for `type` when `<DefaultExpr>` is vacuous or non-coercible. */
export function neutralPromptDefaultForType(type: PromptFieldType): PromptScalarValue {
	if (type === 'text' || type === 'multiline') return '';
	if (type === 'checkbox') return false;
	return null;
}

function isNonScalarObject(u: unknown): boolean {
	return (
		typeof u === 'object' &&
		u !== null &&
		!(u instanceof TemporalDrop) &&
		!isDurationDropInstance(u) &&
		!(u instanceof Date)
	);
}

function coerceStringPrompt(
	u: unknown,
	collapseNewlines: boolean,
	timeZone: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false } {
	let text: string | null = null;
	if (typeof u === 'string') text = u;
	else if (typeof u === 'number') text = Number.isFinite(u) ? String(u === 0 ? 0 : u) : null;
	else if (typeof u === 'boolean') text = u ? 'true' : 'false';
	else if (u instanceof TemporalDrop || isDurationDropInstance(u)) text = u.toString();
	else if (u instanceof Date && !Number.isNaN(u.getTime())) {
		text = formatEpochMsAtGrain(u.getTime(), 'minute', timeZone);
	}
	if (text === null) return { ok: false };
	return { ok: true, value: collapseNewlines ? text.replace(/\r\n|\r|\n/g, ' ') : text };
}

function formatInstantForPrompt(
	epochMs: number,
	targetType: 'date' | 'datetime',
	hasSeconds: boolean,
	timeZone: string,
): string {
	if (targetType === 'date') return formatEpochMsAtGrain(epochMs, 'day', timeZone);
	return formatEpochMsAtGrain(epochMs, hasSeconds ? 'second' : 'minute', timeZone);
}

function coerceTemporalPrompt(
	u: unknown,
	targetType: 'date' | 'datetime',
	timeZone: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false } {
	if (u instanceof TemporalDrop) {
		const isFine =
			u.grain === 'day' || u.grain === 'minute' || u.grain === 'second' || u.grain === 'ms';
		if (u.isRange || !isFine) return { ok: false };
		const zone = u.timeZone || timeZone;
		if (targetType === 'datetime' && u.grain === 'day') {
			return { ok: true, value: `${formatEpochMsAtGrain(u.start, 'day', zone)}T00:00` };
		}
		const hasSeconds = u.grain === 'second' || Math.floor(u.start / 1_000) % 60 !== 0;
		return { ok: true, value: formatInstantForPrompt(u.start, targetType, hasSeconds, zone) };
	}
	if (u instanceof Date) {
		if (Number.isNaN(u.getTime())) return { ok: false };
		const hasSeconds = Math.floor(u.getTime() / 1_000) % 60 !== 0;
		return {
			ok: true,
			value: formatInstantForPrompt(u.getTime(), targetType, hasSeconds, timeZone),
		};
	}
	if (typeof u === 'string') {
		const trimmed = u.trim();
		if (trimmed.includes('..')) return { ok: false };
		const kind = assessIsoTemporalString(trimmed, timeZone);
		if (kind === 'date') {
			return { ok: true, value: targetType === 'date' ? trimmed : `${trimmed}T00:00` };
		}
		if (kind === 'datetime') {
			const parsed = parseSingleTemporalAtom(trimmed, {
				allowYearOnly: false,
				allowRelative: false,
				timeZone,
			});
			if (!parsed.ok) return { ok: false };
			const hasSeconds = EXPLICIT_SECONDS_DATETIME_RE.test(trimmed);
			return {
				ok: true,
				value: formatInstantForPrompt(
					parsed.interval.start,
					targetType,
					hasSeconds,
					timeZone,
				),
			};
		}
	}
	return { ok: false };
}

/**
 * Attempts to coerce an existing `@input` value or `<DefaultExpr>` result into `targetType`.
 * Returns `{ ok: false }` for `null`, `undefined`, arrays, plain/note objects, or incompatible scalars.
 */
export function tryCoerceToPromptField(
	raw: unknown,
	targetType: PromptFieldType,
	timeZone = 'UTC',
): { readonly ok: true; readonly value: PromptScalarValue } | { readonly ok: false } {
	const u = unwrapLiquidValue(raw);
	if (u === null || u === undefined || Array.isArray(u) || isNonScalarObject(u)) {
		return { ok: false };
	}
	if (targetType === 'text' || targetType === 'multiline') {
		return coerceStringPrompt(u, targetType === 'text', timeZone);
	}
	if (targetType === 'number') {
		if (typeof u === 'number') {
			return Number.isFinite(u) ? { ok: true, value: u === 0 ? 0 : u } : { ok: false };
		}
		if (typeof u === 'string') {
			const parsed = parseFiniteJsonNumber(u);
			return parsed !== null ? { ok: true, value: parsed } : { ok: false };
		}
		return { ok: false };
	}
	if (targetType === 'checkbox') {
		if (typeof u === 'boolean') return { ok: true, value: u };
		if (typeof u === 'string') {
			const lower = u.trim().toLowerCase();
			if (lower === 'true') return { ok: true, value: true };
			if (lower === 'false') return { ok: true, value: false };
		}
		return { ok: false };
	}
	return coerceTemporalPrompt(u, targetType, timeZone);
}

/** Coerces an evaluated `<DefaultExpr>` into a modal-ready {@link PromptScalarValue}. */
export function coercePromptDefaultExpr(
	rawDefault: unknown,
	type: PromptFieldType,
	timeZone = 'UTC',
): PromptScalarValue {
	const u = unwrapLiquidValue(rawDefault);
	if (u === null || u === undefined || u === '') return neutralPromptDefaultForType(type);
	const coerced = tryCoerceToPromptField(u, type, timeZone);
	return coerced.ok ? coerced.value : neutralPromptDefaultForType(type);
}

/** Normalizes a submitted `{% prompt %}` modal value to `projectCoercedScalar` parity. */
export function normalizeSubmittedPromptScalar(
	raw: unknown,
	type: PromptFieldType,
	timeZone = 'UTC',
): PromptScalarValue {
	const u = unwrapLiquidValue(raw);
	if (type === 'text' || type === 'multiline') {
		if (u === null || u === undefined) return '';
		const coerced = tryCoerceToPromptField(u, type, timeZone);
		return coerced.ok && typeof coerced.value === 'string' ? coerced.value : '';
	}
	if (type === 'checkbox') {
		return typeof u === 'boolean'
			? u
			: typeof u === 'string' && u.trim().toLowerCase() === 'true';
	}
	if (u === null || u === undefined || (typeof u === 'string' && u.trim() === '')) return null;
	const coerced = tryCoerceToPromptField(u, type, timeZone);
	return coerced.ok ? coerced.value : null;
}

/** Normalizes a single `{% suggest %}` item, projecting raw `NormalizedDocument` instances. */
export function normalizeSingleSuggestItem(raw: unknown): unknown {
	const u = unwrapLiquidValue(raw);
	if (isRawNormalizedDocument(u)) {
		return projectVaultQueryMatch(u, u.backlinks ?? EMPTY_FROZEN_ARRAY);
	}
	return typeof u === 'number' && u === 0 ? 0 : u;
}

/** Normalizes `<CandidatesExpr>` for `{% suggest %}` (`null`/`undefined` -\> `[]`, scalar/note -\> `[x]`). */
export function normalizeSuggestCandidates(raw: unknown): readonly unknown[] {
	if (raw === null || raw === undefined) return EMPTY_FROZEN_ARRAY;
	const u = unwrapLiquidValue(raw);
	if (u === null || u === undefined) return EMPTY_FROZEN_ARRAY;
	if (Array.isArray(u)) {
		return Object.freeze((u as readonly unknown[]).map((el) => normalizeSingleSuggestItem(el)));
	}
	return Object.freeze([normalizeSingleSuggestItem(u)]);
}

export interface SuggestNoteFileSummary {
	readonly path: string;
	readonly basename: string | null;
	readonly parent: string | null;
}

/** Extracts normalized `file` metadata when `val` is a note candidate (`VaultQueryMatch` / `NormalizedDocument`). */
export function extractSuggestNoteFileRecord(val: unknown): SuggestNoteFileSummary | null {
	if (
		typeof val !== 'object' ||
		val === null ||
		Array.isArray(val) ||
		val instanceof TemporalDrop ||
		isDurationDropInstance(val) ||
		val instanceof Date
	) {
		return null;
	}
	const isNoteCandidate =
		Object.getPrototypeOf(val) === NULL_MATCH_PROTO ||
		getMatchDocument(val) !== undefined ||
		isRawNormalizedDocument(val) ||
		'file' in val;
	if (!isNoteCandidate) return null;
	const fileObj = (val as { readonly file?: unknown }).file;
	if (typeof fileObj !== 'object' || fileObj === null || !('path' in fileObj)) {
		return null;
	}
	const path = (fileObj as { readonly path?: unknown }).path;
	if (typeof path !== 'string' || path.length === 0) return null;
	const rawBasename = (fileObj as { readonly basename?: unknown }).basename;
	const rawParent = (fileObj as { readonly parent?: unknown }).parent;
	return {
		path,
		basename: typeof rawBasename === 'string' && rawBasename.length > 0 ? rawBasename : null,
		parent: typeof rawParent === 'string' && rawParent.length > 0 ? rawParent : null,
	};
}

function extractSuggestNoteFilePath(val: unknown): string | null {
	return extractSuggestNoteFileRecord(val)?.path ?? null;
}

function computeSuggestItemKey(rawVal: unknown): string | null {
	const val = unwrapLiquidValue(rawVal);
	if (val === null) return 'z:null';
	if (val === undefined) return 'z:undef';
	if (typeof val === 'string') return `s:${val}`;
	if (typeof val === 'boolean') return val ? 'b:1' : 'b:0';
	if (typeof val === 'number')
		return Number.isNaN(val) ? null : `f:${String(val === 0 ? 0 : val)}`;
	if (val instanceof TemporalDrop) {
		return `t:${String(val.start)}:${String(val.end)}:${val.grain}:${val.isRange ? '1' : '0'}`;
	}
	if (isDurationDropInstance(val)) {
		const sp = val.toDurationSpan();
		return sp !== null
			? `d:${sp.grain}:${String(sp.months)}:${String(sp.days)}:${String(sp.ms)}`
			: null;
	}
	const notePath = extractSuggestNoteFilePath(val);
	return notePath !== null ? `n:${notePath}` : null;
}

/**
 * Compares two `{% suggest %}` items for candidate-membership skipping:
 * note objects by `file.path`, `TemporalDrop`s by `(start, end, grain, isRange)`,
 * `DurationDrop`s by `(grain, months, days, ms)`, and primitives by strict `===`.
 */
export function areSuggestItemsEqual(rawA: unknown, rawB: unknown): boolean {
	const keyA = computeSuggestItemKey(rawA);
	if (keyA !== null) return keyA === computeSuggestItemKey(rawB);
	if (computeSuggestItemKey(rawB) !== null) return false;
	return unwrapLiquidValue(rawA) === unwrapLiquidValue(rawB);
}

/**
 * Precomputes an O(\|candidates\|) key set over `candidates` so single- and multi-select
 * membership checks run in O(1) per item instead of quadratic scanning.
 */
export function buildSuggestCandidateMatcher(
	candidates: readonly unknown[],
): (item: unknown) => boolean {
	const keys = new Set<string>();
	const unkeyed: unknown[] = [];
	for (const cand of candidates) {
		const k = computeSuggestItemKey(cand);
		if (k !== null) keys.add(k);
		else unkeyed.push(unwrapLiquidValue(cand));
	}
	return (item: unknown): boolean => {
		const k = computeSuggestItemKey(item);
		if (k !== null) return keys.has(k);
		const u = unwrapLiquidValue(item);
		return unkeyed.some((c) => c === u);
	};
}
