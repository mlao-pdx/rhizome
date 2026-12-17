import {
	FORBIDDEN_KEYS,
	INTERNAL_RHIZOME_PROPERTY_KEY,
	isExplicitlyTypedUserProperty,
	mergeKeyValue,
	type NormalizedDocument,
	OMITTED_PROPERTY_VIEW_KEYS,
	type PropertyTypeRegistry,
	splitLinearContextPath,
	stripTagHash,
} from '@core/search';
import { isPlainRecord, overwriteDeepTargetValue } from './projection-evaluator';
import { serializeFrontmatterValue } from './template-target-state';
import { NULL_MATCH_PROTO } from './types';

const LINEAR_CLASSIFIER_META_RE = /[>\\]/;
const INTERNAL_RHIZOME_LOWER = INTERNAL_RHIZOME_PROPERTY_KEY.toLowerCase();

/**
 * Escapes linear context-path reserved characters (`\`, `>`) and boundary `U+0020`
 * spaces so a single `key` or `context` atom round-trips through `splitLinearContextPath()`.
 */
export function escapeClassifierAtom(atom: string): string {
	let out = '';
	const lastIdx = atom.length - 1;
	for (let i = 0; i <= lastIdx; i++) {
		const ch = atom[i]!;
		if (ch === '\\' || ch === '>') {
			out += `\\${ch}`;
		} else if (ch === ' ' && (i === 0 || i === lastIdx)) {
			out += '\\ ';
		} else {
			out += ch;
		}
	}
	return out;
}

/**
 * Reconstructs a YAML frontmatter key string from a normalized property occurrence's
 * `(rawKey, contexts)` so re-normalizing the staged YAML reproduces the exact contextual,
 * verbatim (`propertyTypes`), or escaped occurrence without collapsing contexts.
 */
export function formatFrontmatterClassifierKey(
	rawKey: string,
	contexts: readonly string[],
	propertyTypes?: Readonly<PropertyTypeRegistry>,
): string {
	if (contexts.length > 0) {
		return [escapeClassifierAtom(rawKey), ...contexts.map(escapeClassifierAtom)].join(' > ');
	}
	const trimmedKey = rawKey.trim();
	if (
		rawKey === trimmedKey &&
		propertyTypes !== undefined &&
		isExplicitlyTypedUserProperty(trimmedKey, propertyTypes)
	) {
		return trimmedKey;
	}
	if (rawKey === trimmedKey && !LINEAR_CLASSIFIER_META_RE.test(trimmedKey)) {
		return trimmedKey;
	}
	const linear = splitLinearContextPath(rawKey);
	if (!linear.ok) {
		return rawKey === trimmedKey ? trimmedKey : escapeClassifierAtom(rawKey);
	}
	if (
		linear.entries.length === 1 &&
		linear.entries[0]!.key === rawKey &&
		linear.entries[0]!.contexts.length === 0
	) {
		return rawKey;
	}
	return escapeClassifierAtom(rawKey);
}

function isExcludedUserPropertyKey(rawKey: string, lowerKey?: string): boolean {
	const trimmed = rawKey.trim();
	const lower = (lowerKey ?? trimmed).trim().toLowerCase();
	return (
		trimmed.length === 0 ||
		lower.length === 0 ||
		trimmed.startsWith('@') ||
		lower.startsWith('@') ||
		FORBIDDEN_KEYS.has(rawKey) ||
		FORBIDDEN_KEYS.has(trimmed) ||
		FORBIDDEN_KEYS.has(lower) ||
		OMITTED_PROPERTY_VIEW_KEYS.has(lower) ||
		OMITTED_PROPERTY_VIEW_KEYS.has(trimmed.toLowerCase())
	);
}

function extractDeduplicatedCssclasses(rawCssclasses: unknown): string[] {
	const items = Array.isArray(rawCssclasses)
		? (rawCssclasses as readonly unknown[])
		: typeof rawCssclasses === 'string'
			? [rawCssclasses]
			: [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of items) {
		if (typeof item !== 'string') continue;
		for (const tok of item.split(/\s+/)) {
			if (tok.length > 0 && !seen.has(tok)) {
				seen.add(tok);
				out.push(tok);
			}
		}
	}
	return out;
}

function pickLocationArray(
	locationsObj: Readonly<Record<string, unknown>> | null,
	nestedKey: string,
	noteObj: Readonly<Record<string, unknown>>,
	flatKey: string,
): readonly unknown[] {
	if (Array.isArray(locationsObj?.[nestedKey])) {
		return locationsObj[nestedKey] as readonly unknown[];
	}
	return Array.isArray(noteObj[flatKey]) ? (noteObj[flatKey] as readonly unknown[]) : [];
}

