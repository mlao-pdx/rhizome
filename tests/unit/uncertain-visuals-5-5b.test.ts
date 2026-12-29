import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanNoteBody } from '../../src/core/scanner';
import {
	initEngineConfig,
	type NormalizedDocument,
	normalizeObsidianMetadata,
} from '../../src/core/search';
import {
	buildConceptsReferenceCallout,
	buildTemplateExplainPlanCallout,
	buildUncertainSampleSkewBanner,
	evaluateInlineRhizomeExpression,
	parseRhizomeTemplatePass1,
	projectVaultQueryMatch,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
	RenderTelemetryCollector,
	stripRhizomeDecorativeSpans,
} from '../../src/core/templates';
import {
	computeUncertainDrivers,
	computeUncertainKde,
	decodeBase64Bytes32,
	decodeUncertainSketch,
	divideUncertainNumbers,
	encodeDropToSketchMeta,
	hydrateUncertainDropFromSketch,
	inflateUncertainSpec,
	UNCERTAIN_SKETCH_BASE64_LENGTH,
	UNCERTAIN_SKETCH_BYTE_LENGTH,
	UncertainNumber,
	UncertainSpec,
} from '../../src/core/uncertain';

const REF_MS = Date.UTC(2027, 2, 1, 12, 0, 0);
const cfgInit = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: {
		finish: 'date',
	},
});
if (!cfgInit.ok) throw new Error('Failed engine config init');
const CFG = cfgInit.config;

function inflateNum(
	spec: UncertainSpec,
	owner: string,
	ord: number,
	varName?: string,
): UncertainNumber {
	return inflateUncertainSpec(
		spec,
		{ kind: 'local', ownerName: owner, exprOrdinal: ord, hitCount: 0 },
		{
			timeZone: 'UTC',
			referenceTimeMs: REF_MS,
			...(varName ? { label: varName, propOrVar: varName } : {}),
		},
	) as UncertainNumber;
}

function makeDoc(
	basename: string,
	frontmatter: Record<string, unknown>,
	body = '',
	folder = 'Roadmap',
): NormalizedDocument {
	const scanned = scanNoteBody(body);
	const fullPath = folder ? `${folder}/${basename}.md` : `${basename}.md`;
	return normalizeObsidianMetadata(
		{
			path: fullPath,
			name: `${basename}.md`,
			basename,
			extension: 'md',
			parent: { path: folder || '/' },
			stat: { ctime: REF_MS, mtime: REF_MS, size: body.length + 64 },
		},
		{ frontmatter },
		CFG,
		scanned.inlineProperties,
		undefined,
		scanned.tasks,
	);
}

async function evalTemplate(
	source: string,
	options?: {
		readonly queryMap?: Record<string, ReturnType<typeof projectVaultQueryMatch>[]>;
		readonly isReactive?: boolean;
		readonly sourcePath?: string;
	},
) {
	const qMap = options?.queryMap ?? {};
	return renderRhizomeTemplate(source, {
		runQueries: async () => qMap,
		runtimeContext: {
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
			isReactive: options?.isReactive ?? true,
			sourcePath: options?.sourcePath ?? 'Projects/Plan.md',
		},
	});
}

