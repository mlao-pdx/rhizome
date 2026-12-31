import type { QueryScalarExpr, SearchAST } from '@core/search';
import {
	evalQuotedToken,
	TokenKind,
	TypeGuards,
	type Expression,
	type Token,
	type ValueToken,
} from 'liquidjs';
import {
	CLASSIFIER_PROP_SENTINEL_PREFIX,
	EpistemicSpecToken,
	LEADING_DOT_ITEM_SENTINEL,
	LEADING_DOT_PROPS_SENTINEL,
	RegexLiteralValueToken,
	SentinelPropertySubToken,
} from '../liquid-4vl-tokens';
import {
	EMPTY_PARSED_ARG_LIST,
	type ParsedArgList,
	type ParsedTargetPath,
	RHIZOME_PARSED_ARGS_SYMBOL,
} from '../rhizome-arg-parser';
import { ArrayLiteralToken } from '../rhizome-array-literal';
import {
	DurationLiteralToken,
	IsoDateLiteralToken,
	type OperatorTokenShape,
} from '../rhizome-operators';
import { getRangeEvaluationCarrier } from '../temporal-range-tokenizer';
import { PercentLiteralToken, UncertainLiteralToken } from '../uncertain-liquid-tokens';
import { formatCanonicalClassifierInner } from './doc-printer';

function stripQueryAstSpans(node: unknown): unknown {
	if (Array.isArray(node)) return node.map(stripQueryAstSpans);
	if (!node || typeof node !== 'object') return node;
	const rec = node as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(rec).sort()) {
		if (
			key === 'span' ||
			key === 'opSpan' ||
			key === 'rawTag' ||
			key === 'rawPath' ||
			key === 'rawKey'
		) {
			continue;
		}
		if (key === 'raw' && rec['kind'] !== 'temporal') continue;
		if (key === 'rawClassifier' && typeof rec[key] === 'string') {
			out[key] = formatCanonicalClassifierInner(rec[key]);
			continue;
		}
		if (key === 'spec' && rec[key] && typeof rec[key] === 'object' && 'domain' in rec[key]) {
			const sp = rec[key] as {
				domain: string;
				arity: number;
				min: number | null;
				low: number;
				likely: number | null;
				high: number;
				max: number | null;
				isPercent: boolean;
			};
			out[key] = {
				domain: sp.domain,
				arity: sp.arity,
				min: sp.min,
				low: sp.low,
				likely: sp.likely,
				high: sp.high,
				max: sp.max,
				isPercent: sp.isPercent,
			};
			continue;
		}
		out[key] = stripQueryAstSpans(rec[key]);
	}
	return out;
}

export function serializeNormalizedSearchAst(ast: SearchAST | QueryScalarExpr | null): string {
	return JSON.stringify(stripQueryAstSpans(ast));
}

function fingerprintTargetPath(tp: ParsedTargetPath | null): unknown {
	if (!tp) return null;
	if (!tp.parts) return { segments: tp.segments };
	return tp.parts.map((p) =>
		p.kind === 'static'
			? { kind: 'static', key: p.key, bracketIndex: p.bracketIndex }
			: { kind: 'dynamic', expr: fingerprintValueToken(p.expr) },
	);
}

function fingerprintArgList(args: ParsedArgList): unknown {
	return {
		pos: args.positional.map((p) => ({
			expr: fingerprintValueToken(p.expr),
			dir: p.direction,
			as: fingerprintTargetPath(p.targetPath),
		})),
		nam: args.named.map((n) => ({
			key: n.key,
			expr: fingerprintValueToken(n.expr),
			as: fingerprintTargetPath(n.targetPath),
		})),
	};
}

function fingerprintExpression(expr: Expression): unknown {
	return expr.postfix.map((tok: Token) =>
		TypeGuards.isOperatorToken(tok)
			? { op: (tok as unknown as OperatorTokenShape).operator }
			: fingerprintValueToken(tok as ValueToken),
	);
}

