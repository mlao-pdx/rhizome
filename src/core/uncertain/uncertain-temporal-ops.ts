import { Temporal } from '@js-temporal/polyfill';
import {
	detectIntervalClockGrain,
	type DurationSpanValue,
	durationSpanToShiftSteps,
	getInstantCalendarInfo,
	MS_PER_DAY,
	MS_PER_MINUTE,
	MS_PER_SECOND,
	toMeanDurationMs,
} from '../search/duration-algebra';
import {
	type CalendarShiftMemo,
	MAX_SAFE_EPOCH_MS,
	shiftDateIntervalBySteps,
	wallClockToUtcMs,
} from '../search/temporal-shift';
import type { DateInterval } from '../search/types';
import { formatEpochMsAtGrain, type DisplayGrain } from '../templates/temporal-drop';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import { UncertainDuration } from './uncertain-continuous-drops';
import { UncertainTemporalInterval } from './uncertain-interval-drops';
import { mergeUncertainLeafSources } from './uncertain-provenance';
import type { UncertainTemporalGrain } from './uncertain-spec';

export function snapTemporalInstantToInterval(
	epochMs: number,
	grain: UncertainTemporalGrain,
	timeZone: string,
): DateInterval {
	const roundedMs = Math.round(epochMs);
	if (grain === 'day') {
		const zdt = Temporal.Instant.fromEpochMilliseconds(roundedMs).toZonedDateTimeISO(timeZone);
		const pd = zdt.toPlainDate();
		const nextPd = pd.add({ days: 1 });
		const start = wallClockToUtcMs(pd.year, pd.month, pd.day, 0, 0, 0, 0, timeZone);
		const end = wallClockToUtcMs(nextPd.year, nextPd.month, nextPd.day, 0, 0, 0, 0, timeZone);
		return Object.freeze({
			start,
			end,
			grain: 'day',
			raw: formatEpochMsAtGrain(start, 'day', timeZone),
		});
	}
	const width = grain === 'ms' ? 1 : grain === 'second' ? MS_PER_SECOND : MS_PER_MINUTE;
	const snapped = width === 1 ? roundedMs : Math.round(roundedMs / width) * width;
	return Object.freeze({
		start: snapped,
		end: snapped + width,
		grain,
		raw: formatEpochMsAtGrain(snapped, grain as DisplayGrain, timeZone),
	});
}

export function finerTemporalGrain(
	a: UncertainTemporalGrain,
	b: UncertainTemporalGrain,
): UncertainTemporalGrain {
	const rank: Record<UncertainTemporalGrain, number> = { day: 0, minute: 1, second: 2, ms: 3 };
	return rank[a] >= rank[b] ? a : b;
}

export function inferDateIntervalTemporalGrain(
	interval: DateInterval,
	timeZone: string,
	memo?: CalendarShiftMemo,
): UncertainTemporalGrain {
	const clock = detectIntervalClockGrain(interval, timeZone, memo);
	return clock ?? 'day';
}

/**
 * Lifted `Temporal ± Duration -> UncertainTemporalInterval` (`sign = 1 | -1`).
 */