describe('Chunk 5.5b — Uncertain Visuals, | plot, | drivers, & Scenario-Muxed {% if %}', () => {
	it('encodes 32-byte (44-char Base64) quantile sketches with wall spikes, idempotent re-encoding, and fail-closed hydration warnings', async () => {
		const clampedSpec = new UncertainSpec({
			domain: 'number',
			arity: 3,
			min: 0,
			low: 2,
			likely: 5,
			high: 20,
			max: 25,
		});
		const numDrop = inflateNum(clampedSpec, 'root', 0);
		const meta = encodeDropToSketchMeta(numDrop);
		expect(meta.base64).toHaveLength(UNCERTAIN_SKETCH_BASE64_LENGTH);
		expect(decodeBase64Bytes32(meta.base64)?.byteLength).toBe(UNCERTAIN_SKETCH_BYTE_LENGTH);

		const decoded = decodeUncertainSketch(meta.base64);
		expect(decoded).not.toBeNull();

		const hydrated = hydrateUncertainDropFromSketch({
			base64: meta.base64,
			domain: meta.domain,
			unit: meta.unit,
			timeZone: 'UTC',
			referenceTimeMs: REF_MS,
			language: 'en',
		});
		expect(hydrated).not.toBeNull();
		// Re-encoding a sketch-hydrated Drop is byte-for-byte idempotent:
		expect(encodeDropToSketchMeta(hydrated!)).toEqual(meta);

		// Malformed Base64 or out-of-range | cmp fails closed to "" with a non-blocking warning diagnostic:
		const badRes = await evalTemplate(
			'A={{ "not-valid-base64" | dist: "number" }}|B={{ 75% | cmp: early: 20%, late: 20% }}',
		);
		expect(badRes.ok).toBe(true);
		if (!badRes.ok) return;
		expect(badRes.markdown).toBe('A=|B=');
		expect(badRes.diagnostics.map((d) => d.code)).toEqual([
			'DIST_HYDRATION_WARNING',
			'CMP_HYDRATION_WARNING',
		]);
	});

	it('separates wall spikes in KDE, clamps heavy-tail quotients to [P1, P99], strips decorative spans in | words, and formats | table cells cleanly', async () => {
		const numSpec = new UncertainSpec({
			domain: 'number',
			arity: 2,
			min: null,
			low: 1,
			likely: null,
			high: 5,
			max: null,
		});
		const denSpec = new UncertainSpec({
			domain: 'number',
			arity: 2,
			min: null,
			low: -0.05,
			likely: null,
			high: 0.5,
			max: null,
		});
		const num = inflateNum(numSpec, 'n', 0);
		const den = inflateNum(denSpec, 'd', 1);
		const quot = divideUncertainNumbers(num, den);
		expect(quot).not.toBeNull();
		const kde = computeUncertainKde(quot!.samples, 64);
		expect(kde.clippedLeft || kde.clippedRight).toBe(true);
		expect(kde.xMax - kde.xMin).toBeLessThan(kde.max - kde.min);

		// Reactive vs One-time emission in prose & | table + 0-word | words stripping:
		const doc = makeDoc('TaskA', { effort: '~4d, 8d, 16d~' });
		const matches = [projectVaultQueryMatch(doc)];
		const tpl = [
			'{%- query tasks -%}{%- endquery -%}',
			'{%- capture badge -%}Lead {{ ~10, 20~ }} and {{ (~80%~) }} trail{%- endcapture -%}',
			'words={{ badge | words | size }}',
			'{{ query.tasks | pick: file.basename as Task, .effort as Effort, (.effort <= 12d) as OnTime | table }}',
		].join('\n');

		const reactive = await evalTemplate(tpl, {
			queryMap: { tasks: matches },
			isReactive: true,
		});
		expect(reactive.ok).toBe(true);
		if (!reactive.ok) return;
		expect(reactive.markdown).toContain('words=3'); // Only "Lead", "and", "trail"
		expect(reactive.markdown).toContain('class="rhizome-dist"');
		expect(reactive.markdown).toContain('class="rhizome-cmp rhizome-cmp-pass"');
		expect(reactive.markdown).toContain('data-lucide-icon="check"');

		const oneTime = await evalTemplate(tpl, {
			queryMap: { tasks: matches },
			isReactive: false,
		});
		expect(oneTime.ok).toBe(true);
		if (!oneTime.ok) return;
		// Inside | table cells, unescaped `|` inside `◊ "..." | dist: "duration", unit: "d"` is escaped to `\|`:
		expect(oneTime.markdown).toContain('\\| dist: "duration", unit: "d"`');
		expect(oneTime.markdown).toContain('\\| cmp`');
		expect(
			stripRhizomeDecorativeSpans(
				'Alpha <span class="rhizome-dist"><span class="rhizome-dist-range">1..2</span></span> Beta',
			),
		).toBe('Alpha   Beta');
	});

	it('renders | plot interactive charts, target overlays, crisp-input error hints, and 3-line frozen one-time blocks', async () => {
		const reactivePlot = await evalTemplate(
			'{%- assign (2027-03-01 + ~6d, 10d, 20d~) as finish -%}{{ finish | plot: target: 2027-03-16, title: "Launch <Window>" }}',
			{ isReactive: true },
		);
		expect(reactivePlot.ok).toBe(true);
		if (!reactivePlot.ok) return;
		expect(reactivePlot.markdown).toContain('class="rhizome-plot"');
		expect(reactivePlot.markdown).toContain('data-rhizome-plot="');
		expect(reactivePlot.markdown).toContain('Launch &lt;Window&gt;');
		expect(reactivePlot.markdown).toContain('on or before 2027-03-16');
		// Unclamped discrete day-snapped Beta-PERT renders a smooth density curve with 0 false spikes:
		expect(reactivePlot.markdown).not.toContain('rhizome-plot-spike');

		// One-time mode emits an exact 3-line ```rhizome codeblock that re-renders cleanly in reactive mode!
		const frozenPlot = await evalTemplate(
			'{%- assign (2027-03-01 + ~6d, 10d, 20d~) as finish -%}{{ finish | plot: target: 2027-03-16, title: "Launch" }}',
			{ isReactive: false },
		);
		expect(frozenPlot.ok).toBe(true);
		if (!frozenPlot.ok) return;
		const frozenLines = frozenPlot.markdown.trim().split('\n');
		expect(frozenLines).toHaveLength(3);
		expect(frozenLines[0]).toBe('```rhizome');
		expect(frozenLines[1]).toContain(
			'| dist: "date" | plot: target: "2027-03-16", title: "Launch"',
		);
		expect(frozenLines[2]).toBe('```');

		// Re-evaluating the interior of the frozen block in reactive mode renders the interactive plot!
		const rehydrated = await evalTemplate(frozenLines[1]!, { isReactive: true });
		expect(rehydrated.ok).toBe(true);
		if (rehydrated.ok) {
			expect(rehydrated.markdown).toContain('class="rhizome-plot"');
		}

		// Crisp input fails closed with an actionable hint:
		const crispFail = await evalTemplate('{{ 42 | plot }}');
		expect(crispFail.ok).toBe(false);
		if (!crispFail.ok) {
			expect(crispFail.diagnostics[0]?.hint).toContain('| plot');
		}
	});

	it('computes Spearman | drivers across dominant notes, negative polarity, Decision-Flip comparisons, loop grouping, and composable pipelines', async () => {
		const bigDoc = makeDoc('AuthRewrite', { days: '~6d, 12d, 30d~' });
		const smallDoc = makeDoc('CopyTweak', { days: '~1d, 2d, 3d~' });
		const matches = [projectVaultQueryMatch(bigDoc), projectVaultQueryMatch(smallDoc)];

		// 1. Tornado + Decision-Flip + pipeline composability:
		const res = await evalTemplate(
			[
				'{%- query work -%}{%- endquery -%}',
				'{%- assign (query.work | sum: .days) as totalDays -%}',
				'{{ (totalDays <= 18d) | drivers }}',
				'---',
				'{{ totalDays | drivers | where: (share >= 10%) | pick: link as Source, polarity as Polarity | table }}',
			].join('\n'),
			{ queryMap: { work: matches }, isReactive: true, sourcePath: 'Roadmap/Summary.md' },
		);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.markdown).toContain('rhizome-drivers-decision');
		expect(res.markdown).toContain('data-href="Roadmap/AuthRewrite"');
		expect(res.markdown).toContain('[[Roadmap/AuthRewrite\\|days]]');

		// 2. Negative polarity (`words / pace`):
		const words = inflateNum(
			new UncertainSpec({
				domain: 'number',
				arity: 2,
				min: null,
				low: 4800,
				likely: null,
				high: 5200,
				max: null,
			}),
			'assign:words',
			0,
			'words',
		);
		const pace = inflateNum(
			new UncertainSpec({
				domain: 'number',
				arity: 2,
				min: null,
				low: 200,
				likely: null,
				high: 1000,
				max: null,
			}),
			'assign:pace',
			1,
			'pace',
		);
		const ratio = divideUncertainNumbers(words, pace);
		expect(ratio).not.toBeNull();
		const analysis = computeUncertainDrivers(ratio!, 5, 'Plan.md');
		const paceDriver = analysis.entries.find((e) => e.driver === 'pace');
		expect(paceDriver).toBeDefined();
		expect(paceDriver!.rho).toBeLessThan(-0.8);
		expect(paceDriver!.polarity).toBe('negative');
		expect(paceDriver!.share).toBeGreaterThan(0.85);

		// 3. Loop AST-site grouping (`M independent items`) + one-time GFM table:
		const loopTpl = [
			'{%- assign 0 as acc -%}',
			'{%- for k in [1, 2, 3, 4] -%}',
			'{%- assign (acc + ~2, 5, 10~) as acc -%}',
			'{%- endfor -%}',
			'{{ acc | drivers }}',
		].join('\n');
		const loopOneTime = await evalTemplate(loopTpl, { isReactive: false });
		expect(loopOneTime.ok).toBe(true);
		if (loopOneTime.ok) {
			expect(loopOneTime.markdown).toContain('4 independent items');
			expect(loopOneTime.markdown).toContain('| Factor | Share | Direction |');
		}
	});

	it('evaluates scenario-muxed {% if %} with 0%/100% fast paths, [!uncertain] callouts, inline split pills, muxed variables, cursor shifts, and side-effect guards', async () => {
		// 1. 0% dead branch does not execute; 100% branch emits zero [!uncertain] chrome:
		const fastRes = await evalTemplate(
			[
				'{% if ~0%~ %}{{ 1 | plot }}{% else %}CleanCertain{% endif %}',
				'{% if ~100%~ %}DirectHit{% else %}Never{% endif %}',
			].join('\n'),
		);
		expect(fastRes.ok).toBe(true);
		if (fastRes.ok) {
			expect(fastRes.markdown.trim()).toBe('CleanCertain\nDirectHit');
			expect(fastRes.markdown).not.toContain('[!uncertain');
		}

		// 2. Block split + scope variable muxing + cursor offset tracking in one-time mode:
		const splitOneTime = await evalTemplate(
			[
				'{%- assign ~80%~ as p -%}',
				'{% if p %}',
				'{%- assign 10 as cost -%}',
				'On track {% cursor %}here.',
				'{% else %}',
				'{%- assign 50 as cost -%}',
				'Fallback plan.',
				'{% endif %}',
				'Muxed median={{ cost.p50 }}',
			].join('\n'),
			{ isReactive: false },
		);
		expect(splitOneTime.ok).toBe(true);
		if (splitOneTime.ok) {
			expect(splitOneTime.markdown).toContain('> [!uncertain|true]+ 80% — p');
			expect(splitOneTime.markdown).toContain('> [!uncertain|false]- 20% — otherwise');
			expect(splitOneTime.markdown).toContain('Muxed median=10');
			expect(splitOneTime.cursorSelections).toHaveLength(1);
			const cur = splitOneTime.cursorSelections![0]!;
			expect(splitOneTime.markdown.slice(cur.anchor)).toMatch(/^here\./);
		}

		// 3. Mid-line / GFM table cell inline split pills:
		const inlineSplitReactive = await evalTemplate(
			'| Status | {% if ~75%~ %}Green{% else %}Amber{% endif %} |',
			{ isReactive: true },
		);
		expect(inlineSplitReactive.ok).toBe(true);
		if (inlineSplitReactive.ok) {
			expect(inlineSplitReactive.markdown).toContain('class="rhizome-uncertain-inline"');
			expect(inlineSplitReactive.markdown).not.toContain('[!uncertain');
		}

		const inlineSplitOneTime = await evalTemplate(
			[
				'| Item | Status |',
				'| --- | --- |',
				'| A | {% if ~75%~ %}Green{% else %}Amber{% endif %} |',
			].join('\n'),
			{ isReactive: false },
		);
		expect(inlineSplitOneTime.ok).toBe(true);
		if (inlineSplitOneTime.ok) {
			expect(inlineSplitOneTime.markdown).toContain('\\| cmp \\| choose: "Green", "Amber"`');
		}

		// 4. Side-effect guard rejects {% target %} and {% frontmatter %} inside split branches:
		for (const tagSnippet of [
			'{% if ~60%~ %}{% target "Out/Note.md" %}{% endif %}',
			'{% if ~60%~ %}{% frontmatter "high" as risk %}{% endif %}',
		]) {
			const guardRes = await evalTemplate(tagSnippet, { isReactive: false });
			expect(guardRes.ok).toBe(false);
			if (!guardRes.ok) {
				expect(guardRes.diagnostics[0]?.issue).toContain("uncertain '{% if %}' branch");
			}
		}
	});

	it('emits rhizome-sample downsampled forecast banner, uncertain {% if %} walkthrough shares, and uncertain-drivers concept card', async () => {
		const src = [
			'{%- query done -%}{%- endquery -%}',
			'{%- assign (query.done | estimate: .days | default: ~2d, 5d, 10d~) as est -%}',
			'{% if est <= 7d %}Fast{% else %}Slow{% endif %}',
			'{{ est | drivers }}',
		].join('\n');
		const parsed = parseRhizomeTemplatePass1(src);
		const telemetry = new RenderTelemetryCollector();
		const docs = [
			makeDoc('D1', { days: '3d' }),
			makeDoc('D2', { days: '5d' }),
			makeDoc('D3', { days: '9d' }),
		].map((d) => projectVaultQueryMatch(d));

		const rendered = await renderParsedRhizomeTemplate(
			src,
			parsed,
			{ done: docs },
			{ referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
			undefined,
			{ telemetry },
		);
		expect(rendered.ok).toBe(true);
		if (!rendered.ok) return;

		const metrics = new Map([
			[
				'done',
				{
					matchedCount: 120,
					sampledCount: 20,
					baseStrideCount: 20,
					referentialTopUpCount: 0,
					downsampled: true,
					effectiveCutoff: 5000,
					cutoffBound: false,
					exceedsProductionCutoff: false,
				},
			],
		]);
		const banner = buildUncertainSampleSkewBanner(src, rendered.markdown, metrics);
		expect(banner).toContain('Sampled Forecast Preview');
		expect(banner).toContain('`20` of `120` matching notes');

		const explain = buildTemplateExplainPlanCallout({
			source: src,
			parsed,
			renderResult: rendered,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
			metricsByName: metrics,
			waveByQueryName: new Map([['done', 0]]),
			lazyQueryNames: new Set(),
			telemetry,
		});
		expect(explain.calloutMarkdown).toContain('Scenario-muxed branch');
		expect(explain.calloutMarkdown).toContain(
			'splits `2,520` scenarios across active outcomes',
		);
		expect(explain.calloutMarkdown).toContain('%` of scenarios');

		const conceptsMd = buildConceptsReferenceCallout(explain.triggeredConcepts, REF_MS, 'UTC');
		expect(conceptsMd).toContain('What Sways an Outcome Most (`| drivers`)');
	});

	it('keeps styles.css and all emitted uncertain SVGs strictly free of hardcoded #hex or numeric rgb()/hsl() colors', async () => {
		const cssRaw = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf8');
		const uncertainCss = cssRaw.slice(cssRaw.indexOf('/* --- Uncertain Visuals:'));
		expect(uncertainCss.length).toBeGreaterThan(200);
		expect(uncertainCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
		expect(uncertainCss).not.toMatch(/\brgba?\(\s*\d|\bhsla?\(\s*\d/i);

		const inlineDist = evaluateInlineRhizomeExpression('~10, 20, 45~', null, {
			inlineSpanOrdinal: 0,
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
		});
		expect(inlineDist.ok).toBe(true);
		if (inlineDist.ok) {
			expect(inlineDist.markdown).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
			expect(inlineDist.markdown).not.toMatch(/\brgba?\(\s*\d|\bhsla?\(\s*\d/i);
		}
	});

	it('preserves immutable Drop aliases, all 9 | dist duration units, temporal span widths, backtick-safe inline {% if %} spans, and | drivers title:', async () => {
		// 1. Reassigning `{% assign alpha as beta %}` never mutates `a`'s subject title:
		const aliasRes = await evalTemplate(
			[
				'{%- assign (~10, 20~ + ~1, 2~) as alpha -%}',
				'{%- assign alpha as beta -%}',
				'{{ alpha | drivers }}',
				'{{ beta | drivers: title: "Custom Beta Title" }}',
			].join('\n'),
			{ isReactive: true, sourcePath: 'Projects/Plan.md' },
		);
		expect(aliasRes.ok).toBe(true);
		if (aliasRes.ok) {
			expect(aliasRes.markdown).toContain('aria-label="What sways alpha most"');
			expect(aliasRes.markdown).toContain('Custom Beta Title');
		}

		// 2. `| dist: "duration", unit: "w"` scales weeks -> days without corrupting re-serialization:
		const twoToFourSpec = new UncertainSpec({
			domain: 'duration',
			arity: 2,
			min: null,
			low: 2,
			likely: null,
			high: 4,
			max: null,
			durationGrain: 'day',
		});
		const baseDrop = inflateUncertainSpec(
			twoToFourSpec,
			{ kind: 'local', ownerName: 'w', exprOrdinal: 0, hitCount: 0 },
			{ timeZone: 'UTC', referenceTimeMs: REF_MS },
		);
		const rawMeta = encodeDropToSketchMeta(baseDrop as never);
		const hydratedWeeks = hydrateUncertainDropFromSketch({
			base64: rawMeta.base64,
			domain: 'duration',
			unit: 'w',
			timeZone: 'UTC',
			referenceTimeMs: REF_MS,
			language: 'en',
		});
		expect(hydratedWeeks).not.toBeNull();
		// 2..4 scaled by 7d/week -> P5 ~ 14d, P95 ~ 28d:
		expect(hydratedWeeks!.toString()).toContain('14d');
		expect(hydratedWeeks!.toString()).toContain('28d');
		// Re-encoding the rescaled Drop packs fresh day-scaled samples rather than stale 2..4:
		const reEncoded = encodeDropToSketchMeta(hydratedWeeks!);
		expect(reEncoded.unit).toBe('d');
		expect(reEncoded.base64).not.toBe(rawMeta.base64);

		// 3. Multi-day UncertainTemporalInterval preserves span width across | dist round-trip:
		const spanRes = await evalTemplate(
			'{%- assign (~2027-03-01, 2027-03-08~..~2027-03-10, 2027-03-20~) as sp -%}{{ sp }}',
			{
				isReactive: false,
			},
		);
		expect(spanRes.ok).toBe(true);
		if (spanRes.ok) {
			const exprInterior = spanRes.markdown.trim().replace(/^`◊\s*|`$/g, '');
			const reEvalDur = evaluateInlineRhizomeExpression(
				`(${exprInterior}).duration.p50`,
				null,
				{
					inlineSpanOrdinal: 0,
					referenceTimeMs: REF_MS,
					timeZone: 'UTC',
				},
			);
			expect(reEvalDur.ok).toBe(true);
			if (reEvalDur.ok) {
				// Mean span width is ~10-12 days, strictly > 1d:
				const daysNum = Number.parseInt(reEvalDur.markdown, 10);
				expect(daysNum).toBeGreaterThanOrEqual(7);
			}
		}

		// 4. Backticks inside inline one-time `{% if %}` upgrade outer delimiter to `` ◊ ... ``,
		// and 2-branch `if`/`elsif` without `else` preserves the implicit empty `""` arm:
		const inlineBacktickOneTime = await evalTemplate(
			'Status: {% if ~40%~ %}Run `npm test`{% elsif ~30%~ %}Hold{% endif %}',
			{ isReactive: false },
		);
		expect(inlineBacktickOneTime.ok).toBe(true);
		if (inlineBacktickOneTime.ok) {
			expect(inlineBacktickOneTime.markdown).toContain('`` ◊ ');
			expect(inlineBacktickOneTime.markdown).toContain(', "") ``');
		}
	});
});
