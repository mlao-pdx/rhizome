import type { CompiledSearchNode } from './execution-plan';
import type { ObjectCollectionName } from './collection-schema';
import { parseComparisonOperator } from './comparison-operator';
import { classifyEmptyComparisonLowering } from './epistemic-4vl';
import type { QueryImportsMap } from './import-reference';
import { validateRegexLiteral } from './literals';
import {
	exprHasUncertainLiteral,
	hasKnownDurationDomain,
	hasKnownNumericDomain,
	hasKnownTemporalDomain,
	isFastDurationCandidate,
	isFastNumericCandidate,
	isFastTemporalCandidate,
} from './scalar-expr-eval';
import {
	classifyStaticScalarExprDomain,
	compileScalarExpr,
	compileSubjectPlan,
	domainHintToPropType,
} from './scalar-expr-plan';
import type {
	NormalizedDocument,
	QueryComparisonOperator,
	QueryScalarExpr,
	ResolvedEngineConfig,
} from './types';

export function compileComparePredicatePlan(
	lhs: QueryScalarExpr,
	operator: QueryComparisonOperator,
	rhs: QueryScalarExpr,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	collectionCtx: ObjectCollectionName | null,
	imports?: QueryImportsMap,
): CompiledSearchNode {
	if (operator === '==' || operator === '!=') {
		for (const [subjSide, otherSide] of [[lhs, rhs] as const, [rhs, lhs] as const]) {
			if (
				subjSide.kind === 'subject' &&
				(otherSide.kind === 'null' ||
					(otherSide.kind === 'string' && otherSide.value === ''))
			) {
				const compiledSubj = compileSubjectPlan(
					subjSide.subject,
					null,
					resolvedConfig,
					referenceTimeMs,
					collectionCtx,
				).subject;
				const effType =
					(compiledSubj.kind === 'property' || compiledSubj.kind === 'classifier') &&
					compiledSubj.unassigned
						? 'text'
						: 'propType' in compiledSubj
							? compiledSubj.propType
							: 'multitext';
				const low = classifyEmptyComparisonLowering(operator, otherSide, effType);
				if (low.kind === 'epistemic_null') {
					return {
						type: 'PREDICATE',
						kind: 'epistemic',
						subject: compiledSubj,
						state: 'null',
						negated: low.negated,
					};
				}
			}
		}
		if (lhs.kind === 'null' || rhs.kind === 'null') {
			const nonNullSide = lhs.kind === 'null' ? rhs : lhs;
			return {
				type: 'PREDICATE',
				kind: 'null_expr',
				expr: compileScalarExpr(
					nonNullSide,
					null,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					collectionCtx,
					undefined,
					imports,
				),
				negated: operator === '!=',
			};
		}
	}

	const lhsDom = classifyStaticScalarExprDomain(rhs, resolvedConfig, collectionCtx);
	const rhsDom = classifyStaticScalarExprDomain(lhs, resolvedConfig, collectionCtx);
	const lhsHint = domainHintToPropType(lhsDom);
	const rhsHint = domainHintToPropType(rhsDom);
	const compiledLhs = compileScalarExpr(
		lhs,
		lhsHint,
		resolvedConfig,
		referenceTimeMs,
		hostDoc,
		collectionCtx,
		lhsDom,
		imports,
	);

	const parsedOp = parseComparisonOperator(operator);
	if (parsedOp?.baseOp === 'matches') {
		if (rhs.kind !== 'regex') throw new Error('Non-regex RHS reached matches plan.');
		const rx = validateRegexLiteral(rhs.pattern, rhs.flags);
		if (rx === null) throw new Error(`Invalid regex literal "${rhs.raw}" in plan.`);
		return {
			type: 'PREDICATE',
			kind: 'compare',
			lhs: compiledLhs,
			operator,
			rhs: compiledLhs,
			compiledRegex: rx,
			fastKind: 'none',
		};
	}

	const compiledRhs = compileScalarExpr(
		rhs,
		rhsHint,
		resolvedConfig,
		referenceTimeMs,
		hostDoc,
		collectionCtx,
		rhsDom,
		imports,
	);

	let fastKind: 'numeric' | 'temporal' | 'duration' | 'none' = 'none';
	if (
		collectionCtx === null &&
		parsedOp &&
		!parsedOp.lhsNullable &&
		!parsedOp.rhsNullable &&
		parsedOp.baseOp !== 'in' &&
		parsedOp.baseOp !== 'contains' &&
		parsedOp.baseOp !== 'overlaps' &&
		!exprHasUncertainLiteral(compiledLhs) &&
		!exprHasUncertainLiteral(compiledRhs)
	) {
		if (
			(hasKnownNumericDomain(compiledLhs) || hasKnownNumericDomain(compiledRhs)) &&
			isFastNumericCandidate(compiledLhs) &&
			isFastNumericCandidate(compiledRhs)
		) {
			fastKind = 'numeric';
		} else if (
			(hasKnownTemporalDomain(compiledLhs) || hasKnownTemporalDomain(compiledRhs)) &&
			isFastTemporalCandidate(compiledLhs) &&
			isFastTemporalCandidate(compiledRhs)
		) {
			fastKind = 'temporal';
		} else if (
			(hasKnownDurationDomain(compiledLhs) || hasKnownDurationDomain(compiledRhs)) &&
			isFastDurationCandidate(compiledLhs) &&
			isFastDurationCandidate(compiledRhs)
		) {
			fastKind = 'duration';
		}
	}

	return {
		type: 'PREDICATE',
		kind: 'compare',
		lhs: compiledLhs,
		operator,
		rhs: compiledRhs,
		compiledRegex: null,
		fastKind,
	};
}
