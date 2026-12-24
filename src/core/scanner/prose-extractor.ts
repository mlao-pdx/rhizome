import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { XxHash64Accumulator } from '../hash/xxhash64';
import type { ObsidianBodyScannerCacheInput } from './body-scanner';
import {
	BLOCK_FLAG_COUNT_AS_PROSE,
	BLOCK_FLAG_TABLE_ROW,
	buildUnifiedProseBlocks,
} from './prose-block-partitioner';
import {
	INLINE_MATH_WORD_SENTINEL,
	normalizeBlockSliceForSegmentation,
	stemPossessiveForProseIndex,
} from './prose-inline-normalizer';
import { maskMarkdownNoteForProse } from './prose-masker';
import type { PackedProseHierarchy } from './prose-hierarchy';
import { processProseTerm } from './prose-stopwords';

export type { PackedProseHierarchy };

const extractorSegmenterLru = new BoundedLruMap<string, Intl.Segmenter>(64);

export function resolveProseLocale(language?: string): string {
	const trimmed = typeof language === 'string' ? language.trim() : '';
	if (!trimmed) return 'en';
	try {
		const supported = Intl.getCanonicalLocales(trimmed);
		return supported[0] ?? 'en';
	} catch {
		return 'en';
	}
}

export function getCachedProseSegmenter(
	locale: string,
	granularity: 'word' | 'sentence',
): Intl.Segmenter | null {
	if (typeof Intl.Segmenter !== 'function') return null;
	const safeLocale = resolveProseLocale(locale);
	const key = `${safeLocale}|${granularity}`;
	const hit = extractorSegmenterLru.get(key);
	if (hit !== undefined) return hit;
	let seg: Intl.Segmenter;
	try {
		seg = new Intl.Segmenter(safeLocale, { granularity });
	} catch {
		seg = new Intl.Segmenter('en', { granularity });
	}
	extractorSegmenterLru.set(key, seg);
	return seg;
}

/** Maximum `blockId` (`16,383`, 14 bits). */
export const MAX_PROSE_BLOCK_ID = 0x3fff;
/** Maximum `offsetInBlock` (`65,535`, 16 bits). */
export const MAX_PROSE_OFFSET_IN_BLOCK = 0xffff;
/** Maximum word count per sentence or sentence count per paragraph in `Uint16Array` (`65,535`). */
export const MAX_UINT16_PROSE_COUNT = 0xffff;

/**
 * Packs `(blockId, offsetInBlock)` into a non-negative 30-bit integer (`<= 0x3FFFFFFF`,
 * guaranteed V8 SMI on 64-bit and 32-bit pointer-compressed builds):
 * `(clampedBlockId << 16) | clampedOffsetInBlock`.
 */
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

export function unpackProseBlockId(packedPosting: number): number {
	return (packedPosting >>> 16) & MAX_PROSE_BLOCK_ID;
}

export function unpackProseOffsetInBlock(packedPosting: number): number {
	return packedPosting & MAX_PROSE_OFFSET_IN_BLOCK;
}

/**
 * Compact per-note prose extraction payload persisted in IndexedDB (`prose_index_cache`)
 * and ingested into `ProseIndex` on startup without re-reading vault Markdown files.
 */
export interface ExtractedNoteProse {
	/** Concatenated unique normalized terms separated by `\0`. */
	readonly termTable: string;
	/** Packed `[postingStartIndex, postingCount]` pairs of length `termCount * 2 + 1` (cumulative offsets). */
	readonly termOffsets: Uint32Array;
	/** Monotonically sorted 30-bit `(blockId << 16) | offsetInBlock` postings across all terms. */
	readonly packedPostings: Uint32Array;
	/** Packed `[startOffset, endOffset)` UTF-16 ranges of length `blockCount * 2` in raw `text`. */
	readonly blockSpans: Uint32Array;
	/** Word count (`>= 1`, clamped at `65,535`) of each non-empty prose sentence in reading order. */
	readonly sentenceWords: Uint16Array;
	/** Sentence count (`>= 1`, clamped at `65,535`) of each non-empty prose block in reading order. */
	readonly paragraphSentenceCounts: Uint16Array;
	/** Deterministic 64-bit xxHash hex digest of the extracted prose payload. */
	readonly proseDigest: string;
}

