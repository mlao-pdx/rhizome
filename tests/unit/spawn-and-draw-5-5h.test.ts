import { describe, expect, it } from 'vitest';
import { computeImportSnapshotMemoStamp } from '../../src/adapters/codemirror/inline-eval-memo';
import { initEngineConfig } from '../../src/core/search';
import {
	buildTemplateExplainPlanCallout,
	parseRhizomeTemplatePass1,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
	RenderTelemetryCollector,
	type TemplateImportSnapshot,
} from '../../src/core/templates';
import { UNCERTAIN_SCENARIO_COUNT, UncertainNumber } from '../../src/core/uncertain';

const REF_MS = Date.UTC(2027, 2, 1, 12, 0, 0);
const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Engine config init failed');
const CFG = cfgRes.config;

function makeScriptedRng(seed = 42) {
	let s = seed >>> 0;
	return (buf: Uint32Array) => {
		for (let i = 0; i < buf.length; i++) {
			s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
			buf[i] = s;
		}
	};
}

async function evalTpl(source: string, seed = 42) {
	return renderRhizomeTemplate(source, {
		runQueries: async () => ({}),
		runtimeContext: {
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
			isReactive: true,
			sourcePath: 'Projects/Portfolio.md',
			randomValues: makeScriptedRng(seed),
		},
	});
}

