import {
	packProsePosting,
	unpackProseBlockId,
	unpackProseOffsetInBlock,
} from '../scanner/prose-extractor';
import type { ParsedSearchPhraseToken } from '../scanner/prose-stopwords';
import type { ProseRadixTrie, ReadonlyTermPostingMap } from './prose-radix-trie';
import { getDocumentSpanTable, NO_SPAN_OFFSET } from './span-table';
import type { NormalizedDocument } from './types';

export interface PhraseSpan {
	readonly start: number;
	readonly end: number;
}

function docHasPostingAtOrAfterOffset(
	map: ReadonlyTermPostingMap,
	docId: number,
	minOffset: number,
): boolean {
	const entry = map.get(docId);
	if (entry === undefined) return false;
	if (minOffset <= 0) return true;
	if (typeof entry === 'number') return unpackProseOffsetInBlock(entry) >= minOffset;
	for (let i = 0; i < entry.length; i++) {
		if (unpackProseOffsetInBlock(entry[i]!) >= minOffset) return true;
	}
	return false;
}

function docIntersectsMultiTokenPhrase(
	maps: readonly ReadonlyTermPostingMap[],
	docId: number,
	tokens: readonly ParsedSearchPhraseToken[],
): boolean {
	const firstRel = tokens[0]!.relOffset;
	let anchorPacked: number[] | null = null;
	for (let k = 0; k < tokens.length; k++) {
		const docPostings = collectDocPostings([maps[k]!], docId, null);
		const shifted = shiftPostingsToAnchor(
			docPostings,
			firstRel > 0 ? tokens[k]!.relOffset : tokens[k]!.relOffset - firstRel,
		);
		anchorPacked = anchorPacked === null ? shifted : intersectAnchors(anchorPacked, shifted);
		if (anchorPacked.length === 0) return false;
	}
	return anchorPacked !== null && anchorPacked.length > 0;
}

/**
 * Resolves all live `docId`s whose indexed prose contains an exact whole-word phrase match
 * for `tokens` inside a single logical block (`blockId`), selecting the rarest token's
 * posting map first for O(|rarest posting|) filtering.
 */
export function collectExactPhraseMatchingDocIds(
	trie: ProseRadixTrie,
	liveDocIds: ReadonlySet<number>,
	tokens: readonly ParsedSearchPhraseToken[],
): number[] {
	if (tokens.length === 0) return [];
	if (tokens.length === 1) {
		const tok0 = tokens[0]!;
		const map = trie.lookupExact(tok0.term);
		if (!map) return [];
		const out: number[] = [];
		for (const docId of map.keys()) {
			if (liveDocIds.has(docId) && docHasPostingAtOrAfterOffset(map, docId, tok0.relOffset)) {
				out.push(docId);
			}
		}
		return out;
	}

	const maps: ReadonlyTermPostingMap[] = [];
	let rarestIdx = 0;
	let rarestSize = Number.MAX_SAFE_INTEGER;
	for (let k = 0; k < tokens.length; k++) {
		const map = trie.lookupExact(tokens[k]!.term);
		if (!map || map.size === 0) return [];
		maps.push(map);
		if (map.size < rarestSize) {
			rarestSize = map.size;
			rarestIdx = k;
		}
	}

	const out: number[] = [];
	for (const docId of maps[rarestIdx]!.keys()) {
		if (!liveDocIds.has(docId)) continue;
		let allPresent = true;
		for (let k = 0; k < maps.length; k++) {
			if (k !== rarestIdx && !maps[k]!.has(docId)) {
				allPresent = false;
				break;
			}
		}
		if (allPresent && docIntersectsMultiTokenPhrase(maps, docId, tokens)) {
			out.push(docId);
		}
	}
	return out;
}

/** Tests whether `docId` contains an exact whole-word phrase match for `tokens` in one block. */
export function docMatchesExactPhraseTokens(
	trie: ProseRadixTrie,
	docId: number,
	tokens: readonly ParsedSearchPhraseToken[],
): boolean {
	if (tokens.length === 0) return false;
	if (tokens.length === 1) {
		const tok0 = tokens[0]!;
		const map = trie.lookupExact(tok0.term);
		return map !== null && docHasPostingAtOrAfterOffset(map, docId, tok0.relOffset);
	}
	const maps: ReadonlyTermPostingMap[] = [];
	for (let k = 0; k < tokens.length; k++) {
		const m = trie.lookupExact(tokens[k]!.term);
		if (!m || !m.has(docId)) return false;
		maps.push(m);
	}
	return docIntersectsMultiTokenPhrase(maps, docId, tokens);
}

