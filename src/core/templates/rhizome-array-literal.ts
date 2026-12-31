import {
	evalToken,
	Expression,
	Token,
	TokenKind,
	Tokenizer,
	type Context,
	type ValueToken,
} from 'liquidjs';
import { RegexLiteralValueToken } from './liquid-4vl-tokens';
import { isIteratorLike, isPromiseLike } from './rhizome-sync-eval';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

/**
 * Maximum nesting depth allowed for `(...)` grouped expressions and `[...]` array literals
 * before Pass 1 aborts with a `TokenizationError` to protect the JavaScript call stack.
 */
const MAX_SYNTAX_NESTING_DEPTH = 32;

const EXPLICIT_ARRAY_LITERAL_SYMBOL = Symbol.for('rhizome.explicitArrayLiteral');

function markExplicitArray<T extends unknown[]>(arr: T): T {
	Object.defineProperty(arr, EXPLICIT_ARRAY_LITERAL_SYMBOL, {
		value: true,
		enumerable: false,
	});
	return arr;
}

export function isExplicitArrayLiteralValue(val: unknown): val is unknown[] {
	return (
		Array.isArray(val) &&
		(val as unknown as Record<PropertyKey, unknown>)[EXPLICIT_ARRAY_LITERAL_SYMBOL] === true
	);
}

const SYNTAX_DEPTH_SYMBOL = Symbol.for('rhizome.tokenizerSyntaxDepth');

type DepthTrackedTokenizer = Tokenizer & {
	[SYNTAX_DEPTH_SYMBOL]?: number;
};

/**
 * Increments the active `(...)` / `[...]` nesting depth on `tokenizer`, throwing a
 * `TokenizationError` when {@link MAX_SYNTAX_NESTING_DEPTH} is exceeded.
 */
export function enterNestedSyntaxGroup(
	tokenizer: Tokenizer,
	constructName: string,
	pos: number,
): void {
	const tracked = tokenizer as DepthTrackedTokenizer;
	const next = (tracked[SYNTAX_DEPTH_SYMBOL] ?? 0) + 1;
	if (next > MAX_SYNTAX_NESTING_DEPTH) {
		throw tokenizer.error(
			`Maximum ${constructName} nesting depth (${String(MAX_SYNTAX_NESTING_DEPTH)}) exceeded`,
			pos,
		);
	}
	tracked[SYNTAX_DEPTH_SYMBOL] = next;
}

/**
 * Decrements the active `(...)` / `[...]` nesting depth on `tokenizer`.
 */
export function exitNestedSyntaxGroup(tokenizer: Tokenizer): void {
	const tracked = tokenizer as DepthTrackedTokenizer;
	const cur = tracked[SYNTAX_DEPTH_SYMBOL] ?? 0;
	tracked[SYNTAX_DEPTH_SYMBOL] = cur > 0 ? cur - 1 : 0;
}

/**
 * `Expression` subclass backing `[<Expr>, ...]` array literals.
 *
 * @remarks
 * Populating `this.postfix` with `elementTokens` allows LiquidJS's `analyzeSync`
 * (`extractGroupedExpressionTokenVariables`) to discover nested variable references
 * automatically without custom AST walkers.
 */
export class ArrayLiteralExpression extends Expression {
	readonly elements: readonly ValueToken[];

	constructor(elements: readonly ValueToken[]) {
		super(elements);
		this.elements = elements;
	}

	override evaluate(
		ctx: Context,
		lenient?: boolean,
	): unknown[] | Generator<unknown, unknown[], unknown> {
		const resolved: unknown[] = [];
		for (let i = 0; i < this.elements.length; i++) {
			ctx.memoryLimit.use(1);
			const elem = this.elements[i]!;
			const val: unknown =
				elem instanceof RegexLiteralValueToken
					? elem.content
					: evalToken(elem, ctx, lenient);
			if (isPromiseLike(val) || isIteratorLike(val)) {
				return this.resumeArrayElements(val, resolved, i + 1, ctx, lenient);
			}
			resolved.push(val);
		}
		return markExplicitArray(resolved);
	}

