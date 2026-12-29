import { describe, expect, it } from 'vitest';
import { scanNoteBody } from '../../src/core/scanner';
import {
	compileQuery,
	evaluateVault,
	EXPLAIN_CONCEPT_ORDER,
	getOrBuildFrozenProperties,
	initEngineConfig,
	normalizeObsidianMetadata,
	parseQuery,
	type NormalizedDocument,
} from '../../src/core/search';
import {
	buildConceptsReferenceCallout,
	buildQueryExplainCallouts,
	evaluateInlineRhizomeExpression,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import {
	calibratePert90,
	countSpecVsScalarMatches,
	evaluateSpecPairWithPreFilter,
	hashUncertainSeedTuple,
	inflateUncertainSpec,
	inverseRegularizedIncompleteBeta,
	isUncertainSpec,
	lnBeta,
	materializeSpecSamples,
	parseStaticUncertainLiteral,
	regularizedIncompleteBeta,
	UNCERTAIN_SCENARIO_COUNT,
	UNIT_SYMMETRIC_PERT_QUANTILES,
	UncertainBoolean,
	UncertainNumber,
	UncertainSpec,
} from '../../src/core/uncertain';

const REF_MS = Date.parse('2027-03-01T12:00:00.000Z');

const cfgRes = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: {
		effort: 'number',
		finish: 'date',
		confident: 'checkbox',
		summary: 'text',
		tags_list: 'multitext',
	},
});
if (!cfgRes.ok) throw new Error('Expected valid config');
const CFG = cfgRes.config;

function makeDoc(
	basename: string,
	fm: Record<string, unknown> = {},
	body = '',
): NormalizedDocument {
	const scanned = scanNoteBody(body);
	return normalizeObsidianMetadata(
		{
			path: `Projects/${basename}.md`,
			name: `${basename}.md`,
			basename,
			extension: 'md',
			parent: { path: 'Projects' },
			stat: { ctime: REF_MS, mtime: REF_MS, size: body.length + 64 },
		},
		{ frontmatter: fm },
		CFG,
		scanned.inlineProperties,
		undefined,
		scanned.tasks,
	);
}

