import { XxHash64Accumulator, type Digest64 } from '../hash/xxhash64';
import type { NormalizedDocument, NormalizedLocations, ObsidianPosInput } from './types';

/** Sentinel stored in `Uint32Array` for items without a body UTF-16 span (e.g. frontmatter). */
export const NO_SPAN_OFFSET = 0xffffffff;

const EMPTY_SPAN_ARRAY = new Uint32Array(0);

/**
 * Spatial coordinates of a positioned intra-note item or container.
 * Half-open UTF-16 interval `[start, end)` within `filePath`.
 */
export interface SpanRef {
	readonly filePath: string;
	readonly start: number;
	readonly end: number;
}

const documentSpanTableMap = new WeakMap<NormalizedDocument, Uint32Array>();
const stage1RegisteredDocs = new WeakSet<NormalizedDocument>();
const spanRegistry = new WeakMap<object, SpanRef>();

export function extractValidSpan(
	pos: ObsidianPosInput | null | undefined,
	endOverride?: number,
): readonly [number, number] | null {
	const start = pos?.start?.offset;
	const rawEnd = endOverride ?? pos?.end?.offset;
	if (
		typeof start !== 'number' ||
		!Number.isSafeInteger(start) ||
		start < 0 ||
		start >= NO_SPAN_OFFSET ||
		typeof rawEnd !== 'number' ||
		!Number.isSafeInteger(rawEnd) ||
		rawEnd < start
	) {
		return null;
	}
	const clampedEnd = rawEnd >= NO_SPAN_OFFSET ? NO_SPAN_OFFSET - 1 : rawEnd;
	return [start, clampedEnd];
}

export function packSpanPairs(pairs: ReadonlyArray<readonly [number, number] | null>): Uint32Array {
	let hasAnyValid = false;
	for (let i = 0; i < pairs.length; i++) {
		if (pairs[i] !== null) {
			hasAnyValid = true;
			break;
		}
	}
	if (!hasAnyValid) {
		return EMPTY_SPAN_ARRAY;
	}
	const out = new Uint32Array(pairs.length * 2);
	for (let i = 0; i < pairs.length; i++) {
		const pair = pairs[i];
		if (pair === null || pair === undefined) {
			out[i * 2] = NO_SPAN_OFFSET;
			out[i * 2 + 1] = NO_SPAN_OFFSET;
		} else {
			out[i * 2] = pair[0];
			out[i * 2 + 1] = pair[1];
		}
	}
	return out;
}

export function setDocumentSpanTable(doc: NormalizedDocument, table: Uint32Array): void {
	if (table.length > 0) {
		documentSpanTableMap.set(doc, table);
	}
}

export function getDocumentSpanTable(doc: NormalizedDocument): Uint32Array {
	return documentSpanTableMap.get(doc) ?? EMPTY_SPAN_ARRAY;
}

export function forwardDocumentSpanTable(
	prevDoc: NormalizedDocument,
	nextDoc: NormalizedDocument,
): void {
	const table = documentSpanTableMap.get(prevDoc);
	if (table !== undefined && table.length > 0) {
		documentSpanTableMap.set(nextDoc, table);
	}
}

/**
 * Registers Stage-1 positioned items (`headings`, `blocks`, `tasks`, `links`, `embeds`)
 * for `doc` into `spanRegistry` idempotently.
 */
export function ensureStage1SpansRegistered(doc: NormalizedDocument): void {
	if (stage1RegisteredDocs.has(doc)) return;
	stage1RegisteredDocs.add(doc);

	const table = documentSpanTableMap.get(doc);
	if (table === undefined || table.length === 0) return;

	const filePath = doc.file.path;
	let cursor = 0;

	const registerSlice = (items: readonly object[]): void => {
		for (let i = 0; i < items.length; i++) {
			const start = table[cursor * 2] ?? NO_SPAN_OFFSET;
			const end = table[cursor * 2 + 1] ?? NO_SPAN_OFFSET;
			cursor++;
			if (start !== NO_SPAN_OFFSET && end !== NO_SPAN_OFFSET) {
				const item = items[i]!;
				if (!spanRegistry.has(item)) {
					spanRegistry.set(item, Object.freeze({ filePath, start, end }));
				}
			}
		}
	};

	registerSlice(doc.headings);
	registerSlice(doc.blocks);
	registerSlice(doc.tasks);
	registerSlice(doc.links);
	registerSlice(doc.embeds);
}

/**
 * Registers Stage-2 provenance items (`locations.aliases`, `locations.tags`,
 * `locations.properties`) into `spanRegistry` using `doc`'s packed `spanTable`.
 *
 * Note: `doc.propertyOccurrences` may contain omitted system-scope occurrences
 * (none today since tags/aliases/cssclasses/◊rhizome are skipped before pushing
 * to `propertyOccurrences`, kept aligned via `propertyOccurrenceIndices`).
 */
