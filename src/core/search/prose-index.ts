import type { ObsidianBodyScannerCacheInput } from '../scanner/body-scanner';
import {
	extractNoteProse,
	unpackProseBlockId,
	unpackProseOffsetInBlock,
	type ExtractedNoteProse,
} from '../scanner/prose-extractor';
import type { ParsedSearchPhraseToken } from '../scanner/prose-stopwords';
import {
	collectDocPostings,
	findBlockIdForUtf16Span,
	hierarchicalTagMatchesLower,
	intersectAnchors,
	satisfiesNearWindow,
	shiftPostingsToAnchor,
	type PhraseSpan,
} from './prose-index-helpers';
import {
	ProseRadixTrie,
	resolveFuzzyEditPolicy,
	type DocPostingValue,
	type ReadonlyTermPostingMap,
} from './prose-radix-trie';
import { getDocumentSpanTable, NO_SPAN_OFFSET } from './span-table';
import type { NormalizedDocument } from './types';

export { findBlockIdForUtf16Span };

const AUTO_VACUUM_MIN_TOMBSTONES = 64;
const AUTO_VACUUM_MAX_TOMBSTONES = 512;

interface CachedClauseMaps {
	readonly trieVersion: number;
	readonly hasEmptyToken: boolean;
	readonly phraseMaps: ReadonlyArray<ReadonlyArray<readonly ReadonlyTermPostingMap[]>>;
}

/** Single tokenized quoted phrase item in a compiled `search(...)` clause. */
export interface CompiledProseSearchItem {
	readonly tokens: readonly ParsedSearchPhraseToken[];
}

/** Compiled representation of a `search(...)` predicate clause. */
export interface CompiledProseSearchClause {
	readonly phrases: readonly CompiledProseSearchItem[];
	/** Lowercase tag strings without leading `#`. */
	readonly tags: readonly string[];
	readonly near: number | null;
	readonly fuzzy: boolean;
}

interface IndexedDocMeta {
	readonly docId: number;
	readonly proseDigest: string;
	readonly blockSpans: Uint32Array;
}

/**
 * Zero-dependency in-memory positional prose inverted index using a compressed radix trie,
 * 30-bit SMI-inlined postings (`freq === 1` as JS `number`, `freq >= 2` as `Uint32Array`),
 * and UTF-16 `blockSpans` co-locality alignment.
 */
export class ProseIndex {
	private readonly trie = new ProseRadixTrie();
	private readonly docMetaByPath = new Map<string, IndexedDocMeta>();
	private readonly liveDocIds = new Set<number>();
	private readonly clauseMapsCache = new WeakMap<CompiledProseSearchClause, CachedClauseMaps>();
	private nextDocId = 1;
	private tombstones = 0;
	private trieMutationVersion = 0;

	/** Number of live indexed notes. */
	get documentCount(): number {
		return this.docMetaByPath.size;
	}

	/** Number of distinct terminal terms in the radix trie. */
	get termCount(): number {
		return this.trie.size;
	}

	/** Number of tombstoned `shortDocId`s awaiting compaction. */
	get tombstoneCount(): number {
		return this.tombstones;
	}

	/** Returns whether `path` is currently present in the index. */
	has(path: string): boolean {
		return this.docMetaByPath.has(path);
	}

	/** Returns the stored `proseDigest` for `path`, or `undefined`. */
	getDigest(path: string): string | undefined {
		return this.docMetaByPath.get(path)?.proseDigest;
	}

	/** Returns the raw posting entry (`number | Uint32Array`) for `(path, term)` for testing. */
	inspectPosting(path: string, term: string): DocPostingValue | undefined {
		const meta = this.docMetaByPath.get(path);
		if (!meta) return undefined;
		return this.trie.lookupExact(term)?.get(meta.docId);
	}

	/** Clears the entire prose index. */
	clear(): void {
		this.trie.clear();
		this.docMetaByPath.clear();
		this.liveDocIds.clear();
		this.nextDocId = 1;
		this.tombstones = 0;
		this.trieMutationVersion++;
	}

	/** Extracts and upserts prose directly from raw Markdown text and optional section cache. */
	upsertNote(
		path: string,
		text: string,
		cache?: ObsidianBodyScannerCacheInput | null,
	): ExtractedNoteProse {
		const extracted = extractNoteProse(text, cache);
		this.upsertExtracted(path, extracted);
		return extracted;
	}

