import { Temporal } from '@js-temporal/polyfill';
import {
	type DurationGrain,
	type DurationSpanValue,
	finerDurationGrain,
	getInstantCalendarInfo,
	MEAN_MONTH_MS,
	MS_PER_DAY,
	MS_PER_MINUTE,
	MS_PER_SECOND,
} from './duration-algebra';
import {
	type CalendarShiftMemo,
	type DurationStep,
	MAX_SAFE_EPOCH_MS,
	shiftDateIntervalBySteps,
} from './temporal-shift';

export type DurationCompareOp = '==' | '!=' | '<' | '<=' | '>' | '>=';

export function toMeanDurationMs(span: DurationSpanValue): number {
	const v = span.months * MEAN_MONTH_MS + span.days * MS_PER_DAY + span.ms;
	return v === 0 ? 0 : v;
}

export function isZeroDurationSpan(span: DurationSpanValue): boolean {
	return (span.months === 0 && span.days === 0 && span.ms === 0) || toMeanDurationMs(span) === 0;
}

export function durationSpanToShiftSteps(span: DurationSpanValue): readonly DurationStep[] | null {
	if (span.steps !== null) return span.steps;
	const out: DurationStep[] = [];
	if (span.months !== 0) {
		if (!Number.isSafeInteger(span.months)) return null;
		out.push({ amount: span.months, unit: 'mo' });
	}
	if (span.days !== 0) {
		if (!Number.isSafeInteger(span.days)) return null;
		out.push({ amount: span.days, unit: 'd' });
	}
	if (span.ms !== 0) {
		if (!Number.isSafeInteger(span.ms)) return null;
		out.push({ amount: span.ms, unit: 'ms' });
	}
	if (out.length === 0) out.push({ amount: 0, unit: span.grain === 'day' ? 'd' : 'ms' });
	return Object.freeze(out);
}

function refineClockGrainForMs(
	baseGrain: Exclude<DurationGrain, 'day'>,
	ms: number,
): Exclude<DurationGrain, 'day'> {
	if (!Number.isSafeInteger(ms) || ms % MS_PER_SECOND !== 0) return 'ms';
	return baseGrain === 'minute' && ms % MS_PER_MINUTE !== 0 ? 'second' : baseGrain;
}

function makeClockMsSpan(
	totalMs: number,
	baseGrain: Exclude<DurationGrain, 'day'>,
): DurationSpanValue | null {
	if (!Number.isFinite(totalMs) || Math.abs(totalMs) > 4 * MAX_SAFE_EPOCH_MS) return null;
	const normMs = totalMs === 0 ? 0 : totalMs;
	return Object.freeze({
		months: 0,
		days: 0,
		ms: normMs,
		grain: refineClockGrainForMs(baseGrain, normMs),
		steps: Number.isSafeInteger(normMs)
			? Object.freeze([{ amount: normMs, unit: 'ms' as const }])
			: null,
		anchor: null,
	});
}

export function addOrSubtractDurationSpans(
	lhs: DurationSpanValue,
	rhs: DurationSpanValue,
	sign: 1 | -1,
): DurationSpanValue | null {
	const grain = finerDurationGrain(lhs.grain, rhs.grain);
	const months = lhs.months + sign * rhs.months;
	const days = grain === 'day' ? lhs.days + sign * rhs.days : 0;
	const ms =
		grain === 'day'
			? 0
			: lhs.days * MS_PER_DAY + lhs.ms + sign * (rhs.days * MS_PER_DAY + rhs.ms);
	if (
		!Number.isSafeInteger(months) ||
		!Number.isSafeInteger(days) ||
		!Number.isFinite(ms) ||
		Math.abs(ms) > 4 * MAX_SAFE_EPOCH_MS
	) {
		return null;
	}
	let steps: readonly DurationStep[] | null = null;
	if (lhs.steps !== null && rhs.steps !== null) {
		const combined: DurationStep[] = [...lhs.steps];
		let ok = true;
		for (const s of rhs.steps) {
			const amt = sign * s.amount;
			if (!Number.isSafeInteger(amt)) {
				ok = false;
				break;
			}
			combined.push({ amount: amt, unit: s.unit });
		}
		if (ok) steps = Object.freeze(combined);
	}
	return Object.freeze({
		months: months === 0 ? 0 : months,
		days: days === 0 ? 0 : days,
		ms: ms === 0 ? 0 : ms,
		grain,
		steps,
		anchor: null,
	});
}

