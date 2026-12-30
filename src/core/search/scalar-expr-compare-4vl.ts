import { OBJECT_COLLECTION_SCHEMAS } from './collection-schema';
import { parseComparisonOperator } from './comparison-operator';
import { fromBoolean2VL, not4VL, reduceElementTruths4VL, type Truth4VL } from './epistemic-4vl';
import { isFastDurationCandidate } from './scalar-expr-domain';
import { compareFastDurRegs, evalFastDurationInto } from './scalar-expr-fast-duration';
import { evalFastNumericInto } from './scalar-expr-fast-numeric';
import { evalFastTemporalInto } from './scalar-expr-fast-temporal';
import { tryEvalOrderingExtrema4VL } from './scalar-expr-ordering-extrema';
import { evalScalarExprOutcomes } from './scalar-expr-outcomes';
import type { CompiledScalarExpr, CompiledSubjectPlan, ScalarOutcome } from './scalar-expr-plan';
import { getOrCreateEvaluationScratch } from './scalar-expr-scratch';
import { evaluateUnifiedComparison4VL, type SetIntervalOperandShape } from './set-interval-algebra';
import type { TemporalCoercionWithUncertainHook } from './set-interval-values';
import { compareNumbers, stringifyRuntimeOperand } from './target-coercion';
import { compareDateIntervals } from './temporal';
import type { CalendarShiftMemo } from './temporal-shift';
import {
	isTaskPriority,
	TASK_PRIORITY_RANK,
	type DocumentEvaluationContext,
	type NormalizedDocument,
	type QueryComparisonOperator,
} from './types';

function isCompiledTaskPrioritySubject(expr: CompiledScalarExpr): boolean {
	return (
		expr.kind === 'subject' &&
		(expr.subject.kind === 'collection_field' || expr.subject.kind === 'item_field') &&
		expr.subject.exprDomain === 'taskPriority'
	);
}

function mapOutcomesToPriorityRank(outcomes: readonly ScalarOutcome[]): readonly ScalarOutcome[] {
	return outcomes.map((o): ScalarOutcome => {
		if (o.state !== 'value') return o;
		if (o.value.kind === 'text' && isTaskPriority(o.value.value)) {
			return {
				state: 'value',
				value: { kind: 'number', value: TASK_PRIORITY_RANK[o.value.value] },
			};
		}
		return { state: 'invalid' };
	});
}

function isCollectionSubjectPlan(subj: CompiledSubjectPlan): boolean {
	switch (subj.kind) {
		case 'string_collection':
		case 'object_collection':
			return true;
		case 'collection_field':
			return Boolean(OBJECT_COLLECTION_SCHEMAS[subj.collection][subj.field]?.isArray);
		case 'item_field':
			return subj.isArray;
		case 'property':
		case 'classifier':
			return subj.propType === 'multitext';
		case 'file_field':
			return false;
		case 'prose_field':
			return subj.field === 'sentenceWords';
	}
}

function buildOperandShape(
	expr: CompiledScalarExpr,
	outcomes: readonly ScalarOutcome[],
): SetIntervalOperandShape {
	const isExplicitSet = Boolean(
		(expr.tier === 1 && expr.isExplicitSet) ||
		expr.kind === 'tier2_array' ||
		expr.kind === 'tier3_array',
	);
	const isHeterogeneousArrayLiteral = Boolean(
		(expr.tier === 1 && expr.isHeterogeneousArrayLiteral) ||
		((expr.kind === 'tier2_array' || expr.kind === 'tier3_array') &&
			expr.isHeterogeneousArrayLiteral),
	);
	const isCollection = Boolean(
		(expr.tier === 1 && expr.isCollection) ||
		(expr.kind === 'this_dynamic_plane2' && expr.isCollection) ||
		(expr.kind === 'subject' && isCollectionSubjectPlan(expr.subject)),
	);
	return {
		outcomes,
		closedWorld: expr.closedWorldSubject,
		isExplicitSet,
		isCollection,
		isHeterogeneousArrayLiteral,
	};
}

export function evaluateMatches4VL(
	compiledRegex: RegExp | null,
	lhsShape: SetIntervalOperandShape,
	lhsNullable: boolean,
): Truth4VL {
	const lhsOutcomes = lhsShape.outcomes;
	const isNonRegexKind = (k: string): boolean => k === 'duration' || k === 'numeric_interval';
	const hasValue = lhsOutcomes.some((o) => o.state === 'value' && !isNonRegexKind(o.value.kind));
	const hasInvalid = lhsOutcomes.some(
		(o) => o.state === 'invalid' || (o.state === 'value' && isNonRegexKind(o.value.kind)),
	);
	if (!hasValue) {
		if (hasInvalid) return 'INVALID';
		if (
			(lhsShape.closedWorld || lhsShape.isExplicitSet) &&
			!lhsOutcomes.some((o) => o.state === 'host_vacuous')
		) {
			return 'FALSE';
		}
		return lhsNullable ? 'TRUE' : 'VACUOUS';
	}
	if (compiledRegex === null) return 'FALSE';
	const truths: Truth4VL[] = [];
	for (const o of lhsOutcomes) {
		if (o.state === 'vacuous' || o.state === 'host_vacuous' || o.state === 'query_empty') {
			truths.push('VACUOUS');
		} else if (
			o.state !== 'value' ||
			o.value.kind === 'duration' ||
			o.value.kind === 'numeric_interval'
		) {
			truths.push('INVALID');
		} else if (compiledRegex.test(stringifyRuntimeOperand(o.value))) {
			return 'TRUE';
		} else {
			truths.push('FALSE');
		}
	}
	return reduceElementTruths4VL(truths);
}

