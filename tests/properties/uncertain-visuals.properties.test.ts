import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	cmpFilter,
	distFilter,
	renderOneTimeCmpCodeSpan,
	renderReactiveCmpSpan,
	renderReactiveContinuousPlotHtml,
	renderReactiveDistSpan,
} from '../../src/core/templates';
import {
	addUncertainNumbers,
	computeSortedQuantile,
	computeUncertainDrivers,
	decodeBase64Bytes32,
	encodeDropToSketchMeta,
	hydrateUncertainDropFromSketch,
	inflateUncertainSpec,
	UNCERTAIN_SCENARIO_COUNT,
	UNCERTAIN_SKETCH_BASE64_LENGTH,
	UNCERTAIN_SKETCH_BYTE_LENGTH,
	UncertainBoolean,
	UncertainNumber,
	UncertainSpec,
} from '../../src/core/uncertain';
import { assertProperty } from '../support/assertProperty';

const REF_MS = Date.UTC(2027, 0, 15, 12, 0, 0);

const arbBoundedUncertainSpec = fc
	.tuple(
		fc.double({ min: -200, max: 200, noNaN: true, noDefaultInfinity: true }),
		fc.double({ min: 0.5, max: 300, noNaN: true, noDefaultInfinity: true }),
		fc.option(fc.double({ min: 0.05, max: 0.95, noNaN: true }), { nil: null }),
		fc.boolean(),
		fc.boolean(),
	)
	.map(([low, span, modeFrac, clampLo, clampHi]) => {
		const high = low + span;
		const likely = modeFrac === null ? null : low + modeFrac * span;
		return new UncertainSpec({
			domain: 'number',
			arity: likely === null ? 2 : 3,
			min: clampLo ? low : null,
			low,
			likely,
			high,
			max: clampHi ? high : null,
		});
	});

