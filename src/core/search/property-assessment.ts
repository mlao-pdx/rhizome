import { containsControlChar, splitLinearContextPath } from '../scanner/linear-context-path';
import { FORBIDDEN_KEYS, OMITTED_PROPERTY_VIEW_KEYS, sanitizeScalar } from './property-coercion';
import { parseTemporalExpr } from './temporal';
import {
	EMPTY_FROZEN_ARRAY,
	getSystemScopeForPropertyKey,
	isVirtualFileKey,
	type ObsidianPropertyType,
	type PropertyOccurrence,
	type PropertyTypeRegistry,
	type SanitizedScalar,
	type TypedPropertyValue,
} from './types';

/**
 * Finite JSON-style decimal number pattern without multi-digit leading zeros
 * (rejecting identifiers like `"007"`, `"-007"`, `"+01"`, and bare leading-dot `".5"`).
 */
export const JSON_NUMBER_RE = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

const FULL_ISO_DATE_ATOM_RE = /^\d{4}-\d{2}-\d{2}$/;
const FULL_ISO_DATETIME_ATOM_RE =
	/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/**
 * Parses a finite JSON-style decimal number string, returning `null` if invalid,
 * non-finite, or prefixed with multi-digit leading zeros.
 */
export function parseFiniteJsonNumber(raw: string): number | null {
	const trimmed = raw.trim();
	if (!JSON_NUMBER_RE.test(trimmed)) {
		return null;
	}
	const num = Number(trimmed);
	if (!Number.isFinite(num)) {
		return null;
	}
	return num === 0 ? 0 : num;
}

/**
 * Assesses whether a string is a valid day-precision ISO-8601 `date` or `datetime`
 * (including `..` ranges where every endpoint has at least `YYYY-MM-DD` precision).
 * Year-only (`"2026"`) and year-month (`"4000-12"`) strings return `null` so identifier
 * strings are preserved as `'text'` under Rung-3 assessment.
 */
export function assessIsoTemporalString(raw: string, timeZone = 'UTC'): 'date' | 'datetime' | null {
	const trimmed = raw.trim();
	if (trimmed.length < 10) {
		return null;
	}
	const c0 = trimmed.charCodeAt(0);
	if (c0 < 48 || c0 > 57 || !/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
		return null;
	}
	const parts = trimmed.split('..');
	if (parts.length > 2) {
		return null;
	}
	let hasTime = false;
	for (let i = 0; i < parts.length; i++) {
		const atom = parts[i]!.trim();
		if (FULL_ISO_DATE_ATOM_RE.test(atom)) {
			continue;
		}
		if (FULL_ISO_DATETIME_ATOM_RE.test(atom)) {
			hasTime = true;
			continue;
		}
		return null;
	}
	const parsed = parseTemporalExpr(trimmed, {
		allowYearOnly: false,
		allowRelative: false,
		timeZone,
	});
	if (!parsed.ok) {
		return null;
	}
	return hasTime ? 'datetime' : 'date';
}

/**
 * Returns `true` iff `key` is a non-promoted user property with an explicit Rung-1
 * entry in `propertyTypes` (`.obsidian/types.json` or query-level overrides).
 */
export function isExplicitlyTypedUserProperty(
	key: string,
	propertyTypes: Readonly<PropertyTypeRegistry>,
): boolean {
	const lowerKey = key.trim().toLowerCase();
	if (
		!lowerKey ||
		FORBIDDEN_KEYS.has(lowerKey) ||
		getSystemScopeForPropertyKey(lowerKey) !== undefined ||
		OMITTED_PROPERTY_VIEW_KEYS.has(lowerKey)
	) {
		return false;
	}
	return (
		Object.prototype.hasOwnProperty.call(propertyTypes, lowerKey) &&
		propertyTypes[lowerKey] !== undefined
	);
}

/**
 * Returns `true` iff `key` is a virtual `file.*` property or has an explicit Rung-1
 * entry in `propertyTypes`.
 */
export function isExplicitlyTypedQueryProperty(
	key: string,
	propertyTypes: Readonly<PropertyTypeRegistry>,
): boolean {
	const lowerKey = key.trim().toLowerCase();
	if (isVirtualFileKey(lowerKey)) {
		return true;
	}
	return isExplicitlyTypedUserProperty(lowerKey, propertyTypes);
}

/**
 * Order-independent, commutative, associative widening semilattice join over inferred
 * property types:
 * - `undefined` is the neutral bottom element (`undefined ⊔ T = T`).
 * - `T ⊔ T = T`.
 * - `date ⊔ datetime = datetime`.
 * - `multitext ⊔ T = multitext`.
 * - Any other incompatible scalar pair widens to `'text'`.
 */
export function joinInferredPropertyTypes(
	a: ObsidianPropertyType | undefined,
	b: ObsidianPropertyType | undefined,
): ObsidianPropertyType | undefined {
	if (a === undefined) return b;
	if (b === undefined) return a;
	if (a === b) return a;
	if (a === 'multitext' || b === 'multitext') return 'multitext';
	if ((a === 'date' && b === 'datetime') || (a === 'datetime' && b === 'date')) {
		return 'datetime';
	}
	return 'text';
}

