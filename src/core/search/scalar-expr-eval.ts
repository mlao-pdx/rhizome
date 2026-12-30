export { evalGeneralCompare4VL, evalGeneralNullCheck2VL } from './scalar-expr-compare-4vl';
export {
	exprHasUncertainLiteral,
	hasKnownDurationDomain,
	hasKnownNumericDomain,
	hasKnownTemporalDomain,
	isFastDurationCandidate,
	isFastNumericCandidate,
	isFastTemporalCandidate,
} from './scalar-expr-domain';
export { evalScalarExprOutcomes, rawScalarToTypedEntries } from './scalar-expr-outcomes';