describe('Chunk 5.5h — Independent QMC | spawn & Web Crypto CSPRNG | draw (Spec §3.4, §4.6, §5.3, I004, I005)', () => {
	it('spawns exact 0-remainder discrete uniform distributions on 1..6 and independent QMC shuffles on | spawn / | spawn: N', async () => {
		// 1. Export a d6 via `1..6 | spawn` and inspect exact scenario stratification across 2,520 scenarios:
		const d6Res = await evalTpl('{% export (1..6 | spawn) as game.d6 %}');
		expect(d6Res.ok, JSON.stringify(d6Res.diagnostics)).toBe(true);
		const d6 = d6Res.exportedValues?.['game.d6'] as UncertainNumber | undefined;
		expect(d6).toBeInstanceOf(UncertainNumber);
		const samples = d6!.samples;
		expect(samples.length).toBe(UNCERTAIN_SCENARIO_COUNT);
		const counts = new Map<number, number>();
		for (let i = 0; i < samples.length; i++) {
			const v = samples[i]!;
			counts.set(v, (counts.get(v) ?? 0) + 1);
		}
		// 2,520 / 6 === 420 exact scenarios per face!
		for (let face = 1; face <= 6; face++) {
			expect(counts.get(face)).toBe(420);
		}

		// 2. Clone Trap vs `| spawn: N | sum`: 10 * x has 10x spread, whereas x | spawn: 10 | sum narrows by ~sqrt(10):
		const compRes = await evalTpl(
			[
				'{%- assign ~10, 20~ as itemCost -%}',
				'{%- assign (10 * itemCost) as clonedTotal -%}',
				'{%- assign (itemCost | spawn: 10 | sum) as indepTotal -%}',
				'narrower={{ indepTotal.spread < clonedTotal.spread * 0.45 }}',
				'same_mean={{ ((indepTotal.mean - clonedTotal.mean) | abs) < 0.5 }}',
				'scalar_lift={{ 150 | spawn }}|scalar_arr={{ 150 | spawn: 12 | sum }}|zero={{ itemCost | spawn: 0 | size }}',
			].join('\n'),
		);
		expect(compRes.ok, JSON.stringify(compRes.diagnostics)).toBe(true);
		if (compRes.ok) {
			expect(compRes.markdown).toBe(
				'narrower=true\nsame_mean=true\nscalar_lift=150|scalar_arr=1800|zero=0',
			);
		}

		// 3. `| drivers` groups N spawned items from one AST site into "<name> (10 independent items)" with items = 10:
		const drvRes = await evalTpl(
			[
				'{%- assign ~8d, 12d, 20d~ as chapterDays -%}',
				'{%- assign ~2d, 5d~ as copyeditDays -%}',
				'{%- assign ((chapterDays | spawn: 10 | sum) + copyeditDays) as totalDays -%}',
				'names={{ totalDays | drivers | map: .driver | json }}',
				'counts={{ totalDays | drivers | map: .items | json }}',
				'{{ totalDays | drivers }}',
			].join('\n'),
		);
		expect(drvRes.ok, JSON.stringify(drvRes.diagnostics)).toBe(true);
		if (drvRes.ok) {
			expect(drvRes.markdown).toContain(
				'names=["chapterDays (10 independent items)","copyeditDays"]',
			);
			expect(drvRes.markdown).toContain('counts=[10,1]');
		}

		// 4. Non-numeric string array fails closed on `| spawn` with a `| draw` / `| map:` warning hint:
		const badArr = await evalTpl('out={{ ["goblin", "dragon"] | spawn | default: "NONE" }}');
		expect(badArr.ok).toBe(true);
		expect(badArr.markdown).toBe('out=NONE');
		expect(
			badArr.diagnostics.some(
				(d) => d.code === 'SPAWN_BOOTSTRAP_WARNING' && (d.hint ?? '').includes('| draw'),
			),
		).toBe(true);
	});

	it('realizes concrete picks in | draw [: N, replace:] across Uncertain*, integer a..b, and shallow arrays while rejecting | draw inside {% export %}', async () => {
		const res = await evalTpl(
			[
				'int={{ (10..20 | draw) >= 10 and (10..20 | draw) <= 20 }}',
				'perm={{ 1..5 | draw: 5, replace: false | sort | json }}',
				'clamp={{ ["a", "b"] | draw: 5, replace: false | sort | json }}',
				'with_rep={{ ["only"] | draw: 4, replace: true | json }}',
				'null_slot={{ [null, null, null] | draw: 2 | size }}',
				'vacuous={{ null | draw | default: "EMPTY" }}|vac_arr={{ [] | draw: 3 | size }}',
				'shallow={{ ([~10, 20~] | draw).p50 >= 10 }}',
				'dur={{ (~2d, 5d~ | draw) >= 0d }}',
				'dt={{ ((2027-03-01 + ~1d, 4d~) | draw) in 2027-03 }}',
				'{% assign ((~2027-03-01, 2027-03-02~..~2027-03-10, 2027-03-12~) | draw) as drawnWindow -%}',
				'multi_day={{ 2027-03-07 in drawnWindow }}',
			].join('\n'),
		);
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		if (res.ok) {
			expect(res.markdown).toBe(
				[
					'int=true',
					'perm=[1,2,3,4,5]',
					'clamp=["a","b"]',
					'with_rep=["only","only","only","only"]',
					'null_slot=2',
					'vacuous=EMPTY|vac_arr=0',
					'shallow=true',
					'dur=true',
					'dt=true',
					'multi_day=true',
				].join('\n'),
			);
		}

		// Emits Things to Check notice in `rhizome-sample` when `replace: false` clamps Count > L:
		const sampleSrc = '{{ ["x", "y"] | draw: 5, replace: false | json }}';
		const parsed = parseRhizomeTemplatePass1(sampleSrc);
		const telemetry = new RenderTelemetryCollector();
		const sampleRender = await renderParsedRhizomeTemplate(
			sampleSrc,
			parsed,
			{},
			{
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				isReactive: true,
				randomValues: makeScriptedRng(9),
			},
			undefined,
			{ telemetry },
		);
		const plan = buildTemplateExplainPlanCallout({
			source: sampleSrc,
			parsed,
			renderResult: sampleRender,
			runtimeContext: {
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
			},
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
			telemetry,
		});
		expect(plan.hasWarnings).toBe(true);
		expect(plan.calloutMarkdown).toMatch(/draw/i);

		// Rejects `| draw` inside `{% export %}` codeblocks at Pass 1 (including nested inside named filter `[key, value]` args):
		for (const exportSrc of [
			'{% export (1..6 | draw) as game.roll %}',
			'{% export (42 | default: (1..6 | draw)) as game.roll %}',
			'{{ 99 | default: (1..6 | draw) }}{% export 1 as game.roll %}',
		]) {
			const badExport = parseRhizomeTemplatePass1(exportSrc);
			expect(
				badExport.env.diagnostics.some((d) => d.severity === 'error'),
				`Expected Pass-1 error on: ${exportSrc}`,
			).toBe(true);
			expect(
				badExport.env.diagnostics.map((d) => `${d.issue} ${d.hint ?? ''}`).join(' '),
			).toContain('| spawn');
		}

		// Enforces interactive memory budget on massive `| spawn: 5000` before allocating >32 MB of scenario buffers:
		const overBudget = await evalTpl('{{ ~10, 20~ | spawn: 5000 | size }}');
		expect(overBudget.ok).toBe(false);
		expect(
			overBudget.diagnostics.some((d) => d.issue.includes('memory allocation limit')),
		).toBe(true);

		// Value-sensitive Live Preview inline memo stamp changes when imported leaf values change under identical keys:
		const snapA: TemplateImportSnapshot = {
			leaves: new Map([['pkg.rate', { segments: ['pkg', 'rate'], value: 10 }]]),
			conflicts: new Map(),
		};
		const snapB: TemplateImportSnapshot = {
			leaves: new Map([['pkg.rate', { segments: ['pkg', 'rate'], value: 25 }]]),
			conflicts: new Map(),
		};
		expect(computeImportSnapshotMemoStamp(snapA)).not.toBe(
			computeImportSnapshotMemoStamp(snapB),
		);
	});
});