/**
 * Binary-searches sorted non-overlapping `blockSpans` (`[startOffset, endOffset)`)
 * to map a positioned inline item `[startOffset, endOffset)` to its `blockId`, or `-1`.
 */
export function findBlockIdForUtf16Span(
	blockSpans: Uint32Array,
	startOffset: number,
	endOffset: number,
): number {
	const blockCount = blockSpans.length >>> 1;
	if (blockCount === 0 || startOffset < 0 || endOffset < startOffset) return -1;

	let lo = 0;
	let hi = blockCount - 1;
	let candidate = -1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		if (blockSpans[mid * 2]! <= startOffset) {
			candidate = mid;
			lo = mid + 1;
		} else hi = mid - 1;
	}
	if (candidate === -1) return -1;
	const bEnd = blockSpans[candidate * 2 + 1]!;
	return startOffset < bEnd && endOffset <= bEnd ? candidate : -1;
}

export function hierarchicalTagMatchesLower(docTag: string, lowerReq: string): boolean {
	const lowerDoc = docTag.toLowerCase();
	return (
		lowerDoc === lowerReq ||
		(lowerDoc.length > lowerReq.length &&
			lowerDoc.startsWith(lowerReq) &&
			lowerDoc.charCodeAt(lowerReq.length) === 47)
	);
}

export function collectDocPostings(
	maps: readonly ReadonlyTermPostingMap[],
	docId: number,
	allowedBlocks: ReadonlySet<number> | null,
): number[] {
	const raw: number[] = [];
	for (let i = 0; i < maps.length; i++) {
		const entry = maps[i]!.get(docId);
		if (entry === undefined) continue;
		if (typeof entry === 'number') {
			if (allowedBlocks === null || allowedBlocks.has(unpackProseBlockId(entry))) {
				raw.push(entry);
			}
		} else {
			for (let k = 0; k < entry.length; k++) {
				const p = entry[k]!;
				if (allowedBlocks === null || allowedBlocks.has(unpackProseBlockId(p))) {
					raw.push(p);
				}
			}
		}
	}
	if (raw.length <= 1) return raw;
	raw.sort((a, b) => a - b);
	let write = 1;
	for (let r = 1; r < raw.length; r++) {
		if (raw[r] !== raw[write - 1]) {
			raw[write++] = raw[r]!;
		}
	}
	raw.length = write;
	return raw;
}

export function intersectAnchors(a: readonly number[], b: readonly number[]): number[] {
	const out: number[] = [];
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		const va = a[i]!;
		const vb = b[j]!;
		if (va === vb) {
			out.push(va);
			i++;
			j++;
		} else if (va < vb) {
			i++;
		} else {
			j++;
		}
	}
	return out;
}

export function shiftPostingsToAnchor(docPostings: readonly number[], delta: number): number[] {
	const shifted: number[] = [];
	for (let m = 0; m < docPostings.length; m++) {
		const p = docPostings[m]!;
		const off = unpackProseOffsetInBlock(p);
		if (off >= delta) {
			shifted.push(packProsePosting(unpackProseBlockId(p), off - delta));
		}
	}
	return shifted;
}

export function satisfiesNearWindow(
	itemSpansInBlock: ReadonlyArray<readonly PhraseSpan[]>,
	near: number,
): boolean {
	const k = itemSpansInBlock.length;
	if (k === 0) return false;
	if (k === 1) {
		const first = itemSpansInBlock[0]!;
		return first.some((s) => s.end - s.start <= near);
	}

	const ptrs = new Int32Array(k);
	for (;;) {
		let minStart = 0x3fffffff;
		let minEndAtMinStart = 0x3fffffff;
		let minIdx = 0;
		let maxEnd = -1;

		for (let i = 0; i < k; i++) {
			const list = itemSpansInBlock[i]!;
			const cur = list[ptrs[i]!]!;
			if (cur.start < minStart || (cur.start === minStart && cur.end < minEndAtMinStart)) {
				minStart = cur.start;
				minEndAtMinStart = cur.end;
				minIdx = i;
			}
			if (cur.end > maxEnd) maxEnd = cur.end;
		}
		if (maxEnd - minStart <= near) return true;
		const nextPtr = ptrs[minIdx]! + 1;
		if (nextPtr >= itemSpansInBlock[minIdx]!.length) return false;
		ptrs[minIdx] = nextPtr;
	}
}

