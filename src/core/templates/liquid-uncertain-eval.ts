import {
	addUncertainDurations,
	addUncertainNumbers,
	type AnyUncertainDrop,
	compareUncertainBooleanThreshold,
	compareUncertainDuration,
	compareUncertainNumeric,
	compareUncertainTemporal,
	divideUncertainDurationByNumber,
	divideUncertainDurations,
	divideUncertainNumbers,
	isAnyUncertainDrop,
	multiplyUncertainDuration,
	multiplyUncertainNumbers,
	shiftUncertainTemporal,
	subtractUncertainTemporals,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
	type UncertainCompareBaseOp,
} from '@core/uncertain';
import type { Context } from 'liquidjs';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import { NumericIntervalDrop } from './numeric-interval-drop';
import { coerceTemporalForDurationOp } from './rhizome-temporal-shift-drop';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

const FINITE_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function parsePlainArithNum(val: unknown): number | null {
	if (typeof val === 'number') return Number.isFinite(val) ? val : null;
	if (typeof val === 'string') {
		const t = val.trim();
		if (t.length === 0 || !FINITE_NUMBER_RE.test(t)) return null;
		const n = Number(t);
		return Number.isFinite(n) ? n : null;
	}
	return null;
}

/**
 * Evaluates lifted binary arithmetic (`*`, `/`, `%`, `+`, `-`) when at least one operand is
 * an Uncertain Drop (`UncertainNumber`, `UncertainDuration`, `UncertainTemporalInterval`).
 */
export function evalUncertainLiquidArith(
	op: '*' | '/' | '%' | '+' | '-',
	lVal: unknown,
	rVal: unknown,
	ctx: Context,
	lhsIsPercent = false,
	rhsIsPercent = false,
): AnyUncertainDrop | null {
	if (op === '%') return null;
	if (
		lVal instanceof UncertainBoolean ||
		rVal instanceof UncertainBoolean ||
		lVal instanceof UncertainNumericInterval ||
		rVal instanceof UncertainNumericInterval
	) {
		return null;
	}

	const { timeZone, referenceTimeMs, language } = readContextTemporalMeta(ctx);
	const lang = language && language.trim().length > 0 ? language.trim() : 'en';

	const lDur =
		lVal instanceof UncertainDuration
			? lVal
			: isDurationDropInstance(lVal)
				? coerceToDurationSpan(lVal)
				: null;
	const rDur =
		rVal instanceof UncertainDuration
			? rVal
			: isDurationDropInstance(rVal)
				? coerceToDurationSpan(rVal)
				: null;
	const lTemp =
		lVal instanceof UncertainTemporalInterval
			? lVal
			: !isAnyUncertainDrop(lVal) && !isDurationDropInstance(lVal)
				? (coerceTemporalForDurationOp(lVal, ctx)?.toDateInterval() ?? null)
				: null;
	const rTemp =
		rVal instanceof UncertainTemporalInterval
			? rVal
			: !isAnyUncertainDrop(rVal) && !isDurationDropInstance(rVal)
				? (coerceTemporalForDurationOp(rVal, ctx)?.toDateInterval() ?? null)
				: null;
	const lNum = lVal instanceof UncertainNumber ? lVal : parsePlainArithNum(lVal);
	const rNum = rVal instanceof UncertainNumber ? rVal : parsePlainArithNum(rVal);

	const pctHints = { lhsIsPercent, rhsIsPercent };

	if (op === '*') {
		if (lDur && rNum !== null) return multiplyUncertainDuration(lDur, rNum, lang);
		if (lNum !== null && rDur) return multiplyUncertainDuration(rDur, lNum, lang);
		if (lNum !== null && rNum !== null) return multiplyUncertainNumbers(lNum, rNum, pctHints);
		return null;
	}
	if (op === '/') {
		if (lDur && rDur) return divideUncertainDurations(lDur, rDur);
		if (lDur && rNum !== null) return divideUncertainDurationByNumber(lDur, rNum, lang);
		if (lNum !== null && rNum !== null) {
			return divideUncertainNumbers(lNum, rNum, '', pctHints);
		}
		return null;
	}
	if (op === '+') {
		if (lDur && rDur) return addUncertainDurations(lDur, rDur, 1, lang);
		if (lTemp && rDur) {
			return shiftUncertainTemporal(lTemp, rDur, 1, {
				timeZone,
				referenceTimeMs,
				language: lang,
			});
		}
		if (lDur && rTemp) {
			return shiftUncertainTemporal(rTemp, lDur, 1, {
				timeZone,
				referenceTimeMs,
				language: lang,
			});
		}
		if (lNum !== null && rNum !== null) return addUncertainNumbers(lNum, rNum, 1, pctHints);
		return null;
	}

	if (lDur && rDur) return addUncertainDurations(lDur, rDur, -1, lang);
	if (lTemp && rDur) {
		return shiftUncertainTemporal(lTemp, rDur, -1, {
			timeZone,
			referenceTimeMs,
			language: lang,
		});
	}
	if (lTemp && rTemp && !lDur && !rDur) {
		return subtractUncertainTemporals(lTemp, rTemp, { timeZone, language: lang });
	}
	if (lNum !== null && rNum !== null) return addUncertainNumbers(lNum, rNum, -1, pctHints);
	return null;
}

