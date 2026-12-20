import { parseFiniteJsonNumber } from './property-assessment';
import { isFastDurationCandidate } from './scalar-expr-domain';
import { divideFastDurRegs, evalFastDurationInto } from './scalar-expr-fast-duration';
import { evalFastTemporalInto, findSingleOccurrenceValue } from './scalar-expr-fast-temporal';
import type { CompiledScalarExpr } from './scalar-expr-plan';
import {
	type EvaluationScratch,
	type FastNumReg,
	MAX_FAST_DUR_DEPTH,
	MAX_FAST_EXPR_DEPTH,
} from './scalar-expr-scratch';
import type { CalendarShiftMemo } from './temporal-shift';
import type { NormalizedDocument } from './types';

export { findSingleOccurrenceValue };

export function evalFastNumericInto(
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	out: FastNumReg,
	timeZone: string,
	memo: CalendarShiftMemo | undefined,
	scratch: EvaluationScratch,
	depth = 0,
): void {
	if (expr.tier === 1) {
		if (expr.singleNumber !== null) {
			out.tag = 'num';
			out.num = expr.singleNumber;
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
	if (expr.tier === 2 || depth >= MAX_FAST_EXPR_DEPTH) {
		out.tag = 'multi';
		return;
	}
	if (expr.kind === 'subject') {
		const subj = expr.subject;
		if (subj.kind === 'file_field' && subj.field === 'size') {
			out.tag = 'num';
			out.num = doc.file.size;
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
		if (single.kind === 'number') {
			out.tag = 'num';
			out.num = single.value;
			return;
		}
		if (single.kind === 'uncertain') {
			out.tag = 'multi';
			return;
		}
		if (subj.unassigned && (single.kind === 'date' || single.kind === 'datetime')) {
			out.tag = 'multi';
			return;
		}
		if (subj.unassigned && single.kind === 'text') {
			const n = parseFiniteJsonNumber(single.value);
			if (n === null) {
				out.tag = 'multi';
			} else {
				out.tag = 'num';
				out.num = n;
			}
			return;
		}
		out.tag = 'invalid';
		return;
	}
	if (expr.kind !== 'tier3_binary') {
		out.tag = 'multi';
		return;
	}

	if (
		expr.operator === '/' &&
		depth < MAX_FAST_DUR_DEPTH &&
		isFastDurationCandidate(expr.lhs) &&
		isFastDurationCandidate(expr.rhs)
	) {
		const dL = scratch.durPoolL[depth]!;
		evalFastDurationInto(
			expr.lhs,
			doc,
			timeZone,
			memo,
			scratch,
			evalFastTemporalInto,
			evalFastNumericInto,
			isFastDurationCandidate,
			dL,
			depth,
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
			evalFastTemporalInto,
			evalFastNumericInto,
			isFastDurationCandidate,
			dR,
			depth,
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
		const ratio = divideFastDurRegs(dL, dR, memo);
		if (ratio === null) {
			out.tag = 'vacuous';
			return;
		}
		out.tag = 'num';
		out.num = ratio;
		return;
	}

	const lReg = scratch.numPoolL[depth]!;
	evalFastNumericInto(expr.lhs, doc, lReg, timeZone, memo, scratch, depth + 1);
	if (lReg.tag === 'multi') {
		out.tag = 'multi';
		return;
	}
	const rReg = scratch.numPoolR[depth]!;
	evalFastNumericInto(expr.rhs, doc, rReg, timeZone, memo, scratch, depth + 1);
	if (rReg.tag === 'multi') {
		out.tag = 'multi';
		return;
	}
	if (lReg.tag === 'host_vacuous' || rReg.tag === 'host_vacuous') {
		out.tag = 'host_vacuous';
		return;
	}
	if (lReg.tag === 'invalid' || rReg.tag === 'invalid') {
		out.tag = 'invalid';
		return;
	}
	if (lReg.tag === 'vacuous' || rReg.tag === 'vacuous') {
		out.tag = 'vacuous';
		return;
	}
	const op = expr.operator;
	if ((op === '/' || op === '%') && rReg.num === 0) {
		out.tag = 'vacuous';
		return;
	}
	const v =
		op === '*'
			? lReg.num * rReg.num
			: op === '/'
				? lReg.num / rReg.num
				: op === '%'
					? lReg.num % rReg.num
					: op === '+'
						? lReg.num + rReg.num
						: lReg.num - rReg.num;
	if (!Number.isFinite(v)) {
		out.tag = 'vacuous';
		return;
	}
	out.tag = 'num';
	out.num = v === 0 ? 0 : v;
}
