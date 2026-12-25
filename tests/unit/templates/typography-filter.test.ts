import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../../support/mock-obsidian-app'));

import type { LogEntryMeta, LoggerPort, LogLevel } from '../../../src/ports/logger-port';
import {
	parseRhizomeTemplatePass1,
	renderParsedRhizomeTemplate,
	type ImportPathConflictInfo,
	type TemplateImportSnapshot,
	type TemplateRuntimeContext,
} from '../../../src/core/templates';

interface CapturedLog {
	readonly level: LogLevel;
	readonly message: string;
	readonly meta: LogEntryMeta;
}

function createCapturingLogger(): { readonly logger: LoggerPort; readonly logs: CapturedLog[] } {
	const logs: CapturedLog[] = [];
	return {
		logs,
		logger: {
			log(level, message, meta) {
				logs.push({ level, message, meta });
			},
		},
	};
}

function makeSnapshot(
	entries: Readonly<Record<string, unknown>>,
	conflicts: Readonly<Record<string, ImportPathConflictInfo>> = {},
): TemplateImportSnapshot {
	const leaves = new Map<
		string,
		{ readonly segments: readonly string[]; readonly value: unknown }
	>();
	for (const [k, v] of Object.entries(entries)) {
		leaves.set(k, { segments: k.split('.'), value: v });
	}
	return {
		leaves,
		conflicts: new Map(Object.entries(conflicts)),
	};
}

async function evalTypo(
	input: string,
	filterArgs = '',
	runtimeExtra?: Partial<TemplateRuntimeContext>,
) {
	const suffix = filterArgs.length > 0 ? `: ${filterArgs}` : '';
	const src = `{{ query.items[0].body | typography${suffix} }}`;
	const parsed = parseRhizomeTemplatePass1(src);
	return renderParsedRhizomeTemplate(
		src,
		parsed,
		{ items: [{ body: input }] },
		{
			sourcePath: 'Manuscript/Scene 01.md',
			referenceTimeMs: Date.UTC(2026, 11, 25, 12, 0, 0),
			timeZone: 'UTC',
			isReactive: true,
			...runtimeExtra,
		},
	);
}

