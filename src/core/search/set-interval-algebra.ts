import { and4VL, not4VL, reduceElementTruths4VL, type Truth4VL } from './epistemic-4vl';
import type { ScalarExprValue } from './scalar-expr-plan-types';
import {
	compareNumericIntervals,
	compareScalarExprValues4VL,
	type SetIntervalOperandShape,
	type TemporalCoercionWithUncertainHook,
} from './set-interval-values';
import type { ParsedComparisonOperator, QueryBaseComparisonOperator } from './types';

export { compareNumericIntervals, compareScalarExprValues4VL, type SetIntervalOperandShape };

interface PartitionedOutcomes {
	readonly values: readonly ScalarExprValue[];
	readonly hasInvalid: boolean;
	readonly hasVacuous: boolean;
	readonly hasHostOrQueryEmpty: boolean;
	readonly epistemicState: 'value' | 'vacuous' | 'invalid' | 'empty_closed';
}

function isStringCollectionShape(opnd: SetIntervalOperandShape, p: PartitionedOutcomes): boolean {
	return (
		opnd.isCollection &&
		!opnd.isExplicitSet &&
		p.values.length > 0 &&
		p.values.every((v) => v.kind === 'text')
	);
}

function partitionOutcomes(opnd: SetIntervalOperandShape): PartitionedOutcomes {
	const values: ScalarExprValue[] = [];
	let hasInvalid = false;
	let hasVacuous = false;
	let hasHostOrQueryEmpty = false;

	for (let i = 0; i < opnd.outcomes.length; i++) {
		const o = opnd.outcomes[i]!;
		if (o.state === 'value') {
			values.push(o.value);
		} else if (o.state === 'invalid') {
			hasInvalid = true;
		} else if (o.state === 'host_vacuous' || o.state === 'query_empty') {
			hasHostOrQueryEmpty = true;
		} else {
			hasVacuous = true;
		}
	}

	if (values.length === 0) {
		if (hasInvalid) {
			return {
				values,
				hasInvalid,
				hasVacuous,
				hasHostOrQueryEmpty,
				epistemicState: 'invalid',
			};
		}
		if (opnd.closedWorld && !hasHostOrQueryEmpty && !hasVacuous) {
			return {
				values,
				hasInvalid,
				hasVacuous,
				hasHostOrQueryEmpty,
				epistemicState: 'empty_closed',
			};
		}
		return {
			values,
			hasInvalid,
			hasVacuous,
			hasHostOrQueryEmpty,
			epistemicState: 'vacuous',
		};
	}

	return {
		values,
		hasInvalid,
		hasVacuous,
		hasHostOrQueryEmpty,
		epistemicState: 'value',
	};
}

function evalScalarMemberOfSet(
	needle: ScalarExprValue,
	haystack: PartitionedOutcomes,
	temporalCtx: TemporalCoercionWithUncertainHook,
	suppressCrossFamilyInvalid: boolean,
): Truth4VL {
	if (haystack.values.length === 0) {
		if (haystack.epistemicState === 'invalid') return 'INVALID';
		if (haystack.epistemicState === 'empty_closed') return 'FALSE';
		return 'VACUOUS';
	}
	const truths: Truth4VL[] = [];
	for (let j = 0; j < haystack.values.length; j++) {
		const t = compareScalarExprValues4VL('==', needle, haystack.values[j]!, temporalCtx, {
			suppressCrossFamilyInvalid,
		});
		if (t === 'TRUE') return 'TRUE';
		truths.push(t);
	}
	if (haystack.hasInvalid) truths.push('INVALID');
	return reduceElementTruths4VL(truths);
}

function evalSubset4VL(
	A: SetIntervalOperandShape,
	pA: PartitionedOutcomes,
	B: SetIntervalOperandShape,
	pB: PartitionedOutcomes,
	temporalCtx: TemporalCoercionWithUncertainHook,
): Truth4VL {
	const suppressCrossFamily = Boolean(
		A.isHeterogeneousArrayLiteral || B.isHeterogeneousArrayLiteral,
	);
	if (pA.values.length === 0) {
		if (pA.epistemicState === 'invalid') return 'INVALID';
		if (pA.epistemicState === 'vacuous' && !A.isExplicitSet) return 'VACUOUS';
		if (pB.epistemicState === 'invalid') return 'INVALID';
		if (pB.epistemicState === 'vacuous' && !B.isExplicitSet) return 'VACUOUS';
		return 'TRUE';
	}

	let acc: Truth4VL = pA.hasInvalid ? 'INVALID' : 'TRUE';
	for (let i = 0; i < pA.values.length; i++) {
		const memberTruth = evalScalarMemberOfSet(
			pA.values[i]!,
			pB,
			temporalCtx,
			suppressCrossFamily,
		);
		acc = and4VL(acc, memberTruth);
		if (acc === 'FALSE') return 'FALSE';
	}
	return acc;
}