	/** Upserts a pre-extracted `ExtractedNoteProse` payload (from scanner or IndexedDB). */
	upsertExtracted(path: string, extracted: ExtractedNoteProse): boolean {
		const prev = this.docMetaByPath.get(path);
		if (prev !== undefined && prev.proseDigest === extracted.proseDigest) {
			return false;
		}
		if (prev !== undefined) {
			this.liveDocIds.delete(prev.docId);
			this.tombstones++;
		}

		const docId = this.nextDocId++;
		this.docMetaByPath.set(path, {
			docId,
			proseDigest: extracted.proseDigest,
			blockSpans: extracted.blockSpans,
		});
		this.liveDocIds.add(docId);

		if (extracted.termTable.length > 0) {
			const terms = extracted.termTable.split('\n');
			const offsets = extracted.termOffsets;
			const postings = extracted.packedPostings;
			for (let i = 0; i < terms.length; i++) {
				const start = offsets[i]!;
				const end = offsets[i + 1]!;
				const len = end - start;
				if (len <= 0) continue;
				const value: DocPostingValue =
					len === 1 ? postings[start]! : postings.slice(start, end);
				this.trie.setPosting(terms[i]!, docId, value);
			}
			this.trieMutationVersion++;
		}

		this.maybeAutoVacuum();
		return true;
	}

	/** Lazily tombstones `path` in $O(1)$, compacting when the tombstone threshold is crossed. */
	delete(path: string): boolean {
		const prev = this.docMetaByPath.get(path);
		if (prev === undefined) return false;
		this.docMetaByPath.delete(path);
		this.liveDocIds.delete(prev.docId);
		this.tombstones++;
		this.maybeAutoVacuum();
		return true;
	}

	/** Re-keys `oldPath` to `newPath` in $O(1)$ without re-tokenizing or touching trie postings. */
	rename(oldPath: string, newPath: string): boolean {
		if (oldPath === newPath) return this.docMetaByPath.has(oldPath);
		const prev = this.docMetaByPath.get(oldPath);
		if (prev === undefined) return false;
		const overwritten = this.docMetaByPath.get(newPath);
		if (overwritten !== undefined) {
			this.liveDocIds.delete(overwritten.docId);
			this.tombstones++;
		}
		this.docMetaByPath.delete(oldPath);
		this.docMetaByPath.set(newPath, prev);
		this.maybeAutoVacuum();
		return true;
	}

	/** Compacts tombstoned `shortDocId` entries out of the radix trie. */
	vacuum(): void {
		if (this.tombstones === 0) return;
		this.trie.vacuum(this.liveDocIds);
		this.tombstones = 0;
		this.trieMutationVersion++;
	}

	private maybeAutoVacuum(): void {
		if (
			this.tombstones >= AUTO_VACUUM_MAX_TOMBSTONES ||
			(this.tombstones >= AUTO_VACUUM_MIN_TOMBSTONES &&
				this.tombstones >= this.liveDocIds.size)
		) {
			this.vacuum();
		}
	}

	private resolveClausePostingMaps(clause: CompiledProseSearchClause): CachedClauseMaps {
		const cached = this.clauseMapsCache.get(clause);
		if (cached !== undefined && cached.trieVersion === this.trieMutationVersion) {
			return cached;
		}

		const phraseMaps: Array<Array<readonly ReadonlyTermPostingMap[]>> = [];
		let hasEmptyToken = clause.phrases.length === 0;

		for (let pIdx = 0; pIdx < clause.phrases.length && !hasEmptyToken; pIdx++) {
			const tokens = clause.phrases[pIdx]!.tokens;
			if (tokens.length === 0) {
				hasEmptyToken = true;
				break;
			}
			const tokenMapsForPhrase: Array<readonly ReadonlyTermPostingMap[]> = [];
			for (let k = 0; k < tokens.length; k++) {
				const tok = tokens[k]!;
				const maps: ReadonlyTermPostingMap[] = [];
				if (tok.prefix) {
					this.trie.collectPrefix(tok.term, maps);
				} else if (clause.fuzzy) {
					const policy = resolveFuzzyEditPolicy(tok.term);
					this.trie.collectFuzzy(
						tok.term,
						policy.maxEdits,
						maps,
						policy.requireFirstCharMatch,
					);
				} else {
					const exact = this.trie.lookupExact(tok.term);
					if (exact !== null) maps.push(exact);
				}
				if (maps.length === 0) {
					hasEmptyToken = true;
					break;
				}
				tokenMapsForPhrase.push(maps);
			}
			phraseMaps.push(tokenMapsForPhrase);
		}

		const next: CachedClauseMaps = {
			trieVersion: this.trieMutationVersion,
			hasEmptyToken,
			phraseMaps,
		};
		this.clauseMapsCache.set(clause, next);
		return next;
	}

