import { Temporal } from '@js-temporal/polyfill';
import {
	compareDateIntervals,
	type DateInterval,
	formatEpochMsToMinuteIso,
	MAX_SAFE_EPOCH_MS,
	parseSingleTemporalAtom,
	parseTemporalExpr,
	wallClockToUtcMs,
} from '@core/search';
import { Drop, toValue } from 'liquidjs';

/**
 * Display and iteration boundary grains supported by `TemporalDrop`, ordered from
 * coarsest (`year`) to finest (`ms`).
 */
export type DisplayGrain =
	'year' | 'quarter' | 'month' | 'week' | 'day' | 'minute' | 'second' | 'ms';

const GRAIN_RANK: Readonly<Record<DisplayGrain, number>> = Object.freeze({
	year: 0,
	quarter: 1,
	month: 2,
	week: 3,
	day: 4,
	minute: 5,
	second: 6,
	ms: 7,
});

const BARE_RELATIVE_ATOM_RE =
	/^(?:(?:now|today|yesterday|tomorrow|(?:last|this|next)(?:day|week|month|quarter|year))(?:[+-]\d+(?:ms|min|mo|y|q|w|d|h|m|s))?|(?:today|yesterday|tomorrow|(?:last|this|next)day)[+-]\d+)$/i;

const NOW_COARSE_RAW_RE = /^@?now(?:[+-]\d+(?:h|min|m|d|w|mo|q|y))?$/i;
const COMPACT_OFFSET_TAIL_RE = /[+-]\d+(ms|min|mo|y|q|w|d|h|m|s)$/i;

/**
 * Maximum number of elements materialized by a temporal or numeric range in Liquid templates.
 */
export const MAX_RANGE_STEPS = 10_000;

export function isBareRelativeTemporalAtom(raw: string): boolean {
	return BARE_RELATIVE_ATOM_RE.test(raw);
}

export function normalizeRelativeTemporalString(raw: string): string {
	const trimmed = raw.trim();
	const parts = trimmed.split('..');
	if (parts.length === 2) {
		const left = parts[0]?.trim() ?? '';
		const right = parts[1]?.trim() ?? '';
		const normLeft = isBareRelativeTemporalAtom(left) ? `@${left}` : left;
		const normRight = isBareRelativeTemporalAtom(right) ? `@${right}` : right;
		return `${normLeft}..${normRight}`;
	}
	return isBareRelativeTemporalAtom(trimmed) ? `@${trimmed}` : trimmed;
}

export function finestDisplayGrain(a: DisplayGrain, b: DisplayGrain): DisplayGrain {
	return GRAIN_RANK[a] >= GRAIN_RANK[b] ? a : b;
}

const GRAIN_DISPLAY_MAP: Readonly<
	Record<
		DateInterval['grain'],
		{ readonly displayGrain: DisplayGrain; readonly isRange: boolean }
	>
> = Object.freeze({
	year: { displayGrain: 'year', isRange: false },
	quarter: { displayGrain: 'quarter', isRange: false },
	month: { displayGrain: 'month', isRange: false },
	week: { displayGrain: 'week', isRange: false },
	day: { displayGrain: 'day', isRange: false },
	minute: { displayGrain: 'minute', isRange: false },
	second: { displayGrain: 'second', isRange: false },
	ms: { displayGrain: 'ms', isRange: false },
	range: { displayGrain: 'day', isRange: true },
});

export function mapIntervalGrainToDisplay(grain: DateInterval['grain']): {
	readonly displayGrain: DisplayGrain;
	readonly isRange: boolean;
} {
	return GRAIN_DISPLAY_MAP[grain];
}

function formatSignedYear(year: number): string {
	return year < 0 ? `-${String(Math.abs(year)).padStart(4, '0')}` : String(year).padStart(4, '0');
}

/**
 * Formats an epoch-millisecond timestamp in `timeZone` at the specified `DisplayGrain`.
 */
