import { parseTemporalExpr } from './temporal';
import {
	type DateParseResult,
	type DocumentDiagnostic,
	type DocumentDiagnosticCode,
	INTERNAL_RHIZOME_PROPERTY_KEY,
	isVirtualFileKey,
	type ObsidianPropertyType,
	type PropertyOccurrence,
	type PropertySource,
	type PropertyTypeRegistry,
	type SanitizedScalar,
	type TypedPropertyValue,
} from './types';

const MAX_STORED_TEMPORAL_ZONES = 16;
const MAX_STORED_TEMPORAL_ENTRIES = 4_096;
const MAX_CACHED_TEMPORAL_STRING_LEN = 128;

const storedTemporalCacheByZone = new Map<string, Map<string, DateParseResult>>();

function parseStoredTemporalCached(val: string, timeZone: string): DateParseResult {
	if (val.length > MAX_CACHED_TEMPORAL_STRING_LEN) {
		return parseTemporalExpr(val, {
			allowYearOnly: true,
			allowRelative: false,
			timeZone,
		});
	}
	let zoneMap = storedTemporalCacheByZone.get(timeZone);
	if (zoneMap !== undefined) {
		const hit = zoneMap.get(val);
		if (hit !== undefined) {
			return hit;
		}
	} else {
		if (storedTemporalCacheByZone.size >= MAX_STORED_TEMPORAL_ZONES) {
			const oldestZone = storedTemporalCacheByZone.keys().next().value;
			if (oldestZone !== undefined) {
				storedTemporalCacheByZone.delete(oldestZone);
			}
		}
		zoneMap = new Map<string, DateParseResult>();
		storedTemporalCacheByZone.set(timeZone, zoneMap);
	}
	const parsed = Object.freeze(
		parseTemporalExpr(val, {
			allowYearOnly: true,
			allowRelative: false,
			timeZone,
		}),
	);
	if (zoneMap.size >= MAX_STORED_TEMPORAL_ENTRIES) {
		const oldestKey = zoneMap.keys().next().value;
		if (oldestKey !== undefined) {
			zoneMap.delete(oldestKey);
		}
	}
	zoneMap.set(val, parsed);
	return parsed;
}

export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
	'__proto__',
	'prototype',
	'constructor',
]);

/**
 * Normalized property keys excluded from `doc.propertyOccurrences`, `doc.propertyKeys`,
 * `doc.properties`, and `doc.propertyLocations` because they are promoted to first-class
 * fields and scopes (`tags`, `aliases`, `cssclasses`) or are internal Rhizome metadata
 * (`◊rhizome`).
 */
export const OMITTED_PROPERTY_VIEW_KEYS: ReadonlySet<string> = new Set([
	'tag',
	'tags',
	'alias',
	'aliases',
	'cssclass',
	'cssclasses',
	INTERNAL_RHIZOME_PROPERTY_KEY.toLowerCase(),
]);

export const STRICT_NUMBER_RE = /^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

const NULL_TYPED_VALUE: TypedPropertyValue = Object.freeze({ kind: 'null' });
const TRUE_TYPED_VALUE: TypedPropertyValue = Object.freeze({
	kind: 'checkbox',
	value: true,
	raw: 'true',
});
const FALSE_TYPED_VALUE: TypedPropertyValue = Object.freeze({
	kind: 'checkbox',
	value: false,
	raw: 'false',
});

function safeToString(val: unknown): string {
	try {
		return String(val);
	} catch {
		return '[unconvertible]';
	}
}

function invalidValue(
	raw: string,
	expectedType: ObsidianPropertyType,
	hint: string | null,
	reason:
		| 'INVALID_VALUE'
		| 'REVERSED_DATE_RANGE'
		| 'SKIPPED_DATE'
		| 'RELATIVE_IN_STORED_PROPERTY' = 'INVALID_VALUE',
): TypedPropertyValue {
	return { kind: 'invalid', raw, expectedType, reason, hint };
}

/**
 * Builds a `DocumentDiagnostic` from an `'invalid'` `TypedPropertyValue`, returning `null`
 * when `tv.kind !== 'invalid'`.
 */
