import {
	EMPTY_FROZEN_ARRAY,
	EMPTY_FROZEN_LOCATIONS,
	getMatchDocument,
	getOrBuildFrozenLocations,
	getSpanRef,
	spanEncloses,
	type NormalizedAliasLocation,
	type NormalizedLocations,
	type NormalizedPropertyLocation,
	type NormalizedTagLocation,
	type SpanRef,
} from '@core/search';
import type { Context, Liquid } from 'liquidjs';
import {
	getFilterContext,
	isPlainRecord,
	type LiquidFilterThis,
	overwriteDeepTargetValue,
	shallowClonePlainRecord,
	validateProjectionPositionalArgs,
} from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_PARSED_ARG_LIST,
	type EvaluatedArgList,
	markLazyFilter,
	markStructuredEagerFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprOuterSync } from './rhizome-context-scope';
import { unwrapLiquidValue } from './temporal-drop';
import { isRawNormalizedDocument, NULL_MATCH_PROTO } from './types';

registerFilterPass1Validator('locations', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| locations'", err);
	assertNoAsClauses(args, "'| locations'", err);
	assertAllowedNamedKeys(args, new Set(), "'| locations'", err);
	if (args.positional.length > 1) {
		throw err(
			"'| locations' accepts at most 1 optional kind argument ('\"tags\"', '\"aliases\"', or '\"properties\"').",
		);
	}
});

for (const spatialFilterName of ['inside', 'encloses'] as const) {
	registerFilterPass1Validator(spatialFilterName, (args, _name, err) => {
		const syntax = `| ${spatialFilterName}`;
		assertNoDirectionModifiers(args, `'${syntax}'`, err);
		assertAllowedNamedKeys(args, new Set(['direct']), `'${syntax}'`, err);
		for (const named of args.named) {
			if (named.targetPath !== null) {
				throw err(
					`Named option '${named.key}:' in '${syntax}' does not accept an 'as' alias.`,
				);
			}
		}
		if (args.positional.length !== 1) {
			const expected =
				spatialFilterName === 'inside'
					? "'<ContainersExpr> [as <Alias>, direct: true]'"
					: "'<ItemsExpr> [as <Alias>, direct: true]'";
			throw err(`'${syntax}' expects 1 positional argument: ${expected}.`);
		}
		if (args.positional[0]!.targetPath !== null) {
			validateProjectionPositionalArgs(args.positional, `'${syntax}'`, err);
		}
	});
}

type LocationsKind = 'tags' | 'aliases' | 'properties';

function parseLocationsKind(rawKindVal: unknown): LocationsKind | null {
	const u = unwrapLiquidValue(rawKindVal);
	if (u === undefined || u === null) {
		return null;
	}
	if (typeof u !== 'string') {
		throw new Error(
			`Invalid kind in '| locations': expected '"tags"', '"aliases"', or '"properties"'.`,
		);
	}
	const norm = u.trim().toLowerCase();
	if (norm === 'tags' || norm === 'aliases' || norm === 'properties') {
		return norm;
	}
	throw new Error(
		`Invalid kind '${u}' in '| locations': expected '"tags"', '"aliases"', or '"properties"'.`,
	);
}

function extractSingleNoteLocations(rawEl: unknown): NormalizedLocations | null {
	const u = unwrapLiquidValue(rawEl);
	if (u === null || u === undefined || typeof u !== 'object') {
		return null;
	}
	const doc = getMatchDocument(u);
	if (doc !== undefined) {
		return getOrBuildFrozenLocations(doc);
	}
	if (isRawNormalizedDocument(u)) {
		return getOrBuildFrozenLocations(u);
	}
	if (Object.getPrototypeOf(u) === NULL_MATCH_PROTO) {
		return EMPTY_FROZEN_LOCATIONS;
	}
	if (
		isPlainRecord(u) &&
		Object.prototype.hasOwnProperty.call(u, 'locations') &&
		isPlainRecord(u.locations)
	) {
		const locObj = u.locations;
		return {
			aliases: Array.isArray(locObj.aliases)
				? (locObj.aliases as readonly NormalizedAliasLocation[])
				: EMPTY_FROZEN_ARRAY,
			tags: Array.isArray(locObj.tags)
				? (locObj.tags as readonly NormalizedTagLocation[])
				: EMPTY_FROZEN_ARRAY,
			properties: Array.isArray(locObj.properties)
				? (locObj.properties as readonly NormalizedPropertyLocation[])
				: EMPTY_FROZEN_ARRAY,
		};
	}
	return null;
}

