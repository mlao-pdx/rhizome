import { Temporal } from '@js-temporal/polyfill';
import type { DateGrain, DateInterval } from './types';

export const MAX_SAFE_EPOCH_MS = 8_640_000_000_000_000;

/** Canonical 9 duration units shared across Query and Template (`'m'` normalizes to `'min'`). */
export type DurationUnit = 'y' | 'q' | 'mo' | 'w' | 'd' | 'h' | 'min' | 's' | 'ms';

export interface DurationStep {
	readonly amount: number;
	readonly unit: DurationUnit;
}

export interface ParsedDurationLiteral {
	readonly amount: number;
	readonly unit: DurationUnit;
	readonly raw: string;
}

export type ShiftDateFailureReason = 'OUT_OF_RANGE' | 'SKIPPED_DATE' | 'INVALID_FORMAT';

export type ShiftDateResult =
	| { readonly ok: true; readonly interval: DateInterval }
	| { readonly ok: false; readonly reason: ShiftDateFailureReason };

const DURATION_LITERAL_RE = /^([+-]?\d+)(ms|min|mo|y|q|w|d|h|m|s)$/i;
const CLOCK_UNIT_MS: Readonly<Record<'h' | 'min' | 's' | 'ms', number>> = Object.freeze({
	h: 3_600_000,
	min: 60_000,
	s: 1_000,
	ms: 1,
});

export function wallClockToUtcMs(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	second: number,
	ms: number,
	timeZone: string,
): number {
	if (timeZone === 'UTC' && year >= 100 && year <= 9_999) {
		return Date.UTC(year, month - 1, day, hour, minute, second, ms);
	}
	const pdt = new Temporal.PlainDateTime(year, month, day, hour, minute, second, ms);
	return pdt.toZonedDateTime(timeZone, { disambiguation: 'compatible' }).epochMilliseconds;
}

export function normalizeDurationUnit(rawUnit: string): DurationUnit | null {
	const lower = rawUnit.toLowerCase();
	if (lower === 'm') return 'min';
	switch (lower) {
		case 'y':
		case 'q':
		case 'mo':
		case 'w':
		case 'd':
		case 'h':
		case 'min':
		case 's':
		case 'ms':
			return lower;
		default:
			return null;
	}
}

export function isClockDurationUnit(unit: DurationUnit): unit is 'h' | 'min' | 's' | 'ms' {
	return unit === 'h' || unit === 'min' || unit === 's' || unit === 'ms';
}

export function parseDurationLiteral(raw: string): ParsedDurationLiteral | null {
	const trimmed = raw.trim();
	const m = DURATION_LITERAL_RE.exec(trimmed);
	if (!m) return null;
	const amount = Number(m[1]);
	if (!Number.isSafeInteger(amount)) return null;
	const unit = normalizeDurationUnit(m[2]!);
	return unit ? { amount, unit, raw: trimmed } : null;
}

export function isValidIntervalBounds(start: number, end: number): boolean {
	return (
		Number.isSafeInteger(start) &&
		Number.isSafeInteger(end) &&
		start >= -MAX_SAFE_EPOCH_MS &&
		start <= MAX_SAFE_EPOCH_MS &&
		end > start &&
		end <= MAX_SAFE_EPOCH_MS + 1
	);
}

/** Pass-scoped memoization cache for calendar-unit `shiftDateInterval` calls in `timeZone`. */
export class CalendarShiftMemo {
	public readonly timeZone: string;
	private readonly map = new Map<string, ShiftDateResult>();

	public constructor(timeZone: string) {
		this.timeZone = timeZone;
	}
	public get(key: string): ShiftDateResult | undefined {
		return this.map.get(key);
	}
	public set(key: string, value: ShiftDateResult): void {
		this.map.set(key, value);
	}
	public get size(): number {
		return this.map.size;
	}
}

function buildCalendarSpec(
	amount: number,
	unit: Exclude<DurationUnit, 'h' | 'min' | 's' | 'ms'>,
): Temporal.DurationLike {
	if (unit === 'y') return { years: amount };
	if (unit === 'q') return { months: amount * 3 };
	if (unit === 'mo') return { months: amount };
	if (unit === 'w') return { weeks: amount };
	return { days: amount };
}

