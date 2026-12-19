import {
	checkHostCoercionWarning,
	type InferredExprInfo,
	type ScalarStaticDomain,
	type ScalarValidationEnv,
} from './scalar-expr-validator-subject';
import type {
	ObsidianPropertyType,
	PredicateNode,
	QueryArithmeticOperator,
	SourceSpan,
} from './types';

type MakeInfoFn = (
	domain: ScalarStaticDomain,
	propType?: ObsidianPropertyType | null,
	extra?: Partial<InferredExprInfo>,
) => InferredExprInfo;

export function inferBinaryScalarExprInfo(
	op: QueryArithmeticOperator,
	L: InferredExprInfo,
	R: InferredExprInfo,
	label: string,
	span: SourceSpan | null,
	node: PredicateNode,
	env: ScalarValidationEnv,
	make: MakeInfoFn,
): InferredExprInfo {
	if (op === '%') {
		if (L.isInterval || R.isInterval || L.domain === 'array' || R.domain === 'array') {
			const bad = L.isInterval || L.domain === 'array' ? L : R;
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Arithmetic operator "%" requires scalar numeric operands (cannot apply to "${bad.label}").`,
				hint: null,
				span: bad.span ?? span,
			});
			env.invalidPredicateNodes.add(node);
			return make('error');
		}
		const lOk = L.domain === 'number' || (L.domain === 'open' && !L.canBeDuration);
		const rOk = R.domain === 'number' || (R.domain === 'open' && !R.canBeDuration);
		if (L.domain === 'duration' || R.domain === 'duration' || !lOk || !rOk) {
			const bad = L.domain === 'duration' || !lOk ? L : R;
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Arithmetic operator "%" requires numeric operands (cannot apply to "${bad.label}").`,
				hint: null,
				span: bad.span ?? span,
			});
			env.invalidPredicateNodes.add(node);
			return make('error');
		}
		if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'number', label, env);
		if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'number', label, env);
		return make('number', 'number');
	}

	if (op === '*' || op === '/') {
		for (const side of [L, R]) {
			if (
				side.isInterval ||
				side.domain === 'array' ||
				side.domain === 'null' ||
				side.domain === 'checkbox' ||
				side.domain === 'temporal' ||
				side.domain === 'text' ||
				side.domain === 'regex'
			) {
				env.diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Arithmetic operator "${op}" cannot be applied to ${side.domain} operand "${side.label}".`,
					hint: null,
					span: side.span ?? span,
				});
				env.invalidPredicateNodes.add(node);
				return make('error');
			}
		}

		if (op === '*') {
			if (L.domain === 'duration' && R.domain === 'duration') {
				env.diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Cannot multiply two duration expressions ("${L.label} * ${R.label}").`,
					hint: `Divide two durations ("${L.label} / ${R.label}") to cancel units into a number, or scale a duration by a number.`,
					span,
				});
				env.invalidPredicateNodes.add(node);
				return make('error');
			}
			if (L.domain === 'duration' || R.domain === 'duration') {
				const numPeer = L.domain === 'duration' ? R : L;
				if (numPeer.hostExpr) {
					checkHostCoercionWarning(numPeer.hostExpr, 'number', label, env);
				}
				return make('duration', null, { canBeDuration: true });
			}
			if (L.canBeDuration || R.canBeDuration) {
				return make('open', null, { canBeDuration: true });
			}
			if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'number', label, env);
			if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'number', label, env);
			return make('number', 'number');
		}

		// op === '/'
		if (R.domain === 'duration') {
			if (L.domain === 'number') {
				env.diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Cannot divide numeric expression "${L.label}" by duration "${R.label}".`,
					hint: null,
					span,
				});
				env.invalidPredicateNodes.add(node);
				return make('error');
			}
			return make('number', 'number');
		}
		if (L.domain === 'duration') {
			if (R.domain === 'number') {
				return make('duration', null, { canBeDuration: true });
			}
			if (R.hostExpr) {
				checkHostCoercionWarning(R.hostExpr, 'number', label, env);
			}
			return make('open', null, { canBeDuration: true });
		}
		if (L.canBeDuration || R.canBeDuration) {
			return make('open', null, { canBeDuration: true });
		}
		if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'number', label, env);
		if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'number', label, env);
		return make('number', 'number');
	}

	for (const side of [L, R]) {
		if (
			(side.isInterval && side.domain === 'number') ||
			side.domain === 'array' ||
			side.domain === 'null' ||
			side.domain === 'checkbox' ||
			side.domain === 'text' ||
			side.domain === 'regex'
		) {
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Operator "${op}" cannot be applied to ${side.domain} operand "${side.label}".`,
				hint:
					op === '+' && side.domain === 'text'
						? 'String concatenation is not supported in queries; use template filters ("append") when rendering.'
						: null,
				span: side.span ?? span,
			});
			env.invalidPredicateNodes.add(node);
			return make('error');
		}
	}

	if (
		op === '+' &&
		((L.domain === 'temporal' &&
			(R.domain === 'temporal' ||
				(R.domain === 'open' && !R.canBeDuration) ||
				R.isFourDigitYear)) ||
			(R.domain === 'temporal' &&
				((L.domain === 'open' && !L.canBeDuration) || L.isFourDigitYear)))
	) {
		env.diagnostics.push({
			code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
			severity: 'error',
			issue: `Cannot add two temporal expressions ("${L.label} + ${R.label}").`,
			hint: 'Add a duration literal such as "+ 7d" or "+ 3w" to shift a date/datetime.',
			span,
		});
		env.invalidPredicateNodes.add(node);
		return make('error');
	}

	if (
		(L.domain === 'duration' && R.domain === 'duration') ||
		(L.domain === 'duration' && R.canBeDuration) ||
		(R.domain === 'duration' && L.canBeDuration)
	) {
		return make('duration', null, { canBeDuration: true });
	}

	if (
		(L.domain === 'temporal' || L.domain === 'open' || L.isFourDigitYear) &&
		R.domain === 'duration'
	) {
		if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'datetime', label, env);
		return make('temporal', L.propType ?? 'date');
	}
	if (
		op === '+' &&
		L.domain === 'duration' &&
		(R.domain === 'temporal' || R.domain === 'open' || R.isFourDigitYear)
	) {
		if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'datetime', label, env);
		return make('temporal', R.propType ?? 'date');
	}

	if (op === '-' && L.domain === 'duration') {
		env.diagnostics.push({
			code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
			severity: 'error',
			issue: `Cannot subtract "${R.label}" from duration "${L.label}".`,
			hint:
				R.domain === 'temporal' || R.domain === 'open' || R.isFourDigitYear
					? `Put the date/datetime expression on the left (e.g. "${R.label} - ${L.label}").`
					: null,
			span,
		});
		env.invalidPredicateNodes.add(node);
		return make('error');
	}

	if (
		L.domain === 'temporal' &&
		R.domain === 'open' &&
		R.canBeDuration &&
		(op === '+' || op === '-')
	) {
		return make('temporal', L.propType ?? 'date');
	}
	if (op === '+' && L.domain === 'open' && L.canBeDuration && R.domain === 'temporal') {
		return make('temporal', R.propType ?? 'date');
	}

	if (
		op === '-' &&
		((L.domain === 'temporal' &&
			(R.domain === 'temporal' ||
				(R.domain === 'open' && !R.canBeDuration) ||
				R.isFourDigitYear)) ||
			(R.domain === 'temporal' &&
				((L.domain === 'open' && !L.canBeDuration) || L.isFourDigitYear)))
	) {
		if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'datetime', label, env);
		if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'datetime', label, env);
		return make('duration', null, { canBeDuration: true });
	}

	if (L.domain === 'temporal' || R.domain === 'temporal') {
		const numSide = L.domain === 'temporal' ? R : L;
		env.diagnostics.push({
			code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
			severity: 'error',
			issue: `Cannot shift temporal expression by unitless number "${numSide.label}".`,
			hint: `Specify a duration unit (e.g. "${numSide.label}d", "${numSide.label}w", or "${numSide.label}h").`,
			span: numSide.span ?? span,
		});
		env.invalidPredicateNodes.add(node);
		return make('error');
	}
	if (L.domain === 'duration' || R.domain === 'duration') {
		const durSide = L.domain === 'duration' ? L : R;
		env.diagnostics.push({
			code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
			severity: 'error',
			issue: `Cannot combine numeric expression with duration "${durSide.label}".`,
			hint: null,
			span: durSide.span ?? span,
		});
		env.invalidPredicateNodes.add(node);
		return make('error');
	}

	if (
		op === '-' &&
		((L.domain === 'open' && (R.domain === 'open' || R.isFourDigitYear)) ||
			(R.domain === 'open' && L.isFourDigitYear))
	) {
		return make('open', null, { canBeDuration: true });
	}
	if (L.canBeDuration || R.canBeDuration) {
		return make('open', null, { canBeDuration: true });
	}

	if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'number', label, env);
	if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'number', label, env);
	return make('number', 'number');
}
