import type { ObsidianBodyScannerCacheInput } from './body-scanner';
import { extractNoteProse, getCachedProseSegmenter, resolveProseLocale } from './prose-extractor';

export { getCachedProseSegmenter, resolveProseLocale };

/** Compact Plane-2 persistence representation of a note's prose hierarchy. */
export interface PackedProseHierarchy {
	/** Word count (`>= 1`, clamped at `65,535`) of each non-empty prose sentence in reading order. */
	readonly sentenceWords: Uint16Array;
	/** Sentence count (`>= 1`, clamped at `65,535`) of each non-empty prose block in reading order. */
	readonly paragraphSentenceCounts: Uint16Array;
}

/** Per-paragraph pacing summary on `ProseHierarchyStats.paragraphSentences`. */
export interface ProseParagraphSummary {
	/** Total words (`>= 1`) across all sentences in this paragraph/block. */
	readonly words: number;
	/** Number of non-empty sentences (`>= 1`) in this paragraph/block. */
	readonly sentences: number;
	/** Word counts of each sentence in this paragraph/block in reading order. */
	readonly sentenceWords: readonly number[];
}

/** Deeply frozen closed-world `prose` metadata object projected onto `VaultQueryMatch.prose`. */
export interface ProseHierarchyStats {
	/** Total prose words across the note (sum of `sentenceWords`; `>= 0`). */
	readonly words: number;
	/** Total non-empty prose sentences across the note (`sentenceWords.length`; `>= 0`). */
	readonly sentences: number;
	/** Total non-empty prose paragraphs/blocks containing `>= 1` word (`>= 0`). */
	readonly paragraphs: number;
	/** Flat document-order word counts per sentence (`length === sentences`). */
	readonly sentenceWords: readonly number[];
	/** Hierarchical per-paragraph breakdown (`length === paragraphs`). */
	readonly paragraphSentences: readonly ProseParagraphSummary[];
}

export const EMPTY_PROSE_HIERARCHY_STATS: ProseHierarchyStats = Object.freeze({
	words: 0,
	sentences: 0,
	paragraphs: 0,
	sentenceWords: Object.freeze([] as readonly number[]),
	paragraphSentences: Object.freeze([] as readonly ProseParagraphSummary[]),
});

const EMPTY_FROZEN_NUMBERS: readonly number[] = Object.freeze([]);
const EMPTY_FROZEN_PARAGRAPHS: readonly ProseParagraphSummary[] = Object.freeze([]);

/**
 * Projects a `PackedProseHierarchy` into a frozen `ProseHierarchyStats` object whose
 * `words`, `sentences`, and `paragraphs` scalars are O(1) eager numbers while
 * `sentenceWords` and `paragraphSentences` materialize and freeze lazily on first read.
 */
export function buildProseHierarchyStats(
	packed: PackedProseHierarchy | undefined,
): ProseHierarchyStats {
	if (!packed || packed.sentenceWords.length === 0) {
		return EMPTY_PROSE_HIERARCHY_STATS;
	}
	const { sentenceWords: rawSentences, paragraphSentenceCounts: rawParagraphs } = packed;
	let totalWords = 0;
	for (let i = 0; i < rawSentences.length; i++) {
		totalWords += rawSentences[i]!;
	}
	const totalSentences = rawSentences.length;
	const totalParagraphs = rawParagraphs.length;

	let cachedSentenceWords: readonly number[] | null = null;
	let cachedParagraphSentences: readonly ProseParagraphSummary[] | null = null;

	const materializeSentenceWords = (): readonly number[] => {
		if (cachedSentenceWords !== null) return cachedSentenceWords;
		const arr = new Array<number>(totalSentences);
		for (let i = 0; i < totalSentences; i++) {
			arr[i] = rawSentences[i]!;
		}
		cachedSentenceWords = Object.freeze(arr);
		return cachedSentenceWords;
	};

	const materializeParagraphSentences = (): readonly ProseParagraphSummary[] => {
		if (cachedParagraphSentences !== null) return cachedParagraphSentences;
		if (totalParagraphs === 0) {
			cachedParagraphSentences = EMPTY_FROZEN_PARAGRAPHS;
			return cachedParagraphSentences;
		}
		const flatSw = materializeSentenceWords();
		const paras = new Array<ProseParagraphSummary>(totalParagraphs);
		let sCursor = 0;
		for (let p = 0; p < totalParagraphs; p++) {
			const count = rawParagraphs[p]!;
			const sliceEnd = Math.min(totalSentences, sCursor + count);
			const slice =
				sliceEnd > sCursor
					? Object.freeze(flatSw.slice(sCursor, sliceEnd))
					: EMPTY_FROZEN_NUMBERS;
			let pWords = 0;
			for (let k = 0; k < slice.length; k++) {
				pWords += slice[k]!;
			}
			paras[p] = Object.freeze({
				words: pWords,
				sentences: slice.length,
				sentenceWords: slice,
			});
			sCursor = sliceEnd;
		}
		cachedParagraphSentences = Object.freeze(paras);
		return cachedParagraphSentences;
	};

	const stats = Object.create(Object.prototype) as Record<string, unknown>;
	Object.defineProperties(stats, {
		words: { value: totalWords, enumerable: true, configurable: false, writable: false },
		sentences: {
			value: totalSentences,
			enumerable: true,
			configurable: false,
			writable: false,
		},
		paragraphs: {
			value: totalParagraphs,
			enumerable: true,
			configurable: false,
			writable: false,
		},
		sentenceWords: {
			get: materializeSentenceWords,
			enumerable: true,
			configurable: false,
		},
		paragraphSentences: {
			get: materializeParagraphSentences,
			enumerable: true,
			configurable: false,
		},
	});
	return Object.freeze(stats) as unknown as ProseHierarchyStats;
}

/**
 * Computes `ProseHierarchyStats` directly from raw Markdown text (used for index-excluded
 * host notes and uncommitted virtual `newNote` / `@created` targets).
 */
export function extractProseHierarchy(
	markdown: string,
	cache?: ObsidianBodyScannerCacheInput | null,
	locale?: string,
): ProseHierarchyStats {
	if (!markdown) return EMPTY_PROSE_HIERARCHY_STATS;
	const extracted = extractNoteProse(markdown, cache, locale);
	return buildProseHierarchyStats(extracted);
}