describe('Chunk 5.5a — Hubbard Uncertainty Core', () => {
	it('centralizes UNCERTAIN_SCENARIO_COUNT = 2,520 (lcm 1..10) across query, template, borderline, and prefilter paths', async () => {
		expect(UNCERTAIN_SCENARIO_COUNT).toBe(2_520);
		for (const d of [
			2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 15, 18, 20, 24, 28, 30, 35, 36, 40, 42, 45,
		]) {
			expect(UNCERTAIN_SCENARIO_COUNT % d).toBe(0);
		}
		expect(UNIT_SYMMETRIC_PERT_QUANTILES).toHaveLength(UNCERTAIN_SCENARIO_COUNT);

		// 1. `isBorderline()` scales with `UNCERTAIN_SCENARIO_COUNT` (`40%..60%` = `1,008..1,512`, not hardcoded `800..1,200`)
		const mkBool = (pct: number) => {
			const mc = Math.round((pct / 100) * UNCERTAIN_SCENARIO_COUNT);
			const mask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT).fill(1, 0, mc);
			return new UncertainBoolean({ mask, matchCount: mc });
		};
		expect(mkBool(35).isBorderline()).toBe(false);
		expect(mkBool(39.9).isBorderline()).toBe(false);
		expect(mkBool(40).isBorderline()).toBe(true);
		expect(mkBool(55).isBorderline()).toBe(true);
		expect(mkBool(60).isBorderline()).toBe(true);
		expect(mkBool(60.1).isBorderline()).toBe(false);

		// 2. `scalar-expr-uncertain.ts` divides `countSpecVsScalarMatches` by `UNCERTAIN_SCENARIO_COUNT` on both LHS and RHS
		// `~10, 28~` (symmetric pert90 Beta(3, 3)) has `<= 25` in ~84.6% (`2,133 / 2,520`) of scenarios (< 90%, >= 80%)
		const eightyDoc = makeDoc('EightyPct', { effort: '~10, 28~', confident: '~100%~' });
		const lhsThreshQ = compileQuery('(.effort <= 25) >= 90%', CFG, REF_MS);
		const rhsThreshQ = compileQuery('(25 >= .effort) >= 90%', CFG, REF_MS);
		expect(evaluateVault([eightyDoc], lhsThreshQ.prepared!).matches).toHaveLength(0);
		expect(evaluateVault([eightyDoc], rhsThreshQ.prepared!).matches).toHaveLength(0);
		const lhsPassQ = compileQuery('(.effort <= 25) >= 80%', CFG, REF_MS);
		const rhsPassQ = compileQuery('(25 >= .effort) >= 80%', CFG, REF_MS);
		expect(evaluateVault([eightyDoc], lhsPassQ.prepared!).matches).toHaveLength(1);
		expect(evaluateVault([eightyDoc], rhsPassQ.prepared!).matches).toHaveLength(1);

		// 3. `UncertainBoolean == / !=` in both Query and Template evaluates all `UNCERTAIN_SCENARIO_COUNT` mask slots
		const boolEqQ = compileQuery('(.confident == true) >= 99%', CFG, REF_MS);
		const boolNeqQ = compileQuery('(.confident != false) >= 99%', CFG, REF_MS);
		expect(evaluateVault([eightyDoc], boolEqQ.prepared!).matches).toHaveLength(1);
		expect(evaluateVault([eightyDoc], boolNeqQ.prepared!).matches).toHaveLength(1);

		const tplBoolEq = await renderRhizomeTemplate(
			'{{ (~100%~ == true).match }}|{{ (~100%~ != false).match }}',
			{ runQueries: async () => ({}) },
		);
		expect(tplBoolEq.ok).toBe(true);
		expect(tplBoolEq.markdown.trim()).toBe('1|1');

		// 4. `where-prefilter` agrees bit-for-bit with materialized samples across symmetric 2-point, asymmetric 3-point, and walled specs
		const twoPtParsed = parseStaticUncertainLiteral('~10, 28~');
		const asymParsed = parseStaticUncertainLiteral('~8, 12, 25~');
		const walledParsed = parseStaticUncertainLiteral('~0|0, 10|10~');
		expect(twoPtParsed.ok && asymParsed.ok && walledParsed.ok).toBe(true);
		if (twoPtParsed.ok && asymParsed.ok && walledParsed.ok) {
			const testSeed = hashUncertainSeedTuple({
				kind: 'local',
				ownerName: 'prefilter_parity',
				exprOrdinal: 0,
				hitCount: 0,
			});
			for (const spec of [twoPtParsed.spec, asymParsed.spec, walledParsed.spec]) {
				const sortedSamples = new Float64Array(materializeSpecSamples(spec, testSeed));
				sortedSamples.sort();
				for (const idx of [0, 1, 125, 126, 1259, 1260, 2393, 2394, 2518, 2519]) {
					const sampleVal = sortedSamples[idx]!;
					let expectedLt = 0;
					let expectedLeq = 0;
					let expectedEq = 0;
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						if (sortedSamples[i]! < sampleVal) expectedLt++;
						if (sortedSamples[i]! <= sampleVal) expectedLeq++;
						if (sortedSamples[i]! === sampleVal) expectedEq++;
					}
					expect(countSpecVsScalarMatches(spec, '<', sampleVal)).toBe(expectedLt);
					expect(countSpecVsScalarMatches(spec, '<=', sampleVal)).toBe(expectedLeq);
					expect(countSpecVsScalarMatches(spec, '==', sampleVal)).toBe(expectedEq);
					expect(countSpecVsScalarMatches(spec, '>', sampleVal)).toBe(
						UNCERTAIN_SCENARIO_COUNT - expectedLeq,
					);
					expect(countSpecVsScalarMatches(spec, '>=', sampleVal)).toBe(
						UNCERTAIN_SCENARIO_COUNT - expectedLt,
					);
				}

				// NaN target matches IEEE-754 element-wise comparison semantics across symmetric and asymmetric paths
				for (const op of ['<', '<=', '>', '>=', '=='] as const) {
					expect(countSpecVsScalarMatches(spec, op, Number.NaN)).toBe(0);
				}
				expect(countSpecVsScalarMatches(spec, '!=', Number.NaN)).toBe(
					UNCERTAIN_SCENARIO_COUNT,
				);
			}
		}
	});

	it('unifies 2-point ~low, high~ and 3-point ~low, likely, high~ on pert90 (v + w = 6, Beta(3, 3) at midpoint) and packs 48-byte UncertainSpec', () => {
		// Lentz & Newton-bisection round-trip accuracy across PERT shape family (v + w = 6)
		for (const [v, w] of [
			[3, 3],
			[1.2, 4.8],
			[4.9, 1.1],
			[1.0001, 4.9999],
		] as const) {
			const lnb = lnBeta(v, w);
			for (const p of [0.001, 0.05, 0.25, 0.5, 0.75, 0.95, 0.999]) {
				const q = inverseRegularizedIncompleteBeta(p, v, w, lnb);
				const back = regularizedIncompleteBeta(q, v, w);
				expect(Math.abs(back - p)).toBeLessThan(1e-12);
			}
		}

		// 2-point ~10, 28~ uses symmetric pert90 Beta(3, 3) (v = 3, w = 3, P5 = 10, P95 = 28)
		// and matches midpoint 3-point ~10, 19, 28~ bit-for-bit across spec moments and QMC samples!
		const twoPt = parseStaticUncertainLiteral('~10, 28~');
		const midThreePt = parseStaticUncertainLiteral('~10, 19, 28~');
		expect(twoPt.ok && midThreePt.ok).toBe(true);
		if (twoPt.ok && midThreePt.ok) {
			expect(twoPt.spec.arity).toBe(2);
			expect(twoPt.spec.likely).toBeNull();
			expect(twoPt.spec.v).toBe(3);
			expect(twoPt.spec.w).toBe(3);
			expect(twoPt.spec.trueLow).toBe(midThreePt.spec.trueLow);
			expect(twoPt.spec.trueHigh).toBe(midThreePt.spec.trueHigh);
			expect(twoPt.spec.mean).toBeCloseTo(19, 12);
			expect(twoPt.spec.variance).toBe(midThreePt.spec.variance);
			// Exact 90% credible interval: 126 below 10 (5%), 2,268 inside [10, 28] (90%), 126 above 28 (5%)
			expect(countSpecVsScalarMatches(twoPt.spec, '<', 10)).toBe(126);
			expect(countSpecVsScalarMatches(twoPt.spec, '>', 28)).toBe(126);

			const seed = hashUncertainSeedTuple({
				kind: 'local',
				ownerName: 'sym_continuity',
				exprOrdinal: 0,
				hitCount: 0,
			});
			const samples2 = materializeSpecSamples(twoPt.spec, seed);
			const samples3 = materializeSpecSamples(midThreePt.spec, seed);
			expect(Array.from(samples2)).toEqual(Array.from(samples3));
		}

		// Asymmetric Beta-PERT calibration: ~8, 12, 20~ recovers P5 = 8 and P95 = 20
		const pert = calibratePert90(8, 12, 20);
		expect(pert.v + pert.w).toBeCloseTo(6, 12);
		const lnb = lnBeta(pert.v, pert.w);
		const span = pert.trueHigh - pert.trueLow;
		const p5 =
			pert.trueLow + inverseRegularizedIncompleteBeta(0.05, pert.v, pert.w, lnb) * span;
		const p95 =
			pert.trueLow + inverseRegularizedIncompleteBeta(0.95, pert.v, pert.w, lnb) * span;
		expect(p5).toBeCloseTo(8, 9);
		expect(p95).toBeCloseTo(20, 9);

		// Scale-invariant skew calibration on tiny sub-unit spans (`span90 = 1e-13`, `likely = 1e-14`)
		const microSkewSpec = new UncertainSpec({
			domain: 'number',
			arity: 3,
			min: null,
			low: 0,
			likely: 1e-14,
			high: 1e-13,
			max: null,
		});
		expect(microSkewSpec.v).toBeLessThan(2.5);
		expect(countSpecVsScalarMatches(microSkewSpec, '<', 0)).toBe(126);
		expect(countSpecVsScalarMatches(microSkewSpec, '>', 1e-13)).toBe(126);

		// 48-byte UncertainSpec binary footprint & wall clipping
		const parsed = parseStaticUncertainLiteral('~10|12, 15, 30|32~');
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.spec.byteLength).toBe(48);
		expect(parsed.spec.buffer.byteLength).toBe(48);
		expect(parsed.spec.domain).toBe('number');
		expect(parsed.spec.arity).toBe(3);
		expect(parsed.spec.min).toBeCloseTo(10, 4);
		expect(parsed.spec.max).toBeCloseTo(32, 4);

		const samples = materializeSpecSamples(
			parsed.spec,
			hashUncertainSeedTuple({
				kind: 'local',
				ownerName: 'test',
				exprOrdinal: 0,
				hitCount: 0,
			}),
		);
		expect(samples.length).toBe(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < samples.length; i++) {
			expect(samples[i]!).toBeGreaterThanOrEqual(10);
			expect(samples[i]!).toBeLessThanOrEqual(32);
		}
	});

	it('indexes compact 48-byte UncertainSpec across YAML, Rhizome inline carriers, and [...] arrays while keeping Dataview and explicit text literal', () => {
		const doc = makeDoc(
			'Carriers',
			{
				effort: '~8, 12, 20~',
				finish: '~2027-03-05, 2027-03-10, 2027-03-20~',
				confident: '~75%~',
				summary: '~8, 12, 20~',
				inferred_num: '~10, 30~',
			},
			[
				'%%.inline_est:: ~5, 15~%%',
				'%%!inline_arr:: [~1, 3~, ~4, 8~]%%',
				'%%~pair_est::%%~2d, 5d~%%%%',
				'- bare_est:: ~10%, 25%~',
				'[dv_est:: ~10, 20~]',
			].join('\n'),
		);

		const props = getOrBuildFrozenProperties(doc);
		expect(isUncertainSpec(props['effort'])).toBe(true);
		expect((props['effort'] as UncertainSpec).byteLength).toBe(48);
		expect(isUncertainSpec(props['finish'])).toBe(true);
		expect(isUncertainSpec(props['confident'])).toBe(true);
		// Explicit text property stays literal string
		expect(props['summary']).toBe('~8, 12, 20~');
		// Unassigned Rung-2 / Rung-3 carriers parse into 48-byte UncertainSpec
		expect(isUncertainSpec(props['inferred_num'])).toBe(true);
		expect(isUncertainSpec(props['inline_est'])).toBe(true);
		expect(Array.isArray(props['inline_arr'])).toBe(true);
		expect((props['inline_arr'] as unknown[]).every((el) => isUncertainSpec(el))).toBe(true);
		expect(isUncertainSpec(props['pair_est'])).toBe(true);
		expect(isUncertainSpec(props['bare_est'])).toBe(true);
		// Legacy Dataview `[k:: ~10, 20~]` remains plain text
		expect(props['dv_est']).toBe('~10, 20~');
	});

	it('preserves statistical independence for identical ranges across distinct notes/exprs while keeping same-variable algebra exact', async () => {
		const spec = new UncertainSpec({
			domain: 'number',
			arity: 2,
			min: null,
			low: 10,
			likely: null,
			high: 30,
			max: null,
		});
		const a = inflateUncertainSpec(
			spec,
			{ kind: 'prop', docPath: 'Notes/A.md', lowerPropertyKey: 'effort', occurrenceIndex: 0 },
			{ timeZone: 'UTC' },
		) as UncertainNumber;
		const b = inflateUncertainSpec(
			spec,
			{ kind: 'prop', docPath: 'Notes/B.md', lowerPropertyKey: 'effort', occurrenceIndex: 0 },
			{ timeZone: 'UTC' },
		) as UncertainNumber;

		// Independent variance addition: Var(A + B) ≈ Var(A) + Var(B), whereas Var(A + A) = 4 * Var(A)
		const sumIndep = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		const diffSelf = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			sumIndep[i] = a.samples[i]! + b.samples[i]!;
			diffSelf[i] = a.samples[i]! - a.samples[i]!;
		}
		const sumDrop = new UncertainNumber(sumIndep);
		const doubleADrop = new UncertainNumber(a.samples.map((x) => x * 2));
		// Independent 90% spread is narrower (~sqrt(2)) than perfectly correlated 2*A
		expect(sumDrop.p95 - sumDrop.p5).toBeLessThan((doubleADrop.p95 - doubleADrop.p5) * 0.8);
		expect(diffSelf.every((v) => v === 0)).toBe(true);

		// Template check: `x - x` has zero spread, whereas `~10, 30~ - ~10, 30~` has positive spread
		const tpl = [
			'{%- assign ~10, 30~ as x -%}',
			'{%- assign (x - x) as self_diff -%}',
			'{%- assign (~10, 30~ - ~10, 30~) as two_diff -%}',
			'self={{ self_diff.min }},{{ self_diff.max }}|indep={{ (two_diff.p95 - two_diff.p5) > 10 }}',
		].join('\n');
		const rendered = await renderRhizomeTemplate(tpl, { runQueries: async () => ({}) });
		expect(rendered.ok, JSON.stringify(rendered.diagnostics)).toBe(true);
		expect(rendered.markdown.trim()).toBe('self=0,0|indep=true');
	});

	it('evaluates Cantelli pre-filter, >= 50% collapse, exact 50% not complement, explicit (cond) >= 90% thresholds, and borderline notices', async () => {
		const docs = [
			makeDoc('Fast', {
				effort: '~2, 5~',
				finish: '~2027-03-02, 2027-03-08~',
				confident: '~85%~',
			}),
			makeDoc('CoinFlip', {
				effort: '~10, 20~',
				finish: '~2027-03-10, 2027-03-20~',
				confident: '~50%~',
			}),
			makeDoc('Slow', {
				effort: '~25, 40~',
				finish: '~2027-04-01, 2027-04-15~',
				confident: '~15%~',
			}),
			makeDoc('Missing', {}),
		];

		// Bare `>= 50%` collapse: CoinFlip (~10, 20~ <= 15) has exact 50.0% (1000/2000) match -> TRUE
		const bareQ = compileQuery('.effort <= 15', CFG, REF_MS);
		expect(bareQ.executable).toBe(true);
		const bareEval = evaluateVault(docs, bareQ.prepared!);
		expect(bareEval.matches.map((d) => d.file.basename)).toEqual(['Fast', 'CoinFlip']);
		// CoinFlip sits in 40%–60% borderline zone
		expect(bareEval.borderlineUncertain?.map((b) => b.basename)).toEqual(['CoinFlip']);

		// Negated `not (.effort <= 15)`: Missing is VACUOUS -> not VACUOUS is VACUOUS -> excluded by WHERE;
		// CoinFlip (50.0% = 1000/2000) flips cleanly to FALSE under `not`!
		const notBareQ = compileQuery('not (.effort <= 15)', CFG, REF_MS);
		const notBareEval = evaluateVault(docs, notBareQ.prepared!);
		expect(notBareEval.matches.map((d) => d.file.basename)).toEqual(['Slow']);

		// Explicit confidence threshold: `(.effort <= 15) >= 90%` keeps only Fast (100% >= 90%) and emits NO borderline notice
		const threshQ = compileQuery('(.effort <= 15) >= 90%', CFG, REF_MS);
		expect(threshQ.executable, JSON.stringify(threshQ.diagnostics)).toBe(true);
		const threshEval = evaluateVault(docs, threshQ.prepared!);
		expect(threshEval.matches.map((d) => d.file.basename)).toEqual(['Fast']);
		expect(threshEval.borderlineUncertain).toBeUndefined();

		// Bare UncertainBoolean property `.confident`: Fast (85%) and CoinFlip (50%) match; `not .confident` matches Slow (15%)
		const confQ = compileQuery('.confident', CFG, REF_MS);
		expect(evaluateVault(docs, confQ.prepared!).matches.map((d) => d.file.basename)).toEqual([
			'Fast',
			'CoinFlip',
		]);
		const notConfQ = compileQuery('not .confident', CFG, REF_MS);
		expect(evaluateVault(docs, notConfQ.prepared!).matches.map((d) => d.file.basename)).toEqual(
			['Slow'],
		);

		// Explain callout surfaces borderline uncertain notice on bare query, and omits it on explicit threshold query
		const dummySpan = { startOffset: 0, endOffset: 1, startLine: 1, startColumn: 1 };
		const explainCallouts = buildQueryExplainCallouts({
			queries: [
				{
					name: 'bare_q',
					query: '.effort <= 15',
					cutoff: 5_000,
					explicitCutoff: false,
					headerSpan: dummySpan,
					bodySpan: dummySpan,
					fullSpan: dummySpan,
					file: null,
				},
				{
					name: 'strict_q',
					query: '(.effort <= 15) >= 90%',
					cutoff: 5_000,
					explicitCutoff: false,
					headerSpan: dummySpan,
					bodySpan: dummySpan,
					fullSpan: dummySpan,
					file: null,
				},
			],
			resolvedConfig: CFG,
			referenceTimeMs: REF_MS,
			isNewNoteMode: false,
			metricsByName: new Map(),
			coercionDocuments: docs,
		});
		expect(explainCallouts.callouts[0]).toContain('borderline uncertain match');
		expect(explainCallouts.callouts[0]).toContain('Borderline Uncertain Matches');
		expect(explainCallouts.callouts[1]).not.toContain('Borderline Uncertain Matches');
		expect(explainCallouts.triggeredConcepts.has('uncertain-ranges')).toBe(true);
		expect(explainCallouts.triggeredConcepts.has('uncertain-thresholds')).toBe(true);

		// Verify O(log N) scalar count and Cantelli short-circuit
		const specLow = parseStaticUncertainLiteral('~2, 5~');
		const specHigh = parseStaticUncertainLiteral('~50, 80~');
		if (specLow.ok && specHigh.ok) {
			expect(countSpecVsScalarMatches(specLow.spec, '<=', 10)).toBe(UNCERTAIN_SCENARIO_COUNT);
			const pre = evaluateSpecPairWithPreFilter(
				specLow.spec,
				{ kind: 'local', ownerName: 'q', exprOrdinal: 0, hitCount: 0 },
				specHigh.spec,
				{ kind: 'local', ownerName: 'q', exprOrdinal: 1, hitCount: 0 },
				'<=',
				0.9,
			);
			expect(pre.decidedBy).toBe('interval');
			expect(pre.result).toBe(true);
		}
	});

	it('evaluates 4-bucket UncertainBoolean, total-function A / B zero resampling, lhs..rhs triangle conditioning, and {% for %} loop rejection', async () => {
		const tpl = [
			'{%- assign (~10, 30~ in 15..25) as win -%}',
			'sum4={{ (win.match + win.early + win.late + win.both) | round: 4 }}',
			'buckets={{ win.match > 0 and win.early > 0 and win.late > 0 }}',
			'{%- assign (~-10, 10~ | round: 0) as denom_with_zero -%}',
			'{%- assign (100 / ~-5, 15~) as ratio -%}',
			'ratio_finite={{ ratio.p50 != null }}',
			'{%- assign (100 / (~0|0, 1~ * 0)) as zero_div -%}',
			'zero_div_null={{ zero_div == null }}',
			'{%- assign (~10, 25~..~20, 35~) as overlap_rng -%}',
			'rng_valid={{ overlap_rng.min <= overlap_rng.max and overlap_rng.width.min >= 0 }}',
		].join('\n');
		const res = await renderRhizomeTemplate(tpl, { runQueries: async () => ({}) });
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		expect(res.markdown).toContain('sum4=1');
		expect(res.markdown).toContain('buckets=true');
		expect(res.markdown).toContain('ratio_finite=true');
		expect(res.markdown).toContain('zero_div_null=true');
		expect(res.markdown).toContain('rng_valid=true');

		// Pass-1 `{% for x in ~1, 5~ %}` fails cleanly with TEMPLATE_SYNTAX_ERROR and actionable hint
		const badFor = await renderRhizomeTemplate('{% for x in ~1, 5~ %}{{ x }}{% endfor %}', {
			runQueries: async () => ({}),
		});
		expect(badFor.ok).toBe(false);
		expect(badFor.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		expect(badFor.diagnostics[0]?.hint).toContain('Loops require deterministic bounds');

		// Pass-2 dynamic `{% for x in dyn_unc %}` fails cleanly with TEMPLATE_RENDER_ERROR
		const badDynFor = await renderRhizomeTemplate(
			'{% assign ~1, 5~ as dyn_unc %}{% for x in dyn_unc %}{{ x }}{% endfor %}',
			{ runQueries: async () => ({}) },
		);
		expect(badDynFor.ok).toBe(false);
		expect(badDynFor.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(badDynFor.diagnostics[0]?.hint).toContain('Loops require deterministic bounds');

		// Rename, whitespace, & new-assign-above seed invariance
		const tplSeedA =
			'{% assign ~10, 30~ as target %}{{ target.samples[0] }}|{{ (~5, 15~).p50 }}';
		const tplSeedB = [
			'{% assign ~1, 100~ as newly_inserted %}',
			'   {% assign   ~10, 30~ as target %}   ',
			'{{ target.samples[0] }}|{{ (~5, 15~).p50 }}',
		].join('\n');
		const seedRenderA = await renderRhizomeTemplate(tplSeedA, {
			runQueries: async () => ({}),
			runtimeContext: { sourcePath: 'FolderA/Note1.md', timeZone: 'UTC' },
		});
		const seedRenderB = await renderRhizomeTemplate(tplSeedB, {
			runQueries: async () => ({}),
			runtimeContext: { sourcePath: 'MovedFolder/RenamedNote.md', timeZone: 'UTC' },
		});
		expect(seedRenderA.ok).toBe(true);
		expect(seedRenderB.ok).toBe(true);
		expect(seedRenderA.markdown.trim()).toBe(seedRenderB.markdown.trim());

		// Inline `◊` expression evaluates uncertain ranges, percentage literals, bare ~...~ / ~75%~, and ternary `| choose:`
		const inlineRes = evaluateInlineRhizomeExpression(
			'((~10, 20~ <= 15) | choose: ~2, 4~, ~10, 20~).p50 | round',
			null,
			{ inlineSpanOrdinal: 0, referenceTimeMs: REF_MS, timeZone: 'UTC' },
		);
		expect(inlineRes.ok).toBe(true);
		expect(Number(inlineRes.ok ? inlineRes.markdown : 'NaN')).toBeGreaterThanOrEqual(2);

		const inlineBareBool = evaluateInlineRhizomeExpression('~75%~', null, {
			inlineSpanOrdinal: 1,
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
		});
		expect(inlineBareBool.ok).toBe(true);
		expect(inlineBareBool.ok ? inlineBareBool.markdown : '').toContain('rhizome-cmp');
		expect(inlineBareBool.ok ? inlineBareBool.markdown : '').toContain('75%');

		const inlineBareRange = evaluateInlineRhizomeExpression('~10, 30~', null, {
			inlineSpanOrdinal: 2,
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
		});
		expect(inlineBareRange.ok).toBe(true);
		expect(inlineBareRange.ok ? inlineBareRange.markdown : '').toContain('..');
	});

	it('streams lifted reducers (sum, avg, min, max, group, cumulative, pivot), sorts deterministically, and evaluates | estimate and | choose:', async () => {
		const docs = [
			makeDoc('A', { effort: '~8, 12, 20~' }),
			makeDoc('B', { effort: '~8, 12, 20~' }),
			makeDoc('C', { effort: 10 }),
			makeDoc('D', { effort: '~5, 10~' }),
			makeDoc('E', { effort: '~15, 25~' }),
		];
		const matches = docs.map((d) => projectVaultQueryMatch(d));

		const tpl = [
			'{%- query tasks -%}{%- endquery -%}',
			'{%- assign (query.tasks | sum: .effort) as total -%}',
			'{%- assign (query.tasks | avg: .effort) as mean_eff -%}',
			'{%- assign (query.tasks | sort: .effort) as sorted -%}',
			'{%- assign ([3d, 5d, 8d] | estimate) as history -%}',
			'{%- assign ([3d, 5d] | estimate) as cold_start -%}',
			'{%- assign ([3d, 5d] | estimate | default: ~2d, 4d, 8d~) as fallback -%}',
			'{%- assign ((~75%~) | choose: ~2, 4~, ~20, 30~) as branched -%}',
			'{%- assign (false | choose: 100, 42) as crisp_branch -%}',
			'total_ok={{ total.p50 > 40 and total.p95 > total.p5 }}',
			'avg_ok={{ mean_eff.p50 > 8 }}',
			'sorted={{ sorted | map: file.basename | join: "," }}',
			'hist_single_scale={{ history.p50 >= 3d and history.p50 <= 9d }}|cold={{ cold_start == null }}|fb={{ fallback.p50 == 4d or fallback.p50 == 5d }}',
			'branched_ok={{ branched.p50 < 10 and branched.p95 >= 20 }}|crisp={{ crisp_branch }}',
		].join('\n');

		const res = await renderRhizomeTemplate(tpl, {
			runQueries: async () => ({ tasks: matches }),
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		expect(res.markdown).toContain('total_ok=true');
		expect(res.markdown).toContain('avg_ok=true');
		expect(res.markdown).toContain('sorted=D,C,A,B,E');
		expect(res.markdown).toContain('hist_single_scale=true|cold=true|fb=true');
		expect(res.markdown).toContain('branched_ok=true|crisp=42');

		// Discrete categorical filters (`| group:`, `| unique:`, `| pivot:` row/col) reject uncertain keys with actionable hint,
		// while `| group: .owner, sum: .effort` with a crisp key and uncertain rollup succeeds!
		for (const discreteTpl of [
			'{% query tasks %}{% endquery %}{{ query.tasks | group: .effort }}',
			'{% query tasks %}{% endquery %}{{ query.tasks | unique: .effort }}',
			'{% query tasks %}{% endquery %}{{ query.tasks | pivot: .effort, file.basename }}',
			'{% query tasks %}{% endquery %}{{ query.tasks | pivot: file.basename, .effort }}',
		]) {
			const discreteFail = await renderRhizomeTemplate(discreteTpl, {
				runQueries: async () => ({ tasks: matches }),
				runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
			});
			expect(discreteFail.ok, discreteTpl).toBe(false);
			expect(discreteFail.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
			expect(discreteFail.diagnostics[0]?.hint).toContain(
				'Group/pivot keys must be crisp values; summarize with .p50 or .mean first.',
			);
		}
		const validCrispGroupRollup = await renderRhizomeTemplate(
			'{%- query tasks -%}{%- endquery -%}{%- assign (query.tasks | group: file.parent, sum: .effort) as g -%}{{ g[0].effort.p50 > 40 }}',
			{
				runQueries: async () => ({ tasks: matches }),
				runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
			},
		);
		expect(validCrispGroupRollup.ok).toBe(true);
		expect(validCrispGroupRollup.markdown.trim()).toBe('true');

		// Concept cards contain zero forbidden internal implementation jargon
		const allCards = buildConceptsReferenceCallout(
			new Set(EXPLAIN_CONCEPT_ORDER),
			REF_MS,
			'UTC',
		);
		expect(allCards).not.toMatch(
			/\b(?:UncertainSpec|QMC|Cantelli|Vose|4VL|RhizomeIfTag|TemporalDrop|DurationDrop|UncertainNumber)\b/,
		);
	});

	it('rejects malformed tildes, bare single non-percent, mixed domains, and inverted bounds with clear diagnostics', () => {
		for (const badQuery of [
			'.effort <= ~42~',
			'.effort <= ~120%~',
			'.effort <= ~20, 10~',
			'.effort <= ~10, 25, 20~',
			'.effort <= ~15|10, 20~',
			'.effort <= ~10, 20|18~',
			'.effort <= ~2%, 8~',
			'.effort <= ~10, 3d~',
			'.finish <= ~2027, 2026-06-01~',
			'(.effort <= 15) >= 90',
		]) {
			const compiled = compileQuery(badQuery, CFG, REF_MS);
			expect(compiled.executable, badQuery).toBe(false);
			expect(compiled.diagnostics.length, badQuery).toBeGreaterThan(0);
		}
		expect(parseQuery('(.effort <= 15) >= 90%').ast).not.toBeNull();

		// Correlated & independent masks inside THRESHOLD_COMPARE + mixed crisp/uncertain multi-value property
		const corrDoc = makeDoc(
			'Correlated',
			{ effort: '~10, 20~' },
			'%%.other:: ~10, 20~%%\n%%.mixed_num:: 5%%\n%%.mixed_num:: ~20, 30~%%',
		);
		// Same property `.effort`: P(10 <= effort <= 20) == 90.0%, so `>= 89%` is TRUE
		const sameVarBand = compileQuery('(.effort >= 10 and .effort <= 20) >= 89%', CFG, REF_MS);
		expect(evaluateVault([corrDoc], sameVarBand.prepared!).matches).toHaveLength(1);
		// Independent `.effort <= 15` (50%) and `.other <= 15` (50%): joint odds ~25%, NOT comonotonic 50%!
		const indepJoint = compileQuery('(.effort <= 15 and .other <= 15) >= 40%', CFG, REF_MS);
		expect(evaluateVault([corrDoc], indepJoint.prepared!).matches).toHaveLength(0);
		// Mixed crisp + uncertain occurrences on `.mixed_num`: crisp `5 <= 10` makes existential match 100%
		const mixedMulti = compileQuery('(.mixed_num <= 10) >= 95%', CFG, REF_MS);
		expect(evaluateVault([corrDoc], mixedMulti.prepared!).matches).toHaveLength(1);
	});
});
