import { describe, expect, it } from 'vitest';
import {
	classify,
	compileClassifierSelector,
	isOrderedContextSubsequence,
	MAX_CLASSIFIER_OUTCOMES,
	normalizeQueryWhitespace,
	splitLinearContextPath,
} from '../../src/core/scanner';
import { initEngineConfig, normalizeObsidianMetadata } from '../../src/core/search';

describe('Classifier Algebra: classify()', () => {
	it('parses plain words, interior spaces, and trims only unescaped U+0020 edge spaces', () => {
		expect(classify('due date')).toEqual({
			ok: true,
			entries: [{ key: 'due date', contexts: [] }],
		});
		expect(classify('  a  b  ')).toEqual({
			ok: true,
			entries: [{ key: 'a  b', contexts: [] }],
		});
		expect(classify('( a )')).toEqual({
			ok: true,
			entries: [{ key: 'a', contexts: [] }],
		});
		// U+00A0 non-breaking space is an ordinary name character, never trimmed
		expect(classify('\u00A0key\u00A0')).toEqual({
			ok: true,
			entries: [{ key: '\u00A0key\u00A0', contexts: [] }],
		});
		// Colons, quotes, and keywords are ordinary characters
		expect(classify('a:b::"null":\'nil\'')).toEqual({
			ok: true,
			entries: [{ key: 'a:b::"null":\'nil\'', contexts: [] }],
		});
	});

	it('handles escape units, escaped spaces, and the \\| pipe exception', () => {
		expect(classify('\\ a\\ ')).toEqual({
			ok: true,
			entries: [{ key: ' a ', contexts: [] }],
		});
		expect(classify('a \\ ')).toEqual({
			ok: true,
			entries: [{ key: 'a  ', contexts: [] }],
		});
		expect(classify('due\\ (date|time)')).toEqual({
			ok: true,
			entries: [
				{ key: 'due date', contexts: [] },
				{ key: 'due time', contexts: [] },
			],
		});
		// Backslash before unreserved char is dropped
		expect(classify('a\\b\\c')).toEqual({
			ok: true,
			entries: [{ key: 'abc', contexts: [] }],
		});
		// Escaped reserved chars become literal
		expect(classify('a\\>b\\(c\\)\\\\d')).toEqual({
			ok: true,
			entries: [{ key: 'a>b(c)\\d', contexts: [] }],
		});
		// \| is alternate operator (table-safe pipe), NOT literal pipe
		expect(classify('book \\| author > primary \\| secondary')).toEqual({
			ok: true,
			entries: [
				{ key: 'book', contexts: [] },
				{ key: 'author', contexts: ['primary'] },
				{ key: 'secondary', contexts: [] },
			],
		});
		// \\| is escaped literal backslash followed by alternate operator |
		expect(classify('a\\\\|b')).toEqual({
			ok: true,
			entries: [
				{ key: 'a\\', contexts: [] },
				{ key: 'b', contexts: [] },
			],
		});
	});

	it('rejects control characters, trailing escapes, unmatched parens, and empty results', () => {
		expect(classify('a\tb')).toEqual(
			expect.objectContaining({ ok: false, reason: 'control-character' }),
		);
		expect(classify('a\\\nb')).toEqual(
			expect.objectContaining({ ok: false, reason: 'control-character' }),
		);
		expect(classify('a\u0000b')).toEqual(
			expect.objectContaining({ ok: false, reason: 'control-character' }),
		);
		expect(classify('a\u0085b')).toEqual(
			expect.objectContaining({ ok: false, reason: 'control-character' }),
		);
		expect(classify('abc\\')).toEqual(
			expect.objectContaining({ ok: false, reason: 'trailing-escape' }),
		);
		expect(classify('a(b')).toEqual(
			expect.objectContaining({ ok: false, reason: 'unmatched-paren' }),
		);
		expect(classify('a)b')).toEqual(
			expect.objectContaining({ ok: false, reason: 'unmatched-paren' }),
		);
		expect(classify('')).toEqual(
			expect.objectContaining({ ok: false, reason: 'empty-entries' }),
		);
		expect(classify('   ')).toEqual(
			expect.objectContaining({ ok: false, reason: 'empty-entries' }),
		);
		expect(classify('() | > ')).toEqual(
			expect.objectContaining({ ok: false, reason: 'empty-entries' }),
		);
	});

	it('respects precedence () > concatenation > > > | and missing operands', () => {
		// Adjacency trims unescaped space before '('
		expect(classify('a (b)')).toEqual({
			ok: true,
			entries: [{ key: 'ab', contexts: [] }],
		});
		// Optional context suffix via concatenation: a(>b|) -> (a, [b]) and (a, [])
		expect(classify('a(>b|)')).toEqual({
			ok: true,
			entries: [
				{ key: 'a', contexts: ['b'] },
				{ key: 'a', contexts: [] },
			],
		});
		// Cartesian product ordering: left outer/slowest, right inner/fastest
		expect(classify('(Frodo | Sam) > (Act 1 | Act 2)')).toEqual({
			ok: true,
			entries: [
				{ key: 'Frodo', contexts: ['Act 1'] },
				{ key: 'Frodo', contexts: ['Act 2'] },
				{ key: 'Sam', contexts: ['Act 1'] },
				{ key: 'Sam', contexts: ['Act 2'] },
			],
		});
	});

	it('enforces the 32 raw-outcome cap before normalization and deduplicates case-sensitively', () => {
		// 2^5 = 32 raw outcomes -> allowed (even when all normalize to 'a')
		const exact32 = '(a|a)>(b|b)>(c|c)>(d|d)>(e|e)';
		const res32 = classify(exact32);
		expect(res32.ok).toBe(true);
		if (res32.ok) {
			expect(res32.entries).toEqual([{ key: 'a', contexts: ['b', 'c', 'd', 'e'] }]);
		}

		// 32 + 1 = 33 raw outcomes -> rejected
		expect(classify(`${exact32} | z`)).toEqual(
			expect.objectContaining({ ok: false, reason: 'too-many-outcomes' }),
		);
		expect(MAX_CLASSIFIER_OUTCOMES).toBe(32);

		// Case-sensitive context deduplication within an entry, preserving key==context
		expect(classify('a > b > c > b > B > a')).toEqual({
			ok: true,
			entries: [{ key: 'a', contexts: ['b', 'c', 'B', 'a'] }],
		});

		// Case-sensitive entry deduplication across outcomes
		expect(classify('rating > book | rating > book | rating > Book')).toEqual({
			ok: true,
			entries: [
				{ key: 'rating', contexts: ['book'] },
				{ key: 'rating', contexts: ['Book'] },
			],
		});
	});
});

