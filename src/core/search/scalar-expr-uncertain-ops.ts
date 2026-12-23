import {
	addUncertainDurations,
	addUncertainNumbers,
	divideUncertainDurationByNumber,
	divideUncertainDurations,
	divideUncertainNumbers,
	multiplyUncertainDuration,
	multiplyUncertainNumbers,
} from '../uncertain/uncertain-arithmetic';
import { UncertainDuration, UncertainNumber } from '../uncertain/uncertain-continuous-drops';
import {
	type AnyUncertainDrop,
	inflateUncertainSpec,
	UncertainBoolean,
} from '../uncertain/uncertain-drops';
import {
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '../uncertain/uncertain-interval-drops';
import type { UncertainSeedTuple } from '../uncertain/qmc-shuffle';
import {
	buildConditionedNumericInterval,
	buildConditionedTemporalInterval,
} from '../uncertain/uncertain-range-conditioning';
import {
	shiftUncertainTemporal,
	subtractUncertainTemporals,
} from '../uncertain/uncertain-temporal-ops';
import { coerceOutcomeValueToInterval, coerceOutcomeValueToNumber } from './scalar-expr-combine';
import type { ScalarExprValue, ScalarOutcome } from './scalar-expr-plan-types';
import type { CalendarShiftMemo } from './temporal-shift';
import type { QueryArithmeticOperator } from './types';

export function ensureUncertainDrop(
	val: Extract<ScalarExprValue, { kind: 'uncertain' }>,
	timeZone: string,
	referenceTimeMs = 0,
): AnyUncertainDrop {
	if (val.drop) return val.drop;
	const tuple: UncertainSeedTuple = val.seedTuple ?? {
		kind: 'local',
		ownerName: 'query',
		exprOrdinal: 0,
		hitCount: 0,
	};
	return inflateUncertainSpec(val.spec!, tuple, {
		timeZone,
		referenceTimeMs,
		label: val.raw,
	});
}

export function evalUncertainBinaryPair(
	lv: ScalarExprValue,
	op: QueryArithmeticOperator,
	rv: ScalarExprValue,
	timeZone: string,
	memo?: CalendarShiftMemo,
	referenceTimeMs = 0,
): ScalarOutcome {
	if (op === '%') {
		return { state: 'invalid' };
	}

	const lDrop =
		lv.kind === 'uncertain' ? ensureUncertainDrop(lv, timeZone, referenceTimeMs) : null;
	const rDrop =
		rv.kind === 'uncertain' ? ensureUncertainDrop(rv, timeZone, referenceTimeMs) : null;

	const wrapDrop = (drop: AnyUncertainDrop | null): ScalarOutcome =>
		drop
			? {
					state: 'value',
					value: {
						kind: 'uncertain',
						spec: null,
						seedTuple: null,
						drop,
						raw: drop.toString(),
					},
				}
			: { state: 'vacuous' };

	if (
		lDrop instanceof UncertainBoolean ||
		rDrop instanceof UncertainBoolean ||
		lDrop instanceof UncertainNumericInterval ||
		rDrop instanceof UncertainNumericInterval
	) {
		return { state: 'invalid' };
	}

	const lDur =
		lDrop instanceof UncertainDuration ? lDrop : lv.kind === 'duration' ? lv.span : null;
	const rDur =
		rDrop instanceof UncertainDuration ? rDrop : rv.kind === 'duration' ? rv.span : null;
	const lTemp =
		lDrop instanceof UncertainTemporalInterval
			? lDrop
			: lv.kind !== 'uncertain' && lv.kind !== 'duration' && lv.kind !== 'numeric_interval'
				? coerceOutcomeValueToInterval(lv, timeZone)
				: null;
	const rTemp =
		rDrop instanceof UncertainTemporalInterval
			? rDrop
			: rv.kind !== 'uncertain' && rv.kind !== 'duration' && rv.kind !== 'numeric_interval'
				? coerceOutcomeValueToInterval(rv, timeZone)
				: null;
	const lNum =
		lDrop instanceof UncertainNumber
			? lDrop
			: lv.kind !== 'uncertain'
				? coerceOutcomeValueToNumber(lv)
				: null;
	const rNum =
		rDrop instanceof UncertainNumber
			? rDrop
			: rv.kind !== 'uncertain'
				? coerceOutcomeValueToNumber(rv)
				: null;

	const pctHints = {
		lhsIsPercent: lv.kind === 'number' && Boolean(lv.isPercent),
		rhsIsPercent: rv.kind === 'number' && Boolean(rv.isPercent),
	};

	if (op === '*') {
		if (lDur && rNum !== null) return wrapDrop(multiplyUncertainDuration(lDur, rNum));
		if (lNum !== null && rDur) return wrapDrop(multiplyUncertainDuration(rDur, lNum));
		if (lNum !== null && rNum !== null) {
			return wrapDrop(multiplyUncertainNumbers(lNum, rNum, pctHints));
		}
		return { state: 'invalid' };
	}

	if (op === '/') {
		if (lDur && rDur) return wrapDrop(divideUncertainDurations(lDur, rDur));
		if (lDur && rNum !== null) return wrapDrop(divideUncertainDurationByNumber(lDur, rNum));
		if (lNum !== null && rNum !== null) {
			return wrapDrop(divideUncertainNumbers(lNum, rNum, '', pctHints));
		}
		return { state: 'invalid' };
	}

	if (op === '+') {
		if (lDur && rDur) return wrapDrop(addUncertainDurations(lDur, rDur, 1));
		if (lTemp && rDur) {
			return wrapDrop(
				shiftUncertainTemporal(lTemp, rDur, 1, {
					timeZone,
					referenceTimeMs,
					...(memo ? { memo } : {}),
				}),
			);
		}
		if (lDur && rTemp) {
			return wrapDrop(
				shiftUncertainTemporal(rTemp, lDur, 1, {
					timeZone,
					referenceTimeMs,
					...(memo ? { memo } : {}),
				}),
			);
		}
		if (lNum !== null && rNum !== null) {
			return wrapDrop(addUncertainNumbers(lNum, rNum, 1, pctHints));
		}
		return { state: 'invalid' };
	}

	if (lDur && rDur) return wrapDrop(addUncertainDurations(lDur, rDur, -1));
	if (lTemp && rDur) {
		return wrapDrop(
			shiftUncertainTemporal(lTemp, rDur, -1, {
				timeZone,
				referenceTimeMs,
				...(memo ? { memo } : {}),
			}),
		);
	}
	if (lTemp && rTemp && !lDur && !rDur) {
		return wrapDrop(
			subtractUncertainTemporals(lTemp, rTemp, {
				timeZone,
				...(memo ? { memo } : {}),
			}),
		);
	}
	if (lNum !== null && rNum !== null) {
		return wrapDrop(addUncertainNumbers(lNum, rNum, -1, pctHints));
	}
	return { state: 'invalid' };
}

export function evalUncertainRangePair(
	lv: ScalarExprValue,
	rv: ScalarExprValue,
	timeZone: string,
	raw: string,
	memo?: CalendarShiftMemo,
	referenceTimeMs = 0,
): ScalarOutcome {
	const lDrop =
		lv.kind === 'uncertain' ? ensureUncertainDrop(lv, timeZone, referenceTimeMs) : null;
	const rDrop =
		rv.kind === 'uncertain' ? ensureUncertainDrop(rv, timeZone, referenceTimeMs) : null;

	const lTemp =
		lDrop instanceof UncertainTemporalInterval
			? lDrop
			: lv.kind !== 'uncertain' && lv.kind !== 'duration' && lv.kind !== 'numeric_interval'
				? coerceOutcomeValueToInterval(lv, timeZone)
				: null;
	const rTemp =
		rDrop instanceof UncertainTemporalInterval
			? rDrop
			: rv.kind !== 'uncertain' && rv.kind !== 'duration' && rv.kind !== 'numeric_interval'
				? coerceOutcomeValueToInterval(rv, timeZone)
				: null;

	if (
		(lDrop instanceof UncertainTemporalInterval ||
			rDrop instanceof UncertainTemporalInterval) &&
		lTemp &&
		rTemp
	) {
		const cond = buildConditionedTemporalInterval(lTemp, rTemp, {
			timeZone,
			referenceTimeMs,
			...(memo ? { memo } : {}),
			seedSalt: raw,
		});
		return cond
			? {
					state: 'value',
					value: { kind: 'uncertain', spec: null, seedTuple: null, drop: cond, raw },
				}
			: { state: 'invalid' };
	}

	const lNum =
		lDrop instanceof UncertainNumber
			? lDrop
			: lv.kind !== 'uncertain'
				? coerceOutcomeValueToNumber(lv)
				: null;
	const rNum =
		rDrop instanceof UncertainNumber
			? rDrop
			: rv.kind !== 'uncertain'
				? coerceOutcomeValueToNumber(rv)
				: null;
	if (lNum !== null && rNum !== null) {
		const cond = buildConditionedNumericInterval(lNum, rNum, raw);
		return cond
			? {
					state: 'value',
					value: { kind: 'uncertain', spec: null, seedTuple: null, drop: cond, raw },
				}
			: { state: 'invalid' };
	}
	return { state: 'invalid' };
}
