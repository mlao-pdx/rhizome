import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	initEngineConfig,
	normalizeObsidianMetadata,
	packProsePosting,
	parseSearchQueryPhrase,
	processProseTerm,
	ProseIndex,
	ProseRadixTrie,
	resolveFuzzyEditPolicy,
	unpackProseBlockId,
	unpackProseOffsetInBlock,
	type CompiledProseSearchClause,
	type ReadonlyTermPostingMap,
} from '../../src/core/search';
import { assertProperty } from '../support/assertProperty';

/** Optimal String Alignment (OSA) Damerau-Levenshtein distance matching `ProseRadixTrie.collectFuzzy`. */
function osaDamerauLevenshtein(a: string, b: string): number {
	const m = a.length;
	const n = b.length;
	const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
	for (let i = 0; i <= m; i++) dp[i]![0] = i;
	for (let j = 0; j <= n; j++) dp[0]![j] = j;
	for (let i = 1; i <= m; i++) {
		for (let j = 1; j <= n; j++) {
			const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
			let best = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost);
			if (
				i >= 2 &&
				j >= 2 &&
				a.charCodeAt(i - 1) === b.charCodeAt(j - 2) &&
				a.charCodeAt(i - 2) === b.charCodeAt(j - 1)
			) {
				best = Math.min(best, dp[i - 2]![j - 2]! + 1);
			}
			dp[i]![j] = best;
		}
	}
	return dp[m]![n]!;
}

function bruteForceFuzzyMatches(cand: string, queryTerm: string): boolean {
	const policy = resolveFuzzyEditPolicy(queryTerm);
	if (policy.maxEdits === 0) return cand === queryTerm;
	if (policy.requireFirstCharMatch && cand[0] !== queryTerm[0]) return false;
	return osaDamerauLevenshtein(cand, queryTerm) <= policy.maxEdits;
}

function bruteForceBlockMatch(
	blocksWords: ReadonlyArray<readonly (string | null)[]>,
	clause: CompiledProseSearchClause,
): boolean {
	for (const block of blocksWords) {
		const itemSpans: Array<Array<{ start: number; end: number }>> = [];
		let blockOk = true;

		for (const item of clause.phrases) {
			if (item.tokens.length === 0) {
				blockOk = false;
				break;
			}
			const firstRel = item.tokens[0]!.relOffset;
			const spanLen = item.tokens[item.tokens.length - 1]!.relOffset - firstRel;
			const spans: Array<{ start: number; end: number }> = [];

			for (let anchor = 0; anchor < block.length; anchor++) {
				let allTokOk = true;
				for (const tok of item.tokens) {
					const pos = anchor + (tok.relOffset - firstRel);
					const cand = block[pos];
					if (cand === undefined || cand === null) {
						allTokOk = false;
						break;
					}
					const matched = tok.prefix
						? cand.startsWith(tok.term)
						: !clause.fuzzy
							? cand === tok.term
							: bruteForceFuzzyMatches(cand, tok.term);
					if (!matched) {
						allTokOk = false;
						break;
					}
				}
				if (allTokOk) {
					spans.push({ start: anchor, end: anchor + spanLen });
				}
			}

			if (spans.length === 0) {
				blockOk = false;
				break;
			}
			itemSpans.push(spans);
		}

		if (!blockOk) continue;
		if (clause.near === null) return true;

		// Exhaustive Cartesian check over itemSpans in this block
		const checkTuple = (idx: number, minS: number, maxE: number): boolean => {
			if (idx === itemSpans.length) {
				return maxE - minS <= clause.near!;
			}
			for (const s of itemSpans[idx]!) {
				if (checkTuple(idx + 1, Math.min(minS, s.start), Math.max(maxE, s.end))) {
					return true;
				}
			}
			return false;
		};
		if (checkTuple(0, Infinity, -Infinity)) {
			return true;
		}
	}
	return false;
}