/**
 * `locations [: "tags" | "aliases" | "properties"]` Stage-2 provenance filter.
 */
export const locationsFilter = markStructuredEagerFilter(function locationsFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList,
): unknown {
	checkFilterRenderLimit(this);
	const kind = args.positional.length > 0 ? parseLocationsKind(args.positional[0]) : null;
	const u = unwrapLiquidValue(value);

	if (Array.isArray(u)) {
		if (kind !== null) {
			const out: unknown[] = [];
			for (let i = 0; i < u.length; i++) {
				if (i % FILTER_LIMIT_CHECK_STRIDE === 0) {
					checkFilterRenderLimit(this);
				}
				const locs = extractSingleNoteLocations(u[i]);
				if (locs === null) continue;
				const slice = locs[kind];
				for (let j = 0; j < slice.length; j++) {
					out.push(slice[j]);
				}
			}
			return out;
		}

		const aliases: NormalizedAliasLocation[] = [];
		const tags: NormalizedTagLocation[] = [];
		const properties: NormalizedPropertyLocation[] = [];
		for (let i = 0; i < u.length; i++) {
			if (i % FILTER_LIMIT_CHECK_STRIDE === 0) {
				checkFilterRenderLimit(this);
			}
			const locs = extractSingleNoteLocations(u[i]);
			if (locs === null) continue;
			for (let j = 0; j < locs.aliases.length; j++) aliases.push(locs.aliases[j]!);
			for (let j = 0; j < locs.tags.length; j++) tags.push(locs.tags[j]!);
			for (let j = 0; j < locs.properties.length; j++) properties.push(locs.properties[j]!);
		}
		if (aliases.length === 0 && tags.length === 0 && properties.length === 0) {
			return EMPTY_FROZEN_LOCATIONS;
		}
		return Object.freeze({
			aliases: aliases.length === 0 ? EMPTY_FROZEN_ARRAY : Object.freeze(aliases),
			tags: tags.length === 0 ? EMPTY_FROZEN_ARRAY : Object.freeze(tags),
			properties: properties.length === 0 ? EMPTY_FROZEN_ARRAY : Object.freeze(properties),
		});
	}

	const locs = extractSingleNoteLocations(u) ?? EMPTY_FROZEN_LOCATIONS;
	return kind !== null ? locs[kind] : locs;
});

interface IndexedSpatialEntry {
	readonly obj: object;
	readonly span: SpanRef;
	readonly width: number;
	readonly orderIndex: number;
}

function collectFlattenedObjects(rawVal: unknown, out: unknown[]): void {
	const u = unwrapLiquidValue(rawVal);
	if (u === null || u === undefined) return;
	if (Array.isArray(u)) {
		for (let i = 0; i < u.length; i++) {
			collectFlattenedObjects(u[i], out);
		}
		return;
	}
	out.push(u);
}

function buildSpatialIndexByFile(
	candidates: readonly unknown[],
): Map<string, IndexedSpatialEntry[]> {
	const byFile = new Map<string, IndexedSpatialEntry[]>();
	for (let i = 0; i < candidates.length; i++) {
		const c = unwrapLiquidValue(candidates[i]);
		if (c === null || typeof c !== 'object') continue;
		const span = getSpanRef(c);
		if (span === undefined) continue;
		const entry: IndexedSpatialEntry = {
			obj: c,
			span,
			width: span.end - span.start,
			orderIndex: i,
		};
		let bucket = byFile.get(span.filePath);
		if (bucket === undefined) {
			bucket = [];
			byFile.set(span.filePath, bucket);
		}
		bucket.push(entry);
	}
	return byFile;
}

