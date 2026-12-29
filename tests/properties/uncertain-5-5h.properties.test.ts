import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { initEngineConfig } from '../../src/core/search';
import { fanFilter, renderRhizomeTemplate } from '../../src/core/templates';
import {
	NumericIntervalDrop,
	unwrapCollectionInput,
} from '../../src/core/templates/numeric-interval-drop';
import {
	spawnDiscreteUniformFromInterval,
	spawnSingleUncertainDrop,
} from '../../src/core/templates/spawn-bootstrap';
import {
	computeSampleVariance,
	createBoundedCsprng,
	decodeFanSketchBase64,
	type DecodedFanSketch,
	encodeFanSketchBase64,
	type FanSketchStep,
	inflateUncertainSpec,
	UNCERTAIN_SCENARIO_COUNT,
	type UncertainNumber,
	UncertainSpec,
} from '../../src/core/uncertain';
import { assertProperty } from '../support/assertProperty';

const REF_MS = Date.UTC(2027, 2, 1, 12, 0, 0);
const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Engine config init failed');
const CFG = cfgRes.config;

describe('Chunk 5.5h property invariants (CSPRNG, a..b parity, | spawn QMC, | fan sketch, dynamic TargetPath)', () => {
	it('uncertain-5-5h/csprng__bounds-and-without-replacement-immutability', () => {
		return assertProperty(
			'uncertain-5-5h/csprng__bounds-and-without-replacement-immutability',
			fc.property(
				fc.integer({ min: 1, max: 10_000 }),
				fc.array(fc.integer({ min: -500, max: 500 }), { minLength: 0, maxLength: 30 }),
				fc.integer({ min: 0, max: 40 }),
				fc.integer({ min: 1, max: 0x7fff_ffff }),
				(bound, rawPool, count, seed) => {
					let state = seed >>> 0;
					const rng = createBoundedCsprng((buf) => {
						for (let i = 0; i < buf.length; i++) {
							state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
							buf[i] = state;
						}
					});

					const drawn = rng.nextBoundedInt(bound);
					expect(Number.isSafeInteger(drawn)).toBe(true);
					expect(drawn).toBeGreaterThanOrEqual(0);
					expect(drawn).toBeLessThan(bound);

					const uniquePool = rawPool.map((v, idx) => `${String(idx)}:${String(v)}`);
					const snapshot = [...uniquePool];
					const withoutRep = rng.sampleWithoutReplacement(uniquePool, count);
					expect(uniquePool).toEqual(snapshot);
					expect(withoutRep).toHaveLength(Math.min(count, uniquePool.length));
					expect(new Set(withoutRep).size).toBe(withoutRep.length);

					const withRep = rng.sampleWithReplacement(uniquePool, count);
					expect(uniquePool).toEqual(snapshot);
					expect(withRep).toHaveLength(uniquePool.length === 0 ? 0 : count);
				},
			),
		);
	});

	it('uncertain-5-5h/range-collection__parity-with-explicit-array', () => {
		return assertProperty(
			'uncertain-5-5h/range-collection__parity-with-explicit-array',
			fc.property(
				fc.integer({ min: -50, max: 50 }),
				fc.integer({ min: 0, max: 35 }),
				(low, span) => {
					const high = low + span;
					const drop = new NumericIntervalDrop(
						low,
						high,
						`${String(low)}..${String(high)}`,
					);
					const unwrapped = unwrapCollectionInput(drop, '| map');
					const expected = Array.from({ length: span + 1 }, (_, i) => low + i);
					expect(unwrapped).toEqual(expected);
				},
			),
		);
	});

	it('uncertain-5-5h/spawn__marginal-preservation-and-sqrt-n-diversification', () => {
		return assertProperty(
			'uncertain-5-5h/spawn__marginal-preservation-and-sqrt-n-diversification',
			fc.property(
				fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true }),
				fc.double({ min: 2, max: 100, noNaN: true, noDefaultInfinity: true }),
				fc.integer({ min: 4, max: 12 }),
				(low, span, nClones) => {
					const spec = new UncertainSpec({
						domain: 'number',
						arity: 2,
						min: null,
						low,
						likely: null,
						high: low + span,
						max: null,
					});
					const base = inflateUncertainSpec(
						spec,
						{ kind: 'local', ownerName: 'base', exprOrdinal: 0, hitCount: 0 },
						{ timeZone: 'UTC', referenceTimeMs: REF_MS },
					) as UncertainNumber;
					const baseSorted = base.samples.slice().sort((a, b) => a - b);

					const sumVec = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
					for (let c = 0; c < nClones; c++) {
						const spawned = spawnSingleUncertainDrop(
							base,
							{ kind: 'local', ownerName: 'spawn_prop', exprOrdinal: 1, hitCount: c },
							null,
							'x',
						) as UncertainNumber;
						// Exact marginal preservation across all 2,520 sorted quantiles:
						const spSorted = spawned.samples.slice().sort((a, b) => a - b);
						expect(spSorted).toEqual(baseSorted);
						for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
							sumVec[i] = sumVec[i]! + spawned.samples[i]!;
						}
					}

					const singleVar = computeSampleVariance(base.samples);
					const indepSumVar = computeSampleVariance(sumVec);
					const clonedSumVar = nClones * nClones * singleVar;
					// Independent sum variance ~ nClones * singleVar << nClones^2 * singleVar:
					expect(indepSumVar).toBeLessThan(clonedSumVar * 0.55);

					// Integer range `1..6` exact 0-remainder uniformity when count divides 2,520:
					const d6 = spawnDiscreteUniformFromInterval(
						new NumericIntervalDrop(1, 6, '1..6'),
						{ kind: 'local', ownerName: 'd6', exprOrdinal: 0, hitCount: 0 },
						null,
					);
					expect(d6.min).toBe(1);
					expect(d6.max).toBe(6);
					expect(d6.mean).toBeCloseTo(3.5, 10);
				},
			),
		);
	});

	it('uncertain-5-5h/fan-sketch__roundtrip-monotonicity-and-fuzz-safety', () => {
		const arbStepDeltas = fc.array(
			fc.tuple(
				fc.string({ minLength: 1, maxLength: 12 }),
				fc.double({ min: -200, max: 200, noNaN: true, noDefaultInfinity: true }),
				fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }),
				fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }),
				fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }),
				fc.double({ min: 0, max: 50, noNaN: true, noDefaultInfinity: true }),
			),
			{ minLength: 2, maxLength: 24 },
		);

		return assertProperty(
			'uncertain-5-5h/fan-sketch__roundtrip-monotonicity-and-fuzz-safety',
			fc.property(
				arbStepDeltas,
				fc.constantFrom('number', 'percent', 'duration', 'temporal'),
				fc.string({ minLength: 0, maxLength: 80 }),
				(rawSteps, domain, fuzzGarbage) => {
					const k = rawSteps.length;
					let yMin = Infinity;
					let yMax = -Infinity;
					const steps: FanSketchStep[] = rawSteps.map(
						([lbl, base, d1, d2, d3, d4], idx) => {
							const p5 = base;
							const p25 = p5 + d1;
							const p50 = p25 + d2;
							const p75 = p50 + d3;
							const p95 = p75 + d4;
							if (p5 < yMin) yMin = p5;
							if (p95 > yMax) yMax = p95;
							const safeLbl = lbl.replace(/[\s\S]/g, (ch) =>
								ch.charCodeAt(0) <= 0x1f || ch.charCodeAt(0) === 0x7f ? 'x' : ch,
							);
							return {
								xLabel: safeLbl,
								xNorm: idx / (k - 1),
								p5,
								p25,
								p50,
								p75,
								p95,
							};
						},
					);

					const sketch: DecodedFanSketch = {
						domain,
						durationGrain: 'day',
						temporalGrain: 'day',
						yMin,
						yMax,
						steps,
					};
					const b64 = encodeFanSketchBase64(sketch);
					const decoded = decodeFanSketchBase64(b64);
					expect(decoded).not.toBeNull();
					expect(decoded!.steps).toHaveLength(k);

					// Re-encoding decoded sketch is byte-for-byte idempotent:
					expect(encodeFanSketchBase64(decoded!)).toBe(b64);

					const tol = Math.max(1e-9, (yMax - yMin) / 2000);
					for (let i = 0; i < k; i++) {
						const d = decoded!.steps[i]!;
						const s = steps[i]!;
						expect(d.p5).toBeLessThanOrEqual(d.p25 + 1e-12);
						expect(d.p25).toBeLessThanOrEqual(d.p50 + 1e-12);
						expect(d.p50).toBeLessThanOrEqual(d.p75 + 1e-12);
						expect(d.p75).toBeLessThanOrEqual(d.p95 + 1e-12);
						expect(Math.abs(d.p50 - s.p50)).toBeLessThanOrEqual(tol);
					}

					// Arbitrary / fuzzed Base64 strings never throw in `fanFilter`:
					expect(() =>
						fanFilter(fuzzGarbage, {
							positional: ['number'],
							named: new Map(),
							duplicateNamedKeys: [],
						}),
					).not.toThrow();
				},
			),
		);
	});

	it('uncertain-5-5h/dynamic-target-path__copy-on-write-immutability', () => {
		return assertProperty(
			'uncertain-5-5h/dynamic-target-path__copy-on-write-immutability',
			fc.asyncProperty(
				fc.array(fc.integer({ min: -100, max: 100 }), { minLength: 1, maxLength: 10 }),
				fc.integer({ min: 0, max: 99 }),
				fc.integer({ min: -500, max: 500 }),
				async (arr, rawIdx, nextVal) => {
					const idx = rawIdx % arr.length;
					const src = [
						`{%- assign ${JSON.stringify(arr)} as orig -%}`,
						'{%- assign orig as copy -%}',
						`{%- assign ${String(nextVal)} as copy[${String(idx)}] -%}`,
						'{{ orig | json }}|{{ copy | json }}',
					].join('\n');
					const res = await renderRhizomeTemplate(src, {
						runQueries: async () => ({}),
						runtimeContext: {
							referenceTimeMs: REF_MS,
							timeZone: 'UTC',
							resolvedConfig: CFG,
							isReactive: true,
						},
					});
					expect(res.ok).toBe(true);
					if (res.ok) {
						const expectedCopy = arr.slice();
						expectedCopy[idx] = nextVal;
						expect(res.markdown).toBe(
							`${JSON.stringify(arr)}|${JSON.stringify(expectedCopy)}`,
						);
					}
				},
			),
		);
	});
});