export function registerStage2LocationSpans(
	doc: NormalizedDocument,
	locations: NormalizedLocations,
	propertyOccurrenceIndices: readonly number[],
): void {
	const table = documentSpanTableMap.get(doc);
	if (table === undefined || table.length === 0) return;

	const filePath = doc.file.path;
	const stage1Count =
		doc.headings.length +
		doc.blocks.length +
		doc.tasks.length +
		doc.links.length +
		doc.embeds.length;
	const aliasesCount = Math.floor(doc.aliasLocationTuples.length / 3);
	const tagsCount = Math.floor(doc.tagLocationTuples.length / 3);

	let base = stage1Count;
	for (let i = 0; i < locations.aliases.length && i < aliasesCount; i++) {
		const slot = base + i;
		const start = table[slot * 2] ?? NO_SPAN_OFFSET;
		const end = table[slot * 2 + 1] ?? NO_SPAN_OFFSET;
		if (start !== NO_SPAN_OFFSET && end !== NO_SPAN_OFFSET) {
			spanRegistry.set(locations.aliases[i]!, Object.freeze({ filePath, start, end }));
		}
	}

	base += aliasesCount;
	for (let i = 0; i < locations.tags.length && i < tagsCount; i++) {
		const slot = base + i;
		const start = table[slot * 2] ?? NO_SPAN_OFFSET;
		const end = table[slot * 2 + 1] ?? NO_SPAN_OFFSET;
		if (start !== NO_SPAN_OFFSET && end !== NO_SPAN_OFFSET) {
			spanRegistry.set(locations.tags[i]!, Object.freeze({ filePath, start, end }));
		}
	}

	base += tagsCount;
	for (let i = 0; i < locations.properties.length; i++) {
		const occIdx = propertyOccurrenceIndices[i];
		if (occIdx === undefined) continue;
		const slot = base + occIdx;
		const start = table[slot * 2] ?? NO_SPAN_OFFSET;
		const end = table[slot * 2 + 1] ?? NO_SPAN_OFFSET;
		if (start !== NO_SPAN_OFFSET && end !== NO_SPAN_OFFSET) {
			spanRegistry.set(locations.properties[i]!, Object.freeze({ filePath, start, end }));
		}
	}
}

export function getSpanRef(target: object): SpanRef | undefined {
	return spanRegistry.get(target);
}

export function forwardSpanRef(source: object, clone: object): void {
	const ref = spanRegistry.get(source);
	if (ref !== undefined) {
		spanRegistry.set(clone, ref);
	}
}

/**
 * Half-open UTF-16 containment predicate across two `SpanRef`s on the same note.
 * Caller must check `itemObj !== containerObj` first.
 */
export function spanEncloses(container: SpanRef, item: SpanRef): boolean {
	if (container.filePath !== item.filePath) return false;
	if (item.start < item.end) {
		return container.start <= item.start && item.end <= container.end;
	}
	// Degenerate zero-length span [p, p): lies inside [start, end) iff start <= p < end (or identical empty span)
	return (
		container.start <= item.start &&
		(item.start < container.end || container.start === container.end)
	);
}

interface SweepEvent {
	readonly offset: number;
	/** 0 = non-empty close, 1 = open, 2 = empty close */
	readonly phase: 0 | 1 | 2;
	readonly start: number;
	readonly end: number;
	readonly kind: number;
	readonly ordinal: number;
}

const topologyAcc = new XxHash64Accumulator();

/**
 * Computes a translation-invariant `Digest64` over the relative open/close sweep-line
 * boundary sequence of all positioned spans in `table`.
 *
 * Uniform `+k` shifts from prose edits before/between/after spans leave the sweep-line
 * event sequence (and therefore `topologyDigest`) completely unchanged.
 */
export function computeTopologyDigest(
	table: Uint32Array,
	kindCounts: readonly [number, number, number, number, number, number, number, number],
): Digest64 {
	topologyAcc.reset();
	if (table.length === 0) {
		topologyAcc.updateU32(0);
		return topologyAcc.digest();
	}

	const events: SweepEvent[] = [];
	let slot = 0;
	for (let kind = 0; kind < kindCounts.length; kind++) {
		const count = kindCounts[kind]!;
		for (let ordinal = 0; ordinal < count; ordinal++) {
			const start = table[slot * 2] ?? NO_SPAN_OFFSET;
			const end = table[slot * 2 + 1] ?? NO_SPAN_OFFSET;
			slot++;
			if (start === NO_SPAN_OFFSET || end === NO_SPAN_OFFSET) continue;
			events.push({ offset: start, phase: 1, start, end, kind, ordinal });
			events.push({
				offset: end,
				phase: start < end ? 0 : 2,
				start,
				end,
				kind,
				ordinal,
			});
		}
	}

	events.sort((a, b) => {
		if (a.offset !== b.offset) return a.offset - b.offset;
		if (a.phase !== b.phase) return a.phase - b.phase;
		if (a.phase === 1) {
			// Wider outer container opens before narrower inner item
			if (a.end !== b.end) return b.end - a.end;
			if (a.kind !== b.kind) return a.kind - b.kind;
			return a.ordinal - b.ordinal;
		}
		if (a.phase === 0) {
			// Narrower inner item (larger start) closes before wider outer container
			if (a.start !== b.start) return b.start - a.start;
			if (a.kind !== b.kind) return b.kind - a.kind;
			return b.ordinal - a.ordinal;
		}
		// Empty close (phase 2): reverse of open tie-break
		if (a.kind !== b.kind) return b.kind - a.kind;
		return b.ordinal - a.ordinal;
	});

	topologyAcc.updateU32(events.length);
	for (let i = 0; i < events.length; i++) {
		const ev = events[i]!;
		topologyAcc.updateU32(ev.phase);
		topologyAcc.updateU32(ev.kind);
		topologyAcc.updateU32(ev.ordinal);
	}
	return topologyAcc.digest();
}
