import {
	buildPropertiesViews,
	FORBIDDEN_KEYS,
	isVacuousOccurrence,
	OMITTED_PROPERTY_VIEW_KEYS,
} from './property-coercion';
import { ensureStage1SpansRegistered, registerStage2LocationSpans } from './span-table';
import {
	computeCoreDigest,
	computeCoreDigestFromResolvedProperties,
	computeLocationsDigest,
	type CoreDigestInput,
	type CoreDigestResolvedInput,
} from './stage0-digest-hashers';
import {
	EMPTY_FROZEN_ARRAY,
	EMPTY_FROZEN_RECORD,
	type NormalizedAliasLocation,
	type NormalizedDocument,
	type NormalizedLocations,
	type NormalizedPropertyLocation,
	type NormalizedTagLocation,
	type PropertyOccurrence,
	type PropertySource,
	type SanitizedScalar,
	type TagSource,
} from './types';

export {
	computeCoreDigest,
	computeCoreDigestFromResolvedProperties,
	computeLocationsDigest,
	type CoreDigestInput,
	type CoreDigestResolvedInput,
};

export const EMPTY_FROZEN_LOCATIONS: NormalizedLocations = Object.freeze({
	aliases: EMPTY_FROZEN_ARRAY,
	tags: EMPTY_FROZEN_ARRAY,
	properties: EMPTY_FROZEN_ARRAY,
});

interface SharedPropertiesMemoSlot {
	value: Readonly<Record<string, unknown>> | undefined;
}

const propertiesMemoByOccurrences = new WeakMap<
	readonly PropertyOccurrence[],
	SharedPropertiesMemoSlot
>();

const locationsMemoByDoc = new WeakMap<NormalizedDocument, NormalizedLocations>();
const matchDocRegistry = new WeakMap<object, NormalizedDocument>();

const occurrencesByPropertiesObject = new WeakMap<object, readonly PropertyOccurrence[]>();
const docByPropertiesObject = new WeakMap<object, NormalizedDocument>();

export function getPropertiesObjectOccurrences(
	propsObj: object,
): readonly PropertyOccurrence[] | undefined {
	if (propsObj === EMPTY_FROZEN_RECORD) {
		return EMPTY_FROZEN_ARRAY;
	}
	return occurrencesByPropertiesObject.get(propsObj);
}

export function getPropertiesObjectDocument(propsObj: object): NormalizedDocument | undefined {
	return docByPropertiesObject.get(propsObj);
}

function getOrCreatePropertiesMemoSlot(
	occs: readonly PropertyOccurrence[],
): SharedPropertiesMemoSlot {
	let slot = propertiesMemoByOccurrences.get(occs);
	if (slot === undefined) {
		slot = { value: undefined };
		propertiesMemoByOccurrences.set(occs, slot);
	}
	return slot;
}

/**
 * Stage-1 memoized builder for `match.properties` (deeply frozen null-prototype record).
 * Returns `EMPTY_FROZEN_RECORD` with zero allocation when no user properties exist.
 */
export function getOrBuildFrozenProperties(
	doc: NormalizedDocument,
): Readonly<Record<string, unknown>> {
	const occs = doc.propertyOccurrences;
	if (occs.length === 0) {
		return EMPTY_FROZEN_RECORD;
	}
	const slot = getOrCreatePropertiesMemoSlot(occs);
	if (slot.value !== undefined) {
		if (slot.value !== EMPTY_FROZEN_RECORD) {
			docByPropertiesObject.set(slot.value, doc);
		}
		return slot.value;
	}
	const { propertyKeys, properties } = buildPropertiesViews(occs);
	if (propertyKeys.length === 0) {
		slot.value = EMPTY_FROZEN_RECORD;
		return EMPTY_FROZEN_RECORD;
	}
	for (const key of propertyKeys) {
		const val = properties[key];
		if (Array.isArray(val)) {
			Object.freeze(val);
		}
	}
	const frozen = Object.freeze(properties);
	occurrencesByPropertiesObject.set(frozen, occs);
	docByPropertiesObject.set(frozen, doc);
	slot.value = frozen;
	return frozen;
}

export function forwardPropertiesMemo(
	prevOccurrences: readonly PropertyOccurrence[],
	nextOccurrences: readonly PropertyOccurrence[],
): void {
	if (prevOccurrences === nextOccurrences || prevOccurrences.length === 0) return;
	const sharedSlot = getOrCreatePropertiesMemoSlot(prevOccurrences);
	if (sharedSlot.value !== undefined && sharedSlot.value !== EMPTY_FROZEN_RECORD) {
		occurrencesByPropertiesObject.set(sharedSlot.value, nextOccurrences);
	}
	propertiesMemoByOccurrences.set(nextOccurrences, sharedSlot);
}

