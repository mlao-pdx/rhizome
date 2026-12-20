import { fromBoolean2VL, type Truth4VL } from './epistemic-4vl';
import { compareDurationSpans } from './duration-algebra';
import { parseFiniteJsonNumber } from './property-assessment';
import type { ScalarExprValue, ScalarOutcome } from './scalar-expr-plan-types';
import { parseStaticUncertainLiteral } from '../uncertain/static-uncertain-parser';
import { evaluateUncertainPairProbability } from './scalar-expr-uncertain';
import {
	compareNumbers,
	compareRuntimeOperands4VL,
	stringifyRuntimeOperand,
	type TemporalCoercionContext,
} from './target-coercion';
import { compareDateIntervals, parseTemporalExpr } from './temporal';
import type { DateInterval, NumericInterval, QueryBaseComparisonOperator } from './types';

export interface SetIntervalOperandShape {
	readonly outcomes: readonly ScalarOutcome[];
	readonly closedWorld: boolean;
	/** True when written as an explicit `[...]` array literal (or runtime Liquid array value). */
	readonly isExplicitSet: boolean;
	/**
	 * True when the operand is a multi-value set collection (`tags`, `aliases`, `cssclasses`,
	 * `tasks.tags`, `multitext` property, or multi-value `this.tags`), NOT a scalar field
	 * projected across an object collection (`tasks.text`, `backlinks.path`).
	 */
	readonly isCollection: boolean;
	/** True when an explicit `[...]` array literal contains elements from multiple distinct scalar families. */
	readonly isHeterogeneousArrayLiteral?: boolean;
}

export function compareNumericIntervals(
	A: NumericInterval,
	op: Exclude<QueryBaseComparisonOperator, 'matches'>,
	B: NumericInterval,
): boolean {
	switch (op) {
		case '==':
			return A.low === B.low && A.high === B.high;
		case '!=':
			return A.low !== B.low || A.high !== B.high;
		case '<':
			return A.high < B.low;
		case '<=':
			return A.high <= B.high;
		case '>':
			return A.low > B.high;
		case '>=':
			return A.low >= B.low;
		case 'in':
			return A.low >= B.low && A.high <= B.high;
		case 'contains':
			return B.low >= A.low && B.high <= A.high;
		case 'overlaps':
			return A.low <= B.high && B.low <= A.high;
	}
}

function asNumericInterval(val: ScalarExprValue): NumericInterval | null {
	if (val.kind === 'numeric_interval') return val.interval;
	if (val.kind === 'number') {
		return { low: val.value, high: val.value, raw: String(val.value) };
	}
	if (val.kind === 'text') {
		const n = parseFiniteJsonNumber(val.value);
		return n !== null ? { low: n, high: n, raw: val.value } : null;
	}
	return null;
}

function asTemporalInterval(
	val: ScalarExprValue,
	temporalCtx: TemporalCoercionContext,
	allowRelative: boolean,
): DateInterval | null {
	if (val.kind === 'temporal') return val.interval;
	if (val.kind === 'text') {
		const parsed = parseTemporalExpr(val.value, {
			allowYearOnly: true,
			allowRelative,
			timeZone: temporalCtx.timeZone,
			referenceTimeMs: temporalCtx.referenceTimeMs,
		});
		return parsed.ok ? parsed.interval : null;
	}
	if (
		val.kind === 'number' &&
		Number.isSafeInteger(val.value) &&
		val.value >= 1000 &&
		val.value <= 9999
	) {
		const parsed = parseTemporalExpr(String(val.value), {
			allowYearOnly: true,
			allowRelative: false,
			timeZone: temporalCtx.timeZone,
		});
		return parsed.ok ? parsed.interval : null;
	}
	return null;
}

function stringifyScalarExprValue(val: ScalarExprValue): string | null {
	if (val.kind === 'duration' || val.kind === 'numeric_interval') return null;
	return stringifyRuntimeOperand(val);
}

