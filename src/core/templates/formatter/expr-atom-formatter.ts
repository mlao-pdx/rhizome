import { splitUncertainInterior } from '@core/uncertain';
import {
	type Expression,
	Tokenizer,
	type Token,
	TypeGuards,
	type PropertyAccessToken,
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
import type { ParsedTargetPath } from '../rhizome-arg-parser';
import { ArrayLiteralToken } from '../rhizome-array-literal';
import { EXPRESSION_INFIX_TOKENS_SYMBOL } from '../rhizome-kernel-patches';
import {
	DurationLiteralToken,
	IsoDateLiteralToken,
	type OperatorTokenShape,
} from '../rhizome-operators';
import {
	getRangeEvaluationCarrier,
	installTemporalTokenizerExtensions,
} from '../temporal-range-tokenizer';
import { PercentLiteralToken, UncertainLiteralToken } from '../uncertain-liquid-tokens';
import {
	DOC_LINE,
	docConcat,
	docGroup,
	formatCanonicalClassifierInner,
	formatCanonicalStringValue,
	formatLiquidQuotedToken,
	type FormatDoc,
} from './doc-printer';

export type FormatValueFn = (tok: ValueToken, nestedInParen: boolean) => FormatDoc;
export type FormatValueFlatFn = (tok: ValueToken) => string;

export function formatTargetPathWith(tp: ParsedTargetPath, formatFlat: FormatValueFlatFn): string {
	if (!tp.parts || tp.parts.length === 0) return tp.raw.trim();
	let out = '';
	for (let i = 0; i < tp.parts.length; i++) {
		const part = tp.parts[i]!;
		if (part.kind === 'dynamic') {
			out += `[${formatFlat(part.expr)}]`;
			continue;
		}
		if (part.bracketIndex !== null) {
			out += `[${String(part.bracketIndex)}]`;
			continue;
		}
		const key = part.key;
		const isPlainIdent = /^[\p{L}_][\p{L}\p{N}_-]*$/u.test(key);
		if (i === 0) out += isPlainIdent ? key : formatCanonicalStringValue(key);
		else out += isPlainIdent ? `.${key}` : `.${formatCanonicalStringValue(key)}`;
	}
	return out;
}

export function formatPropertyAccessWith(
	tok: PropertyAccessToken,
	formatValue: FormatValueFn,
): FormatDoc {
	const rangeCarrier = getRangeEvaluationCarrier(tok);
	if (rangeCarrier) {
		const inner = docConcat([
			formatValue(rangeCarrier.lhsToken as ValueToken, true),
			'..',
			formatValue(rangeCarrier.rhsToken as ValueToken, true),
		]);
		return rangeCarrier.isParenthesized ? docConcat(['(', inner, ')']) : inner;
	}

	const rawText = tok.getText().trim();
	const hasOuterParens =
		rawText.startsWith('(') && rawText.endsWith(')') && !rawText.startsWith('.(');

	const parts: FormatDoc[] = [];
	let i = 0;
	if (tok.variable) {
		parts.push(formatValue(tok.variable, true));
	} else if (tok.props.length >= 2 && tok.props[0] instanceof SentinelPropertySubToken) {
		const first = tok.props[0];
		if (
			first.sentinelKey === LEADING_DOT_PROPS_SENTINEL ||
			first.sentinelKey === LEADING_DOT_ITEM_SENTINEL
		) {
			const second = tok.props[1]!;
			if (second instanceof SentinelPropertySubToken && second.isClassifier) {
				const rawCls = second.sentinelKey.slice(CLASSIFIER_PROP_SENTINEL_PREFIX.length);
				parts.push(`.(${formatCanonicalClassifierInner(rawCls)})`);
			} else if (TypeGuards.isQuotedToken(second)) {
				parts.push(`.${formatLiquidQuotedToken(second)}`);
			} else {
				parts.push(`.${second.getText().trim()}`);
			}
			i = 2;
		}
	}

	for (; i < tok.props.length; i++) {
		const prop = tok.props[i]!;
		// A bracket subscript (`a[0]`, `this["key"]`) can only appear AFTER a base receiver (`parts.length > 0`).
		// When `parts.length === 0`, a preceding `[` in `tok.input` belongs to an enclosing `[s1, s2]` array literal!
		const prevCharInSource =
			parts.length > 0 && prop.begin > 0 && prop.begin <= tok.input.length
				? tok.input[prop.begin - 1]
				: '';
		const wasBracket = prevCharInSource === '[';

		if (prop instanceof SentinelPropertySubToken && prop.isClassifier) {
			const rawCls = prop.sentinelKey.slice(CLASSIFIER_PROP_SENTINEL_PREFIX.length);
			parts.push(`.(${formatCanonicalClassifierInner(rawCls)})`);
		} else if (wasBracket) {
			parts.push('[', formatValue(prop, true), ']');
		} else if (TypeGuards.isQuotedToken(prop)) {
			parts.push(`${parts.length === 0 ? '' : '.'}${formatLiquidQuotedToken(prop)}`);
		} else {
			parts.push(`${parts.length === 0 ? '' : '.'}${prop.getText().trim()}`);
		}
	}

	const assembled = docConcat(parts);
	return hasOuterParens ? docConcat(['(', assembled, ')']) : assembled;
}

export function formatUncertainLiteralWith(
	tok: UncertainLiteralToken,
	formatFlat: FormatValueFlatFn,
): string {
	const raw = tok.getText().trim();
	const split = splitUncertainInterior(raw.slice(1, -1));
	if (!split.ok) return raw;
	const s = split.structure;
	if (s.arity === 1) {
		const single = tok.innerTokens[0] ? formatFlat(tok.innerTokens[0]) : s.lowRaw.trim();
		return `~${single}~`;
	}
	const fmtSub = (subRaw: string): string => {
		installTemporalTokenizerExtensions();
		return formatFlat(new Tokenizer(subRaw.trim()).readFilteredValue());
	};
	const lowPart =
		s.minRaw !== null ? `${fmtSub(s.minRaw)}|${fmtSub(s.lowRaw)}` : fmtSub(s.lowRaw);
	const highPart =
		s.maxRaw !== null ? `${fmtSub(s.highRaw)}|${fmtSub(s.maxRaw)}` : fmtSub(s.highRaw);
	return s.arity === 3 && s.likelyRaw !== null
		? `~${lowPart}, ${fmtSub(s.likelyRaw)}, ${highPart}~`
		: `~${lowPart}, ${highPart}~`;
}

export function isGroupedParenthesizedToken(tok: ValueToken): boolean {
	if (
		tok instanceof ArrayLiteralToken ||
		tok instanceof UncertainLiteralToken ||
		tok instanceof IsoDateLiteralToken ||
		tok instanceof DurationLiteralToken ||
		tok instanceof PercentLiteralToken ||
		tok instanceof RegexLiteralValueToken ||
		tok instanceof EpistemicSpecToken ||
		TypeGuards.isPropertyAccessToken(tok) ||
		TypeGuards.isQuotedToken(tok) ||
		TypeGuards.isNumberToken(tok) ||
		TypeGuards.isLiteralToken(tok) ||
		TypeGuards.isRangeToken(tok)
	) {
		return false;
	}
	const raw = tok.getText().trim();
	return raw.startsWith('(') && raw.endsWith(')');
}

export function readExpressionInfixTokens(expr: Expression): readonly Token[] {
	return (
		(expr as unknown as Record<PropertyKey, readonly Token[] | undefined>)[
			EXPRESSION_INFIX_TOKENS_SYMBOL
		] ?? expr.postfix
	);
}

export function formatInfixExpressionWith(expr: Expression, formatValue: FormatValueFn): FormatDoc {
	const rawTokens = readExpressionInfixTokens(expr);
	if (rawTokens.length === 0) return '';

	const clauses: FormatDoc[] = [];
	const boolOps: ('and' | 'or')[] = [];
	let curParts: FormatDoc[] = [];

	for (let i = 0; i < rawTokens.length; i++) {
		const t = rawTokens[i]!;
		if (TypeGuards.isOperatorToken(t)) {
			const op = (t as unknown as OperatorTokenShape).operator;
			if (op === 'not') {
				curParts.push(curParts.length > 0 ? ' not ' : 'not ');
				continue;
			}
			if (op === 'is' && rawTokens[i + 1] instanceof EpistemicSpecToken) {
				const spec = (rawTokens[i + 1] as EpistemicSpecToken).spec;
				curParts.push(spec.negated ? ' is not ' : ' is ', spec.state);
				i++;
				continue;
			}
			if (op === 'and' || op === 'or') {
				clauses.push(docConcat(curParts));
				boolOps.push(op);
				curParts = [];
				continue;
			}
			curParts.push(` ${op} `);
			continue;
		}
		curParts.push(formatValue(t as ValueToken, true));
	}
	clauses.push(docConcat(curParts));

	if (boolOps.length === 0) return clauses[0]!;

	const joined: FormatDoc[] = [clauses[0]!];
	for (let i = 0; i < boolOps.length; i++) {
		joined.push(DOC_LINE, `${boolOps[i]!} `, clauses[i + 1]!);
	}
	return docGroup(docConcat(joined));
}