/**
 * Merges all safe enumerable entries from a plain key-value record (such as `note.properties`
 * or `(note.properties | pick: ...)`) onto `nextFrontmatter` using last-executed-wins replacement.
 */
export function mergeRecordIntoFrontmatter(
	nextFrontmatter: Record<string, unknown>,
	clonedContainers: Set<Record<string, unknown>>,
	recordSource: Readonly<Record<string, unknown>>,
): void {
	for (const key of Object.keys(recordSource)) {
		if (
			FORBIDDEN_KEYS.has(key) ||
			key.startsWith('@') ||
			key.trim().toLowerCase() === INTERNAL_RHIZOME_LOWER
		) {
			continue;
		}
		const serialized = serializeFrontmatterValue(recordSource[key]);
		overwriteDeepTargetValue(nextFrontmatter, clonedContainers, [key], serialized);
	}
}

/**
 * Copies strictly `source === 'frontmatter'` metadata (`aliases`, `tags`, `cssclasses`, and
 * classifier-reconstructed user properties, excluding `◊Rhizome`) from a `NormalizedDocument`.
 */
export function mergeFrontmatterOnlyFromDocument(
	nextFrontmatter: Record<string, unknown>,
	clonedContainers: Set<Record<string, unknown>>,
	doc: NormalizedDocument,
	propertyTypes?: Readonly<PropertyTypeRegistry>,
): void {
	const fmAliases: string[] = [];
	const seenAliases = new Set<string>();
	for (let i = 0; i + 2 < doc.aliasLocationTuples.length; i += 3) {
		const alias = doc.aliasLocationTuples[i]!;
		if (doc.aliasLocationTuples[i + 1] === 'frontmatter' && alias && !seenAliases.has(alias)) {
			seenAliases.add(alias);
			fmAliases.push(alias);
		}
	}
	if (fmAliases.length > 0) {
		overwriteDeepTargetValue(nextFrontmatter, clonedContainers, ['aliases'], fmAliases);
	}

	const fmTags: string[] = [];
	const seenTags = new Set<string>();
	for (let i = 0; i + 2 < doc.tagLocationTuples.length; i += 3) {
		if (doc.tagLocationTuples[i + 1] !== 'frontmatter') continue;
		const stripped = stripTagHash(doc.tagLocationTuples[i]!);
		if (stripped && !seenTags.has(stripped)) {
			seenTags.add(stripped);
			fmTags.push(stripped);
		}
	}
	if (fmTags.length > 0) {
		overwriteDeepTargetValue(nextFrontmatter, clonedContainers, ['tags'], fmTags);
	}

	if (doc.cssclasses.length > 0) {
		overwriteDeepTargetValue(
			nextFrontmatter,
			clonedContainers,
			['cssclasses'],
			[...doc.cssclasses],
		);
	}

	const fmProperties = Object.create(null) as Record<string, unknown>;
	const promotedKeys = new Set<string>();
	let hasProps = false;
	for (let i = 0; i < doc.propertyOccurrences.length; i++) {
		const occ = doc.propertyOccurrences[i]!;
		if (occ.source !== 'frontmatter' || isExcludedUserPropertyKey(occ.rawKey, occ.key)) {
			continue;
		}
		const yamlKey = formatFrontmatterClassifierKey(occ.rawKey, occ.contexts, propertyTypes);
		if (isExcludedUserPropertyKey(yamlKey)) continue;
		mergeKeyValue(fmProperties, promotedKeys, yamlKey, occ.rawValue);
		hasProps = true;
	}
	if (hasProps) {
		mergeRecordIntoFrontmatter(nextFrontmatter, clonedContainers, fmProperties);
	}
}

/**
 * Returns `true` when `obj` is a structural `VaultQueryMatch` / host note object not backed
 * by `matchDocRegistry` (e.g., `NULL_MATCH_PROTO` hosts or structural test fixtures).
 */
export function isStructuralNoteObject(obj: Readonly<Record<string, unknown>>): boolean {
	if (Object.getPrototypeOf(obj) === NULL_MATCH_PROTO) {
		return true;
	}
	return (
		isPlainRecord(obj.file) &&
		isPlainRecord(obj.properties) &&
		(Array.isArray(obj.tags) ||
			'locations' in obj ||
			'propertyLocations' in obj ||
			'tagLocations' in obj ||
			'aliasLocations' in obj)
	);
}