describe('Classifier Selector Mode: compileClassifierSelector()', () => {
	it('normalizes unescaped query whitespace while still rejecting escaped control chars', () => {
		expect(normalizeQueryWhitespace('Frodo >\n\t(Inciting Incident |\r\n Hero Moment)')).toBe(
			'Frodo > (Inciting Incident |  Hero Moment)',
		);
		const multiLine = compileClassifierSelector(
			'Frodo >\n\t(Inciting Incident |\r\n Hero Moment)',
		);
		expect(multiLine.ok).toBe(true);
		if (multiLine.ok) {
			expect(
				multiLine.selector.matches({
					key: 'frodo',
					contexts: ['Act 1', 'inciting incident'],
				}),
			).toBe(true);
		}

		// Escaped control character still fails
		expect(compileClassifierSelector('Frodo > \\\nHero')).toEqual(
			expect.objectContaining({ ok: false, reason: 'control-character' }),
		);
	});

	it('rejects leading empty keys .( > X) in Pass 1 while allowing * > X and optional trailing contexts', () => {
		expect(compileClassifierSelector(' > Inciting Incident')).toEqual(
			expect.objectContaining({ ok: false, reason: 'leading-empty-key' }),
		);
		expect(compileClassifierSelector('Frodo | > Sam')).toEqual(
			expect.objectContaining({ ok: false, reason: 'leading-empty-key' }),
		);
		expect(compileClassifierSelector('( > X )')).toEqual(
			expect.objectContaining({ ok: false, reason: 'leading-empty-key' }),
		);

		// Concatenation `a(> X)` has non-empty key `a`
		const concatOk = compileClassifierSelector('a(> X)');
		expect(concatOk.ok).toBe(true);
		if (concatOk.ok) {
			expect(concatOk.selector.matches({ key: 'a', contexts: ['x'] })).toBe(true);
			expect(concatOk.selector.matches({ key: 'a', contexts: [] })).toBe(false);
		}

		// Standalone `*` wildcard matches any key or context segment
		const wild = compileClassifierSelector(' * > Inciting Incident ');
		expect(wild.ok).toBe(true);
		if (wild.ok) {
			expect(wild.selector.hasWildcardKey).toBe(true);
			expect(
				wild.selector.matches({ key: 'frodo', contexts: ['Scene 1', 'Inciting Incident'] }),
			).toBe(true);
			expect(wild.selector.matches({ key: 'frodo', contexts: ['Resolution'] })).toBe(false);
		}

		// Escaped `\*` is literal `*`, not wildcard
		const escapedStar = compileClassifierSelector('\\* > Inciting Incident');
		expect(escapedStar.ok).toBe(true);
		if (escapedStar.ok) {
			expect(escapedStar.selector.hasWildcardKey).toBe(false);
			expect(
				escapedStar.selector.matches({ key: '*', contexts: ['Inciting Incident'] }),
			).toBe(true);
			expect(
				escapedStar.selector.matches({ key: 'frodo', contexts: ['Inciting Incident'] }),
			).toBe(false);
		}
	});

	it('evaluates DAG selectors above 32 outcomes and nested right-grouped > chains', () => {
		// 4 * 4 * 4 = 64 outcomes (> 32)
		const expr64 =
			'(Frodo | Sam | Merry | Pippin) > (Act 1 | Act 2 | Act 3 | Act 4) > (Seed | Intrigue | Climax | Payoff)';
		expect(classify(expr64)).toEqual(
			expect.objectContaining({ ok: false, reason: 'too-many-outcomes' }),
		);

		const selRes = compileClassifierSelector(expr64);
		expect(selRes.ok).toBe(true);
		if (!selRes.ok) return;

		expect(selRes.selector.literalKeys.map((k) => k.lowerKey)).toEqual([
			'frodo',
			'sam',
			'merry',
			'pippin',
		]);
		expect(
			selRes.selector.matches({
				key: 'pippin',
				contexts: ['Prologue', 'act 3', 'Sub-plot', 'climax'],
			}),
		).toBe(true);
		expect(
			selRes.selector.matches({
				key: 'pippin',
				contexts: ['climax', 'act 3'], // wrong order
			}),
		).toBe(false);

		// Right-nested `a > (b > c)` topological order test
		const rightNested = compileClassifierSelector('Frodo > (Act 2 > Climax)');
		expect(rightNested.ok).toBe(true);
		if (rightNested.ok) {
			expect(
				rightNested.selector.matches({ key: 'frodo', contexts: ['Act 2', 'Climax'] }),
			).toBe(true);
			expect(rightNested.selector.matches({ key: 'frodo', contexts: ['Act 2'] })).toBe(false);
		}
	});

	it('checks case-insensitive ordered context subsequences with wildcards', () => {
		expect(
			isOrderedContextSubsequence(
				['Act 1', 'Shire', 'Inciting Incident'],
				[
					{ wildcard: true, text: '*' },
					{
						wildcard: false,
						text: 'Inciting Incident',
						keyLower: 'inciting incident',
						contextLower: 'inciting incident',
					},
				],
			),
		).toBe(true);
		expect(
			isOrderedContextSubsequence(
				['Inciting Incident'],
				[
					{ wildcard: true, text: '*' },
					{
						wildcard: false,
						text: 'Inciting Incident',
						keyLower: 'inciting incident',
						contextLower: 'inciting incident',
					},
				],
			),
		).toBe(false);
	});
});