export function evaluateDocumentClauseMatch(
	doc: NormalizedDocument,
	docId: number,
	blockSpans: Uint32Array,
	phrases: ReadonlyArray<{ readonly tokens: readonly ParsedSearchPhraseToken[] }>,
	tags: readonly string[],
	near: number | null,
	phraseMaps: ReadonlyArray<ReadonlyArray<readonly ReadonlyTermPostingMap[]>>,
): boolean {
	let candidateBlocks: Set<number> | null = null;
	if (tags.length > 0) {
		for (let t = 0; t < tags.length; t++) {
			const reqTag = tags[t]!;
			if (!doc.tags.some((dt) => hierarchicalTagMatchesLower(dt, reqTag))) return false;
		}
		const spanTable = getDocumentSpanTable(doc);
		if (spanTable.length === 0) return false;
		const stage1Count =
			doc.headings.length +
			doc.blocks.length +
			doc.tasks.length +
			doc.links.length +
			doc.embeds.length;
		const tagBaseSlot = stage1Count + Math.floor(doc.aliasLocationTuples.length / 3);
		const tagTupleCount = Math.floor(doc.tagLocationTuples.length / 3);
		for (let t = 0; t < tags.length; t++) {
			const reqTag = tags[t]!;
			const tagBlocks = new Set<number>();
			for (let idx = 0; idx < tagTupleCount; idx++) {
				if (!hierarchicalTagMatchesLower(doc.tagLocationTuples[idx * 3]!, reqTag)) continue;
				const slot = tagBaseSlot + idx;
				const tStart = spanTable[slot * 2] ?? NO_SPAN_OFFSET;
				const tEnd = spanTable[slot * 2 + 1] ?? NO_SPAN_OFFSET;
				if (tStart === NO_SPAN_OFFSET || tEnd === NO_SPAN_OFFSET) continue;
				const bId = findBlockIdForUtf16Span(blockSpans, tStart, tEnd);
				if (bId !== -1 && (candidateBlocks === null || candidateBlocks.has(bId))) {
					tagBlocks.add(bId);
				}
			}
			if (tagBlocks.size === 0) return false;
			candidateBlocks = tagBlocks;
		}
	}

	const phraseSpansPerItem: Array<Map<number, PhraseSpan[]>> = [];
	for (let pIdx = 0; pIdx < phrases.length; pIdx++) {
		const tokens = phrases[pIdx]!.tokens;
		const tokenMapsForPhrase = phraseMaps[pIdx]!;
		const firstRel = tokens[0]!.relOffset;
		const phraseSpanLen = tokens[tokens.length - 1]!.relOffset - firstRel;
		let anchorPacked: number[] | null = null;
		for (let k = 0; k < tokens.length; k++) {
			const docPostings = collectDocPostings(tokenMapsForPhrase[k]!, docId, candidateBlocks);
			if (docPostings.length === 0) return false;
			const shifted = shiftPostingsToAnchor(docPostings, tokens[k]!.relOffset - firstRel);
			if (shifted.length === 0) return false;
			anchorPacked =
				anchorPacked === null ? shifted : intersectAnchors(anchorPacked, shifted);
			if (anchorPacked.length === 0) return false;
		}
		const byBlock = new Map<number, PhraseSpan[]>();
		const nextCandidates = new Set<number>();
		for (let m = 0; m < anchorPacked!.length; m++) {
			const ap = anchorPacked![m]!;
			const bId = unpackProseBlockId(ap);
			const startOff = unpackProseOffsetInBlock(ap);
			nextCandidates.add(bId);
			const list = byBlock.get(bId);
			if (list === undefined)
				byBlock.set(bId, [{ start: startOff, end: startOff + phraseSpanLen }]);
			else list.push({ start: startOff, end: startOff + phraseSpanLen });
		}
		if (nextCandidates.size === 0) return false;
		candidateBlocks = nextCandidates;
		phraseSpansPerItem.push(byBlock);
	}
	if (near === null) return candidateBlocks !== null && candidateBlocks.size > 0;
	for (const bId of candidateBlocks!) {
		if (
			satisfiesNearWindow(
				phraseSpansPerItem.map((m) => m.get(bId)!),
				near,
			)
		)
			return true;
	}
	return false;
}
