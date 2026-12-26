import { parseComparisonOperator } from '@core/search';
import { type Token, TokenKind, type Tokenizer, TypeGuards } from 'liquidjs';
import type { OperatorTokenShape } from './rhizome-operator-tokens';
import { getRangeEvaluationCarrier } from './temporal-range-tokenizer';

const INVALID_MATCHES_NULLABLE_RE = /^\??matches\?(?![a-zA-Z0-9_-])/;

function isNullLiteralToken(tok: Token | undefined): boolean {
	if (!tok) return false;
	return tok.kind === TokenKind.Literal && tok.getText().trim() === 'null';
}

/**
 * Checks for unsupported `matches?` / `?matches?` tokens at `tokenizer.p` and throws a targeted
 * compile-time error with actionable hint.
 */
export function assertNotInvalidMatchesNullable(tokenizer: Tokenizer): void {
	const rem = tokenizer.remaining();
	const m = INVALID_MATCHES_NULLABLE_RE.exec(rem);
	if (m) {
		const err = tokenizer.error(
			`Right-side nullable '${m[0]}' is not supported because regular expression patterns cannot be null.`,
			tokenizer.p,
		) as Error & { hint?: string };
		err.hint = "Use '?matches /pattern/' to allow missing or null left-hand values.";
		throw err;
	}
}

/**
 * Validates that no nullable `?` relational operator in `rawTokens` is paired with a `null` literal
 * (`?` + `null` is a Pass-1 syntax error per `Filter Syntax.md` §3.5.3 / `Template Syntax.md` §2.5).
 */
export function validateRawExpressionTokensNullability(
	rawTokens: readonly Token[],
	tokenizer: Tokenizer,
): void {
	for (let i = 0; i < rawTokens.length; i++) {
		const tok = rawTokens[i]!;
		if (!TypeGuards.isOperatorToken(tok)) continue;
		const opStr = (tok as unknown as OperatorTokenShape).operator;
		const parsed = parseComparisonOperator(opStr);
		if (!parsed || (!parsed.lhsNullable && !parsed.rhsNullable)) continue;

		const prev = rawTokens[i - 1];
		const next = rawTokens[i + 1];
		if (isNullLiteralToken(prev) || isNullLiteralToken(next)) {
			const otherTok = isNullLiteralToken(prev) ? next : prev;
			const otherRaw = otherTok?.getText().trim() || '.prop';
			const useNot = parsed.baseOp === '!=';
			const err = tokenizer.error(
				`Nullable comparison operator '${opStr}' cannot be paired with 'null'.`,
				tok.begin,
			) as Error & { hint?: string };
			err.hint = `Use '${otherRaw} is ${useNot ? 'not ' : ''}null' instead.`;
			throw err;
		}
	}
}

/**
 * Throws a targeted compile-time error when unspaced `+` or `-` (or spaced `..`) trails a parsed
 * Liquid expression, including range-precedence parenthesization guidance for `@today..@today+7d`.
 */
export function throwTrailingExpressionSyntaxError(
	tokenizer: Tokenizer,
	rawTokens: readonly Token[],
	unbalancedParen: boolean,
): never {
	const ch = tokenizer.peek();
	if (ch === '-' || ch === '+') {
		const rem = tokenizer.remaining().trim();
		const lastTok = rawTokens[rawTokens.length - 1];
		const rangeCarrier = getRangeEvaluationCarrier(lastTok);
		if (rangeCarrier && !rangeCarrier.isParenthesized) {
			const lRaw = rangeCarrier.lhsToken.getText().trim();
			const rRaw = rangeCarrier.rhsToken.getText().trim();
			const rhsTail = rem.slice(1).trim();
			const err = tokenizer.error(
				`Binary '${ch}' requires surrounding spaces (got '${rRaw}${rem}').`,
			) as Error & { hint?: string };
			err.hint = `Wrap shifted range endpoints in parentheses: '${lRaw}..(${rRaw} ${ch} ${rhsTail})'.`;
			throw err;
		}
		const err = tokenizer.error(
			`Unexpected '${rem}': surround binary '${ch}' with spaces (e.g. 'a ${ch} b').`,
		) as Error & { hint?: string };
		err.hint = `Surround binary '${ch}' with spaces (e.g. 'a ${ch} b').`;
		throw err;
	}
	if (ch === '.' && tokenizer.peek(1) === '.') {
		const err = tokenizer.error(
			`Range operator '..' cannot have surrounding spaces near ${tokenizer.snapshot()}.`,
		) as Error & { hint?: string };
		err.hint = "Remove spaces around '..' (e.g. '1..10' or '(@today - 7d)..@today').";
		throw err;
	}
	if (ch === '?') {
		const err = tokenizer.error(
			`Unexpected '?' in expression near ${tokenizer.snapshot()}.`,
		) as Error & { hint?: string };
		err.hint =
			"Attach '?' directly to a comparison operator (e.g. '?==', '==?', '?<=', '?in', '?matches').";
		throw err;
	}
	if (ch === '=' && tokenizer.peek(1) !== '=') {
		const err = tokenizer.error(
			"Single '=' is not supported in comparisons; use '==' for equality.",
		) as Error & { hint?: string };
		err.hint = "Use '==' for equality (or '?==' / '==?' for nullable equality).";
		throw err;
	}
	const rem = tokenizer.input.slice(tokenizer.p, tokenizer.N);
	const upperLogic = /^(AND|OR)(?![a-zA-Z0-9_-])/.exec(rem);
	if (upperLogic) {
		const op = upperLogic[1]!;
		throw tokenizer.error(
			`Logical operators must be lowercase ('${op.toLowerCase()}', not '${op}').`,
		);
	}
	if (unbalancedParen) {
		throw tokenizer.error(`unbalanced parentheses: expected ")", got ${tokenizer.snapshot()}`);
	}
	throw tokenizer.error(`Unexpected trailing syntax ${tokenizer.snapshot()} in expression.`);
}
