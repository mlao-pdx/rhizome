import { Temporal } from '@js-temporal/polyfill';
import {
	type CalendarShiftMemo,
	type DurationStep,
	type DurationUnit,
	isValidIntervalBounds,
	MAX_SAFE_EPOCH_MS,
	wallClockToUtcMs,
} from './temporal-shift';
import type { DateInterval } from './types';

/** Precision grain of a resolved duration span. */
export type DurationGrain = 'day' | 'minute' | 'second' | 'ms';

export const MS_PER_SECOND = 1_000;
export const MS_PER_MINUTE = 60_000;
export const MS_PER_HOUR = 3_600_000;
export const MS_PER_DAY = 86_400_000;
export const MS_PER_WEEK = 604_800_000;
export const DAYS_PER_YEAR_MEAN = 365.2425;
export const DAYS_PER_QUARTER_MEAN = 91.310625;
/** Exact integer milliseconds for one proleptic Gregorian mean month (`30.436875 * 86_400_000`). */
export const MEAN_MONTH_MS = 2_629_746_000;

const DURATION_GRAIN_RANK: Readonly<Record<DurationGrain, number>> = Object.freeze({
	day: 0,
	minute: 1,
	second: 2,
	ms: 3,
});

const RANGE_RAW_MS_RE = /(?:\.\d+|[+-]\d+ms\b)/i;
const RANGE_RAW_SEC_RE = /(?::\d{2}:\d{2}|[+-]\d+s\b)/i;
const RANGE_RAW_MIN_RE = /(?:[T ]\d{2}:\d{2}|[+-]\d+(?:h|min|m)\b)/i;

/** Anchor endpoints `[startInterval, endInterval]` retained by a direct `A - B` subtraction. */
export interface DurationAnchor {
	readonly startInterval: DateInterval;
	readonly endInterval: DateInterval;
	readonly timeZone: string;
}

/**
 * Shared duration value across Query (`ScalarExprValue`) and Template (`DurationDrop`).
 * Total span equals `months * 1mo + days * 1d + ms * 1ms`.
 */
export interface DurationSpanValue {
	readonly months: number;
	readonly days: number;
	readonly ms: number;
	readonly grain: DurationGrain;
	readonly steps: readonly DurationStep[] | null;
	readonly anchor: DurationAnchor | null;
}

export interface CachedInstantInfo {
	readonly year: number;
	readonly month: number;
	readonly day: number;
	readonly epochDay: number;
	readonly subDayGrain: 'minute' | 'second' | 'ms' | null;
}

const instantInfoByMemo = new WeakMap<CalendarShiftMemo, Map<number, CachedInstantInfo>>();

/** Howard Hinnant's `days_from_civil` algorithm (`1970-01-01` -\> `0`). */
export function epochDaysFromCivil(year: number, month: number, day: number): number {
	const y = month <= 2 ? year - 1 : year;
	const era = Math.floor(y / 400);
	const yoe = y - era * 400;
	const mp = month > 2 ? month - 3 : month + 9;
	const doy = Math.floor((153 * mp + 2) / 5) + day - 1;
	const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
	return era * 146_097 + doe - 719_468;
}

/** Howard Hinnant's `civil_from_days` algorithm (`0` -\> `1970-01-01`). */
export function civilFromEpochDays(days: number): {
	readonly year: number;
	readonly month: number;
	readonly day: number;
} {
	const z = days + 719_468;
	const era = Math.floor(z / 146_097);
	const doe = z - era * 146_097;
	const yoe = Math.floor(
		(doe - Math.floor(doe / 1_460) + Math.floor(doe / 36_524) - Math.floor(doe / 146_096)) /
			365,
	);
	const y = yoe + era * 400;
	const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
	const mp = Math.floor((5 * doy + 2) / 153);
	const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
	const month = mp < 10 ? mp + 3 : mp - 9;
	const year = y + (month <= 2 ? 1 : 0);
	return { year, month, day };
}