function computeCalendarShift(
	interval: DateInterval,
	amount: number,
	unit: Exclude<DurationUnit, 'h' | 'min' | 's' | 'ms'>,
	timeZone: string,
	defaultRaw: string,
): ShiftDateResult {
	try {
		const startZdt = Temporal.Instant.fromEpochMilliseconds(interval.start).toZonedDateTimeISO(
			timeZone,
		);
		const spec = buildCalendarSpec(amount, unit);
		let start: number;
		let end: number;
		let outGrain: DateGrain;

		if (interval.grain === 'day') {
			const pd = startZdt.toPlainDate().add(spec);
			const nextPd = pd.add({ days: 1 });
			start = wallClockToUtcMs(pd.year, pd.month, pd.day, 0, 0, 0, 0, timeZone);
			end = wallClockToUtcMs(nextPd.year, nextPd.month, nextPd.day, 0, 0, 0, 0, timeZone);
			outGrain = 'day';
		} else if (interval.grain === 'week' && (unit === 'w' || unit === 'd')) {
			const pd = startZdt.toPlainDate().add(spec);
			const nextPd = pd.add({ days: 7 });
			start = wallClockToUtcMs(pd.year, pd.month, pd.day, 0, 0, 0, 0, timeZone);
			end = wallClockToUtcMs(nextPd.year, nextPd.month, nextPd.day, 0, 0, 0, 0, timeZone);
			outGrain = pd.dayOfWeek === 1 ? 'week' : 'range';
		} else if (interval.grain === 'month' && (unit === 'y' || unit === 'q' || unit === 'mo')) {
			const pd = startZdt.toPlainDate().with({ day: 1 }).add(spec);
			const nextPd = pd.add({ months: 1 });
			start = wallClockToUtcMs(pd.year, pd.month, 1, 0, 0, 0, 0, timeZone);
			end = wallClockToUtcMs(nextPd.year, nextPd.month, 1, 0, 0, 0, 0, timeZone);
			outGrain = 'month';
		} else if (
			interval.grain === 'quarter' &&
			(unit === 'y' || unit === 'q' || unit === 'mo')
		) {
			const pd = startZdt.toPlainDate().with({ day: 1 }).add(spec);
			const nextPd = pd.add({ months: 3 });
			start = wallClockToUtcMs(pd.year, pd.month, 1, 0, 0, 0, 0, timeZone);
			end = wallClockToUtcMs(nextPd.year, nextPd.month, 1, 0, 0, 0, 0, timeZone);
			outGrain = (pd.month - 1) % 3 === 0 ? 'quarter' : 'range';
		} else if (interval.grain === 'year' && (unit === 'y' || unit === 'q' || unit === 'mo')) {
			const pd = Temporal.PlainDate.from({ year: startZdt.year, month: 1, day: 1 }).add(spec);
			const nextPd = pd.add({ years: 1 });
			start = wallClockToUtcMs(pd.year, pd.month, 1, 0, 0, 0, 0, timeZone);
			end = wallClockToUtcMs(nextPd.year, nextPd.month, 1, 0, 0, 0, 0, timeZone);
			outGrain = pd.month === 1 ? 'year' : 'range';
		} else if (
			interval.grain === 'minute' ||
			interval.grain === 'second' ||
			interval.grain === 'ms'
		) {
			start = startZdt.add(spec).epochMilliseconds;
			const width =
				interval.grain === 'ms' ? 1 : interval.grain === 'second' ? 1_000 : 60_000;
			end = start + width;
			outGrain = interval.grain;
		} else {
			const endZdt = Temporal.Instant.fromEpochMilliseconds(interval.end).toZonedDateTimeISO(
				timeZone,
			);
			start = startZdt.add(spec).epochMilliseconds;
			end = endZdt.add(spec).epochMilliseconds;
			outGrain = 'range';
		}

		if (
			!Number.isSafeInteger(start) ||
			!Number.isSafeInteger(end) ||
			start < -MAX_SAFE_EPOCH_MS ||
			start > MAX_SAFE_EPOCH_MS ||
			end < -MAX_SAFE_EPOCH_MS ||
			end > MAX_SAFE_EPOCH_MS + 1
		) {
			return { ok: false, reason: 'OUT_OF_RANGE' };
		}
		if (start >= end) return { ok: false, reason: 'SKIPPED_DATE' };
		return {
			ok: true,
			interval: Object.freeze({ start, end, grain: outGrain, raw: defaultRaw }),
		};
	} catch (err) {
		return { ok: false, reason: err instanceof RangeError ? 'OUT_OF_RANGE' : 'INVALID_FORMAT' };
	}
}

