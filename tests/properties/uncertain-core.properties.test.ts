import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { not4VL } from '../../src/core/search';
import {
	addUncertainNumbers,
	buildConditionedNumericInterval,
	calibratePert90,
	compareUncertainNumeric,
	computeCalibrationQuestionKey,
	countSpecVsScalarMatches,
	createBoundedCsprng,
	createEmptyCalibrationHistory,
	divideUncertainNumbers,
	drawCalibrationRound,
	evaluateSpecPairWithPreFilter,
	evaluateUncertainBuilderDraft,
	formatDefaultCalibrationMarkdown,
	hashUncertainSeedTuple,
	inflateUncertainSpec,
	inverseRegularizedIncompleteBeta,
	lnBeta,
	materializeSpecSamples,
	multiplyUncertainNumbers,
	parseCalibrationNoteMarkdown,
	parseUncertainLiteralToBuilderDraft,
	regularizedIncompleteBeta,
	scoreCalibrationRound,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	UncertainNumber,
	UncertainSpec,
} from '../../src/core/uncertain';
import { assertProperty } from '../support/assertProperty';

const arbLowAndSpan = fc.tuple(
	fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true }),
	fc.double({ min: 0.05, max: 500, noNaN: true, noDefaultInfinity: true }),
);

const arbUncertainSpec = fc
	.tuple(arbLowAndSpan, fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null }))
	.map(([[low, width], modeFrac]) => {
		const high = low + width;
		const likely = modeFrac === null ? null : low + modeFrac * width;
		return new UncertainSpec({
			domain: 'number',
			arity: likely === null ? 2 : 3,
			min: null,
			low,
			likely,
			high,
			max: null,
		});
	});

