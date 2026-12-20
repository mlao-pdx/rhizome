import { Temporal } from '@js-temporal/polyfill';
import {
	DAYS_PER_QUARTER_MEAN,
	DAYS_PER_YEAR_MEAN,
	MEAN_MONTH_MS,
	MS_PER_DAY,
	MS_PER_HOUR,
	MS_PER_MINUTE,
	MS_PER_SECOND,
	MS_PER_WEEK,
} from '../search/duration-algebra';
import {
	type DurationUnit,
	MAX_SAFE_EPOCH_MS,
	normalizeDurationUnit,
	wallClockToUtcMs,
} from '../search/temporal-shift';
import type { UncertainDurationUnit, UncertainTemporalGrain } from './uncertain-spec';

export interface ParsedStaticEndpoint {
	readonly domain: 'number' | 'percent' | 'duration' | 'date' | 'datetime';
	readonly numericValue: number;
	readonly durationUnit?: UncertainDurationUnit;
	readonly durationGrain?: 'day' | 'ms';
	readonly temporalGrain?: UncertainTemporalGrain;
}

export const STATIC_PERCENT_RE = /^([+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)%$/;
const STATIC_NUMBER_RE = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const STATIC_DURATION_RE = /^([+-]?(?:0|[1-9]\d*)(?:\.\d+)?)(ms|min|mo|y|q|w|d|h|m|s)$/i;
const STATIC_ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STATIC_ISO_DATETIME_RE =
	/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|([+-])(\d{2}):?(\d{2}))?$/;

const DAY_UNIT_FACTORS: Readonly<Record<'y' | 'q' | 'mo' | 'w' | 'd', number>> = Object.freeze({
	y: DAYS_PER_YEAR_MEAN,
	q: DAYS_PER_QUARTER_MEAN,
	mo: MEAN_MONTH_MS / MS_PER_DAY,
	w: 7,
	d: 1,
});

const MS_UNIT_FACTORS: Readonly<Record<'h' | 'min' | 's' | 'ms', number>> = Object.freeze({
	h: MS_PER_HOUR,
	min: MS_PER_MINUTE,
	s: MS_PER_SECOND,
	ms: 1,
});

export function durationAmountToDaysOrMs(
	amount: number,
	unit: DurationUnit,
): { readonly days: number; readonly ms: number; readonly grain: 'day' | 'ms' } {
	if (unit === 'h' || unit === 'min' || unit === 's' || unit === 'ms') {
		const ms = amount * MS_UNIT_FACTORS[unit];
		return { days: ms / MS_PER_DAY, ms, grain: 'ms' };
	}
	const days = amount * DAY_UNIT_FACTORS[unit];
	const ms =
		unit === 'mo'
			? amount * MEAN_MONTH_MS
			: unit === 'w'
				? amount * MS_PER_WEEK
				: days * MS_PER_DAY;
	return { days, ms, grain: 'day' };
}

function parseStaticIsoEndpoint(
	raw: string,
	timeZone: string,
): ParsedStaticEndpoint | 'RELATIVE' | null {
	if (raw.startsWith('@') || /^(?:now|today|yesterday|tomorrow|(?:last|this|next))/i.test(raw)) {
		return 'RELATIVE';
	}
	const dateMatch = STATIC_ISO_DATE_RE.exec(raw);
	if (dateMatch) {
		const [y, mo, d] = [Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3])];
		if (y < 1000 || y > 9999) return null;
		try {
			const pd = Temporal.PlainDate.from(
				{ year: y, month: mo, day: d },
				{ overflow: 'reject' },
			);
			const start = wallClockToUtcMs(pd.year, pd.month, pd.day, 0, 0, 0, 0, timeZone);
			return Number.isSafeInteger(start) && Math.abs(start) <= MAX_SAFE_EPOCH_MS
				? { domain: 'date', numericValue: start, temporalGrain: 'day' }
				: null;
		} catch {
			return null;
		}
	}
	const dtMatch = STATIC_ISO_DATETIME_RE.exec(raw);
	if (!dtMatch) return null;
	const [, yS, moS, dS, hS, miS, sS, fracS, tzFull, tzSign, tzHS, tzMS] = dtMatch;
	const [y, mo, d, h, mi, s] = [
		Number(yS),
		Number(moS),
		Number(dS),
		Number(hS),
		Number(miS),
		sS ? Number(sS) : 0,
	];
	const ms = fracS ? Number(fracS.slice(0, 3).padEnd(3, '0')) : 0;
	if (y < 1000 || y > 9999 || h > 23 || mi > 59 || s > 59) return null;
	try {
		Temporal.PlainDate.from({ year: y, month: mo, day: d }, { overflow: 'reject' });
		let start: number;
		if (tzFull) {
			let offsetMs = 0;
			if (tzFull !== 'Z') {
				const [tzH, tzM] = [Number(tzHS), Number(tzMS)];
				if (tzH > 23 || tzM > 59) return null;
				offsetMs = (tzSign === '-' ? -1 : 1) * (tzH * 60 + tzM) * 60_000;
			}
			start = Date.UTC(y, mo - 1, d, h, mi, s, ms) - offsetMs;
		} else {
			start = wallClockToUtcMs(y, mo, d, h, mi, s, ms, timeZone);
		}
		if (!Number.isSafeInteger(start) || Math.abs(start) > MAX_SAFE_EPOCH_MS) return null;
		const grain: UncertainTemporalGrain = fracS ? 'ms' : sS ? 'second' : 'minute';
		return { domain: 'datetime', numericValue: start, temporalGrain: grain };
	} catch {
		return null;
	}
}

export function parseStaticSingleEndpoint(
	raw: string,
	timeZone: string,
): ParsedStaticEndpoint | 'RELATIVE' | null {
	const pctMatch = STATIC_PERCENT_RE.exec(raw);
	if (pctMatch) {
		const n = Number(pctMatch[1]);
		return Number.isFinite(n) ? { domain: 'percent', numericValue: n / 100 } : null;
	}
	if (STATIC_NUMBER_RE.test(raw)) {
		const n = Number(raw);
		return Number.isFinite(n) ? { domain: 'number', numericValue: n === 0 ? 0 : n } : null;
	}
	const durMatch = STATIC_DURATION_RE.exec(raw);
	if (durMatch) {
		const amt = Number(durMatch[1]);
		const unit = normalizeDurationUnit(durMatch[2]!);
		if (!Number.isFinite(amt) || !unit) return null;
		const conv = durationAmountToDaysOrMs(amt, unit);
		return {
			domain: 'duration',
			numericValue: conv.grain === 'day' ? conv.days : conv.ms,
			durationUnit: unit,
			durationGrain: conv.grain,
		};
	}
	return parseStaticIsoEndpoint(raw, timeZone);
}
