import {
	type CachedInstantInfo,
	civilFromEpochDays,
	compareDurationSpans,
	detectIntervalClockGrain,
	divideDurationSpans,
	type DurationCompareOp,
	type DurationGrain,
	type DurationSpanValue,
	finerDurationGrain,
	getInstantCalendarInfo,
	MEAN_MONTH_MS,
	MS_PER_DAY,
	MS_PER_MINUTE,
	MS_PER_SECOND,
} from './duration-algebra';
import type { CompiledScalarExpr } from './scalar-expr-plan';
import {
	type CalendarShiftMemo,
	type DurationStep,
	isValidIntervalBounds,
	MAX_SAFE_EPOCH_MS,
	shiftDateIntervalBySteps,
	wallClockToUtcMs,
} from './temporal-shift';
import type { DateInterval, NormalizedDocument } from './types';

const MAX_FAST_DUR_DEPTH = 32;

export interface FastTempReg {
	tag: 'int' | 'vacuous' | 'invalid' | 'host_vacuous' | 'multi';
	interval: DateInterval | null;
}

export interface FastNumReg {
	tag: 'num' | 'vacuous' | 'invalid' | 'host_vacuous' | 'multi';
	num: number;
}

export type EvalFastTempFn = (
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	timeZone: string,
	memo: CalendarShiftMemo | undefined,
	out: FastTempReg,
	depth: number,
	strictNormalizedOnly: boolean,
) => void;

export type EvalFastNumFn = (
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	out: FastNumReg,
	timeZone: string,
	memo: CalendarShiftMemo | undefined,
	depth: number,
) => void;

export interface DurReg {
	tag: 'dur' | 'vacuous' | 'invalid' | 'host_vacuous' | 'multi';
	months: number;
	days: number;
	ms: number;
	grain: DurationGrain;
	steps: readonly DurationStep[] | null;
	hasAnchor: boolean;
	anchorStart: DateInterval | null;
	anchorEnd: DateInterval | null;
	anchorTz: string;
}

const makeDurReg = (): DurReg => ({
	tag: 'vacuous',
	months: 0,
	days: 0,
	ms: 0,
	grain: 'day',
	steps: null,
	hasAnchor: false,
	anchorStart: null,
	anchorEnd: null,
	anchorTz: 'UTC',
});

export const DUR_REG_L: DurReg = makeDurReg();
export const DUR_REG_R: DurReg = makeDurReg();
export const DUR_POOL_L: readonly DurReg[] = Array.from({ length: MAX_FAST_DUR_DEPTH }, makeDurReg);
export const DUR_POOL_R: readonly DurReg[] = Array.from({ length: MAX_FAST_DUR_DEPTH }, makeDurReg);

const INT_POOL_L: readonly FastTempReg[] = Array.from({ length: MAX_FAST_DUR_DEPTH }, () => ({
	tag: 'vacuous',
	interval: null,
}));
const INT_POOL_R: readonly FastTempReg[] = Array.from({ length: MAX_FAST_DUR_DEPTH }, () => ({
	tag: 'vacuous',
	interval: null,
}));

const NUM_SCALAR_POOL: readonly FastNumReg[] = Array.from({ length: MAX_FAST_DUR_DEPTH }, () => ({
	tag: 'vacuous',
	num: 0,
}));

const pushedDownDayMemo = new WeakMap<CalendarShiftMemo, Map<number, DateInterval>>();
const anchorRatioMemo = new WeakMap<CalendarShiftMemo, Map<string, number | null>>();