/**
 * Stage-2 on-demand builder for `note.locations` (`{ aliases, tags, properties }`).
 * Registers all materialized provenance items in `spanRegistry` on first build.
 */
export function getOrBuildFrozenLocations(doc: NormalizedDocument): NormalizedLocations {
	const cached = locationsMemoByDoc.get(doc);
	if (cached !== undefined) {
		return cached;
	}

	const aliasTuples = doc.aliasLocationTuples;
	const tagTuples = doc.tagLocationTuples;
	const occs = doc.propertyOccurrences;

	if (aliasTuples.length === 0 && tagTuples.length === 0 && occs.length === 0) {
		locationsMemoByDoc.set(doc, EMPTY_FROZEN_LOCATIONS);
		return EMPTY_FROZEN_LOCATIONS;
	}

	let aliases: readonly NormalizedAliasLocation[] = EMPTY_FROZEN_ARRAY;
	if (aliasTuples.length >= 3) {
		const list: NormalizedAliasLocation[] = [];
		for (let i = 0; i + 2 < aliasTuples.length; i += 3) {
			list.push(
				Object.freeze({
					alias: aliasTuples[i]!,
					source: aliasTuples[i + 1]! as PropertySource,
					origin: aliasTuples[i + 2]!,
				}),
			);
		}
		aliases = Object.freeze(list);
	}

	let tags: readonly NormalizedTagLocation[] = EMPTY_FROZEN_ARRAY;
	if (tagTuples.length >= 3) {
		const list: NormalizedTagLocation[] = [];
		for (let i = 0; i + 2 < tagTuples.length; i += 3) {
			list.push(
				Object.freeze({
					tag: tagTuples[i]!,
					source: tagTuples[i + 1]! as TagSource,
					origin: tagTuples[i + 2]!,
				}),
			);
		}
		tags = Object.freeze(list);
	}

	let properties: readonly NormalizedPropertyLocation[] = EMPTY_FROZEN_ARRAY;
	const propOccIndices: number[] = [];
	if (occs.length > 0) {
		const list: NormalizedPropertyLocation[] = [];
		for (let i = 0; i < occs.length; i++) {
			const occ = occs[i]!;
			const lowerKey = occ.key.trim().toLowerCase();
			if (OMITTED_PROPERTY_VIEW_KEYS.has(lowerKey) || FORBIDDEN_KEYS.has(lowerKey)) continue;
			const propKey = occ.rawKey.trim();
			if (propKey === '' || FORBIDDEN_KEYS.has(propKey)) continue;

			const locValue: SanitizedScalar | SanitizedScalar[] = Array.isArray(occ.rawValue)
				? (Object.freeze([...occ.rawValue]) as unknown as SanitizedScalar[])
				: isVacuousOccurrence(occ.rawValue)
					? null
					: occ.rawValue;
			list.push(
				Object.freeze({
					property: propKey,
					contexts: occ.contexts,
					tags: occ.tags,
					value: locValue,
					source: occ.source,
					origin: occ.origin,
				}),
			);
			propOccIndices.push(i);
		}
		if (list.length > 0) {
			properties = Object.freeze(list);
		}
	}

	if (
		aliases === EMPTY_FROZEN_ARRAY &&
		tags === EMPTY_FROZEN_ARRAY &&
		properties === EMPTY_FROZEN_ARRAY
	) {
		locationsMemoByDoc.set(doc, EMPTY_FROZEN_LOCATIONS);
		return EMPTY_FROZEN_LOCATIONS;
	}

	const locations: NormalizedLocations = Object.freeze({ aliases, tags, properties });
	registerStage2LocationSpans(doc, locations, propOccIndices);
	locationsMemoByDoc.set(doc, locations);
	return locations;
}

export function registerMatchDocument(target: object, doc: NormalizedDocument): void {
	matchDocRegistry.set(target, doc);
	ensureStage1SpansRegistered(doc);
}

export function getMatchDocument(target: object): NormalizedDocument | undefined {
	return matchDocRegistry.get(target);
}

export function forwardMatchDocument(source: object, clone: object): void {
	const doc = matchDocRegistry.get(source);
	if (doc !== undefined) {
		matchDocRegistry.set(clone, doc);
	}
}
