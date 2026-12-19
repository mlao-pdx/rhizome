import { compareDurationSpans } from './duration-algebra';
import { fromBoolean2VL, not4VL, reduceElementTruths4VL, type Truth4VL } from './epistemic-4vl';
import { isFastDurationCandidate } from './scalar-expr-domain';
import { compareFastDurRegs, evalFastDurationInto } from './scalar-expr-fast-duration';
import { evalFastNumericInto } from './scalar-expr-fast-numeric';
import { evalFastTemporalInto } from './scalar-expr-fast-temporal';
import { tryEvalOrderingExtrema4VL } from './scalar-expr-ordering-extrema';
import { evalScalarExprOutcomes } from './scalar-expr-outcomes';
import type { CompiledScalarExpr } from './scalar-expr-plan';
import { getOrCreateEvaluationScratch } from './scalar-expr-scratch';
import {
	compareNumbers,
	compareRuntimeOperands4VL,
	stringifyRuntimeOperand,
	type TemporalCoercionContext,
} from './target-coercion';
import { compareDateIntervals } from './temporal';
import type { CalendarShiftMemo } from './temporal-shift';
import type {
	DocumentEvaluationContext,
	NormalizedDocument,
	QueryComparisonOperator,
} from './types';

export { tryEvalOrderingExtrema4VL };