describe('Linear Context Path: splitLinearContextPath()', () => {
	it('preserves parentheses and pipes literally while splitting strictly on unescaped >', () => {
		expect(splitLinearContextPath('Cost (USD)')).toEqual({
			ok: true,
			entries: [{ key: 'Cost (USD)', contexts: [] }],
		});
		expect(splitLinearContextPath('A | B')).toEqual({
			ok: true,
			entries: [{ key: 'A | B', contexts: [] }],
		});
		expect(splitLinearContextPath('  Cost (USD)  >  Q1 (est) | actual  ')).toEqual({
			ok: true,
			entries: [{ key: 'Cost (USD)', contexts: ['Q1 (est) | actual'] }],
		});
	});

	it('deduplicates contexts case-sensitively, drops empty > segments, and resolves escapes', () => {
		expect(splitLinearContextPath('a > > b > c > b > B')).toEqual({
			ok: true,
			entries: [{ key: 'a', contexts: ['b', 'c', 'B'] }],
		});
		expect(splitLinearContextPath('a > a')).toEqual({
			ok: true,
			entries: [{ key: 'a', contexts: ['a'] }],
		});
		expect(splitLinearContextPath(String.raw`\ a\  > x \> y > p \\ q > m \| n`)).toEqual({
			ok: true,
			entries: [{ key: ' a ', contexts: ['x > y', String.raw`p \ q`, 'm | n'] }],
		});
	});

	it('rejects control characters, trailing escapes, and empty entries', () => {
		expect(splitLinearContextPath('a\tb')).toEqual({
			ok: false,
			reason: 'control-character',
			message: 'Classifier cannot contain Unicode control characters.',
		});
		expect(splitLinearContextPath('a\\\nb')).toEqual({
			ok: false,
			reason: 'control-character',
			message: 'Classifier cannot contain Unicode control characters.',
		});
		expect(splitLinearContextPath('trailing\\')).toEqual({
			ok: false,
			reason: 'trailing-escape',
			message: 'Classifier cannot end with a trailing backslash.',
		});
		expect(splitLinearContextPath('   >   > ')).toEqual({
			ok: false,
			reason: 'empty-entries',
			message: 'Classifier produced zero non-empty entries.',
		});
	});
});