function getPushedDownAnchor(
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

export function evalFastDurationInto(
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	timeZone: string,
	memo: CalendarShiftMemo | undefined,
	evalTemp: EvalFastTempFn,
	evalNum: EvalFastNumFn,
	isDurCand: (e: CompiledScalarExpr) => boolean,
	out: DurReg,
	depth = 0,
): void {
	if (expr.tier === 1) {
		if (expr.singleDurationSpan !== null) {
			const sp = expr.singleDurationSpan;
			out.tag = 'dur';
			out.months = sp.months;
			out.days = sp.days;
			out.ms = sp.ms;
			out.grain = sp.grain;
			out.steps = sp.steps;
			out.hasAnchor = sp.anchor !== null;
			out.anchorStart = sp.anchor ? sp.anchor.startInterval : null;
			out.anchorEnd = sp.anchor ? sp.anchor.endInterval : null;
			out.anchorTz = sp.anchor ? sp.anchor.timeZone : timeZone;
			return;
		}
		if (expr.outcomes.length === 1) {
			const s = expr.outcomes[0]!.state;
			if (s === 'vacuous' || s === 'invalid' || s === 'host_vacuous') {
				out.tag = s;
				return;
			}
		}
		out.tag = 'multi';
		return;
	}
	if (expr.tier === 2 || expr.kind === 'subject' || depth >= MAX_FAST_DUR_DEPTH) {
		out.tag = 'multi';
		return;
	}

	if (
		expr.operator === '+' ||
		(expr.operator === '-' && isDurCand(expr.lhs) && isDurCand(expr.rhs))
	) {
		const dL = DUR_POOL_L[depth]!;
		evalFastDurationInto(
			expr.lhs,
			doc,
			timeZone,
			memo,
			evalTemp,
			evalNum,
			isDurCand,
			dL,
			depth + 1,
		);
		if (dL.tag === 'multi') {
			out.tag = 'multi';
			return;
		}
		const dR = DUR_POOL_R[depth]!;
		evalFastDurationInto(
			expr.rhs,
			doc,
			timeZone,
			memo,
			evalTemp,
			evalNum,
			isDurCand,
			dR,
			depth + 1,
		);
		if (dR.tag === 'multi') {
			out.tag = 'multi';
			return;
		}
		if (dL.tag === 'host_vacuous' || dR.tag === 'host_vacuous') {
			out.tag = 'host_vacuous';
			return;
		}
		if (dL.tag === 'invalid' || dR.tag === 'invalid') {
			out.tag = 'invalid';
			return;
		}
		if (dL.tag === 'vacuous' || dR.tag === 'vacuous') {
			out.tag = 'vacuous';
			return;
		}
		if (dL.months !== 0 || dR.months !== 0) {
			out.tag = 'multi';
			return;
		}
		const sign = expr.operator === '-' ? -1 : 1;
		const grain = finerDurationGrain(dL.grain, dR.grain);
		if (grain === 'day') {
			const days = dL.days + sign * dR.days;
			if (!Number.isSafeInteger(days)) {
				out.tag = 'vacuous';
				return;
			}
			out.months = 0;
			out.days = days === 0 ? 0 : days;
			out.ms = 0;
		} else {
			const ms = dL.days * MS_PER_DAY + dL.ms + sign * (dR.days * MS_PER_DAY + dR.ms);
			if (!Number.isFinite(ms) || Math.abs(ms) > 4 * MAX_SAFE_EPOCH_MS) {
				out.tag = 'vacuous';
				return;
			}
			out.months = 0;
			out.days = 0;
			out.ms = ms === 0 ? 0 : ms;
		}
		out.tag = 'dur';
		out.grain = grain;
		out.steps = null;
		out.hasAnchor = false;
		out.anchorStart = null;
		out.anchorEnd = null;
		return;
	}

	if (expr.operator === '*' || expr.operator === '/') {
		const lIsDur = isDurCand(expr.lhs);
		const durSide = lIsDur ? expr.lhs : expr.rhs;
		const numSide = lIsDur ? expr.rhs : expr.lhs;
		const dSub = DUR_POOL_L[depth]!;
		evalFastDurationInto(
			durSide,
			doc,
			timeZone,
			memo,
			evalTemp,
			evalNum,
			isDurCand,
			dSub,
			depth + 1,
		);
		if (dSub.tag === 'multi') {
			out.tag = 'multi';
			return;
		}
		const nReg = NUM_SCALAR_POOL[depth]!;
		evalNum(numSide, doc, nReg, timeZone, memo, depth + 1);
		if (nReg.tag === 'multi') {
			out.tag = 'multi';
			return;
		}
		if (dSub.tag === 'host_vacuous' || nReg.tag === 'host_vacuous') {
			out.tag = 'host_vacuous';
			return;
		}
		if (dSub.tag === 'invalid' || nReg.tag === 'invalid') {
			out.tag = 'invalid';
			return;
		}
		if (dSub.tag === 'vacuous' || nReg.tag === 'vacuous') {
			out.tag = 'vacuous';
			return;
		}
		if (dSub.months !== 0) {
			out.tag = 'multi';
			return;
		}
		if (expr.operator === '/' && nReg.num === 0) {
			out.tag = 'vacuous';
			return;
		}
		if (dSub.grain === 'day') {
			const nextDays = expr.operator === '*' ? dSub.days * nReg.num : dSub.days / nReg.num;
			if (Number.isSafeInteger(nextDays)) {
				out.tag = 'dur';
				out.months = 0;
				out.days = nextDays === 0 ? 0 : nextDays;
				out.ms = 0;
				out.grain = 'day';
				out.steps = null;
				out.hasAnchor = false;
				return;
			}
		}
		const baseMs = dSub.days * MS_PER_DAY + dSub.ms;
		const nextMs = expr.operator === '*' ? baseMs * nReg.num : baseMs / nReg.num;
		if (!Number.isFinite(nextMs) || Math.abs(nextMs) > 4 * MAX_SAFE_EPOCH_MS) {
			out.tag = 'vacuous';
			return;
		}
		out.tag = 'dur';
		out.months = 0;
		out.days = 0;
		out.ms = nextMs === 0 ? 0 : nextMs;
		out.grain =
			!Number.isSafeInteger(nextMs) || nextMs % MS_PER_SECOND !== 0
				? 'ms'
				: dSub.grain === 'second' || nextMs % MS_PER_MINUTE !== 0
					? 'second'
					: 'minute';
		out.steps = null;
		out.hasAnchor = false;
		return;
	}

	if (expr.operator === '-') {
		const lInt = INT_POOL_L[depth]!;
		evalTemp(expr.lhs, doc, timeZone, memo, lInt, depth + 1, true);
		if (lInt.tag !== 'multi') {
			const rInt = INT_POOL_R[depth]!;
			evalTemp(expr.rhs, doc, timeZone, memo, rInt, depth + 1, true);
			if (rInt.tag !== 'multi') {
				if (lInt.tag === 'host_vacuous' || rInt.tag === 'host_vacuous') {
					out.tag = 'host_vacuous';
					return;
				}
				if (lInt.tag === 'invalid' || rInt.tag === 'invalid') {
					out.tag = 'invalid';
					return;
				}
				if (lInt.tag === 'vacuous' || rInt.tag === 'vacuous') {
					out.tag = 'vacuous';
					return;
				}
				const li = lInt.interval!;
				const ri = rInt.interval!;
				if (
					!isValidIntervalBounds(li.start, li.end) ||
					!isValidIntervalBounds(ri.start, ri.end)
				) {
					out.tag = 'vacuous';
					return;
				}
				const lClock = detectIntervalClockGrain(li, timeZone, memo);
				const rClock = detectIntervalClockGrain(ri, timeZone, memo);
				const lInfo = getInstantCalendarInfo(li.start, timeZone, memo);
				const rInfo = getInstantCalendarInfo(ri.start, timeZone, memo);
				const grain: DurationGrain =
					lClock === null && rClock === null
						? 'day'
						: finerDurationGrain(lClock ?? 'day', rClock ?? 'day');
				if (grain === 'day') {
					const days = lInfo.epochDay - rInfo.epochDay;
					out.months = 0;
					out.days = days === 0 ? 0 : days;
					out.ms = 0;
				} else {
					const deltaMs = li.start - ri.start;
					if (
						!Number.isSafeInteger(deltaMs) ||
						Math.abs(deltaMs) > 2 * MAX_SAFE_EPOCH_MS
					) {
						out.tag = 'vacuous';
						return;
					}
					out.months = 0;
					out.days = 0;
					out.ms = deltaMs === 0 ? 0 : deltaMs;
				}
				out.tag = 'dur';
				out.grain = grain;
				out.steps = null;
				out.hasAnchor = true;
				out.anchorEnd = getPushedDownAnchor(li, grain, lInfo, timeZone, memo);
				out.anchorStart = getPushedDownAnchor(ri, grain, rInfo, timeZone, memo);
				out.anchorTz = timeZone;
				return;
			}
		}
	}
	out.tag = 'multi';
}

function durRegToSpan(r: DurReg): DurationSpanValue {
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