function buildScaledDurationSpan(
	span: DurationSpanValue,
	applyOp: (val: number) => number,
): DurationSpanValue | null {
	if (span.months !== 0 && span.days === 0 && span.ms === 0 && span.grain === 'day') {
		const nextMonths = applyOp(span.months);
		if (!Number.isFinite(nextMonths)) return null;
		if (Number.isSafeInteger(nextMonths)) {
			const m = nextMonths === 0 ? 0 : nextMonths;
			return Object.freeze({
				months: m,
				days: 0,
				ms: 0,
				grain: 'day',
				steps: Object.freeze([{ amount: m, unit: 'mo' as const }]),
				anchor: null,
			});
		}
		return makeClockMsSpan(applyOp(span.months * MEAN_MONTH_MS), 'minute');
	}
	if (span.months === 0 && span.grain === 'day') {
		const nextDays = applyOp(span.days);
		if (!Number.isFinite(nextDays)) return null;
		if (Number.isSafeInteger(nextDays)) {
			const d = nextDays === 0 ? 0 : nextDays;
			return Object.freeze({
				months: 0,
				days: d,
				ms: 0,
				grain: 'day',
				steps: Object.freeze([{ amount: d, unit: 'd' as const }]),
				anchor: null,
			});
		}
		return makeClockMsSpan(applyOp(span.days * MS_PER_DAY), 'minute');
	}
	if (span.months === 0) {
		return makeClockMsSpan(applyOp(span.ms), span.grain === 'day' ? 'minute' : span.grain);
	}
	const nextMonths = applyOp(span.months);
	const nextDays = applyOp(span.days);
	const nextMs = applyOp(span.ms);
	if (
		Number.isSafeInteger(nextMonths) &&
		Number.isSafeInteger(nextDays) &&
		(span.grain === 'day' ? nextMs === 0 : Number.isFinite(nextMs))
	) {
		return Object.freeze({
			months: nextMonths === 0 ? 0 : nextMonths,
			days: nextDays === 0 ? 0 : nextDays,
			ms: nextMs === 0 ? 0 : nextMs,
			grain: span.grain,
			steps: null,
			anchor: null,
		});
	}
	return makeClockMsSpan(
		applyOp(toMeanDurationMs(span)),
		span.grain === 'day' ? 'minute' : span.grain,
	);
}

export function scaleDurationSpan(
	span: DurationSpanValue,
	factor: number,
): DurationSpanValue | null {
	return Number.isFinite(factor) ? buildScaledDurationSpan(span, (v) => v * factor) : null;
}

export function divideDurationByNumber(
	span: DurationSpanValue,
	divisor: number,
): DurationSpanValue | null {
	return Number.isFinite(divisor) && divisor !== 0
		? buildScaledDurationSpan(span, (v) => v / divisor)
		: null;
}

