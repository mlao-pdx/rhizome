import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initEngineConfig } from '../../src/core/search';
import {
	buildConceptsReferenceCallout,
	buildTemplateExplainPlanCallout,
	evaluateInlineRhizomeExpression,
	parseRhizomeTemplatePass1,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
	RenderTelemetryCollector,
} from '../../src/core/templates';
import {
	computeUncertainKde,
	encodeDropToSketchMeta,
	hydrateUncertainDropFromSketch,
	inflateUncertainSpec,
	UNCERTAIN_DROP_BRAND_SYMBOL,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainDuration,
	UncertainNumber,
	UncertainSpec,
} from '../../src/core/uncertain';

const REF_MS = Date.UTC(2027, 2, 1, 12, 0, 0);
const cfgInit = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: { finish: 'date' },
});
if (!cfgInit.ok) throw new Error('Failed engine config init');
const CFG = cfgInit.config;

async function evalTpl(source: string, isReactive = true) {
	return renderRhizomeTemplate(source, {
		runQueries: async () => ({}),
		runtimeContext: {
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
			isReactive,
			sourcePath: 'Projects/Pricing.md',
		},
	});
}

describe('Uncertainty Rev 1.2 — Quantile Ladder & .spread, Multi-Cluster KDE/Sketch/Alerts, Centered Tornado, Plain-English Copy, & Lucide Icons', () => {
	it('exposes .p10, .p25, .p75, .p90, .low, .high, and .spread across UncertainNumber, UncertainDuration, UncertainTemporalInterval, and UncertainNumericInterval while omitting .mode', async () => {
		const tpl = [
			'{%- assign (~10, 20, 40~ | round) as num -%}',
			'{%- assign ~4d, 8d, 20d~ as dur -%}',
			'{%- assign (2027-03-01 + dur) as dt -%}',
			'{%- assign (~10, 20~..~30, 50~) as iv -%}',
			'num_order={{ num.p5 <= num.p10 and num.p10 <= num.p25 and num.p25 <= num.p50 and num.p50 <= num.p75 and num.p75 <= num.p80 and num.p80 <= num.p90 and num.p90 <= num.p95 }}',
			'num_alias={{ num.low == num.p5 and num.high == num.p95 and num.spread == (num.p95 - num.p5) }}',
			'num_nomode={{ num.mode == null }}',
			'dur_order={{ dur.p5 <= dur.p10 and dur.p10 <= dur.p25 and dur.p25 <= dur.p50 and dur.p50 <= dur.p75 and dur.p75 <= dur.p80 and dur.p80 <= dur.p90 and dur.p90 <= dur.p95 }}',
			'dur_spread={{ dur.low == dur.p5 and dur.high == dur.p95 and dur.spread == 16d }}',
			'dur_nomode={{ dur.mode == null }}',
			'dt_order={{ dt.p5 <= dt.p10 and dt.p10 <= dt.p25 and dt.p25 <= dt.p50 and dt.p50 <= dt.p75 and dt.p75 <= dt.p80 and dt.p80 <= dt.p90 and dt.p90 <= dt.p95 }}',
			'dt_spread={{ dt.low == dt.p5 and dt.high == dt.p95 and dt.spread == 16d }}',
			'dt_nomode={{ dt.mode == null }}',
			'iv_spread={{ iv.spread == (iv.end.p95 - iv.start.p5) and iv.width != null }}',
		].join('\n');

		const res = await evalTpl(tpl);
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		if (!res.ok) return;
		expect(res.markdown).toBe(
			[
				'num_order=true',
				'num_alias=true',
				'num_nomode=true',
				'dur_order=true',
				'dur_spread=true',
				'dur_nomode=true',
				'dt_order=true',
				'dt_spread=true',
				'dt_nomode=true',
				'iv_spread=true',
			].join('\n'),
		);
	});

	it('resolves multi-cluster bimodal mixtures cleanly in computeUncertainKde and preserves twin clusters across 32-byte Base64 sketches', async () => {
		// 50% discount factor applying 40% off a ~950, 1000, 1050~ price -> clusters near 600 and 1000:
		const res = await evalTpl(
			[
				'{%- assign ~50%~ as hasDiscount -%}',
				'{%- assign ~950, 1000, 1050~ as basePrice -%}',
				'{%- assign ((hasDiscount | choose: (basePrice * 60%), basePrice) | number: 0, currency: "USD") as netPrice -%}',
				'{{ netPrice }}',
				'{{ netPrice | plot: title: "Net Price Forecast" }}',
			].join('\n'),
			true,
		);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		// Plain-English multi-cluster badge on `| plot` with Lucide `split` icon and muted hollow-middle guide:
		expect(res.markdown).toContain('rhizome-plot-cluster-badge');
		expect(res.markdown).toContain('2 clusters, near $600 (50%) or $1,000 (50%)');
		expect(res.markdown).toContain('rhizome-plot-guide-median is-hollow');
		expect(res.markdown).not.toMatch(/\blikely\b/i);

		// Inline badge hover/aria-label warns about the 2 clusters and hollow 50/50 mark in plain text (no SVG in aria-label):
		const inlineMatch = /<span class="rhizome-dist"[^>]*aria-label="([^"]+)"/.exec(
			res.markdown,
		);
		expect(inlineMatch).not.toBeNull();
		expect(inlineMatch![1]).toContain('90% range:');
		expect(inlineMatch![1]).toContain('2 clusters');
		expect(inlineMatch![1]).not.toContain('<svg');
		expect(inlineMatch![1]).not.toMatch(/\blikely\b/i);

		// Direct KDE check: valley at midpoint (~800) drops near 0 instead of Silverman oversmoothing:
		const baseSpec = new UncertainSpec({
			domain: 'number',
			arity: 3,
			min: null,
			low: 950,
			likely: 1000,
			high: 1050,
			max: null,
		});
		const baseDrop = inflateUncertainSpec(
			baseSpec,
			{ kind: 'local', ownerName: 'bp', exprOrdinal: 0, hitCount: 0 },
			{ timeZone: 'UTC', referenceTimeMs: REF_MS },
		) as UncertainNumber;
		const bimodalSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		const half = UNCERTAIN_SCENARIO_COUNT >>> 1;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			bimodalSamples[i] = i < half ? baseDrop.samples[i]! * 0.6 : baseDrop.samples[i]!;
		}
		const kde = computeUncertainKde(bimodalSamples, 64);
		expect(kde.clusters).toHaveLength(2);
		expect(kde.hollowMiddle).toBe(true);
		expect(kde.density[32]!).toBeLessThan(0.05);

		// Sketch round-trip preserves both clusters across the 44-char 32-byte Base64 sketch!
		const bimodalDrop = new UncertainNumber(bimodalSamples);
		const meta = encodeDropToSketchMeta(bimodalDrop);
		expect(meta.base64).toHaveLength(44);
		const rehydrated = hydrateUncertainDropFromSketch({
			base64: meta.base64,
			domain: meta.domain,
			unit: meta.unit,
			timeZone: 'UTC',
			referenceTimeMs: REF_MS,
			language: 'en',
		}) as UncertainNumber;
		const rehydratedKde = computeUncertainKde(rehydrated.samples, 64);
		expect(rehydratedKde.clusters.length).toBeGreaterThanOrEqual(2);
		expect(rehydratedKde.hollowMiddle).toBe(true);

		// Unimodal PERT has exactly 1 cluster and hollowMiddle === false (zero cluster badge noise):
		const unimodalKde = computeUncertainKde(baseDrop.samples, 64);
		expect(unimodalKde.clusters).toHaveLength(1);
		expect(unimodalKde.hollowMiddle).toBe(false);
	});

	it('emits a plain-English split-cluster Things to Check alert in rhizome-sample when 50/50 lands in an empty gap', async () => {
		const src = [
			'{%- assign ~50%~ as hasDiscount -%}',
			'{%- assign ~950, 1000, 1050~ as basePrice -%}',
			'{%- assign ((hasDiscount | choose: (basePrice * 60%), basePrice) | number: 0, currency: "USD") as netPrice -%}',
			'Price: {{ netPrice }} (middle {{ netPrice.p50 }})',
		].join('\n');
		const parsed = parseRhizomeTemplatePass1(src);
		const telemetry = new RenderTelemetryCollector();
		const rendered = await renderParsedRhizomeTemplate(
			src,
			parsed,
			{},
			{
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				isReactive: true,
				sourcePath: 'Projects/Pricing.md',
			},
			undefined,
			{ telemetry },
		);
		expect(rendered.ok, JSON.stringify(rendered.diagnostics)).toBe(true);
		const explain = buildTemplateExplainPlanCallout({
			source: src,
			parsed,
			renderResult: rendered,
			runtimeContext: {
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				sourcePath: 'Projects/Pricing.md',
			},
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
			telemetry,
		});
		expect(explain.hasWarnings).toBe(true);
		expect(explain.calloutMarkdown).toContain('Split into 2 clusters');
		expect(explain.calloutMarkdown).toContain('$600');
		expect(explain.calloutMarkdown).toContain('$1,000');
		expect(explain.calloutMarkdown).toContain('| drivers');
		expect(explain.calloutMarkdown).not.toMatch(/\blikely\b/i);
	});

	it('centers the continuous Tornado baseline spine at 50% on a shared 3-column grid, uses plain 50/50 English, and replaces Unicode markers with Lucide SVGs', async () => {
		// Asymmetric right-skewed drivers: baseline ~ 14d, low ~ 9d (-5d), high ~ 28d (+14d)
		const res = await evalTpl(
			[
				'{%- assign ~6d, 10d, 28d~ as migration -%}',
				'{%- assign ~2d, 4d, 7d~ as qa -%}',
				'{%- assign (migration + qa) as totalDays -%}',
				'{{ totalDays | drivers }}',
				'{{ (totalDays <= 18d) | drivers }}',
				'{{ totalDays | drivers: versus: 16d, goal: "min" }}',
			].join('\n'),
			true,
		);
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		// Plain-English titles and subtitles (zero "Drivers for", "Baseline median", "Info ceiling", or "likely"):
		expect(res.markdown).toContain('What sways ');
		expect(res.markdown).toContain('50/50: ');
		expect(res.markdown).toContain('Overall odds:');
		expect(res.markdown).toContain('Max time saved by knowing ahead:');
		expect(res.markdown).not.toContain('Baseline median:');
		expect(res.markdown).not.toContain('Info ceiling:');
		expect(res.markdown).not.toMatch(/\blikely\b/i);

		// Tornado baseline spine sits dead-center (`padX + 0.5 * trackW = 8 + 132 = 140`) on asymmetric swings!
		const tornadoSection = res.markdown.split('<div class="rhizome-drivers ')[1]!;
		const baseXMatch = /class="rhizome-drivers-baseline" x1="([0-9.]+)"/.exec(tornadoSection);
		expect(baseXMatch).not.toBeNull();
		expect(Number(baseXMatch![1])).toBeCloseTo(140, 1);

		// Swing readouts use inline Lucide SVGs (`arrow-down` / `arrow-up`), never raw `\u2193` / `\u2191` text glyphs:
		expect(res.markdown).toContain('data-lucide-icon="arrow-down"');
		expect(res.markdown).toContain('data-lucide-icon="arrow-up"');
		expect(res.markdown).not.toContain('\u2193');
		expect(res.markdown).not.toContain('\u2191');

		// CSS checks: shared 3-column grid on `.rhizome-drivers-rows` + `lucide-check` / `lucide-x` on `[!uncertain]`:
		const cssRaw = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf8');
		expect(cssRaw).not.toContain('lucide-scale');
		expect(cssRaw).toContain('lucide-check');
		expect(cssRaw).toContain('lucide-x');
		const rowsRule = /\.rhizome-drivers-rows\s*\{[^}]*\}/.exec(cssRaw);
		expect(rowsRule?.[0]).toContain('grid-template-columns:');

		// Inline uncertain {% if %} pill renders Lucide `check` and `x` SVGs:
		const inlineIf = await evalTpl('Gate: {% if ~75%~ %}Ship{% else %}Hold{% endif %}', true);
		expect(inlineIf.ok).toBe(true);
		if (inlineIf.ok) {
			expect(inlineIf.markdown).toContain('data-lucide-icon="check"');
			expect(inlineIf.markdown).toContain('data-lucide-icon="x"');
		}

		// Concepts Reference cards use plain high-school English without Spearman / rho^2 / sqrt(N):
		const concepts = buildConceptsReferenceCallout(
			new Set([
				'uncertain-ranges',
				'uncertain-thresholds',
				'uncertain-estimate',
				'uncertain-drivers',
			]),
			REF_MS,
			'UTC',
		);
		expect(concepts).not.toContain('Spearman');
		expect(concepts).not.toContain('rho^2');
		expect(concepts).not.toContain('sqrt(N)');
		expect(concepts).toContain('.spread');
		expect(concepts).toContain('back-of-the-napkin');
		expect(concepts).toContain('qualified professional');

		// Even when only `uncertain-thresholds` or `uncertain-estimate` is triggered, the
		// back-of-the-napkin scope note appears once in Concepts Reference — and never when no
		// uncertain concepts are triggered:
		const thresholdOnlyConcepts = buildConceptsReferenceCallout(
			new Set(['uncertain-thresholds']),
			REF_MS,
			'UTC',
		);
		expect(thresholdOnlyConcepts).toContain('back-of-the-napkin');
		const nonUncertainConcepts = buildConceptsReferenceCallout(
			new Set(['epistemic-4vl', 'temporal-intervals']),
			REF_MS,
			'UTC',
		);
		expect(nonUncertainConcepts).not.toContain('back-of-the-napkin');

		// Inline lozenge works with new accessors too:
		const loz = evaluateInlineRhizomeExpression('(~10d, 30d~).spread', null, {
			inlineSpanOrdinal: 0,
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
		});
		expect(loz.ok && loz.markdown).toBe('20d');
	});

	it('covers all Rev 1.2 review edge cases: non-circular brand, unsafe path sanitization, quantized KDE, basin merging, 75/25 sketch jump, rounded duration spread, output-only telemetry, and date-span .width', async () => {
		// 1 & 6 & 9. UncertainDuration brand symbol + rounded endpoint `.spread == (high - low)` + UncertainTemporalInterval `.width`:
		const durSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		const tailCut = Math.ceil(0.0525 * UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			// p5 = 4.2 -> 4d, p95 = 20.6 -> 21d -> high - low = 17d (whereas round(20.6 - 4.2) = 16d!)
			durSamples[i] =
				i <= tailCut ? 4.2 : i >= UNCERTAIN_SCENARIO_COUNT - 1 - tailCut ? 20.6 : 10;
		}
		const durDrop = new UncertainDuration(durSamples, 'day');
		expect(durDrop[UNCERTAIN_DROP_BRAND_SYMBOL]).toBe(true);
		expect(durDrop.low.toString()).toBe('4d');
		expect(durDrop.high.toString()).toBe('21d');
		expect(durDrop.spread.toString()).toBe('17d');

		const dtWidthRes = await evalTpl(
			'{%- assign ((2027-03-01 + ~1d, 3d~)..(2027-03-10 + ~2d, 5d~)) as span -%}{{ span.width.p50 == span.duration.p50 }}',
		);
		expect(dtWidthRes.ok && dtWidthRes.markdown).toBe('true');

		// 3. Quantized integer PERT (`~1, 3, 6~ | round`) stays unimodal (no spiky false multi-cluster):
		const qRes = await evalTpl('{{ (~1, 3, 6~ | round) | plot }}');
		expect(qRes.ok).toBe(true);
		if (qRes.ok) {
			expect(qRes.markdown).not.toContain('rhizome-plot-cluster-badge');
		}

		// 4. Sub-10% sliver basin (`6%` around 100, `47%` around 500, `47%` around 900) merges into its neighbor so shares sum over all scenarios (~53% + 47% = 100%, not 50%/50%):
		const sliverSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		const c1 = Math.round(0.06 * UNCERTAIN_SCENARIO_COUNT);
		const c2 = Math.round(0.53 * UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const jitter = ((i * 7) % 11) - 5;
			sliverSamples[i] = i < c1 ? 100 + jitter : i < c2 ? 500 + jitter : 900 + jitter;
		}
		const sliverKde = computeUncertainKde(sliverSamples, 64);
		expect(sliverKde.clusters).toHaveLength(2);
		expect(Math.round(sliverKde.clusters[0]!.share * 100)).toBe(53);
		expect(Math.round(sliverKde.clusters[1]!.share * 100)).toBe(47);

		// 5. Non-50/50 bimodal jump landing right on stored knot `p75` (`75%` around 600, `25%` around 1000) preserves both clusters across sketch round-trip:
		const asymSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		const c75 = Math.round(0.75 * UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const jitter = ((i * 13) % 21) - 10;
			asymSamples[i] = i < c75 ? 600 + jitter : 1000 + jitter;
		}
		const asymMeta = encodeDropToSketchMeta(new UncertainNumber(asymSamples));
		const asymHydrated = hydrateUncertainDropFromSketch({
			base64: asymMeta.base64,
			domain: asymMeta.domain,
			unit: asymMeta.unit,
			timeZone: 'UTC',
			referenceTimeMs: REF_MS,
			language: 'en',
		}) as UncertainNumber;
		const asymKde = computeUncertainKde(asymHydrated.samples, 64);
		expect(asymKde.clusters).toHaveLength(2);

		// 10. Non-hollow multi-cluster inline badge (`75% / 25%` split where p50 sits inside the 75% cluster, so hollowMiddle === false) retains `50/50:` in aria-label:
		const nonHollowRes = await evalTpl(
			[
				'{%- assign ~75%~ as mostlyLow -%}',
				'{%- assign ~950, 1000, 1050~ as base -%}',
				'{{ mostlyLow | choose: (base * 60%), base }}',
			].join('\n'),
		);
		expect(nonHollowRes.ok).toBe(true);
		if (nonHollowRes.ok) {
			const m = /aria-label="([^"]+)"/.exec(nonHollowRes.markdown);
			expect(m?.[1]).toContain('50/50:');
			expect(m?.[1]).toContain('2 clusters');
		}

		// 2 & 7. Telemetry only records rendered split outputs (unused intermediate `{% assign %}` produces 0 alerts; direct `{{ expr }}` produces an alert; unsafe sourcePath cannot inject Markdown links):
		const unusedBimodalSrc = [
			'{%- assign ~50%~ as coin -%}',
			'{%- assign (coin | choose: ~95, 100, 105~, ~950, 1000, 1050~) as unrenderedSplit -%}',
			'Clean output only',
		].join('\n');
		const unusedParsed = parseRhizomeTemplatePass1(unusedBimodalSrc);
		const unusedTelemetry = new RenderTelemetryCollector();
		const unusedRendered = await renderParsedRhizomeTemplate(
			unusedBimodalSrc,
			unusedParsed,
			{},
			{
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				isReactive: true,
				sourcePath: 'Projects/Pricing.md',
			},
			undefined,
			{ telemetry: unusedTelemetry },
		);
		const unusedExplain = buildTemplateExplainPlanCallout({
			source: unusedBimodalSrc,
			parsed: unusedParsed,
			renderResult: unusedRendered,
			runtimeContext: {
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				sourcePath: 'Projects/Pricing.md',
			},
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
			telemetry: unusedTelemetry,
		});
		expect(unusedExplain.calloutMarkdown).not.toContain('Split into');

		const directUnsafeSrc = '{{ (~50%~ | choose: ~95, 100, 105~, ~950, 1000, 1050~) }}';
		const directParsed = parseRhizomeTemplatePass1(directUnsafeSrc);
		const directTelemetry = new RenderTelemetryCollector();
		const unsafePath = 'Notes/evil]](https://evil.example).md';
		const directRendered = await renderParsedRhizomeTemplate(
			directUnsafeSrc,
			directParsed,
			{},
			{
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				isReactive: true,
				sourcePath: unsafePath,
			},
			undefined,
			{ telemetry: directTelemetry },
		);
		const directExplain = buildTemplateExplainPlanCallout({
			source: directUnsafeSrc,
			parsed: directParsed,
			renderResult: directRendered,
			runtimeContext: {
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				sourcePath: unsafePath,
			},
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
			telemetry: directTelemetry,
		});
		expect(directExplain.calloutMarkdown).toContain('Split into 2 clusters');
		expect(directExplain.calloutMarkdown).not.toContain('](https://evil.example)');
	});
});
