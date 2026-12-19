import {
	type CachedInstantInfo,
	civilFromEpochDays,
	compareDurationSpans,
	divideDurationSpans,
	type DurationCompareOp,
	type DurationGrain,
	type DurationSpanValue,
	getInstantCalendarInfo,
	MEAN_MONTH_MS,
	MS_PER_DAY,
	MS_PER_MINUTE,
	MS_PER_SECOND,
} from './duration-algebra';
import type { DurReg } from './scalar-expr-scratch';
import {
	type CalendarShiftMemo,
	shiftDateIntervalBySteps,
	wallClockToUtcMs,
} from './temporal-shift';
import type { DateInterval } from './types';

const pushedDownDayMemo = new WeakMap<CalendarShiftMemo, Map<number, DateInterval>>();
const anchorRatioMemo = new WeakMap<CalendarShiftMemo, Map<string, number | null>>();

export function getPushedDownAnchor(
	interval: DateInterval,
	grain: DurationGrain,
	info: CachedInstantInfo,
	timeZone: string,
	memo?: CalendarShiftMemo,
): DateInterval {
	if (grain === 'day') {
		if (interval.grain === 'day') return interval;
		let cache: Map<number, DateInterval> | undefined;
		if (memo !== undefined && memo.timeZone === timeZone) {
			cache = pushedDownDayMemo.get(memo);
			if (!cache) {
				cache = new Map<number, DateInterval>();
				pushedDownDayMemo.set(memo, cache);
			}
			const hit = cache.get(interval.start);
			if (hit !== undefined) return hit;
		}
		const nc = civilFromEpochDays(info.epochDay + 1);
		const start = wallClockToUtcMs(info.year, info.month, info.day, 0, 0, 0, 0, timeZone);
		const end = wallClockToUtcMs(nc.year, nc.month, nc.day, 0, 0, 0, 0, timeZone);
		const created = Object.freeze({ start, end, grain: 'day' as const, raw: interval.raw });
		cache?.set(interval.start, created);
		return created;
	}
	if (interval.grain === grain) return interval;
	const width = grain === 'ms' ? 1 : grain === 'second' ? MS_PER_SECOND : MS_PER_MINUTE;
	return Object.freeze({ start: interval.start, end: interval.start + width, grain, raw: '' });
}

export function durRegToSpan(r: DurReg): DurationSpanValue {
	return {
		months: r.months,
		days: r.days,
		ms: r.ms,
		grain: r.grain,
		steps: r.steps,
		anchor: r.hasAnchor
			? { startInterval: r.anchorStart!, endInterval: r.anchorEnd!, timeZone: r.anchorTz }
			: null,
	};
}

function fastCmpNum(a: number, op: DurationCompareOp, b: number): boolean {
	if (op === '==') return a === b;
	if (op === '!=') return a !== b;
	if (op === '<') return a < b;
	if (op === '<=') return a <= b;
	return op === '>' ? a > b : a >= b;
}

export function compareFastDurRegs(
	l: DurReg,
	op: DurationCompareOp,
	r: DurReg,
	memo?: CalendarShiftMemo,
): boolean | null {
	if (l.months === 0 && r.months === 0) {
		if (l.grain === 'day' && r.grain === 'day') return fastCmpNum(l.days, op, r.days);
		return fastCmpNum(l.days * MS_PER_DAY + l.ms, op, r.days * MS_PER_DAY + r.ms);
	}
	if (l.hasAnchor && r.months !== 0 && r.steps !== null) {
		const shifted = shiftDateIntervalBySteps(l.anchorStart!, r.steps, 1, l.anchorTz, memo);
		if (!shifted) return null;
		if (l.grain === 'day' && r.grain === 'day') {
			const eDay = getInstantCalendarInfo(l.anchorEnd!.start, l.anchorTz, memo).epochDay;
			const sDay = getInstantCalendarInfo(shifted.start, l.anchorTz, memo).epochDay;
			return fastCmpNum(eDay, op, sDay);
		}
		return fastCmpNum(l.anchorEnd!.start, op, shifted.start);
	}
	return compareDurationSpans(durRegToSpan(l), op, durRegToSpan(r), memo);
}

export function divideFastDurRegs(l: DurReg, r: DurReg, memo?: CalendarShiftMemo): number | null {
	if (l.months === 0 && r.months === 0) {
		const num = l.grain === 'day' && r.grain === 'day' ? l.days : l.days * MS_PER_DAY + l.ms;
		const den = l.grain === 'day' && r.grain === 'day' ? r.days : r.days * MS_PER_DAY + r.ms;
		if (den === 0) return null;
		const q = num / den;
		return Number.isFinite(q) ? (q === 0 ? 0 : q) : null;
	}
	if (l.hasAnchor && r.months !== 0 && r.days === 0 && r.ms === 0) {
		let cache: Map<string, number | null> | undefined;
		const key = `${String(l.anchorStart!.start)}:${String(l.anchorEnd!.start)}:${l.grain}:${String(r.months)}`;
		if (memo !== undefined && memo.timeZone === l.anchorTz) {
			cache = anchorRatioMemo.get(memo);
			if (!cache) {
				cache = new Map<string, number | null>();
				anchorRatioMemo.set(memo, cache);
			}
			if (cache.has(key)) return cache.get(key)!;
		}
		const computed = divideDurationSpans(durRegToSpan(l), durRegToSpan(r));
		cache?.set(key, computed);
		return computed;
	}
	const rMean = r.months * MEAN_MONTH_MS + r.days * MS_PER_DAY + r.ms;
	if (rMean === 0) return null;
	const q = (l.months * MEAN_MONTH_MS + l.days * MS_PER_DAY + l.ms) / rMean;
	return Number.isFinite(q) ? (q === 0 ? 0 : q) : null;
}
