import type { CalendarShiftMemo } from '../search/temporal-shift';
import type { DateInterval } from '../search/types';
import { hashDerivedSeedString, shuffleParallelFloat64InPlace } from './qmc-shuffle';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import { UncertainNumber } from './uncertain-continuous-drops';
import { UncertainNumericInterval, UncertainTemporalInterval } from './uncertain-interval-drops';
import { mergeUncertainLeafSources, type UncertainLeafSource } from './uncertain-provenance';
import { finerTemporalGrain, inferDateIntervalTemporalGrain } from './uncertain-temporal-ops';

function conditionOrderedPairs(
	leftSamples: Float64Array,
	rightSamples: Float64Array,
	strict: boolean,
	seedSalt: string,
): { readonly lowOut: Float64Array; readonly highOut: Float64Array } | null {
	let allValid = true;
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const ok = strict
			? leftSamples[i]! < rightSamples[i]!
			: leftSamples[i]! <= rightSamples[i]!;
		if (!ok) {
			allValid = false;
			break;
		}
	}
	if (allValid) {
		return {
			lowOut: new Float64Array(leftSamples),
			highOut: new Float64Array(rightSamples),
		};
	}

	const L = new Float64Array(leftSamples);
	const R = new Float64Array(rightSamples);
	L.sort();
	R.sort();

	const N = UNCERTAIN_SCENARIO_COUNT;
	const firstValidR = new Int32Array(N);
	const cumValid = new Float64Array(N + 1);
	let b = 0;
	let totalValid = 0;

	for (let a = 0; a < N; a++) {
		const la = L[a]!;
		while (b < N && (strict ? R[b]! <= la : R[b]! < la)) {
			b++;
		}
		firstValidR[a] = b;
		const countA = N - b;
		totalValid += countA;
		cumValid[a + 1] = totalValid;
	}

	if (totalValid === 0) {
		return null;
	}

	const lowOut = new Float64Array(N);
	const highOut = new Float64Array(N);

	for (let k = 0; k < N; k++) {
		const rank = Math.floor(((k + 0.5) / N) * totalValid);
		let lo = 0;
		let hi = N - 1;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (cumValid[mid + 1]! <= rank) {
				lo = mid + 1;
			} else {
				hi = mid;
			}
		}
		const aIdx = lo;
		const offsetWithinRow = rank - cumValid[aIdx]!;
		const bIdx = Math.min(N - 1, firstValidR[aIdx]! + offsetWithinRow);
		lowOut[k] = L[aIdx]!;
		highOut[k] = R[bIdx]!;
	}

	shuffleParallelFloat64InPlace(lowOut, highOut, hashDerivedSeedString(`range:${seedSalt}`));
	return { lowOut, highOut };
}

/**
 * Total-function `lhs..rhs` numeric interval conditioning (§3.4 item 2):
 * - Fast path when `lhs[i] <= rhs[i]` for all `i`.
 * - Stratified valid-triangle conditioning when `0 < totalValid < N^2`.
 * - Returns `null` (`INVALID`) only when `totalValid === 0`.
 */
export function buildConditionedNumericInterval(
	lhs: number | UncertainNumber,
	rhs: number | UncertainNumber,
	seedSalt = '',
): UncertainNumericInterval | null {
	const lSamples =
		lhs instanceof UncertainNumber
			? lhs.samples
			: new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(lhs);
	const rSamples =
		rhs instanceof UncertainNumber
			? rhs.samples
			: new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(rhs);
	const sources: readonly UncertainLeafSource[] = mergeUncertainLeafSources(
		lhs instanceof UncertainNumber ? lhs.sources : Object.freeze([]),
		rhs instanceof UncertainNumber ? rhs.sources : Object.freeze([]),
	);
	const salt = seedSalt || sources.map((s) => s.seedKey).join('|');
	const conditioned = conditionOrderedPairs(lSamples, rSamples, false, salt);
	if (!conditioned) return null;
	const isPct =
		(lhs instanceof UncertainNumber ? lhs.isPercent : false) &&
		(rhs instanceof UncertainNumber ? rhs.isPercent : false);
	return new UncertainNumericInterval(conditioned.lowOut, conditioned.highOut, {
		isPercent: isPct,
		sources,
	});
}

/**
 * Total-function `lhs..rhs` temporal interval conditioning (`lhs.start[i] < rhs.end[i]`, §3.4 item 2).
 */
export function buildConditionedTemporalInterval(
	lhs: DateInterval | UncertainTemporalInterval,
	rhs: DateInterval | UncertainTemporalInterval,
	options: {
		readonly timeZone: string;
		readonly referenceTimeMs?: number;
		readonly language?: string;
		readonly memo?: CalendarShiftMemo;
		readonly seedSalt?: string;
	},
): UncertainTemporalInterval | null {
	const lIsUnc = lhs instanceof UncertainTemporalInterval;
	const rIsUnc = rhs instanceof UncertainTemporalInterval;
	const tz = lIsUnc ? lhs.timeZone : rIsUnc ? rhs.timeZone : options.timeZone;
	const lStarts = lIsUnc
		? lhs.startMs
		: new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(lhs.start);
	const rEnds = rIsUnc ? rhs.endMs : new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(rhs.end);
	const sources = mergeUncertainLeafSources(
		lIsUnc ? lhs.sources : Object.freeze([]),
		rIsUnc ? rhs.sources : Object.freeze([]),
	);
	const salt = options.seedSalt || sources.map((s) => s.seedKey).join('|');
	const conditioned = conditionOrderedPairs(lStarts, rEnds, true, salt);
	if (!conditioned) return null;

	const lGrain = lIsUnc ? lhs.grain : inferDateIntervalTemporalGrain(lhs, tz, options.memo);
	const rGrain = rIsUnc ? rhs.grain : inferDateIntervalTemporalGrain(rhs, tz, options.memo);
	return new UncertainTemporalInterval({
		startMs: conditioned.lowOut,
		endMs: conditioned.highOut,
		grain: finerTemporalGrain(lGrain, rGrain),
		timeZone: tz,
		referenceTimeMs: lIsUnc
			? lhs.referenceTimeMs
			: rIsUnc
				? rhs.referenceTimeMs
				: (options.referenceTimeMs ?? 0),
		language: lIsUnc ? lhs.language : rIsUnc ? rhs.language : (options.language ?? 'en'),
		sources,
	});
}