/**
 * Assesses a single YAML frontmatter scalar value under Rung 3, honoring YAML's parsed JS types:
 * - Vacuous (`null`, `undefined`, `""`) → `undefined`
 * - Finite `number` → `'number'`
 * - `boolean` → `'checkbox'`
 * - Valid `Date` → `'datetime'`
 * - Day-precision ISO `date` / `datetime` string → `'date'` | `'datetime'`
 * - Any other `string` (including YAML-quoted `"4.8"`, `"true"`, `"007"`, `"4000-12"`) → `'text'`
 */
export function assessFrontmatterScalarType(
	val: unknown,
	timeZone = 'UTC',
): ObsidianPropertyType | undefined {
	if (val === null || val === undefined || val === '') {
		return undefined;
	}
	if (typeof val === 'number') {
		return Number.isFinite(val) ? 'number' : undefined;
	}
	if (typeof val === 'boolean') {
		return 'checkbox';
	}
	if (val instanceof Date) {
		return Number.isNaN(val.getTime()) ? undefined : 'datetime';
	}
	if (typeof val === 'string') {
		return assessIsoTemporalString(val, timeZone) ?? 'text';
	}
	return undefined;
}

/**
 * Assesses a YAML frontmatter value (scalar or array) under Rung 3.
 * Vacuous values (`null`, `undefined`, `""`, `[]`, or arrays of only vacuous/non-scalar items)
 * return `undefined` so they remain neutral in Rung-2 frontmatter → inline propagation.
 */
export function assessFrontmatterValueType(
	val: unknown,
	timeZone = 'UTC',
): ObsidianPropertyType | undefined {
	if (Array.isArray(val)) {
		let joined: ObsidianPropertyType | undefined;
		for (const item of val as readonly unknown[]) {
			if (!sanitizeScalar(item).valid) continue;
			const elemType = assessFrontmatterScalarType(item, timeZone);
			joined = joinInferredPropertyTypes(joined, elemType);
		}
		if (joined === undefined) {
			return undefined;
		}
		return joined === 'text' ? 'multitext' : joined;
	}
	return assessFrontmatterScalarType(val, timeZone);
}

/**
 * Assesses a standalone inline property string under Rung 3 (when unconstrained by Rungs 1–2).
 * Infers finite JSON numbers (rejecting leading zeros like `"007"`), case-insensitive
 * `true`/`false`, and day-precision ISO `date`/`datetime`, falling back to `'text'`.
 */
export function assessInlineStringType(
	raw: string,
	timeZone = 'UTC',
): ObsidianPropertyType | undefined {
	if (raw === '') {
		return undefined;
	}
	const trimmed = raw.trim();
	if (trimmed === '') {
		return 'text';
	}
	const lower = trimmed.toLowerCase();
	if (lower === 'true' || lower === 'false') {
		return 'checkbox';
	}
	if (parseFiniteJsonNumber(trimmed) !== null) {
		return 'number';
	}
	const temporal = assessIsoTemporalString(trimmed, timeZone);
	if (temporal !== null) {
		return temporal;
	}
	return 'text';
}

/**
 * Assesses an arbitrary standalone inline occurrence value under Rung 3.
 */
export function assessInlineValueType(
	val: unknown,
	timeZone = 'UTC',
): ObsidianPropertyType | undefined {
	if (val === null || val === undefined || val === '') return undefined;
	if (typeof val === 'string') return assessInlineStringType(val, timeZone);
	if (Array.isArray(val)) return assessFrontmatterValueType(val, timeZone);
	return assessFrontmatterScalarType(val, timeZone);
}

/**
 * Resolves a raw YAML frontmatter key under `Classifier Algebra.md` (§1.2):
 * preserves `rawKey.trim()` verbatim with `contexts: []` when explicitly registered in
 * `propertyTypes` (`.obsidian/types.json`), otherwise runs `splitLinearContextPath(rawKey)`
 * and falls back to `{ key: rawKey, contexts: [], verbatim: true }` on invalid input.
 */
export function resolveFrontmatterClassifierEntry(
	rawKey: string,
	propertyTypes?: Readonly<PropertyTypeRegistry>,
): { readonly key: string; readonly contexts: readonly string[]; readonly verbatim: boolean } {
	if (
		!containsControlChar(rawKey) &&
		propertyTypes !== undefined &&
		isExplicitlyTypedUserProperty(rawKey, propertyTypes)
	) {
		return { key: rawKey.trim(), contexts: EMPTY_FROZEN_ARRAY, verbatim: true };
	}
	const linear = splitLinearContextPath(rawKey);
	if (linear.ok) {
		const entry = linear.entries[0]!;
		return { key: entry.key, contexts: entry.contexts, verbatim: false };
	}
	return { key: rawKey, contexts: EMPTY_FROZEN_ARRAY, verbatim: true };
}

