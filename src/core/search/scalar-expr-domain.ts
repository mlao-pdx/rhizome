import type { CompiledScalarExpr } from './scalar-expr-plan';

export function exprHasUncertainLiteral(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) {
		return expr.outcomes.some((o) => o.state === 'value' && o.value.kind === 'uncertain');
	}
	if (expr.tier === 2) return true;
	switch (expr.kind) {
		case 'subject':
			return false;
		case 'tier3_uncertain':
			return true;
		case 'tier3_binary':
		case 'tier3_range':
			return exprHasUncertainLiteral(expr.lhs) || exprHasUncertainLiteral(expr.rhs);
		case 'tier3_array':
			return expr.elements.some(exprHasUncertainLiteral);
	}
}

export function hasKnownDurationDomain(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) return expr.singleDurationSpan !== null;
	if (expr.tier === 2) return false;
	if (expr.kind === 'subject') {
		return (
			(expr.subject.kind === 'collection_field' || expr.subject.kind === 'item_field') &&
			expr.subject.exprDomain === 'duration'
		);
	}
	if (expr.kind !== 'tier3_binary') return false;
	const op = expr.operator;
	if (op === '%') return false;
	if (op === '*') return hasKnownDurationDomain(expr.lhs) || hasKnownDurationDomain(expr.rhs);
	if (op === '/') return hasKnownDurationDomain(expr.lhs) && hasKnownNumericDomain(expr.rhs);
	if (op === '+') return hasKnownDurationDomain(expr.lhs) && hasKnownDurationDomain(expr.rhs);
	// op === '-'
	return (
		(hasKnownDurationDomain(expr.lhs) && hasKnownDurationDomain(expr.rhs)) ||
		((hasKnownTemporalDomain(expr.lhs) || hasKnownTemporalDomain(expr.rhs)) &&
			!hasKnownDurationDomain(expr.lhs) &&
			!hasKnownDurationDomain(expr.rhs))
	);
}

export function hasKnownNumericDomain(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) return expr.singleNumber !== null;
	if (expr.tier === 2) return false;
	if (expr.kind === 'subject') {
		return (
			(expr.subject.kind === 'property' &&
				!expr.subject.unassigned &&
				expr.subject.propType === 'number') ||
			(expr.subject.kind === 'file_field' && expr.subject.field === 'size') ||
			expr.subject.kind === 'prose_field'
		);
	}
	if (expr.kind !== 'tier3_binary') return false;
	if (expr.operator === '%') return true;
	if (expr.operator === '/') {
		if (hasKnownDurationDomain(expr.lhs) && hasKnownDurationDomain(expr.rhs)) return true;
	}
	return hasKnownNumericDomain(expr.lhs) && hasKnownNumericDomain(expr.rhs);
}

export function hasKnownTemporalDomain(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) return expr.singleInterval !== null;
	if (expr.tier === 2) return false;
	if (expr.kind === 'subject') {
		return (
			(expr.subject.kind === 'property' &&
				!expr.subject.unassigned &&
				(expr.subject.propType === 'date' || expr.subject.propType === 'datetime')) ||
			(expr.subject.kind === 'file_field' &&
				(expr.subject.field === 'created' || expr.subject.field === 'modified'))
		);
	}
	if (expr.kind === 'tier3_range') {
		return hasKnownTemporalDomain(expr.lhs) || hasKnownTemporalDomain(expr.rhs);
	}
	if (expr.kind !== 'tier3_binary') return false;
	if (expr.operator !== '+' && expr.operator !== '-') return false;
	if (hasKnownDurationDomain(expr.rhs) && !hasKnownDurationDomain(expr.lhs)) return true;
	if (
		expr.operator === '+' &&
		hasKnownDurationDomain(expr.lhs) &&
		!hasKnownDurationDomain(expr.rhs)
	) {
		return true;
	}
	return false;
}