export function formatEpochMsAtGrain(
	epochMs: number,
	grain: DisplayGrain,
	timeZone: string,
): string {
	if (grain === 'minute' || grain === 'day' || grain === 'month' || grain === 'year') {
		const minuteIso = formatEpochMsToMinuteIso(epochMs, timeZone);
		if (grain === 'minute') return minuteIso;
		if (grain === 'day') return minuteIso.slice(0, -6);
		if (grain === 'month') return minuteIso.slice(0, -9);
		return minuteIso.slice(0, -12);
	}
	const zdt = Temporal.Instant.fromEpochMilliseconds(epochMs).toZonedDateTimeISO(timeZone);
	if (grain === 'quarter') {
		const q = Math.floor((zdt.month - 1) / 3) + 1;
		return `${formatSignedYear(zdt.year)}-Q${String(q)}`;
	}
	if (grain === 'week') {
		const pd = zdt.toPlainDate();
		return `${formatSignedYear(pd.yearOfWeek!)}-W${String(pd.weekOfYear!).padStart(2, '0')}`;
	}
	const yyyy = formatSignedYear(zdt.year);
	const mm = String(zdt.month).padStart(2, '0');
	const dd = String(zdt.day).padStart(2, '0');
	const hh = String(zdt.hour).padStart(2, '0');
	const mi = String(zdt.minute).padStart(2, '0');
	const ss = String(zdt.second).padStart(2, '0');
	if (grain === 'second') {
		return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}`;
	}
	return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}.${String(zdt.millisecond).padStart(3, '0')}`;
}

function inferIntervalDisplayMeta(
	interval: DateInterval,
	timeZone: string,
	referenceTimeMs: number,
): { readonly displayGrain: DisplayGrain; readonly isRange: boolean } {
	const raw = interval.raw.trim();
	if (interval.grain === 'ms') {
		if (NOW_COARSE_RAW_RE.test(raw)) {
			return { displayGrain: 'minute', isRange: false };
		}
		if (/^@?now[+-]\d+s$/i.test(raw)) {
			return { displayGrain: 'second', isRange: false };
		}
		return { displayGrain: 'ms', isRange: false };
	}
	if (interval.grain === 'range') {
		if (raw.includes('..')) {
			const parts = raw.split('..');
			if (parts.length === 2) {
				const lAtom = parseSingleTemporalAtom(parts[0]!.trim(), {
					allowYearOnly: true,
					allowRelative: true,
					timeZone,
					referenceTimeMs,
				});
				const rAtom = parseSingleTemporalAtom(parts[1]!.trim(), {
					allowYearOnly: true,
					allowRelative: true,
					timeZone,
					referenceTimeMs,
				});
				if (lAtom.ok && rAtom.ok) {
					const lMeta = inferIntervalDisplayMeta(
						lAtom.interval,
						timeZone,
						referenceTimeMs,
					);
					const rMeta = inferIntervalDisplayMeta(
						rAtom.interval,
						timeZone,
						referenceTimeMs,
					);
					return {
						displayGrain: finestDisplayGrain(lMeta.displayGrain, rMeta.displayGrain),
						isRange: true,
					};
				}
			}
		}
		const tailMatch = COMPACT_OFFSET_TAIL_RE.exec(raw);
		if (tailMatch) {
			const u = tailMatch[1]!.toLowerCase();
			if (u === 'ms') return { displayGrain: 'ms', isRange: true };
			if (u === 's') return { displayGrain: 'second', isRange: true };
			if (u === 'h' || u === 'min' || u === 'm') {
				return { displayGrain: 'minute', isRange: true };
			}
			if (u === 'mo') return { displayGrain: 'month', isRange: true };
			if (u === 'q') return { displayGrain: 'quarter', isRange: true };
		}
		return { displayGrain: 'day', isRange: true };
	}
	return GRAIN_DISPLAY_MAP[interval.grain];
}

export interface TemporalDropInit {
	readonly start: number;
	readonly end: number;
	readonly grain: DisplayGrain;
	readonly isRange: boolean;
	readonly timeZone: string;
	readonly referenceTimeMs: number;
	readonly raw: string;
}

/**
 * LiquidJS `Drop` representing a half-open UTC millisecond interval `[start, end)`
 * with a display/boundary grain (`year`, `quarter`, `month`, `week`, `day`, `minute`, `second`, or `ms`).
 */
export class TemporalDrop extends Drop implements Iterable<TemporalDrop> {
	public readonly start: number;
	public readonly end: number;
	public readonly grain: DisplayGrain;
	public readonly isRange: boolean;
	public readonly timeZone: string;
	public readonly referenceTimeMs: number;
	public readonly raw: string;

	public constructor(init: TemporalDropInit) {
		super();
		this.start = init.start;
		this.end = init.end;
		this.grain = init.grain;
		this.isRange = init.isRange;
		this.timeZone = init.timeZone;
		this.referenceTimeMs = init.referenceTimeMs;
		this.raw = init.raw;
	}