export function buildInvalidPropertyDiagnostic(
	tv: TypedPropertyValue,
	params: {
		readonly filePath: string;
		readonly fileBasename: string;
		readonly propertyKey: string;
		readonly rawKey: string;
		readonly source: PropertySource;
		readonly line: number | null;
		readonly occurrenceIndex: number;
		readonly valueIndex: number;
		readonly timeZone: string;
	},
): DocumentDiagnostic | null {
	if (tv.kind !== 'invalid') return null;
	const code: DocumentDiagnosticCode =
		tv.reason === 'REVERSED_DATE_RANGE'
			? 'DOC_REVERSED_DATE_RANGE'
			: tv.reason === 'SKIPPED_DATE'
				? 'DOC_SKIPPED_DATE'
				: 'DOC_INVALID_PROPERTY_VALUE';
	return {
		code,
		filePath: params.filePath,
		fileBasename: params.fileBasename,
		propertyKey: params.propertyKey,
		rawKey: params.rawKey,
		rawValue: tv.raw,
		expectedType: tv.expectedType,
		source: params.source,
		line: params.line,
		occurrenceIndex: params.occurrenceIndex,
		valueIndex: params.valueIndex,
		issue:
			code === 'DOC_REVERSED_DATE_RANGE'
				? `The left endpoint starts on or after the exclusive end contributed by the right endpoint in "${tv.raw}".`
				: code === 'DOC_SKIPPED_DATE'
					? `Date "${tv.raw}" does not exist in timezone "${params.timeZone}".`
					: `Value "${tv.raw}" is not a valid ${tv.expectedType}.`,
		hint: tv.hint,
	};
}

/**
 * Sanitizes an arbitrary property value or list item into a JSON-safe `SanitizedScalar`.
 * Non-scalar objects, nested arrays, functions, and symbols return `{ valid: false, scalar: null }`.
 */
export function sanitizeScalar(item: unknown): { valid: boolean; scalar: SanitizedScalar } {
	if (item === null || item === undefined) return { valid: true, scalar: null };
	if (typeof item === 'boolean' || typeof item === 'string') return { valid: true, scalar: item };
	if (typeof item === 'number') {
		return { valid: true, scalar: Number.isFinite(item) ? (item === 0 ? 0 : item) : null };
	}
	if (item instanceof Date) {
		return { valid: true, scalar: Number.isNaN(item.getTime()) ? null : item.toISOString() };
	}
	return { valid: false, scalar: null };
}

/**
 * Normalizes a 1-based line number, returning `null` for non-positive or non-integer values.
 */
export function sanitizeLineNumber(line: number | null | undefined): number | null {
	if (typeof line === 'number' && Number.isSafeInteger(line) && line >= 1) {
		return line;
	}
	return null;
}

/**
 * Coerces a raw scalar value to a `TypedPropertyValue` for the given `ObsidianPropertyType`.
 * Non-throwing for JSON primitives, `undefined`, and standard `Date` instances.
 */
