import { describe, expect, it } from 'vitest';
import {
	CALIBRATION_FACTOID_COUNT,
	CALIBRATION_ROUND_SIZE,
	createBoundedCsprng,
	createEmptyCalibrationHistory,
	drawCalibrationRound,
	getAllCalibrationFactoids,
	MAX_STORED_CALIBRATION_ROUNDS,
	type RandomValuesProvider,
	sanitizeCalibrationHistory,
	scoreCalibrationRound,
	validateCalibrationEntryPair,
} from '@core/uncertain';

function makeDeterministicRandom(seedInit = 0x12345678): RandomValuesProvider {
	let state = seedInit >>> 0;
	return (buf: Uint32Array) => {
		for (let i = 0; i < buf.length; i++) {
			state = (state + 0x9e3779b9) >>> 0;
			let z = state;
			z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
			z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
			buf[i] = (z ^ (z >>> 16)) >>> 0;
		}
	};
}

describe('Calibration Trainer & Bounded CSPRNG (@core/uncertain)', () => {
	it('bundles exactly 200 unique whole-integer point factoids with clean IDs 1..200 and non-empty prompts/units', () => {
		const bank = getAllCalibrationFactoids();
		expect(bank).toHaveLength(CALIBRATION_FACTOID_COUNT);
		expect(CALIBRATION_FACTOID_COUNT).toBe(200);

		const seenIds = new Set<number>();
		const seenQuestions = new Set<string>();
		for (let i = 0; i < bank.length; i++) {
			const f = bank[i]!;
			expect(f.id).toBe(i + 1);
			expect(seenIds.has(f.id)).toBe(false);
			seenIds.add(f.id);
			expect(Number.isSafeInteger(f.answer)).toBe(true);
			expect(f.question.trim().length).toBeGreaterThan(15);
			expect(f.unit.trim().length).toBeGreaterThan(0);
			const normQ = f.question.trim().toLowerCase();
			expect(seenQuestions.has(normQ), `duplicate question: ${f.question}`).toBe(false);
			seenQuestions.add(normQ);
		}

		// Spot-check user-verified factoid updates:
		const byId = new Map(bank.map((f) => [f.id, f]));
		expect(byId.get(12)?.question).toContain('estimate');
		expect(byId.get(12)?.question).not.toContain('consensus');
		expect(byId.get(14)?.answer).toBe(23);
		expect(byId.get(17)?.question).toContain('2025');
		expect(byId.get(17)?.answer).toBe(440);
		expect(byId.get(44)?.question.toLowerCase()).toContain('architectural height');
		expect(byId.get(46)?.question.toLowerCase()).toContain('above-ground stories');
		expect(byId.get(85)?.answer).toBe(61);
		expect(byId.get(108)?.answer).toBe(65);
		expect(byId.get(114)?.question).toContain('Archbishop of Mainz');
		expect(byId.get(149)?.question).toContain('American horseshoe crab');
		expect(byId.get(168)?.question).not.toContain('keys/cards');
		expect(byId.get(171)?.question.toLowerCase()).toContain('voting seats');
		expect(byId.get(183)?.question.toLowerCase()).toContain('possible dot positions');
	});

	it('draws unbiased bounded integers and performs Lemire rejection when raw 32-bit draws fall in the modulo-bias zone', () => {
		// Force first u32 to 0 (in rejection zone `< (-bound >>> 0) % bound` for bound = 3) and second to 0xffffffff
		let callCount = 0;
		const scripted: RandomValuesProvider = (buf) => {
			callCount++;
			buf.fill(0xffffffff);
			// For bound = 3: 2^32 % 3 = 1, so `l < 1` rejects `u32 = 0` (`m = 0, l = 0 < 1`!)
			buf[0] = 0;
			buf[1] = 0x80000000;
		};
		const rng = createBoundedCsprng(scripted);
		expect(rng.nextBoundedInt(1)).toBe(0);
		const first = rng.nextBoundedInt(3);
		expect(first).toBeGreaterThanOrEqual(0);
		expect(first).toBeLessThan(3);
		expect(callCount).toBe(1);
	});

	it('draws 20 non-repeating rounds of 10 covering all 200 factoids before reshuffling', () => {
		const randomValues = makeDeterministicRandom(42);
		let history = createEmptyCalibrationHistory();
		const drawnAcross20Rounds = new Set<number>();

		for (let r = 0; r < 20; r++) {
			const draw = drawCalibrationRound(history, { randomValues });
			expect(draw.deckWasReset).toBe(false);
			expect(draw.questions).toHaveLength(CALIBRATION_ROUND_SIZE);
			for (const q of draw.questions) {
				expect(drawnAcross20Rounds.has(q.id)).toBe(false);
				drawnAcross20Rounds.add(q.id);
			}
			const answers = draw.questions.map((q) => ({
				factoidId: q.id,
				lowRaw: String(q.answer - 10),
				highRaw: String(q.answer + 10),
			}));
			const scored = scoreCalibrationRound(
				draw.questions,
				answers,
				draw.baseHistory,
				1000 + r,
			);
			expect(scored.ok).toBe(true);
			if (scored.ok) {
				history = scored.result.nextState;
			}
		}

		expect(drawnAcross20Rounds.size).toBe(200);

		// Round 21 has 0 unseen questions left -> automatically resets seenIds (while preserving rolling round scores!)
		const round21 = drawCalibrationRound(history, { randomValues });
		expect(round21.deckWasReset).toBe(true);
		expect(round21.questions).toHaveLength(10);
		expect(round21.baseHistory.seenIds).toHaveLength(0);
		expect(round21.baseHistory.rounds).toHaveLength(MAX_STORED_CALIBRATION_ROUNDS);
	});

	it('rounds user inputs via round-half-up, allows comma separators, rejects low >= high, and ranks misses before hits without penalizing honest wide ranges', () => {
		// Round-half-up check: 60.5 -> 61, -273.2 -> -273, "1,083.4" -> 1083
		const pairOk = validateCalibrationEntryPair('60.5', '1,083.4');
		expect(pairOk).toEqual({ ok: true, roundedLow: 61, roundedHigh: 1083 });

		// Equal after rounding is rejected so interval has positive width (`roundedLow < roundedHigh`)
		const equalAfterRound = validateCalibrationEntryPair('10.2', '10.4');
		expect(equalAfterRound.ok).toBe(false);

		const bank = getAllCalibrationFactoids().slice(0, 10);
		// Craft 8 hits + 2 misses:
		// Item 0: big miss (true answer far above high)
		// Item 1: small miss (true answer barely below low)
		// Item 2: edge hit (true answer right at roundedHigh)
		// Item 3..9: comfortable hits (including one very wide honest range on unfamiliar topic)
		const answers = bank.map((q, idx) => {
			if (idx === 0) {
				// span = 10, answer is 50 above high -> missWidths = 5.0
				return {
					factoidId: q.id,
					lowRaw: String(q.answer - 60),
					highRaw: String(q.answer - 50),
				};
			}
			if (idx === 1) {
				// span = 20, answer is 5 below low -> missWidths = 0.25
				return {
					factoidId: q.id,
					lowRaw: String(q.answer + 5),
					highRaw: String(q.answer + 25),
				};
			}
			if (idx === 2) {
				// exact boundary hit at high
				return {
					factoidId: q.id,
					lowRaw: String(q.answer - 10),
					highRaw: String(q.answer),
				};
			}
			if (idx === 3) {
				// very wide range centered near answer — still a clean hit!
				return {
					factoidId: q.id,
					lowRaw: String(q.answer - 5000),
					highRaw: String(q.answer + 5000),
				};
			}
			return {
				factoidId: q.id,
				lowRaw: String(q.answer - 20),
				highRaw: String(q.answer + 20),
			};
		});

		const scored = scoreCalibrationRound(bank, answers, createEmptyCalibrationHistory(), 5000);
		expect(scored.ok).toBe(true);
		if (scored.ok) {
			const res = scored.result;
			expect(res.hits).toBe(8);
			expect(res.total).toBe(10);
			expect(res.hitRatePct).toBe(80);
			expect(res.band).toBe('calibrated');

			// Ranked order: misses first (largest missWidths first -> Item 0 then Item 1), then hits
			expect(res.rankedItems[0]?.factoid.id).toBe(bank[0]!.id);
			expect(res.rankedItems[0]?.hit).toBe(false);
			expect(res.rankedItems[0]?.missDirection).toBe('answer_above_high');
			expect(res.rankedItems[0]?.missWidths).toBeCloseTo(5, 6);

			expect(res.rankedItems[1]?.factoid.id).toBe(bank[1]!.id);
			expect(res.rankedItems[1]?.hit).toBe(false);
			expect(res.rankedItems[1]?.missDirection).toBe('answer_below_low');
			expect(res.rankedItems[1]?.missWidths).toBeCloseTo(0.25, 6);

			// Wide range on Item 3 is a positive hit (`hit === true`)
			const wideItem = res.rankedItems.find((it) => it.factoid.id === bank[3]!.id);
			expect(wideItem?.hit).toBe(true);
		}
	});

	it('classifies binomial calibration bands (<=5 overconfident, 6-7 slightly_narrow, 8-9 calibrated, 10 wide_sweep) and sanitizes corrupt storage safely', () => {
		const bank = getAllCalibrationFactoids().slice(0, 10);
		const runWithHits = (hitCount: number) => {
			const ans = bank.map((q, idx) =>
				idx < hitCount
					? {
							factoidId: q.id,
							lowRaw: String(q.answer - 5),
							highRaw: String(q.answer + 5),
						}
					: {
							factoidId: q.id,
							lowRaw: String(q.answer + 100),
							highRaw: String(q.answer + 200),
						},
			);
			const res = scoreCalibrationRound(bank, ans, createEmptyCalibrationHistory(), 1000);
			expect(res.ok).toBe(true);
			return res.ok ? res.result.band : null;
		};

		expect(runWithHits(4)).toBe('overconfident');
		expect(runWithHits(7)).toBe('slightly_narrow');
		expect(runWithHits(9)).toBe('calibrated');
		expect(runWithHits(10)).toBe('wide_sweep');

		// Corrupt storage payloads fall back cleanly without throwing
		expect(sanitizeCalibrationHistory(null)).toEqual(createEmptyCalibrationHistory());
		expect(sanitizeCalibrationHistory('not-an-object')).toEqual(
			createEmptyCalibrationHistory(),
		);
		const cleaned = sanitizeCalibrationHistory({
			version: 1,
			seenIds: [1, 2, 2, -5, 999, 'bad', 200],
			rounds: [
				{ timestampMs: 123, hits: 9, total: 10, tooLowMisses: 1, tooHighMisses: 0 },
				{ timestampMs: 'bad', hits: 99, total: 0 },
			],
		});
		expect(cleaned.seenIds).toEqual([1, 2, 200]);
		expect(cleaned.rounds).toHaveLength(1);
		expect(cleaned.rounds[0]?.hits).toBe(9);

		// Rejects out-of-order or mismatched factoidId answers rather than scoring against the wrong factoid
		const mismatchedAnswers = bank.map((q, idx) => ({
			factoidId: idx === 3 ? 999 : q.id,
			lowRaw: '0',
			highRaw: '100',
		}));
		const mismatchRes = scoreCalibrationRound(
			bank,
			mismatchedAnswers,
			createEmptyCalibrationHistory(),
			1000,
		);
		expect(mismatchRes).toEqual({
			ok: false,
			error: 'Answer does not match the active question.',
			invalidIndex: 3,
		});
	});
});
