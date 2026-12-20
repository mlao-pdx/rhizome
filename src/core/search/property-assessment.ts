import { containsControlChar, splitLinearContextPath } from '../scanner/linear-context-path';
import { FORBIDDEN_KEYS, OMITTED_PROPERTY_VIEW_KEYS, sanitizeScalar } from './property-coercion';
import { assessStaticUncertainPropertyType, isUncertainSpec } from './property-uncertain-coercion';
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

export const JSON_NUMBER_RE = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

const FULL_ISO_DATE_ATOM_RE = /^\d{4}-\d{2}-\d{2}$/;
const FULL_ISO_DATETIME_ATOM_RE =
	/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

export function parseFiniteJsonNumber(raw: string): number | null {
	const trimmed = raw.trim();
	if (!JSON_NUMBER_RE.test(trimmed)) return null;
	const num = Number(trimmed);
	return Number.isFinite(num) ? (num === 0 ? 0 : num) : null;
}

export function assessIsoTemporalString(raw: string, timeZone = 'UTC'): 'date' | 'datetime' | null {
	const trimmed = raw.trim();
	if (trimmed.length < 10) return null;
	const c0 = trimmed.charCodeAt(0);
	if (c0 < 48 || c0 > 57 || !/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return null;
	const parts = trimmed.split('..');
	if (parts.length > 2) return null;
	let hasTime = false;
	for (let i = 0; i < parts.length; i++) {
		const atom = parts[i]!.trim();
		if (FULL_ISO_DATE_ATOM_RE.test(atom)) continue;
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
	return parsed.ok ? (hasTime ? 'datetime' : 'date') : null;
}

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

export function isExplicitlyTypedQueryProperty(
	key: string,
	propertyTypes: Readonly<PropertyTypeRegistry>,
): boolean {
	const lowerKey = key.trim().toLowerCase();
	return isVirtualFileKey(lowerKey) || isExplicitlyTypedUserProperty(lowerKey, propertyTypes);
}

export function joinInferredPropertyTypes(
	a: ObsidianPropertyType | undefined,
	b: ObsidianPropertyType | undefined,
): ObsidianPropertyType | undefined {
	if (a === undefined) return b;
	if (b === undefined) return a;
	if (a === b) return a;
	if (a === 'multitext' || b === 'multitext') return 'multitext';
	if ((a === 'date' && b === 'datetime') || (a === 'datetime' && b === 'date')) return 'datetime';
	return 'text';
}

export function assessFrontmatterScalarType(
	val: unknown,
	timeZone = 'UTC',
): ObsidianPropertyType | undefined {
	if (val === null || val === undefined || val === '') return undefined;
	if (typeof val === 'number') return Number.isFinite(val) ? 'number' : undefined;
	if (typeof val === 'boolean') return 'checkbox';
	if (val instanceof Date) return Number.isNaN(val.getTime()) ? undefined : 'datetime';
	if (isUncertainSpec(val)) {
		return val.domain === 'number'
			? 'number'
			: val.domain === 'boolean'
				? 'checkbox'
				: val.domain === 'date'
					? 'date'
					: val.domain === 'datetime'
						? 'datetime'
						: 'text';
	}
	if (typeof val === 'string') {
		return (
			assessIsoTemporalString(val, timeZone) ??
			assessStaticUncertainPropertyType(val, timeZone) ??
			'text'
		);
	}
	return undefined;
}

export function assessFrontmatterValueType(
	val: unknown,
	timeZone = 'UTC',
): ObsidianPropertyType | undefined {
	if (Array.isArray(val)) {
		let joined: ObsidianPropertyType | undefined;
		for (const item of val as readonly unknown[]) {
			if (!sanitizeScalar(item).valid) continue;
			joined = joinInferredPropertyTypes(joined, assessFrontmatterScalarType(item, timeZone));
		}
		return joined === undefined ? undefined : joined === 'text' ? 'multitext' : joined;
	}
	return assessFrontmatterScalarType(val, timeZone);
}

export function assessInlineStringType(
	raw: string,
	timeZone = 'UTC',
	allowUncertain = true,
): ObsidianPropertyType | undefined {
	if (raw === '') return undefined;
	const trimmed = raw.trim();
	if (trimmed === '') return 'text';
	const lower = trimmed.toLowerCase();
	if (lower === 'true' || lower === 'false') return 'checkbox';
	if (parseFiniteJsonNumber(trimmed) !== null) return 'number';
	const temporal = assessIsoTemporalString(trimmed, timeZone);
	if (temporal !== null) return temporal;
	if (allowUncertain) {
		const uncertain = assessStaticUncertainPropertyType(trimmed, timeZone);
		if (uncertain !== null) return uncertain;
	}
	return 'text';
}

export function assessInlineValueType(
	val: unknown,
	timeZone = 'UTC',
	allowUncertain = true,
): ObsidianPropertyType | undefined {
	if (val === null || val === undefined || val === '') return undefined;
	if (typeof val === 'string') return assessInlineStringType(val, timeZone, allowUncertain);
	if (Array.isArray(val)) return assessFrontmatterValueType(val, timeZone);
	return assessFrontmatterScalarType(val, timeZone);
}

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
	return !(propertyTypes !== undefined && isExplicitlyTypedUserProperty(lowerKey, propertyTypes));
}

export function extractFrontmatterKeyTypesFromRecord(
	frontmatter: Readonly<Record<string, unknown>> | null | undefined,
	timeZone = 'UTC',
	propertyTypes?: Readonly<PropertyTypeRegistry>,
): PropertyTypeRegistry {
	const out = Object.create(null) as PropertyTypeRegistry;
	if (!frontmatter || typeof frontmatter !== 'object') return out;
	for (const [k, v] of Object.entries(frontmatter)) {
		if (k === 'position') continue;
		const entry = resolveFrontmatterClassifierEntry(k, propertyTypes);
		const trimmed = entry.key.trim();
		const lower = trimmed.toLowerCase();
		if (!isEligibleInferredKey(lower, trimmed, entry.key, propertyTypes)) continue;
		const assessed = assessFrontmatterValueType(v, timeZone);
		if (assessed === undefined) continue;
		const joined = joinInferredPropertyTypes(out[lower], assessed);
		if (joined !== undefined) out[lower] = joined;
	}
	return out;
}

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
		if (!isEligibleInferredKey(occ.key, trimmed, occ.rawKey, propertyTypes)) continue;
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

export function extractFrontmatterKeyTypesFromOccurrences(
	occurrences: readonly PropertyOccurrence[],
	propertyTypes?: Readonly<PropertyTypeRegistry>,
): PropertyTypeRegistry {
	const out = Object.create(null) as PropertyTypeRegistry;
	accumulateFrontmatterKeyTypesFromOccurrences(occurrences, out, propertyTypes);
	return out;
}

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
		case 'uncertain':
			return tv.spec;
		case 'null':
			return inArray && fallbackScalar === '' ? '' : null;
		case 'invalid':
			return fallbackScalar;
	}
}