function evalExistentialPairwise4VL(
	coreOp: Exclude<QueryBaseComparisonOperator, '!=' | 'matches'>,
	pL: PartitionedOutcomes,
	pR: PartitionedOutcomes,
	temporalCtx: TemporalCoercionWithUncertainHook,
	suppressCrossFamily: boolean,
): Truth4VL {
	if (pL.values.length === 0 || pR.values.length === 0) {
		if (pL.hasInvalid || pR.hasInvalid) return 'INVALID';
		return 'FALSE';
	}
	const pairTruths: Truth4VL[] = [];
	for (let i = 0; i < pL.values.length; i++) {
		for (let j = 0; j < pR.values.length; j++) {
			const t = compareScalarExprValues4VL(
				coreOp,
				pL.values[i]!,
				pR.values[j]!,
				temporalCtx,
				{
					suppressCrossFamilyInvalid: suppressCrossFamily,
				},
			);
			if (t === 'TRUE') return 'TRUE';
			pairTruths.push(t);
		}
	}
	if (pL.hasInvalid || pR.hasInvalid) pairTruths.push('INVALID');
	return reduceElementTruths4VL(pairTruths);
}

/**
 * Evaluates Rhizome's unified `{==, !=, <, <=, >, >=, in, contains, overlaps}` algebra with
 * 4-step nullable `?` guard semantics.
 */
