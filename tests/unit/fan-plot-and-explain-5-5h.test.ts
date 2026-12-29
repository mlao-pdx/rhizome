import { describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', () => import('../support/mock-obsidian-app'));
import { hydrateUncertainInteractiveElements } from '../../src/adapters/uncertain-plot-hydration';
import { initEngineConfig } from '../../src/core/search';
import { renderRhizomeTemplate } from '../../src/core/templates';
import { decodeFanSketchBase64, encodeFanSketchBase64 } from '../../src/core/uncertain';

const REF_MS = Date.UTC(2027, 2, 1, 12, 0, 0);
const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Engine config init failed');
const CFG = cfgRes.config;

async function evalTpl(source: string, isReactive = true) {
	return renderRhizomeTemplate(source, {
		runQueries: async () => ({}),
		runtimeContext: {
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
			isReactive,
			sourcePath: 'Projects/Forecast.md',
		},
	});
}

describe('Chunk 5.5h — Sequence Fan/Funnel | plot, | fan Hydration, & Deterministic explain: true Coaching (Spec §5.3–§5.5)', () => {
	it('renders sequence fan/funnel charts in reactive mode and round-trips frozen 3-line | fan blocks in one-time mode', async () => {
		const funnelTpl = [
			'{%- assign (~800, 1200, 2000~ | number: 0, currency: "USD") as monthlySave -%}',
			'{{ 1..12 | pick: (["M", @item] | join: "") as month, (monthlySave | spawn) as saved | cumulative: sum: saved as balance | plot: x: month, y: balance, target: 12000, title: "12-Month Savings Funnel", explain: true }}',
		].join('\n');

		const reactiveRes = await evalTpl(funnelTpl, true);
		expect(reactiveRes.ok, JSON.stringify(reactiveRes.diagnostics)).toBe(true);
		if (!reactiveRes.ok) return;

		expect(reactiveRes.markdown).toContain('rhizome-plot rhizome-plot-fan');
		expect(reactiveRes.markdown).toContain('data-rhizome-plot-fan="');
		expect(reactiveRes.markdown).toContain('12-Month Savings Funnel');
		expect(reactiveRes.markdown).toContain('End (M12):');
		expect(reactiveRes.markdown).toContain('> [!info]- How to read this chart');
		expect(reactiveRes.markdown).toContain('M1');
		expect(reactiveRes.markdown).toContain('M12');
		expect(reactiveRes.markdown).not.toMatch(/\blikely\b/i);

		// One-time mode emits 3-line frozen `rhizome` block using `| fan: "number" | number: 0, currency: "USD" | plot: ...`:
		const oneTimeRes = await evalTpl(funnelTpl, false);
		expect(oneTimeRes.ok, JSON.stringify(oneTimeRes.diagnostics)).toBe(true);
		if (!oneTimeRes.ok) return;

		expect(oneTimeRes.markdown).toMatch(
			/^```rhizome\n\{\{ "[A-Za-z0-9+/=]+" \| fan: "number" \| number: 0, currency: "USD" \| plot: .*explain: true \}\}\n```$/,
		);

		// Extract inner `{{ ... }}` from the frozen codeblock and evaluate in reactive mode -> round-trips to `.rhizome-plot-fan`!
		const innerExpr = oneTimeRes.markdown.replace(/^```rhizome\n/, '').replace(/\n```$/, '');
		const hydratedRes = await evalTpl(innerExpr, true);
		expect(hydratedRes.ok, JSON.stringify(hydratedRes.diagnostics)).toBe(true);
		if (hydratedRes.ok) {
			expect(hydratedRes.markdown).toContain('rhizome-plot rhizome-plot-fan');
			expect(hydratedRes.markdown).toContain('$');
			expect(hydratedRes.markdown).toContain('> [!info]- How to read this chart');
		}

		// Corrupted `| fan` payload fails closed to empty output with `FAN_HYDRATION_WARNING`:
		const badFan = await evalTpl('{{ "not-valid-base64!!" | fan: "number" | plot }}', true);
		expect(badFan.ok).toBe(true);
		expect(badFan.markdown).toBe('');
		expect(badFan.diagnostics.some((d) => d.code === 'FAN_HYDRATION_WARNING')).toBe(true);

		// Canonical `-0` normalization, multi-byte UTF-8 code-point slicing, & strict `subGrain` validation in `encodeFanSketchBase64`:
		const b64NegZero = encodeFanSketchBase64({
			domain: 'number',
			durationGrain: 'day',
			temporalGrain: 'day',
			yMin: -0,
			yMax: 0,
			steps: [
				{ xLabel: '🚀'.repeat(30), xNorm: 0, p5: -0, p25: 0, p50: 0, p75: 0, p95: 0 },
				{ xLabel: 'ゴール', xNorm: 1, p5: 0, p25: 0, p50: 0, p75: 0, p95: 0 },
			],
		});
		const decNegZero = decodeFanSketchBase64(b64NegZero);
		expect(decNegZero).not.toBeNull();
		expect(encodeFanSketchBase64(decNegZero!)).toBe(b64NegZero);

		// Corrupting `flags` on a `"number"` sketch to carry nonzero `subGrain` bits (`0x04`) fails closed to `null`:
		const rawBytes = Uint8Array.from(Buffer.from(b64NegZero, 'base64'));
		rawBytes[1] = (rawBytes[1]! | 0x04) & 0xff;
		const tamperedB64 = Buffer.from(rawBytes).toString('base64');
		expect(decodeFanSketchBase64(tamperedB64)).toBeNull();

		// Duration fan supports `| dist`'s short unit allowlist (`unit: "d"`, `unit: "w"`) and formats rescaled units accurately:
		const durFanOneTime = await evalTpl(
			'{{ 1..4 | cumulative: sum: (~5d, 7d, 10d~ | spawn) as elapsed | plot: y: elapsed }}',
			false,
		);
		expect(durFanOneTime.ok, JSON.stringify(durFanOneTime.diagnostics)).toBe(true);
		if (durFanOneTime.ok) {
			const durExprD = durFanOneTime.markdown
				.replace(/^```rhizome\n/, '')
				.replace(/\n```$/, '')
				.replace('| fan: "duration"', '| fan: "duration", unit: "d"');
			const hydD = await evalTpl(durExprD, true);
			expect(hydD.ok, JSON.stringify(hydD.diagnostics)).toBe(true);
			expect(hydD.ok && hydD.diagnostics).toHaveLength(0);

			const durExprW = durExprD.replace('unit: "d"', 'unit: "w"');
			const hydW = await evalTpl(durExprW, true);
			expect(hydW.ok).toBe(true);
			if (hydW.ok) {
				expect(hydW.markdown).not.toContain('ms');
				expect(hydW.markdown).toContain('w');
			}
		}

		// Crisp datetime sequence preserves `"datetime"` grain in one-time `| fan`:
		const dtFanOneTime = await evalTpl(
			'{{ [2027-03-05T09:00:00Z, 2027-03-05T15:00:00Z] | plot }}',
			false,
		);
		expect(dtFanOneTime.ok, JSON.stringify(dtFanOneTime.diagnostics)).toBe(true);
		if (dtFanOneTime.ok) {
			expect(dtFanOneTime.markdown).toContain('| fan: "datetime"');
		}

		// Fan `explain: true` quotes opening step `50/50` midpoint and sanitizes untrusted step labels against Markdown/image injection:
		const maliciousFan = await evalTpl(
			'{{ [1, 2] | pick: ("Step\\n![leak](https://evil.example/p.png)<script>") as lbl, (~10, 20~ | spawn) as v | plot: x: lbl, y: v, explain: true }}',
			true,
		);
		expect(maliciousFan.ok).toBe(true);
		if (maliciousFan.ok) {
			const calloutIdx = maliciousFan.markdown.indexOf('> [!info]-');
			expect(calloutIdx).toBeGreaterThan(0);
			const svgBlock = maliciousFan.markdown.slice(0, calloutIdx).trim();
			const calloutPart = maliciousFan.markdown.slice(calloutIdx);
			expect(svgBlock.includes('\n')).toBe(false);
			expect(calloutPart).not.toContain('![leak]');
			expect(maliciousFan.markdown).not.toContain('<script>');
			expect(calloutPart).toMatch(/50\/50 path \(15 at/);
		}

		// Boolean `| plot: explain: true` reports non-zero failure buckets, and clamped continuous `| plot: explain: true` reports wall spikes:
		const boolExplain = await evalTpl('{{ (~10, 30~ <= 20) | plot: explain: true }}', true);
		expect(boolExplain.ok).toBe(true);
		if (boolExplain.ok) {
			expect(boolExplain.markdown).toContain('Too high / late');
		}
		const wallExplain = await evalTpl(
			'{{ (~-15, 5, 25~ | clamp: min: 0) | plot: explain: true }}',
			true,
		);
		expect(wallExplain.ok).toBe(true);
		if (wallExplain.ok) {
			expect(wallExplain.markdown).toMatch(/clamp|wall|boundary/i);
		}
	});

	it('emits sequential A -> Y; increased to B -> Z prose, unitless nudges, and honest pre-choice versus: EVPI/EVPPI copy on | drivers: explain: true while keeping DriverRow[] pure in pipelines', async () => {
		// 1. Unitless numbers trigger `unit` / `units` nudge; attaching `| number: currency: "USD"` removes `units`:
		const unitlessRes = await evalTpl(
			[
				'{%- assign ~10, 20, 40~ as volume -%}',
				'{%- assign ~2, 5~ as overhead -%}',
				'{{ (volume - overhead) | drivers: explain: true }}',
			].join('\n'),
			true,
		);
		expect(unitlessRes.ok, JSON.stringify(unitlessRes.diagnostics)).toBe(true);
		if (unitlessRes.ok) {
			expect(unitlessRes.markdown).toContain('> [!info]- How to read these drivers');
			expect(unitlessRes.markdown).toMatch(/\bunits?\b/);
			expect(unitlessRes.markdown).toContain('increased to');
			expect(unitlessRes.markdown).toContain('left of the 50/50 center line');
			expect(unitlessRes.markdown).not.toMatch(/goes from .* to .*, .* goes from/i);
			expect(unitlessRes.markdown).not.toContain('~8d');
		}

		// 1b. With `top: 4` and `versus:`, explains all 4 rendered rows including per-driver positive and zero EVPPI bullets:
		const fourDriversRes = await evalTpl(
			[
				'{%- assign (~50, 200, 600~ | number: 0, currency: "USD") as bigSwing -%}',
				'{%- assign (~10, 25~ | number: 0, currency: "USD") as smallA -%}',
				'{%- assign (~8, 20~ | number: 0, currency: "USD") as smallB -%}',
				'{%- assign (~5, 12~ | number: 0, currency: "USD") as tinyFourth -%}',
				'{{ ((bigSwing + smallA + smallB + tinyFourth) | number: 0, currency: "USD") | drivers: top: 4, versus: 280, explain: true }}',
			].join('\n'),
			true,
		);
		expect(fourDriversRes.ok).toBe(true);
		if (fourDriversRes.ok) {
			expect(fourDriversRes.markdown).toContain('`tinyFourth`');
			expect(fourDriversRes.markdown).toContain('no gain');
		}

		const formattedRes = await evalTpl(
			[
				'{%- assign (~100, 200, 400~ | number: 0, currency: "USD") as revenue -%}',
				'{%- assign (~20, 50~ | number: 0, currency: "USD") as cost -%}',
				'{{ ((revenue - cost) | number: 0, currency: "USD") | drivers: versus: 180, explain: true }}',
			].join('\n'),
			true,
		);
		expect(formattedRes.ok, JSON.stringify(formattedRes.diagnostics)).toBe(true);
		if (formattedRes.ok) {
			expect(formattedRes.markdown).toContain('> [!info]- How to read these drivers');
			expect(formattedRes.markdown).not.toMatch(/\d[\d,]*\s+units?\b/);
			expect(formattedRes.markdown).toContain('before choosing');
		}

		// 2. Zero-EVPPI factor reports "no gain" honestly:
		const noGainRes = await evalTpl(
			[
				'{%- assign ~100, 120~ as tinyFactor -%}',
				'{{ tinyFactor | drivers: versus: 10, explain: true }}',
			].join('\n'),
			true,
		);
		expect(noGainRes.ok).toBe(true);
		if (noGainRes.ok) {
			expect(noGainRes.markdown).toContain('no gain');
		}

		// 3. Inside a pipeline (`| drivers: explain: true | map: driver`), returns pure `DriverRow[]` untouched:
		const pipeRes = await evalTpl(
			'{%- assign ~10, 30~ as x -%}{{ x | drivers: explain: true | map: driver | json }}',
			true,
		);
		expect(pipeRes.ok && pipeRes.markdown).toBe('["x"]');

		// 4. `hydrateUncertainInteractiveElements` registers mousedown, pointerdown, AND click stopPropagation on `.callout-title`:
		const eventsRegistered: string[] = [];
		const fakeTitleEl = {
			dataset: {} as Record<string, string>,
		} as unknown as HTMLElement;
		const fakeContainer = {
			classList: { contains: () => false },
			querySelectorAll: (sel: string) =>
				sel === '.callout.is-collapsible > .callout-title' ? [fakeTitleEl] : [],
		} as unknown as HTMLElement;
		const fakeChild = {
			registerDomEvent: (
				_el: unknown,
				type: string,
				handler: (e: { stopPropagation: () => void }) => void,
			) => {
				eventsRegistered.push(type);
				let stopped = false;
				handler({
					stopPropagation: () => {
						stopped = true;
					},
				});
				expect(stopped).toBe(true);
			},
		};
		hydrateUncertainInteractiveElements(
			fakeContainer,
			fakeChild as never,
			{} as never,
			'Projects/Forecast.md',
		);
		expect(eventsRegistered).toEqual(['mousedown', 'pointerdown', 'click']);
	});
});