export const FALLBACK_PROSE_SENTENCE_RE = /[^.!?\r\n]+(?:[.!?]+|$)/g;
export const FALLBACK_PROSE_WORD_RE = /[\p{L}\p{N}]+(?:['\u2019-][\p{L}\p{N}]+)*/gu;
const MATH_SENTINEL_WORD = 'rhizomemath';

function segmentSentences(text: string, sentenceSeg: Intl.Segmenter | null): readonly string[] {
	if (sentenceSeg) {
		const out: string[] = [];
		for (const item of sentenceSeg.segment(text)) {
			out.push(item.segment);
		}
		return out;
	}
	return text.match(FALLBACK_PROSE_SENTENCE_RE) ?? [];
}

function forEachWordSegment(
	sentence: string,
	wordSeg: Intl.Segmenter | null,
	onWord: (word: string, startIndex: number) => void,
): void {
	if (wordSeg) {
		for (const item of wordSeg.segment(sentence)) {
			if (item.isWordLike === true) {
				onWord(item.segment, item.index);
			}
		}
		return;
	}
	FALLBACK_PROSE_WORD_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = FALLBACK_PROSE_WORD_RE.exec(sentence)) !== null) {
		onWord(m[0], m.index);
	}
}

/**
 * Extracts block spans, positional 30-bit postings, and compact `PackedProseHierarchy`
 * (`sentenceWords` + `paragraphSentenceCounts`) from a note's Markdown text in a single pass.
 */
