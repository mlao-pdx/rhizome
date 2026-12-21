import { describe, expect, it } from 'vitest';
import {
	compileQuery,
	evaluateVault,
	initEngineConfig,
	normalizeObsidianMetadata,
	type NormalizedDocument,
	type ResolvedEngineConfig,
} from '../../src/core/search';
import {
	describeLiquidFilterStep,
	evaluateInlineRhizomeExpression,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import { oracleEvaluateVault } from '../helpers/oracle';
import { BULK_20K_TEST_TIMEOUT_MS, perfBudgetMs } from '../support/perf-budget';

const REF_MS = Date.parse('2026-10-22T15:30:00.000Z'); // 11:30 EDT in America/New_York

function makeDoc(
	cfg: ResolvedEngineConfig,
	basename: string,
	fm: Record<string, unknown>,
	ctime = REF_MS - 3_600_000,
	mtime = REF_MS,
): NormalizedDocument {
	return normalizeObsidianMetadata(
		{
			path: `${basename}.md`,
			name: `${basename}.md`,
			basename,
			extension: 'md',
			parent: { path: '/' },
			stat: { ctime, mtime, size: 128 },
		},
		{ frontmatter: fm },
		cfg,
	);
}

describe('Chunk 2.2e: Date - Date, Duration Algebra, Reducers & | duration Filter', () => {
	const cfgRes = initEngineConfig({
		timeZone: 'America/New_York',
		propertyTypes: {
			born: 'date',
			start: 'date',
			due: 'date',
			logged: 'datetime',
			score: 'number',
		},
	});
	if (!cfgRes.ok) throw new Error('Expected valid config');
	const cfg = cfgRes.config;

	it('resolves calendar vs clock Date - Date across DST transitions, anchored months/years, and unit cancellation identically with Oracle', () => {
		const host = makeDoc(cfg, 'StoryHost', { storyDate: '2025-02-28', numA: 2026 });
		const docs = [
			// Leap-day birthday 2000-02-29: on 2025-02-28 turns 25 via anchored calendar math
			makeDoc(cfg, 'LeapAdult', {
				born: '2000-02-29',
				start: '2026-03-08', // US Spring Forward (23h day!)
				due: '2026-03-09',
				qStart: '2026-Q1',
				qEnd: '2026-Q2',
				mistyped: 'TBD',
			}),
			makeDoc(cfg, 'Leap24', {
				born: '2000-03-01',
				start: '2026-01-31',
				due: '2026-02-28',
				qStart: '2026-01',
				qEnd: '2026-03',
			}),
			makeDoc(cfg, 'FallBack', {
				born: '2010-06-15',
				start: '2026-11-01', // US Fall Back (25h day!)
				due: '2026-11-02',
				logged: '2026-11-02T06:30',
			}),
		];

		const check = (query: string, expected: readonly string[]) => {
			const compiled = compileQuery(query, cfg, REF_MS, host);
			expect(compiled.executable, `${query}: ${JSON.stringify(compiled.diagnostics)}`).toBe(
				true,
			);
			const fast = evaluateVault(docs, compiled.prepared!).matches.map(
				(d) => d.file.basename,
			);
			const oracle = oracleEvaluateVault(docs, compiled.prepared!).matches.map(
				(d) => d.file.basename,
			);
			expect(fast, query).toEqual(oracle);
			expect(fast, query).toEqual(expected);
		};

		// Zero DST distortion: 23h Spring-Forward day & 25h Fall-Back day both equal exact 1d (and 24h fixed)
		check('.due - .start == 1d', ['LeapAdult', 'FallBack']);
		check('.due - .start == 24h', ['LeapAdult', 'FallBack']);
		// Anchored variable-month comparison: 2026-02-28 - 2026-01-31 >= 1mo (matches 2026-02-28 >= 2026-01-31 + 1mo)
		check('.due - .start >= 1mo', ['Leap24']);
		// Story-age unit cancellation: (2025-02-28 - 2000-02-29) / 1y == 25
		check('(this.properties.storyDate - .born) / 1y >= 25', ['LeapAdult']);
		check('(2024-02-29 - .born) / 1y == 24', ['LeapAdult']);
		// Clock-shifted range (@today + 12h) - @today == 12h & (@today + 24h) - @today == 24h
		check('(@today + 12h) - @today == 12h', ['LeapAdult', 'Leap24', 'FallBack']);
		check('(@today + 24h) - @today == 24h', ['LeapAdult', 'Leap24', 'FallBack']);
		// Polymorphic 4-digit numbers vs Rung-3 quarters/year-months
		check('2026 - 2000 == 26 and 2026-03-15 - 2000 > 26y', ['LeapAdult', 'Leap24', 'FallBack']);
		check('.qEnd - .qStart >= 59d', ['LeapAdult', 'Leap24']);
		// Division by zero duration -> VACUOUS (matches neither positive nor negated query)
		check('(.due - .start) / 0d >= 0', []);
		check('not ((.due - .start) / 0d >= 0)', []);
		// Duration scaling & composite fast-path
		check('(.due - .start) * 2 == 2d and 1y / 1mo == 12', ['LeapAdult', 'FallBack']);
		check('((.due - .start) + 7d) == 8d and ((.due - .start) / 2) == 12h', [
			'LeapAdult',
			'FallBack',
		]);

		// Mistyped unassigned property in Date - Date (including Duration / (Date - Date)) surfaces DOC_INVALID_PROPERTY_VALUE
		for (const diagQ of ['(@today - .mistyped) > 7d', '1y / (.mistyped - .qStart) >= 1']) {
			const diagCompiled = compileQuery(diagQ, cfg, REF_MS, host);
			const evalRes = evaluateVault(docs, diagCompiled.prepared!);
			expect(
				evalRes.propertyDiagnostics.some((d) => d.code === 'DOC_INVALID_PROPERTY_VALUE'),
				diagQ,
			).toBe(true);
		}
	});

	it(
		'meets the < 250 ms 20,000-note latency gate for Date - Date and Duration / Duration queries',
		() => {
			const host = makeDoc(cfg, 'Host', { storyDate: '2026-10-22' });
			const starts = ['2026-01-15', '2026-03-08', '2026-06-01', '2026-10-01'];
			const dues = ['2026-01-25', '2026-04-15', '2026-06-10', '2026-11-15'];
			const borns = ['1990-05-10', '2000-02-29', '2005-11-01', '2015-08-20'];

			const vault20k = Array.from({ length: 20_000 }, (_, i) =>
				makeDoc(cfg, `N${String(i)}`, {
					start: starts[i % 4]!,
					due: dues[i % 4]!,
					born: borns[i % 4]!,
				}),
			);

			const spanPrep = compileQuery('(.due - .start) >= 1mo', cfg, REF_MS, host).prepared!;
			const agePrep = compileQuery(
				'(this.properties.storyDate - .born) / 1y >= 25',
				cfg,
				REF_MS,
				host,
			).prepared!;

			evaluateVault(vault20k.slice(0, 200), spanPrep);
			evaluateVault(vault20k.slice(0, 200), agePrep);

			let spanMs = Infinity;
			let ageMs = Infinity;
			for (let pass = 0; pass < 3; pass++) {
				const t0 = performance.now();
				evaluateVault(vault20k, spanPrep);
				spanMs = Math.min(spanMs, performance.now() - t0);

				const t1 = performance.now();
				evaluateVault(vault20k, agePrep);
				ageMs = Math.min(ageMs, performance.now() - t1);
			}
			expect(spanMs).toBeLessThan(perfBudgetMs(250));
			expect(ageMs).toBeLessThan(perfBudgetMs(250));
		},
		BULK_20K_TEST_TIMEOUT_MS,
	);

	it('renders DurationDrop, timespan reducers (sum/avg/min/max/sort/group), inline `◊`, and @language-localized | duration styles', async () => {
		const items = [
			makeDoc(cfg, 'Alpha', {
				born: '2000-03-01',
				start: '2026-10-01',
				due: '2026-10-11', // 10d
			}),
			makeDoc(cfg, 'Beta', {
				born: '1995-01-15',
				start: '2026-10-01',
				due: '2026-10-21', // 20d
			}),
		];
		const host = makeDoc(cfg, 'Story', { storyDate: '2025-10-15' });

		const tpl = [
			'{%- query tasks -%}{%- endquery -%}',
			'bare={{ this.properties.storyDate - query.tasks[0].properties.born }}',
			'ymo={{ (this.properties.storyDate - query.tasks[0].properties.born) | duration: "y/mo" }}',
			'long={{ (this.properties.storyDate - query.tasks[0].properties.born) | duration: "y, mo", style: "long" }}',
			'zero_slot={{ 12d | duration: "y/mo" }}',
			'skip_mid={{ (2027-03-06 - 2026-03-01) | duration: "y/mo/d" }}',
			'neg={{ (2026-03-01 - 2026-03-15) | duration }}',
			'dig_48={{ 2d | duration: style: "digital" }}',
			'dig_ms={{ (90min + 250ms) | duration: style: "digital" }}',
			'clock_shift={{ (@today + 12h) - @today }}',
			'sum_dur={{ query.tasks | sum: (.due - .start) }}',
			'avg_dur={{ query.tasks | avg: (.due - .start) }}',
			'min_dur={{ query.tasks | min: (.due - .start) }}',
			'max_dur={{ query.tasks | max: (.due - .start) }}',
			'sorted={{ query.tasks | sort: (.due - .start) desc | map: file.basename | join: "," }}',
			'ratio={{ ((query.tasks[1].properties.due - query.tasks[1].properties.start) / 1w) | round: 2 }}',
			'null_prop={{ null | duration }}|div_zero={{ (10d / 0d) | default: "NONE" }}',
		].join('\n');

		const enRes = await renderRhizomeTemplate(tpl, {
			runQueries: async () => ({ tasks: items }),
			resolveHost: () => host,
			runtimeContext: {
				sourcePath: 'Story.md',
				referenceTimeMs: REF_MS,
				timeZone: 'America/New_York',
				language: 'en',
				resolvedConfig: cfg,
			},
		});
		expect(enRes.ok, JSON.stringify(enRes.diagnostics)).toBe(true);
		expect(enRes.markdown).toBe(
			[
				'bare=25y 7mo 14d',
				'ymo=25y 7mo',
				'long=25 years, 7 months',
				'zero_slot=0mo',
				'skip_mid=1y 5d',
				'neg=-14d',
				'dig_48=48:00:00',
				'dig_ms=01:30:00.250',
				'clock_shift=12h',
				'sum_dur=30d',
				'avg_dur=15d',
				'min_dur=10d',
				'max_dur=20d',
				'sorted=Beta,Alpha',
				'ratio=2.86',
				'null_prop=|div_zero=NONE',
			].join('\n'),
		);

		// Japanese narrow month/minute collision is automatically disambiguated
		const jaRes = await renderRhizomeTemplate(
			'mo={{ 7mo | duration }}|min={{ 7min | duration }}|long={{ 2y + 3mo | duration: style: "long" }}',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					referenceTimeMs: REF_MS,
					timeZone: 'UTC',
					language: 'ja',
					resolvedConfig: cfg,
				},
			},
		);
		expect(jaRes.ok).toBe(true);
		const [jaMo, jaMin, jaLong] = jaRes.markdown.split('|');
		expect(jaMo).not.toBe(jaMin);
		expect(jaLong).toContain('2');

		// Inline `◊ ...` expression parity
		const inlineRes = evaluateInlineRhizomeExpression(
			'(this.properties.storyDate - 2000-03-01) | duration: "y/mo"',
			host,
			{
				referenceTimeMs: REF_MS,
				timeZone: 'America/New_York',
				language: 'en',
				resolvedConfig: cfg,
			},
		);
		expect(inlineRes.ok).toBe(true);
		if (inlineRes.ok) expect(inlineRes.markdown).toBe('25y 7mo');

		// Explain step describes | duration
		const concepts = new Set<
			Parameters<typeof describeLiquidFilterStep>[2] extends Set<infer T> ? T : never
		>();
		const summary = describeLiquidFilterStep('duration', ['"y/mo"'], concepts);
		expect(summary).toContain('formats duration span');
		expect(concepts.has('temporal-intervals')).toBe(true);
	});

	it('rejects invalid | duration patterns and calendar units with style: "digital" in Pass 1 and Pass 2', async () => {
		// Mixed-sign months vs days/hours normalizes cleanly instead of dropping subtraction sign
		const mixedSignRes = await renderRhizomeTemplate(
			'pos={{ 3mo - 40d }}|neg={{ 40d - 3mo }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: cfg },
			},
		);
		expect(mixedSignRes.ok).toBe(true);
		expect(mixedSignRes.markdown).toBe('pos=51d|neg=-51d');

		for (const badTpl of [
			'{{ 10d | duration: "y/mo", style: "digital" }}',
			'{{ 10d | duration: "y/y" }}',
			'{{ 10d | duration: " centuries " }}',
			'{{ 10d | duration: "constructor" }}',
			'{{ 10d | duration: "__proto__" }}',
			'{{ 10d | duration: style: "roman" }}',
			'{{ 10d | duration: "y", "mo" }}',
		]) {
			const res = await renderRhizomeTemplate(badTpl, {
				runQueries: async () => ({}),
				runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: cfg },
			});
			expect(res.ok, badTpl).toBe(false);
		}

		// Dynamic Pass-2 digital + calendar unit error
		const dynRes = await renderRhizomeTemplate(
			'{% assign st = "digital" %}{{ 10d | duration: "d/h", style: st }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: cfg },
			},
		);
		expect(dynRes.ok).toBe(false);
		expect(dynRes.diagnostics[0]?.issue).toContain('digital');
	});
});