/**
 * Copies strictly `source === 'frontmatter'` metadata from a structural `VaultQueryMatch`
 * note object (`locations.*` / `*Locations` + `cssclasses`), falling back to filtered
 * `obj.properties` + `obj.cssclasses` only for minimal mock note stubs with zero provenance carriers.
 */
export function mergeFrontmatterOnlyFromStructuralNote(
	nextFrontmatter: Record<string, unknown>,
	clonedContainers: Set<Record<string, unknown>>,
	noteObj: Readonly<Record<string, unknown>>,
	propertyTypes?: Readonly<PropertyTypeRegistry>,
): void {
	const locationsObj =
		Object.prototype.hasOwnProperty.call(noteObj, 'locations') &&
		isPlainRecord(noteObj.locations)
			? noteObj.locations
			: null;
	const isEmptyNullHost =
		Object.getPrototypeOf(noteObj) === NULL_MATCH_PROTO && noteObj.file === null;
	const hasProvenanceCarriers =
		isEmptyNullHost ||
		locationsObj !== null ||
		Array.isArray(noteObj.propertyLocations) ||
		Array.isArray(noteObj.tagLocations) ||
		Array.isArray(noteObj.aliasLocations);
	const fmCssclasses = extractDeduplicatedCssclasses(noteObj.cssclasses);

	if (!hasProvenanceCarriers) {
		if (fmCssclasses.length > 0) {
			overwriteDeepTargetValue(
				nextFrontmatter,
				clonedContainers,
				['cssclasses'],
				fmCssclasses,
			);
		}
		if (isPlainRecord(noteObj.properties)) {
			for (const key of Object.keys(noteObj.properties)) {
				if (isExcludedUserPropertyKey(key)) continue;
				const serialized = serializeFrontmatterValue(noteObj.properties[key]);
				overwriteDeepTargetValue(nextFrontmatter, clonedContainers, [key], serialized);
			}
		}
		return;
	}

	const fmAliases: string[] = [];
	const seenAliases = new Set<string>();
	for (const entry of pickLocationArray(locationsObj, 'aliases', noteObj, 'aliasLocations')) {
		if (!isPlainRecord(entry) || entry.source !== 'frontmatter') continue;
		if (typeof entry.alias === 'string' && entry.alias && !seenAliases.has(entry.alias)) {
			seenAliases.add(entry.alias);
			fmAliases.push(entry.alias);
		}
	}
	if (fmAliases.length > 0) {
		overwriteDeepTargetValue(nextFrontmatter, clonedContainers, ['aliases'], fmAliases);
	}

	const fmTags: string[] = [];
	const seenTags = new Set<string>();
	for (const entry of pickLocationArray(locationsObj, 'tags', noteObj, 'tagLocations')) {
		if (
			!isPlainRecord(entry) ||
			entry.source !== 'frontmatter' ||
			typeof entry.tag !== 'string'
		) {
			continue;
		}
		const stripped = stripTagHash(entry.tag);
		if (stripped && !seenTags.has(stripped)) {
			seenTags.add(stripped);
			fmTags.push(stripped);
		}
	}
	if (fmTags.length > 0) {
		overwriteDeepTargetValue(nextFrontmatter, clonedContainers, ['tags'], fmTags);
	}

	if (fmCssclasses.length > 0) {
		overwriteDeepTargetValue(nextFrontmatter, clonedContainers, ['cssclasses'], fmCssclasses);
	}

	const fmProps = Object.create(null) as Record<string, unknown>;
	const promotedKeys = new Set<string>();
	let hasProps = false;
	for (const entry of pickLocationArray(
		locationsObj,
		'properties',
		noteObj,
		'propertyLocations',
	)) {
		if (!isPlainRecord(entry) || entry.source !== 'frontmatter') continue;
		const rawProp =
			typeof entry.property === 'string'
				? entry.property
				: typeof entry.rawKey === 'string'
					? entry.rawKey
					: typeof entry.key === 'string'
						? entry.key
						: '';
		if (isExcludedUserPropertyKey(rawProp)) continue;
		const rawContexts = Array.isArray(entry.contexts)
			? (entry.contexts as readonly unknown[]).filter(
					(c): c is string => typeof c === 'string' && c.length > 0,
				)
			: [];
		const yamlKey = formatFrontmatterClassifierKey(rawProp, rawContexts, propertyTypes);
		if (isExcludedUserPropertyKey(yamlKey)) continue;
		mergeKeyValue(
			fmProps,
			promotedKeys,
			yamlKey,
			'value' in entry ? entry.value : entry.rawValue,
		);
		hasProps = true;
	}
	if (hasProps) {
		mergeRecordIntoFrontmatter(nextFrontmatter, clonedContainers, fmProps);
	}
}
