import { describe, expect, it } from 'vitest';
import { compileQuery, initEngineConfig } from '../../src/core/search';
import {
	analyzeInlineRhizomeSpan,
	analyzeRhizomeCodeBlock,
	evaluateInlineRhizomeExpression,
	parseRhizomeTemplatePass1Async,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import {
	decodeUncertainSketch,
	encodeDropToSketchMeta,
	inflateUncertainSpec,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainNumber,
	UncertainSpec,
} from '../../src/core/uncertain';

const REF_MS = Date.UTC(2027, 2, 1, 12, 0, 0);
const cfgInit = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: {
		rate: 'number',
		cost: 'number',
	},
});
if (!cfgInit.ok) throw new Error('Failed engine config init');
const CFG = cfgInit.config;

describe('UncertainNumber math filters, | number formatting, isPercent propagation, and WARN_PERCENT_ADDITION', () => {
	it('snaps quantized UncertainNumber quantiles (.p5, .p50, .p80, .p95) to the rounding step without .95/.05 interpolation artifacts while keeping Kahan .mean exact', async () => {
		// Construct an UNCERTAIN_SCENARIO_COUNT-sample distribution whose sorted cuts sit right between
		// the 5% (8 vs 12), 50% (12 vs 13), and 95% (13 vs 20) step boundaries, where unquantized linear
		// interpolation produces fractional .8/.5/.35 artifacts:
		const n = UNCERTAIN_SCENARIO_COUNT;
		const i05 = Math.ceil(0.05 * n);
		const i50 = n >>> 1;
		const i95 = n - i05;
		const raw = new Float64Array(n);
		for (let i = 0; i < i05; i++) raw[i] = 8.2;
		for (let i = i05; i < i50; i++) raw[i] = 12.1;
		for (let i = i50; i < i95; i++) raw[i] = 12.9;
		for (let i = i95; i < n; i++) raw[i] = 19.8;

		const loopTpl = [
			'{%- query tasks -%}{%- endquery -%}',
			'{%- for item in query.tasks -%}',
			'{%- assign (item.properties.x | round) as r0 -%}',
			'{%- assign (item.properties.x | floor) as fl -%}',
			'{%- assign (item.properties.x | ceil) as cl -%}',
			'r0={{ r0.p5 }},{{ r0.p50 }},{{ r0.p80 }},{{ r0.p95 }}|mean={{ r0.mean | round: 2 }}',
			'fl={{ fl.p5 }},{{ fl.p50 }},{{ fl.p95 }}',
			'cl={{ cl.p5 }},{{ cl.p50 }},{{ cl.p95 }}',
			'{%- endfor -%}',
			'rneg={{ (~124, 387~ | round: -1).p5 % 10 == 0 and (~124, 387~ | round: -1).p95 % 10 == 0 }}',
			'{%- assign ~2.17%, 2.19%~ as narrow_pct -%}',
			'pct_lift={{ (narrow_pct | round: 1).p50 == (narrow_pct.p50 | round: 1) and (narrow_pct | round: 3).p50 == (narrow_pct.p50 | round: 3) }}',
		].join('\n');
		const host = {
			properties: {
				x: new UncertainNumber(raw),
			},
		};
		const loopRes = await renderRhizomeTemplate(loopTpl, {
			runQueries: async () => ({ tasks: [host] }),
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(loopRes.ok, JSON.stringify(loopRes.diagnostics)).toBe(true);
		// Without quantization snapping, r0 would emit 11.800000000000011, 12.5, 13, 13.349999999999682!
		expect(loopRes.markdown).toContain('r0=12,13,13,13|mean=12.65');
		expect(loopRes.markdown).toContain('fl=12,12,12');
		expect(loopRes.markdown).toContain('cl=13,13,13');
		expect(loopRes.markdown).toContain('rneg=true');
		expect(loopRes.markdown).toContain('pct_lift=true');
	});

	it('guards packSamplesToSketchBase64 against fabricating clamping-wall spikes on discretized/rounded distributions while preserving genuine min|/max walls', async () => {
		// Unclamped narrow range piped through `| round` discretizes 2,000 samples onto ~5 integers,
		// naturally placing > 20 samples at the lowest and highest integer buckets without any `min|`/`|max` wall:
		const spec = new UncertainSpec({
			domain: 'number',
			arity: 2,
			min: null,
			low: 1.2,
			likely: null,
			high: 3.8,
			max: null,
		});
		const baseDrop = inflateUncertainSpec(
			spec,
			{ kind: 'local', ownerName: 'sk', exprOrdinal: 0, hitCount: 0 },
			{ timeZone: 'UTC', referenceTimeMs: REF_MS },
		) as UncertainNumber;

		const roundedSamples = new Float64Array(baseDrop.samples.length);
		for (let i = 0; i < baseDrop.samples.length; i++) {
			roundedSamples[i] = Math.round(baseDrop.samples[i]!);
		}
		const roundedDrop = new UncertainNumber(roundedSamples);
		const meta = encodeDropToSketchMeta(roundedDrop);
		const decoded = decodeUncertainSketch(meta.base64);
		expect(decoded).not.toBeNull();
		expect(decoded!.minWallPct).toBe(0);
		expect(decoded!.maxWallPct).toBe(0);

		// Genuine `0|` hard wall concentrating a real spike MUST still record `minWallPct > 0`:
		const walledSpec = new UncertainSpec({
			domain: 'number',
			arity: 3,
			min: 0,
			low: 0,
			likely: 1,
			high: 10,
			max: null,
		});
		const walledDrop = inflateUncertainSpec(
			walledSpec,
			{ kind: 'local', ownerName: 'sk', exprOrdinal: 1, hitCount: 0 },
			{ timeZone: 'UTC', referenceTimeMs: REF_MS },
		) as UncertainNumber;
		const walledDecoded = decodeUncertainSketch(encodeDropToSketchMeta(walledDrop).base64);
		expect(walledDecoded).not.toBeNull();
		expect(walledDecoded!.minWallPct).toBeGreaterThan(0);
	});

	it('lifts UncertainNumericInterval through | round, | floor, | ceil, | abs, and | clamp preserving low <= high per scenario', async () => {
		const tpl = [
			'{%- assign (~1.24, 2.76~..~4.12, 6.89~ | round: 1) as r_int -%}',
			'{%- assign (~1.2, 2.8~..~4.1, 6.9~ | floor) as fl_int -%}',
			'{%- assign (~1.2, 2.8~..~4.1, 6.9~ | ceil) as cl_int -%}',
			'{%- assign (~-8.4, -5.2~..~-3.1, -1.2~ | abs) as abs_neg -%}',
			'{%- assign (~-4, -1~..~2, 6~ | abs) as abs_straddle -%}',
			'{%- assign (~-5, 2~..~8, 15~ | clamp: min: 0, max: 10) as clamped_int -%}',
			'r={{ r_int != null and r_int.min <= r_int.max }}',
			'fl={{ fl_int != null and fl_int.start.p50 == (fl_int.start.p50 | round) }}',
			'cl={{ cl_int != null and cl_int.end.p50 == (cl_int.end.p50 | round) }}',
			'abs_neg={{ abs_neg != null and abs_neg.min > 0.5 and abs_neg.start.p5 >= 1.19 and abs_neg.start.p50 <= abs_neg.end.p50 }}',
			'abs_straddle={{ abs_straddle != null and abs_straddle.min == 0 and abs_straddle.max > 0 }}',
			'clamp={{ clamped_int != null and clamped_int.min >= 0 and clamped_int.max <= 10 }}',
		].join('\n');

		const res = await renderRhizomeTemplate(tpl, { runQueries: async () => ({}) });
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		expect(res.markdown).toContain('r=true');
		expect(res.markdown).toContain('fl=true');
		expect(res.markdown).toContain('cl=true');
		expect(res.markdown).toContain('abs_neg=true');
		expect(res.markdown).toContain('abs_straddle=true');
		expect(res.markdown).toContain('clamp=true');
	});

	it('propagates isPercent conservatively across +, -, *, / (retaining isPercent on 1 ± % and fixing 1000 * ~10%, 50%~) and keeps the .rhizome-dist sparkline when formatting with | number', async () => {
		const tpl = [
			'mul_qty={{ (1000 * ~10%, 50%~) }}',
			'mul_qty_rev={{ (~10%, 50%~ * 1000) }}',
			'mul_growth={{ (1000 * (1 + ~10%, 50%~)) }}',
			'mul_pct_pct={{ (~20%, 50%~ * ~50%, 80%~) }}',
			'mul_crisp_pct={{ (50% * ~20%, 40%~) }}',
			'add_pct_pct={{ (~10%, 20%~ + ~5%, 10%~) }}',
			'add_pct_crisp={{ (~10%, 20%~ + 5%) }}',
			'sub_crisp_pct={{ (100% - ~10%, 20%~) }}',
			'add_one_pct={{ (1 + ~10%, 20%~) }}',
			'sub_one_pct={{ (1 - ~10%, 20%~) }}',
			'sub_pct_one={{ (~10%, 20%~ - 1) }}',
			'div_pct_num={{ (~10%, 50%~ / 2) }}',
			'div_pct_pct={{ (~20%, 40%~ / ~10%, 20%~) }}',
			'div_num_pct={{ (50 / ~10%, 50%~) }}',
			'fmt_pct_default={{ ~2.18%, 8.76%~ | number: 1 }}',
			'fmt_pct_override_dec={{ ~2.18%, 8.76%~ | number: 3, style: "decimal" }}',
			'fmt_usd={{ (1000 * (1 + ~10%, 50%~)) | number: 2, currency: "USD" }}',
			'fmt_interval={{ (~1.2, 2.8~..~4.1, 6.9~) | number: 2 }}',
		].join('\n');

		const res = await renderRhizomeTemplate(tpl, {
			runQueries: async () => ({}),
			runtimeContext: { isReactive: true, language: 'en-US', timeZone: 'UTC' },
		});
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);

		const lines = Object.fromEntries(
			res.markdown
				.trim()
				.split('\n')
				.map((l) => {
					const idx = l.indexOf('=');
					return [l.slice(0, idx), l.slice(idx + 1)];
				}),
		);

		// 1000 * ~10%, 50%~ and 1000 * (1 + ~10%, 50%~) are plain quantities (NO `%` sign on range values!):
		expect(lines['mul_qty']).toContain(
			'<span class="rhizome-dist-range">100.2 .. 499.8</span>',
		);
		expect(lines['mul_qty']).toContain('50/50: 300"');
		expect(lines['mul_qty_rev']).toContain(
			'<span class="rhizome-dist-range">100.2 .. 499.8</span>',
		);
		expect(lines['mul_qty_rev']).toContain('50/50: 300"');
		expect(lines['mul_growth']).toContain(
			'<span class="rhizome-dist-range">1100.2 .. 1499.8</span>',
		);
		expect(lines['mul_growth']).toContain('50/50: 1300"');

		// Pct * Pct and Crisp% * Pct preserve `%`:
		expect(lines['mul_pct_pct']).toContain('% ..');
		expect(lines['mul_crisp_pct']).toContain('% ..');

		// Pct + Pct, Pct + 5%, 100% - Pct, 1 + Pct, 1 - Pct, and Pct - 1 all preserve `%`:
		expect(lines['add_pct_pct']).toContain('% ..');
		expect(lines['add_pct_crisp']).toContain('% ..');
		expect(lines['sub_crisp_pct']).toContain('50/50: 85%"');
		expect(lines['add_one_pct']).toContain('50/50: 115%"');
		expect(lines['sub_one_pct']).toContain('50/50: 85%"');
		expect(lines['sub_pct_one']).toContain('50/50: -85%"');

		// Pct / NonPct preserves `%`; Pct / Pct and NonPct / Pct clear `%`:
		expect(lines['div_pct_num']).toContain('50/50: 15%"');
		expect(lines['div_pct_pct']).not.toMatch(/\d% \.\./);
		expect(lines['div_num_pct']).not.toMatch(/\d% \.\./);

		// `| number` formats the number labels inside `.rhizome-dist` while keeping the sparkline SVG!
		expect(lines['fmt_pct_default']).toContain('class="rhizome-dist"');
		expect(lines['fmt_pct_default']).toContain('class="rhizome-sparkline"');
		expect(lines['fmt_pct_default']).toContain(
			'<span class="rhizome-dist-range">2.2% .. 8.8%</span>',
		);
		expect(lines['fmt_pct_override_dec']).toContain('class="rhizome-dist"');
		expect(lines['fmt_pct_override_dec']).toContain(
			'<span class="rhizome-dist-range">0.022 .. 0.088</span>',
		);
		expect(lines['fmt_usd']).toContain('class="rhizome-dist"');
		expect(lines['fmt_usd']).toContain('50/50: $1,300.00"');
		expect(lines['fmt_interval']).toContain('class="rhizome-dist"');

		// One-time output preserves `| number: ...` inside the self-contained `◊ "<sketch>" | dist` code span:
		const oneTimeRes = await renderRhizomeTemplate(
			'{{ ~2.18%, 8.76%~ | number: 1 }}\n{{ ~100, 200~ | number: 2, currency: "USD" | plot }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { isReactive: false, language: 'en-US', timeZone: 'UTC' },
			},
		);
		expect(oneTimeRes.ok).toBe(true);
		expect(oneTimeRes.markdown).toContain('| dist: "percent" | number: 1`');
		expect(oneTimeRes.markdown).toContain(
			'| dist: "number" | number: 2, currency: "USD" | plot',
		);
		const [oneTimeSpanLine] = oneTimeRes.markdown.trim().split('\n');
		const rehydratedSpan = evaluateInlineRhizomeExpression(
			oneTimeSpanLine!.slice(2, -1), // strip `◊ and trailing `
			null,
			{ inlineSpanOrdinal: 0, language: 'en-US', timeZone: 'UTC', isReactive: true },
		);
		expect(rehydratedSpan.ok).toBe(true);
		if (rehydratedSpan.ok) {
			expect(rehydratedSpan.markdown).toContain('class="rhizome-dist"');
			expect(rehydratedSpan.markdown).toContain('class="rhizome-sparkline"');
			expect(rehydratedSpan.markdown).toContain('2.2% .. 8.8%');
		}

		// Reactive `| plot` after `| number` formats plot summary/axis/hover labels with the attached formatter:
		const plotUsd = await renderRhizomeTemplate(
			'{{ ~100, 200~ | number: 2, currency: "USD" | plot }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { isReactive: true, language: 'en-US', timeZone: 'UTC' },
			},
		);
		expect(plotUsd.ok).toBe(true);
		expect(plotUsd.markdown).toContain('class="rhizome-plot"');
		expect(plotUsd.markdown).toContain('$150.00');
	});

	it('emits non-blocking WARN_PERCENT_ADDITION on |N| > 1 ± % literals across Query, Template, and inline ◊ while skipping 0 and ±1 variations', async () => {
		// 1. Query Pass 1: warns on 1000 + ~10%, 50%~, ~10%, 50%~ - 1234, 1000 + 10%, 10% + 1000; stays executable!
		for (const warnQuery of [
			'.cost <= 1000 + ~10%, 50%~',
			'.cost <= ~10%, 50%~ - 1234',
			'.cost <= 1000 + 10%',
			'.cost <= 10% + 1000',
		]) {
			const compiled = compileQuery(warnQuery, CFG, REF_MS);
			expect(compiled.executable, warnQuery).toBe(true);
			const warn = compiled.diagnostics.find((d) => d.code === 'WARN_PERCENT_ADDITION');
			expect(warn, warnQuery).toBeDefined();
			expect(warn?.severity).toBe('warning');
			expect(warn?.hint).toContain('*');
		}

		// 2. Query Pass 1: skips 1 + %, 1 - %, % + 1, % - 1, -1 + %, 0 + %, and % ± %!
		for (const cleanQuery of [
			'.rate <= 1 + ~10%, 50%~',
			'.rate <= 1 - ~10%, 50%~',
			'.rate <= ~10%, 50%~ + 1',
			'.rate <= ~10%, 50%~ - 1',
			'.rate <= -1 + ~10%, 50%~',
			'.rate <= 0 + ~10%, 50%~',
			'.rate <= 1 + 10%',
			'.rate <= 1 - 10%',
			'.rate <= 100% - ~10%, 50%~',
			'.rate <= ~10%, 20%~ + 5%',
			'.cost <= 1000 * (1 + ~10%, 50%~)',
		]) {
			const compiled = compileQuery(cleanQuery, CFG, REF_MS);
			expect(compiled.executable, cleanQuery).toBe(true);
			expect(
				compiled.diagnostics.some((d) => d.code === 'WARN_PERCENT_ADDITION'),
				cleanQuery,
			).toBe(false);
		}

		// 3. Template Pass 1 / Codeblock Analyzer & Pass 2 non-blocking evaluation:
		const tplWarnSrc = [
			'{% assign (1000 + ~10%, 50%~) as bad_add %}',
			'{{ ~10%, 50%~ - 1234 }}',
			'{{ 1000 * (1 + ~10%, 50%~) }}',
			'{{ 1 - ~10%, 30%~ }}',
		].join('\n');
		const analysis = analyzeRhizomeCodeBlock(tplWarnSrc, CFG, REF_MS);
		const tplWarns = analysis.diagnostics.filter((d) => d.code === 'WARN_PERCENT_ADDITION');
		expect(tplWarns).toHaveLength(2);
		expect(tplWarns[0]?.severity).toBe('warning');
		expect(tplWarns[0]?.hint).toContain('1000 * (1 + ~10%, 50%~)');

		const rendered = await renderRhizomeTemplate(tplWarnSrc, {
			runQueries: async () => ({}),
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(rendered.ok).toBe(true);
		expect(rendered.diagnostics.filter((d) => d.code === 'WARN_PERCENT_ADDITION')).toHaveLength(
			2,
		);

		// 4. Inline `◊` analyzer: warns on `◊ 1000 + ~10%, 50%~`, clean on `◊ 1 - ~10%, 50%~`:
		const inlineWarn = analyzeInlineRhizomeSpan('◊ 1000 + ~10%, 50%~');
		expect(inlineWarn.diagnostics.some((d) => d.code === 'WARN_PERCENT_ADDITION')).toBe(true);

		const inlineClean = analyzeInlineRhizomeSpan('◊ 1000 * (1 + ~10%, 50%~)');
		expect(inlineClean.diagnostics.some((d) => d.code === 'WARN_PERCENT_ADDITION')).toBe(false);

		const inlineEval = evaluateInlineRhizomeExpression('1000 + 10%', null, {
			inlineSpanOrdinal: 0,
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
		});
		expect(inlineEval.ok).toBe(true);
		if (inlineEval.ok) {
			expect(inlineEval.markdown).toBe('1000.1');
		}
	});

	it('covers review edge cases: tag-slice span offsets, partial Pass-1 warnings, parenthesized (5%), quantum+isPercent formatting, | choose quantum preservation, and % - negative hints', async () => {
		// 1. Tag-slice span offset accuracy inside `{% heading %}` on line 3 (not line 1!):
		const tagSliceSrc = [
			'Intro line 1',
			'Intro line 2',
			'{% heading (2 + ~10%, 50%~) %}Title{% endheading %}',
		].join('\n');
		const tagSliceAnalysis = analyzeRhizomeCodeBlock(tagSliceSrc, CFG, REF_MS);
		const headingWarn = tagSliceAnalysis.diagnostics.find(
			(d) => d.code === 'WARN_PERCENT_ADDITION',
		);
		expect(headingWarn).toBeDefined();
		expect(headingWarn?.span.startLine).toBe(3);
		expect(tagSliceSrc.slice(headingWarn!.startOffset, headingWarn!.endOffset)).toBe(
			'2 + ~10%, 50%~',
		);

		// 2. External partial file Pass-1 `WARN_PERCENT_ADDITION`:
		const partialPass1 = await parseRhizomeTemplatePass1Async(
			'{% render "card" %}',
			undefined,
			async (p) =>
				p.endsWith('/partials/card.md')
					? ['```rhizome', 'Line 1', '{{ 500 + ~10%, 20%~ }}', '```'].join('\n')
					: null,
		);
		const partialWarn = partialPass1.env.diagnostics.find(
			(d) => d.code === 'WARN_PERCENT_ADDITION',
		);
		expect(partialWarn).toBeDefined();
		expect(partialWarn?.file).toContain('partials/card.md');
		expect(partialWarn?.span?.startLine).toBe(2);

		// 3. Parenthesized crisp percent literals `(5%)` and `(50%)` preserve `isPercent`:
		const parenPctRes = await renderRhizomeTemplate(
			'add={{ ~10%, 20%~ + (5%) }}\nmul={{ (50%) * ~20%, 40%~ }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { isReactive: true, language: 'en-US', timeZone: 'UTC' },
			},
		);
		expect(parenPctRes.ok).toBe(true);
		const [parenAdd, parenMul] = parenPctRes.markdown.trim().split('\n');
		expect(parenAdd).toContain('%');
		expect(parenMul).toContain('%');

		// 4. `isPercent` + `quantumPrecision` honors rounded decimals, and `| choose` preserves `quantumPrecision`:
		const qPctSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(0.012346);
		const qPctDrop = new UncertainNumber(qPctSamples, {
			isPercent: true,
			quantumPrecision: 6,
		});
		expect(qPctDrop.toString()).toBe('1.2346% .. 1.2346%');

		const chooseQuantumRes = await renderRhizomeTemplate(
			'{%- assign (~50%~ | choose: (~8.1, 12.9~ | round), (~15.1, 19.9~ | round)) as muxed -%}{{ muxed.p5 == (muxed.p5 | round) and muxed.p50 == (muxed.p50 | round) and muxed.p95 == (muxed.p95 | round) }}',
			{ runQueries: async () => ({}) },
		);
		expect(chooseQuantumRes.ok).toBe(true);
		expect(chooseQuantumRes.markdown.trim()).toBe('true');

		// 5. `% - -1234` hint never emits invalid `--1234` syntax:
		const negQuery = compileQuery('.cost <= 10% - -1234', CFG, REF_MS);
		const negWarn = negQuery.diagnostics.find((d) => d.code === 'WARN_PERCENT_ADDITION');
		expect(negWarn).toBeDefined();
		expect(negWarn?.hint).not.toContain('--');

		const negTpl = analyzeRhizomeCodeBlock('{{ ~10%, 50%~ - -1234 }}', CFG, REF_MS);
		const negTplWarn = negTpl.diagnostics.find((d) => d.code === 'WARN_PERCENT_ADDITION');
		expect(negTplWarn).toBeDefined();
		expect(negTplWarn?.hint).not.toContain('--');
	});
});
