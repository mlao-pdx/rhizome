import { compileClassifierSelector, type CompiledClassifierSelector } from '@core/scanner';
import {
	decodeRegexLiteral,
	isEpistemicStateKeyword,
	validateRegexLiteral,
	type EpistemicStateKeyword,
	type ObsidianPropertyType,
	type PropertyOccurrence,
	type ScalarOutcome,
	type Truth4VL,
	type TypedPropertyValue,
} from '@core/search';
import {
	Drop,
	Expression,
	Token,
	TokenKind,
	TypeGuards,
	type Context,
	type Tokenizer,
	type ValueToken,
} from 'liquidjs';

const PREDICATE_4VL_MODE_SYMBOL = Symbol.for('rhizome.predicate4VLMode');
export const LEADING_DOT_PROPS_SENTINEL = '\0dot:props';
export const LEADING_DOT_ITEM_SENTINEL = '\0dot:item';
export const CLASSIFIER_PROP_SENTINEL_PREFIX = '\0cls:';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

const MAX_COMPILED_SELECTOR_CACHE_SIZE = 512;
const compiledSelectorCache = new Map<string, CompiledClassifierSelector>();

function setLruSelector(key: string, selector: CompiledClassifierSelector): void {
	if (compiledSelectorCache.has(key)) {
		compiledSelectorCache.delete(key);
	} else if (compiledSelectorCache.size >= MAX_COMPILED_SELECTOR_CACHE_SIZE) {
		const oldestKey = compiledSelectorCache.keys().next().value;
		if (oldestKey !== undefined) {
			compiledSelectorCache.delete(oldestKey);
		}
	}
	compiledSelectorCache.set(key, selector);
}

export function registerCompiledTemplateSelector(
	raw: string,
	selector: CompiledClassifierSelector,
): string {
	const key = `${CLASSIFIER_PROP_SENTINEL_PREFIX}${raw}`;
	setLruSelector(key, selector);
	return key;
}

export function getCompiledTemplateSelector(key: string): CompiledClassifierSelector | undefined {
	const hit = compiledSelectorCache.get(key);
	if (hit !== undefined) {
		compiledSelectorCache.delete(key);
		compiledSelectorCache.set(key, hit);
		return hit;
	}
	if (!key.startsWith(CLASSIFIER_PROP_SENTINEL_PREFIX)) {
		return undefined;
	}
	const recompiled = compileClassifierSelector(key.slice(CLASSIFIER_PROP_SENTINEL_PREFIX.length));
	if (!recompiled.ok) {
		return undefined;
	}
	setLruSelector(key, recompiled.selector);
	return recompiled.selector;
}

export function getCompiledSelectorCacheSizeForTesting(): number {
	return compiledSelectorCache.size;
}

/** Drop carrying a 4-valued truth state during `where` / `reject` / `find` / `has` evaluation. */
export class Truth4VLDrop extends Drop {
	readonly truth: Truth4VL;
	constructor(truth: Truth4VL) {
		super();
		this.truth = truth;
	}
	override valueOf(): boolean {
		return this.truth === 'TRUE';
	}
}

/** Drop carrying Open-World `PropertyOccurrence` metadata during 4VL predicate evaluation. */
export class OpenWorldPropertyCarrier extends Drop {
	readonly rawValue: unknown;
	readonly hasOccurrence: boolean;
	readonly entries: readonly TypedPropertyValue[];
	readonly propType: ObsidianPropertyType;
	readonly occurrences: readonly PropertyOccurrence[];

	constructor(
		rawValue: unknown,
		occurrences: readonly PropertyOccurrence[],
		propType: ObsidianPropertyType,
	) {
		super();
		this.rawValue = rawValue;
		this.occurrences = occurrences;
		this.hasOccurrence = occurrences.length > 0;
		this.entries = occurrences.flatMap((o) => o.typedValues);
		this.propType = propType;
	}

	override valueOf(): unknown {
		return this.rawValue;
	}
}