export function finerDurationGrain(a: DurationGrain, b: DurationGrain): DurationGrain {
	return DURATION_GRAIN_RANK[a] >= DURATION_GRAIN_RANK[b] ? a : b;
}

export function getInstantCalendarInfo(
	epochMs: number,
	timeZone: string,
	memo?: CalendarShiftMemo,
): CachedInstantInfo {
	if (timeZone === 'UTC') {
		const epochDay = Math.floor(epochMs / MS_PER_DAY);
		const remMs = epochMs - epochDay * MS_PER_DAY;
		const subDayGrain: 'minute' | 'second' | 'ms' | null =
			remMs === 0
				? null
				: remMs % MS_PER_SECOND !== 0
					? 'ms'
					: remMs % MS_PER_MINUTE !== 0
						? 'second'
						: 'minute';
		return { ...civilFromEpochDays(epochDay), epochDay, subDayGrain };
	}
	let cache: Map<number, CachedInstantInfo> | undefined;
	if (memo !== undefined && memo.timeZone === timeZone) {
		cache = instantInfoByMemo.get(memo);
		if (!cache) {
			cache = new Map<number, CachedInstantInfo>();
			instantInfoByMemo.set(memo, cache);
		}
		const hit = cache.get(epochMs);
		if (hit !== undefined) return hit;
	}
	const zdt = Temporal.Instant.fromEpochMilliseconds(epochMs).toZonedDateTimeISO(timeZone);
	const subDayGrain: 'minute' | 'second' | 'ms' | null =
		zdt.millisecond !== 0
			? 'ms'
			: zdt.second !== 0
				? 'second'
				: zdt.hour !== 0 || zdt.minute !== 0
					? 'minute'
					: null;
	const info: CachedInstantInfo = {
		year: zdt.year,
		month: zdt.month,
		day: zdt.day,
		epochDay: epochDaysFromCivil(zdt.year, zdt.month, zdt.day),
		subDayGrain,
	};
	cache?.set(epochMs, info);
	return info;
}

/** Detects sub-day clock precision (`'minute' | 'second' | 'ms'`) or `null` for calendar intervals. */
export function detectIntervalClockGrain(
	interval: DateInterval,
	timeZone: string,
	memo?: CalendarShiftMemo,
): 'minute' | 'second' | 'ms' | null {
	if (interval.grain === 'minute' || interval.grain === 'second' || interval.grain === 'ms') {
		return interval.grain;
	}
	if (interval.grain !== 'range') return null;
	const startInfo = getInstantCalendarInfo(interval.start, timeZone, memo);
	if (startInfo.subDayGrain !== null) return startInfo.subDayGrain;
	const raw = interval.raw;
	if (RANGE_RAW_MS_RE.test(raw)) return 'ms';
	if (RANGE_RAW_SEC_RE.test(raw)) return 'second';
	if (RANGE_RAW_MIN_RE.test(raw)) return 'minute';
	return null;
}

function pushDownIntervalForAnchor(
	interval: DateInterval,
	grain: DurationGrain,
	info: CachedInstantInfo,
	timeZone: string,
): DateInterval {
	if (grain === 'day') {
		if (interval.grain === 'day') return interval;
		const nextCivil = civilFromEpochDays(info.epochDay + 1);
		const start = wallClockToUtcMs(info.year, info.month, info.day, 0, 0, 0, 0, timeZone);
		const end = wallClockToUtcMs(
			nextCivil.year,
			nextCivil.month,
			nextCivil.day,
			0,
			0,
			0,
			0,
			timeZone,
		);
		return Object.freeze({ start, end, grain: 'day', raw: interval.raw });
	}
	const width = grain === 'ms' ? 1 : grain === 'second' ? MS_PER_SECOND : MS_PER_MINUTE;
	return Object.freeze({
		start: interval.start,
		end: interval.start + width,
		grain,
		raw: interval.raw,
	});
}