export function evalGeneralCompare4VL(
	lhsExpr: CompiledScalarExpr,
	operator: QueryComparisonOperator,
	rhsExpr: CompiledScalarExpr,
	compiledRegex: RegExp | null,
	fastKind: 'numeric' | 'temporal' | 'duration' | 'none',
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	temporalCtx: TemporalCoercionContext,
	memo?: CalendarShiftMemo,
): Truth4VL {
	const baseOp: Exclude<QueryComparisonOperator, '!='> = operator === '!=' ? '==' : operator;

	if (fastKind !== 'none' && baseOp !== 'contains' && baseOp !== 'matches') {
		const scratch = getOrCreateEvaluationScratch(memo);
		if (fastKind === 'numeric') {
			evalFastNumericInto(lhsExpr, doc, scratch.numL, temporalCtx.timeZone, memo, scratch);
			if (scratch.numL.tag !== 'multi') {
				evalFastNumericInto(
					rhsExpr,
					doc,
					scratch.numR,
					temporalCtx.timeZone,
					memo,
					scratch,
				);
				if (scratch.numR.tag !== 'multi') {
					if (
						scratch.numL.tag === 'host_vacuous' ||
						scratch.numR.tag === 'host_vacuous'
					) {
						return 'VACUOUS';
					}
					if (scratch.numL.tag === 'invalid' || scratch.numR.tag === 'invalid') {
						return 'INVALID';
					}
					if (scratch.numL.tag === 'vacuous' || scratch.numR.tag === 'vacuous') {
						return 'VACUOUS';
					}
					const res = fromBoolean2VL(
						compareNumbers(scratch.numL.num, baseOp, scratch.numR.num),
					);
					return operator === '!=' ? not4VL(res) : res;
				}
			}
		} else if (fastKind === 'temporal') {
			evalFastTemporalInto(lhsExpr, doc, temporalCtx.timeZone, memo, scratch, scratch.tempL);
			if (scratch.tempL.tag !== 'multi') {
				evalFastTemporalInto(
					rhsExpr,
					doc,
					temporalCtx.timeZone,
					memo,
					scratch,
					scratch.tempR,
				);
				if (scratch.tempR.tag !== 'multi') {
					if (
						scratch.tempL.tag === 'host_vacuous' ||
						scratch.tempR.tag === 'host_vacuous'
					) {
						return 'VACUOUS';
					}
					if (scratch.tempL.tag === 'invalid' || scratch.tempR.tag === 'invalid') {
						return 'INVALID';
					}
					if (scratch.tempL.tag === 'vacuous' || scratch.tempR.tag === 'vacuous') {
						return 'VACUOUS';
					}
					const res = fromBoolean2VL(
						compareDateIntervals(
							scratch.tempL.interval!,
							baseOp,
							scratch.tempR.interval!,
						),
					);
					return operator === '!=' ? not4VL(res) : res;
				}
			}
		} else {
			evalFastDurationInto(
				lhsExpr,
				doc,
				temporalCtx.timeZone,
				memo,
				scratch,
				evalFastTemporalInto,
				evalFastNumericInto,
				isFastDurationCandidate,
				scratch.durL,
			);
			if (scratch.durL.tag !== 'multi') {
				evalFastDurationInto(
					rhsExpr,
					doc,
					temporalCtx.timeZone,
					memo,
					scratch,
					evalFastTemporalInto,
					evalFastNumericInto,
					isFastDurationCandidate,
					scratch.durR,
				);
				if (scratch.durR.tag !== 'multi') {
					if (
						scratch.durL.tag === 'host_vacuous' ||
						scratch.durR.tag === 'host_vacuous'
					) {
						return 'VACUOUS';
					}
					if (scratch.durL.tag === 'invalid' || scratch.durR.tag === 'invalid') {
						return 'INVALID';
					}
					if (scratch.durL.tag === 'vacuous' || scratch.durR.tag === 'vacuous') {
						return 'VACUOUS';
					}
					const cmp = compareFastDurRegs(scratch.durL, baseOp, scratch.durR, memo);
					if (cmp === null) return 'VACUOUS';
					const res = fromBoolean2VL(cmp);
					return operator === '!=' ? not4VL(res) : res;
				}
			}
		}
	}

	if (baseOp === 'matches') {
		const lhsOutcomes = evalScalarExprOutcomes(lhsExpr, doc, ctx, activeItem, memo);
		if (lhsOutcomes.some((o) => o.state === 'host_vacuous')) return 'VACUOUS';
		if (lhsOutcomes.some((o) => o.state === 'query_empty')) {
			return lhsExpr.closedWorldSubject ? 'FALSE' : 'VACUOUS';
		}
		if (lhsOutcomes.length === 0) return 'FALSE';
		const truths: Truth4VL[] = [];
		for (const o of lhsOutcomes) {
			if (o.state === 'vacuous') truths.push('VACUOUS');
			else if (o.state === 'invalid' || o.state !== 'value' || o.value.kind === 'duration') {
				truths.push('INVALID');
			} else {
				const hit =
					compiledRegex !== null && compiledRegex.test(stringifyRuntimeOperand(o.value));
				if (hit) return 'TRUE';
				truths.push('FALSE');
			}
		}
		return reduceElementTruths4VL(truths);
	}

	const lhsOutcomes = evalScalarExprOutcomes(lhsExpr, doc, ctx, activeItem, memo);
	const rhsOutcomes = evalScalarExprOutcomes(rhsExpr, doc, ctx, activeItem, memo);

	if (
		lhsOutcomes.some((o) => o.state === 'host_vacuous') ||
		rhsOutcomes.some((o) => o.state === 'host_vacuous')
	) {
		return 'VACUOUS';
	}
	if (lhsOutcomes.some((o) => o.state === 'query_empty')) {
		return rhsExpr.closedWorldSubject ? 'FALSE' : 'VACUOUS';
	}
	if (rhsOutcomes.some((o) => o.state === 'query_empty')) {
		return lhsExpr.closedWorldSubject ? 'FALSE' : 'VACUOUS';
	}

	if (lhsOutcomes.length === 0 || rhsOutcomes.length === 0) {
		const nonEmpty = lhsOutcomes.length === 0 ? rhsOutcomes : lhsOutcomes;
		if (nonEmpty.length > 0 && nonEmpty.every((o) => o.state === 'vacuous')) {
			return 'VACUOUS';
		}
		if (
			nonEmpty.length > 0 &&
			nonEmpty.every((o) => o.state === 'invalid' || o.state === 'vacuous')
		) {
			return 'INVALID';
		}
		return operator === '!=' ? 'TRUE' : 'FALSE';
	}

	if (
		(baseOp === '<' || baseOp === '<=' || baseOp === '>' || baseOp === '>=') &&
		lhsOutcomes.length + rhsOutcomes.length > 4
	) {
		const fastOrd = tryEvalOrderingExtrema4VL(lhsOutcomes, baseOp, rhsOutcomes, temporalCtx);
		if (fastOrd !== null) return fastOrd;
	}

	const pairTruths: Truth4VL[] = [];
	for (let i = 0; i < lhsOutcomes.length; i++) {
		const lo = lhsOutcomes[i]!;
		for (let j = 0; j < rhsOutcomes.length; j++) {
			const ro = rhsOutcomes[j]!;
			if (lo.state === 'invalid' || ro.state === 'invalid') {
				pairTruths.push('INVALID');
			} else if (lo.state === 'vacuous' || ro.state === 'vacuous') {
				pairTruths.push('VACUOUS');
			} else if (lo.state !== 'value' || ro.state !== 'value') {
				pairTruths.push('INVALID');
			} else if (lo.value.kind === 'duration' || ro.value.kind === 'duration') {
				if (
					baseOp === 'contains' ||
					lo.value.kind !== 'duration' ||
					ro.value.kind !== 'duration'
				) {
					pairTruths.push('INVALID');
				} else {
					const cmp = compareDurationSpans(lo.value.span, baseOp, ro.value.span, memo);
					if (cmp === null) {
						pairTruths.push('VACUOUS');
					} else if (cmp) {
						return operator === '!=' ? 'FALSE' : 'TRUE';
					} else {
						pairTruths.push('FALSE');
					}
				}
			} else {
				const t = compareRuntimeOperands4VL(baseOp, lo.value, ro.value, temporalCtx);
				if (t === 'TRUE') {
					return operator === '!=' ? 'FALSE' : 'TRUE';
				}
				pairTruths.push(t);
			}
		}
	}
	const reduced = reduceElementTruths4VL(pairTruths);
	return operator === '!=' ? not4VL(reduced) : reduced;
}

export function evalGeneralNullCheck2VL(
	expr: CompiledScalarExpr,
	negated: boolean,
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo?: CalendarShiftMemo,
): 'TRUE' | 'FALSE' {
	const outcomes = evalScalarExprOutcomes(expr, doc, ctx, activeItem, memo);
	const isNull =
		outcomes.length === 0 ||
		outcomes.every(
			(o) => o.state === 'vacuous' || o.state === 'host_vacuous' || o.state === 'query_empty',
		);
	return fromBoolean2VL(negated ? !isNull : isNull);
}