export function evalGeneralCompare4VL(
	lhsExpr: CompiledScalarExpr,
	operator: QueryComparisonOperator,
	rhsExpr: CompiledScalarExpr,
	compiledRegex: RegExp | null,
	fastKind: 'numeric' | 'temporal' | 'duration' | 'none',
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	timeZone: string,
	referenceTimeMs: number,
	strictUncertainTie = false,
	memo?: CalendarShiftMemo,
): Truth4VL {
	const parsedOp = parseComparisonOperator(operator);
	if (!parsedOp) return 'INVALID';

	if (
		fastKind !== 'none' &&
		!parsedOp.lhsNullable &&
		!parsedOp.rhsNullable &&
		parsedOp.baseOp !== 'in' &&
		parsedOp.baseOp !== 'contains' &&
		parsedOp.baseOp !== 'overlaps' &&
		parsedOp.baseOp !== 'matches'
	) {
		const coreOp = parsedOp.baseOp === '!=' ? '==' : parsedOp.baseOp;
		const scratch = getOrCreateEvaluationScratch(memo);
		if (fastKind === 'numeric') {
			evalFastNumericInto(lhsExpr, doc, scratch.numL, timeZone, memo, scratch);
			if (scratch.numL.tag !== 'multi') {
				evalFastNumericInto(rhsExpr, doc, scratch.numR, timeZone, memo, scratch);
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
						compareNumbers(scratch.numL.num, coreOp, scratch.numR.num),
					);
					return parsedOp.baseOp === '!=' ? not4VL(res) : res;
				}
			}
		} else if (fastKind === 'temporal') {
			evalFastTemporalInto(lhsExpr, doc, timeZone, memo, scratch, scratch.tempL);
			if (scratch.tempL.tag !== 'multi') {
				evalFastTemporalInto(rhsExpr, doc, timeZone, memo, scratch, scratch.tempR);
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
							coreOp,
							scratch.tempR.interval!,
						),
					);
					return parsedOp.baseOp === '!=' ? not4VL(res) : res;
				}
			}
		} else {
			evalFastDurationInto(
				lhsExpr,
				doc,
				timeZone,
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
					timeZone,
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
					const cmp = compareFastDurRegs(scratch.durL, coreOp, scratch.durR, memo);
					if (cmp === null) return 'VACUOUS';
					const res = fromBoolean2VL(cmp);
					return parsedOp.baseOp === '!=' ? not4VL(res) : res;
				}
			}
		}
	}

	if (parsedOp.baseOp === 'matches') {
		const lhsOutcomes = evalScalarExprOutcomes(lhsExpr, doc, ctx, activeItem, memo);
		return evaluateMatches4VL(
			compiledRegex,
			buildOperandShape(lhsExpr, lhsOutcomes),
			parsedOp.lhsNullable,
		);
	}

	const rawLhsOutcomes = evalScalarExprOutcomes(lhsExpr, doc, ctx, activeItem, memo);
	const rawRhsOutcomes = evalScalarExprOutcomes(rhsExpr, doc, ctx, activeItem, memo);
	const isPriorityOrd =
		(parsedOp.baseOp === '<' ||
			parsedOp.baseOp === '<=' ||
			parsedOp.baseOp === '>' ||
			parsedOp.baseOp === '>=') &&
		(isCompiledTaskPrioritySubject(lhsExpr) || isCompiledTaskPrioritySubject(rhsExpr));
	const lhsOutcomes = isPriorityOrd ? mapOutcomesToPriorityRank(rawLhsOutcomes) : rawLhsOutcomes;
	const rhsOutcomes = isPriorityOrd ? mapOutcomesToPriorityRank(rawRhsOutcomes) : rawRhsOutcomes;

	const temporalCtx: TemporalCoercionWithUncertainHook = {
		timeZone,
		referenceTimeMs,
		strictUncertainTie,
		onUncertainProbability: ctx?.recordBorderlineUncertain
			? (prob) =>
					ctx.recordBorderlineUncertain!({
						path: doc.file.path,
						basename: doc.file.basename,
						matchProbability: prob,
					})
			: undefined,
	};

	const lhsShape = buildOperandShape(lhsExpr, lhsOutcomes);
	const rhsShape = buildOperandShape(rhsExpr, rhsOutcomes);

	if (
		!parsedOp.lhsNullable &&
		!parsedOp.rhsNullable &&
		!lhsShape.isExplicitSet &&
		!rhsShape.isExplicitSet &&
		(parsedOp.baseOp === '<' ||
			parsedOp.baseOp === '<=' ||
			parsedOp.baseOp === '>' ||
			parsedOp.baseOp === '>=') &&
		lhsOutcomes.length + rhsOutcomes.length > 4 &&
		lhsOutcomes.every(
			(o) =>
				o.state !== 'value' ||
				(o.value.kind !== 'numeric_interval' && o.value.kind !== 'uncertain'),
		) &&
		rhsOutcomes.every(
			(o) =>
				o.state !== 'value' ||
				(o.value.kind !== 'numeric_interval' && o.value.kind !== 'uncertain'),
		)
	) {
		const fastOrd = tryEvalOrderingExtrema4VL(
			lhsOutcomes,
			parsedOp.baseOp,
			rhsOutcomes,
			temporalCtx,
		);
		if (fastOrd !== null) return fastOrd;
	}

	return evaluateUnifiedComparison4VL(parsedOp, lhsShape, rhsShape, temporalCtx);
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