	/**
	 * Boolean short-circuiting evaluation of `clause` against `doc` (zero BM25 scoring).
	 */
	matchesDocument(doc: NormalizedDocument, clause: CompiledProseSearchClause): boolean {
		const meta = this.docMetaByPath.get(doc.file.path);
		if (meta === undefined || meta.blockSpans.length === 0) {
			return false;
		}

		const resolvedClause = this.resolveClausePostingMaps(clause);
		if (resolvedClause.hasEmptyToken) {
			return false;
		}

		let candidateBlocks: Set<number> | null = null;

		if (clause.tags.length > 0) {
			for (let t = 0; t < clause.tags.length; t++) {
				const reqTag = clause.tags[t]!;
				if (!doc.tags.some((dt) => hierarchicalTagMatchesLower(dt, reqTag))) {
					return false;
				}
			}

			const spanTable = getDocumentSpanTable(doc);
			if (spanTable.length === 0) return false;

			const stage1Count =
				doc.headings.length +
				doc.blocks.length +
				doc.tasks.length +
				doc.links.length +
				doc.embeds.length;
			const aliasesCount = Math.floor(doc.aliasLocationTuples.length / 3);
			const tagBaseSlot = stage1Count + aliasesCount;
			const tagTupleCount = Math.floor(doc.tagLocationTuples.length / 3);

			for (let t = 0; t < clause.tags.length; t++) {
				const reqTag = clause.tags[t]!;
				const tagBlocks = new Set<number>();
				for (let idx = 0; idx < tagTupleCount; idx++) {
					const rawTag = doc.tagLocationTuples[idx * 3]!;
					if (!hierarchicalTagMatchesLower(rawTag, reqTag)) continue;
					const slot = tagBaseSlot + idx;
					const tStart = spanTable[slot * 2] ?? NO_SPAN_OFFSET;
					const tEnd = spanTable[slot * 2 + 1] ?? NO_SPAN_OFFSET;
					if (tStart === NO_SPAN_OFFSET || tEnd === NO_SPAN_OFFSET) continue;
					const bId = findBlockIdForUtf16Span(meta.blockSpans, tStart, tEnd);
					if (bId !== -1 && (candidateBlocks === null || candidateBlocks.has(bId))) {
						tagBlocks.add(bId);
					}
				}
				if (tagBlocks.size === 0) return false;
				candidateBlocks = tagBlocks;
			}
		}

		const phraseSpansPerItem: Array<Map<number, PhraseSpan[]>> = [];

		for (let pIdx = 0; pIdx < clause.phrases.length; pIdx++) {
			const tokens = clause.phrases[pIdx]!.tokens;
			const tokenMapsForPhrase = resolvedClause.phraseMaps[pIdx]!;

			const firstRel = tokens[0]!.relOffset;
			const phraseSpanLen = tokens[tokens.length - 1]!.relOffset - firstRel;
			let anchorPacked: number[] | null = null;

			for (let k = 0; k < tokens.length; k++) {
				const tok = tokens[k]!;
				const tokMaps = tokenMapsForPhrase[k]!;
				const docPostings = collectDocPostings(tokMaps, meta.docId, candidateBlocks);
				if (docPostings.length === 0) return false;

				const delta = tok.relOffset - firstRel;
				const shifted = shiftPostingsToAnchor(docPostings, delta);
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
				let list = byBlock.get(bId);
				if (list === undefined) {
					list = [{ start: startOff, end: startOff + phraseSpanLen }];
					byBlock.set(bId, list);
				} else {
					list.push({ start: startOff, end: startOff + phraseSpanLen });
				}
			}
			if (nextCandidates.size === 0) return false;
			candidateBlocks = nextCandidates;
			phraseSpansPerItem.push(byBlock);
		}

		if (clause.near === null) {
			return candidateBlocks !== null && candidateBlocks.size > 0;
		}

		for (const bId of candidateBlocks!) {
			const blockSlices = phraseSpansPerItem.map((m) => m.get(bId)!);
			if (satisfiesNearWindow(blockSlices, clause.near)) {
				return true;
			}
		}
		return false;
	}
}