describe('Prose Index Properties', () => {
	it('packs 30-bit SMI postings reversibly within [0, 2^30 - 1]', async () => {
		await assertProperty(
			'search/prose-index__30bit-smi-packing',
			fc.property(
				fc.integer({ min: -10, max: 30_000 }),
				fc.integer({ min: -10, max: 100_000 }),
				(b, o) => {
					const packed = packProsePosting(b, o);
					expect(Number.isSafeInteger(packed)).toBe(true);
					expect(packed).toBeGreaterThanOrEqual(0);
					expect(packed).toBeLessThanOrEqual(0x3fffffff);
					expect(unpackProseBlockId(packed)).toBe(Math.max(0, Math.min(0x3fff, b)));
					expect(unpackProseOffsetInBlock(packed)).toBe(Math.max(0, Math.min(0xffff, o)));
				},
			),
		);
	});

	it('matches brute-force per-block phrase, prefix, fuzzy, stopword-gap, and near: N evaluation', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('config failed');
		const doc = normalizeObsidianMetadata(
			{ path: 'Prop.md', basename: 'Prop', stat: { ctime: 100, mtime: 200, size: 50 } },
			{},
			cfgRes.config,
		);

		const vocab = [
			'map',
			'nap',
			'stone',
			'stnoe',
			'ending',
			'neidng',
			'synaptic',
			'plasticity',
			'memory',
			'hippocampal',
			'consolidation',
			'cnosloidatoin',
			'xnosloidaton',
			'receptor',
			'neuron',
			'the',
			'of',
			'in',
			'will',
			'still',
		] as const;

		const blockArb = fc.array(fc.constantFrom(...vocab), { minLength: 1, maxLength: 10 });
		const noteBlocksArb = fc.array(blockArb, { minLength: 1, maxLength: 4 });

		const queryPhraseArb = fc.constantFrom(
			'map',
			'stone',
			'neidng',
			'synaptic',
			'plasticity',
			'synaptic of plasticity',
			'hippo*',
			'memry',
			'consolidation',
			'cnosloidatoin',
			'will still',
			'neuron',
		);

		const clauseSpecArb = fc.record({
			rawPhrases: fc.array(queryPhraseArb, { minLength: 1, maxLength: 3 }),
			near: fc.constantFrom<number | null>(null, 1, 2, 4, 8),
			fuzzy: fc.boolean(),
		});

		await assertProperty(
			'search/prose-index__differential-oracle-equivalence',
			fc.property(noteBlocksArb, clauseSpecArb, (blocks, spec) => {
				// Join words inside a block with a mix of spaces and single newlines (hard wraps),
				// and separate distinct blocks with `\n\n`.
				const md = blocks
					.map((words) =>
						words.map((w, idx) => (idx > 0 && idx % 4 === 0 ? `\n${w}` : w)).join(' '),
					)
					.join('\n\n');

				const index = new ProseIndex();
				index.upsertNote('Prop.md', md);

				const clause: CompiledProseSearchClause = {
					phrases: spec.rawPhrases.map((p) => ({
						tokens: parseSearchQueryPhrase(p).tokens,
					})),
					tags: [],
					near: spec.near,
					fuzzy: spec.fuzzy,
				};

				const processedBlocks = blocks.map((words) =>
					words.map((w) => processProseTerm(w)),
				);

				expect(index.matchesDocument(doc, clause)).toBe(
					bruteForceBlockMatch(processedBlocks, clause),
				);
			}),
		);
	});

	it('collectFuzzy matches exhaustive OSA Damerau-Levenshtein across compressed radix splits and 0..3 budgets', async () => {
		const alpha = ['a', 'b', 'c', 'd', 'e', 'i', 'n', 'g', 's', 't'] as const;
		const wordArb = fc
			.array(fc.constantFrom(...alpha), { minLength: 2, maxLength: 15 })
			.map((chars) => chars.join(''));
		const dictArb = fc.uniqueArray(wordArb, { minLength: 1, maxLength: 40 });
		const maxEditsArb = fc.constantFrom<0 | 1 | 2 | 3>(0, 1, 2, 3);

		await assertProperty(
			'search/prose-radix-trie__osa-damerau-levenshtein-oracle',
			fc.property(
				dictArb,
				wordArb,
				maxEditsArb,
				fc.boolean(),
				(dict, query, maxEdits, lockFirst) => {
					const trie = new ProseRadixTrie();
					dict.forEach((term, idx) => {
						trie.setPosting(term, idx + 1, 1);
					});

					const out: ReadonlyTermPostingMap[] = [];
					trie.collectFuzzy(query, maxEdits, out, lockFirst);
					const actualDocIds = new Set<number>();
					for (const m of out) {
						for (const docId of m.keys()) actualDocIds.add(docId);
					}

					const expectedDocIds = new Set<number>();
					dict.forEach((term, idx) => {
						const matches =
							maxEdits === 0
								? term === query
								: (!lockFirst || term[0] === query[0]) &&
									osaDamerauLevenshtein(term, query) <= maxEdits;
						if (matches) expectedDocIds.add(idx + 1);
					});

					expect(actualDocIds).toEqual(expectedDocIds);
				},
			),
		);
	});
});