describe('Chunk 5.5g — CMoS & Worldbuilding | typography & rhizome.typography.*', () => {
	describe('1. Ellipses & Dashes', () => {
		it('formats 3-dot, spaced 3-dot, Unicode …, and 4-dot CMoS ellipses and honors presets', async () => {
			const cmos = await evalTypo('Wait... maybe . . . or… Stop....');
			expect(cmos.ok).toBe(true);
			expect(cmos.markdown).toBe(
				'Wait .\u00A0.\u00A0. maybe .\u00A0.\u00A0. or .\u00A0.\u00A0. Stop.\u00A0.\u00A0.\u00A0.',
			);

			const ascii = await evalTypo('Wait… maybe . . .', 'ellipsis: "ascii"');
			expect(ascii.markdown).toBe('Wait... maybe ...');

			const unicode = await evalTypo('Wait... maybe . . .', 'ellipsis: "unicode"');
			expect(unicode.markdown).toBe('Wait… maybe …');

			const disabled = await evalTypo('Wait... maybe…', 'ellipsis: false');
			expect(disabled.markdown).toBe('Wait... maybe…');
		});

		it('formats 3-em (------), 2-em (----), closed em (---/--/ - ), and numeric en-dashes safely', async () => {
			const cmos = await evalTypo(
				'------ said General ---- in 1914-1918 (pp. 12-18) -- yes - really --- on 2026-05-01 in a well-known -5 test.',
			);
			expect(cmos.ok).toBe(true);
			expect(cmos.markdown).toBe(
				'\u2E3B said General \u2E3A in 1914\u20131918 (pp.\u00A012\u201318)\u2014yes\u2014really\u2014on 2026-05-01 in a well-known -5 test.',
			);

			const spaced = await evalTypo('Alpha--Beta', 'dashes: "spaced-em"');
			expect(spaced.markdown).toBe('Alpha\u00A0\u2014 Beta');

			// Promoted fast-check counterexample (seed 773936561): dashes: "endash" must keep numeric 1914–1918 closed across re-runs
			const endashOnce = await evalTypo('Alpha--Beta in 1914-1918', 'dashes: "endash"');
			expect(endashOnce.markdown).toBe('Alpha\u00A0\u2013 Beta in 1914\u20131918');
			const endashTwice = await evalTypo(endashOnce.markdown, 'dashes: "endash"');
			expect(endashTwice.markdown).toBe(endashOnce.markdown);

			const off = await evalTypo('Alpha--Beta 1914-1918', 'dashes: false');
			expect(off.markdown).toBe('Alpha--Beta 1914-1918');
		});
	});

	describe('2. Smart Quotes, Apostrophes, Primes, Multi-Paragraph Dialogue, & Hairspace', () => {
		it('curls outer/inner quotes, contractions, decades, dialect elisions, worldbuilding names, and measurement primes', async () => {
			const res = await evalTypo(
				`"Don't forget the '90s, 'tis 'twas 'cause 'em 'neath 'til rock 'n' roll," said 'Alia to Sha'ira: 'Single-quoted speech' at 6'2" tall.`,
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe(
				`\u201CDon\u2019t forget the \u201990s, \u2019tis \u2019twas \u2019cause \u2019em \u2019neath \u2019til rock \u2019n\u2019 roll,\u201D said \u2019Alia to Sha\u2019ira: \u2018Single-quoted speech\u2019 at 6\u20322\u2033 tall.`,
			);
		});

		it('handles interrupted dialogue action beats ("..."--beat--"...") and multi-paragraph run-on dialogue', async () => {
			const beat = await evalTypo(`"Wait"--he reached out--"don't go."`);
			expect(beat.markdown).toBe(
				`\u201CWait\u201D\u2014he reached out\u2014\u201Cdon\u2019t go.\u201D`,
			);
			expect(beat.diagnostics).toEqual([]);

			const multiPara = await evalTypo(
				`"First paragraph of speech stays open.\n\n"Second paragraph finally closes."`,
			);
			expect(multiPara.markdown).toBe(
				`\u201CFirst paragraph of speech stays open.\n\n\u201CSecond paragraph finally closes.\u201D`,
			);
			expect(
				multiPara.diagnostics.some((d) => d.code === 'UNCLOSED_DIALOGUE_QUOTE_WARNING'),
			).toBe(false);

			const unclosed = await evalTypo(`"Accidental unclosed quote at end of scene.`);
			expect(
				unclosed.diagnostics.some((d) => d.code === 'UNCLOSED_DIALOGUE_QUOTE_WARNING'),
			).toBe(true);
		});

		it('supports guillemets, german, straight, and hairspace: true', async () => {
			const fr = await evalTypo(`"Bonjour," dit-il.`, 'quotes: "guillemets"');
			expect(fr.markdown).toBe(`\u00AB\u202FBonjour,\u202F\u00BB dit-il.`);

			const de = await evalTypo(`"Hallo 'Welt'!"`, 'quotes: "german"');
			expect(de.markdown).toBe(`\u201EHallo \u201AWelt\u2018!\u201C`);

			const straight = await evalTypo(`"Keep 'straight' at 6'2""`, 'quotes: "straight"');
			expect(straight.markdown).toContain(`"Keep 'straight'`);

			const hair = await evalTypo(`"'Run!'--now"`, 'hairspace: true');
			expect(hair.markdown).toBe(`\u201C\u202F\u2018Run!\u2019\u202F\u2014\u202Fnow\u201D`);
		});
	});

	describe('3. WYSIWYG Space-Sided nbsp Glue, * * * Scene Breaks, & Markdown Normalization', () => {
		it('applies built-in CMoS nbsp rules, custom override arrays, and [true, ...] chained extensions', async () => {
			const defaults = await evalTypo('Mr. Smith read Chapter 12 (p. 42) across 5 km.');
			expect(defaults.markdown).toBe(
				'Mr.\u00A0Smith read Chapter\u00A012 (p.\u00A042) across 5\u00A0km.',
			);

			const overrideOnly = await evalTypo(
				'Mr. Smith met Ser Duncan II.',
				'nbsp: ["Ser ", " II"]',
			);
			expect(overrideOnly.markdown).toBe('Mr. Smith met Ser\u00A0Duncan\u00A0II.');

			const extended = await evalTypo(
				'Mr. Smith bowed to King Joffrey II and Lady Jessica of House Atreides.',
				'nbsp: [true, "King ", " II", "Lady ", " of House "]',
			);
			expect(extended.markdown).toBe(
				'Mr.\u00A0Smith bowed to King\u00A0Joffrey\u00A0II and Lady\u00A0Jessica\u00A0of\u00A0House\u00A0Atreides.',
			);

			const disabled = await evalTypo('Mr. Smith in Chapter 12.', 'nbsp: false');
			expect(disabled.markdown).toBe('Mr. Smith in Chapter 12.');
		});

		it('normalizes thematic breaks to * * *, strips BOF/EOF/heading-adjacent orphans, and collapses double sentence spaces', async () => {
			const scene = [
				'***',
				'',
				'# Chapter 1',
				'',
				'---',
				'',
				'First sentence.  Second sentence.',
				'',
				'___',
				'',
				'***',
				'',
				'Third paragraph.',
				'',
				'---',
				'',
				'## Scene Two',
				'',
				'Final line.',
				'',
				'***',
			].join('\n');
			const res = await evalTypo(scene);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe(
				[
					'# Chapter 1',
					'',
					'First sentence. Second sentence.',
					'',
					'* * *',
					'',
					'Third paragraph.',
					'',
					'## Scene Two',
					'',
					'Final line.',
				].join('\n'),
			);

			const preserved = await evalTypo('Line one.\n\n\n\n***', 'markdown: false');
			expect(preserved.markdown).toBe('Line one.\n\n\n\n***');
		});
	});

	describe('4. ProseMaskSpan Exclusions & Unaliased WikiLink Expansion', () => {
		it('protects code, math, comments, HTML attributes, URLs, link destinations, embeds, and WikiLink targets', async () => {
			const complex = [
				'---',
				'title: "Raw--YAML"',
				'---',
				'Prose "quote" with `inline--code` and `\u25CA "raw--expr"` and $x - y = 1914-1918$.',
				'',
				'Visit https://example.com/a--b or [a--b](https://example.com/c--d) and ![[Diagram--1.png]].',
				'',
				'See [[Folder/My--Note|My -- Alias]] and [[My--Note]] and <span title="a--b">c--d</span>.',
				'',
				'%% hidden "comment" -- here %%',
				'',
				'```js',
				'const x = "untouched--code";',
				'```',
			].join('\n');

			const res = await evalTypo(complex);
			expect(res.ok).toBe(true);
			expect(res.markdown).toContain('title: "Raw--YAML"');
			expect(res.markdown).toContain(
				'Prose \u201Cquote\u201D with `inline--code` and `\u25CA "raw--expr"` and $x - y = 1914-1918$.',
			);
			expect(res.markdown).toContain('https://example.com/a--b');
			expect(res.markdown).toContain('[a\u2014b](https://example.com/c--d)');
			expect(res.markdown).toContain('![[Diagram--1.png]]');
			expect(res.markdown).toContain('[[Folder/My--Note|My\u2014Alias]]');
			expect(res.markdown).toContain('[[My--Note|My\u2014Note]]');
			expect(res.markdown).toContain('<span title="a--b">c\u2014d</span>');
			expect(res.markdown).toContain('%% hidden "comment" -- here %%');
			expect(res.markdown).toContain('const x = "untouched--code";');
		});
	});

	describe('5. rhizome.typography.* House-Style Exports, Overrides, & Conflict Fallback', () => {
		it('validates static rhizome.typography.* export literals in Pass 1', () => {
			const ok = parseRhizomeTemplatePass1(
				'{% export "guillemets" as rhizome.typography.quotes, [true, "Ser "] as rhizome.typography.nbsp %}',
			);
			expect(ok.env.diagnostics).toEqual([]);

			const badQuotes = parseRhizomeTemplatePass1(
				'{% export "pirate" as rhizome.typography.quotes %}',
			);
			expect(badQuotes.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR')).toBe(
				true,
			);

			const badHair = parseRhizomeTemplatePass1(
				'{% export "yes" as rhizome.typography.hairspace %}',
			);
			expect(badHair.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR')).toBe(
				true,
			);
		});

		it('resolves Call Option > B.2 rhizome.typography.* > B.1 CMoS Default and logs per-key fallback warnings', async () => {
			const { logger, logs } = createCapturingLogger();
			const snap = makeSnapshot(
				{
					'rhizome.typography.quotes': 'guillemets',
					'rhizome.typography.dashes': 'INVALID_ENUM_VALUE',
				},
				{
					'rhizome.typography.ellipsis': {
						kind: 'clash',
						canonicalPath: 'rhizome.typography.ellipsis',
						segments: ['rhizome', 'typography', 'ellipsis'],
						issue: 'Duplicate owner for rhizome.typography.ellipsis.',
						hint: 'Keep one owner.',
					},
				},
			);

			const fromExport = await evalTypo('"Hello"... a--b', '', {
				importSnapshot: snap,
				logger,
			});
			expect(fromExport.ok).toBe(true);
			// quotes from B.2 (guillemets), dashes & ellipsis fall back to B.1 CMoS defaults!
			expect(fromExport.markdown).toBe(
				'\u00AB\u202FHello\u202F\u00BB .\u00A0.\u00A0. a\u2014b',
			);
			expect(
				logs.some((l) => l.level === 'warn' && l.meta.source === 'template.typography'),
			).toBe(true);

			// Explicit per-call option overrides B.2
			const overridden = await evalTypo('"Hello"', 'quotes: "german"', {
				importSnapshot: snap,
			});
			expect(overridden.markdown).toBe('\u201EHello\u201C');
		});
	});

	describe('6. Review regressions — Object.prototype keys, nested links, HTML ">" attrs, CRLF/code blank guards, & PUA glyphs', () => {
		it('rejects Object.prototype keys ("constructor", "toString") in Pass 1 and falls back cleanly in Pass 2', async () => {
			for (const protoKey of ['constructor', 'toString', '__proto__']) {
				const expParsed = parseRhizomeTemplatePass1(
					`{% export "${protoKey}" as rhizome.typography.quotes %}`,
				);
				expect(
					expParsed.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
				).toBe(true);

				const filterParsed = parseRhizomeTemplatePass1(
					`{{ prose | typography: quotes: "${protoKey}" }}`,
				);
				expect(
					filterParsed.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
				).toBe(true);
			}

			const snap = makeSnapshot({ 'rhizome.typography.quotes': 'constructor' });
			const dyn = await evalTypo('"Safe"', '', { importSnapshot: snap });
			expect(dyn.ok).toBe(true);
			expect(dyn.markdown).toBe('\u201CSafe\u201D');
		});

		it('protects HTML tags with ">" inside quoted attributes and nested-bracket Markdown link destinations', async () => {
			const res = await evalTypo(
				'Check <span title="a > b -- \'raw\'">x--y</span> and [outer [inner--label]](https://example.com/a--b).',
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe(
				'Check <span title="a > b -- \'raw\'">x\u2014y</span> and [outer [inner\u2014label]](https://example.com/a--b).',
			);
		});

		it('preserves CRLF inside YAML/fenced code, guards fenced code with blank lines, keeps mid-line multiline HTML comments inline, and splits CRLF paragraphs when markdown: false', async () => {
			const crlfDoc = [
				'---\r\ntitle: "Keep--CRLF"\r\n---',
				'Intro\n```js\r\nconst a = 1;\r\nconst b = 2;\r\n```\nOutro',
				'',
				'"Speech across <!-- mid\nline --> comment."',
			].join('\n');
			const res = await evalTypo(crlfDoc);
			expect(res.ok).toBe(true);
			expect(res.markdown).toContain('---\r\ntitle: "Keep--CRLF"\r\n---');
			expect(res.markdown).toContain(
				'Intro\n\n```js\r\nconst a = 1;\r\nconst b = 2;\r\n```\n\nOutro',
			);
			expect(res.markdown).toContain('\u201CSpeech across <!-- mid\nline --> comment.\u201D');
			expect(res.diagnostics.some((d) => d.code === 'UNCLOSED_DIALOGUE_QUOTE_WARNING')).toBe(
				false,
			);

			const crlfNoMd = await evalTypo(
				'"First para.\r\n\r\n"Second para."',
				'markdown: false',
			);
			expect(crlfNoMd.markdown).toBe('\u201CFirst para.\r\n\r\n\u201CSecond para.\u201D');
		});

		it('preserves Private Use Area glyphs (\\uE000, \\uE001, \\uE002) without dropping or misaligning prose', async () => {
			const res = await evalTypo(
				'Icon \uE000 \uE001 \uE002 and [[Target|Alias]] "quoted" text.',
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe(
				'Icon \uE000 \uE001 \uE002 and [[Target|Alias]] \u201Cquoted\u201D text.',
			);
		});
	});
});
