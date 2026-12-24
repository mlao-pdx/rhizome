import { describe, expect, it } from 'vitest';
import {
	buildProseHierarchyStats,
	extractNoteProse,
	extractProseHierarchy,
	maskMarkdownNoteForProse,
	scanNoteBody,
	scanRhizomeCodeblockExportsAndImports,
} from '../../src/core/scanner';
import {
	initEngineConfig,
	normalizeObsidianMetadata,
	parseSearchQueryPhrase,
	ProseIndex,
} from '../../src/core/search';

const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Failed config init');
const resolvedConfig = cfgRes.config;

function makeDoc(path: string, tags: Array<{ tag: string; start: number; end: number }> = []) {
	return normalizeObsidianMetadata(
		{
			path,
			basename: path.replace(/\.md$/, ''),
			stat: { ctime: 1000, mtime: 2000, size: 128 },
		},
		{
			tags: tags.map((t) => ({
				tag: t.tag,
				position: {
					start: { line: 0, col: t.start, offset: t.start },
					end: { line: 0, col: t.end, offset: t.end },
				},
			})),
		},
		resolvedConfig,
	);
}

describe('Chunk 5.5f: Prose Hierarchy Extraction, Masking & Normalization', () => {
	it('preserves exact hierarchical conservation across paragraphs, headings, callouts, lists, and GFM tables', () => {
		const md = [
			'---',
			'title: Scene One',
			'---',
			'# Chapter One',
			'',
			'First sentence here. Second sentence follows quickly!',
			'',
			'> [!note] Editorial Note',
			'> First quoted paragraph has five words.',
			'>',
			'> Second quoted paragraph has four.',
			'',
			'- Plain bullet one.',
			'- Plain bullet two.',
			'',
			'| Character | Role |',
			'| --- | --- |',
			'| Aragorn | Ranger of the North |',
		].join('\n');

		const extracted = extractNoteProse(md, null, 'en');
		const stats = buildProseHierarchyStats(extracted);
		const direct = extractProseHierarchy(md, null, 'en');

		expect(direct).toEqual({
			words: stats.words,
			sentences: stats.sentences,
			paragraphs: stats.paragraphs,
			sentenceWords: stats.sentenceWords,
			paragraphSentences: stats.paragraphSentences,
		});

		// Heading (2) + Para (3 + 3 = 6) + Callout title (2) + Quote p1 (6) + Quote p2 (5) + List1 (3) + List2 (3) + Table hdr (1 + 1 = 2) + Table row (1 + 4 = 5)
		expect(stats.paragraphs).toBe(9);
		expect(stats.sentences).toBe(stats.sentenceWords.length);
		expect(stats.words).toBe(stats.sentenceWords.reduce((a, b) => a + b, 0));
		expect(stats.paragraphSentences.length).toBe(stats.paragraphs);
		expect(stats.paragraphSentences.flatMap((p) => p.sentenceWords)).toEqual(
			stats.sentenceWords,
		);
		for (const p of stats.paragraphSentences) {
			expect(p.words).toBeGreaterThanOrEqual(1);
			expect(p.sentences).toBeGreaterThanOrEqual(1);
			expect(p.words).toBe(p.sentenceWords.reduce((a, b) => a + b, 0));
		}

		// Frozen contract
		expect(Object.isFrozen(stats)).toBe(true);
		expect(Object.isFrozen(stats.sentenceWords)).toBe(true);
		expect(Object.isFrozen(stats.paragraphSentences)).toBe(true);
		expect(Object.isFrozen(stats.paragraphSentences[0]!)).toBe(true);
	});

	it('wipes piped WikiLink target paths and embeds while counting visible link labels', () => {
		const md =
			'Met [[Characters/Lord of the Rings/Aragorn|Strider]] near ![[map_v2_final.png|600]] and ![diagram](https://example.com/a.png).';
		const masked = maskMarkdownNoteForProse(md).maskedText;
		expect(masked).not.toContain('Characters');
		expect(masked).not.toContain('Aragorn');
		expect(masked).not.toContain('map_v2_final');
		expect(masked).not.toContain('diagram');
		expect(masked).toContain('Strider');

		const stats = extractProseHierarchy(md, null, 'en');
		// "Met Strider near and." -> 4 words, 1 sentence, 1 paragraph
		expect(stats.words).toBe(4);
		expect(stats.sentences).toBe(1);
		expect(stats.paragraphs).toBe(1);
	});

	it('follows CMoS math rules: inline $...$ counts as 1 word (excluded from ProseIndex) and display $$...$$ counts as 0 words', () => {
		const md = [
			'Suppose $E = mc^2 + \\alpha_{\\text{matrix}}$ holds today.',
			'',
			'$$',
			'\\int_0^\\infty e^{-x^2} dx = \\frac{\\sqrt{\\pi}}{2}',
			'$$',
		].join('\n');

		const extracted = extractNoteProse(md, null, 'en');
		const stats = buildProseHierarchyStats(extracted);
		// "Suppose [math] holds today." -> 4 words, 1 sentence, 1 paragraph; display math block dropped
		expect(stats.words).toBe(4);
		expect(stats.sentences).toBe(1);
		expect(stats.paragraphs).toBe(1);

		const index = new ProseIndex();
		index.upsertExtracted('Math.md', extracted);
		const doc = makeDoc('Math.md');
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('matrix').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(false);
	});

	it('excludes tasks and #tags from prose.* counts while keeping task prose indexed in ProseIndex for mentions/search', () => {
		const tagText = '#scene/opening';
		const md = [
			` Dawn broke over Gondor ${tagText}`,
			'',
			'- [x] Foreshadow Aragorn\u2019s return (Due: 2026-05-01) ^task-1',
			'  - Sub-bullet mentioning Gandalf',
		].join('\n');
		const tagStart = md.indexOf(tagText);
		const tagEnd = tagStart + tagText.length;

		const extracted = extractNoteProse(md, null, 'en');
		const stats = buildProseHierarchyStats(extracted);
		// Only "Dawn broke over Gondor" counts in prose.* -> 4 words, 1 sentence, 1 paragraph!
		expect(stats.words).toBe(4);
		expect(stats.sentences).toBe(1);
		expect(stats.paragraphs).toBe(1);

		// Yet ProseIndex STILL indexes "aragorn" and "gandalf" from the task checklist, and search(#scene) still works!
		const index = new ProseIndex();
		index.upsertExtracted('Scene.md', extracted);
		const doc = makeDoc('Scene.md', [{ tag: tagText, start: tagStart, end: tagEnd }]);
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('Aragorn').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('Gandalf').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);
		expect(
			index.matchesDocument(doc, {
				phrases: [{ tokens: parseSearchQueryPhrase('Dawn').tokens }],
				tags: ['scene'],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);
	});

	it('strips inline Markdown formatting, HTML tags, decorative Rhizome spans, and hidden Dataview (key::) while expanding context-free ◊ literals', () => {
		const md = [
			'She whispered _softly_ in **un*believable*ly** ==\u{1F534}urgent== ~~old~~ <u>clear</u> tones.',
			'',
			'%%.hidden:: secret%% %%~mood::%% grim %%%% (secretKey:: visibleVal) [shownKey:: shownVal]',
			'',
			'Title `◊ "Lord Commander" | downcase` and icon `<span class="rhizome-icon"><svg><text>ignored</text></svg></span>` vs dynamic `◊ this.file.name`.',
		].join('\n');

		const stats = extractProseHierarchy(md, null, 'en');
		// Para 1: She(1) whispered(2) softly(3) in(4) unbelievably(5) urgent(6) old(7) clear(8) tones(9) = 9
		// Para 2: grim(1) visibleVal(2) shownKey(3) shownVal(4) = 4
		// Para 3: Title(1) lord(2) commander(3) and(4) icon(5) vs(6) dynamic(7) = 7
		expect(stats.paragraphSentences.map((p) => p.words)).toEqual([9, 4, 7]);
		expect(stats.words).toBe(20);
	});

	it('handles contractions, possessives, CJK words, and table header + body rows without Plane-1 structural churn', () => {
		const md = [
			"Don't forget Aragorn's sword.",
			'',
			'| Header One | Header Two |',
			'| :--- | ---: |',
			'| Cell alpha | Cell beta |',
		].join('\n');

		const stats = extractProseHierarchy(md, null, 'en');
		// Para 1: Don't(1) forget(2) Aragorn's(3) sword(4) -> 1 sentence of 4 words
		// Table Header row: Header One (2) | Header Two (2) -> 1 block, 2 sentences [2, 2]
		// Table Body row: Cell alpha (2) | Cell beta (2) -> 1 block, 2 sentences [2, 2]
		expect(stats.paragraphs).toBe(3);
		expect(stats.paragraphSentences[0]!.sentenceWords).toEqual([4]);
		expect(stats.paragraphSentences[1]!.sentenceWords).toEqual([2, 2]);
		expect(stats.paragraphSentences[2]!.sentenceWords).toEqual([2, 2]);
		expect(stats.words).toBe(12);

		// CJK segmentation
		const jaExtracted = extractNoteProse('猫が静かに走る。犬も走る。', null, 'ja');
		const jaStats = buildProseHierarchyStats(jaExtracted);
		expect(jaStats.sentences).toBe(2);
		expect(jaStats.words).toBeGreaterThanOrEqual(5);

		// Plane-1 coreDigest invariance when editing plain prose (only offsets move; coreDigest stays identical!)
		const scanA = scanNoteBody('Opening paragraph one.\n\n%%.scene:: 1%%', null);
		const scanB = scanNoteBody(
			'Opening paragraph rewritten with many extra words!\n\n%%.scene:: 1%%',
			null,
		);
		const docA = normalizeObsidianMetadata(
			{ path: 'Scene.md', basename: 'Scene', stat: { ctime: 1000, mtime: 2000, size: 40 } },
			{},
			resolvedConfig,
			scanA.inlineProperties,
			undefined,
			scanA.tasks,
		);
		const docB = normalizeObsidianMetadata(
			{ path: 'Scene.md', basename: 'Scene', stat: { ctime: 1000, mtime: 2000, size: 40 } },
			{},
			resolvedConfig,
			scanB.inlineProperties,
			undefined,
			scanB.tasks,
		);
		expect(docA.coreDigest.hex).toBe(docB.coreDigest.hex);
	});

	it('review regressions: handles literal "rhizomemath" next to inline math, snake_case & decomposed Unicode search phrases, quoted "this"/"query" + lower/upper/trim ◊ literals, export | table flags, and linear-time adversarial HTML/brackets', () => {
		// Finding 8: literal "rhizomemath" alongside inline `$x$` must STILL be indexed in ProseIndex!
		const mathMd = 'Formula $x + 1$ mentions rhizomemath explicitly.';
		const mathExt = extractNoteProse(mathMd, null, 'en');
		expect(buildProseHierarchyStats(mathExt).words).toBe(5);
		const mathIdx = new ProseIndex();
		mathIdx.upsertExtracted('M.md', mathExt);
		expect(
			mathIdx.matchesDocument(makeDoc('M.md'), {
				phrases: [{ tokens: parseSearchQueryPhrase('rhizomemath').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);

		// Finding 7: non-CJK search phrases use Intl.Segmenter (`foo_bar` stays 1 word, decomposed `cafe\u0301` normalizes identically)
		const snakeExt = extractNoteProse('Check foo_bar and cafe\u0301 values.', null, 'en');
		const snakeIdx = new ProseIndex();
		snakeIdx.upsertExtracted('S.md', snakeExt);
		expect(
			snakeIdx.matchesDocument(makeDoc('S.md'), {
				phrases: [{ tokens: parseSearchQueryPhrase('foo_bar').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);
		expect(
			snakeIdx.matchesDocument(makeDoc('S.md'), {
				phrases: [{ tokens: parseSearchQueryPhrase('cafe\u0301').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);

		// Finding 11: context-free `◊` literals containing "this"/"query" and `lower`/`upper`/`trim` filters
		const inlineStats = extractProseHierarchy(
			'`◊ "this morning" | upper` and `◊ "  query plan  " | trim | lower`.',
			null,
			'en',
		);
		expect(inlineStats.words).toBe(5);

		// Finding 10: export scanner marks `usesProse` / `usesMentions` on `| table`
		const expScan = scanRhizomeCodeblockExportsAndImports(
			'{% query q %}#note{% endquery %}{% export (query.q | table) as tbl %}',
			1,
		);
		expect(expScan.usesProse).toBe(true);
		expect(expScan.usesMentions).toBe(true);

		// Finding 5 & 6: linear-time completion on pathological unclosed HTML/SVG/span tags and `[[` / `![` brackets
		const adversarial = [
			'<svg>'.repeat(800) + '<span class="' + 'rhizome-icon '.repeat(800),
			'<div ' + ' '.repeat(3000) + 'unclosed',
			'[['.repeat(2000) + '![alt]('.repeat(1000) + ' realword',
		].join('\n\n');
		const t0 = performance.now();
		const advStats = extractProseHierarchy(adversarial, null, 'en');
		expect(performance.now() - t0).toBeLessThan(250);
		expect(advStats.words).toBeGreaterThanOrEqual(1);
	});
});