export function coercePropertyValue(
	val: unknown,
	propType: ObsidianPropertyType,
	timeZone: string,
): TypedPropertyValue {
	if (val === null || val === undefined || val === '') return NULL_TYPED_VALUE;

	switch (propType) {
		case 'number': {
			if (val instanceof Date || typeof val === 'boolean') {
				return invalidValue(
					safeToString(val),
					'number',
					'Provide a finite numeric value (e.g., 42 or -3.5).',
				);
			}
			if (typeof val === 'number') {
				const cleanVal = val === 0 ? 0 : val;
				return Number.isFinite(cleanVal)
					? { kind: 'number', value: cleanVal, raw: String(cleanVal) }
					: invalidValue(String(val), 'number', 'Provide a finite numeric value.');
			}
			if (typeof val === 'string') {
				const trimmed = val.trim();
				if (!STRICT_NUMBER_RE.test(trimmed)) {
					return invalidValue(
						val,
						'number',
						'Provide a finite decimal number without units or hex prefixes.',
					);
				}
				const num = Number(trimmed);
				const cleanNum = num === 0 ? 0 : num;
				return Number.isFinite(cleanNum)
					? { kind: 'number', value: cleanNum, raw: val }
					: invalidValue(val, 'number', 'Provide a finite numeric value.');
			}
			return invalidValue(safeToString(val), 'number', 'Provide a finite numeric value.');
		}

		case 'checkbox': {
			if (typeof val === 'boolean') {
				return val ? TRUE_TYPED_VALUE : FALSE_TYPED_VALUE;
			}
			if (typeof val === 'string') {
				const lower = val.trim().toLowerCase();
				if (lower === 'true') return TRUE_TYPED_VALUE;
				if (lower === 'false') return FALSE_TYPED_VALUE;
			}
			return invalidValue(safeToString(val), 'checkbox', 'Use true or false.');
		}

		case 'date':
		case 'datetime': {
			if (val instanceof Date) {
				if (Number.isNaN(val.getTime())) {
					return invalidValue(
						'Invalid Date',
						propType,
						'Use ISO-8601 format (YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss).',
					);
				}
				const iso = val.toISOString();
				const res = parseStoredTemporalCached(iso, timeZone);
				return res.ok
					? { kind: propType, interval: res.interval, raw: iso }
					: invalidValue(iso, propType, 'Use ISO-8601 format (YYYY-MM-DD).');
			}
			if (typeof val === 'string') {
				const res = parseStoredTemporalCached(val, timeZone);
				if (res.ok) {
					return { kind: propType, interval: res.interval, raw: val };
				}
				if (res.reason === 'REVERSED_RANGE') {
					return invalidValue(val, propType, res.hint, 'REVERSED_DATE_RANGE');
				}
				if (res.reason === 'SKIPPED_DATE') {
					return invalidValue(
						val,
						propType,
						`Calendar date "${val}" was skipped by a timezone transition in "${timeZone}".`,
						'SKIPPED_DATE',
					);
				}
				if (res.reason === 'RELATIVE_NOT_ALLOWED' || /(?:^|\.\.)\s*@/.test(val.trim())) {
					return invalidValue(
						val,
						propType,
						'Relative @date anchors are only allowed in search queries, not in stored note properties.',
						'RELATIVE_IN_STORED_PROPERTY',
					);
				}
				return invalidValue(
					val,
					propType,
					'Use a valid ISO-8601 date (YYYY-MM-DD) or range (YYYY-MM-DD..YYYY-MM-DD).',
				);
			}
			return invalidValue(
				safeToString(val),
				propType,
				'Use an ISO-8601 date string (YYYY-MM-DD).',
			);
		}

		case 'text':
		case 'multitext': {
			if (val instanceof Date) {
				if (Number.isNaN(val.getTime())) {
					return invalidValue('Invalid Date', propType, null);
				}
				return { kind: 'text', value: val.toISOString() };
			}
			if (typeof val === 'number') {
				return Number.isFinite(val)
					? { kind: 'text', value: String(val) }
					: invalidValue(String(val), propType, null);
			}
			if (typeof val === 'string') {
				return { kind: 'text', value: val };
			}
			if (typeof val === 'boolean') {
				return { kind: 'text', value: val ? 'true' : 'false' };
			}
			return invalidValue(safeToString(val), propType, null);
		}
	}
}

/**
 * Resolves the property type for a stored user property during document normalization.
 * Does not apply virtual `file.*` types to user-authored properties.
 */
export function resolveUserPropertyType(
	lowerKey: string,
	normalizedRegistry: Readonly<PropertyTypeRegistry>,
): ObsidianPropertyType {
	if (Object.prototype.hasOwnProperty.call(normalizedRegistry, lowerKey)) {
		const found = normalizedRegistry[lowerKey];
		if (found !== undefined) return found;
	}
	return 'text';
}

/**
 * Resolves the property type for a query `PropertyFilterNode` (`[key op val]`).
 * Virtual `file.*` keys take precedence over user properties.
 */
