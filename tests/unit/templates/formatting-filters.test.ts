import { Context } from 'liquidjs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../../support/mock-obsidian-app'));

import type { LogEntryMeta, LoggerPort, LogLevel } from '../../../src/ports/logger-port';
import { initEngineConfig, normalizeObsidianMetadata } from '../../../src/core/search';
import {
	analyzeInlineRhizomeSpan,
	bannerFilter,
	emphasisFilter,
	evaluateInlineRhizomeExpression,
	FALLBACK_CIRCLE_HELP_SVG,
	parseRhizomeTemplatePass1,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
	type IconPort,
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

function createTestIconPort(): IconPort {
	const icons: Record<string, string> = {
		sparkles:
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="svg-icon lucide-sparkles"><path d="M12 3v18"/></svg>',
		star: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="svg-icon lucide-star"><polygon points="12 2 15 9 22 9"/></svg>',
		'circle-help': FALLBACK_CIRCLE_HELP_SVG,
	};
	return {
		resolveIconSvg: (name) => icons[name] ?? null,
	};
}

function makeCallbacks(
	isReactive: boolean,
	extra?: Partial<TemplateRuntimeContext>,
	queryRows?: Record<string, unknown[]>,
) {
	return {
		runQueries: async () => queryRows ?? {},
		runtimeContext: {
			sourcePath: 'Notes/Host.md',
			referenceTimeMs: Date.UTC(2026, 11, 25, 12, 0, 0),
			timeZone: 'UTC',
			isReactive,
			iconPort: createTestIconPort(),
			...extra,
		},
	};
}

describe('Chunk 5.5g — Inline Text-Mark Filters, | smallcaps, | nowrap, & | banner', () => {
	describe('Null/vacuous safety, vectorization, scalar coercion, & whitespace hoisting', () => {
		const inlineFilters = [
			'highlight',
			'emphasis',
			'italic',
			'strong',
			'bold',
			'strike',
			'smallcaps',
			'nowrap',
		] as const;

		it.each(inlineFilters)(
			'returns empty string silently on null, undefined, empty, and whitespace-only input for | %s',
			async (filterName) => {
				for (const isReactive of [true, false]) {
					const tpl = [
						`[{{ missingVar | ${filterName} }}]`,
						`[{{ null | ${filterName} }}]`,
						`[{{ "" | ${filterName} }}]`,
						`[{{ "   \\t  " | ${filterName} }}]`,
					].join('');
					const res = await renderRhizomeTemplate(tpl, makeCallbacks(isReactive));
					expect(res.ok).toBe(true);
					expect(res.diagnostics).toEqual([]);
					expect(res.markdown).toBe('[][][][]');
				}
			},
		);

		it('vectorizes over string[] preserving array length across vacuous slots', async () => {
			const res = await renderRhizomeTemplate(
				'{{ ["alpha", null, "   ", "beta"] | italic | json }}',
				makeCallbacks(true),
			);
			expect(res.ok).toBe(true);
			expect(JSON.parse(res.markdown)).toEqual(['*alpha*', '', '', '*beta*']);

			const boldRes = await renderRhizomeTemplate(
				'{{ ["one", null, "two"] | bold | json }}',
				makeCallbacks(true),
			);
			expect(boldRes.ok).toBe(true);
			expect(JSON.parse(boldRes.markdown)).toEqual(['**one**', '', '**two**']);
		});

		it('hoists outer horizontal whitespace [ \\t]+ outside delimiters for CommonMark flanking', async () => {
			const res = await renderRhizomeTemplate(
				'[{{ "  urgent  " | strong }}][{{ "\\tquiet " | emphasis }}][{{ "  cut  " | strike }}][{{ " note " | highlight }}]',
				makeCallbacks(true),
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe('[  **urgent**  ][\t*quiet* ][  ~~cut~~  ][ ==note== ]');
		});

		it('coerces scalar numbers, booleans, dates, and durations cleanly', async () => {
			const res = await renderRhizomeTemplate(
				'{{ 42 | bold }} / {{ true | italic }} / {{ 2026-12-25 | highlight: color: "green" }} / {{ 3d | strike }}',
				makeCallbacks(true),
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe('**42** / *true* / ==\u{1F7E2}2026-12-25== / ~~3d~~');
		});

		it('escapes embedded delimiter characters inside emphasis/italic, strong/bold, and strike', async () => {
			const res = await renderRhizomeTemplate(
				'{{ "a * b" | emphasis }} | {{ "x ** y" | bold }} | {{ "old ~~ text" | strike }}',
				makeCallbacks(true),
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe('*a \\* b* | **x \\*\\* y** | ~~old \\~\\~ text~~');
		});
	});

	describe('| highlight — closed 6-emoji native Obsidian convention (zero HTML)', () => {
		const colorCases = [
			['red', '\u{1F534}'],
			['orange', '\u{1F7E0}'],
			['yellow', '\u{1F7E1}'],
			['green', '\u{1F7E2}'],
			['blue', '\u{1F535}'],
			['purple', '\u{1F7E3}'],
		] as const;

		it.each(colorCases)(
			'emits pure ==%s...== Markdown in both reactive and one-time modes with zero HTML tags',
			async (color, emoji) => {
				for (const isReactive of [true, false]) {
					const res = await renderRhizomeTemplate(
						`{{ "Important" | highlight: color: "${color.toUpperCase()}" }}`,
						makeCallbacks(isReactive),
					);
					expect(res.ok).toBe(true);
					expect(res.markdown).toBe(`==${emoji}Important==`);
					expect(res.markdown).not.toContain('<mark');
					expect(res.markdown).not.toContain('<span');
				}
			},
		);

		it('unwraps existing ==...== and replaces leading 6-color emojis idempotently', async () => {
			const recolorTight = await renderRhizomeTemplate(
				'{{ "==\u{1F534}Draft==" | highlight: color: "green" }}',
				makeCallbacks(true),
			);
			expect(recolorTight.markdown).toBe('==\u{1F7E2}Draft==');

			const recolorSpaced = await renderRhizomeTemplate(
				'{{ "==\u{1F534} Draft==" | highlight: color: "blue" }}',
				makeCallbacks(true),
			);
			expect(recolorSpaced.markdown).toBe('==\u{1F535} Draft==');

			const keepWhenUncolored = await renderRhizomeTemplate(
				'{{ "==\u{1F534}Draft==" | highlight }}',
				makeCallbacks(true),
			);
			expect(keepWhenUncolored.markdown).toBe('==\u{1F534}Draft==');

			const innerEq = await renderRhizomeTemplate(
				'{{ "a == b" | highlight }}',
				makeCallbacks(true),
			);
			expect(innerEq.markdown).toBe('==a \\== b==');
		});

		it('unwraps OpenWorldPropertyCarrier when dynamic .prop shorthand is passed to named options inside | pick', async () => {
			const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
			if (!cfgRes.ok) throw new Error('cfg failed');
			const doc = normalizeObsidianMetadata(
				{
					path: 'a.md',
					name: 'a.md',
					basename: 'a',
					extension: 'md',
					parent: { path: '' },
					stat: { ctime: 1000, mtime: 2000, size: 64 },
				},
				{ frontmatter: { label: 'Critical Fix', alertColor: 'red' } },
				cfgRes.config,
			);
			const match = projectVaultQueryMatch(doc);
			const src = [
				'{%- query rows -%}',
				'  #item',
				'{%- endquery -%}',
				'{{ query.rows | where: ((.label | highlight: color: .alertColor) == "==\u{1F534}Critical Fix==") | pick: (.label | highlight: color: .alertColor) as Status | table }}',
			].join('\n');
			const res = await renderRhizomeTemplate(
				src,
				makeCallbacks(true, undefined, { rows: [match] }),
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toContain('==\u{1F534}Critical Fix==');
		});

		it('rejects invalid static color:, positional args, unknown keys, asc/desc, and as in Pass 1', () => {
			const badCases = [
				'{{ "x" | highlight: color: "cyan" }}',
				'{{ "x" | highlight: color: "--text-accent" }}',
				'{{ "x" | highlight: "red" }}',
				'{{ "x" | highlight: shade: "red" }}',
				'{{ "x" | highlight: color: "red" asc }}',
				'{{ "x" | highlight: color: "red" as col }}',
			];
			for (const src of badCases) {
				const parsed = parseRhizomeTemplatePass1(src);
				expect(parsed.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR')).toBe(
					true,
				);
			}
			const cssTokenDiag = parseRhizomeTemplatePass1(
				'{{ "x" | highlight: color: "--text-accent" }}',
			).env.diagnostics[0];
			expect(cssTokenDiag?.hint ?? cssTokenDiag?.issue ?? '').toMatch(/red.*purple/i);
			expect(cssTokenDiag?.hint ?? cssTokenDiag?.issue ?? '').toContain('icon');
		});

		it('falls back to plain ==text== on invalid dynamic color: and emits HIGHLIGHT_COLOR_FALLBACK_WARNING + LoggerPort warning', async () => {
			const { logger, logs } = createCapturingLogger();
			const res = await renderRhizomeTemplate(
				'{% assign "cyan" as bad %}{{ "Note" | highlight: color: bad }} ({{ "Note" | highlight: color: "" }})',
				makeCallbacks(true, { logger }),
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe('==Note== (==Note==)');
			expect(res.diagnostics.some((d) => d.code === 'HIGHLIGHT_COLOR_FALLBACK_WARNING')).toBe(
				true,
			);
			expect(logs.some((l) => l.level === 'warn')).toBe(true);
		});
	});

	describe('Dropped | underline & retired | strikethrough migration hint', () => {
		it('leaves | underline unregistered so it fails as an unknown filter', async () => {
			const res = await renderRhizomeTemplate(
				'{{ "text" | underline }}',
				makeCallbacks(true),
			);
			expect(res.ok).toBe(false);
		});

		it('rejects | strikethrough in Pass 1 with actionable hint to use | strike', () => {
			const parsed = parseRhizomeTemplatePass1('{{ title | strikethrough }}');
			const diag = parsed.env.diagnostics.find((d) => d.code === 'TEMPLATE_SYNTAX_ERROR');
			expect(diag).toBeDefined();
			expect(diag?.issue).toContain("Filter 'strikethrough' is not supported.");
			expect(diag?.hint).toContain("Use '| strike' instead");
		});
	});

	describe('| smallcaps — mode-aware reactive <span> vs. one-time canonical `◊` span', () => {
		it('emits HTML-escaped <span class="rhizome-smallcaps"> in reactive mode and hoists outer spaces', async () => {
			const res = await renderRhizomeTemplate(
				'[{{ \'  A&B <"C">  \' | smallcaps }}] / {{ "BCE" | lower | smallcaps }}',
				makeCallbacks(true),
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe(
				'[  <span class="rhizome-smallcaps">A&amp;B &lt;&quot;C&quot;&gt;</span>  ] / <span class="rhizome-smallcaps">bce</span>',
			);
		});

		it('emits canonical `◊ "<escaped>" | smallcaps` in one-time mode with N+1 backtick fences', async () => {
			const plain = await renderRhizomeTemplate(
				'{{ "Lord Commander" | smallcaps }}',
				makeCallbacks(false),
			);
			expect(plain.ok).toBe(true);
			expect(plain.markdown).toBe('`\u25CA "Lord Commander" | smallcaps`');

			const tricky = await renderRhizomeTemplate(
				'{{ \'Say "hi" \\\\ `tick`\' | smallcaps }}',
				makeCallbacks(false),
			);
			expect(tricky.ok).toBe(true);
			expect(tricky.markdown).toBe('``\u25CA "Say \\"hi\\" \\\\ `tick`" | smallcaps``');
		});

		it('auto-escapes | to \\| inside hand-typed one-time GFM table rows without double-escaping | table cells', async () => {
			const gfmSrc = [
				'| Era | Note |',
				'| --- | --- |',
				'| {{ "BCE" | lower | smallcaps }} | Antiquity |',
				'',
				'{{ query.rows | table: (.era | lower | smallcaps) as Era, .note as Note }}',
			].join('\n');
			const res = await renderRhizomeTemplate(
				gfmSrc,
				makeCallbacks(false, undefined, {
					rows: [{ era: 'CE', note: 'Modern' }],
				}),
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toContain('| `\u25CA "bce" \\| smallcaps` | Antiquity |');
			expect(res.markdown).toContain('| `\u25CA "ce" \\| smallcaps` | Modern |');
			expect(res.markdown).not.toContain('\\\\|');
		});
	});

	describe('| nowrap — horizontal whitespace to \\u00A0 outside HTML tags', () => {
		it('replaces spaces/tabs with \\u00A0 while preserving HTML tag attributes intact', async () => {
			const res = await renderRhizomeTemplate(
				'{{ "  100   km/h  " | nowrap }} | {{ ("star" | icon: color: "accent") | append: " Featured Item" | nowrap }}',
				makeCallbacks(true),
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toContain('100\u00A0km/h | ');
			expect(res.markdown).toContain('<span class="rhizome-icon rhizome-icon-accent"');
			expect(res.markdown).toContain('</span>\u00A0Featured\u00A0Item');
		});
	});

	describe('| banner — zero-arg centered block reducer', () => {
		it('rejects arguments, inline ◊ lozenges, and synchronous item closures in Pass 1', () => {
			expect(
				parseRhizomeTemplatePass1('{{ "Title" | banner: "sub" }}').env.diagnostics.length,
			).toBeGreaterThan(0);

			const inlineAnalysis = analyzeInlineRhizomeSpan('\u25CA "Title" | banner');
			expect(inlineAnalysis.diagnostics.length).toBeGreaterThan(0);
			expect(inlineAnalysis.diagnostics[0]?.issue).toContain('| banner');

			const inlineEval = evaluateInlineRhizomeExpression('"Title" | banner', {});
			expect(inlineEval.ok).toBe(false);

			const inMap = parseRhizomeTemplatePass1('{{ ["a"] | map: (@item | banner) }}');
			expect(inMap.env.diagnostics.length).toBeGreaterThan(0);
		});

		it('skips vacuous array items with zero <br><br> gaps and emits .rhizome-banner vs. <center>', async () => {
			const src =
				'{{ [("sparkles" | icon: size: 4, color: "muted"), "**Book One**", null, "   ", ("*The Beginning*" | italic)] | banner }}';

			const reactive = await renderRhizomeTemplate(src, makeCallbacks(true));
			expect(reactive.ok).toBe(true);
			expect(reactive.markdown).toContain('<div class="rhizome-banner">\n\n');
			expect(reactive.markdown).toContain('**Book One**<br>*The Beginning*');
			expect(reactive.markdown).not.toContain('<br><br>');
			expect(reactive.markdown).toContain('\n\n</div>');

			const oneTime = await renderRhizomeTemplate(src, makeCallbacks(false));
			expect(oneTime.ok).toBe(true);
			expect(oneTime.markdown).toContain('<center>\n\n');
			expect(oneTime.markdown).toContain(
				'`\u25CA "sparkles" | icon: size: 4, color: "muted"`<br>**Book One**<br>*The Beginning*',
			);
			expect(oneTime.markdown).toContain('\n\n</center>');

			const allVacuous = await renderRhizomeTemplate(
				'[{{ [null, "", "  "] | banner }}]',
				makeCallbacks(true),
			);
			expect(allVacuous.markdown).toBe('[]');
		});
	});

	describe('Review regressions — multi-line wrapping & render-deadline enforcement', () => {
		it('wraps each non-empty line independently across internal newlines for highlight, emphasis, strong, and strike', async () => {
			const res = await renderRhizomeTemplate(
				'{{ "  First  \\n\\n  Second  " | bold }}\n---\n{{ "Line 1\\nLine 2" | highlight: color: "red" }}\n---\n{{ "A\\n\\nB" | italic }}\n---\n{{ "Old 1\\nOld 2" | strike }}',
				makeCallbacks(true),
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe(
				[
					'  **First**  \n\n  **Second**  ',
					'---',
					'==\u{1F534}Line 1==\n==\u{1F534}Line 2==',
					'---',
					'*A*\n\n*B*',
					'---',
					'~~Old 1~~\n~~Old 2~~',
				].join('\n'),
			);
		});

		it('enforces checkFilterRenderLimit via LiquidFilterThis on formatting filters and | banner', () => {
			const ctx = new Context({});
			(ctx as unknown as { renderLimit: { check: () => void } }).renderLimit = {
				check() {
					throw new Error('template render limit exceeded');
				},
			};
			const expiredThis = { context: ctx };
			const items = new Array<string>(2048).fill('item');
			expect(() => emphasisFilter.call(expiredThis as never, items)).toThrow(
				'template render limit exceeded',
			);
			expect(() => bannerFilter.call(expiredThis as never, items)).toThrow(
				'template render limit exceeded',
			);
		});
	});
});
