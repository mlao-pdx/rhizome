import {
	evalSortedRangeSampleAt,
	isSymmetricPertShape,
	lnBeta,
	regularizedIncompleteBeta,
} from './beta-pert';
import {
	formatUncertainSeedKey,
	hashUncertainSeedTuple,
	materializeSpecSamples,
	uncertainScratchArena,
	type UncertainSeedTuple,
} from './qmc-shuffle';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import type { UncertainSpec } from './uncertain-spec';

export type ScalarUncertainCompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=';

function binarySearchSamples(
	sampleAt: (k: number) => number,
	loInit: number,
	hiInit: number,
	strictLess: boolean,
	target: number,
): number {
	let lo = loInit;
	let hi = hiInit;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		const val = sampleAt(mid);
		if (strictLess ? val < target : val <= target) {
			lo = mid + 1;
		} else {
			hi = mid;
		}
	}
	return lo;
}

function refineSeededSampleBound(
	sampleAt: (k: number) => number,
	seedIndex: number,
	strictLess: boolean,
	target: number,
): number {
	const passes = (val: number): boolean => (strictLess ? val < target : val <= target);
	let k = Math.min(UNCERTAIN_SCENARIO_COUNT, Math.max(0, seedIndex));
	let backSteps = 0;
	while (backSteps < 4 && k > 0 && !passes(sampleAt(k - 1))) {
		k--;
		backSteps++;
	}
	if (backSteps > 0) {
		if (backSteps < 4 || k === 0) return k;
		return binarySearchSamples(sampleAt, 0, k, strictLess, target);
	}
	let fwdSteps = 0;
	while (fwdSteps < 4 && k < UNCERTAIN_SCENARIO_COUNT && passes(sampleAt(k))) {
		k++;
		fwdSteps++;
	}
	if (fwdSteps === 4 && k < UNCERTAIN_SCENARIO_COUNT) {
		return binarySearchSamples(sampleAt, k, UNCERTAIN_SCENARIO_COUNT, strictLess, target);
	}
	return k;
}

/**
 * Exact `O(log N)` (or `O(1)` Lentz-seeded) scenario match count (`0..UNCERTAIN_SCENARIO_COUNT`)
 * for a single scalar `UncertainSpec` compared against a deterministic scalar `target`.
 * Zero sample array allocations and zero PRNG shuffles.
 */
