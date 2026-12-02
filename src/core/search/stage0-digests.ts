import { XxHash64Accumulator, type Digest64 } from '../hash/xxhash64';
import {
	buildPropertiesViews,
	FORBIDDEN_KEYS,
	isVacuousOccurrence,
	OMITTED_PROPERTY_VIEW_KEYS,
} from './property-coercion';
import { ensureStage1SpansRegistered, registerStage2LocationSpans } from './span-table';
import {
	EMPTY_FROZEN_ARRAY,
	EMPTY_FROZEN_RECORD,
	type NormalizedAliasLocation,
	type NormalizedBlock,
	type NormalizedDocument,
	type NormalizedFileInfo,
	type NormalizedHeading,
	type NormalizedLink,
	type NormalizedLocations,
	type NormalizedPropertyLocation,
	type NormalizedTagLocation,
	type NormalizedTask,
	type PropertyOccurrence,
	type PropertySource,
	type SanitizedScalar,
	type TagSource,
} from './types';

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

export function getPropertiesObjectOccurrences(
	propsObj: object,
): readonly PropertyOccurrence[] | undefined {
	if (propsObj === EMPTY_FROZEN_RECORD) {
		return EMPTY_FROZEN_ARRAY;
	}
	return occurrencesByPropertiesObject.get(propsObj);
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

// ============================================================================
// PRECOMPUTED STAGE-0 DIGESTS (`coreDigest` & `locationsDigest`)
// ============================================================================

const enum ScalarTag {
	Null = 1,
	False = 2,
	True = 3,
	Number = 4,
	String = 5,
	Array = 6,
}

function updateNullableString(acc: XxHash64Accumulator, value: string | null): void {
	if (value === null) {
		acc.updateU32(0);
	} else {
		acc.updateU32(1);
		acc.updateString(value);
	}
}

function updateStringList(acc: XxHash64Accumulator, list: readonly string[]): void {
	acc.updateU32(list.length);
	for (let i = 0; i < list.length; i++) {
		acc.updateString(list[i]!);
	}
}

function updateSanitizedScalar(acc: XxHash64Accumulator, value: SanitizedScalar): void {
	if (value === null) {
		acc.updateU32(ScalarTag.Null);
	} else if (typeof value === 'boolean') {
		acc.updateU32(value ? ScalarTag.True : ScalarTag.False);
	} else if (typeof value === 'number') {
		acc.updateU32(ScalarTag.Number);
		acc.updateNumber(value);
	} else {
		acc.updateU32(ScalarTag.String);
		acc.updateString(value);
	}
}

function updateRawOccurrenceValue(
	acc: XxHash64Accumulator,
	rawValue: SanitizedScalar | SanitizedScalar[],
): void {
	if (Array.isArray(rawValue)) {
		acc.updateU32(ScalarTag.Array);
		acc.updateU32(rawValue.length);
		for (let i = 0; i < rawValue.length; i++) {
			updateSanitizedScalar(acc, rawValue[i]!);
		}
	} else {
		updateSanitizedScalar(acc, rawValue);
	}
}

function updateLinks(acc: XxHash64Accumulator, links: readonly NormalizedLink[]): void {
	acc.updateU32(links.length);
	for (let i = 0; i < links.length; i++) {
		const link = links[i]!;
		acc.updateString(link.target);
		updateNullableString(acc, link.path);
		acc.updateString(link.subpath);
		updateNullableString(acc, link.label);
		acc.updateString(link.source);
		updateNullableString(acc, link.property);
		acc.updateString(link.origin);
	}
}

const coreAcc = new XxHash64Accumulator();
const locationsAcc = new XxHash64Accumulator();

export interface CoreDigestInput {
	readonly file: NormalizedFileInfo;
	readonly aliases: readonly string[];
	readonly tags: readonly string[];
	readonly cssclasses: readonly string[];
	readonly headings: readonly NormalizedHeading[];
	readonly links: readonly NormalizedLink[];
	readonly embeds: readonly NormalizedLink[];
	readonly blocks: readonly NormalizedBlock[];
	readonly tasks: readonly NormalizedTask[];
	readonly propertyOccurrences: readonly PropertyOccurrence[];
}

export interface CoreDigestResolvedInput {
	readonly file: NormalizedFileInfo;
	readonly aliases: readonly string[];
	readonly tags: readonly string[];
	readonly cssclasses: readonly string[];
	readonly headings: readonly NormalizedHeading[];
	readonly links: readonly NormalizedLink[];
	readonly embeds: readonly NormalizedLink[];
	readonly blocks: readonly NormalizedBlock[];
	readonly tasks: readonly NormalizedTask[];
	readonly properties: Readonly<Record<string, unknown>>;
}

export function computeCoreDigestFromResolvedProperties(input: CoreDigestResolvedInput): Digest64 {
	coreAcc.reset();

	const f = input.file;
	coreAcc.updateString(f.path ?? '');
	coreAcc.updateString(f.parent ?? '');
	coreAcc.updateString(f.name ?? '');
	coreAcc.updateString(f.basename ?? '');
	coreAcc.updateString(f.extension ?? '');
	coreAcc.updateString(f.created ?? '');
	coreAcc.updateString(f.modified ?? '');
	coreAcc.updateNumber(f.size ?? 0);

	updateStringList(coreAcc, input.aliases);
	updateStringList(coreAcc, input.tags);
	updateStringList(coreAcc, input.cssclasses);

	coreAcc.updateU32(input.headings.length);
	for (let i = 0; i < input.headings.length; i++) {
		const h = input.headings[i]!;
		coreAcc.updateString(h.text);
		coreAcc.updateU32(h.level);
		coreAcc.updateString(h.origin);
	}

	updateLinks(coreAcc, input.links);
	updateLinks(coreAcc, input.embeds);

	coreAcc.updateU32(input.blocks.length);
	for (let i = 0; i < input.blocks.length; i++) {
		const b = input.blocks[i]!;
		coreAcc.updateString(b.id);
		coreAcc.updateString(b.origin);
	}

	coreAcc.updateU32(input.tasks.length);
	for (let i = 0; i < input.tasks.length; i++) {
		const t = input.tasks[i]!;
		coreAcc.updateString(t.text);
		coreAcc.updateString(t.status);
		coreAcc.updateString(t.symbol);
		coreAcc.updateU32(t.done ? 1 : 0);
		coreAcc.updateString(t.priority);
		updateNullableString(coreAcc, t.due);
		updateNullableString(coreAcc, t.scheduled);
		updateNullableString(coreAcc, t.start);
		updateNullableString(coreAcc, t.created);
		updateNullableString(coreAcc, t.completed);
		updateNullableString(coreAcc, t.cancelled);
		updateNullableString(coreAcc, t.repeat);
		updateNullableString(coreAcc, t.id);
		updateStringList(coreAcc, t.dependsOn);
		updateStringList(coreAcc, t.tags);
		coreAcc.updateString(t.origin);
	}

	coreAcc.updateValue(input.properties);
	return coreAcc.digest();
}

export function computeCoreDigest(input: CoreDigestInput): Digest64 {
	const transientProps =
		input.propertyOccurrences.length === 0
			? EMPTY_FROZEN_RECORD
			: buildPropertiesViews(input.propertyOccurrences).properties;
	return computeCoreDigestFromResolvedProperties({
		file: input.file,
		aliases: input.aliases,
		tags: input.tags,
		cssclasses: input.cssclasses,
		headings: input.headings,
		links: input.links,
		embeds: input.embeds,
		blocks: input.blocks,
		tasks: input.tasks,
		properties: transientProps,
	});
}

export function computeLocationsDigest(
	aliasLocationTuples: readonly string[],
	tagLocationTuples: readonly string[],
	propertyOccurrences: readonly PropertyOccurrence[],
): Digest64 {
	locationsAcc.reset();
	updateStringList(locationsAcc, aliasLocationTuples);
	updateStringList(locationsAcc, tagLocationTuples);

	locationsAcc.updateU32(propertyOccurrences.length);
	for (let i = 0; i < propertyOccurrences.length; i++) {
		const occ = propertyOccurrences[i]!;
		locationsAcc.updateString(occ.rawKey);
		updateStringList(locationsAcc, occ.contexts);
		updateStringList(locationsAcc, occ.tags);
		updateRawOccurrenceValue(locationsAcc, occ.rawValue);
		locationsAcc.updateString(occ.source);
		locationsAcc.updateString(occ.origin);
	}

	return locationsAcc.digest();
}