/** Dimensional unit cancellation `Duration / Duration -\> number | null` (`/ 0d` -\> `null`). */
export function divideDurationSpans(lhs: DurationSpanValue, rhs: DurationSpanValue): number | null {
	if (isZeroDurationSpan(rhs)) return null;
	const lPureVar = lhs.months !== 0 && lhs.days === 0 && lhs.ms === 0;
	const rPureVar = rhs.months !== 0 && rhs.days === 0 && rhs.ms === 0;
	if (lPureVar && rPureVar) {
		const q = lhs.months / rhs.months;
		return Number.isFinite(q) ? (q === 0 ? 0 : q) : null;
	}
	if (lhs.anchor !== null && rPureVar) {
		try {
			const { startInterval, endInterval, timeZone } = lhs.anchor;
			const useYears = rhs.months % 12 === 0;
			const unit = useYears ? 'years' : 'months';
			const denom = useYears ? rhs.months / 12 : rhs.months;
			const sZdt = Temporal.Instant.fromEpochMilliseconds(
				startInterval.start,
			).toZonedDateTimeISO(timeZone);
			const eZdt = Temporal.Instant.fromEpochMilliseconds(
				endInterval.start,
			).toZonedDateTimeISO(timeZone);
			const totalUnits =
				lhs.grain === 'day'
					? sZdt
							.toPlainDate()
							.until(eZdt.toPlainDate(), { largestUnit: unit })
							.total({ unit, relativeTo: sZdt.toPlainDate() })
					: sZdt.until(eZdt, { largestUnit: unit }).total({ unit, relativeTo: sZdt });
			const q = totalUnits / denom;
			return Number.isFinite(q) ? (q === 0 ? 0 : q) : null;
		} catch {
			return null;
		}
	}
	if (lhs.months === 0 && lhs.grain === 'day' && rhs.months === 0 && rhs.grain === 'day') {
		const q = lhs.days / rhs.days;
		return Number.isFinite(q) ? (q === 0 ? 0 : q) : null;
	}
	const denomMs = toMeanDurationMs(rhs);
	if (denomMs === 0) return null;
	const q = toMeanDurationMs(lhs) / denomMs;
	return Number.isFinite(q) ? (q === 0 ? 0 : q) : null;
}

function cmpNum(a: number, op: DurationCompareOp, b: number): boolean {
	if (op === '==') return a === b;
	if (op === '!=') return a !== b;
	if (op === '<') return a < b;
	if (op === '<=') return a <= b;
	return op === '>' ? a > b : a >= b;
}

function flipDurOp(op: DurationCompareOp): DurationCompareOp {
	if (op === '<') return '>';
	if (op === '<=') return '>=';
	if (op === '>') return '<';
	return op === '>=' ? '<=' : op;
}

/** Compares two `DurationSpanValue`s, shifting `[B, A]` anchors when compared against `{y, q, mo}` steps. */
export function compareDurationSpans(
	lhs: DurationSpanValue,
	op: DurationCompareOp,
	rhs: DurationSpanValue,
	memo?: CalendarShiftMemo,
): boolean | null {
	if (lhs.anchor !== null && rhs.months !== 0) {
		const steps = durationSpanToShiftSteps(rhs);
		if (steps !== null) {
			const { startInterval, endInterval, timeZone } = lhs.anchor;
			const shifted = shiftDateIntervalBySteps(startInterval, steps, 1, timeZone, memo);
			if (!shifted) return null;
			if (lhs.grain === 'day' && rhs.grain === 'day') {
				const endDay = getInstantCalendarInfo(endInterval.start, timeZone, memo).epochDay;
				const shiftDay = getInstantCalendarInfo(shifted.start, timeZone, memo).epochDay;
				return cmpNum(endDay, op, shiftDay);
			}
			return cmpNum(endInterval.start, op, shifted.start);
		}
	}
	if (rhs.anchor !== null && lhs.months !== 0) {
		return compareDurationSpans(rhs, flipDurOp(op), lhs, memo);
	}
	if (
		lhs.months !== 0 &&
		lhs.days === 0 &&
		lhs.ms === 0 &&
		rhs.months !== 0 &&
		rhs.days === 0 &&
		rhs.ms === 0
	) {
		return cmpNum(lhs.months, op, rhs.months);
	}
	if (lhs.months === 0 && lhs.grain === 'day' && rhs.months === 0 && rhs.grain === 'day') {
		return cmpNum(lhs.days, op, rhs.days);
	}
	return cmpNum(toMeanDurationMs(lhs), op, toMeanDurationMs(rhs));
}