export function countSpecVsScalarMatches(
	spec: UncertainSpec,
	op: ScalarUncertainCompareOp,
	target: number,
): number {
	if (Number.isNaN(target)) {
		return op === '!=' ? UNCERTAIN_SCENARIO_COUNT : 0;
	}
	if (spec.domain === 'boolean') {
		const kTrue = Math.round(Math.min(1, Math.max(0, spec.low)) * UNCERTAIN_SCENARIO_COUNT);
		const kFalse = UNCERTAIN_SCENARIO_COUNT - kTrue;
		const matchOne =
			op === '=='
				? 1 === target
				: op === '!='
					? 1 !== target
					: op === '<'
						? 1 < target
						: op === '<='
							? 1 <= target
							: op === '>'
								? 1 > target
								: 1 >= target;
		const matchZero =
			op === '=='
				? 0 === target
				: op === '!='
					? 0 !== target
					: op === '<'
						? 0 < target
						: op === '<='
							? 0 <= target
							: op === '>'
								? 0 > target
								: 0 >= target;
		return (matchOne ? kTrue : 0) + (matchZero ? kFalse : 0);
	}
	const effLow = spec.effectiveLow;
	const effHigh = spec.effectiveHigh;
	const span = spec.span;
	const trueLow = spec.trueLow;
	const minWall = spec.min;
	const maxWall = spec.max;
	const v = spec.v;
	const w = spec.w;
	const isSym = isSymmetricPertShape(v, w);
	let cachedLnb: number | null = null;
	const getLnb = (): number => {
		if (isSym) return 0;
		if (cachedLnb === null) cachedLnb = lnBeta(v, w);
		return cachedLnb;
	};
	const sampleAt = (k: number): number =>
		evalSortedRangeSampleAt(k, trueLow, span, v, w, minWall, maxWall, getLnb());

	const countBound = (c: number, strictLess: boolean): number => {
		if (strictLess ? c <= effLow : c < effLow) return 0;
		if (strictLess ? c > effHigh : c >= effHigh) return UNCERTAIN_SCENARIO_COUNT;
		if (!(span > 0)) {
			const point = Math.min(maxWall, Math.max(minWall, trueLow));
			return (strictLess ? point < c : point <= c) ? UNCERTAIN_SCENARIO_COUNT : 0;
		}
		if (isSym) {
			return binarySearchSamples(sampleAt, 0, UNCERTAIN_SCENARIO_COUNT, strictLess, c);
		}
		const u = Math.min(1, Math.max(0, (c - trueLow) / span));
		const seedK = Math.round(regularizedIncompleteBeta(u, v, w) * UNCERTAIN_SCENARIO_COUNT);
		return refineSeededSampleBound(sampleAt, seedK, strictLess, c);
	};

	const countLeq = (c: number): number => countBound(c, false);
	const countLt = (c: number): number => countBound(c, true);

	switch (op) {
		case '<=':
			return countLeq(target);
		case '<':
			return countLt(target);
		case '>':
			return UNCERTAIN_SCENARIO_COUNT - countLeq(target);
		case '>=':
			return UNCERTAIN_SCENARIO_COUNT - countLt(target);
		case '==':
			return countLeq(target) - countLt(target);
		case '!=':
			return UNCERTAIN_SCENARIO_COUNT - (countLeq(target) - countLt(target));
	}
}

export interface UncertainPreFilterDecision {
	readonly decidedBy: 'interval' | 'cantelli' | 'qmc';
	readonly result: boolean | null;
	readonly matchProbability: number | null;
}

function tryCantelliUpperLeq(
	meanA: number,
	varA: number,
	meanB: number,
	varB: number,
	strict: boolean,
	threshold: number,
	strictTie: boolean,
): boolean | null {
	const muZ = meanA - meanB;
	const varZ = varA + varB;
	if (varZ <= 0) {
		const prob = strict ? (muZ < 0 ? 1 : 0) : muZ <= 0 ? 1 : 0;
		return strictTie ? prob > threshold : prob >= threshold;
	}
	if (muZ < 0) {
		// P(A - B >= 0) <= varZ / (varZ + muZ^2), so P(A < B) >= 1 - varZ / (varZ + muZ^2).
		const lowerBoundProb = 1 - varZ / (varZ + muZ * muZ);
		if (strictTie ? lowerBoundProb > threshold : lowerBoundProb >= threshold) {
			return true;
		}
		return null;
	}
	if (muZ > 0) {
		// P(A - B <= 0) <= varZ / (varZ + muZ^2).
		const upperBoundProb = varZ / (varZ + muZ * muZ);
		if (strictTie ? upperBoundProb <= threshold : upperBoundProb < threshold) {
			return false;
		}
		return null;
	}
	return null;
}

/**
 * Two-stage conservative-or-abstain pre-filter + Stage-C scratch-arena QMC evaluation for
 * `specA <op> specB` against probability threshold `threshold` (`0 < threshold <= 1`).
 *
 * - **Stage A:** Hard support interval check (`[effLow, effHigh]`).
 * - **Stage B:** One-sided Cantelli inequality when `seedA` and `seedB` are independent
 *   (short-circuits **only** when the conservative bound alone clears `threshold`; never guesses).
 * - **Stage C:** Zero-allocation scratch-arena QMC materialization.
 */
