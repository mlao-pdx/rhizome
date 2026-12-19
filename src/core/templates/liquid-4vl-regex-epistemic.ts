import {
	decodeRegexLiteral,
	isEpistemicStateKeyword,
	validateRegexLiteral,
	type EpistemicStateKeyword,
} from '@core/search';
import { Expression, Token, TokenKind, type Tokenizer } from 'liquidjs';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

class ConstantExpr<T> extends Expression {
	readonly val: T;
	constructor(val: T) {
		super([]);
		this.val = val;
	}
	override evaluate(): T {
		return this.val;
	}
	override valid(): boolean {
		return true;
	}
}

/** Synthetic RHS token emitted for `is [not] null | present | missing | valid | invalid`. */
export class EpistemicSpecToken extends Token {
	readonly initial: Expression;
	readonly filters: LiquidFilterToken[] = [];
	readonly spec: { readonly state: EpistemicStateKeyword; readonly negated: boolean };
	readonly content: { readonly state: EpistemicStateKeyword; readonly negated: boolean };

	constructor(
		state: EpistemicStateKeyword,
		negated: boolean,
		input: string,
		begin: number,
		end: number,
		file?: string,
	) {
		super(TokenKind.FilteredValue, input, begin, end, file);
		this.spec = Object.freeze({ state, negated });
		this.content = this.spec;
		this.initial = new ConstantExpr(this.spec);
	}
}

/** AST token for `/pattern/imsu` regex literals in expression-start positions. */
export class RegexLiteralValueToken extends Token {
	readonly initial: Expression;
	readonly filters: LiquidFilterToken[] = [];
	readonly regex: RegExp;
	readonly content: RegExp;

	constructor(regex: RegExp, input: string, begin: number, end: number, file?: string) {
		super(TokenKind.FilteredValue, input, begin, end, file);
		this.regex = regex;
		this.content = regex;
		this.initial = new ConstantExpr(regex);
	}
}

const REGEX_LITERAL_HEAD_RE = /^\/(?:\\.|[^/\\\r\n])+\/[a-zA-Z]*/;
const IS_POSTFIX_HEAD_RE = /^is(?![a-zA-Z0-9_-])/;
const WORD_HEAD_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*/;

const REGEX_PRECEDING_KEYWORDS: ReadonlySet<string> = new Set([
	'matches',
	'?matches',
	'in',
	'?in',
	'contains',
	'?contains',
	'overlaps',
	'?overlaps',
	'and',
	'or',
	'not',
	'echo',
	'if',
	'elsif',
	'case',
	'when',
	'return',
]);

/**
 * Returns `true` when `'/'` at `slashIndex` inside `source` sits in an expression-start
 * position (start of slice, after `(`, `[`, `,`, `:`, or an infix/unary operator or keyword
 * such as `matches`), distinguishing `/pattern/imsu` regex literals from `a / b` division.
 */
export function isExpressionStartSlash(source: string, slashIndex: number): boolean {
	if (source[slashIndex] !== '/') return false;
	let k = slashIndex - 1;
	while (
		k >= 0 &&
		(source[k] === ' ' || source[k] === '\t' || source[k] === '\r' || source[k] === '\n')
	) {
		k--;
	}
	if (k < 0) return true;
	const prev = source[k]!;
	if (
		prev === '(' ||
		prev === '[' ||
		prev === ',' ||
		prev === ':' ||
		prev === '=' ||
		prev === '!' ||
		prev === '<' ||
		prev === '>' ||
		prev === '?' ||
		prev === '+' ||
		prev === '*' ||
		prev === '/' ||
		prev === '%'
	) {
		return true;
	}
	if (prev === '-') {
		return (
			k === 0 ||
			source[k - 1] === ' ' ||
			source[k - 1] === '\t' ||
			source[k - 1] === '\r' ||
			source[k - 1] === '\n'
		);
	}
	if (/[a-zA-Z0-9_]/.test(prev)) {
		let wStart = k;
		while (wStart > 0 && /[a-zA-Z0-9_.?-]/.test(source[wStart - 1]!)) {
			wStart--;
		}
		const word = source.slice(wStart, k + 1).toLowerCase();
		return REGEX_PRECEDING_KEYWORDS.has(word);
	}
	return false;
}

/**
 * Returns the character length of an expression-start `/pattern/flags` literal beginning at
 * `slashIndex` in `source`, or `0` when `slashIndex` is not an expression-start regex literal.
 */
export function matchExpressionStartRegexLength(source: string, slashIndex: number): number {
	if (!isExpressionStartSlash(source, slashIndex)) return 0;
	const rxMatch = REGEX_LITERAL_HEAD_RE.exec(source.slice(slashIndex));
	return rxMatch ? rxMatch[0].length : 0;
}

export function readRegexLiteralValueToken(
	tokenizer: Tokenizer,
): RegexLiteralValueToken | undefined {
	tokenizer.skipBlank();
	if (tokenizer.peek() !== '/') return undefined;
	const rem = tokenizer.remaining();
	const match = REGEX_LITERAL_HEAD_RE.exec(rem);
	if (!match) {
		throw tokenizer.error(
			"Unclosed regular expression literal: close with '/' (e.g. 'matches /pattern/i').",
		);
	}
	const raw = match[0];
	const begin = tokenizer.p;
	const { pattern, flags } = decodeRegexLiteral(raw);
	const rx = validateRegexLiteral(pattern, flags);
	if (rx === null) {
		throw tokenizer.error(
			`Invalid regular expression '${raw}': allowed flags are i, m, s, u (without duplicates).`,
			begin,
		);
	}
	tokenizer.advance(raw.length);
	return new RegexLiteralValueToken(rx, tokenizer.input, begin, tokenizer.p, tokenizer.file);
}

export function tryReadEpistemicPostfix(
	tokenizer: Tokenizer,
): { opBegin: number; opEnd: number; specToken: EpistemicSpecToken } | null {
	const rem = tokenizer.remaining();
	if (!IS_POSTFIX_HEAD_RE.test(rem)) return null;
	const opBegin = tokenizer.p;
	tokenizer.advance(2);
	const opEnd = tokenizer.p;
	tokenizer.skipBlank();

	let negated = false;
	const afterIsPos = tokenizer.p;
	const maybeNot = WORD_HEAD_RE.exec(tokenizer.remaining());
	if (maybeNot && maybeNot[0] === 'not') {
		negated = true;
		tokenizer.advance(3);
		tokenizer.skipBlank();
	}

	const stateBegin = tokenizer.p;
	const stateMatch = WORD_HEAD_RE.exec(tokenizer.remaining());
	if (!stateMatch) {
		throw tokenizer.error(
			`Expected 'null', 'present', 'missing', 'valid', or 'invalid' after 'is${negated ? ' not' : ''}'.`,
			afterIsPos,
		);
	}
	const word = stateMatch[0];
	if (word === 'nil') {
		throw tokenizer.error(
			`'nil' is not supported in Rhizome; use 'is ${negated ? 'not ' : ''}null'.`,
			stateBegin,
		);
	}
	if (!isEpistemicStateKeyword(word)) {
		throw tokenizer.error(
			`Unknown epistemic state '${word}' after 'is${negated ? ' not' : ''}': expected 'null', 'present', 'missing', 'valid', or 'invalid'.`,
			stateBegin,
		);
	}
	tokenizer.advance(word.length);
	return {
		opBegin,
		opEnd,
		specToken: new EpistemicSpecToken(
			word,
			negated,
			tokenizer.input,
			stateBegin,
			tokenizer.p,
			tokenizer.file,
		),
	};
}
