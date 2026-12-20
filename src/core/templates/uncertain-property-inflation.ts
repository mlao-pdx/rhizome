import {
	getMatchDocument,
	getPropertiesObjectDocument,
	mergeKeyValue,
	type NormalizedDocument,
	type PropertyOccurrence,
	type UncertainSpec,
} from '@core/search';
import { type AnyUncertainDrop, inflateUncertainSpec, isUncertainSpec } from '@core/uncertain';
import type { Context } from 'liquidjs';
import { readContextTemporalMeta } from './temporal-drop';
import { isRawNormalizedDocument } from './types';

const inflatedMemoByContext = new WeakMap<
	Context,
	Map<string, WeakMap<UncertainSpec, AnyUncertainDrop>>
>();

function getOrCreateDocInflationMemo(
	ctx: Context,
	docSeedId: string,
): WeakMap<UncertainSpec, AnyUncertainDrop> {
	let byDoc = inflatedMemoByContext.get(ctx);
	if (!byDoc) {
		byDoc = new Map();
		inflatedMemoByContext.set(ctx, byDoc);
	}
	let memo = byDoc.get(docSeedId);
	if (!memo) {
		memo = new WeakMap();
		byDoc.set(docSeedId, memo);
	}
	return memo;
}

export function resolveOwnerDocPath(ownerObj: unknown): string {
	if (ownerObj && typeof ownerObj === 'object') {
		if (isRawNormalizedDocument(ownerObj)) return ownerObj.file.path;
		const matchDoc = getMatchDocument(ownerObj);
		if (matchDoc) return matchDoc.file.path;
		const propsDoc = getPropertiesObjectDocument(ownerObj);
		if (propsDoc) return propsDoc.file.path;
		const rec = ownerObj as Record<string, unknown>;
		if (typeof rec.origin === 'string') {
			const hashIdx = rec.origin.indexOf('#');
			return hashIdx >= 0 ? rec.origin.slice(0, hashIdx) : rec.origin;
		}
		if (rec.file && typeof rec.file === 'object') {
			const fp = (rec.file as Record<string, unknown>).path;
			if (typeof fp === 'string') return fp;
		}
	}
	return '';
}

function readContextLanguage(ctx: Context): string {
	const g = ctx.globals as Record<string, unknown> | undefined;
	const e = ctx.environments as Record<string, unknown> | undefined;
	const lang = e?.['@language'] ?? g?.['@language'];
	return typeof lang === 'string' && lang.length > 0 ? lang : 'en';
}

export function inflateSinglePropertySpec(
	ctx: Context,
	spec: UncertainSpec,
	docPath: string,
	lowerKey: string,
	occurrenceIndex: number,
): AnyUncertainDrop {
	const memoKey = `${docPath}\0${lowerKey}\0${String(occurrenceIndex)}`;
	const memo = getOrCreateDocInflationMemo(ctx, memoKey);
	const hit = memo.get(spec);
	if (hit !== undefined) return hit;

	const meta = readContextTemporalMeta(ctx);
	const language = readContextLanguage(ctx);
	const drop = inflateUncertainSpec(
		spec,
		{
			kind: 'prop',
			docPath,
			lowerPropertyKey: lowerKey,
			occurrenceIndex,
		},
		{
			timeZone: meta.timeZone,
			referenceTimeMs: meta.referenceTimeMs,
			language,
			label: lowerKey,
			docPath: docPath || null,
			propOrVar: lowerKey,
		},
	);
	memo.set(spec, drop);
	return drop;
}

