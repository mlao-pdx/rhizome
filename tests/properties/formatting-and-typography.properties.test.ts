import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { extractProseHierarchy } from '../../src/core/scanner';
import {
	applyTypographyToDocument,
	bannerFilter,
	DEFAULT_NBSP_SPEC,
	evaluateInlineRhizomeExpression,
	extractInlineRhizomeExpression,
	formatOneTimeSmallcapsCodeSpan,
	HIGHLIGHT_COLOR_TOKENS,
	highlightFilter,
	parseNbspOption,
	QUOTES_PRESETS,
	type ResolvedTypographyConfig,
	smallcapsFilter,
	type TypographyDashesMode,
	type TypographyEllipsisMode,
	wordsFilter,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

function stripOuterBackticks(codeSpan: string): string {
	let ticks = 0;
	while (ticks < codeSpan.length && codeSpan[ticks] === '`') ticks++;
	return codeSpan.slice(ticks, codeSpan.length - ticks);
}

const arbWord = fc.stringMatching(/^[A-Za-z]{2,10}$/);

const arbProseFragment = fc.oneof(
	fc.constant('"Wait"--he reached out--"don\'t go..."'),
	fc.constant("Said 'Alia to Sha'ira in the '90s: 'Run!' at 6'2\" tall."),
	fc.constant('Mr. Smith read Chapter 12 (pp. 14-28) across 10 km in 1914-1918.'),
	fc.constant('General ---- redacted ------ on 2026-05-01.  Next sentence....'),
	fc.tuple(arbWord, arbWord, arbWord).map(([a, b, c]) => `${a} "${b}--${c}"...`),
	fc.constant('***'),
	fc.constant('# Scene Heading'),
	fc.constant('> A blockquote "speech" line.'),
	fc.constant('- List item with "quotes" -- here'),
);

const arbProtectedInline = fc
	.tuple(arbWord, arbWord)
	.chain(([a, b]) =>
		fc.oneof(
			fc.constant(`\`code_${a}--"${b}"...\``),
			fc.constant(`$${a} - ${b} = 1914-1918$`),
			fc.constant(`%% comment "${a}" -- ${b}... %%`),
			fc.constant(`<!-- html "${a}" -- ${b} -->`),
			fc.constant(`<span data-raw="${a}--${b}">prose</span>`),
			fc.constant(`![[Embed_${a}--${b}.png]]`),
			fc.constant(`[[Folder/${a}--${b}|Alias]]`),
			fc.constant(`[Label](https://example.com/${a}--${b}...)`),
		),
	);

const arbTypographyConfig: fc.Arbitrary<ResolvedTypographyConfig> = fc.record({
	quotes: fc.constantFrom(
		QUOTES_PRESETS['double']!,
		QUOTES_PRESETS['single']!,
		QUOTES_PRESETS['guillemets']!,
		QUOTES_PRESETS['german']!,
		QUOTES_PRESETS['straight']!,
		QUOTES_PRESETS['none']!,
	),
	ellipsis: fc.constantFrom<TypographyEllipsisMode>('cmos', 'unicode', 'ascii', 'none'),
	dashes: fc.constantFrom<TypographyDashesMode>('cmos', 'spaced-em', 'endash', 'none'),
	nbsp: fc.constantFrom(
		DEFAULT_NBSP_SPEC,
		{ includeDefaults: false, customRules: [] },
		(
			parseNbspOption([true, 'Ser ', ' II', ' of ']) as {
				ok: true;
				value: typeof DEFAULT_NBSP_SPEC;
			}
		).value,
	),
	hairspace: fc.boolean(),
	markdown: fc.boolean(),
});

describe('formatting-and-typography property suite', () => {
	it('typography__idempotence', () => {
		const arbDoc = fc
			.array(fc.oneof(arbProseFragment, arbProtectedInline), { minLength: 1, maxLength: 8 })
			.map((parts) => parts.join('\n\n'));

		return assertProperty(
			'typography__idempotence',
			fc.property(arbDoc, arbTypographyConfig, (doc, cfg) => {
				const once = applyTypographyToDocument(doc, cfg);
				const twice = applyTypographyToDocument(once, cfg);
				expect(twice).toBe(once);
			}),
			{ numRuns: 250 },
		);
	});

	it('typography__scanner-masked-protected-span-invariance', () => {
		return assertProperty(
			'typography__scanner-masked-protected-span-invariance',
			fc.property(arbWord, arbWord, arbTypographyConfig, (w1, w2, cfg) => {
				const rawCode = `\`${w1}--"${w2}"...\``;
				const rawMath = `$${w1} - ${w2} = 6'2"$`;
				const rawUrl = `https://example.com/${w1}--${w2}...`;
				const rawWikiPrefix = `[[Vault/${w1}--${w2}|`;
				const rawEmbed = `![[Img_${w1}--${w2}.png]]`;
				const rawAttr = `<span data-k="${w1}--${w2}">`;
				const rawFence = `\`\`\`ts\nconst s = "${w1}--${w2}...";\n\`\`\``;

				const doc = [
					'---',
					`raw_yaml: "${w1}--${w2}..."`,
					'---',
					`Lead "quote" ${rawCode} and ${rawMath} and [link](${rawUrl}) and ${rawWikiPrefix}my -- alias]] and ${rawEmbed} and ${rawAttr}inner--text</span>.`,
					'',
					rawFence,
				].join('\n');

				const out = applyTypographyToDocument(doc, cfg);
				expect(out).toContain(`raw_yaml: "${w1}--${w2}..."`);
				expect(out).toContain(rawCode);
				expect(out).toContain(rawMath);
				expect(out).toContain(`(${rawUrl})`);
				expect(out).toContain(rawWikiPrefix);
				expect(out).toContain(rawEmbed);
				expect(out).toContain(rawAttr);
				expect(out).toContain(rawFence);
			}),
			{ numRuns: 200 },
		);
	});

	it('typography__nbsp-prefix-suffix-infix-chaining', () => {
		return assertProperty(
			'typography__nbsp-prefix-suffix-infix-chaining',
			fc.property(arbWord, arbWord, arbWord, arbWord, (prefix, first, infix, house) => {
				const parsedNbsp = parseNbspOption([true, `${prefix} `, ` ${infix} `, ' III']);
				expect(parsedNbsp.ok).toBe(true);
				if (!parsedNbsp.ok) return;

				const cfg: ResolvedTypographyConfig = {
					quotes: QUOTES_PRESETS['double']!,
					ellipsis: 'cmos',
					dashes: 'cmos',
					nbsp: parsedNbsp.value,
					hairspace: false,
					markdown: false,
				};
				const raw = `${prefix} ${first} ${infix} ${house} III arrived.`;
				const out = applyTypographyToDocument(raw, cfg);
				expect(out).toBe(
					`${prefix}\u00A0${first}\u00A0${infix}\u00A0${house}\u00A0III arrived.`,
				);
			}),
			{ numRuns: 150 },
		);
	});

	it('formatting__word-count-and-one-time-smallcaps-roundtrip', () => {
		const arbPhrase = fc
			.array(arbWord, { minLength: 1, maxLength: 5 })
			.map((ws) => ws.join(' '));
		const arbSpecialSmallcaps = fc.string({
			unit: fc.constantFrom('a', 'B', ' ', '"', "'", '\\', '`', '&', '<', '>', '|'),
			minLength: 1,
			maxLength: 24,
		});

		return assertProperty(
			'formatting__word-count-and-one-time-smallcaps-roundtrip',
			fc.property(
				arbPhrase,
				arbSpecialSmallcaps,
				fc.constantFrom(...HIGHLIGHT_COLOR_TOKENS),
				(phrase, tricky, color) => {
					const expectedWords = wordsFilter(phrase);
					const reactiveSc = smallcapsFilter(phrase) as string;
					const oneTimeSc = formatOneTimeSmallcapsCodeSpan(phrase);
					const hl = highlightFilter(phrase, {
						positional: [],
						named: new Map([['color', color]]),
						duplicateNamedKeys: [],
					}) as string;
					const ban = bannerFilter([phrase]);

					expect(wordsFilter(reactiveSc)).toEqual(expectedWords);
					expect(wordsFilter(oneTimeSc)).toEqual(expectedWords);
					expect(wordsFilter(hl)).toEqual(expectedWords);
					expect(wordsFilter(ban)).toEqual(expectedWords);
					expect(
						extractProseHierarchy(`${oneTimeSc}\n\n${hl}\n\n${ban}`, null, 'en').words,
					).toBe(expectedWords.length * 3);

					// Round-trip arbitrary tricky strings with quotes, backticks, backslashes, and HTML chars
					const trimmedTricky = tricky.trim();
					if (trimmedTricky.length > 0) {
						const spanOnDisk = formatOneTimeSmallcapsCodeSpan(trimmedTricky);
						const extracted = extractInlineRhizomeExpression(
							stripOuterBackticks(spanOnDisk),
						);
						expect(extracted).not.toBeNull();
						const reEval = evaluateInlineRhizomeExpression(
							extracted!.expr,
							{},
							{ isReactive: true, timeZone: 'UTC' },
						);
						expect(reEval.ok).toBe(true);
						if (reEval.ok) {
							expect(reEval.markdown).toBe(smallcapsFilter(trimmedTricky));
						}
					}
				},
			),
			{ numRuns: 200 },
		);
	});
});