/** Drop marking a Closed-World structural field or array projection during 4VL evaluation. */
export class ClosedWorldValueCarrier extends Drop {
	readonly rawValue: unknown;
	readonly isCollection: boolean;
	readonly keyPresent: boolean;

	constructor(rawValue: unknown, isCollection: boolean, keyPresent = true) {
		super();
		this.rawValue = rawValue;
		this.isCollection = isCollection;
		this.keyPresent = keyPresent;
	}

	override valueOf(): unknown {
		return this.rawValue;
	}
}

/** Drop carrying computed 4VL scalar/temporal outcomes across arithmetic/shift subexpressions. */
export class Computed4VLCarrier extends Drop {
	readonly outcomes: readonly ScalarOutcome[];
	readonly closedWorld: boolean;

	constructor(outcomes: readonly ScalarOutcome[], closedWorld = false) {
		super();
		this.outcomes = outcomes;
		this.closedWorld = closedWorld;
	}

	override valueOf(): unknown {
		for (const o of this.outcomes) {
			if (o.state === 'value') {
				if (
					o.value.kind === 'number' ||
					o.value.kind === 'checkbox' ||
					o.value.kind === 'text'
				) {
					return o.value.value;
				}
				return o.value.raw;
			}
		}
		return null;
	}
}

export function unwrapPredicateCarrier(val: unknown): unknown {
	if (val instanceof OpenWorldPropertyCarrier || val instanceof ClosedWorldValueCarrier) {
		return val.rawValue;
	}
	if (val instanceof Computed4VLCarrier) {
		return val.valueOf();
	}
	if (val instanceof Truth4VLDrop) {
		return val.truth === 'TRUE';
	}
	return val;
}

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

/** Sub-token inside `PropertyAccessToken.props` representing a constant string/sentinel key. */
export class SentinelPropertySubToken extends Token {
	readonly initial: Expression;
	readonly filters: LiquidFilterToken[] = [];
	readonly sentinelKey: string;
	readonly isClassifier: boolean;
	readonly content: string;

	constructor(
		sentinelKey: string,
		isClassifier: boolean,
		input: string,
		begin: number,
		end: number,
		file?: string,
	) {
		super(TokenKind.FilteredValue, input, begin, end, file);
		this.sentinelKey = sentinelKey;
		this.isClassifier = isClassifier;
		this.content = sentinelKey;
		this.initial = new ConstantExpr(sentinelKey);
	}
}

export function hasClassifierSegmentSubToken(expr: ValueToken): boolean {
	if (!TypeGuards.isPropertyAccessToken(expr)) return false;
	return expr.props.some((p) => p instanceof SentinelPropertySubToken && p.isClassifier);
}

const REGEX_LITERAL_HEAD_RE = /^\/(?:\\.|[^/\\\r\n])+\/[a-zA-Z]*/;
const IS_POSTFIX_HEAD_RE = /^is(?![a-zA-Z0-9_-])/;
const WORD_HEAD_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*/;

const REGEX_PRECEDING_KEYWORDS: ReadonlySet<string> = new Set([
	'matches',
	'contains',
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
		while (wStart > 0 && /[a-zA-Z0-9_.-]/.test(source[wStart - 1]!)) {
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
	if (!isExpressionStartSlash(source, slashIndex)) {
		return 0;
	}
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

export function is4VLPredicateMode(ctx?: Context): boolean {
	if (!ctx) return false;
	return Boolean(
		(ctx as unknown as Record<symbol, number | undefined>)[PREDICATE_4VL_MODE_SYMBOL],
	);
}

export function with4VLPredicateModeSync<T>(ctx: Context, fn: () => T): T {
	const holder = ctx as unknown as Record<symbol, number | undefined>;
	holder[PREDICATE_4VL_MODE_SYMBOL] = (holder[PREDICATE_4VL_MODE_SYMBOL] ?? 0) + 1;
	try {
		return fn();
	} finally {
		const next = (holder[PREDICATE_4VL_MODE_SYMBOL] ?? 1) - 1;
		holder[PREDICATE_4VL_MODE_SYMBOL] = next > 0 ? next : undefined;
	}
}
