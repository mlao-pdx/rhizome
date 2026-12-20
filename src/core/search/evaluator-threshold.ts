import { parseComparisonOperator } from './comparison-operator';
import {
	and4VL,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	fromBoolean2VL,
	not4VL,
	or4VL,
	type Truth4VL,
} from './epistemic-4vl';
import type { CompiledSearchNode, CompiledSubjectSpec, ExecutionPlan } from './execution-plan';
import { coerceOutcomeValueToNumber } from './scalar-expr-combine';
import { evalScalarExprOutcomes } from './scalar-expr-eval';
import type { ScalarExprValue } from './scalar-expr-plan-types';
import { evaluateUncertainPairProbability } from './scalar-expr-uncertain';
import { compareScalarExprValues4VL } from './set-interval-values';
import type { TemporalCoercionContext } from './target-coercion';
import type { CalendarShiftMemo } from './temporal-shift';
import type { DocumentEvaluationContext, NormalizedDocument } from './types';
import { parseStaticUncertainLiteral } from '../uncertain/static-uncertain-parser';
import { compareUncertainBooleanThreshold } from '../uncertain/uncertain-comparisons';
import { inflateUncertainSpec, UncertainBoolean } from '../uncertain/uncertain-drops';

export type CrispNodeEvalFn = (
	doc: NormalizedDocument,
	node: CompiledSearchNode,
	plan: ExecutionPlan,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo?: CalendarShiftMemo,
) => Truth4VL;

function evalBareSubjectUncertainBoolean(
	doc: NormalizedDocument,
	subject: CompiledSubjectSpec,
): UncertainBoolean | Truth4VL | null {
	if (subject.kind !== 'property' && subject.kind !== 'classifier') return null;
	const occs =
		subject.kind === 'property'
			? filterOccurrencesByKey(doc.propertyOccurrences, subject.key)
			: filterOccurrencesBySelector(doc.propertyOccurrences, subject.selector);
	let accBool: UncertainBoolean | null = null;
	let sawValid = false;
	let sawInvalid = false;

	for (let i = 0; i < occs.length; i++) {
		const occ = occs[i]!;
		for (let j = 0; j < occ.typedValues.length; j++) {
			const tv = occ.typedValues[j]!;
			if (tv.kind === 'null') continue;
			if (tv.kind === 'invalid') {
				if (
					subject.kind === 'classifier' &&
					subject.wildcardKey &&
					tv.expectedType !== subject.propType
				)
					continue;
				sawInvalid = true;
				continue;
			}
			sawValid = true;
			if (tv.kind === 'checkbox') {
				if (tv.value === true) return 'TRUE';
				continue;
			}
			if (tv.kind === 'uncertain') {
				if (tv.spec.domain === 'boolean') {
					const seed = {
						kind: 'prop' as const,
						docPath: doc.file.path,
						lowerPropertyKey: occ.key,
						occurrenceIndex: i * 1024 + j,
					};
					const inflated = inflateUncertainSpec(tv.spec, seed, {
						timeZone: 'UTC',
						label: occ.key,
					}) as UncertainBoolean;
					accBool = accBool ? accBool.or(inflated) : inflated;
					continue;
				}
				return 'TRUE';
			}
			return 'TRUE';
		}
	}
	if (accBool) return accBool;
	if (!sawValid) return sawInvalid ? 'INVALID' : 'VACUOUS';
	return sawInvalid ? 'INVALID' : 'FALSE';
}