export function shiftUncertainTemporal(
	temporal: DateInterval | UncertainTemporalInterval,
	duration: DurationSpanValue | UncertainDuration,
	sign: 1 | -1,
	options: {
		readonly timeZone: string;
		readonly referenceTimeMs?: number;
		readonly language?: string;
		readonly memo?: CalendarShiftMemo;
	},
): UncertainTemporalInterval | null {
	const tIsUnc = temporal instanceof UncertainTemporalInterval;
	const dIsUnc = duration instanceof UncertainDuration;
	const tz = tIsUnc ? temporal.timeZone : options.timeZone;
	const refMs = tIsUnc ? temporal.referenceTimeMs : (options.referenceTimeMs ?? 0);
	const lang = tIsUnc
		? temporal.language
		: dIsUnc
			? duration.language
			: (options.language ?? 'en');
	const tGrain: UncertainTemporalGrain = tIsUnc
		? temporal.grain
		: inferDateIntervalTemporalGrain(temporal, tz, options.memo);
	const mergedSources = mergeUncertainLeafSources(
		tIsUnc ? temporal.sources : Object.freeze([]),
		dIsUnc ? duration.sources : Object.freeze([]),
	);

	if (!dIsUnc && tIsUnc && duration.months !== 0) {
		const steps = durationSpanToShiftSteps(duration);
		if (!steps) return null;
		const startMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		const endMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const baseInt: DateInterval = {
				start: temporal.startMs[i]!,
				end: temporal.endMs[i]!,
				grain: tGrain,
				raw: '',
			};
			const shifted = shiftDateIntervalBySteps(baseInt, steps, sign, tz, options.memo);
			if (!shifted) return null;
			startMs[i] = shifted.start;
			endMs[i] = shifted.end;
		}
		return new UncertainTemporalInterval({
			startMs,
			endMs,
			grain: tGrain,
			timeZone: tz,
			referenceTimeMs: refMs,
			language: lang,
			sources: mergedSources,
		});
	}

	const dIsClock = dIsUnc ? duration.grain === 'ms' : duration.grain !== 'day';
	const dClockGrain: UncertainTemporalGrain = dIsUnc
		? duration.displayGrain === 'day'
			? 'minute'
			: duration.displayGrain
		: duration.grain === 'day'
			? 'minute'
			: duration.grain;
	const outGrain: UncertainTemporalGrain = dIsClock
		? finerTemporalGrain(tGrain, dClockGrain)
		: tGrain;

	const startMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const endMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);

	if (outGrain === 'day' && !dIsClock) {
		const fixedDays = dIsUnc
			? 0
			: duration.months === 0
				? duration.days
				: toMeanDurationMs(duration) / MS_PER_DAY;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const baseStart = tIsUnc ? temporal.startMs[i]! : temporal.start;
			const baseEnd = tIsUnc ? temporal.endMs[i]! : temporal.end;
			const deltaDays = sign * (dIsUnc ? duration.samples[i]! : fixedDays);
			const approxStart = baseStart + deltaDays * MS_PER_DAY;
			if (!Number.isFinite(approxStart) || Math.abs(approxStart) > MAX_SAFE_EPOCH_MS) {
				return null;
			}
			const snappedStart = snapTemporalInstantToInterval(approxStart, 'day', tz);
			const spanDays = Math.max(1, Math.round((baseEnd - baseStart) / MS_PER_DAY));
			startMs[i] = snappedStart.start;
			endMs[i] =
				spanDays === 1
					? snappedStart.end
					: snapTemporalInstantToInterval(
							snappedStart.start + (spanDays - 1) * MS_PER_DAY,
							'day',
							tz,
						).end;
		}
	} else {
		const fixedMs = dIsUnc ? 0 : toMeanDurationMs(duration);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const baseStart = tIsUnc ? temporal.startMs[i]! : temporal.start;
			const baseEnd = tIsUnc ? temporal.endMs[i]! : temporal.end;
			const deltaMs =
				sign *
				(dIsUnc
					? duration.grain === 'day'
						? duration.samples[i]! * MS_PER_DAY
						: duration.samples[i]!
					: fixedMs);
			const st = Math.round(baseStart + deltaMs);
			const en = Math.round(baseEnd + deltaMs);
			if (
				!Number.isSafeInteger(st) ||
				!Number.isSafeInteger(en) ||
				Math.abs(st) > MAX_SAFE_EPOCH_MS ||
				Math.abs(en) > MAX_SAFE_EPOCH_MS + 1
			) {
				return null;
			}
			startMs[i] = st;
			endMs[i] = Math.max(st + 1, en);
		}
	}

	return new UncertainTemporalInterval({
		startMs,
		endMs,
		grain: outGrain,
		timeZone: tz,
		referenceTimeMs: refMs,
		language: lang,
		sources: mergedSources,
	});
}

/**
 * Lifted `Temporal - Temporal -> UncertainDuration`.
 */
export function subtractUncertainTemporals(
	lhs: DateInterval | UncertainTemporalInterval,
	rhs: DateInterval | UncertainTemporalInterval,
	options: {
		readonly timeZone: string;
		readonly language?: string;
		readonly memo?: CalendarShiftMemo;
	},
): UncertainDuration | null {
	const lIsUnc = lhs instanceof UncertainTemporalInterval;
	const rIsUnc = rhs instanceof UncertainTemporalInterval;
	const tz = lIsUnc ? lhs.timeZone : rIsUnc ? rhs.timeZone : options.timeZone;
	const lang = lIsUnc ? lhs.language : rIsUnc ? rhs.language : (options.language ?? 'en');
	const lGrain = lIsUnc ? lhs.grain : inferDateIntervalTemporalGrain(lhs, tz, options.memo);
	const rGrain = rIsUnc ? rhs.grain : inferDateIntervalTemporalGrain(rhs, tz, options.memo);
	const mergedSources = mergeUncertainLeafSources(
		lIsUnc ? lhs.sources : Object.freeze([]),
		rIsUnc ? rhs.sources : Object.freeze([]),
	);

	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	if (lGrain === 'day' && rGrain === 'day') {
		const lFixedDay = lIsUnc ? 0 : getInstantCalendarInfo(lhs.start, tz, options.memo).epochDay;
		const rFixedDay = rIsUnc ? 0 : getInstantCalendarInfo(rhs.start, tz, options.memo).epochDay;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const lDay = lIsUnc
				? getInstantCalendarInfo(lhs.startMs[i]!, tz, options.memo).epochDay
				: lFixedDay;
			const rDay = rIsUnc
				? getInstantCalendarInfo(rhs.startMs[i]!, tz, options.memo).epochDay
				: rFixedDay;
			const d = lDay - rDay;
			out[i] = d === 0 ? 0 : d;
		}
		return new UncertainDuration(out, 'day', { language: lang, sources: mergedSources });
	}

	const fine = finerTemporalGrain(lGrain, rGrain);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const lMs = lIsUnc ? lhs.startMs[i]! : lhs.start;
		const rMs = rIsUnc ? rhs.startMs[i]! : rhs.start;
		const d = lMs - rMs;
		out[i] = d === 0 ? 0 : d;
	}
	return new UncertainDuration(out, 'ms', {
		displayGrain: fine === 'day' ? 'minute' : fine,
		language: lang,
		sources: mergedSources,
	});
}
