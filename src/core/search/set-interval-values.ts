import { fromBoolean2VL, type Truth4VL } from './epistemic-4vl';
import { compareDurationSpans } from './duration-algebra';
import { parseFiniteJsonNumber } from './property-assessment';
import type { ScalarExprValue, ScalarOutcome } from './scalar-expr-plan-types';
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

/**
 * Compares two non-null `ScalarExprValue` items under a non-negated base operator
 * (`==`, `<`, `<=`, `>`, `>=`, `in`, `contains`, `overlaps`).
 */
export function compareScalarExprValues4VL(
	op: Exclude<QueryBaseComparisonOperator, '!=' | 'matches'>,
	lhs: ScalarExprValue,
	rhs: ScalarExprValue,
	temporalCtx: TemporalCoercionContext,
	options?: {
		readonly suppressCrossFamilyInvalid?: boolean;
		readonly preferSubstringForText?: boolean;
	},
): Truth4VL {
	const coerceInvalid = (t: Truth4VL): Truth4VL =>
		t === 'INVALID' && options?.suppressCrossFamilyInvalid ? 'FALSE' : t;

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
	return coerceInvalid(compareRuntimeOperands4VL(op, lhs, rhs, temporalCtx));
}