	private *resumeArrayElements(
		pending: unknown,
		resolved: unknown[],
		startIdx: number,
		ctx: Context,
		lenient?: boolean,
	): Generator<unknown, unknown[], unknown> {
		resolved.push(yield pending);
		for (let i = startIdx; i < this.elements.length; i++) {
			ctx.memoryLimit.use(1);
			const elem = this.elements[i]!;
			resolved.push(
				elem instanceof RegexLiteralValueToken
					? elem.content
					: yield evalToken(elem, ctx, lenient),
			);
		}
		return markExplicitArray(resolved);
	}

	override valid(): boolean {
		return true;
	}
}

/**
 * AST token representing a first-class `[<Expr>, ...]` array literal.
 *
 * @remarks
 * Uses `TokenKind.FilteredValue` with an empty `filters` array and an
 * {@link ArrayLiteralExpression} `initial` so `TypeGuards.isValueToken`,
 * `evalToken`, `ForTag`, `Hash`, subscripting (`["a", "b"][0]`), and
 * `analyzeSync` handle array literals natively across LiquidJS.
 */
export class ArrayLiteralToken extends Token {
	readonly initial: ArrayLiteralExpression;
	readonly filters: LiquidFilterToken[] = [];
	readonly elements: readonly ValueToken[];

	constructor(
		elements: readonly ValueToken[],
		input: string,
		begin: number,
		end: number,
		file?: string,
	) {
		super(TokenKind.FilteredValue, input, begin, end, file);
		this.elements = elements;
		this.initial = new ArrayLiteralExpression(elements);
	}
}

/**
 * Type guard checking whether `token` is an {@link ArrayLiteralToken}.
 */
export function isArrayLiteralToken(token: unknown): token is ArrayLiteralToken {
	return token instanceof ArrayLiteralToken;
}

/**
 * Reads a leading `[<Expr>, ...]` array literal from `tokenizer` when positioned at `'['`.
 * Supports empty `[]`, nested arrays, and grouped `(expr | filter)` elements; rejects trailing
 * commas before `']'`.
 */
export function readArrayLiteralToken(tokenizer: Tokenizer): ArrayLiteralToken | undefined {
	tokenizer.skipBlank();
	if (tokenizer.peek() !== '[') {
		return undefined;
	}
	const begin = tokenizer.p;
	enterNestedSyntaxGroup(tokenizer, 'array literal', begin);
	try {
		tokenizer.advance(1); // consume '['
		const elements: ValueToken[] = [];
		tokenizer.skipBlank();

		if (tokenizer.peek() === ']') {
			tokenizer.advance(1);
			return new ArrayLiteralToken(
				elements,
				tokenizer.input,
				begin,
				tokenizer.p,
				tokenizer.file,
			);
		}

		while (!tokenizer.end()) {
			tokenizer.skipBlank();
			if (tokenizer.peek() === ',') {
				throw tokenizer.error('expected expression before "," in array literal');
			}
			const elem = tokenizer.readValue();
			if (!elem) {
				throw tokenizer.error(
					`expected expression in array literal, got ${tokenizer.snapshot()}`,
				);
			}
			elements.push(elem);
			tokenizer.skipBlank();

			if (tokenizer.peek() === ',') {
				const commaPos = tokenizer.p;
				tokenizer.advance(1);
				tokenizer.skipBlank();
				if (tokenizer.peek() === ']') {
					const err = tokenizer.error(
						'Trailing comma is not allowed before "]" in array literal.',
						commaPos,
					) as Error & { hint?: string };
					err.hint = 'Remove the trailing comma before "]".';
					throw err;
				}
				if (tokenizer.end()) {
					throw tokenizer.error('unclosed array literal "["', begin);
				}
				continue;
			}

			if (tokenizer.peek() === ']') {
				tokenizer.advance(1);
				return new ArrayLiteralToken(
					elements,
					tokenizer.input,
					begin,
					tokenizer.p,
					tokenizer.file,
				);
			}

			throw tokenizer.error(
				`expected "," or "]" in array literal, got ${tokenizer.snapshot()}`,
			);
		}

		throw tokenizer.error('unclosed array literal "["', begin);
	} finally {
		exitNestedSyntaxGroup(tokenizer);
	}
}