function isBetterContainer(a: IndexedSpatialEntry, b: IndexedSpatialEntry): boolean {
	if (a.width !== b.width) return a.width < b.width;
	if (a.span.start !== b.span.start) return a.span.start > b.span.start;
	return a.orderIndex < b.orderIndex;
}

function findNearestEnclosingEntry(
	itemObj: object,
	itemSpan: SpanRef,
	sameFileContainers: readonly IndexedSpatialEntry[] | undefined,
): IndexedSpatialEntry | null {
	if (sameFileContainers === undefined || sameFileContainers.length === 0) {
		return null;
	}
	let best: IndexedSpatialEntry | null = null;
	for (let i = 0; i < sameFileContainers.length; i++) {
		const cand = sameFileContainers[i]!;
		if (cand.obj === itemObj) continue;
		if (!spanEncloses(cand.span, itemSpan)) continue;
		if (best === null || isBetterContainer(cand, best)) {
			best = cand;
		}
	}
	return best;
}

function hasAnyEnclosingEntry(
	itemObj: object,
	itemSpan: SpanRef,
	sameFileContainers: readonly IndexedSpatialEntry[] | undefined,
): boolean {
	if (sameFileContainers === undefined || sameFileContainers.length === 0) {
		return false;
	}
	for (let i = 0; i < sameFileContainers.length; i++) {
		const cand = sameFileContainers[i]!;
		if (cand.obj !== itemObj && spanEncloses(cand.span, itemSpan)) {
			return true;
		}
	}
	return false;
}

function hasAnyEnclosedItem(
	containerObj: unknown,
	containerSpan: SpanRef,
	candidateItems: readonly IndexedSpatialEntry[],
): boolean {
	for (let i = 0; i < candidateItems.length; i++) {
		const itemEntry = candidateItems[i]!;
		if (itemEntry.obj !== containerObj && spanEncloses(containerSpan, itemEntry.span)) {
			return true;
		}
	}
	return false;
}

function attachTargetValueToRecord(
	rawRecord: unknown,
	targetSegments: readonly string[],
	attachedValue: unknown,
): unknown {
	const u = unwrapLiquidValue(rawRecord);
	if (!isPlainRecord(u)) {
		return u;
	}
	const clone = shallowClonePlainRecord(u);
	const clonedContainers = new Set<Record<string, unknown>>([clone]);
	overwriteDeepTargetValue(clone, clonedContainers, targetSegments, attachedValue);
	return clone;
}

/**
 * `inside: <ContainersExpr> [as <Alias>, direct: true]` spatial containment filter.
 */
