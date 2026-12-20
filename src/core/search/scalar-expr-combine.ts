import {
	addOrSubtractDurationSpans,
	divideDurationByNumber,
	divideDurationSpans,
	durationSpanToShiftSteps,
	type DurationSpanValue,
	scaleDurationSpan,
	subtractDateIntervals,
} from './duration-algebra';
import { parseFiniteJsonNumber } from './property-assessment';
import {
	type CompiledScalarExpr,
	MAX_COMBINED_OUTCOMES,
	type ScalarExprValue,
	type ScalarOutcome,
} from './scalar-expr-plan-types';
import { parseTemporalExpr } from './temporal';
import { type DurationStep, shiftDateIntervalBySteps } from './temporal-shift';
import type { DateInterval, QueryArithmeticOperator } from './types';
import { evalUncertainBinaryPair } from './scalar-expr-uncertain-ops';

export function coerceOutcomeValueToNumber(val: ScalarExprValue): number | null {
	if (val.kind === 'number') return val.value;
	if (val.kind === 'text') return parseFiniteJsonNumber(val.value);
	return null;
}

export function coerceOutcomeValueToInterval(
	val: ScalarExprValue,
	timeZone: string,
): DateInterval | null {
	if (val.kind === 'temporal') return val.interval;
	if (val.kind === 'text') {
		const p = parseTemporalExpr(val.value, {
			allowYearOnly: true,
			allowRelative: false,
			timeZone,
		});
		return p.ok ? p.interval : null;
	}
	if (
		val.kind === 'number' &&
		Number.isSafeInteger(val.value) &&
		val.value >= 1000 &&
		val.value <= 9999
	) {
		const p = parseTemporalExpr(String(val.value), {
			allowYearOnly: true,
			allowRelative: false,
			timeZone,
		});
		return p.ok ? p.interval : null;
	}
	return null;
}

export function evalBinaryScalarPair(
	l: ScalarOutcome,
	op: QueryArithmeticOperator,
	r: ScalarOutcome,
	timeZone: string,
	memo?: Parameters<typeof shiftDateIntervalBySteps>[4],
	referenceTimeMs = 0,
): ScalarOutcome {
	if (l.state === 'host_vacuous' || r.state === 'host_vacuous') {
		return { state: 'host_vacuous' };
	}
	if (l.state === 'query_empty' || r.state === 'query_empty') {
		return { state: 'query_empty' };
	}
	if (l.state === 'invalid' || r.state === 'invalid') {
		return { state: 'invalid' };
	}
	if (l.state === 'vacuous' || r.state === 'vacuous') {
		return { state: 'vacuous' };
	}

	const lv = l.value;
	const rv = r.value;

	if (lv.kind === 'uncertain' || rv.kind === 'uncertain') {
		return evalUncertainBinaryPair(lv, op, rv, timeZone, memo, referenceTimeMs);
	}

	if (op === '%') {
		if (lv.kind === 'duration' || rv.kind === 'duration') {
			return { state: 'invalid' };
		}
	} else if (op === '*') {
		if (lv.kind === 'duration' && rv.kind === 'duration') {
			return { state: 'invalid' };
		}
		if (lv.kind === 'duration') {
			const rn = coerceOutcomeValueToNumber(rv);
			if (rn === null) return { state: 'invalid' };
			const scaled = scaleDurationSpan(lv.span, rn);
			return scaled
				? {
						state: 'value',
						value: { kind: 'duration', span: scaled, raw: `${lv.raw}*${String(rn)}` },
					}
				: { state: 'vacuous' };
		}
		if (rv.kind === 'duration') {
			const ln = coerceOutcomeValueToNumber(lv);
			if (ln === null) return { state: 'invalid' };
			const scaled = scaleDurationSpan(rv.span, ln);
			return scaled
				? {
						state: 'value',
						value: { kind: 'duration', span: scaled, raw: `${String(ln)}*${rv.raw}` },
					}
				: { state: 'vacuous' };
		}
	} else if (op === '/') {
		if (lv.kind === 'duration' && rv.kind === 'duration') {
			const ratio = divideDurationSpans(lv.span, rv.span);
			return ratio !== null
				? { state: 'value', value: { kind: 'number', value: ratio } }
				: { state: 'vacuous' };
		}
		if (lv.kind === 'duration') {
			const rn = coerceOutcomeValueToNumber(rv);
			if (rn === null) return { state: 'invalid' };
			if (rn === 0) return { state: 'vacuous' };
			const scaled = divideDurationByNumber(lv.span, rn);
			return scaled
				? {
						state: 'value',
						value: { kind: 'duration', span: scaled, raw: `${lv.raw}/${String(rn)}` },
					}
				: { state: 'vacuous' };
		}
		if (rv.kind === 'duration') {
			return { state: 'invalid' };
		}
	} else {
		// op === '+' || op === '-'
		if (lv.kind === 'duration' && rv.kind === 'duration') {
			const combined = addOrSubtractDurationSpans(lv.span, rv.span, op === '-' ? -1 : 1);
			return combined
				? {
						state: 'value',
						value: { kind: 'duration', span: combined, raw: `${lv.raw}${op}${rv.raw}` },
					}
				: { state: 'vacuous' };
		}
		if (rv.kind === 'duration') {
			const baseInt = coerceOutcomeValueToInterval(lv, timeZone);
			if (!baseInt) return { state: 'invalid' };
			const steps = durationSpanToShiftSteps(rv.span);
			if (!steps) return { state: 'vacuous' };
			const shifted = shiftDateIntervalBySteps(
				baseInt,
				steps,
				op === '-' ? -1 : 1,
				timeZone,
				memo,
			);
			return shifted
				? {
						state: 'value',
						value: { kind: 'temporal', interval: shifted, raw: shifted.raw },
					}
				: { state: 'vacuous' };
		}
		if (op === '+' && lv.kind === 'duration') {
			const baseInt = coerceOutcomeValueToInterval(rv, timeZone);
			if (!baseInt) return { state: 'invalid' };
			const steps = durationSpanToShiftSteps(lv.span);
			if (!steps) return { state: 'vacuous' };
			const shifted = shiftDateIntervalBySteps(baseInt, steps, 1, timeZone, memo);
			return shifted
				? {
						state: 'value',
						value: { kind: 'temporal', interval: shifted, raw: shifted.raw },
					}
				: { state: 'vacuous' };
		}
		if (op === '-' && lv.kind === 'duration') {
			return { state: 'invalid' };
		}
	}

	const ln = coerceOutcomeValueToNumber(lv);
	const rn = coerceOutcomeValueToNumber(rv);
	if (ln === null || rn === null) {
		if (op === '-') {
			const lInt = coerceOutcomeValueToInterval(lv, timeZone);
			const rInt = coerceOutcomeValueToInterval(rv, timeZone);
			if (lInt !== null && rInt !== null) {
				const span = subtractDateIntervals(lInt, rInt, timeZone, memo);
				return span
					? {
							state: 'value',
							value: {
								kind: 'duration',
								span,
								raw: `${lInt.raw}-${rInt.raw}`,
							},
						}
					: { state: 'vacuous' };
			}
		}
		return { state: 'invalid' };
	}
	if ((op === '/' || op === '%') && rn === 0) {
		return { state: 'vacuous' };
	}
	const res =
		op === '*'
			? ln * rn
			: op === '/'
				? ln / rn
				: op === '%'
					? ln % rn
					: op === '+'
						? ln + rn
						: ln - rn;
	if (!Number.isFinite(res)) {
		return { state: 'vacuous' };
	}
	return { state: 'value', value: { kind: 'number', value: res === 0 ? 0 : res } };
}