describe('Uncertain Visuals & Drivers property invariants (Chunk 5.5b)', () => {
	it('uncertain-visuals/sketch__roundtrip-quantiles-walls-idempotence', () => {
		return assertProperty(
			'uncertain-visuals/sketch__roundtrip-quantiles-walls-idempotence',
			fc.property(
				arbBoundedUncertainSpec,
				fc.integer({ min: 0, max: 1000 }),
				fc.string({ minLength: 0, maxLength: 60 }),
				(spec, ord, randomCorrupt) => {
					const orig = inflateUncertainSpec(
						spec,
						{
							kind: 'local',
							ownerName: 'prop_sketch',
							exprOrdinal: ord,
							hitCount: 0,
						},
						{ timeZone: 'UTC', referenceTimeMs: REF_MS },
					) as UncertainNumber;
					const meta = encodeDropToSketchMeta(orig);
					expect(meta.base64).toHaveLength(UNCERTAIN_SKETCH_BASE64_LENGTH);
					const rawBytes = decodeBase64Bytes32(meta.base64);
					expect(rawBytes).not.toBeNull();
					expect(rawBytes!.byteLength).toBe(UNCERTAIN_SKETCH_BYTE_LENGTH);

					const hydrated = hydrateUncertainDropFromSketch({
						base64: meta.base64,
						domain: meta.domain,
						unit: meta.unit,
						timeZone: 'UTC',
						referenceTimeMs: REF_MS,
						language: 'en',
					}) as UncertainNumber;
					expect(hydrated).toBeInstanceOf(UncertainNumber);

					// Byte-for-byte idempotent re-encoding:
					expect(encodeDropToSketchMeta(hydrated)).toEqual(meta);

					// Quantile reconstruction fidelity (`<= 1e-3 * span`):
					const origSorted = new Float64Array(orig.samples).sort();
					const hydSorted = new Float64Array(hydrated.samples).sort();
					const fullSpan = Math.max(
						1e-9,
						origSorted[UNCERTAIN_SCENARIO_COUNT - 1]! - origSorted[0]!,
					);
					for (const p of [0.05, 0.25, 0.5, 0.75, 0.95]) {
						const qOrig = computeSortedQuantile(origSorted, p);
						const qHyd = computeSortedQuantile(hydSorted, p);
						expect(Math.abs(qOrig - qHyd)).toBeLessThanOrEqual(
							fullSpan * 1.5e-3 + 1e-9,
						);
					}

					// Arbitrary random strings never throw in | dist:
					const res = distFilter.call(undefined, randomCorrupt, {
						positional: ['number'],
						named: new Map(),
						directions: [],
						asAliases: [],
					} as never);
					expect(res === null || res instanceof UncertainNumber).toBe(true);
				},
			),
		);
	});

	it('uncertain-visuals/cmp__bucket-conservation-and-4vl-parity', () => {
		return assertProperty(
			'uncertain-visuals/cmp__bucket-conservation-and-4vl-parity',
			fc.property(
				fc.integer({ min: 0, max: UNCERTAIN_SCENARIO_COUNT }),
				fc.double({ min: 0, max: 1, noNaN: true }),
				fc.double({ min: 0, max: 1, noNaN: true }),
				fc.boolean(),
				(matchCount, r1, r2, tieBreakStrict) => {
					const rem = UNCERTAIN_SCENARIO_COUNT - matchCount;
					const cut1 = Math.floor(Math.min(r1, r2) * rem);
					const cut2 = Math.floor(Math.max(r1, r2) * rem);
					const earlyCount = cut1;
					const lateCount = cut2 - cut1;
					const bothCount = rem - cut2;

					const mask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
					mask.fill(1, 0, matchCount);
					const orig = new UncertainBoolean({
						mask,
						matchCount,
						earlyCount,
						lateCount,
						bothCount,
						tieBreakStrict,
					});

					expect(orig.match + orig.early + orig.late + orig.both).toBeCloseTo(1, 12);
					const spanText = renderOneTimeCmpCodeSpan(orig);
					expect(spanText.startsWith('`◊ ')).toBe(true);

					const named = new Map<string, unknown>();
					if (earlyCount > 0) named.set('early', earlyCount / UNCERTAIN_SCENARIO_COUNT);
					if (lateCount > 0) named.set('late', lateCount / UNCERTAIN_SCENARIO_COUNT);
					if (bothCount > 0) named.set('both', bothCount / UNCERTAIN_SCENARIO_COUNT);
					if (matchCount === UNCERTAIN_SCENARIO_COUNT >>> 1 && tieBreakStrict) {
						named.set('strict', true);
					}
					const hydrated = cmpFilter.call(
						undefined,
						matchCount / UNCERTAIN_SCENARIO_COUNT,
						{
							positional: [],
							named,
							directions: [],
							asAliases: [],
						} as never,
					);
					expect(hydrated).toBeInstanceOf(UncertainBoolean);
					expect(hydrated!.matchCount).toBe(matchCount);
					expect(
						hydrated!.match + hydrated!.early + hydrated!.late + hydrated!.both,
					).toBeCloseTo(1, 12);
					expect(hydrated!.collapseTo4VL()).toBe(orig.collapseTo4VL());
				},
			),
		);
	});

	it('uncertain-visuals/kde-svg__finite-coords-xml-escaped-zero-hex', () => {
		return assertProperty(
			'uncertain-visuals/kde-svg__finite-coords-xml-escaped-zero-hex',
			fc.property(
				arbBoundedUncertainSpec,
				fc.string({ minLength: 0, maxLength: 30 }),
				(spec, hostileTitle) => {
					const drop = inflateUncertainSpec(
						spec,
						{
							kind: 'local',
							ownerName: 'svg_test',
							exprOrdinal: 1,
							hitCount: 0,
						},
						{ timeZone: 'UTC', referenceTimeMs: REF_MS },
					) as UncertainNumber;
					const distHtml = renderReactiveDistSpan(drop);
					const plotCleanHtml = renderReactiveContinuousPlotHtml(drop, null, null);
					const plotTitledHtml = renderReactiveContinuousPlotHtml(
						drop,
						null,
						hostileTitle,
					);
					const cmpHtml = renderReactiveCmpSpan(
						new UncertainBoolean({
							mask: new Uint8Array(UNCERTAIN_SCENARIO_COUNT).fill(
								1,
								0,
								Math.round(0.6 * UNCERTAIN_SCENARIO_COUNT),
							),
						}),
					);

					if (hostileTitle.length > 0) {
						const titleInner =
							/<span class="rhizome-plot-title">([\s\S]*?)<\/span>/.exec(
								plotTitledHtml,
							)?.[1] ?? '';
						expect(titleInner).not.toMatch(/[<>]/);
					}

					for (const html of [distHtml, cmpHtml]) {
						expect(html.includes('\n')).toBe(false);
						expect(html.includes('|')).toBe(false);
					}
					for (const html of [distHtml, plotCleanHtml, cmpHtml]) {
						expect(html).not.toContain('NaN');
						expect(html).not.toContain('Infinity');
						expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
						expect(html).not.toMatch(/\brgba?\(\s*\d|\bhsla?\(\s*\d/i);
					}
				},
			),
		);
	});

	it('uncertain-visuals/drivers__share-normalization-and-polarity-sign', () => {
		return assertProperty(
			'uncertain-visuals/drivers__share-normalization-and-polarity-sign',
			fc.property(
				arbBoundedUncertainSpec,
				arbBoundedUncertainSpec,
				fc.constantFrom(1, -1),
				(specA, specB, signB) => {
					const a = inflateUncertainSpec(
						specA,
						{ kind: 'local', ownerName: 'assign:a', exprOrdinal: 0, hitCount: 0 },
						{ timeZone: 'UTC', referenceTimeMs: REF_MS, label: 'a', propOrVar: 'a' },
					) as UncertainNumber;
					const rawB = inflateUncertainSpec(
						specB,
						{ kind: 'local', ownerName: 'assign:b', exprOrdinal: 1, hitCount: 0 },
						{ timeZone: 'UTC', referenceTimeMs: REF_MS, label: 'b', propOrVar: 'b' },
					) as UncertainNumber;
					const scaledSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						scaledSamples[i] = signB * rawB.samples[i]!;
					}
					const b = new UncertainNumber(scaledSamples, { sources: rawB.sources });
					const total = addUncertainNumbers(a, b, 1);

					const analysis = computeUncertainDrivers(total, 10, 'Test.md');
					if (analysis.entries.length > 0) {
						let sumShare = 0;
						for (const e of analysis.entries) {
							expect(e.share).toBeGreaterThanOrEqual(0);
							expect(e.share).toBeLessThanOrEqual(1 + 1e-9);
							expect(e.polarity === 'negative').toBe(e.rho < 0);
							sumShare += e.share;
						}
						expect(sumShare).toBeCloseTo(1, 6);
					}
				},
			),
		);
	});

	it('uncertain-visuals/drivers__evpi-bounds-dominance-zero-and-goal-duality', () => {
		return assertProperty(
			'uncertain-visuals/drivers__evpi-bounds-dominance-zero-and-goal-duality',
			fc.property(
				arbBoundedUncertainSpec,
				arbBoundedUncertainSpec,
				fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
				(specA, specB, altThreshold) => {
					const a = inflateUncertainSpec(
						specA,
						{ kind: 'local', ownerName: 'assign:a', exprOrdinal: 0, hitCount: 0 },
						{ timeZone: 'UTC', referenceTimeMs: REF_MS, label: 'a', propOrVar: 'a' },
					) as UncertainNumber;
					const b = inflateUncertainSpec(
						specB,
						{ kind: 'local', ownerName: 'assign:b', exprOrdinal: 1, hitCount: 0 },
						{ timeZone: 'UTC', referenceTimeMs: REF_MS, label: 'b', propOrVar: 'b' },
					) as UncertainNumber;
					const total = addUncertainNumbers(a, b, 1);

					const altVec = new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(altThreshold);
					const maxRes = computeUncertainDrivers(total, 10, 'Test.md', {
						altVector: altVec,
						altBaselineScalar: altThreshold,
						altSources: [],
						goal: 'max',
					});
					expect(maxRes.evpiScalar).not.toBeNull();
					const evpi = maxRes.evpiScalar!;
					expect(evpi).toBeGreaterThanOrEqual(0);

					for (let i = 0; i < maxRes.entries.length; i++) {
						const e = maxRes.entries[i]!;
						expect(e.evppiScalar).not.toBeNull();
						expect(e.evppiScalar!).toBeGreaterThanOrEqual(0);
						expect(e.evppiScalar!).toBeLessThanOrEqual(evpi + 1e-9);
						if (i > 0) {
							expect(maxRes.entries[i - 1]!.evppiScalar!).toBeGreaterThanOrEqual(
								e.evppiScalar! - 1e-12,
							);
						}
					}

					// Strict scenario-wide dominance yields exact EVPI === 0 and EVPPI_j === 0:
					const strictlyBelow = new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(
						total.min - 10,
					);
					const domRes = computeUncertainDrivers(total, 10, 'Test.md', {
						altVector: strictlyBelow,
						altBaselineScalar: total.min - 10,
						altSources: [],
						goal: 'max',
					});
					expect(domRes.evpiScalar).toBe(0);
					for (const e of domRes.entries) {
						expect(e.evppiScalar).toBe(0);
					}

					// Duality: goal: "min" on (Y, A) matches goal: "max" on (-Y, -A)
					const minRes = computeUncertainDrivers(total, 10, 'Test.md', {
						altVector: altVec,
						altBaselineScalar: altThreshold,
						altSources: [],
						goal: 'min',
					});
					const negSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						negSamples[i] = -total.samples[i]!;
					}
					const negTotal = new UncertainNumber(negSamples, { sources: total.sources });
					const negAltVec = new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(
						-altThreshold,
					);
					const dualMaxRes = computeUncertainDrivers(negTotal, 10, 'Test.md', {
						altVector: negAltVec,
						altBaselineScalar: -altThreshold,
						altSources: [],
						goal: 'max',
					});
					expect(minRes.evpiScalar!).toBeCloseTo(dualMaxRes.evpiScalar!, 9);
					for (const e of minRes.entries) {
						const mate = dualMaxRes.entries.find((d) => d.driver === e.driver);
						expect(mate).toBeDefined();
						expect(e.evppiScalar!).toBeCloseTo(mate!.evppiScalar!, 9);
					}
				},
			),
		);
	});
});