function inflateRawValuePayload(
	ctx: Context,
	rawValue: unknown,
	docPath: string,
	lowerKey: string,
	baseOccurrenceIndex: number,
): unknown {
	if (isUncertainSpec(rawValue)) {
		return inflateSinglePropertySpec(ctx, rawValue, docPath, lowerKey, baseOccurrenceIndex);
	}
	if (Array.isArray(rawValue)) {
		let hasSpec = false;
		for (let i = 0; i < rawValue.length; i++) {
			if (isUncertainSpec(rawValue[i])) {
				hasSpec = true;
				break;
			}
		}
		if (!hasSpec) return rawValue;
		return (rawValue as readonly unknown[]).map((el, idx) =>
			isUncertainSpec(el)
				? inflateSinglePropertySpec(
						ctx,
						el,
						docPath,
						lowerKey,
						baseOccurrenceIndex * 1024 + idx,
					)
				: el,
		);
	}
	return rawValue;
}

/**
 * Merges matched `PropertyOccurrence` records and inflates any `UncertainSpec` entries
 * into memoized Uncertain Drops seeded by `("prop", docPath, lowerPropertyKey, occurrenceIndex)`.
 */
export function mergeAndInflateOccurrences(
	ctx: Context,
	matchedOccs: readonly PropertyOccurrence[],
	allDocOccs: readonly PropertyOccurrence[] | undefined,
	docPath: string,
): unknown {
	if (matchedOccs.length === 0) return null;

	let hasAnySpec = false;
	for (let i = 0; i < matchedOccs.length; i++) {
		const rv = matchedOccs[i]!.rawValue;
		if (isUncertainSpec(rv) || (Array.isArray(rv) && rv.some((el) => isUncertainSpec(el)))) {
			hasAnySpec = true;
			break;
		}
	}
	if (!hasAnySpec) {
		const holder = Object.create(null) as Record<string, unknown>;
		const promoted = new Set<string>();
		for (let i = 0; i < matchedOccs.length; i++) {
			mergeKeyValue(holder, promoted, 'v', matchedOccs[i]!.rawValue);
		}
		return 'v' in holder ? holder['v'] : null;
	}

	// Compute 0-based key-occurrence ordinal on the owning document (`occurrenceIndex` in spec §3.3 item 3).
	const keyOrdinalByOcc = new Map<PropertyOccurrence, number>();
	const sourceOccs = allDocOccs ?? matchedOccs;
	const keyCounters = new Map<string, number>();
	for (let i = 0; i < sourceOccs.length; i++) {
		const o = sourceOccs[i]!;
		const prev = keyCounters.get(o.key) ?? 0;
		keyOrdinalByOcc.set(o, prev);
		keyCounters.set(o.key, prev + 1);
	}

	const holder = Object.create(null) as Record<string, unknown>;
	const promoted = new Set<string>();
	for (let i = 0; i < matchedOccs.length; i++) {
		const occ = matchedOccs[i]!;
		const ord = keyOrdinalByOcc.get(occ) ?? i;
		const inflated = inflateRawValuePayload(ctx, occ.rawValue, docPath, occ.key, ord);
		mergeKeyValue(holder, promoted, 'v', inflated);
	}
	return 'v' in holder ? holder['v'] : null;
}

/**
 * Inflates an arbitrary property value (such as `note.locations.properties[i].value`) when it
 * contains one or more `UncertainSpec` instances.
 */
export function inflateStandaloneLocationValue(
	ctx: Context,
	ownerObj: unknown,
	value: unknown,
): unknown {
	if (
		!isUncertainSpec(value) &&
		(!Array.isArray(value) || !value.some((x) => isUncertainSpec(x)))
	) {
		return value;
	}
	const rec =
		ownerObj && typeof ownerObj === 'object' ? (ownerObj as Record<string, unknown>) : null;
	const rawProp = typeof rec?.property === 'string' ? rec.property.trim().toLowerCase() : 'value';
	const docPath = resolveOwnerDocPath(ownerObj);
	let ord = 0;
	if (docPath && rec) {
		const doc: NormalizedDocument | undefined = (rec && getMatchDocument(rec)) ?? undefined;
		if (doc) {
			ord = doc.propertyOccurrences.findIndex(
				(o) => o.origin === rec.origin && o.key === rawProp,
			);
			if (ord < 0) ord = 0;
		}
	}
	return inflateRawValuePayload(ctx, value, docPath, rawProp, ord);
}
