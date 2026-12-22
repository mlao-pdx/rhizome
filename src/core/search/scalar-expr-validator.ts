import { parseComparisonOperator } from './comparison-operator';
import { classifyEmptyComparisonLowering } from './epistemic-4vl';
import { resolveThisReference } from './host-reference';
import { validateRegexLiteral } from './literals';
import { inferScalarExprInfo } from './scalar-expr-validator-infer';
import { validateSetOrIntervalPredicateOps } from './scalar-expr-validator-sets';
import {
	checkHostCoercionWarning,
	checkKnownQueryRef,
	formatSubjectLabel,
	type InferredExprInfo,
	type ScalarStaticDomain,
	type ScalarValidationEnv,
	validateSubjectType,
} from './scalar-expr-validator-subject';
import { parseTemporalExpr } from './temporal';
import { isTaskPriority, type PredicateNode, type QueryScalarExpr } from './types';

export {
	checkKnownQueryRef,
	formatSubjectLabel,
	inferScalarExprInfo,
	type InferredExprInfo,
	type ScalarStaticDomain,
	type ScalarValidationEnv,
	validateSubjectType,
};

export function validateComparePredicateNode(node: PredicateNode, env: ScalarValidationEnv): void {
	if (node.predicate.kind !== 'compare') return;
	const { lhs, operator, rhs } = node.predicate;
	const parsedOp = parseComparisonOperator(operator);
	if (!parsedOp) {
		env.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Unsupported comparison operator "${operator}".`,
			hint: null,
			span: node.predicate.opSpan ?? node.span ?? null,
		});
		env.invalidPredicateNodes.add(node);
		return;
	}
	const baseOp = parsedOp.baseOp;
	const checkClassifierMix = lhs.kind !== 'null' && rhs.kind !== 'null';
	const L = inferScalarExprInfo(lhs, node, checkClassifierMix, env);
	const R = inferScalarExprInfo(rhs, node, checkClassifierMix, env);
	if (L.domain === 'error' || R.domain === 'error') return;

	if (baseOp === 'matches') {
		if (rhs.kind !== 'regex') {
			env.diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Operator "${operator}" requires a regular expression "/pattern/flags" (got "${R.label}").`,
				hint: 'Use "matches /pattern/i" or use "contains" / "==" for plain strings.',
				span: R.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
			return;
		}
		if (validateRegexLiteral(rhs.pattern, rhs.flags) === null) {
			env.diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Invalid regular expression "${rhs.raw}".`,
				hint: 'Supported flags are i, m, s, u (without duplicates).',
				span: R.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
			return;
		}
		if (L.domain !== 'text' && L.domain !== 'open') {
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Operator "${operator}" cannot be applied to ${L.propType ?? L.domain} expression "${L.label}".`,
				hint: null,
				span: node.span ?? L.span,
			});
			env.invalidPredicateNodes.add(node);
		}
		return;
	}

	if (L.domain === 'regex' || R.domain === 'regex') {
		const rx = L.domain === 'regex' ? L : R;
		const other = L.domain === 'regex' ? R : L;
		env.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Regular expression "${rx.label}" cannot be used with "${operator}".`,
			hint: `Use "${other.label} matches ${rx.label}" instead.`,
			span: rx.span ?? node.span ?? null,
		});
		env.invalidPredicateNodes.add(node);
		return;
	}

	const isOrdering = baseOp === '<' || baseOp === '<=' || baseOp === '>' || baseOp === '>=';

	if (isOrdering) {
		const isPrioritySubj = (e: QueryScalarExpr): boolean =>
			e.kind === 'subject' &&
			((e.subject.kind === 'collection_field' &&
				e.subject.collection === 'tasks' &&
				e.subject.field === 'priority') ||
				(e.subject.kind === 'item_field' &&
					env.collectionCtx === 'tasks' &&
					e.subject.field === 'priority'));
		const lhsIsPrio = isPrioritySubj(lhs);
		const rhsIsPrio = isPrioritySubj(rhs);
		if (lhsIsPrio || rhsIsPrio) {
			const peerExpr = lhsIsPrio ? rhs : lhs;
			const peerInfo = lhsIsPrio ? R : L;
			if (peerExpr.kind === 'string' && !isTaskPriority(peerExpr.value)) {
				env.diagnostics.push({
					code: 'ERROR_TYPE_MISMATCH',
					severity: 'error',
					issue: `Invalid task priority "${peerExpr.value}" in ordering comparison "${operator}".`,
					hint: 'Valid task priorities (from highest to lowest) are: "highest", "high", "medium", "normal", "low", "lowest".',
					span: peerInfo.span ?? node.span ?? null,
				});
				env.invalidPredicateNodes.add(node);
				return;
			}
		}
	}

	if (
		validateSetOrIntervalPredicateOps(node, operator, baseOp, lhs, rhs, L, R, isOrdering, env)
	) {
		return;
	}

	if (L.domain === 'null' || R.domain === 'null') {
		if (isOrdering) {
			const nullSide = L.domain === 'null' ? L : R;
			const other = L.domain === 'null' ? R : L;
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `"null" cannot be used with "${operator}".`,
				hint: `Use "${other.label} is null" or "${other.label} is not null".`,
				span: nullSide.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
		}
		return;
	}

	if (L.domain === 'duration' || R.domain === 'duration') {
		if (
			(L.domain === 'duration' && R.domain === 'duration') ||
			L.domain === 'open' ||
			R.domain === 'open'
		) {
			return;
		}
		const dur = L.domain === 'duration' ? L : R;
		const peer = L.domain === 'duration' ? R : L;
		env.diagnostics.push({
			code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
			severity: 'error',
			issue: `Duration "${dur.label}" cannot be compared against ${peer.propType ?? peer.domain} expression "${peer.label}" with "${operator}".`,
			hint:
				peer.domain === 'temporal'
					? `Shift a date/datetime expression instead (e.g. "${peer.label} + ${dur.label}") or compare against a date subtraction ("a - b ${operator} ${dur.label}").`
					: `Compare duration "${dur.label}" against another duration or date subtraction ("a - b ${operator} ${dur.label}").`,
			span: dur.span ?? node.span ?? null,
		});
		env.invalidPredicateNodes.add(node);
		return;
	}

	if (isOrdering && (L.domain === 'checkbox' || R.domain === 'checkbox')) {
		const cb = L.domain === 'checkbox' ? L : R;
		const other = L.domain === 'checkbox' ? R : L;
		env.diagnostics.push({
			code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
			severity: 'error',
			issue: `Ordering operator "${operator}" is not valid for checkbox/boolean "${cb.label}".`,
			hint: `Use "${other.label} == true", "${other.label} == false", or bare "${other.label}".`,
			span: node.span ?? cb.span,
		});
		env.invalidPredicateNodes.add(node);
		return;
	}

	if (baseOp === '==' || baseOp === '!=') {
		for (const [emptyCandidate, rawExpr, typedPeer] of [
			[R, rhs, L] as const,
			[L, lhs, R] as const,
		]) {
			if (
				emptyCandidate.isEmptyString &&
				rawExpr.kind === 'string' &&
				typedPeer.propType !== null
			) {
				const low = classifyEmptyComparisonLowering(baseOp, rawExpr, typedPeer.propType);
				if (low.kind === 'type_mismatch') {
					env.diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `Empty string "" is not a valid ${typedPeer.propType} for "${typedPeer.label}".`,
						hint: `Use "${typedPeer.label} ${baseOp === '==' ? 'is null' : 'is not null'}" to test for empty or missing values.`,
						span: emptyCandidate.span ?? node.span ?? null,
					});
					env.invalidPredicateNodes.add(node);
					return;
				}
			}
		}
	}

	if (L.domain === 'open' || R.domain === 'open') {
		const hostSide = L.hostExpr ? L : R.hostExpr ? R : null;
		const peerSide = hostSide === L ? R : L;
		if (hostSide?.hostExpr && env.hostDoc) {
			if (peerSide.propType !== null) {
				checkHostCoercionWarning(hostSide.hostExpr, peerSide.propType, peerSide.label, env);
			} else if (isOrdering) {
				const resolved = resolveThisReference(env.hostDoc, hostSide.hostExpr.segments);
				if (resolved.resolved && resolved.values.every((v) => typeof v === 'boolean')) {
					env.diagnostics.push({
						code: 'WARN_THIS_TYPE_MISMATCH',
						severity: 'warning',
						issue: `Boolean value(s) from "${hostSide.hostExpr.raw}" cannot be ordered with "${operator}" for "${peerSide.label}".`,
						hint: null,
						span: hostSide.span ?? node.span ?? null,
					});
				}
			}
		}
		return;
	}

	if (L.domain === R.domain) return;
	if (
		(L.domain === 'temporal' && R.isFourDigitYear) ||
		(R.domain === 'temporal' && L.isFourDigitYear)
	) {
		return;
	}

	const primaryIsSubject = lhs.kind === 'subject' && rhs.kind !== 'subject';
	const targetSide = primaryIsSubject
		? L
		: rhs.kind === 'subject' && lhs.kind !== 'subject'
			? R
			: L;
	const valueSide = targetSide === L ? R : L;
	const valueRawExpr = targetSide === L ? rhs : lhs;

	if (targetSide.domain === 'temporal') {
		const looksTemporal =
			valueRawExpr.kind === 'string' &&
			parseTemporalExpr(valueRawExpr.value, {
				allowYearOnly: true,
				allowRelative: true,
				timeZone: env.resolvedConfig.timeZone,
				referenceTimeMs: env.referenceTimeMs,
			}).ok;
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `"${valueSide.label}" is not a valid ${targetSide.propType ?? 'date'} expression for "${targetSide.label}".`,
			hint:
				looksTemporal && valueRawExpr.kind === 'string'
					? `Remove quotes around temporal literal (${valueRawExpr.value}).`
					: 'Use an unquoted ISO date/datetime or relative anchor such as 2026-03-15 or @today.',
			span: valueSide.span ?? node.span ?? null,
		});
	} else if (targetSide.domain === 'text') {
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `Unquoted ${valueSide.domain} "${valueSide.label}" cannot be compared against text expression "${targetSide.label}".`,
			hint: `Wrap "${valueSide.label}" in quotes (e.g. "${valueSide.label}").`,
			span: valueSide.span ?? node.span ?? null,
		});
	} else if (targetSide.domain === 'checkbox') {
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `"${valueSide.label}" is not a valid checkbox boolean for "${targetSide.label}".`,
			hint: 'Use unquoted "true" or "false".',
			span: valueSide.span ?? node.span ?? null,
		});
	} else {
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `"${valueSide.label}" is not a valid number for "${targetSide.label}".`,
			hint: 'Use an unquoted numeric literal or arithmetic expression (e.g. 42 or 3.5).',
			span: valueSide.span ?? node.span ?? null,
		});
	}
	env.invalidPredicateNodes.add(node);
}
