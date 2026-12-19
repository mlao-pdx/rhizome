import { describe, expect, it } from 'vitest';
import {
	ENGLISH_PROSE_STOPWORDS,
	extractNoteProse,
	initEngineConfig,
	normalizeObsidianMetadata,
	packProsePosting,
	parseSearchQueryPhrase,
	processProseTerm,
	ProseIndex,
	unpackProseBlockId,
	unpackProseOffsetInBlock,
} from '../../src/core/search';

describe('Prose Tokenizer, Stopwords & Query Phrase Wildcards', () => {
	it('retains polysemous content words while dropping closed-class stopwords and noise', () => {
		for (const retained of ['will', 'can', 'may', 'well', 'right', 'back', 'still']) {
			expect(ENGLISH_PROSE_STOPWORDS.has(retained)).toBe(false);
			expect(processProseTerm(retained)).toBe(retained);
		}
		expect(ENGLISH_PROSE_STOPWORDS.size).toBeGreaterThanOrEqual(160);
		expect(ENGLISH_PROSE_STOPWORDS.size).toBeLessThanOrEqual(230);

		expect(processProseTerm('the')).toBeNull();
		expect(processProseTerm('x')).toBeNull();
		expect(processProseTerm('a'.repeat(33))).toBeNull();
		expect(processProseTerm('2026')).toBeNull();
		expect(processProseTerm('81566f6adeadbeef')).toBeNull();
		expect(processProseTerm('utf16')).toBe('utf16');
		expect(processProseTerm('Plasticity')).toBe('plasticity');
	});

	it('validates prefix wildcards and emits diagnostics for **, leading *, interior *, and short stems', () => {
		const valid = parseSearchQueryPhrase('neuro* of the plasticity');
		expect(valid.ok).toBe(true);
		expect(valid.diagnostics).toEqual([]);
		expect(valid.tokens).toEqual([
			{ term: 'neuro', relOffset: 0, prefix: true },
			{ term: 'plasticity', relOffset: 3, prefix: false },
		]);

		const redundant = parseSearchQueryPhrase('neuro**');
		expect(redundant.ok).toBe(true);
		expect(redundant.tokens).toEqual([{ term: 'neuro', relOffset: 0, prefix: true }]);
		expect(redundant.diagnostics).toEqual([
			{
				kind: 'REDUNDANT_PREFIX_WILDCARD',
				rawFragment: 'neuro**',
				collapsedStem: 'neuro*',
			},
		]);

		expect(parseSearchQueryPhrase('*italics*')).toEqual(
			expect.objectContaining({
				ok: false,
				diagnostics: [expect.objectContaining({ kind: 'LEADING_WILDCARD' })],
			}),
		);
		expect(parseSearchQueryPhrase('**bold**')).toEqual(
			expect.objectContaining({
				ok: false,
				diagnostics: [expect.objectContaining({ kind: 'LEADING_WILDCARD' })],
			}),
		);
		expect(parseSearchQueryPhrase('con*solidat')).toEqual(
			expect.objectContaining({
				ok: false,
				diagnostics: [expect.objectContaining({ kind: 'INTERIOR_WILDCARD' })],
			}),
		);
		expect(parseSearchQueryPhrase('*')).toEqual(
			expect.objectContaining({
				ok: false,
				diagnostics: [expect.objectContaining({ kind: 'SHORT_PREFIX_STEM' })],
			}),
		);
		expect(parseSearchQueryPhrase('c*')).toEqual(
			expect.objectContaining({
				ok: false,
				diagnostics: [expect.objectContaining({ kind: 'SHORT_PREFIX_STEM' })],
			}),
		);
		expect(parseSearchQueryPhrase('   ')).toEqual(
			expect.objectContaining({
				ok: false,
				diagnostics: [expect.objectContaining({ kind: 'EMPTY_PHRASE' })],
			}),
		);
	});
});