describe('Uncertain Core property invariants (Chunk 5.5a)', () => {
	it('uncertain/beta-pert__90pct-calibration-roundtrip-and-2pt-continuity', () => {
		return assertProperty(
			'uncertain/beta-pert__90pct-calibration-roundtrip-and-2pt-continuity',
			fc.property(
				arbLowAndSpan,
				fc.double({ min: 0.01, max: 0.99, noNaN: true, noDefaultInfinity: true }),
				([low, width], modeRatio) => {
					const high = low + width;
					const midpoint = 0.5 * (low + high);
					const likely = low + modeRatio * width;

					// 2-point ~low, high~ uses symmetric pert90 Beta(3, 3) (v = 3, w = 3) and equals midpoint 3-point
					const twoPtSpec = new UncertainSpec({
						domain: 'number',
						arity: 2,
						min: null,
						low,
						likely: null,
						high,
						max: null,
					});
					const midThreePtSpec = new UncertainSpec({
						domain: 'number',
						arity: 3,
						min: null,
						low,
						likely: midpoint,
						high,
						max: null,
					});
					expect(twoPtSpec.v).toBe(3);
					expect(twoPtSpec.w).toBe(3);
					expect(twoPtSpec.trueLow).toBeCloseTo(midThreePtSpec.trueLow, 10);
					expect(twoPtSpec.trueHigh).toBeCloseTo(midThreePtSpec.trueHigh, 10);
					expect(countSpecVsScalarMatches(twoPtSpec, '<', low)).toBe(126);
					expect(countSpecVsScalarMatches(twoPtSpec, '>', high)).toBe(126);

					const pert = calibratePert90(low, likely, high);
					expect(pert.v + pert.w).toBeCloseTo(6, 12);
					const lnb = lnBeta(pert.v, pert.w);
					const pSpan = pert.trueHigh - pert.trueLow;
					const q05 =
						pert.trueLow +
						inverseRegularizedIncompleteBeta(0.05, pert.v, pert.w, lnb) * pSpan;
					const q95 =
						pert.trueLow +
						inverseRegularizedIncompleteBeta(0.95, pert.v, pert.w, lnb) * pSpan;
					expect(Math.abs(q05 - low)).toBeLessThanOrEqual(Math.max(1e-6, width * 1e-5));
					expect(Math.abs(q95 - high)).toBeLessThanOrEqual(Math.max(1e-6, width * 1e-5));
					expect(regularizedIncompleteBeta(0.5, pert.v, pert.w)).toBeGreaterThan(0);
				},
			),
		);
	});

	it('uncertain/cantelli-prefilter__zero-false-decisions', () => {
		return assertProperty(
			'uncertain/cantelli-prefilter__zero-false-decisions',
			fc.property(
				arbUncertainSpec,
				arbUncertainSpec,
				fc.constantFrom('<=' as const, '<' as const, '>=' as const, '>' as const),
				fc.constantFrom(0.1, 0.25, 0.5, 0.75, 0.9, 0.95),
				(specA, specB, op, threshold) => {
					const seedA = {
						kind: 'local' as const,
						ownerName: 'pA',
						exprOrdinal: 1,
						hitCount: 0,
					};
					const seedB = {
						kind: 'local' as const,
						ownerName: 'pB',
						exprOrdinal: 2,
						hitCount: 0,
					};
					const decision = evaluateSpecPairWithPreFilter(
						specA,
						seedA,
						specB,
						seedB,
						op,
						threshold,
					);

					// Ground-truth QMC scenario match count
					const sA = materializeSpecSamples(specA, hashUncertainSeedTuple(seedA));
					const sB = materializeSpecSamples(specB, hashUncertainSeedTuple(seedB));
					let count = 0;
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						const hit =
							op === '<='
								? sA[i]! <= sB[i]!
								: op === '<'
									? sA[i]! < sB[i]!
									: op === '>='
										? sA[i]! >= sB[i]!
										: sA[i]! > sB[i]!;
						if (hit) count++;
					}
					const exactProb = count / UNCERTAIN_SCENARIO_COUNT;
					const exactPass = exactProb >= threshold;

					if (decision.decidedBy === 'interval') {
						expect(decision.result).toBe(exactPass);
					} else if (decision.decidedBy === 'cantelli') {
						// Theoretical Cantelli bound holds on continuous expectation; across N=2,000 QMC strata
						// verify conservative direction (never accepts clearly low-prob or rejects clearly high-prob).
						if (decision.result === true) {
							expect(exactProb).toBeGreaterThanOrEqual(threshold - 0.02);
						} else {
							expect(exactProb).toBeLessThanOrEqual(threshold + 0.02);
						}
					} else {
						expect(decision.result).toBe(exactPass);
					}
				},
			),
		);
	});

	it('uncertain/boolean__4bucket-conservation-and-exact-50pct-complement', () => {
		// Exhaustive check across all 2,001 match counts 0..2000 for exact 50% `not` complement
		for (let mc = 0; mc <= UNCERTAIN_SCENARIO_COUNT; mc++) {
			const mask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
			mask.fill(1, 0, mc);
			const ub = new UncertainBoolean({ mask, matchCount: mc });
			expect(ub.not().collapseTo4VL()).toBe(not4VL(ub.collapseTo4VL()));
			expect(ub.not().not().collapseTo4VL()).toBe(ub.collapseTo4VL());
		}

		return assertProperty(
			'uncertain/boolean__4bucket-conservation-and-exact-50pct-complement',
			fc.property(
				arbUncertainSpec,
				arbUncertainSpec,
				fc.constantFrom(
					'==' as const,
					'!=' as const,
					'<' as const,
					'<=' as const,
					'>' as const,
					'>=' as const,
					'in' as const,
					'contains' as const,
					'overlaps' as const,
				),
				(specA, specB, op) => {
					expect(specA.byteLength).toBe(48);
					const dropA = inflateUncertainSpec(
						specA,
						{ kind: 'local', ownerName: 'a', exprOrdinal: 1, hitCount: 0 },
						{ timeZone: 'UTC' },
					) as UncertainNumber;
					const dropB = inflateUncertainSpec(
						specB,
						{ kind: 'local', ownerName: 'b', exprOrdinal: 2, hitCount: 0 },
						{ timeZone: 'UTC' },
					) as UncertainNumber;

					const ub = compareUncertainNumeric(dropA, op, dropB);
					const totalMass = ub.match + ub.early + ub.late + ub.both;
					expect(totalMass).toBeCloseTo(1.0, 12);
					expect(ub.not().collapseTo4VL()).toBe(not4VL(ub.collapseTo4VL()));
				},
			),
		);
	});

	it('uncertain/total-functions__division-and-range-conditioning', () => {
		return assertProperty(
			'uncertain/total-functions__division-and-range-conditioning',
			fc.property(arbUncertainSpec, arbUncertainSpec, (specA, specB) => {
				const dropA = inflateUncertainSpec(
					specA,
					{ kind: 'local', ownerName: 'a', exprOrdinal: 10, hitCount: 0 },
					{ timeZone: 'UTC' },
				) as UncertainNumber;
				const dropB = inflateUncertainSpec(
					specB,
					{ kind: 'local', ownerName: 'b', exprOrdinal: 11, hitCount: 0 },
					{ timeZone: 'UTC' },
				) as UncertainNumber;

				const div = divideUncertainNumbers(dropA, dropB);
				if (div !== null) {
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						expect(Number.isFinite(div.samples[i]!)).toBe(true);
					}
				}

				const rng = buildConditionedNumericInterval(dropA, dropB);
				if (rng !== null) {
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						expect(rng.lowSamples[i]!).toBeLessThanOrEqual(rng.highSamples[i]!);
					}
				} else {
					expect(dropA.min).toBeGreaterThan(dropB.max);
				}
			}),
		);
	});

	it('uncertain/where-reject__exact-partition-complement', async () => {
		const { renderRhizomeTemplate } = await import('../../src/core/templates');
		for (const pct of [0, 25, 49.95, 50, 50.05, 75, 100]) {
			const tpl = [
				`{%- assign [1, 2] as items -%}`,
				`{%- assign (items | where: ~${String(pct)}%~) as w -%}`,
				`{%- assign (items | reject: ~${String(pct)}%~) as r -%}`,
				`{{ (w | size) + (r | size) }}`,
			].join('\n');
			const rendered = await renderRhizomeTemplate(tpl, { runQueries: async () => ({}) });
			expect(rendered.ok).toBe(true);
			expect(rendered.markdown.trim()).toBe('2');
		}
	});

	it('uncertain/round-and-percent__quantized-quantiles-and-isPercent-algebra', () => {
		return assertProperty(
			'uncertain/round-and-percent__quantized-quantiles-and-isPercent-algebra',
			fc.property(
				arbUncertainSpec,
				fc.integer({ min: -2, max: 3 }),
				fc.boolean(),
				fc.boolean(),
				(spec, prec, lhsPct, rhsPct) => {
					const base = inflateUncertainSpec(
						spec,
						{ kind: 'local', ownerName: 'prop_r', exprOrdinal: 0, hitCount: 0 },
						{ timeZone: 'UTC', referenceTimeMs: 0 },
					) as UncertainNumber;
					const applyRound = (n: number): number => {
						if (prec === 0) return Math.round(n);
						if (prec > 0) {
							const f = 10 ** prec;
							return Math.round(n * f) / f;
						}
						const d = 10 ** -prec;
						return Math.round(n / d) * d;
					};
					const quantizedSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						const v = applyRound(base.samples[i]!);
						quantizedSamples[i] = v === 0 ? 0 : v;
					}
					const qDrop = new UncertainNumber(quantizedSamples, {
						isPercent: lhsPct,
						quantumPrecision: prec,
					});
					for (const qVal of [qDrop.p5, qDrop.p50, qDrop.p80, qDrop.p95]) {
						expect(qVal).toBeCloseTo(applyRound(qVal), 10);
					}
					expect(qDrop.p5).toBeLessThanOrEqual(qDrop.p50);
					expect(qDrop.p50).toBeLessThanOrEqual(qDrop.p80);
					expect(qDrop.p80).toBeLessThanOrEqual(qDrop.p95);

					const lDrop = new UncertainNumber(base.samples, { isPercent: lhsPct });
					const rDrop = new UncertainNumber(base.samples, { isPercent: rhsPct });
					expect(addUncertainNumbers(lDrop, rDrop, 1).isPercent).toBe(lhsPct && rhsPct);
					expect(addUncertainNumbers(lDrop, rDrop, -1).isPercent).toBe(lhsPct && rhsPct);
					expect(addUncertainNumbers(1, lDrop, 1).isPercent).toBe(lhsPct);
					expect(addUncertainNumbers(1, lDrop, -1).isPercent).toBe(lhsPct);
					expect(multiplyUncertainNumbers(lDrop, rDrop).isPercent).toBe(lhsPct && rhsPct);
					const div = divideUncertainNumbers(lDrop, 2, 'prop_div', {
						rhsIsPercent: rhsPct,
					});
					expect(div).not.toBeNull();
					expect(div!.isPercent).toBe(lhsPct && !rhsPct);
				},
			),
		);
	});

	it('uncertain/builder-and-calibration__roundtrip-and-scoring-invariants', () => {
		return assertProperty(
			'uncertain/builder-and-calibration__roundtrip-and-scoring-invariants',
			fc.property(
				fc.integer({ min: -5000, max: 5000 }),
				fc.integer({ min: 1, max: 5000 }),
				fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null }),
				fc.boolean(),
				fc.boolean(),
				fc.integer({ min: 1, max: 0x7fffffff }),
				(low, span, modeFrac, withMin, withMax, rngSeed) => {
					const high = low + span;
					const likely =
						modeFrac === null ? '' : String(Math.round(low + modeFrac * span));
					const minRaw = withMin ? String(low - 5) : '';
					const maxRaw = withMax ? String(high + 5) : '';

					const evalRes = evaluateUncertainBuilderDraft({
						kind: 'number',
						minRaw,
						lowRaw: String(low),
						likelyRaw: likely,
						highRaw: String(high),
						maxRaw,
					});
					expect(evalRes.ok).toBe(true);
					if (evalRes.ok) {
						const reparsed = parseUncertainLiteralToBuilderDraft(evalRes.literal);
						expect(reparsed).toEqual({
							kind: 'number',
							minRaw,
							lowRaw: String(low),
							likelyRaw: likely,
							highRaw: String(high),
							maxRaw,
						});
					}

					let st = rngSeed >>> 0;
					const detRandom = (buf: Uint32Array) => {
						for (let i = 0; i < buf.length; i++) {
							st = (Math.imul(st, 1664525) + 1013904223) >>> 0;
							buf[i] = st;
						}
					};
					const csprng = createBoundedCsprng(detRandom);
					const b = csprng.nextBoundedInt(200);
					expect(b).toBeGreaterThanOrEqual(0);
					expect(b).toBeLessThan(200);

					const round = drawCalibrationRound(createEmptyCalibrationHistory(), {
						randomValues: detRandom,
					});
					expect(round.questions).toHaveLength(10);
					const answers = round.questions.map((q) => ({
						questionKey: q.key,
						lowRaw: String(low),
						highRaw: String(high),
					}));
					const scored = scoreCalibrationRound(
						round.questions,
						answers,
						round.baseHistory,
						1000,
					);
					expect(scored.ok).toBe(true);
					if (scored.ok) {
						let sawHit = false;
						for (const item of scored.result.rankedItems) {
							if (item.hit) {
								sawHit = true;
								expect(Math.abs(item.normalizedPosition)).toBeLessThanOrEqual(
									1 + 1e-12,
								);
							} else {
								expect(sawHit).toBe(false);
								expect(item.missWidths).toBeGreaterThan(0);
							}
						}
					}
				},
			),
		);
	});

	it('uncertain/calibration-deck__markdown-table-roundtrip-and-pipe-escaping', () => {
		const arbSafeText = fc
			.string({ minLength: 1, maxLength: 60 })
			.map((s) => s.replace(/[\r\n]+/g, ' ').trim())
			.filter((s) => s.length > 0);
		const arbUnit = fc
			.string({ minLength: 0, maxLength: 16 })
			.map((s) => s.replace(/[\r\n]+/g, ' ').trim());

		return assertProperty(
			'uncertain/calibration-deck__markdown-table-roundtrip-and-pipe-escaping',
			fc.property(
				fc.array(
					fc.tuple(arbSafeText, fc.integer({ min: -1_000_000, max: 1_000_000 }), arbUnit),
					{ minLength: 1, maxLength: 12 },
				),
				(rows) => {
					const uniqueByKey = new Map<
						string,
						{ id: number; key: string; question: string; answer: number; unit: string }
					>();
					let id = 1;
					for (const [question, answer, unit] of rows) {
						const key = computeCalibrationQuestionKey(question, unit);
						if (!uniqueByKey.has(key)) {
							uniqueByKey.set(key, { id: id++, key, question, answer, unit });
						}
					}
					const expected = [...uniqueByKey.values()];
					const md = formatDefaultCalibrationMarkdown(expected);
					const parsed = parseCalibrationNoteMarkdown(md, 'Deck.md');
					expect(parsed.hasTable).toBe(true);
					expect(parsed.skippedCount).toBe(0);
					expect(parsed.questions).toEqual(expected);
				},
			),
		);
	});
});
