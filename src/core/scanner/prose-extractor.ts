import { XxHash64Accumulator } from '../hash/xxhash64';
import type { ObsidianBodyScannerCacheInput } from './body-scanner';
import {
	maskMarkdownNoteForProse,
	PROSE_HEADING_LINE_RE,
	PROSE_LIST_MARKER_RE,
	PROSE_SKIPPED_SECTION_TYPES,
	PROSE_THEMATIC_BREAK_RE,
} from './prose-masker';
import { processProseTerm } from './prose-stopwords';

/** Maximum 14-bit `blockId` (`0..16,383`) keeping packed postings within 30-bit unsigned SMIs. */
export const MAX_PROSE_BLOCK_ID = 0x3fff;

/** Maximum 16-bit `offsetInBlock` (`0..65,535`) within a single logical prose block. */
export const MAX_PROSE_OFFSET_IN_BLOCK = 0xffff;

const PROSE_WORD_RE = /[\p{L}\p{N}]+/gu;

/** Compact, IDB-serializable per-note prose extraction payload. */
export interface ExtractedNoteProse {
	/** Newline-joined unique normalized terms in this note (`""` when zero terms). */
	readonly termTable: string;
	/** Cumulative posting slice offsets of length `termCount + 1` into `packedPostings`. */
	readonly termOffsets: Uint32Array;
	/** Contiguous 30-bit SMI-safe `(blockId << 16) | offsetInBlock` postings per term. */
	readonly packedPostings: Uint32Array;
	/** Packed `[startOffset, endOffset)` UTF-16 ranges of length `blockCount * 2`. */
	readonly blockSpans: Uint32Array;
	/** Deterministic 64-bit xxHash hex digest of the extracted prose payload. */
	readonly proseDigest: string;
}

/** Packs `(blockId, offsetInBlock)` into a non-negative 30-bit SMI integer (`0 .. 2^30 - 1`). */
export function packProsePosting(blockId: number, offsetInBlock: number): number {
	const b = blockId <= 0 ? 0 : blockId >= MAX_PROSE_BLOCK_ID ? MAX_PROSE_BLOCK_ID : blockId | 0;
	const o =
		offsetInBlock <= 0
			? 0
			: offsetInBlock >= MAX_PROSE_OFFSET_IN_BLOCK
				? MAX_PROSE_OFFSET_IN_BLOCK
				: offsetInBlock | 0;
	return ((b << 16) | o) >>> 0;
}

/** Extracts the 14-bit `blockId` from a packed 30-bit prose posting. */
export function unpackProseBlockId(posting: number): number {
	return (posting >>> 16) & MAX_PROSE_BLOCK_ID;
}

/** Extracts the 16-bit `offsetInBlock` from a packed 30-bit prose posting. */
export function unpackProseOffsetInBlock(posting: number): number {
	return posting & MAX_PROSE_OFFSET_IN_BLOCK;
}

function buildBlockSpans(
	textLen: number,
	lines: readonly string[],
	lineOffsets: readonly number[],
	skippedLines: Uint8Array,
	cache?: ObsidianBodyScannerCacheInput | null,
): Uint32Array {
	const rawPairs: Array<[number, number]> = [];
	const sections = cache?.sections;

	if (sections && sections.length > 0) {
		const sortedSecs = [...sections].sort(
			(a, b) => (a.position.start.offset ?? 0) - (b.position.start.offset ?? 0),
		);
		const sortedItems = cache?.listItems
			? [...cache.listItems].sort(
					(a, b) => (a.position.start.offset ?? 0) - (b.position.start.offset ?? 0),
				)
			: [];

		let itemCursor = 0;
		for (const sec of sortedSecs) {
			if (PROSE_SKIPPED_SECTION_TYPES.has(sec.type)) continue;
			const sStart = Math.max(0, Math.min(textLen, sec.position.start.offset));
			const sEnd = Math.max(sStart, Math.min(textLen, sec.position.end.offset));
			if (sEnd <= sStart) continue;

			if (sec.type === 'list' && sortedItems.length > 0) {
				while (
					itemCursor < sortedItems.length &&
					sortedItems[itemCursor]!.position.start.offset < sStart
				) {
					itemCursor++;
				}
				let endCursor = itemCursor;
				while (
					endCursor < sortedItems.length &&
					sortedItems[endCursor]!.position.start.offset < sEnd
				) {
					endCursor++;
				}
				if (endCursor > itemCursor) {
					for (let k = itemCursor; k < endCursor; k++) {
						const itStart = Math.max(sStart, sortedItems[k]!.position.start.offset);
						const nextStart =
							k + 1 < endCursor ? sortedItems[k + 1]!.position.start.offset : sEnd;
						const itEnd = Math.max(
							itStart,
							Math.min(sEnd, nextStart, sortedItems[k]!.position.end.offset),
						);
						if (itEnd > itStart) rawPairs.push([itStart, itEnd]);
					}
					itemCursor = endCursor;
					continue;
				}
			}
			rawPairs.push([sStart, sEnd]);
		}
	} else {
		let openStart = -1;
		let openEnd = -1;
		let openKind: 'none' | 'para' | 'list' | 'quote' = 'none';
		const flush = (): void => {
			if (openStart !== -1 && openEnd > openStart) rawPairs.push([openStart, openEnd]);
			openStart = -1;
			openEnd = -1;
			openKind = 'none';
		};

		for (let l = 0; l < lines.length; l++) {
			if (skippedLines[l]) {
				flush();
				continue;
			}
			const line = lines[l]!;
			const trimmed = line.trim();
			const lStart = lineOffsets[l]!;
			const lEnd = lStart + line.length;

			if (
				trimmed.length === 0 ||
				/^>(?:[\s>])*$/.test(line) ||
				PROSE_THEMATIC_BREAK_RE.test(line)
			) {
				flush();
				continue;
			}
			if (PROSE_HEADING_LINE_RE.test(line)) {
				flush();
				rawPairs.push([lStart, lEnd]);
				continue;
			}
			if (PROSE_LIST_MARKER_RE.test(line)) {
				flush();
				openStart = lStart;
				openEnd = lEnd;
				openKind = 'list';
				continue;
			}
			if (line.trimStart().startsWith('>')) {
				if (openKind !== 'quote') {
					flush();
					openStart = lStart;
					openKind = 'quote';
				}
				openEnd = lEnd;
				continue;
			}
			if (openKind === 'list' && (line.startsWith(' ') || line.startsWith('\t'))) {
				openEnd = lEnd;
				continue;
			}
			if (openKind !== 'para') {
				flush();
				openStart = lStart;
				openKind = 'para';
			}
			openEnd = lEnd;
		}
		flush();
	}

	const count = Math.min(rawPairs.length, MAX_PROSE_BLOCK_ID + 1);
	const out = new Uint32Array(count * 2);
	let prevEnd = 0;
	let writeIdx = 0;
	for (let i = 0; i < count; i++) {
		const start = Math.max(prevEnd, rawPairs[i]![0]);
		const end = Math.max(start, rawPairs[i]![1]);
		if (end > start) {
			out[writeIdx * 2] = start;
			out[writeIdx * 2 + 1] = end;
			prevEnd = end;
			writeIdx++;
		}
	}
	return writeIdx === count ? out : out.slice(0, writeIdx * 2);
}