export function extractNoteProse(
	text: string,
	cache?: ObsidianBodyScannerCacheInput | null,
	locale?: string,
): ExtractedNoteProse {
	const safeLocale = resolveProseLocale(locale);
	if (text.length === 0) {
		const emptyAcc = new XxHash64Accumulator();
		emptyAcc.updateTag(0x52, 0);
		emptyAcc.updateString(safeLocale);
		return {
			termTable: '',
			termOffsets: new Uint32Array([0]),
			packedPostings: new Uint32Array(0),
			blockSpans: new Uint32Array(0),
			sentenceWords: new Uint16Array(0),
			paragraphSentenceCounts: new Uint16Array(0),
			proseDigest: emptyAcc.digest().hex,
		};
	}

	const { maskedText, lines, lineOffsets, skippedLines } = maskMarkdownNoteForProse(text, cache, {
		preserveInlineMathAsWord: true,
		expandContextFreeInline: true,
	});
	const { rawBlockSpans, maskedBlockSpans, blockFlags } = buildUnifiedProseBlocks(
		lines,
		lineOffsets,
		maskedText,
		skippedLines,
		cache,
	);
	const blockCount = blockFlags.length;

	const sentenceSeg = getCachedProseSegmenter(safeLocale, 'sentence');
	const wordSeg = getCachedProseSegmenter(safeLocale, 'word');

	const postingsByTerm = new Map<string, number[]>();
	const sentenceWordsList: number[] = [];
	const paragraphSentenceCountsList: number[] = [];

	for (let b = 0; b < blockCount; b++) {
		const mStart = maskedBlockSpans[b * 2]!;
		const mEnd = maskedBlockSpans[b * 2 + 1]!;
		if (mEnd <= mStart) continue;

		const flags = blockFlags[b]!;
		const countAsProse = (flags & BLOCK_FLAG_COUNT_AS_PROSE) !== 0;
		const isTableRow = (flags & BLOCK_FLAG_TABLE_ROW) !== 0;

		const rawSlice = maskedText.slice(mStart, mEnd);
		if (rawSlice.trim().length === 0) continue;

		const normalizedSlice = normalizeBlockSliceForSegmentation(rawSlice, isTableRow);
		if (normalizedSlice.trim().length === 0) continue;

		const hasMathSentinel = normalizedSlice.includes(INLINE_MATH_WORD_SENTINEL);
		const sentences = segmentSentences(normalizedSlice, sentenceSeg);
		let wordIndexInBlock = 0;
		let nonEmptySentencesInBlock = 0;

		for (let s = 0; s < sentences.length; s++) {
			const sent = sentences[s]!;
			const sentHasSentinel = hasMathSentinel && sent.includes(INLINE_MATH_WORD_SENTINEL);
			let wordsInSentence = 0;

			forEachWordSegment(sent, wordSeg, (word, startIdx) => {
				if (
					sentHasSentinel &&
					word === MATH_SENTINEL_WORD &&
					startIdx > 0 &&
					sent.charCodeAt(startIdx - 1) === 0xe000 &&
					sent.charCodeAt(startIdx + word.length) === 0xe000
				) {
					wordsInSentence += 1;
					return;
				}
				wordsInSentence += 1;
				const currentOffset = wordIndexInBlock++;
				const stemmed = stemPossessiveForProseIndex(word);
				const term = processProseTerm(stemmed);
				if (term === null) return;
				const packed = packProsePosting(b, currentOffset);
				let bucket = postingsByTerm.get(term);
				if (bucket === undefined) {
					bucket = [packed];
					postingsByTerm.set(term, bucket);
				} else if (bucket[bucket.length - 1] !== packed) {
					bucket.push(packed);
				}
			});

			if (countAsProse && wordsInSentence > 0) {
				sentenceWordsList.push(
					wordsInSentence >= MAX_UINT16_PROSE_COUNT
						? MAX_UINT16_PROSE_COUNT
						: wordsInSentence,
				);
				nonEmptySentencesInBlock += 1;
			}
		}

		if (countAsProse && nonEmptySentencesInBlock > 0) {
			paragraphSentenceCountsList.push(
				nonEmptySentencesInBlock >= MAX_UINT16_PROSE_COUNT
					? MAX_UINT16_PROSE_COUNT
					: nonEmptySentencesInBlock,
			);
		}
	}

	const sortedTerms = [...postingsByTerm.keys()].sort();
	const termCount = sortedTerms.length;
	const termOffsets = new Uint32Array(termCount + 1);
	let totalPostings = 0;
	for (let i = 0; i < termCount; i++) {
		termOffsets[i] = totalPostings;
		totalPostings += postingsByTerm.get(sortedTerms[i]!)!.length;
	}
	termOffsets[termCount] = totalPostings;

	const packedPostings = new Uint32Array(totalPostings);
	let writeCursor = 0;
	for (let i = 0; i < termCount; i++) {
		const arr = postingsByTerm.get(sortedTerms[i]!)!;
		for (let j = 0; j < arr.length; j++) {
			packedPostings[writeCursor++] = arr[j]!;
		}
	}

	const termTable = sortedTerms.join('\n');
	const sentenceWords = new Uint16Array(sentenceWordsList);
	const paragraphSentenceCounts = new Uint16Array(paragraphSentenceCountsList);

	const acc = new XxHash64Accumulator();
	acc.updateTag(0x52, termCount);
	acc.updateString(safeLocale);
	acc.updateString(termTable);
	acc.updateTag(0x53, packedPostings.length);
	for (let i = 0; i < packedPostings.length; i++) {
		acc.updateU32(packedPostings[i]!);
	}
	acc.updateTag(0x54, rawBlockSpans.length);
	for (let i = 0; i < rawBlockSpans.length; i++) {
		acc.updateU32(rawBlockSpans[i]!);
	}
	acc.updateTag(0x55, sentenceWords.length);
	for (let i = 0; i < sentenceWords.length; i++) {
		acc.updateU32(sentenceWords[i]!);
	}
	acc.updateTag(0x56, paragraphSentenceCounts.length);
	for (let i = 0; i < paragraphSentenceCounts.length; i++) {
		acc.updateU32(paragraphSentenceCounts[i]!);
	}

	return {
		termTable,
		termOffsets,
		packedPostings,
		blockSpans: rawBlockSpans,
		sentenceWords,
		paragraphSentenceCounts,
		proseDigest: acc.digest().hex,
	};
}