export function combineScalarOutcomes(
	left: readonly ScalarOutcome[],
	op: QueryArithmeticOperator,
	right: readonly ScalarOutcome[],
	timeZone: string,
	memo?: Parameters<typeof shiftDateIntervalBySteps>[4],
	referenceTimeMs = 0,
): readonly ScalarOutcome[] {
	if (left.length === 0 || right.length === 0) return [];
	const out: ScalarOutcome[] = [];
	for (let i = 0; i < left.length; i++) {
		for (let j = 0; j < right.length; j++) {
			out.push(
				evalBinaryScalarPair(left[i]!, op, right[j]!, timeZone, memo, referenceTimeMs),
			);
			if (out.length >= MAX_COMBINED_OUTCOMES) return out;
		}
	}
	return out;
}

export function makeTier1Constant(
	outcomes: readonly ScalarOutcome[],
	options?: {
		readonly isExplicitSet?: boolean;
		readonly isCollection?: boolean;
		readonly closedWorldSubject?: boolean;
		readonly isHeterogeneousArrayLiteral?: boolean;
	},
): CompiledScalarExpr {
	let singleNumber: number | null = null;
	let singleInterval: DateInterval | null = null;
	let singleDurationSpan: DurationSpanValue | null = null;
	let singleDurationSteps: readonly DurationStep[] | null = null;
	if (
		!options?.isExplicitSet &&
		!options?.isCollection &&
		outcomes.length === 1 &&
		outcomes[0]!.state === 'value'
	) {
		const v = outcomes[0]!.value;
		if (v.kind === 'number') singleNumber = v.value;
		else if (v.kind === 'temporal') singleInterval = v.interval;
		else if (v.kind === 'duration') {
			singleDurationSpan = v.span;
			singleDurationSteps = durationSpanToShiftSteps(v.span);
		}
	}
	return {
		tier: 1,
		kind: 'constant',
		outcomes,
		singleNumber,
		singleInterval,
		singleDurationSpan,
		singleDurationSteps,
		closedWorldSubject: Boolean(options?.closedWorldSubject),
		...(options?.isExplicitSet ? { isExplicitSet: true } : {}),
		...(options?.isCollection ? { isCollection: true } : {}),
		...(options?.isHeterogeneousArrayLiteral ? { isHeterogeneousArrayLiteral: true } : {}),
	};
}