export function isFastDurationCandidate(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) {
		if (expr.singleDurationSpan !== null) return true;
		return (
			expr.outcomes.length === 1 &&
			(expr.outcomes[0]!.state === 'vacuous' ||
				expr.outcomes[0]!.state === 'invalid' ||
				expr.outcomes[0]!.state === 'host_vacuous')
		);
	}
	if (expr.tier === 2 || expr.kind !== 'tier3_binary') return false;
	const op = expr.operator;
	if (op === '%') return false;
	if (op === '+') {
		return isFastDurationCandidate(expr.lhs) && isFastDurationCandidate(expr.rhs);
	}
	if (op === '*') {
		return (
			(isFastDurationCandidate(expr.lhs) && isFastNumericCandidate(expr.rhs)) ||
			(isFastNumericCandidate(expr.lhs) && isFastDurationCandidate(expr.rhs))
		);
	}
	if (op === '/') {
		return (
			isFastDurationCandidate(expr.lhs) &&
			hasKnownNumericDomain(expr.rhs) &&
			isFastNumericCandidate(expr.rhs)
		);
	}
	return (
		(isFastDurationCandidate(expr.lhs) && isFastDurationCandidate(expr.rhs)) ||
		((hasKnownTemporalDomain(expr.lhs) || hasKnownTemporalDomain(expr.rhs)) &&
			isFastTemporalCandidate(expr.lhs) &&
			isFastTemporalCandidate(expr.rhs))
	);
}

export function isFastNumericCandidate(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) {
		if (expr.singleNumber !== null) return true;
		return (
			expr.outcomes.length === 1 &&
			(expr.outcomes[0]!.state === 'vacuous' ||
				expr.outcomes[0]!.state === 'invalid' ||
				expr.outcomes[0]!.state === 'host_vacuous')
		);
	}
	if (expr.tier === 2) return false;
	if (expr.kind === 'subject') {
		return (
			(expr.subject.kind === 'property' &&
				(expr.subject.propType === 'number' || expr.subject.unassigned)) ||
			(expr.subject.kind === 'file_field' && expr.subject.field === 'size')
		);
	}
	if (expr.kind !== 'tier3_binary') return false;
	if (
		expr.operator === '/' &&
		isFastDurationCandidate(expr.lhs) &&
		isFastDurationCandidate(expr.rhs)
	) {
		return true;
	}
	return (
		!hasKnownDurationDomain(expr.lhs) &&
		!hasKnownDurationDomain(expr.rhs) &&
		!hasKnownTemporalDomain(expr.lhs) &&
		!hasKnownTemporalDomain(expr.rhs) &&
		isFastNumericCandidate(expr.lhs) &&
		isFastNumericCandidate(expr.rhs)
	);
}

export function isFastTemporalCandidate(expr: CompiledScalarExpr): boolean {
	if (expr.tier === 1) {
		if (expr.singleInterval !== null) return true;
		return (
			expr.outcomes.length === 1 &&
			(expr.outcomes[0]!.state === 'vacuous' ||
				expr.outcomes[0]!.state === 'invalid' ||
				expr.outcomes[0]!.state === 'host_vacuous')
		);
	}
	if (expr.tier === 2) return false;
	if (expr.kind === 'subject') {
		return (
			(expr.subject.kind === 'property' &&
				(expr.subject.propType === 'date' ||
					expr.subject.propType === 'datetime' ||
					expr.subject.unassigned)) ||
			(expr.subject.kind === 'file_field' &&
				(expr.subject.field === 'created' || expr.subject.field === 'modified'))
		);
	}
	if (expr.kind !== 'tier3_binary') return false;
	if (expr.operator !== '+' && expr.operator !== '-') return false;
	if (expr.rhs.tier === 1 && expr.rhs.singleDurationSteps !== null) {
		return isFastTemporalCandidate(expr.lhs);
	}
	if (expr.operator === '+' && expr.lhs.tier === 1 && expr.lhs.singleDurationSteps !== null) {
		return isFastTemporalCandidate(expr.rhs);
	}
	return false;
}