function formatShiftedIntervalRaw(
	interval: DateInterval,
	amount: number,
	unit: DurationUnit,
	rawOverride?: string,
): string {
	return rawOverride ?? `${interval.raw}${amount >= 0 ? '+' : ''}${String(amount)}${unit}`;
}

export function shiftDateIntervalDetailed(
	interval: DateInterval,
	amount: number,
	unit: DurationUnit,
	timeZone: string,
	memo?: CalendarShiftMemo,
	rawOverride?: string,
): ShiftDateResult {
	if (!Number.isSafeInteger(amount)) return { ok: false, reason: 'OUT_OF_RANGE' };

	if (isClockDurationUnit(unit)) {
		const deltaMs = amount * CLOCK_UNIT_MS[unit];
		if (!Number.isSafeInteger(deltaMs)) return { ok: false, reason: 'OUT_OF_RANGE' };
		const start = interval.start + deltaMs;
		const end = interval.end + deltaMs;
		if (!isValidIntervalBounds(start, end)) return { ok: false, reason: 'OUT_OF_RANGE' };
		let outGrain: DateGrain = interval.grain;
		if (deltaMs !== 0) {
			if (
				interval.grain === 'year' ||
				interval.grain === 'quarter' ||
				interval.grain === 'month' ||
				interval.grain === 'week' ||
				interval.grain === 'day'
			) {
				outGrain = 'range';
			} else if (unit === 'ms') {
				outGrain = 'ms';
			} else if (unit === 's' && interval.grain === 'minute') {
				outGrain = 'second';
			}
		}
		return {
			ok: true,
			interval: Object.freeze({
				start,
				end,
				grain: outGrain,
				raw: formatShiftedIntervalRaw(interval, amount, unit, rawOverride),
			}),
		};
	}

	const canUseMemo = memo !== undefined && memo.timeZone === timeZone;
	const memoKey = canUseMemo
		? `${String(interval.start)}:${String(interval.end)}:${interval.grain}:${unit}:${String(amount)}`
		: '';
	if (canUseMemo) {
		const hit = memo.get(memoKey);
		if (hit !== undefined) {
			if (!hit.ok || rawOverride === undefined || hit.interval.raw === rawOverride)
				return hit;
			return { ok: true, interval: Object.freeze({ ...hit.interval, raw: rawOverride }) };
		}
	}
	const computed = computeCalendarShift(
		interval,
		amount,
		unit,
		timeZone,
		formatShiftedIntervalRaw(interval, amount, unit, rawOverride),
	);
	if (canUseMemo) memo.set(memoKey, computed);
	return computed;
}

export function shiftDateInterval(
	interval: DateInterval,
	amount: number,
	unit: DurationUnit,
	timeZone: string,
	memo?: CalendarShiftMemo,
	rawOverride?: string,
): DateInterval | null {
	const res = shiftDateIntervalDetailed(interval, amount, unit, timeZone, memo, rawOverride);
	return res.ok ? res.interval : null;
}

export function shiftDateIntervalBySteps(
	interval: DateInterval,
	steps: readonly DurationStep[],
	sign: 1 | -1,
	timeZone: string,
	memo?: CalendarShiftMemo,
): DateInterval | null {
	let current: DateInterval | null = interval;
	for (let i = 0; i < steps.length; i++) {
		const signedAmount = sign * steps[i]!.amount;
		if (!Number.isSafeInteger(signedAmount)) return null;
		current = shiftDateInterval(current, signedAmount, steps[i]!.unit, timeZone, memo);
		if (current === null) return null;
	}
	return current;
}