function evalNodeUncertainOr4VL(
	doc: NormalizedDocument,
	node: CompiledSearchNode,
	plan: ExecutionPlan,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo: CalendarShiftMemo | undefined,
	evalCrisp: CrispNodeEvalFn,
): UncertainBoolean | Truth4VL {
	const temporalCtx: TemporalCoercionContext = {
		timeZone: plan.resolvedConfig.timeZone,
		referenceTimeMs: plan.referenceTimeMs,
	};

	switch (node.type) {
		case 'NOT': {
			const inner = evalNodeUncertainOr4VL(
				doc,
				node.child,
				plan,
				ctx,
				activeItem,
				memo,
				evalCrisp,
			);
			return inner instanceof UncertainBoolean ? inner.not() : not4VL(inner);
		}
		case 'LOGICAL': {
			if (node.operator === 'AND') {
				let crispAcc: Truth4VL = 'TRUE';
				let uncAcc: UncertainBoolean | null = null;
				for (let i = 0; i < node.children.length; i++) {
					const sub = evalNodeUncertainOr4VL(
						doc,
						node.children[i]!,
						plan,
						ctx,
						activeItem,
						memo,
						evalCrisp,
					);
					if (sub === 'FALSE') return 'FALSE';
					if (sub instanceof UncertainBoolean) {
						uncAcc = uncAcc ? uncAcc.and(sub) : sub;
					} else {
						crispAcc = and4VL(crispAcc, sub);
					}
				}
				if (crispAcc !== 'TRUE') return crispAcc;
				return uncAcc ?? 'TRUE';
			}
			// OR
			let crispAcc: Truth4VL = 'FALSE';
			let uncAcc: UncertainBoolean | null = null;
			for (let i = 0; i < node.children.length; i++) {
				const sub = evalNodeUncertainOr4VL(
					doc,
					node.children[i]!,
					plan,
					ctx,
					activeItem,
					memo,
					evalCrisp,
				);
				if (sub === 'TRUE') return 'TRUE';
				if (sub instanceof UncertainBoolean) {
					uncAcc = uncAcc ? uncAcc.or(sub) : sub;
				} else {
					crispAcc = or4VL(crispAcc, sub);
				}
			}
			if (uncAcc) return uncAcc;
			return crispAcc;
		}
		case 'PREDICATE': {
			if (node.kind === 'bare') {
				const bare = evalBareSubjectUncertainBoolean(doc, node.subject);
				if (bare !== null) return bare;
				return evalCrisp(doc, node, plan, ctx, activeItem, memo);
			}
			if (node.kind !== 'compare') {
				return evalCrisp(doc, node, plan, ctx, activeItem, memo);
			}
			const parsedOp = parseComparisonOperator(node.operator);
			if (!parsedOp || parsedOp.baseOp === 'matches') {
				return evalCrisp(doc, node, plan, ctx, activeItem, memo);
			}
			const lOut = evalScalarExprOutcomes(node.lhs, doc, ctx, activeItem, memo);
			const rOut = evalScalarExprOutcomes(node.rhs, doc, ctx, activeItem, memo);
			const upgradeTextUncertain = (v: ScalarExprValue, sideIdx: number): ScalarExprValue => {
				if (v.kind !== 'text') return v;
				const p = parseStaticUncertainLiteral(v.value, {
					timeZone: temporalCtx.timeZone,
				});
				if (!p.ok) return v;
				return {
					kind: 'uncertain',
					spec: p.spec,
					seedTuple: {
						kind: 'prop',
						docPath: doc.file.path,
						lowerPropertyKey: 'text_uncertain',
						occurrenceIndex: sideIdx,
					},
					drop: null,
					raw: v.value,
				};
			};

			const lHasInvalid = lOut.some((o) => o.state === 'invalid');
			const rHasInvalid = rOut.some((o) => o.state === 'invalid');
			if (lHasInvalid || rHasInvalid) return 'INVALID';

			const lVals = lOut
				.filter((o): o is Extract<typeof o, { state: 'value' }> => o.state === 'value')
				.map((o, i) => upgradeTextUncertain(o.value, i));
			const rVals = rOut
				.filter((o): o is Extract<typeof o, { state: 'value' }> => o.state === 'value')
				.map((o, i) => upgradeTextUncertain(o.value, 1024 + i));

			if (lVals.length === 0 || rVals.length === 0) {
				const lVac = lVals.length === 0;
				const rVac = rVals.length === 0;
				if ((lVac && !parsedOp.lhsNullable) || (rVac && !parsedOp.rhsNullable)) {
					return 'VACUOUS';
				}
				return UncertainBoolean.constant(true);
			}

			const hasUnc =
				lVals.some((v) => v.kind === 'uncertain') ||
				rVals.some((v) => v.kind === 'uncertain');
			if (!hasUnc) {
				return evalCrisp(doc, node, plan, ctx, activeItem, memo);
			}

			const coreOp = parsedOp.baseOp === '!=' ? '==' : parsedOp.baseOp;
			let combinedUb: UncertainBoolean | null = null;
			for (const lv of lVals) {
				for (const rv of rVals) {
					if (lv.kind === 'uncertain' || rv.kind === 'uncertain') {
						const probRes = evaluateUncertainPairProbability(
							coreOp,
							lv,
							rv,
							temporalCtx,
							0.5,
							false,
							true,
						);
						if (!probRes.ok) return probRes.state;
						const pairUb =
							probRes.uncertainBool ?? UncertainBoolean.constant(probRes.passed);
						combinedUb = combinedUb ? combinedUb.or(pairUb) : pairUb;
					} else {
						const crispT = compareScalarExprValues4VL(coreOp, lv, rv, temporalCtx);
						if (crispT === 'INVALID') return 'INVALID';
						if (crispT === 'TRUE') {
							combinedUb = UncertainBoolean.constant(true);
						} else if (crispT === 'FALSE') {
							const fUb = UncertainBoolean.constant(false);
							combinedUb = combinedUb ? combinedUb.or(fUb) : fUb;
						}
					}
				}
			}
			if (!combinedUb) return evalCrisp(doc, node, plan, ctx, activeItem, memo);
			return parsedOp.baseOp === '!=' ? combinedUb.not() : combinedUb;
		}
		default:
			return evalCrisp(doc, node, plan, ctx, activeItem, memo);
	}
}

export function evalThresholdCompareNode4VL(
	doc: NormalizedDocument,
	node: Extract<CompiledSearchNode, { type: 'THRESHOLD_COMPARE' }>,
	plan: ExecutionPlan,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo: CalendarShiftMemo | undefined,
	evalCrisp: CrispNodeEvalFn,
): Truth4VL {
	const tOutcomes = evalScalarExprOutcomes(node.threshold, doc, ctx, activeItem, memo);
	if (tOutcomes.some((o) => o.state === 'invalid')) return 'INVALID';
	const tVal = tOutcomes.find((o) => o.state === 'value');
	if (!tVal || tVal.state !== 'value') return 'VACUOUS';
	const threshNum =
		tVal.value.kind !== 'uncertain' ? coerceOutcomeValueToNumber(tVal.value) : null;
	if (threshNum === null || !Number.isFinite(threshNum)) return 'INVALID';

	const condOut = evalNodeUncertainOr4VL(
		doc,
		node.condition,
		plan,
		ctx,
		activeItem,
		memo,
		evalCrisp,
	);
	if (condOut === 'VACUOUS' || condOut === 'INVALID') return condOut;
	const ub =
		condOut instanceof UncertainBoolean
			? condOut
			: UncertainBoolean.constant(condOut === 'TRUE');
	return fromBoolean2VL(
		compareUncertainBooleanThreshold(ub, node.operator, threshNum, node.conditionOnLeft),
	);
}

export { evalBareSubjectUncertainBoolean };
