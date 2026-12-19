import { resolveThisReference } from './host-reference';
import { formatScalarExprDisplay } from './linter';
import { inferBinaryScalarExprInfo } from './scalar-expr-validator-binary';
import {
	checkKnownQueryRef,
	type InferredExprInfo,
	type ScalarStaticDomain,
	type ScalarValidationEnv,
	validateSubjectType,
} from './scalar-expr-validator-subject';
import { parseTemporalExpr } from './temporal';
import type { ObsidianPropertyType, PredicateNode, QueryScalarExpr } from './types';

export function inferScalarExprInfo(
	expr: QueryScalarExpr,
	node: PredicateNode,
	checkClassifierDomainMix: boolean,
	env: ScalarValidationEnv,
): InferredExprInfo {
	const span = expr.span ?? node.span ?? null;
	const label = formatScalarExprDisplay(expr);
	const make = (
		domain: ScalarStaticDomain,
		propType: ObsidianPropertyType | null = null,
		extra?: Partial<InferredExprInfo>,
	): InferredExprInfo => ({
		domain,
		propType,
		isFourDigitYear: false,
		isEmptyString: false,
		canBeDuration: domain === 'duration',
		label,
		span,
		hostExpr: null,
		...extra,
	});

	switch (expr.kind) {
		case 'null':
			return make('null');
		case 'boolean':
			return make('checkbox', 'checkbox');
		case 'number':
			return make('number', 'number', { isFourDigitYear: /^\d{4}$/.test(expr.raw) });
		case 'string':
			return make('text', 'text', { isEmptyString: expr.value === '' });
		case 'wikilink':
			return make('text', 'text', { isEmptyString: expr.target === '' });
		case 'duration':
			return make('duration');
		case 'regex':
			return make('regex');
		case 'temporal': {
			const parsed = parseTemporalExpr(expr.raw, {
				allowYearOnly: true,
				allowRelative: true,
				timeZone: env.resolvedConfig.timeZone,
				referenceTimeMs: env.referenceTimeMs,
			});
			if (!parsed.ok) {
				if (parsed.reason === 'REVERSED_RANGE') {
					env.diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `The left endpoint '${parsed.leftRaw}' starts on or after the exclusive end contributed by '${parsed.rightRaw}'.`,
						hint: parsed.hint,
						span,
					});
				} else {
					env.diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `"${expr.raw}" is not a valid date/datetime literal.`,
						hint: null,
						span,
					});
				}
				env.invalidPredicateNodes.add(node);
				return make('error');
			}
			const g = parsed.interval.grain;
			const propType: ObsidianPropertyType =
				g === 'minute' || g === 'second' || g === 'ms' ? 'datetime' : 'date';
			return make('temporal', propType);
		}
		case 'subject': {
			const sub = validateSubjectType(expr.subject, node, checkClassifierDomainMix, env);
			return make(sub.domain, sub.propType);
		}
		case 'this': {
			if (env.hostDoc !== undefined) {
				if (env.hostDoc === null) {
					env.diagnostics.push({
						code: 'WARN_MISSING_THIS_VALUE',
						severity: 'warning',
						issue: `Host note "this" is unavailable while evaluating "${expr.raw}".`,
						hint: null,
						span,
					});
				} else if (!resolveThisReference(env.hostDoc, expr.segments).resolved) {
					env.diagnostics.push({
						code: 'WARN_MISSING_THIS_VALUE',
						severity: 'warning',
						issue: `Host note reference "${expr.raw}" resolved to no value on "${env.hostDoc.file.path}".`,
						hint: null,
						span,
					});
				}
			}
			return make('open', null, { hostExpr: expr });
		}
		case 'query':
			checkKnownQueryRef(expr.queryName, span, env);
			return make('open');
		case 'binary': {
			const L = inferScalarExprInfo(expr.lhs, node, true, env);
			const R = inferScalarExprInfo(expr.rhs, node, true, env);
			if (L.domain === 'error' || R.domain === 'error') return make('error');
			return inferBinaryScalarExprInfo(expr.operator, L, R, label, span, node, env, make);
		}
	}
}