	public static fromDateInterval(
		interval: DateInterval,
		timeZone: string,
		referenceTimeMs: number,
	): TemporalDrop {
		const mapped = inferIntervalDisplayMeta(interval, timeZone, referenceTimeMs);
		return new TemporalDrop({
			start: interval.start,
			end: interval.end,
			grain: mapped.displayGrain,
			isRange: mapped.isRange,
			timeZone,
			referenceTimeMs,
			raw: interval.raw,
		});
	}

	public toDateInterval(): DateInterval {
		return Object.freeze({
			start: this.start,
			end: this.end,
			grain: this.isRange ? 'range' : this.grain,
			raw: this.raw,
		});
	}

	public override toString(): string {
		const leftIso = formatEpochMsAtGrain(this.start, this.grain, this.timeZone);
		if (!this.isRange) return leftIso;
		const inclusiveEndMs = Math.max(this.start, this.end - 1);
		const rightIso = formatEpochMsAtGrain(inclusiveEndMs, this.grain, this.timeZone);
		return `${leftIso}..${rightIso}`;
	}

	public *[Symbol.iterator](): IterableIterator<TemporalDrop> {
		let steps = 0;
		if (this.grain === 'minute' || this.grain === 'second' || this.grain === 'ms') {
			const stepMs = this.grain === 'ms' ? 1 : this.grain === 'second' ? 1_000 : 60_000;
			let cursorMs = stepMs === 1 ? this.start : Math.floor(this.start / stepMs) * stepMs;
			while (cursorMs < this.end) {
				if (++steps > MAX_RANGE_STEPS) {
					throw new Error(
						`Temporal range '${this.raw}' exceeds maximum iteration length (${MAX_RANGE_STEPS})`,
					);
				}
				const nextMs = cursorMs + stepMs;
				yield new TemporalDrop({
					start: cursorMs,
					end: nextMs,
					grain: this.grain,
					isRange: false,
					timeZone: this.timeZone,
					referenceTimeMs: this.referenceTimeMs,
					raw: formatEpochMsAtGrain(cursorMs, this.grain, this.timeZone),
				});
				cursorMs = nextMs;
			}
			return;
		}

		const startZdt = Temporal.Instant.fromEpochMilliseconds(this.start).toZonedDateTimeISO(
			this.timeZone,
		);
		let pd: Temporal.PlainDate;
		let durationStep: Temporal.DurationLike;
		if (this.grain === 'year') {
			pd = Temporal.PlainDate.from({ year: startZdt.year, month: 1, day: 1 });
			durationStep = { years: 1 };
		} else if (this.grain === 'quarter') {
			const qMonth = Math.floor((startZdt.month - 1) / 3) * 3 + 1;
			pd = Temporal.PlainDate.from({ year: startZdt.year, month: qMonth, day: 1 });
			durationStep = { months: 3 };
		} else if (this.grain === 'month') {
			pd = Temporal.PlainDate.from({ year: startZdt.year, month: startZdt.month, day: 1 });
			durationStep = { months: 1 };
		} else if (this.grain === 'week') {
			pd = startZdt.toPlainDate().subtract({ days: startZdt.dayOfWeek - 1 });
			durationStep = { weeks: 1 };
		} else {
			pd = startZdt.toPlainDate();
			durationStep = { days: 1 };
		}

		let stepStart = wallClockToUtcMs(pd.year, pd.month, pd.day, 0, 0, 0, 0, this.timeZone);
		while (stepStart < this.end) {
			if (++steps > MAX_RANGE_STEPS) {
				throw new Error(
					`Temporal range '${this.raw}' exceeds maximum iteration length (${MAX_RANGE_STEPS})`,
				);
			}
			const nextPd = pd.add(durationStep);
			const stepEnd = wallClockToUtcMs(
				nextPd.year,
				nextPd.month,
				nextPd.day,
				0,
				0,
				0,
				0,
				this.timeZone,
			);
			yield new TemporalDrop({
				start: stepStart,
				end: stepEnd,
				grain: this.grain,
				isRange: false,
				timeZone: this.timeZone,
				referenceTimeMs: this.referenceTimeMs,
				raw: formatEpochMsAtGrain(stepStart, this.grain, this.timeZone),
			});
			pd = nextPd;
			stepStart = stepEnd;
		}
	}

