import {
	compareUncertainDuration,
	compareUncertainNumeric,
	compareUncertainTemporal,
	type UncertainCompareBaseOp,
} from '../uncertain/uncertain-comparisons';
import { UNCERTAIN_SCENARIO_COUNT } from '../uncertain/uncertain-constants';
import { UncertainDuration, UncertainNumber } from '../uncertain/uncertain-continuous-drops';
import { type AnyUncertainDrop, UncertainBoolean } from '../uncertain/uncertain-drops';
import {
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '../uncertain/uncertain-interval-drops';
import {
	countSpecVsScalarMatches,
	evaluateSpecPairWithPreFilter,
} from '../uncertain/where-prefilter';
import { coerceOutcomeValueToInterval, coerceOutcomeValueToNumber } from './scalar-expr-combine';
import type { ScalarExprValue } from './scalar-expr-plan-types';
import {
	ensureUncertainDrop,
	evalUncertainBinaryPair,
	evalUncertainRangePair,
} from './scalar-expr-uncertain-ops';
import { buildUncertainSpecFromEvaluatedEndpoints } from './scalar-expr-uncertain-spec-builder';
import type { TemporalCoercionContext } from './target-coercion';

export {
	buildUncertainSpecFromEvaluatedEndpoints,
	ensureUncertainDrop,
	evalUncertainBinaryPair,
	evalUncertainRangePair,
};

export function evaluateUncertainPairProbability(
	op: UncertainCompareBaseOp,
	lhs: ScalarExprValue,
	rhs: ScalarExprValue,
	temporalCtx: TemporalCoercionContext,
	threshold = 0.5,
	strictTie = false,
	requireMask = false,
):
	| {
			readonly ok: true;
			readonly passed: boolean;
			readonly matchProbability: number | null;
			readonly uncertainBool: UncertainBoolean | null;
	  }
	| { readonly ok: false; readonly state: 'INVALID' | 'VACUOUS' } {
	if (
		!requireMask &&
		op !== 'in' &&
		op !== 'contains' &&
		op !== 'overlaps' &&
		lhs.kind === 'uncertain' &&
		lhs.spec !== null &&
		lhs.drop === null &&
		lhs.spec.domain === 'number' &&
		rhs.kind === 'number'
	) {
		const count = countSpecVsScalarMatches(lhs.spec, op, rhs.value);
		const prob = count / UNCERTAIN_SCENARIO_COUNT;
		const passed = strictTie ? prob > threshold : prob >= threshold;
		return { ok: true, passed, matchProbability: prob, uncertainBool: null };
	}
	if (
		!requireMask &&
		op !== 'in' &&
		op !== 'contains' &&
		op !== 'overlaps' &&
		rhs.kind === 'uncertain' &&
		rhs.spec !== null &&
		rhs.drop === null &&
		rhs.spec.domain === 'number' &&
		lhs.kind === 'number'
	) {
		const flippedOp =
			op === '<' ? '>' : op === '<=' ? '>=' : op === '>' ? '<' : op === '>=' ? '<=' : op;
		const count = countSpecVsScalarMatches(rhs.spec, flippedOp, lhs.value);
		const prob = count / UNCERTAIN_SCENARIO_COUNT;
		const passed = strictTie ? prob > threshold : prob >= threshold;
		return { ok: true, passed, matchProbability: prob, uncertainBool: null };
	}
	if (
		!requireMask &&
		op !== 'in' &&
		op !== 'contains' &&
		op !== 'overlaps' &&
		lhs.kind === 'uncertain' &&
		rhs.kind === 'uncertain' &&
		lhs.spec !== null &&
		rhs.spec !== null &&
		lhs.drop === null &&
		rhs.drop === null &&
		lhs.seedTuple !== null &&
		rhs.seedTuple !== null &&
		lhs.spec.domain === rhs.spec.domain &&
		(lhs.spec.domain === 'number' || lhs.spec.domain === 'duration')
	) {
		const pre = evaluateSpecPairWithPreFilter(
			lhs.spec,
			lhs.seedTuple,
			rhs.spec,
			rhs.seedTuple,
			op,
			threshold,
			strictTie,
		);
		if (pre.result !== null) {
			return {
				ok: true,
				passed: pre.result,
				matchProbability: pre.matchProbability,
				uncertainBool: null,
			};
		}
	}

	const lDrop =
		lhs.kind === 'uncertain'
			? ensureUncertainDrop(lhs, temporalCtx.timeZone, temporalCtx.referenceTimeMs ?? 0)
			: null;
	const rDrop =
		rhs.kind === 'uncertain'
			? ensureUncertainDrop(rhs, temporalCtx.timeZone, temporalCtx.referenceTimeMs ?? 0)
			: null;

	const finishBool = (ub: UncertainBoolean) => {
		const prob = ub.match;
		const passed = strictTie ? prob > threshold : prob >= threshold;
		return { ok: true as const, passed, matchProbability: prob, uncertainBool: ub };
	};

	if (lDrop instanceof UncertainBoolean || rDrop instanceof UncertainBoolean) {
		if (op !== '==' && op !== '!=') return { ok: false, state: 'INVALID' };
		const lB =
			lDrop instanceof UncertainBoolean
				? lDrop
				: lhs.kind === 'checkbox'
					? UncertainBoolean.constant(lhs.value)
					: null;
		const rB =
			rDrop instanceof UncertainBoolean
				? rDrop
				: rhs.kind === 'checkbox'
					? UncertainBoolean.constant(rhs.value)
					: null;
		if (!lB || !rB) return { ok: false, state: 'INVALID' };
		const mask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
		let mc = 0;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const eq = lB.mask[i] === rB.mask[i];
			const bit = (op === '==' ? eq : !eq) ? 1 : 0;
			mask[i] = bit;
			mc += bit;
		}
		return finishBool(new UncertainBoolean({ mask, matchCount: mc }));
	}

	if (lDrop instanceof UncertainDuration || rDrop instanceof UncertainDuration) {
		const lD =
			lDrop instanceof UncertainDuration ? lDrop : lhs.kind === 'duration' ? lhs.span : null;
		const rD =
			rDrop instanceof UncertainDuration ? rDrop : rhs.kind === 'duration' ? rhs.span : null;
		if (!lD || !rD) return { ok: false, state: 'INVALID' };
		const ub = compareUncertainDuration(lD, op, rD);
		return ub ? finishBool(ub) : { ok: false, state: 'INVALID' };
	}

	if (lDrop instanceof UncertainTemporalInterval || rDrop instanceof UncertainTemporalInterval) {
		const lT =
			lDrop instanceof UncertainTemporalInterval
				? lDrop
				: lhs.kind !== 'uncertain' &&
					  lhs.kind !== 'duration' &&
					  lhs.kind !== 'numeric_interval'
					? coerceOutcomeValueToInterval(lhs, temporalCtx.timeZone)
					: null;
		const rT =
			rDrop instanceof UncertainTemporalInterval
				? rDrop
				: rhs.kind !== 'uncertain' &&
					  rhs.kind !== 'duration' &&
					  rhs.kind !== 'numeric_interval'
					? coerceOutcomeValueToInterval(rhs, temporalCtx.timeZone)
					: null;
		if (!lT || !rT) return { ok: false, state: 'INVALID' };
		return finishBool(compareUncertainTemporal(lT, op, rT));
	}

	const toNumOpnd = (v: ScalarExprValue, d: AnyUncertainDrop | null) => {
		if (d instanceof UncertainNumber || d instanceof UncertainNumericInterval) return d;
		if (v.kind === 'numeric_interval') return v.interval;
		if (v.kind !== 'uncertain') return coerceOutcomeValueToNumber(v);
		return null;
	};
	const lN = toNumOpnd(lhs, lDrop);
	const rN = toNumOpnd(rhs, rDrop);
	if (lN !== null && rN !== null) {
		return finishBool(compareUncertainNumeric(lN, op, rN));
	}

	return { ok: false, state: 'INVALID' };
}
