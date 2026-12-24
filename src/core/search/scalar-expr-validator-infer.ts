import { OBJECT_COLLECTION_SCHEMAS } from './collection-schema';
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
import { inferUncertainExprInfo } from './scalar-expr-validator-uncertain';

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
			return make('temporal', propType, {
				isInterval: g !== 'ms',
			});
		}
		case 'subject': {
			const sub = validateSubjectType(expr.subject, node, checkClassifierDomainMix, env);
			const s = expr.subject;
			let isClosedWorldNonNullable = false;
			let isEffort = false;
			if (
				(s.kind === 'file_field' && s.field !== 'nnOrder') ||
				s.kind === 'prose_field' ||
				s.kind === 'string_collection' ||
				s.kind === 'object_collection'
			) {
				isClosedWorldNonNullable = true;
			} else if (s.kind === 'collection_field') {
				const meta = OBJECT_COLLECTION_SCHEMAS[s.collection][s.field];
				isClosedWorldNonNullable = Boolean(meta && !meta.nullable);
				isEffort = meta?.exprDomain === 'effort';
			} else if (s.kind === 'item_field' && env.collectionCtx !== null) {
				const meta = OBJECT_COLLECTION_SCHEMAS[env.collectionCtx][s.field];
				isClosedWorldNonNullable = Boolean(meta && !meta.nullable);
				isEffort = meta?.exprDomain === 'effort';
			}
			return make(sub.domain, sub.propType, {
				isClosedWorldNonNullable,
				...(isEffort ? { canBeDuration: true } : {}),
			});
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
				} else if (
					!(
						expr.segments.length === 2 &&
						expr.segments[0]!.toLowerCase() === 'file' &&
						expr.segments[1]!.toLowerCase() === 'nnorder'
					) &&
					!(expr.segments.length >= 1 && expr.segments[0]!.toLowerCase() === 'prose') &&
					!(
						expr.segments.length >= 1 && expr.segments[0]!.toLowerCase() === 'mentions'
					) &&
					!resolveThisReference(env.hostDoc, expr.segments).resolved
				) {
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
		case 'import':
			return make('open');
		case 'binary': {
			const L = inferScalarExprInfo(expr.lhs, node, true, env);
			const R = inferScalarExprInfo(expr.rhs, node, true, env);
			if (L.domain === 'error' || R.domain === 'error') return make('error');
			return inferBinaryScalarExprInfo(expr.operator, L, R, label, span, node, env, make);
		}
		case 'range': {
			const L = inferScalarExprInfo(expr.lhs, node, true, env);
			const R = inferScalarExprInfo(expr.rhs, node, true, env);
			if (L.domain === 'error' || R.domain === 'error') return make('error');
			for (const [side, rawSide] of [[L, expr.lhs] as const, [R, expr.rhs] as const]) {
				if (rawSide.kind === 'range') {
					env.diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Range endpoints cannot be nested ranges ("${side.label}").`,
						hint: 'Provide two scalar endpoints for "a..b".',
						span: side.span ?? span,
					});
					env.invalidPredicateNodes.add(node);
					return make('error');
				}
				if (
					side.domain === 'null' ||
					side.domain === 'checkbox' ||
					side.domain === 'text' ||
					side.domain === 'duration' ||
					side.domain === 'regex' ||
					side.domain === 'array'
				) {
					env.diagnostics.push({
						code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
						severity: 'error',
						issue: `Range operator ".." requires numeric or temporal endpoints (got ${side.domain} "${side.label}").`,
						hint: null,
						span: side.span ?? span,
					});
					env.invalidPredicateNodes.add(node);
					return make('error');
				}
			}

			if (
				(L.domain === 'temporal' && R.domain === 'number' && !R.isFourDigitYear) ||
				(R.domain === 'temporal' && L.domain === 'number' && !L.isFourDigitYear)
			) {
				env.diagnostics.push({
					code: 'ERROR_TYPE_MISMATCH',
					severity: 'error',
					issue: `Range "${expr.raw}" mixes temporal endpoint "${L.domain === 'temporal' ? L.label : R.label}" with numeric endpoint "${L.domain === 'number' ? L.label : R.label}".`,
					hint: 'Both endpoints of ".." must be numbers or both must be dates/datetimes.',
					span,
				});
				env.invalidPredicateNodes.add(node);
				return make('error');
			}

			// Constant-fold reversed literal ranges at Pass 1:
			if (
				expr.lhs.kind === 'number' &&
				expr.rhs.kind === 'number' &&
				!(L.domain === 'temporal' || R.domain === 'temporal')
			) {
				if (expr.lhs.value > expr.rhs.value) {
					env.diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Reversed numeric range '${expr.raw}' (left endpoint ${String(expr.lhs.value)} exceeds right endpoint ${String(expr.rhs.value)}).`,
						hint: `Use ${String(expr.rhs.value)}..${String(expr.lhs.value)}`,
						span,
					});
					env.invalidPredicateNodes.add(node);
					return make('error');
				}
			} else if (
				(expr.lhs.kind === 'temporal' ||
					(expr.lhs.kind === 'number' && L.isFourDigitYear)) &&
				(expr.rhs.kind === 'temporal' ||
					(expr.rhs.kind === 'number' && R.isFourDigitYear)) &&
				(L.domain === 'temporal' || R.domain === 'temporal')
			) {
				const lRaw = expr.lhs.raw;
				const rRaw = expr.rhs.raw;
				const parsed = parseTemporalExpr(`${lRaw}..${rRaw}`, {
					allowYearOnly: true,
					allowRelative: true,
					timeZone: env.resolvedConfig.timeZone,
					referenceTimeMs: env.referenceTimeMs,
				});
				if (!parsed.ok && parsed.reason === 'REVERSED_RANGE') {
					env.diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `The left endpoint '${parsed.leftRaw}' starts on or after the exclusive end contributed by '${parsed.rightRaw}'.`,
						hint: parsed.hint,
						span,
					});
					env.invalidPredicateNodes.add(node);
					return make('error');
				}
			}

			if (L.domain === 'temporal' || R.domain === 'temporal') {
				return make('temporal', 'date', { isInterval: true });
			}
			if (L.domain === 'number' && R.domain === 'number') {
				return make('number', 'number', { isInterval: true });
			}
			return make('open', null, { isInterval: true });
		}
		case 'array': {
			const elemDomains = new Set<ScalarStaticDomain>();
			let sawOpen = false;
			for (const el of expr.elements) {
				const info = inferScalarExprInfo(el, node, true, env);
				if (info.domain === 'error') return make('error');
				if (info.domain === 'regex' || info.domain === 'duration') {
					env.diagnostics.push({
						code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
						severity: 'error',
						issue: `${info.domain === 'regex' ? 'Regular expression' : 'Duration'} "${info.label}" cannot appear inside a "[...]" array literal.`,
						hint: null,
						span: info.span ?? span,
					});
					env.invalidPredicateNodes.add(node);
					return make('error');
				}
				if (info.domain === 'open') sawOpen = true;
				else if (info.domain !== 'null') elemDomains.add(info.domain);
			}
			const isHeterogeneousArray = elemDomains.size > 1;
			const arrayElementDomain =
				!sawOpen && elemDomains.size === 1 ? [...elemDomains][0]! : null;
			return make('array', null, {
				isArrayLiteral: true,
				isHeterogeneousArray,
				arrayElementDomain,
				isClosedWorldNonNullable: true,
			});
		}
		case 'uncertain':
			return inferUncertainExprInfo(expr, node, span, label, env, inferScalarExprInfo);
	}
}