export function evaluateUnifiedComparison4VL(
	parsedOp: ParsedComparisonOperator,
	lhs: SetIntervalOperandShape,
	rhs: SetIntervalOperandShape,
	temporalCtx: TemporalCoercionWithUncertainHook,
): Truth4VL {
	const pL = partitionOutcomes(lhs);
	const pR = partitionOutcomes(rhs);

	if (pL.epistemicState === 'invalid' || pR.epistemicState === 'invalid') {
		return 'INVALID';
	}

	const lhsIsVacuous = pL.epistemicState === 'vacuous' && !lhs.isExplicitSet;
	const rhsIsVacuous = pR.epistemicState === 'vacuous' && !rhs.isExplicitSet;

	if ((!parsedOp.lhsNullable && lhsIsVacuous) || (!parsedOp.rhsNullable && rhsIsVacuous)) {
		const unmarkedLhsQueryEmpty =
			!parsedOp.lhsNullable &&
			lhsIsVacuous &&
			lhs.outcomes.length > 0 &&
			lhs.outcomes.every((o) => o.state === 'query_empty');
		const unmarkedRhsQueryEmpty =
			!parsedOp.rhsNullable &&
			rhsIsVacuous &&
			rhs.outcomes.length > 0 &&
			rhs.outcomes.every((o) => o.state === 'query_empty');
		if (!unmarkedLhsQueryEmpty && !unmarkedRhsQueryEmpty) {
			return 'VACUOUS';
		}
		const peerClosed = unmarkedLhsQueryEmpty ? rhs.closedWorld : lhs.closedWorld;
		const peerVacuous = unmarkedLhsQueryEmpty
			? !parsedOp.rhsNullable && rhsIsVacuous
			: !parsedOp.lhsNullable && lhsIsVacuous;
		if (!peerClosed || peerVacuous) return 'VACUOUS';
		return parsedOp.baseOp === '!=' ? 'TRUE' : 'FALSE';
	}

	if ((parsedOp.lhsNullable && lhsIsVacuous) || (parsedOp.rhsNullable && rhsIsVacuous)) {
		return 'TRUE';
	}

	const baseOp = parsedOp.baseOp;
	if (baseOp === 'matches') return 'INVALID';

	const effectiveTemporalCtx: TemporalCoercionWithUncertainHook =
		baseOp === '!='
			? { ...temporalCtx, strictUncertainTie: !temporalCtx.strictUncertainTie }
			: temporalCtx;

	const coreOp: Exclude<QueryBaseComparisonOperator, '!=' | 'matches'> =
		baseOp === '!=' ? '==' : baseOp;
	const suppressCrossFamily = Boolean(
		lhs.isHeterogeneousArrayLiteral || rhs.isHeterogeneousArrayLiteral,
	);
	const lhsIsSet = lhs.isExplicitSet || lhs.isCollection;
	const rhsIsSet = rhs.isExplicitSet || rhs.isCollection;

	let truth: Truth4VL;

	if (
		coreOp === '==' &&
		(lhs.isExplicitSet || rhs.isExplicitSet || (lhs.isCollection && rhs.isCollection))
	) {
		const subAB = evalSubset4VL(lhs, pL, rhs, pR, effectiveTemporalCtx);
		const subBA = evalSubset4VL(rhs, pR, lhs, pL, effectiveTemporalCtx);
		truth = and4VL(subAB, subBA);
	} else if (coreOp === 'in' && (rhs.isExplicitSet || lhs.isExplicitSet)) {
		truth = evalSubset4VL(lhs, pL, rhs, pR, effectiveTemporalCtx);
	} else if (coreOp === 'contains' && (lhs.isExplicitSet || rhs.isExplicitSet)) {
		truth = evalSubset4VL(rhs, pR, lhs, pL, effectiveTemporalCtx);
	} else if (coreOp === 'in' && rhs.isCollection) {
		truth = evalSubset4VL(lhs, pL, rhs, pR, effectiveTemporalCtx);
		if (truth === 'FALSE' && !lhs.isExplicitSet && isStringCollectionShape(rhs, pR)) {
			truth = pL.values.every((lv) =>
				pR.values.some(
					(rv) =>
						compareScalarExprValues4VL('in', lv, rv, effectiveTemporalCtx, {
							suppressCrossFamilyInvalid: suppressCrossFamily,
						}) === 'TRUE',
				),
			)
				? 'TRUE'
				: 'FALSE';
		}
	} else if (coreOp === 'contains' && lhs.isCollection) {
		truth = evalSubset4VL(rhs, pR, lhs, pL, effectiveTemporalCtx);
		if (truth === 'FALSE' && !rhs.isExplicitSet && isStringCollectionShape(lhs, pL)) {
			truth = pR.values.every((rv) =>
				pL.values.some(
					(lv) =>
						compareScalarExprValues4VL('contains', lv, rv, effectiveTemporalCtx, {
							suppressCrossFamilyInvalid: suppressCrossFamily,
						}) === 'TRUE',
				),
			)
				? 'TRUE'
				: 'FALSE';
		}
	} else if (coreOp === 'overlaps') {
		const bothIntervalCapable =
			!lhs.isExplicitSet &&
			!rhs.isExplicitSet &&
			!lhs.isCollection &&
			!rhs.isCollection &&
			pL.values.every(
				(v) =>
					v.kind === 'temporal' ||
					v.kind === 'numeric_interval' ||
					v.kind === 'uncertain',
			) &&
			pR.values.every(
				(v) =>
					v.kind === 'temporal' ||
					v.kind === 'numeric_interval' ||
					v.kind === 'uncertain',
			);
		if (bothIntervalCapable && pL.values.length > 0 && pR.values.length > 0) {
			truth = evalExistentialPairwise4VL(
				coreOp,
				pL,
				pR,
				effectiveTemporalCtx,
				suppressCrossFamily,
			);
		} else if (!lhsIsSet && !rhsIsSet && pL.values.length <= 1 && pR.values.length <= 1) {
			truth = evalExistentialPairwise4VL(
				coreOp,
				pL,
				pR,
				effectiveTemporalCtx,
				suppressCrossFamily,
			);
		} else if (pL.values.length === 0 || pR.values.length === 0) {
			truth = pL.hasInvalid || pR.hasInvalid ? 'INVALID' : 'FALSE';
		} else {
			const pairTruths: Truth4VL[] = [];
			let matched = false;
			for (let i = 0; i < pL.values.length && !matched; i++) {
				for (let j = 0; j < pR.values.length; j++) {
					const t = compareScalarExprValues4VL(
						'==',
						pL.values[i]!,
						pR.values[j]!,
						effectiveTemporalCtx,
						{ suppressCrossFamilyInvalid: suppressCrossFamily },
					);
					if (t === 'TRUE') {
						matched = true;
						break;
					}
					pairTruths.push(t);
				}
			}
			truth = matched
				? 'TRUE'
				: reduceElementTruths4VL(
						pL.hasInvalid || pR.hasInvalid ? [...pairTruths, 'INVALID'] : pairTruths,
					);
		}
	} else {
		if (lhs.isExplicitSet || rhs.isExplicitSet) return 'INVALID';
		truth = evalExistentialPairwise4VL(
			coreOp,
			pL,
			pR,
			effectiveTemporalCtx,
			suppressCrossFamily,
		);
	}

	return baseOp === '!=' ? not4VL(truth) : truth;
}
