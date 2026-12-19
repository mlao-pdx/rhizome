import {
	packProsePosting,
	unpackProseBlockId,
	unpackProseOffsetInBlock,
} from '../scanner/prose-extractor';
import type { ReadonlyTermPostingMap } from './prose-radix-trie';

export interface PhraseSpan {
	readonly start: number;
	readonly end: number;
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
		} else {
			hi = mid - 1;
		}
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
			if (cur.end > maxEnd) {
				maxEnd = cur.end;
			}
		}

		if (maxEnd - minStart <= near) {
			return true;
		}

		const nextPtr = ptrs[minIdx]! + 1;
		if (nextPtr >= itemSpansInBlock[minIdx]!.length) {
			return false;
		}
		ptrs[minIdx] = nextPtr;
	}
}