/**
 * Masks non-prose Markdown constructs, computes UTF-16 `blockSpans`, tokenizes prose words
 * with stopword-gap preservation, and returns compact 30-bit SMI-safe posting buffers.
 */
export function extractNoteProse(
	text: string,
	cache?: ObsidianBodyScannerCacheInput | null,
): ExtractedNoteProse {
	if (text.length === 0) {
		const emptyAcc = new XxHash64Accumulator();
		emptyAcc.updateTag(0x52, 0);
		return {
			termTable: '',
			termOffsets: new Uint32Array([0]),
			packedPostings: new Uint32Array(0),
			blockSpans: new Uint32Array(0),
			proseDigest: emptyAcc.digest().hex,
		};
	}

	const { maskedText, lines, lineOffsets, skippedLines } = maskMarkdownNoteForProse(text, cache);
	const blockSpans = buildBlockSpans(text.length, lines, lineOffsets, skippedLines, cache);
	const blockCount = blockSpans.length >>> 1;

	const postingsByTerm = new Map<string, number[]>();
	let totalPostings = 0;

	for (let blockId = 0; blockId < blockCount; blockId++) {
		const bStart = blockSpans[blockId * 2]!;
		const bEnd = blockSpans[blockId * 2 + 1]!;
		const slice = maskedText.slice(bStart, bEnd);
		let offsetInBlock = 0;

		PROSE_WORD_RE.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = PROSE_WORD_RE.exec(slice)) !== null) {
			const pos = offsetInBlock++;
			const term = processProseTerm(m[0]);
			if (term === null) continue;

			const packed = packProsePosting(blockId, pos);
			let list = postingsByTerm.get(term);
			if (list === undefined) {
				list = [packed];
				postingsByTerm.set(term, list);
				totalPostings++;
			} else if (list[list.length - 1] !== packed) {
				list.push(packed);
				totalPostings++;
			}
		}
	}

	const termCount = postingsByTerm.size;
	const termOffsets = new Uint32Array(termCount + 1);
	const packedPostings = new Uint32Array(totalPostings);
	const terms: string[] = new Array<string>(termCount);

	let cursor = 0;
	let termIdx = 0;
	for (const [term, list] of postingsByTerm) {
		terms[termIdx] = term;
		termOffsets[termIdx] = cursor;
		for (let k = 0; k < list.length; k++) {
			packedPostings[cursor++] = list[k]!;
		}
		termIdx++;
	}
	termOffsets[termCount] = cursor;
	const termTable = terms.join('\n');

	const acc = new XxHash64Accumulator();
	acc.updateTag(0x52, termCount);
	acc.updateTag(0x53, blockSpans.length);
	for (let i = 0; i < blockSpans.length; i++) acc.updateU32(blockSpans[i]!);
	acc.updateString(termTable);
	for (let i = 0; i < termOffsets.length; i++) acc.updateU32(termOffsets[i]!);
	for (let i = 0; i < packedPostings.length; i++) acc.updateU32(packedPostings[i]!);

	return {
		termTable,
		termOffsets,
		packedPostings,
		blockSpans,
		proseDigest: acc.digest().hex,
	};
}