	public equals(rhs: unknown): boolean {
		const other = coerceOperandToDateInterval(rhs, this.timeZone, this.referenceTimeMs);
		return other ? compareDateIntervals(this.toDateInterval(), '==', other) : false;
	}

	public gt(rhs: unknown): boolean {
		const other = coerceOperandToDateInterval(rhs, this.timeZone, this.referenceTimeMs);
		return other ? compareDateIntervals(this.toDateInterval(), '>', other) : false;
	}

	public geq(rhs: unknown): boolean {
		const other = coerceOperandToDateInterval(rhs, this.timeZone, this.referenceTimeMs);
		return other ? compareDateIntervals(this.toDateInterval(), '>=', other) : false;
	}

	public lt(rhs: unknown): boolean {
		const other = coerceOperandToDateInterval(rhs, this.timeZone, this.referenceTimeMs);
		return other ? compareDateIntervals(this.toDateInterval(), '<', other) : false;
	}

	public leq(rhs: unknown): boolean {
		const other = coerceOperandToDateInterval(rhs, this.timeZone, this.referenceTimeMs);
		return other ? compareDateIntervals(this.toDateInterval(), '<=', other) : false;
	}
}

export function unwrapLiquidValue(val: unknown): unknown {
	return toValue(val) as unknown;
}

export function coerceOperandToDateInterval(
	val: unknown,
	timeZone: string,
	referenceTimeMs: number,
): DateInterval | null {
	const unwrapped = unwrapLiquidValue(val);
	if (unwrapped instanceof TemporalDrop) return unwrapped.toDateInterval();
	if (
		typeof unwrapped === 'number' &&
		Number.isSafeInteger(unwrapped) &&
		Math.abs(unwrapped) <= MAX_SAFE_EPOCH_MS
	) {
		return Object.freeze({
			start: unwrapped,
			end: unwrapped + 1,
			grain: 'ms',
			raw: String(unwrapped),
		});
	}
	if (typeof unwrapped === 'string') {
		const trimmed = unwrapped.trim();
		if (trimmed.length === 0) return null;
		const parsed = parseTemporalExpr(normalizeRelativeTemporalString(trimmed), {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		if (parsed.ok) return parsed.interval;
	}
	return null;
}

export function combineTemporalRange(
	lhs: TemporalDrop,
	rhs: TemporalDrop,
	lhsLabel?: string,
	rhsLabel?: string,
): TemporalDrop {
	const leftName = lhsLabel ?? lhs.raw;
	const rightName = rhsLabel ?? rhs.raw;

	if (lhs.start >= rhs.end) {
		const swapHint = rhs.start < lhs.end ? `Use ${rightName}..${leftName}` : null;
		const suffix = swapHint ? `. ${swapHint}` : '';
		const err = new Error(
			`Reversed temporal range '${leftName}..${rightName}' (start reaches or exceeds end)${suffix}`,
		) as Error & { hint?: string | null };
		err.hint = swapHint;
		throw err;
	}

	return new TemporalDrop({
		start: lhs.start,
		end: rhs.end,
		grain: finestDisplayGrain(lhs.grain, rhs.grain),
		isRange: true,
		timeZone: lhs.timeZone,
		referenceTimeMs: lhs.referenceTimeMs,
		raw: `${leftName}..${rightName}`,
	});
}

export {
	type DatePresetName,
	formatMomentDate,
	isDatePreset,
	isValidIanaTimeZone,
	type ResolvedTemporalTimeZone,
	resolveTemporalTimeZone,
} from './moment-date-formatter';
export {
	attachLiquidInstanceToOptions,
	createRhizomeLiquidOperators,
	getOrCreateContextHeadingState,
	type HeadingContextState,
	LIQUID_INSTANCE_SYMBOL,
	normalizeInitialHeadingLevel,
	readContextHeadingLevel,
	readContextHeadingState,
	readContextLiquidInstance,
	readContextTemporalMeta,
	registerTemporalLiquidExtensions,
	resolveDefaultSystemTimeZone,
	resolveValidTimeZone,
	rhizomeDateFilter,
	TEMPORAL_CONTEXT_META_SYMBOL,
	type TemporalContextMeta,
} from './temporal-liquid-extensions';
export {
	coerceNonNumericEndpointToTemporalDrop,
	coerceNumericEndpointToTemporalDrop,
	installTemporalTokenizerExtensions,
	parseFiniteRangeNumber,
	type RangeTokenMetadata,
} from './temporal-range-tokenizer';