/**
 * Evaluates lifted template comparison (`UncertainBoolean` or crisp `boolean` on explicit
 * confidence threshold `(cond) >= 90%`) when either operand is an Uncertain Drop.
 * Returns `undefined` when neither operand is an Uncertain Drop.
 */
export function tryEvalUncertainLiquidComparison(
	baseOp: UncertainCompareBaseOp,
	uLhs: unknown,
	uRhs: unknown,
	ctx?: Context,
): UncertainBoolean | boolean | 'INVALID' | undefined {
	if (!isAnyUncertainDrop(uLhs) && !isAnyUncertainDrop(uRhs)) {
		return undefined;
	}

	// Explicit confidence threshold comparison: `(.finish <= 2027-03-15) >= 90%` -> crisp boolean
	if (
		(uLhs instanceof UncertainBoolean && typeof uRhs === 'number') ||
		(typeof uLhs === 'number' && uRhs instanceof UncertainBoolean)
	) {
		if (baseOp === 'in' || baseOp === 'contains' || baseOp === 'overlaps') {
			return 'INVALID';
		}
		const ubOnLeft = uLhs instanceof UncertainBoolean;
		const ub = ubOnLeft ? uLhs : (uRhs as UncertainBoolean);
		const thresh = ubOnLeft ? (uRhs as number) : uLhs;
		if (!Number.isFinite(thresh) || thresh < 0 || thresh > 1) {
			const err = new Error(
				`Confidence threshold '${String(thresh)}' must be between 0% and 100% (0.0 to 1.0).`,
			) as Error & { hint?: string };
			err.hint = 'Write a percentage threshold between 0% and 100%, such as >= 90%.';
			throw err;
		}
		return compareUncertainBooleanThreshold(ub, baseOp, thresh, ubOnLeft);
	}

	if (uLhs instanceof UncertainBoolean || uRhs instanceof UncertainBoolean) {
		if (baseOp !== '==' && baseOp !== '!=') return 'INVALID';
		const lB =
			uLhs instanceof UncertainBoolean
				? uLhs
				: typeof uLhs === 'boolean'
					? UncertainBoolean.constant(uLhs)
					: null;
		const rB =
			uRhs instanceof UncertainBoolean
				? uRhs
				: typeof uRhs === 'boolean'
					? UncertainBoolean.constant(uRhs)
					: null;
		if (!lB || !rB) return 'INVALID';
		const mask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
		let mc = 0;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const eq = lB.mask[i] === rB.mask[i];
			const bit = eq ? 1 : 0;
			mask[i] = bit;
			mc += bit;
		}
		const ub = new UncertainBoolean({ mask, matchCount: mc });
		return baseOp === '!=' ? ub.not() : ub;
	}

	if (uLhs instanceof UncertainDuration || uRhs instanceof UncertainDuration) {
		const lD =
			uLhs instanceof UncertainDuration
				? uLhs
				: isDurationDropInstance(uLhs)
					? coerceToDurationSpan(uLhs)
					: null;
		const rD =
			uRhs instanceof UncertainDuration
				? uRhs
				: isDurationDropInstance(uRhs)
					? coerceToDurationSpan(uRhs)
					: null;
		if (!lD || !rD) return 'INVALID';
		return compareUncertainDuration(lD, baseOp, rD) ?? 'INVALID';
	}

	if (uLhs instanceof UncertainTemporalInterval || uRhs instanceof UncertainTemporalInterval) {
		const lT =
			uLhs instanceof UncertainTemporalInterval
				? uLhs
				: ctx
					? (coerceTemporalForDurationOp(uLhs, ctx)?.toDateInterval() ?? null)
					: null;
		const rT =
			uRhs instanceof UncertainTemporalInterval
				? uRhs
				: ctx
					? (coerceTemporalForDurationOp(uRhs, ctx)?.toDateInterval() ?? null)
					: null;
		if (!lT || !rT) return 'INVALID';
		return compareUncertainTemporal(lT, baseOp, rT);
	}

	const toNumOrInt = (v: unknown) => {
		if (v instanceof UncertainNumber || v instanceof UncertainNumericInterval) return v;
		if (v instanceof NumericIntervalDrop) return v.toNumericInterval();
		return parsePlainArithNum(v);
	};
	const lN = toNumOrInt(uLhs);
	const rN = toNumOrInt(uRhs);
	if (lN !== null && rN !== null) {
		return compareUncertainNumeric(lN, baseOp, rN);
	}
	return 'INVALID';
}
