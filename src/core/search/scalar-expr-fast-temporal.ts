import { getInternalFileEpochMs } from './metadata-normalizer';
import type { CompiledScalarExpr } from './scalar-expr-plan';
import {
	type EvaluationScratch,
	type FastTempReg,
	MAX_FAST_EXPR_DEPTH,
} from './scalar-expr-scratch';
import { parseTemporalExpr } from './temporal';
import { type CalendarShiftMemo, shiftDateIntervalBySteps } from './temporal-shift';
import type { NormalizedDocument, PropertyOccurrence, TypedPropertyValue } from './types';

export function findSingleOccurrenceValue(
	occurrences: readonly PropertyOccurrence[],
	lowerKey: string,
): TypedPropertyValue | 'missing' | 'multi' {
	let found: TypedPropertyValue | 'missing' = 'missing';
	for (let i = 0; i < occurrences.length; i++) {
		const occ = occurrences[i]!;
		if (occ.key !== lowerKey) continue;
		if (found !== 'missing' || occ.typedValues.length > 1) return 'multi';
		found = occ.typedValues.length === 1 ? occ.typedValues[0]! : 'missing';
	}
	return found;
}

export function evalFastTemporalInto(
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	timeZone: string,
	memo: CalendarShiftMemo | undefined,
	scratch: EvaluationScratch,
	out: FastTempReg,
	depth = 0,
	strictNormalizedOnly = false,
): void {
	if (expr.tier === 1) {
		if (expr.singleInterval !== null) {
			out.tag = 'int';
			out.interval = expr.singleInterval;
			return;
		}
		if (expr.outcomes.length === 1) {
			const s = expr.outcomes[0]!.state;
			if (s === 'vacuous' || s === 'invalid' || s === 'host_vacuous') {
				out.tag = s;
				out.interval = null;
				return;
			}
		}
		out.tag = 'multi';
		out.interval = null;
		return;
	}
	if (expr.tier === 2 || depth >= MAX_FAST_EXPR_DEPTH) {
		out.tag = 'multi';
		out.interval = null;
		return;
	}
	if (expr.kind === 'subject') {
		const subj = expr.subject;
		if (subj.kind === 'file_field' && (subj.field === 'created' || subj.field === 'modified')) {
			const epochs = getInternalFileEpochMs(doc.file);
			if (epochs !== undefined) {
				const ms = subj.field === 'created' ? epochs.ctime : epochs.mtime;
				out.tag = 'int';
				out.interval = { start: ms, end: ms + 1, grain: 'ms', raw: '' };
				return;
			}
			const parsed = parseTemporalExpr(String(doc.file[subj.field]), {
				allowYearOnly: false,
				allowRelative: false,
				timeZone,
			});
			out.tag = parsed.ok ? 'int' : 'vacuous';
			out.interval = parsed.ok ? parsed.interval : null;
			return;
		}
		if (subj.kind !== 'property') {
			out.tag = 'multi';
			return;
		}
		const single = findSingleOccurrenceValue(doc.propertyOccurrences, subj.key);
		if (single === 'multi') {
			out.tag = 'multi';
			return;
		}
		if (single === 'missing' || single.kind === 'null') {
			out.tag = 'vacuous';
			return;
		}
		if (single.kind === 'invalid') {
			out.tag = 'invalid';
			return;
		}
		if (single.kind === 'date' || single.kind === 'datetime') {
			out.tag = 'int';
			out.interval = single.interval;
			return;
		}
		if (single.kind === 'uncertain') {
			out.tag = 'multi';
			out.interval = null;
			return;
		}
		if (subj.unassigned) {
			if (strictNormalizedOnly) {
				out.tag = 'multi';
				out.interval = null;
				return;
			}
			if (single.kind === 'text') {
				const p = parseTemporalExpr(single.value, {
					allowYearOnly: true,
					allowRelative: false,
					timeZone,
				});
				out.tag = p.ok ? 'int' : 'invalid';
				out.interval = p.ok ? p.interval : null;
				return;
			}
			if (
				single.kind === 'number' &&
				Number.isSafeInteger(single.value) &&
				single.value >= 1000 &&
				single.value <= 9999
			) {
				const p = parseTemporalExpr(String(single.value), {
					allowYearOnly: true,
					allowRelative: false,
					timeZone,
				});
				out.tag = p.ok ? 'int' : 'invalid';
				out.interval = p.ok ? p.interval : null;
				return;
			}
		}
		out.tag = 'invalid';
		return;
	}
	if (expr.kind !== 'tier3_binary') {
		out.tag = 'multi';
		return;
	}

	if (expr.operator !== '+' && expr.operator !== '-') {
		out.tag = 'multi';
		return;
	}
	const rDur = expr.rhs.tier === 1 ? expr.rhs.singleDurationSteps : null;
	const lDur = expr.operator === '+' && expr.lhs.tier === 1 ? expr.lhs.singleDurationSteps : null;
	if (!rDur && !lDur) {
		out.tag = 'multi';
		return;
	}
	const baseExpr = rDur ? expr.lhs : expr.rhs;
	const steps = (rDur ?? lDur)!;
	const sign: 1 | -1 = rDur && expr.operator === '-' ? -1 : 1;

	const subReg = scratch.tempPool[depth]!;
	evalFastTemporalInto(
		baseExpr,
		doc,
		timeZone,
		memo,
		scratch,
		subReg,
		depth + 1,
		strictNormalizedOnly,
	);
	if (subReg.tag !== 'int' || !subReg.interval) {
		out.tag = subReg.tag;
		out.interval = null;
		return;
	}
	const shifted = shiftDateIntervalBySteps(subReg.interval, steps, sign, timeZone, memo);
	if (!shifted) {
		out.tag = 'vacuous';
		out.interval = null;
		return;
	}
	out.tag = 'int';
	out.interval = shifted;
}