describe('Prose Extractor & Positional ProseIndex', () => {
	const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!cfgRes.ok) throw new Error('Failed config init');
	const config = cfgRes.config;

	function makeDoc(
		path: string,
		tags: Array<{ tag: string; start?: number; end?: number }> = [],
	) {
		return normalizeObsidianMetadata(
			{
				path,
				basename: path.replace(/\.md$/, ''),
				stat: { ctime: 1000, mtime: 2000, size: 256 },
			},
			{
				frontmatter: {
					tags: tags.filter((t) => t.start === undefined).map((t) => t.tag),
				},
				tags: tags
					.filter((t) => t.start !== undefined && t.end !== undefined)
					.map((t) => ({
						tag: t.tag.startsWith('#') ? t.tag : `#${t.tag}`,
						position: {
							start: { line: 0, col: t.start!, offset: t.start! },
							end: { line: 0, col: t.end!, offset: t.end! },
						},
					})),
			},
			config,
		);
	}

	it('masks frontmatter, rhizome/code fences, math, inline code, comments, data URIs, and link URLs', () => {
		const md = [
			'---',
			'secret_frontmatter: hidden_yaml_token',
			'---',
			'Visible intro with [Readable Label](https://hidden-domain.example/secretpath) and `inline_code_token`.',
			'',
			'```rhizome',
			'{% query q %}search("self_loop_token"){% endquery %}',
			'```',
			'',
			'%% obsidian_comment_token %% <!-- html_comment_token --> $math_inline$ $$math_display$$',
			'',
			'Embedded data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAUA payload.',
		].join('\n');

		const index = new ProseIndex();
		index.upsertNote('Note.md', md);
		const doc = makeDoc('Note.md');

		const matchesSingle = (phrase: string): boolean => {
			const parsed = parseSearchQueryPhrase(phrase);
			return index.matchesDocument(doc, {
				phrases: [{ tokens: parsed.tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			});
		};

		expect(matchesSingle('Visible intro')).toBe(true);
		expect(matchesSingle('Readable Label')).toBe(true);
		expect(matchesSingle('Embedded payload')).toBe(true);
		expect(matchesSingle('iVBORw0KGgoAAAANSUhEUgAAAAUA')).toBe(false);

		for (const maskedOut of [
			'hidden_yaml_token',
			'secretpath',
			'inline_code_token',
			'self_loop_token',
			'obsidian_comment_token',
			'html_comment_token',
			'math_inline',
			'math_display',
		]) {
			expect(matchesSingle(maskedOut)).toBe(false);
		}
	});

	it('preserves stopword gaps, hard-wrapped paragraph phrases, SMI singleton storage, and block boundaries', () => {
		const md = [
			'State of the art synaptic',
			'plasticity mechanisms.',
			'',
			'Plasticity in a second separate paragraph.',
		].join('\n');

		const index = new ProseIndex();
		index.upsertNote('Brain.md', md);
		const doc = makeDoc('Brain.md');

		// Singleton vs multi-occurrence SMI representation check
		const singletonPosting = index.inspectPosting('Brain.md', 'mechanisms');
		expect(typeof singletonPosting).toBe('number');
		expect(singletonPosting as number).toBeLessThanOrEqual(0x3fffffff);

		const multiPosting = index.inspectPosting('Brain.md', 'plasticity');
		expect(multiPosting).toBeInstanceOf(Uint32Array);
		expect((multiPosting as Uint32Array).length).toBe(2);

		// Stopword gap preserved: "state of the art" has art at +3, so "state art" (+1) does NOT match!
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('state of the art').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('state art').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(false);

		// Hard-wrapped line inside paragraph 0 matches seamlessly
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('synaptic plasticity').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);

		// Multi-item co-locality requires SAME blockId: "mechanisms" (block 0) + "separate" (block 1) -> false
		expect(
			index.matchesDocument(doc, {
				phrases: [
					{ tokens: parseSearchQueryPhrase('mechanisms').tokens },
					{ tokens: parseSearchQueryPhrase('separate').tokens },
				],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(false);
	});

	it('evaluates near: N, prefix stems, fuzzy Levenshtein (only on unstarred words), and inline #tag co-locality', () => {
		const block0 = 'Consolidation of hippocampal memory traces during sleep #neuro/memory';
		const block1 = 'Unrelated grocery list #chore';
		const md = `${block0}\n\n${block1}`;
		const tag0Start = md.indexOf('#neuro/memory');
		const tag0End = tag0Start + '#neuro/memory'.length;
		const tag1Start = md.indexOf('#chore');
		const tag1End = tag1Start + '#chore'.length;

		const index = new ProseIndex();
		index.upsertNote('Sleep.md', md);
		const doc = makeDoc('Sleep.md', [
			{ tag: 'frontmatterOnly' },
			{ tag: '#neuro/memory', start: tag0Start, end: tag0End },
			{ tag: '#chore', start: tag1Start, end: tag1End },
		]);

		// Prefix stem + hierarchical inline #neuro tag in same block 0
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('consolidat*').tokens }],
				tags: ['neuro'],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);

		// Inline #chore is in block 1, NOT block 0 -> co-locality fails!
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('hippocampal').tokens }],
				tags: ['chore'],
				near: null,
				fuzzy: false,
			}),
		).toBe(false);

		// Frontmatter-only tag has no inline span -> co-locality fails!
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('hippocampal').tokens }],
				tags: ['frontmatteronly'],
				near: null,
				fuzzy: false,
			}),
		).toBe(false);

		// near: N window check: "consolidation" (0), "of" (1), "hippocampal" (2), "memory" (3), "traces" (4), "during" (5), "sleep" (6)
		expect(
			index.matchesDocument(doc, {
				phrases: [
					{ tokens: parseSearchQueryPhrase('consolidation').tokens },
					{ tokens: parseSearchQueryPhrase('memory').tokens },
				],
				tags: [],
				near: 3,
				fuzzy: false,
			}),
		).toBe(true);
		expect(
			index.matchesDocument(doc, {
				phrases: [
					{ tokens: parseSearchQueryPhrase('consolidation').tokens },
					{ tokens: parseSearchQueryPhrase('sleep').tokens },
				],
				tags: [],
				near: 3,
				fuzzy: false,
			}),
		).toBe(false);

		// Fuzzy OSA Damerau-Levenshtein on unstarred words, NOT on starred prefix stems
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('hippocampl').tokens }], // 1 deletion
				tags: [],
				near: null,
				fuzzy: true,
			}),
		).toBe(true);
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('hippocmpal').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(false);
		// Starred prefix stem `hippx*` must NOT fuzzy-expand even when fuzzy: true
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('hippx*').tokens }],
				tags: [],
				near: null,
				fuzzy: true,
			}),
		).toBe(false);
	});

	it('applies length-scaled 0..3 OSA Damerau-Levenshtein transpositions and 12+-char first-letter lock', () => {
		const index = new ProseIndex();
		index.upsertNote('Typos.md', 'Map stone ending synaptic consolidation.');
		const doc = makeDoc('Typos.md');

		const check = (phrase: string, fuzzy = true): boolean =>
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase(phrase).tokens }],
				tags: [],
				near: null,
				fuzzy,
			});

		// <= 3 chars ("map"): 0 edits even with fuzzy: true
		expect(check('map')).toBe(true);
		expect(check('nap')).toBe(false);
		expect(check('pam')).toBe(false);

		// 4..5 chars ("stone"): up to 1 OSA edit (including adjacent swap)
		expect(check('stnoe')).toBe(true); // 1 transposition on 5-char word
		expect(check('stne')).toBe(true); // 1 deletion on 4-char query
		expect(check('tsnoe')).toBe(false); // 2 transpositions on 5-char query -> rejected

		// 6..11 chars ("ending", 6 chars; "synaptic", 8 chars): up to 2 OSA edits
		expect(check('endnig')).toBe(true); // 1 transposition on 6-char word
		expect(check('neidng')).toBe(true); // 2 transpositions (e-n + d-i) on 6-char "ending"!
		expect(check('neidngs')).toBe(false); // 3 edits from "ending" -> rejected
		expect(check('ysnatpic')).toBe(true); // 2 transpositions on 8-char "synaptic"
		expect(check('synatpci')).toBe(true); // 2 transpositions
		expect(check('synatpix')).toBe(true); // 1 transposition (t-p) + 1 substitution (c->x) = 2 edits
		expect(check('synxxtxx')).toBe(false); // 4 edits -> false

		// 12+ chars ("consolidation", 13 chars): up to 3 OSA edits WHEN first character matches
		expect(check('cnosloidatoin')).toBe(true); // 3 transpositions, length 13, same leading 'c'
		expect(check('consolxdytion')).toBe(true); // 2 substitutions ('i'->'x', 'a'->'y') + 1 deletion = 3 edits, length 13
		expect(check('consolxdyzion')).toBe(true); // 3 substitutions ('i'->'x', 'a'->'y', 't'->'z'), length 13
		expect(check('xnosolidation')).toBe(false); // 2 edits on 13-char query, but leading 'x' != 'c' -> rejected by 12+-char first-letter lock!
		expect(check('cnsldtn')).toBe(false); // > 3 edits -> rejected
	});

	it('supports O(1) rename, delete tombstones, vacuum compaction, and 30-bit clamping', () => {
		const index = new ProseIndex();
		const extracted = extractNoteProse('Unique alpha beta prose.');
		expect(index.upsertExtracted('Old.md', extracted)).toBe(true);
		// Idempotent digest no-op
		expect(index.upsertExtracted('Old.md', extracted)).toBe(false);

		expect(index.rename('Old.md', 'New.md')).toBe(true);
		expect(index.has('Old.md')).toBe(false);
		expect(index.has('New.md')).toBe(true);
		expect(
			index.matchesDocument(makeDoc('New.md'), {
				phrases: [{ tokens: parseSearchQueryPhrase('alpha beta').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);

		expect(index.delete('New.md')).toBe(true);
		expect(index.tombstoneCount).toBe(1);
		expect(
			index.matchesDocument(makeDoc('New.md'), {
				phrases: [{ tokens: parseSearchQueryPhrase('alpha beta').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(false);

		index.vacuum();
		expect(index.tombstoneCount).toBe(0);
		expect(index.termCount).toBe(0);

		const maxPacked = packProsePosting(999_999, 999_999);
		expect(maxPacked).toBe(0x3fffffff);
		expect(unpackProseBlockId(maxPacked)).toBe(0x3fff);
		expect(unpackProseOffsetInBlock(maxPacked)).toBe(0xffff);
	});
});
