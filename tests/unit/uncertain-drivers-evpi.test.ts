import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initEngineConfig } from '../../src/core/search';
import {
	buildTemplateExplainPlanCallout,
	parseRhizomeTemplatePass1,
	renderRhizomeTemplate,
	type TemplateImportSnapshot,
} from '../../src/core/templates';
import type { UncertainNumber } from '../../src/core/uncertain';

const REF_MS = Date.UTC(2027, 2, 1, 12, 0, 0);
const cfgInit = initEngineConfig({
	timeZone: 'UTC',
	propertyTypes: {
		finish: 'date',
	},
});
if (!cfgInit.ok) throw new Error('Failed engine config init');
const CFG = cfgInit.config;

async function evalTemplate(
	source: string,
	options?: {
		readonly isReactive?: boolean;
		readonly sourcePath?: string;
		readonly importSnapshot?: TemplateImportSnapshot;
	},
) {
	return renderRhizomeTemplate(source, {
		runQueries: async () => ({}),
		runtimeContext: {
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
			isReactive: options?.isReactive ?? true,
			sourcePath: options?.sourcePath ?? 'Projects/Decision.md',
			...(options?.importSnapshot ? { importSnapshot: options.importSnapshot } : {}),
		},
	});
}

describe('| drivers — Information Value (versus: / goal:), Qualified Provenance, Glyphs, & Number Format', () => {
	it('qualifies multi-leaf anonymous assignments as varName (~...~), preserves deeper variable names, formats | number currency, and renders compact glyphs + tooltips', async () => {
		// 1. Exact screenshot scenario: multi-leaf anonymous inside annualRevenue + single-leaf buildCost + formatted netPayoff
		const tpl = [
			'{%- assign (~800, 1500, 4000~ * ~15%, 30%~ * 120) as annualRevenue -%}',
			'{%- assign ~40000, 65000, 110000~ as buildCost -%}',
			'{%- assign ((annualRevenue - buildCost) | number: 0, currency: "USD") as netPayoff -%}',
			'{{ netPayoff | drivers }}',
		].join('\n');

		const res = await evalTemplate(tpl, {
			isReactive: true,
			sourcePath: 'Projects/Pricing.md',
		});
		expect(res.ok).toBe(true);
		if (!res.ok) return;

		// Header keeps subject `netPayoff`, while anonymous leaves in `annualRevenue` are qualified:
		expect(res.markdown).toContain('aria-label="What sways netPayoff most"');
		expect(res.markdown).toContain('>annualRevenue (~800, 1500, 4000~)</a>');
		expect(res.markdown).toContain('>annualRevenue (~15%, 30%~)</a>');
		expect(res.markdown).toContain('>buildCost</a>');
		expect(res.markdown).toContain('title="annualRevenue (~800, 1500, 4000~)"');

		// `| number: 0, currency: "USD"` formats header baseline and driver swing outcomes as USD with 0 decimals:
		expect(res.markdown).toMatch(/50\/50: -?\$[\d,]+/);
		expect(res.markdown).not.toMatch(/\$[\d,]+\.\d/);

		// Continuous drivers use Lucide arrow SVGs (`arrow-down` / `arrow-up`) ordered left-to-right to match bar geometry:
		const rowChunks = res.markdown.split('<div class="rhizome-drivers-row"');
		const posRow = rowChunks.find((chunk) =>
			chunk.includes('>annualRevenue (~800, 1500, 4000~)</a>'),
		);
		const negRow = rowChunks.find((chunk) => chunk.includes('>buildCost</a>'));
		expect(posRow).toBeDefined();
		expect(negRow).toBeDefined();
		expect(posRow).toContain('data-driver-polarity="positive"');
		expect(posRow).toMatch(
			/data-lucide-icon="arrow-down"[\s\S]*?-?\$[\d,]+[\s\S]*?data-lucide-icon="arrow-up"[\s\S]*?-?\$[\d,]+/,
		);
		expect(posRow).toMatch(/title="When low: -?\$[\d,]+ · When high: -?\$[\d,]+"/);
		expect(negRow).toContain('data-driver-polarity="negative"');
		expect(negRow).toMatch(
			/data-lucide-icon="arrow-up"[\s\S]*?-\$[\d,]+[\s\S]*?data-lucide-icon="arrow-down"[\s\S]*?\$[\d,]+/,
		);
		expect(negRow).toMatch(/title="When high: -\$[\d,]+ · When low: \$[\d,]+"/);
		expect(res.markdown).not.toContain('>when low:');

		// 2. Deeper already-named variables stay alive through intermediate assignments:
		const deeperTpl = [
			'{%- assign ~800, 1500, 4000~ as leads -%}',
			'{%- assign ~15%, 30%~ as convRate -%}',
			'{%- assign (leads * convRate * 120) as annualRevenue -%}',
			'{%- assign ~40000, 65000, 110000~ as buildCost -%}',
			'{%- assign (annualRevenue - buildCost) as netPayoff -%}',
			'{{ netPayoff | drivers }}',
		].join('\n');
		const deeperRes = await evalTemplate(deeperTpl, { isReactive: true });
		expect(deeperRes.ok).toBe(true);
		if (deeperRes.ok) {
			expect(deeperRes.markdown).toContain('>leads</a>');
			expect(deeperRes.markdown).toContain('>convRate</a>');
			expect(deeperRes.markdown).toContain('>buildCost</a>');
			expect(deeperRes.markdown).not.toContain('>annualRevenue</a>');
		}

		// 3. Boolean drivers use text-variation marks (✕︎ / ✓︎) ordered left-to-right to match bar geometry:
		const boolDriverRes = await evalTemplate(
			[
				'{%- assign ~35%~ as dealCloses -%}',
				'{%- assign ~25%~ as penaltyHits -%}',
				'{%- assign ((dealCloses | choose: 100, 10) + (penaltyHits | choose: -80, 0)) as rev -%}',
				'{{ (rev + ~1, 5~) | drivers }}',
			].join('\n'),
			{ isReactive: true },
		);
		expect(boolDriverRes.ok).toBe(true);
		if (boolDriverRes.ok) {
			const boolRows = boolDriverRes.markdown.split('<div class="rhizome-drivers-row"');
			const dealRow = boolRows.find((chunk) => chunk.includes('>dealCloses</a>'));
			const penaltyRow = boolRows.find((chunk) => chunk.includes('>penaltyHits</a>'));
			expect(dealRow).toMatch(/data-lucide-icon="x"[\s\S]*?data-lucide-icon="check"/);
			expect(dealRow).toMatch(/title="When false: [^"]+ · When true: [^"]+"/);
			expect(penaltyRow).toMatch(/data-lucide-icon="check"[\s\S]*?data-lucide-icon="x"/);
			expect(penaltyRow).toMatch(/title="When true: [^"]+ · When false: [^"]+"/);
		}

		// 4. Multi-leaf {% export %} qualifies anonymous local leaves without overwriting named local variables:
		const producerRes = await evalTemplate(
			[
				'{%- assign ~5, 10~ as namedBase -%}',
				'{%- export (~10, 20~ + ~30, 60~) as pkg.anonSum -%}',
				'{%- export (namedBase + ~100, 200~) as pkg.mixedSum -%}',
			].join('\n'),
			{ sourcePath: 'Finance/Producer.md' },
		);
		expect(producerRes.ok).toBe(true);
		if (producerRes.ok) {
			const anonDrop = producerRes.exportedValues?.['pkg.anonSum'] as UncertainNumber;
			const mixedDrop = producerRes.exportedValues?.['pkg.mixedSum'] as UncertainNumber;
			const snap: TemplateImportSnapshot = {
				leaves: new Map([
					['pkg.anonSum', { segments: ['pkg', 'anonSum'], value: anonDrop }],
					['pkg.mixedSum', { segments: ['pkg', 'mixedSum'], value: mixedDrop }],
				]),
				conflicts: new Map(),
			};
			const consumerRes = await evalTemplate(
				'{{ (@import.pkg.anonSum + @import.pkg.mixedSum) | drivers }}',
				{ sourcePath: 'Finance/Consumer.md', importSnapshot: snap },
			);
			expect(consumerRes.ok).toBe(true);
			if (consumerRes.ok) {
				expect(consumerRes.markdown).toContain('>pkg.anonSum (~10, 20~)</a>');
				expect(consumerRes.markdown).toContain('>pkg.anonSum (~30, 60~)</a>');
				expect(consumerRes.markdown).toContain('>namedBase</a>');
				expect(consumerRes.markdown).toContain('>pkg.mixedSum (~100, 200~)</a>');
			}
		}
	});

	it('ranks drivers by EVPI / EVPPI under versus: (pushing high-variance non-flippers below decision-flippers)', async () => {
		// `upside` drives >70% of rank variance, yet never flips payoff < 0 on its own;
		// `catastrophe` (~10%~) has smaller rank share, yet is the ONLY driver that flips payoff below 0!
		const modelPrefix = [
			'{%- assign ~10%~ as catastrophe -%}',
			'{%- assign ~10000, 80000, 300000~ as upside -%}',
			'{%- assign ((catastrophe | choose: -50000, (100000 + upside)) | number: 0, currency: "USD") as payoff -%}',
		].join('\n');

		// Without `versus:`: `upside` ranks first by Spearman variance share, and `evppi` is null
		const varianceRanked = await evalTemplate(
			`${modelPrefix}\n{{ payoff | drivers | map: driver | join: " > " }}|nulls={{ payoff | drivers | where: (evppi == null) | size }}`,
		);
		expect(varianceRanked.ok).toBe(true);
		if (!varianceRanked.ok) return;
		expect(varianceRanked.markdown).toBe('upside > catastrophe|nulls=2');

		// With `versus: 0`: `catastrophe` has positive EVPPI (~$5,000) and ranks first; `upside` has $0 EVPPI!
		const evpiPipe = await evalTemplate(
			[
				modelPrefix,
				'order={{ payoff | drivers: versus: 0 | map: driver | join: " > " }}',
				'positive={{ payoff | drivers: versus: 0 | where: (evppi >= 1000) | map: driver | join: "," }}',
				'zero={{ payoff | drivers: versus: 0 | where: (evppi == 0) | map: driver | join: "," }}',
			].join('\n'),
		);
		expect(evpiPipe.ok).toBe(true);
		if (!evpiPipe.ok) return;
		expect(evpiPipe.markdown).toBe(
			['order=catastrophe > upside', 'positive=catastrophe', 'zero=upside'].join('\n'),
		);

		// Reactive card displays `vs. $0 · Max value of knowing ahead: $...` and `.rhizome-drivers-evppi` badges:
		const evpiCard = await evalTemplate(`${modelPrefix}\n{{ payoff | drivers: versus: 0 }}`, {
			isReactive: true,
		});
		expect(evpiCard.ok).toBe(true);
		if (evpiCard.ok) {
			expect(evpiCard.markdown).toMatch(/vs\. \$0 · Max value of knowing ahead: \$[\d,]+/);
			expect(evpiCard.markdown).toContain('class="rhizome-drivers-evppi"');
			expect(evpiCard.markdown).toContain('rhizome-drivers-evppi-zero');
			expect(evpiCard.markdown).toContain('change which option wins on its own');
		}

		// One-time GFM table inserts `Value of Knowing` column when `versus:` is supplied, and omits it otherwise:
		const evpiOneTime = await evalTemplate(
			`${modelPrefix}\n{{ payoff | drivers: versus: 0 }}`,
			{ isReactive: false },
		);
		expect(evpiOneTime.ok).toBe(true);
		if (evpiOneTime.ok) {
			expect(evpiOneTime.markdown).toContain(
				'| Factor | Value of Knowing | Share | Direction | If Low | If High | Swing |',
			);
			expect(evpiOneTime.markdown).toContain('$0');
		}
	});

	it('supports goal: "min" on dates and uncertain duration alternatives (merging Option B sources into ranking)', async () => {
		// 1. Temporal deadline minimization (`finish | drivers: versus: 2027-03-14, goal: "min"` -> DurationDrop evppi)
		const dateMin = await evalTemplate(
			[
				'{%- assign ~4d, 8d, 20d~ as backend -%}',
				'{%- assign ~1d, 2d, 3d~ as copyEdit -%}',
				'{%- assign (2027-03-01 + backend + copyEdit) as finish -%}',
				'{{ finish | drivers: versus: 2027-03-14, goal: "min" }}',
				'saved={{ finish | drivers: versus: 2027-03-14, goal: "min" | where: (evppi >= 1d) | map: driver | join: "," }}',
			].join('\n'),
			{ isReactive: true },
		);
		expect(dateMin.ok).toBe(true);
		if (dateMin.ok) {
			expect(dateMin.markdown).toContain('vs. 2027-03-14 · Max time saved by knowing ahead:');
			expect(dateMin.markdown).toContain('saved=backend');
		}

		// 2. Uncertain Option A vs Uncertain Option B (`planADays | drivers: versus: planBDays, goal: "min"`):
		// Merges `planBDays` uncertain leaves into the driver list!
		const abRes = await evalTemplate(
			[
				'{%- assign ~8d, 11d, 15d~ as planA -%}',
				'{%- assign ~6d, 12d, 26d~ as planB -%}',
				'{{ planA | drivers: versus: planB, goal: "min" | map: driver | join: "," }}',
			].join('\n'),
		);
		expect(abRes.ok).toBe(true);
		if (abRes.ok) {
			expect(abRes.markdown).toContain('planA');
			expect(abRes.markdown).toContain('planB');
		}
	});

	it('enforces Pass-1 and Pass-2 validation on goal:, versus: domain mismatches, UncertainBoolean targets, and CSS polarity colors', async () => {
		// Pass-1 rejects unknown static `goal:` literal:
		const badGoalPass1 = parseRhizomeTemplatePass1(
			'{{ ~10, 20~ | drivers: versus: 15, goal: "median" }}',
		);
		expect(badGoalPass1.env.diagnostics.length).toBeGreaterThan(0);
		expect(badGoalPass1.env.diagnostics[0]?.issue).toContain(
			'Use \'goal: "max"\' or \'goal: "min"\'.',
		);

		// Pass-2 rejects dynamic invalid `goal:`, `goal:` without `versus:`, `versus:` on UncertainBoolean, and domain mismatches:
		for (const badTpl of [
			'{% assign "sideways" as g %}{{ ~10, 20~ | drivers: versus: 15, goal: g }}',
			'{{ ~10, 20~ | drivers: goal: "min" }}',
			'{{ (~10d, 20d~ <= 15d) | drivers: versus: 0 }}',
			'{{ ~10d, 20d~ | drivers: versus: 42 }}',
			'{{ ~10, 20~ | drivers: versus: 5d }}',
		]) {
			const res = await evalTemplate(badTpl);
			expect(res.ok).toBe(false);
		}

		// Tornado & Decision-Flip CSS shades `.rhizome-drivers-seg-low` and `.rhizome-drivers-seg-high` via `--interactive-accent` at distinct opacities (low < high):
		const cssRaw = fs.readFileSync(path.resolve(process.cwd(), 'styles.css'), 'utf8');
		const lowRule = /\.rhizome-drivers-seg-low\s*\{[^}]*\}/.exec(cssRaw);
		const highRule = /\.rhizome-drivers-seg-high\s*\{[^}]*\}/.exec(cssRaw);
		expect(lowRule?.[0]).toContain('var(--interactive-accent)');
		expect(highRule?.[0]).toContain('var(--interactive-accent)');
		expect(lowRule?.[0]).not.toContain('--color-orange-rgb');
		expect(highRule?.[0]).not.toContain('--color-green-rgb');
		const lowOpacity = Number(/fill-opacity:\s*([0-9.]+)/.exec(lowRule?.[0] ?? '')?.[1]);
		const highOpacity = Number(/fill-opacity:\s*([0-9.]+)/.exec(highRule?.[0] ?? '')?.[1]);
		expect(lowOpacity).toBeGreaterThan(0);
		expect(highOpacity).toBeGreaterThan(lowOpacity);
	});

	it('handles | estimate provenance, Option B swings/shares, coarse goal: "min" deadlines, exported loop variables, and escaped diagnostic callouts', async () => {
		// 1. Finding #1: `| estimate: <expr>` assigned to a variable relabels to `<varName>` (single-site) or `<varName> (<expr>)` (multi-site)
		const estProv = await evalTemplate(
			[
				'{%- assign ([10, 20, 40, 50] | estimate: @item) as est -%}',
				'{%- assign (([5, 10, 20, 35] | estimate: @item) + ~1, 4~) as combo -%}',
				'single={{ (est + ~1, 2~) | drivers | map: driver | join: "," }}',
				'multi={{ combo | drivers | map: driver | join: "," }}',
			].join('\n'),
		);
		expect(estProv.ok).toBe(true);
		if (estProv.ok) {
			expect(estProv.markdown).toContain('est');
			expect(estProv.markdown).not.toContain('single=@item');
			expect(estProv.markdown).toContain('combo (@item)');
			expect(estProv.markdown).toContain('combo (~1, 4~)');
		}

		// 2. Finding #2: Uncertain Option B (`versus: planB`) gets real share & swing; zero-variance Y + non-flipping versus returns 0 rows
		const optBStats = await evalTemplate(
			[
				'{%- assign ~8d, 11d, 15d~ as planA -%}',
				'{%- assign ~4d, 12d, 30d~ as planB -%}',
				'{%- assign (planA | drivers: versus: planB, goal: "min" | where: (driver == "planB") | first) as bRow -%}',
				'hasShare={{ bRow.share >= 30% }}|hasSwing={{ bRow.swing >= 5d }}',
				'{% assign (~10, 20~ * 0 + 50) as flat -%}',
				'flatCount={{ flat | drivers: versus: 10 | size }}',
			].join('\n'),
		);
		expect(optBStats.ok).toBe(true);
		if (optBStats.ok) {
			expect(optBStats.markdown).toBe('hasShare=true|hasSwing=true\nflatCount=0');
		}

		// 3. Finding #3: Temporal `goal: "min"` compares against interval ends (`2027-03` means end of March; datetime inside `2027-03-14` meets `2027-03-14`)
		const coarseDeadline = await evalTemplate(
			[
				'{%- assign (2027-02-25 + ~1d, 8d, 16d~) as finishInMarch -%}',
				'monthFlip={{ finishInMarch | drivers: versus: "2027-03", goal: "min" | where: (evppi > 0d) | size }}',
				'{% assign (2027-03-14T14:00 + ~1h, 3h, 6h~) as finishAfternoon -%}',
				'dayFlip={{ finishAfternoon | drivers: versus: 2027-03-14, goal: "min" | where: (evppi > 0d) | size }}',
			].join('\n'),
		);
		expect(coarseDeadline.ok).toBe(true);
		if (coarseDeadline.ok) {
			expect(coarseDeadline.markdown).toBe('monthFlip=0\ndayFlip=0');
		}

		// 4. Finding #4: Exporting a multi-draw local loop variable preserves `loopAcc (4 independent items)`
		const loopProd = await evalTemplate(
			[
				'{%- assign 0 as loopAcc -%}',
				'{%- for k in [1, 2, 3, 4] -%}{%- assign (loopAcc + ~2, 5, 10~) as loopAcc -%}{%- endfor -%}',
				'{%- export (loopAcc + 10) as pkg.rolled -%}',
			].join('\n'),
			{ sourcePath: 'Roadmap/LoopProducer.md' },
		);
		expect(loopProd.ok).toBe(true);
		if (loopProd.ok) {
			const rolledDrop = loopProd.exportedValues?.['pkg.rolled'] as UncertainNumber;
			const snap: TemplateImportSnapshot = {
				leaves: new Map([
					['pkg.rolled', { segments: ['pkg', 'rolled'], value: rolledDrop }],
				]),
				conflicts: new Map(),
			};
			const loopCons = await evalTemplate('{{ @import.pkg.rolled | drivers }}', {
				sourcePath: 'Roadmap/Consumer.md',
				importSnapshot: snap,
			});
			expect(loopCons.ok).toBe(true);
			if (loopCons.ok) {
				expect(loopCons.markdown).toContain('loopAcc (4 independent items)');
			}
		}

		// 5. Finding #5: Dynamic `goal:` / `versus:` error messages escape Markdown links/images and newlines
		const hostileGoal = await evalTemplate(
			'{% assign "bad\\n![ping](https://evil.example/x.png)" as g %}\n{{ ~10, 20~ | drivers: versus: 15, goal: g }}',
		);
		expect(hostileGoal.ok).toBe(false);
		expect(hostileGoal.markdown).not.toContain('![ping](');
		expect(hostileGoal.diagnostics[0]?.issue).toContain('\\!\\[ping\\]\\(');
		for (const line of hostileGoal.markdown.trim().split('\n')) {
			expect(line.startsWith('>')).toBe(true);
		}
	});

	it('anchors mid-interval temporal goal: "min" baselines, preserves sub-day datetime EVPPI grain, escapes one-time customTitle, and ignores quoted versus: in explain', async () => {
		// 1. Mid-interval temporal `p50StartMs` (50/50 split between 2027-03-10 and 2027-03-11 -> noon p50StartMs):
		// `versus: 2027-03-10, goal: "min"` has `altVector === 2027-03-10T00:00Z`, strictly left of `baseX` (`2027-03-10T12:00Z`)!
		const midDateRes = await evalTemplate(
			[
				'{%- assign (~50%~ | choose: 2027-03-10, 2027-03-11) as finish -%}',
				'{{ finish | drivers: versus: 2027-03-10, goal: "min" }}',
			].join('\n'),
			{ isReactive: true },
		);
		expect(midDateRes.ok).toBe(true);
		if (midDateRes.ok) {
			const threshX = Number(
				/class="rhizome-drivers-threshold" x1="([0-9.]+)"/.exec(midDateRes.markdown)?.[1],
			);
			const baseX = Number(
				/class="rhizome-drivers-baseline" x1="([0-9.]+)"/.exec(midDateRes.markdown)?.[1],
			);
			expect(Number.isFinite(threshX)).toBe(true);
			expect(Number.isFinite(baseX)).toBe(true);
			expect(threshX).toBeLessThan(baseX - 10);
		}

		// 2. Sub-day datetime `UncertainTemporalInterval` keeps minute-grain EVPPI (`2min`) rather than clamping to `0.01d` (`14.4min`):
		const subDayRes = await evalTemplate(
			[
				'{%- assign ~50%~ as coin -%}',
				'{%- assign (2027-03-14T09:00 + (coin | choose: 0min, 10min)) as finishTs -%}',
				'exact={{ finishTs | drivers: versus: 2027-03-14T09:04, goal: "min" | where: (evppi == 2min) | size }}',
				'under5={{ finishTs | drivers: versus: 2027-03-14T09:04, goal: "min" | where: (evppi < 5min) | size }}',
				'{{ finishTs | drivers: versus: 2027-03-14T09:04, goal: "min" }}',
			].join('\n'),
			{ isReactive: true },
		);
		expect(subDayRes.ok).toBe(true);
		if (subDayRes.ok) {
			expect(subDayRes.markdown).toContain('exact=1');
			expect(subDayRes.markdown).toContain('under5=1');
			expect(subDayRes.markdown).toContain('Max time saved by knowing ahead: 2min');
		}

		// 3. One-time Markdown `customTitle` escapes Markdown links/images, bold `*`/`_`, and raw HTML tags:
		const oneTimeHostileTitle = await evalTemplate(
			'{{ ~10, 20, 40~ | drivers: title: "Payoff **x** ![ping](https://evil.example/x.png) <img src=x>" }}',
			{ isReactive: false },
		);
		expect(oneTimeHostileTitle.ok).toBe(true);
		if (oneTimeHostileTitle.ok) {
			expect(oneTimeHostileTitle.markdown).not.toContain('![ping](');
			expect(oneTimeHostileTitle.markdown).not.toMatch(/(?<!\\)<img/);
			expect(oneTimeHostileTitle.markdown).toContain('\\!\\[ping\\]\\(');
			expect(oneTimeHostileTitle.markdown).toContain('\\<img src=x\\>');
		}

		// 4. Explain walkthrough ignores `versus:` inside quoted `title:` while recognizing top-level `versus:`:
		const quotedSrc = '{{ ~10, 20~ | drivers: title: "Plan A versus: Plan B" }}';
		const quotedParsed = parseRhizomeTemplatePass1(quotedSrc);
		const quotedRendered = await evalTemplate(quotedSrc);
		const quotedExplain = buildTemplateExplainPlanCallout({
			source: quotedSrc,
			parsed: quotedParsed,
			renderResult: quotedRendered,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(quotedExplain.calloutMarkdown).toContain('sway the outcome most');
		expect(quotedExplain.calloutMarkdown).not.toContain('worth nailing down first');

		const realVersusSrc = '{{ ~10, 20~ | drivers: title: "Plan A", versus: 15 }}';
		const realVersusParsed = parseRhizomeTemplatePass1(realVersusSrc);
		const realVersusRendered = await evalTemplate(realVersusSrc);
		const realVersusExplain = buildTemplateExplainPlanCallout({
			source: realVersusSrc,
			parsed: realVersusParsed,
			renderResult: realVersusRendered,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(realVersusExplain.calloutMarkdown).toContain('worth nailing down first');
	});
});