export function resolveQueryPropertyType(
	lowerKey: string,
	normalizedRegistry: Readonly<PropertyTypeRegistry>,
): ObsidianPropertyType {
	if (lowerKey === 'file.modified' || lowerKey === 'file.created') return 'datetime';
	if (lowerKey === 'file.size') return 'number';
	if (isVirtualFileKey(lowerKey)) return 'text';
	return resolveUserPropertyType(lowerKey, normalizedRegistry);
}

/**
 * Returns `true` when a top-level property occurrence value is vacuous (`null`, `undefined`, or `""`).
 */
export function isVacuousOccurrence(val: unknown): boolean {
	return val === null || val === undefined || val === '';
}

/**
 * Merges a key-value pair onto `out` using the shared Collision Resolution Rule:
 * - Vacuous top-level values (`null`, `undefined`, `""`) normalize to `null` and act as
 *   identity elements on collision (`null ⊕ "a" = "a"`, `"a" ⊕ null = "a"`, `null ⊕ null = null`).
 * - Array values are shallow-copied and immediately mark `key` in `promotedKeys`, preserving
 *   any internal `null` or `""` elements verbatim.
 * - Two non-vacuous occurrences for the same `key` promote the target value to an array and append.
 */
export function mergeKeyValue(
	out: Record<string, unknown>,
	promotedKeys: Set<string>,
	key: string,
	incoming: unknown,
): void {
	const rhs = isVacuousOccurrence(incoming) ? null : incoming;

	// Case 1: First time seeing this key on `out`
	if (!(key in out)) {
		if (Array.isArray(rhs)) {
			out[key] = [...(rhs as readonly unknown[])];
			promotedKeys.add(key);
		} else {
			out[key] = rhs;
		}
		return;
	}

	// Case 2: Incoming value is vacuous (null / undefined / "") -> no-op
	if (rhs === null) {
		return;
	}

	const lhs = out[key];

	// Case 3: Existing value is vacuous (and not a promoted array) -> incoming replaces it without promoting
	if (!promotedKeys.has(key) && lhs === null) {
		if (Array.isArray(rhs)) {
			out[key] = [...(rhs as readonly unknown[])];
			promotedKeys.add(key);
		} else {
			out[key] = rhs;
		}
		return;
	}

	// Case 4: Both existing and incoming are non-vacuous -> promote (if not already) and append
	if (!promotedKeys.has(key)) {
		out[key] = [lhs];
		promotedKeys.add(key);
	}
	const targetArr = out[key] as unknown[];
	if (Array.isArray(rhs)) {
		for (const item of rhs as readonly unknown[]) {
			targetArr.push(item);
		}
	} else {
		targetArr.push(rhs);
	}
}

/**
 * Builds the `propertyKeys` and null-prototype `properties` views from `propertyOccurrences`.
 * Preserves trimmed authored key casing (`rawKey.trim()`), excludes `FORBIDDEN_KEYS` and
 * `OMITTED_PROPERTY_VIEW_KEYS` (`tag`, `tags`, `alias`, `aliases`, `cssclass`, `cssclasses`, `◊rhizome`),
 * defensively copies array values, and merges same-key collisions using the Collision Resolution Rule.
 */
export function buildPropertiesViews(occurrences: readonly PropertyOccurrence[]): {
	propertyKeys: string[];
	properties: Record<string, unknown>;
} {
	const propertyKeys: string[] = [];
	const out = Object.create(null) as Record<string, unknown>;
	const promotedKeys = new Set<string>();

	for (const { key, rawKey, rawValue } of occurrences) {
		const propKey = (rawKey ?? key).trim();
		const lowerKey = key.trim().toLowerCase();
		if (
			!propKey ||
			!lowerKey ||
			FORBIDDEN_KEYS.has(propKey) ||
			FORBIDDEN_KEYS.has(lowerKey) ||
			OMITTED_PROPERTY_VIEW_KEYS.has(lowerKey)
		) {
			continue;
		}
		if (!(propKey in out)) {
			propertyKeys.push(propKey);
		}
		mergeKeyValue(out, promotedKeys, propKey, rawValue);
	}

	return { propertyKeys, properties: out };
}
