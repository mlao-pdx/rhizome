import {
	detectIntervalClockGrain,
	type DurationGrain,
	finerDurationGrain,
	getInstantCalendarInfo,
	MS_PER_DAY,
	MS_PER_MINUTE,
	MS_PER_SECOND,
} from './duration-algebra';
import {
	compareFastDurRegs,
	divideFastDurRegs,
	durRegToSpan,
	getPushedDownAnchor,
} from './scalar-expr-duration-anchor';
import type { CompiledScalarExpr } from './scalar-expr-plan';
import {
	type DurReg,
	type EvalFastNumFn,
	type EvalFastTempFn,
	type EvaluationScratch,
	type FastNumReg,
	type FastTempReg,
	MAX_FAST_DUR_DEPTH,
} from './scalar-expr-scratch';
import { type CalendarShiftMemo, isValidIntervalBounds, MAX_SAFE_EPOCH_MS } from './temporal-shift';
import type { NormalizedDocument } from './types';

export {
	compareFastDurRegs,
	divideFastDurRegs,
	durRegToSpan,
	type DurReg,
	type EvalFastNumFn,
	type EvalFastTempFn,
	type FastNumReg,
	type FastTempReg,
};

export function evalFastDurationInto(
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	timeZone: string,
	memo: CalendarShiftMemo | undefined,
	scratch: EvaluationScratch,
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
	if (expr.tier === 2 || expr.kind !== 'tier3_binary' || depth >= MAX_FAST_DUR_DEPTH) {
		out.tag = 'multi';
		return;
	}

	if (
		expr.operator === '+' ||
		(expr.operator === '-' && isDurCand(expr.lhs) && isDurCand(expr.rhs))
	) {
		const dL = scratch.durPoolL[depth]!;
		evalFastDurationInto(
			expr.lhs,
			doc,
			timeZone,
			memo,
			scratch,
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
		const dR = scratch.durPoolR[depth]!;
		evalFastDurationInto(
			expr.rhs,
			doc,
			timeZone,
			memo,
			scratch,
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
		const dSub = scratch.durPoolL[depth]!;
		evalFastDurationInto(
			durSide,
			doc,
			timeZone,
			memo,
			scratch,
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
		const nReg = scratch.numScalarPool[depth]!;
		evalNum(numSide, doc, nReg, timeZone, memo, scratch, depth + 1);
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
		const lInt = scratch.intPoolL[depth]!;
		evalTemp(expr.lhs, doc, timeZone, memo, scratch, lInt, depth + 1, true);
		if (lInt.tag !== 'multi') {
			const rInt = scratch.intPoolR[depth]!;
			evalTemp(expr.rhs, doc, timeZone, memo, scratch, rInt, depth + 1, true);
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