export function fingerprintValueToken(tok: ValueToken): unknown {
	const range = getRangeEvaluationCarrier(tok);
	if (range) {
		return {
			k: 'range',
			lhs: fingerprintValueToken(range.lhsToken as ValueToken),
			rhs: fingerprintValueToken(range.rhsToken as ValueToken),
		};
	}
	if (tok instanceof ArrayLiteralToken) {
		return { k: 'array', els: tok.elements.map(fingerprintValueToken) };
	}
	if (tok instanceof UncertainLiteralToken) {
		return {
			k: 'uncertain',
			pct: tok.isPercentLiteral,
			toks: tok.innerTokens.map(fingerprintValueToken),
		};
	}
	if (tok instanceof IsoDateLiteralToken) return { k: 'iso', v: tok.rawIso.trim() };
	if (tok instanceof DurationLiteralToken) return { k: 'dur', v: tok.getText().trim() };
	if (tok instanceof PercentLiteralToken) return { k: 'pct', v: tok.value };
	if (tok instanceof RegexLiteralValueToken) {
		return { k: 'regex', src: tok.regex.source, flags: tok.regex.flags };
	}
	if (tok instanceof EpistemicSpecToken) {
		return { k: 'epistemic', state: tok.spec.state, neg: tok.spec.negated };
	}
	if (TypeGuards.isQuotedToken(tok)) return { k: 'str', v: evalQuotedToken(tok) };
	if (TypeGuards.isNumberToken(tok)) return { k: 'num', v: Number(tok.getText().trim()) };
	if (TypeGuards.isLiteralToken(tok)) return { k: 'lit', v: tok.getText().trim() };
	if (TypeGuards.isRangeToken(tok)) {
		return {
			k: 'int_range',
			lhs: fingerprintValueToken(tok.lhs),
			rhs: fingerprintValueToken(tok.rhs),
		};
	}
	if (TypeGuards.isPropertyAccessToken(tok)) {
		return {
			k: 'prop',
			variable: tok.variable ? fingerprintValueToken(tok.variable) : null,
			props: tok.props.map((p) => {
				if (p instanceof SentinelPropertySubToken) {
					if (p.isClassifier) {
						return {
							cls: formatCanonicalClassifierInner(
								p.sentinelKey.slice(CLASSIFIER_PROP_SENTINEL_PREFIX.length),
							),
						};
					}
					if (
						p.sentinelKey === LEADING_DOT_PROPS_SENTINEL ||
						p.sentinelKey === LEADING_DOT_ITEM_SENTINEL
					) {
						return { lead: p.sentinelKey };
					}
					return { sent: p.sentinelKey };
				}
				if (TypeGuards.isQuotedToken(p)) return { str: evalQuotedToken(p) };
				if (p.kind === TokenKind.Word) return { id: p.getText().trim() };
				return fingerprintValueToken(p);
			}),
		};
	}
	if (tok.kind === TokenKind.Word) return { k: 'id', v: tok.getText().trim() };

	const fv = tok as ValueToken & {
		readonly initial?: Expression;
		readonly filters?: ReadonlyArray<{
			readonly name: string;
			readonly [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
		}>;
	};
	if (!fv.initial) return { k: 'tok', v: tok.getText().trim() };
	if (
		(!fv.filters || fv.filters.length === 0) &&
		fv.initial.postfix.length === 1 &&
		fv.initial.postfix[0] !== tok
	) {
		return fingerprintValueToken(fv.initial.postfix[0] as ValueToken);
	}
	return {
		k: 'filtered',
		init: fingerprintExpression(fv.initial),
		filters: (fv.filters ?? []).map((f) => ({
			name: f.name,
			args: fingerprintArgList(f[RHIZOME_PARSED_ARGS_SYMBOL] ?? EMPTY_PARSED_ARG_LIST),
		})),
	};
}