export interface TemporalCoercionWithUncertainHook extends TemporalCoercionContext {
	readonly onUncertainProbability?: ((prob: number) => void) | undefined;
	readonly strictUncertainTie?: boolean | undefined;
}

/**
 * Compares two non-null `ScalarExprValue` items under a non-negated base operator
 * (`==`, `<`, `<=`, `>`, `>=`, `in`, `contains`, `overlaps`).
 */
export function compareScalarExprValues4VL(
	op: Exclude<QueryBaseComparisonOperator, '!=' | 'matches'>,
	lhs: ScalarExprValue,
	rhs: ScalarExprValue,
	temporalCtx: TemporalCoercionWithUncertainHook,
	options?: {
		readonly suppressCrossFamilyInvalid?: boolean;
		readonly preferSubstringForText?: boolean;
	},
): Truth4VL {
	const coerceInvalid = (t: Truth4VL): Truth4VL =>
		t === 'INVALID' && options?.suppressCrossFamilyInvalid ? 'FALSE' : t;

	if (lhs.kind === 'uncertain' || rhs.kind === 'uncertain') {
		let effLhs = lhs;
		let effRhs = rhs;
		if (effLhs.kind === 'text') {
			const parsed = parseStaticUncertainLiteral(effLhs.value, {
				timeZone: temporalCtx.timeZone,
			});
			if (parsed.ok) {
				effLhs = {
					kind: 'uncertain',
					spec: parsed.spec,
					seedTuple: null,
					drop: null,
					raw: effLhs.value,
				};
			}
		}
		if (effRhs.kind === 'text') {
			const parsed = parseStaticUncertainLiteral(effRhs.value, {
				timeZone: temporalCtx.timeZone,
			});
			if (parsed.ok) {
				effRhs = {
					kind: 'uncertain',
					spec: parsed.spec,
					seedTuple: null,
					drop: null,
					raw: effRhs.value,
				};
			}
		}
		const isOddNot = Boolean(temporalCtx.strictUncertainTie);
		const res = evaluateUncertainPairProbability(op, effLhs, effRhs, temporalCtx, 0.5, false);
		if (!res.ok) return res.state === 'INVALID' ? coerceInvalid('INVALID') : 'VACUOUS';
		const prob = res.matchProbability ?? (res.passed ? 1 : 0);
		// Positive comparison `E` collapses at `prob >= 0.5`; outer `not` / `!=` applies `not4VL(...)`,
		// preserving `eval4VL(not E) === not4VL(eval4VL(E))` at exact `prob === 0.5`.
		const passed = prob >= 0.5;
		const outerPassed = isOddNot ? !passed : passed;
		if (
			outerPassed &&
			res.matchProbability !== null &&
			res.matchProbability >= 0.4 &&
			res.matchProbability <= 0.6 &&
			temporalCtx.onUncertainProbability
		) {
			temporalCtx.onUncertainProbability(isOddNot ? 1 - prob : prob);
		}
		return fromBoolean2VL(passed);
	}

	if (lhs.kind === 'duration' || rhs.kind === 'duration') {
		if (
			lhs.kind !== 'duration' ||
			rhs.kind !== 'duration' ||
			op === 'in' ||
			op === 'contains' ||
			op === 'overlaps'
		) {
			return coerceInvalid('INVALID');
		}
		const cmp = compareDurationSpans(lhs.span, op, rhs.span);
		return cmp === null ? 'VACUOUS' : fromBoolean2VL(cmp);
	}

	if (lhs.kind === 'numeric_interval' || rhs.kind === 'numeric_interval') {
		const lInt = asNumericInterval(lhs);
		const rInt = asNumericInterval(rhs);
		if (!lInt || !rInt) return coerceInvalid('INVALID');
		return fromBoolean2VL(compareNumericIntervals(lInt, op, rInt));
	}

	if (lhs.kind === 'temporal' || rhs.kind === 'temporal') {
		if (
			options?.preferSubstringForText &&
			(op === 'in' || op === 'contains') &&
			((lhs.kind === 'temporal' && rhs.kind === 'text') ||
				(lhs.kind === 'text' && rhs.kind === 'temporal'))
		) {
			const lInt = asTemporalInterval(lhs, temporalCtx, lhs.kind !== 'text');
			const rInt = asTemporalInterval(rhs, temporalCtx, rhs.kind === 'text');
			if (lInt && rInt) {
				return fromBoolean2VL(compareDateIntervals(lInt, op, rInt));
			}
			const lStr = stringifyScalarExprValue(lhs);
			const rStr = stringifyScalarExprValue(rhs);
			if (lStr === null || rStr === null) return coerceInvalid('INVALID');
			return op === 'in'
				? fromBoolean2VL(lStr.length > 0 && rStr.includes(lStr))
				: fromBoolean2VL(rStr.length > 0 && lStr.includes(rStr));
		}
		const lInt = asTemporalInterval(lhs, temporalCtx, false);
		const rInt = asTemporalInterval(rhs, temporalCtx, true);
		if (!lInt || !rInt) return coerceInvalid('INVALID');
		return fromBoolean2VL(compareDateIntervals(lInt, op, rInt));
	}

	if (op === 'overlaps') {
		return coerceInvalid('INVALID');
	}

	if (op === 'in' || op === 'contains') {
		if (
			(op === 'in' &&
				rhs.kind === 'number' &&
				Number.isSafeInteger(rhs.value) &&
				rhs.value >= 1000 &&
				rhs.value <= 9999) ||
			(op === 'contains' &&
				lhs.kind === 'number' &&
				Number.isSafeInteger(lhs.value) &&
				lhs.value >= 1000 &&
				lhs.value <= 9999)
		) {
			const lInt = asTemporalInterval(lhs, temporalCtx, false);
			const rInt = asTemporalInterval(rhs, temporalCtx, true);
			if (lInt && rInt) {
				return fromBoolean2VL(compareDateIntervals(lInt, op, rInt));
			}
		}
		const lStr = stringifyScalarExprValue(lhs);
		const rStr = stringifyScalarExprValue(rhs);
		if (lStr === null || rStr === null) return coerceInvalid('INVALID');
		if (lhs.kind !== 'text' && rhs.kind !== 'text') {
			return coerceInvalid('INVALID');
		}
		return op === 'in'
			? fromBoolean2VL(lStr.length > 0 && rStr.includes(lStr))
			: fromBoolean2VL(rStr.length > 0 && lStr.includes(rStr));
	}

	if (lhs.kind === 'number' && rhs.kind === 'number') {
		return fromBoolean2VL(compareNumbers(lhs.value, op, rhs.value));
	}
	if (lhs.kind === 'text' && rhs.kind !== 'text') {
		const parsed = parseStaticUncertainLiteral(lhs.value, { timeZone: temporalCtx.timeZone });
		if (parsed.ok) {
			return compareScalarExprValues4VL(
				op,
				{
					kind: 'uncertain',
					spec: parsed.spec,
					seedTuple: null,
					drop: null,
					raw: lhs.value,
				},
				rhs,
				temporalCtx,
				options,
			);
		}
	}
	if (rhs.kind === 'text' && lhs.kind !== 'text') {
		const parsed = parseStaticUncertainLiteral(rhs.value, { timeZone: temporalCtx.timeZone });
		if (parsed.ok) {
			return compareScalarExprValues4VL(
				op,
				lhs,
				{
					kind: 'uncertain',
					spec: parsed.spec,
					seedTuple: null,
					drop: null,
					raw: rhs.value,
				},
				temporalCtx,
				options,
			);
		}
	}
	return coerceInvalid(compareRuntimeOperands4VL(op, lhs, rhs, temporalCtx));
}