export function evaluateSpecPairWithPreFilter(
	specA: UncertainSpec,
	seedTupleA: UncertainSeedTuple,
	specB: UncertainSpec,
	seedTupleB: UncertainSeedTuple,
	op: ScalarUncertainCompareOp,
	threshold: number,
	strictTie = false,
): UncertainPreFilterDecision {
	const passes = (prob: number): boolean => (strictTie ? prob > threshold : prob >= threshold);

	const aLow = specA.effectiveLow;
	const aHigh = specA.effectiveHigh;
	const bLow = specB.effectiveLow;
	const bHigh = specB.effectiveHigh;

	// Stage A: Hard support interval check
	if (op === '<=') {
		if (aHigh <= bLow) return { decidedBy: 'interval', result: passes(1), matchProbability: 1 };
		if (aLow > bHigh) return { decidedBy: 'interval', result: passes(0), matchProbability: 0 };
	} else if (op === '<') {
		if (aHigh < bLow) return { decidedBy: 'interval', result: passes(1), matchProbability: 1 };
		if (aLow >= bHigh) return { decidedBy: 'interval', result: passes(0), matchProbability: 0 };
	} else if (op === '>=') {
		if (aLow >= bHigh) return { decidedBy: 'interval', result: passes(1), matchProbability: 1 };
		if (aHigh < bLow) return { decidedBy: 'interval', result: passes(0), matchProbability: 0 };
	} else if (op === '>') {
		if (aLow > bHigh) return { decidedBy: 'interval', result: passes(1), matchProbability: 1 };
		if (aHigh <= bLow) return { decidedBy: 'interval', result: passes(0), matchProbability: 0 };
	} else if (op === '==') {
		if (aHigh < bLow || aLow > bHigh) {
			return { decidedBy: 'interval', result: passes(0), matchProbability: 0 };
		}
		if (aLow === aHigh && bLow === bHigh && aLow === bLow) {
			return { decidedBy: 'interval', result: passes(1), matchProbability: 1 };
		}
	} else if (op === '!=') {
		if (aHigh < bLow || aLow > bHigh) {
			return { decidedBy: 'interval', result: passes(1), matchProbability: 1 };
		}
		if (aLow === aHigh && bLow === bHigh && aLow === bLow) {
			return { decidedBy: 'interval', result: passes(0), matchProbability: 0 };
		}
	}

	const sameSeed = formatUncertainSeedKey(seedTupleA) === formatUncertainSeedKey(seedTupleB);

	// Stage B: Conservative one-sided Cantelli inequality (independent operands only)
	if (!sameSeed && (op === '<=' || op === '<' || op === '>=' || op === '>')) {
		let cantelli: boolean | null = null;
		if (op === '<=' || op === '<') {
			cantelli = tryCantelliUpperLeq(
				specA.mean,
				specA.variance,
				specB.mean,
				specB.variance,
				op === '<',
				threshold,
				strictTie,
			);
		} else {
			cantelli = tryCantelliUpperLeq(
				specB.mean,
				specB.variance,
				specA.mean,
				specA.variance,
				op === '>',
				threshold,
				strictTie,
			);
		}
		if (cantelli !== null) {
			return { decidedBy: 'cantelli', result: cantelli, matchProbability: null };
		}
	}

	// Stage C: Scratch-arena QMC materialization
	const slotA = uncertainScratchArena.acquire(0);
	const slotB = uncertainScratchArena.acquire(1);
	materializeSpecSamples(specA, hashUncertainSeedTuple(seedTupleA), slotA);
	materializeSpecSamples(specB, hashUncertainSeedTuple(seedTupleB), slotB);

	let count = 0;
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const a = slotA[i]!;
		const b = slotB[i]!;
		const hit =
			op === '<='
				? a <= b
				: op === '<'
					? a < b
					: op === '>='
						? a >= b
						: op === '>'
							? a > b
							: op === '=='
								? a === b
								: a !== b;
		if (hit) count++;
	}
	const prob = count / UNCERTAIN_SCENARIO_COUNT;
	return { decidedBy: 'qmc', result: passes(prob), matchProbability: prob };
}
