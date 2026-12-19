import type { InferredExprInfo, ScalarValidationEnv } from './scalar-expr-validator-subject';
import type {
	PredicateNode,
	QueryBaseComparisonOperator,
	QueryComparisonOperator,
	QueryScalarExpr,
} from './types';

function isSetCapableSubject(expr: QueryScalarExpr): boolean {
	if (expr.kind !== 'subject') return false;
	const s = expr.subject;
	return (
		s.kind === 'string_collection' ||
		s.kind === 'object_collection' ||
		s.kind === 'collection_field' ||
		s.kind === 'property' ||
		s.kind === 'classifier'
	);
}

/**
 * Validates array literals and `in` / `contains` / `overlaps` operators, returning `true` when
 * the comparison predicate has been completely validated.
 */
export function validateSetOrIntervalPredicateOps(
	node: PredicateNode,
	operator: QueryComparisonOperator,
	baseOp: QueryBaseComparisonOperator,
	lhs: QueryScalarExpr,
	rhs: QueryScalarExpr,
	L: InferredExprInfo,
	R: InferredExprInfo,
	isOrdering: boolean,
	env: ScalarValidationEnv,
): boolean {
	if (L.domain === 'array' || R.domain === 'array') {
		if (isOrdering) {
			const arr = L.domain === 'array' ? L : R;
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Ordering operator "${operator}" cannot be applied to array literal "${arr.label}".`,
				hint: 'Use "in", "contains", "overlaps", or "==" to compare sets.',
				span: node.span ?? arr.span,
			});
			env.invalidPredicateNodes.add(node);
			return true;
		}
		for (const [arrSide, peerSide] of [[L, R] as const, [R, L] as const]) {
			if (
				arrSide.domain === 'array' &&
				!arrSide.isHeterogeneousArray &&
				arrSide.arrayElementDomain &&
				peerSide.domain !== 'array' &&
				peerSide.domain !== 'open' &&
				peerSide.domain !== 'null' &&
				arrSide.arrayElementDomain !== peerSide.domain
			) {
				const yearOk =
					arrSide.arrayElementDomain === 'temporal' && peerSide.isFourDigitYear;
				if (!yearOk) {
					env.diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `Homogeneous ${arrSide.arrayElementDomain} array "${arrSide.label}" cannot be compared against ${peerSide.propType ?? peerSide.domain} expression "${peerSide.label}".`,
						hint: null,
						span: arrSide.span ?? node.span ?? null,
					});
					env.invalidPredicateNodes.add(node);
					return true;
				}
			}
		}
		return true;
	}

	if (baseOp === 'in' || baseOp === 'contains') {
		const container = baseOp === 'in' ? R : L;
		const member = baseOp === 'in' ? L : R;
		if (member.domain === 'duration' || container.domain === 'duration') {
			const dur = member.domain === 'duration' ? member : container;
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Duration "${dur.label}" cannot be used with "${operator}".`,
				hint: null,
				span: dur.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
			return true;
		}
		if (container.domain === 'checkbox') {
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Operator "${operator}" is not valid for checkbox/boolean "${container.label}".`,
				hint: 'Use "==" for equality.',
				span: node.span ?? container.span,
			});
			env.invalidPredicateNodes.add(node);
			return true;
		}
		const containerExpr = baseOp === 'in' ? rhs : lhs;
		if (
			container.domain === 'number' &&
			!container.isInterval &&
			!(
				container.isFourDigitYear &&
				(member.domain === 'temporal' || member.domain === 'open')
			) &&
			!isSetCapableSubject(containerExpr)
		) {
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Operator "${operator}" requires a range ("a..b"), array ("[... ]"), or text/collection container (got scalar number "${container.label}").`,
				hint: 'Use "==" for equality or "a..b" for a numeric range.',
				span: node.span ?? container.span,
			});
			env.invalidPredicateNodes.add(node);
			return true;
		}
		if (
			container.domain !== 'open' &&
			member.domain !== 'open' &&
			container.domain !== 'null' &&
			member.domain !== 'null' &&
			container.domain !== member.domain &&
			!(
				(container.domain === 'temporal' && member.isFourDigitYear) ||
				(member.domain === 'temporal' && container.isFourDigitYear)
			)
		) {
			env.diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Unquoted ${member.domain} "${member.label}" cannot be used with "${operator}" against ${container.propType ?? container.domain} "${container.label}".`,
				hint:
					container.domain === 'text'
						? `Wrap "${member.label}" in quotes or use "==" for equality.`
						: null,
				span: member.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
		}
		return true;
	}

	if (baseOp === 'overlaps') {
		for (const [side, rawSide] of [[L, lhs] as const, [R, rhs] as const]) {
			if (side.domain === 'duration' || side.domain === 'checkbox') {
				env.diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Operator "${operator}" cannot be applied to ${side.domain} "${side.label}".`,
					hint: null,
					span: side.span ?? node.span ?? null,
				});
				env.invalidPredicateNodes.add(node);
				return true;
			}
			const peerSide = side === L ? R : L;
			const isYearAgainstTemporal =
				side.domain === 'number' &&
				side.isFourDigitYear &&
				(peerSide.domain === 'temporal' || peerSide.domain === 'open');
			if (
				(side.domain === 'number' || side.domain === 'text') &&
				!side.isInterval &&
				!isYearAgainstTemporal &&
				!isSetCapableSubject(rawSide)
			) {
				env.diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Operator "${operator}" requires intervals ("a..b", "@thisweek") or sets/collections (got scalar ${side.domain} "${side.label}").`,
					hint: 'Wrap scalars in "[...]" or use "a..b" / "in" / "==".',
					span: side.span ?? node.span ?? null,
				});
				env.invalidPredicateNodes.add(node);
				return true;
			}
		}
		if (
			L.domain !== 'open' &&
			R.domain !== 'open' &&
			L.domain !== 'null' &&
			R.domain !== 'null' &&
			L.domain !== R.domain &&
			!(
				(L.domain === 'temporal' && R.isFourDigitYear) ||
				(R.domain === 'temporal' && L.isFourDigitYear)
			)
		) {
			env.diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Cannot check overlap between ${L.domain} "${L.label}" and ${R.domain} "${R.label}".`,
				hint: null,
				span: node.span ?? L.span,
			});
			env.invalidPredicateNodes.add(node);
		}
		return true;
	}

	return false;
}
