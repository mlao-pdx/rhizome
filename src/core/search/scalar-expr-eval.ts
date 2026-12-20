export {
	evalGeneralCompare4VL,
	evalGeneralNullCheck2VL,
	tryEvalOrderingExtrema4VL,
} from './scalar-expr-compare-4vl';
export {
	exprHasUncertainLiteral,
	hasKnownDurationDomain,
	hasKnownNumericDomain,
	hasKnownTemporalDomain,
	isFastDurationCandidate,
	isFastNumericCandidate,
	isFastTemporalCandidate,
} from './scalar-expr-domain';
export {
	entriesToOutcomes,
	evalScalarExprOutcomes,
	evalSubjectOutcomes,
	rawScalarToTypedEntries,
} from './scalar-expr-outcomes';
export {
	createEvaluationScratch,
	type EvaluationScratch,
	getOrCreateEvaluationScratch,
} from './scalar-expr-scratch';