export function insideFilter(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown {
	const ctx = getFilterContext(this);
	const pos0 = args.positional[0];
	if (pos0 === undefined) {
		return input;
	}

	const directNamed = args.named.find((n) => n.key === 'direct');
	const isDirect =
		directNamed !== undefined &&
		unwrapLiquidValue(evalExprOuterSync(directNamed.expr, ctx)) === true;

	const rawContainers = evalExprOuterSync(pos0.expr, ctx);
	const flatContainers: unknown[] = [];
	collectFlattenedObjects(rawContainers, flatContainers);
	const containersByFile = buildSpatialIndexByFile(flatContainers);
	const targetSegments = pos0.targetPath?.segments ?? null;

	const u = unwrapLiquidValue(input);
	if (Array.isArray(u)) {
		const inputPeersByFile =
			targetSegments === null && isDirect ? buildSpatialIndexByFile(u) : null;

		const hasDirectEnclosing = (itemObj: object, itemSpan: SpanRef): boolean => {
			const cands = containersByFile.get(itemSpan.filePath);
			if (cands === undefined || cands.length === 0) return false;
			const peers = inputPeersByFile?.get(itemSpan.filePath);
			if (!isDirect || peers === undefined) {
				return hasAnyEnclosingEntry(itemObj, itemSpan, cands);
			}
			// Precompute the narrowest enclosing peer once per item to avoid O(C * P) rescans in nested Markdown trees
			const nearestPeer = findNearestEnclosingEntry(itemObj, itemSpan, peers);
			for (let cIdx = 0; cIdx < cands.length; cIdx++) {
				const cand = cands[cIdx]!;
				if (cand.obj === itemObj || !spanEncloses(cand.span, itemSpan)) continue;
				if (nearestPeer === null) return true;
				if (
					nearestPeer.obj !== cand.obj &&
					nearestPeer.width < cand.width &&
					spanEncloses(cand.span, nearestPeer.span)
				) {
					continue;
				}
				let blockedByPeer = false;
				if (nearestPeer.obj === cand.obj || !spanEncloses(cand.span, nearestPeer.span)) {
					for (let pIdx = 0; pIdx < peers.length; pIdx++) {
						const peer = peers[pIdx]!;
						if (peer.obj === cand.obj || peer.obj === itemObj) continue;
						if (
							peer.width < cand.width &&
							spanEncloses(cand.span, peer.span) &&
							spanEncloses(peer.span, itemSpan)
						) {
							blockedByPeer = true;
							break;
						}
					}
				}
				if (!blockedByPeer) return true;
			}
			return false;
		};

		const out: unknown[] = [];
		const uList = u as readonly unknown[];
		for (let i = 0; i < uList.length; i++) {
			if (i % FILTER_LIMIT_CHECK_STRIDE === 0) {
				checkFilterRenderLimit(this);
			}
			const item = unwrapLiquidValue(uList[i]);
			const itemObj = item !== null && typeof item === 'object' ? item : null;
			const itemSpan = itemObj !== null ? getSpanRef(itemObj) : undefined;

			if (targetSegments !== null) {
				const nearest =
					itemObj !== null && itemSpan !== undefined
						? findNearestEnclosingEntry(
								itemObj,
								itemSpan,
								containersByFile.get(itemSpan.filePath),
							)
						: null;
				out.push(attachTargetValueToRecord(item, targetSegments, nearest?.obj ?? null));
			} else if (
				itemObj !== null &&
				itemSpan !== undefined &&
				hasDirectEnclosing(itemObj, itemSpan)
			) {
				out.push(item);
			}
		}
		return out;
	}

	checkFilterRenderLimit(this);
	if (u === null || u === undefined) {
		return targetSegments !== null ? null : false;
	}
	const itemSpan = typeof u === 'object' ? getSpanRef(u) : undefined;
	if (targetSegments !== null) {
		const nearest =
			itemSpan !== undefined
				? findNearestEnclosingEntry(u, itemSpan, containersByFile.get(itemSpan.filePath))
				: null;
		return attachTargetValueToRecord(u, targetSegments, nearest?.obj ?? null);
	}
	if (itemSpan === undefined) {
		return false;
	}
	return hasAnyEnclosingEntry(u, itemSpan, containersByFile.get(itemSpan.filePath));
}

/**
 * `encloses: <ItemsExpr> [as <Alias>, direct: true]` spatial containment filter.
 */
export function enclosesFilter(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown {
	const ctx = getFilterContext(this);
	const pos0 = args.positional[0];
	if (pos0 === undefined) {
		return input;
	}

	const directNamed = args.named.find((n) => n.key === 'direct');
	const isDirect =
		directNamed !== undefined &&
		unwrapLiquidValue(evalExprOuterSync(directNamed.expr, ctx)) === true;

	const rawItems = evalExprOuterSync(pos0.expr, ctx);
	const flatItems: unknown[] = [];
	collectFlattenedObjects(rawItems, flatItems);
	const itemsByFile = buildSpatialIndexByFile(flatItems);
	const targetSegments = pos0.targetPath?.segments ?? null;

	const u = unwrapLiquidValue(input);
	if (Array.isArray(u)) {
		let directBuckets: Map<number, object[]> | null = null;
		if (isDirect) {
			const containersByFile = buildSpatialIndexByFile(u);
			directBuckets = new Map<number, object[]>();
			for (const [filePath, fileItems] of itemsByFile) {
				const sameFileContainers = containersByFile.get(filePath);
				if (sameFileContainers === undefined || sameFileContainers.length === 0) continue;
				for (let j = 0; j < fileItems.length; j++) {
					const itemEntry = fileItems[j]!;
					const nearest = findNearestEnclosingEntry(
						itemEntry.obj,
						itemEntry.span,
						sameFileContainers,
					);
					if (nearest !== null) {
						let bucket = directBuckets.get(nearest.orderIndex);
						if (bucket === undefined) {
							bucket = [];
							directBuckets.set(nearest.orderIndex, bucket);
						}
						bucket.push(itemEntry.obj);
					}
				}
			}
		}

		const out: unknown[] = [];
		for (let cIdx = 0; cIdx < u.length; cIdx++) {
			if (cIdx % FILTER_LIMIT_CHECK_STRIDE === 0) {
				checkFilterRenderLimit(this);
			}
			const container = unwrapLiquidValue(u[cIdx]);
			const cSpan =
				container !== null && typeof container === 'object'
					? getSpanRef(container)
					: undefined;

			if (cSpan === undefined) {
				if (targetSegments !== null) {
					out.push(attachTargetValueToRecord(container, targetSegments, []));
				}
				continue;
			}

			if (directBuckets !== null) {
				const directMatched = directBuckets.get(cIdx) ?? [];
				if (targetSegments !== null) {
					out.push(attachTargetValueToRecord(container, targetSegments, directMatched));
				} else if (directMatched.length > 0) {
					out.push(container);
				}
				continue;
			}

			const candidateItems = itemsByFile.get(cSpan.filePath);
			if (targetSegments !== null) {
				const matched: object[] = [];
				if (candidateItems !== undefined) {
					for (let j = 0; j < candidateItems.length; j++) {
						const itemEntry = candidateItems[j]!;
						if (itemEntry.obj === container) continue;
						if (spanEncloses(cSpan, itemEntry.span)) {
							matched.push(itemEntry.obj);
						}
					}
				}
				out.push(attachTargetValueToRecord(container, targetSegments, matched));
			} else if (
				candidateItems !== undefined &&
				hasAnyEnclosedItem(container, cSpan, candidateItems)
			) {
				out.push(container);
			}
		}
		return out;
	}

	checkFilterRenderLimit(this);
	if (u === null || u === undefined) {
		return targetSegments !== null ? null : false;
	}
	const cSpan = typeof u === 'object' ? getSpanRef(u) : undefined;
	if (cSpan === undefined) {
		return targetSegments !== null ? attachTargetValueToRecord(u, targetSegments, []) : false;
	}

	const candidateItems = itemsByFile.get(cSpan.filePath);
	if (targetSegments !== null) {
		const matched: object[] = [];
		if (candidateItems !== undefined) {
			for (let j = 0; j < candidateItems.length; j++) {
				const itemEntry = candidateItems[j]!;
				if (itemEntry.obj === u) continue;
				if (spanEncloses(cSpan, itemEntry.span)) {
					matched.push(itemEntry.obj);
				}
			}
		}
		return attachTargetValueToRecord(u, targetSegments, matched);
	}

	return candidateItems !== undefined && hasAnyEnclosedItem(u, cSpan, candidateItems);
}

/**
 * Registers Stage-2 `| locations` and spatial containment filters (`| inside`, `| encloses`) on `liquid`.
 */
export function registerSpatialLiquidFilters(liquid: Liquid): void {
	const bindLazy = (
		fn: (this: LiquidFilterThis, input: unknown, args: ParsedArgList) => unknown,
	) =>
		markLazyFilter(function (
			this: { context: Context; liquid: Liquid },
			input: unknown,
			args: ParsedArgList,
		) {
			return fn.call(this, input, args);
		});

	liquid.registerFilter('locations', locationsFilter);
	liquid.registerFilter('inside', bindLazy(insideFilter));
	liquid.registerFilter('encloses', bindLazy(enclosesFilter));
}