function isEligibleInferredKey(
	lowerKey: string,
	trimmedKey: string,
	rawKey: string,
	propertyTypes?: Readonly<PropertyTypeRegistry>,
): boolean {
	if (
		!lowerKey ||
		FORBIDDEN_KEYS.has(lowerKey) ||
		FORBIDDEN_KEYS.has(trimmedKey) ||
		FORBIDDEN_KEYS.has(rawKey) ||
		getSystemScopeForPropertyKey(lowerKey) !== undefined ||
		OMITTED_PROPERTY_VIEW_KEYS.has(lowerKey)
	) {
		return false;
	}
	if (propertyTypes !== undefined && isExplicitlyTypedUserProperty(lowerKey, propertyTypes)) {
		return false;
	}
	return true;
}

/**
 * Extracts a null-prototype `lowerKey -> ObsidianPropertyType` map of Rung-2 frontmatter
 * types from a raw YAML frontmatter record (resolving linear `>` context paths and verbatim
 * `.obsidian/types.json` keys identically to `normalizeObsidianMetadata`).
 */
export function extractFrontmatterKeyTypesFromRecord(
	frontmatter: Readonly<Record<string, unknown>> | null | undefined,
	timeZone = 'UTC',
	propertyTypes?: Readonly<PropertyTypeRegistry>,
): PropertyTypeRegistry {
	const out = Object.create(null) as PropertyTypeRegistry;
	if (!frontmatter || typeof frontmatter !== 'object') {
		return out;
	}

	const recordEntry = (rawKey: string, val: unknown): void => {
		const trimmed = rawKey.trim();
		const lower = trimmed.toLowerCase();
		if (!isEligibleInferredKey(lower, trimmed, rawKey, propertyTypes)) {
			return;
		}
		const assessed = assessFrontmatterValueType(val, timeZone);
		if (assessed === undefined) {
			return;
		}
		const prev = out[lower];
		const joined = joinInferredPropertyTypes(prev, assessed);
		if (joined !== undefined) {
			out[lower] = joined;
		}
	};

	for (const [k, v] of Object.entries(frontmatter)) {
		if (k === 'position') continue;
		const entry = resolveFrontmatterClassifierEntry(k, propertyTypes);
		recordEntry(entry.key, v);
	}
	return out;
}

/**
 * Accumulates Rung-2 frontmatter types from already-normalized `PropertyOccurrence` streams
 * directly into `target`, optionally restricting to `candidateKeys`.
 * Returns `true` iff at least one entry was written into `target`.
 */
export function accumulateFrontmatterKeyTypesFromOccurrences(
	occurrences: readonly PropertyOccurrence[],
	target: PropertyTypeRegistry,
	propertyTypes?: Readonly<PropertyTypeRegistry>,
	candidateKeys?: ReadonlySet<string>,
): boolean {
	let wrote = false;
	for (let i = 0; i < occurrences.length; i++) {
		const occ = occurrences[i]!;
		if (occ.source !== 'frontmatter') continue;
		if (candidateKeys !== undefined && !candidateKeys.has(occ.key)) continue;
		const trimmed = occ.rawKey.trim();
		if (!isEligibleInferredKey(occ.key, trimmed, occ.rawKey, propertyTypes)) {
			continue;
		}
		let isAllNull = true;
		for (let j = 0; j < occ.typedValues.length; j++) {
			if (occ.typedValues[j]!.kind !== 'null') {
				isAllNull = false;
				break;
			}
		}
		if (isAllNull) continue;
		const joined = joinInferredPropertyTypes(target[occ.key], occ.propertyType);
		if (joined !== undefined) {
			target[occ.key] = joined;
			wrote = true;
		}
	}
	return wrote;
}

/**
 * Extracts Rung-2 frontmatter types from already-normalized `PropertyOccurrence` streams.
 */
export function extractFrontmatterKeyTypesFromOccurrences(
	occurrences: readonly PropertyOccurrence[],
	propertyTypes?: Readonly<PropertyTypeRegistry>,
): PropertyTypeRegistry {
	const out = Object.create(null) as PropertyTypeRegistry;
	accumulateFrontmatterKeyTypesFromOccurrences(occurrences, out, propertyTypes);
	return out;
}

/**
 * Projects a coerced `TypedPropertyValue` back onto a JSON-safe `SanitizedScalar` for
 * `PropertyOccurrence.rawValue` so `note.properties` and `note.locations.properties`
 * expose symmetric JS scalars across frontmatter and inline carriers.
 */
export function projectCoercedScalar(
	tv: TypedPropertyValue,
	fallbackScalar: SanitizedScalar,
	inArray = false,
): SanitizedScalar {
	switch (tv.kind) {
		case 'number':
			return tv.value;
		case 'checkbox':
			return tv.value;
		case 'text':
			return tv.value;
		case 'date':
		case 'datetime':
			return tv.raw.trim();
		case 'null':
			return inArray && fallbackScalar === '' ? '' : null;
		case 'invalid':
			return fallbackScalar;
	}
}