export function durationSpanFromSteps(steps: readonly DurationStep[]): DurationSpanValue | null {
	if (steps.length === 0) return null;
	let months = 0;
	let days = 0;
	let ms = 0;
	let grain: DurationGrain = 'day';
	for (let i = 0; i < steps.length; i++) {
		const { amount, unit } = steps[i]!;
		if (!Number.isSafeInteger(amount)) return null;
		if (unit === 'y') months += amount * 12;
		else if (unit === 'q') months += amount * 3;
		else if (unit === 'mo') months += amount;
		else if (unit === 'w') days += amount * 7;
		else if (unit === 'd') days += amount;
		else if (unit === 'h') {
			ms += amount * MS_PER_HOUR;
			grain = finerDurationGrain(grain, 'minute');
		} else if (unit === 'min') {
			ms += amount * MS_PER_MINUTE;
			grain = finerDurationGrain(grain, 'minute');
		} else if (unit === 's') {
			ms += amount * MS_PER_SECOND;
			grain = finerDurationGrain(grain, 'second');
		} else {
			ms += amount;
			grain = 'ms';
		}
	}
	if (grain !== 'day') {
		ms += days * MS_PER_DAY;
		days = 0;
	}
	if (!Number.isSafeInteger(months) || !Number.isSafeInteger(days) || !Number.isFinite(ms)) {
		return null;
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

export function durationSpanFromStep(amount: number, unit: DurationUnit): DurationSpanValue | null {
	return durationSpanFromSteps(Object.freeze([{ amount, unit }]));
}

/** Grain-resolving `lhs - rhs` across two `DateInterval`s in `timeZone`. */
export function subtractDateIntervals(
	lhs: DateInterval,
	rhs: DateInterval,
	timeZone: string,
	memo?: CalendarShiftMemo,
): DurationSpanValue | null {
	if (!isValidIntervalBounds(lhs.start, lhs.end) || !isValidIntervalBounds(rhs.start, rhs.end)) {
		return null;
	}
	const lClock = detectIntervalClockGrain(lhs, timeZone, memo);
	const rClock = detectIntervalClockGrain(rhs, timeZone, memo);
	const lInfo = getInstantCalendarInfo(lhs.start, timeZone, memo);
	const rInfo = getInstantCalendarInfo(rhs.start, timeZone, memo);

	if (lClock === null && rClock === null) {
		const days = lInfo.epochDay - rInfo.epochDay;
		const normDays = days === 0 ? 0 : days;
		const endInterval = pushDownIntervalForAnchor(lhs, 'day', lInfo, timeZone);
		const startInterval = pushDownIntervalForAnchor(rhs, 'day', rInfo, timeZone);
		return Object.freeze({
			months: 0,
			days: normDays,
			ms: 0,
			grain: 'day',
			steps: Object.freeze([{ amount: normDays, unit: 'd' as const }]),
			anchor: Object.freeze({ startInterval, endInterval, timeZone }),
		});
	}

	const grain: DurationGrain = finerDurationGrain(lClock ?? 'day', rClock ?? 'day');
	const deltaMs = lhs.start - rhs.start;
	if (!Number.isSafeInteger(deltaMs) || Math.abs(deltaMs) > 2 * MAX_SAFE_EPOCH_MS) return null;
	const normMs = deltaMs === 0 ? 0 : deltaMs;
	const endInterval = pushDownIntervalForAnchor(lhs, grain, lInfo, timeZone);
	const startInterval = pushDownIntervalForAnchor(rhs, grain, rInfo, timeZone);
	return Object.freeze({
		months: 0,
		days: 0,
		ms: normMs,
		grain,
		steps: Object.freeze([{ amount: normMs, unit: 'ms' as const }]),
		anchor: Object.freeze({ startInterval, endInterval, timeZone }),
	});
}

export * from './duration-ops';