describe('Metadata Normalizer: NormalizedFileInfo & YAML frontmatter linear / verbatim keys', () => {
	it('populates file.name, file.extension, folds them into coreDigest, and resolves linear > vs types.json verbatim frontmatter keys', () => {
		const cfg = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: { rating: 'number', 'pipe > key': 'text' },
		});
		expect(cfg.ok).toBe(true);
		if (!cfg.ok) return;

		const doc = normalizeObsidianMetadata(
			{
				path: 'Reviews/Dune.MD',
				name: 'Dune.MD',
				basename: 'Dune',
				extension: '.MD',
				parent: { path: 'Reviews' },
				stat: { ctime: 1_000_000, mtime: 2_000_000, size: 512 },
			},
			{
				frontmatter: {
					'rating > book': 5,
					'Cost (USD)': 42,
					'Pipe > Key': '[[Arrakis]]',
					'up > primary': '[[SciFi]]',
					'trailing\\': 'fallback-val',
				},
				frontmatterLinks: [
					{
						link: 'SciFi',
						original: '[[SciFi]]',
						key: 'up > primary',
					},
					{
						link: 'Arrakis',
						original: '[[Arrakis]]',
						key: 'Pipe > Key',
					},
				],
			},
			cfg.config,
			[],
			(raw) => `${raw}.md`,
		);

		expect(doc.file.name).toBe('Dune.MD');
		expect(doc.file.extension).toBe('md');
		expect(
			doc.propertyOccurrences.map((o) => ({
				key: o.key,
				rawKey: o.rawKey,
				contexts: o.contexts,
			})),
		).toEqual([
			{ key: 'rating', rawKey: 'rating', contexts: ['book'] },
			{ key: 'cost (usd)', rawKey: 'Cost (USD)', contexts: [] },
			{ key: 'pipe > key', rawKey: 'Pipe > Key', contexts: [] },
			{ key: 'up', rawKey: 'up', contexts: ['primary'] },
			{ key: 'trailing\\', rawKey: 'trailing\\', contexts: [] },
		]);
		expect(doc.links.map((l) => l.property)).toEqual(['up', 'Pipe > Key']);

		const docTxt = normalizeObsidianMetadata(
			{
				path: 'Reviews/Dune.txt',
				name: 'Dune.txt',
				basename: 'Dune',
				extension: 'txt',
				parent: { path: 'Reviews' },
				stat: { ctime: 1_000_000, mtime: 2_000_000, size: 512 },
			},
			{ frontmatter: {} },
			cfg.config,
		);
		const docMdSamePathDifferentName = normalizeObsidianMetadata(
			{
				path: 'Reviews/Dune.txt',
				name: 'CustomName.txt',
				basename: 'Dune',
				extension: 'txt',
				parent: { path: 'Reviews' },
				stat: { ctime: 1_000_000, mtime: 2_000_000, size: 512 },
			},
			{ frontmatter: {} },
			cfg.config,
		);
		expect(docTxt.coreDigest.hex).not.toBe(docMdSamePathDifferentName.coreDigest.hex);
	});
});
