import { compileClassifierSelector } from '@core/scanner';
import { scanBalancedParenSegment } from '@core/search';
import {
	Expression,
	Liquid,
	Tokenizer,
	TypeGuards,
	type Context,
	type PropertyAccessToken,
	type Token,
	type ValueToken,
} from 'liquidjs';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;
type LiquidIdentifierToken = ReturnType<Tokenizer['readIdentifier']>;
type LiquidFilterArg = LiquidFilterToken['args'][number];
import {
	ArrayLiteralToken,
	enterNestedSyntaxGroup,
	exitNestedSyntaxGroup,
	readArrayLiteralToken,
} from './rhizome-array-literal';
import {
	getFilterPass1Validator,
	parseArgListFromTokenizer,
	RHIZOME_PARSED_ARGS_SYMBOL,
	type ParsedArgList,
} from './rhizome-arg-parser';
import {
	LEADING_DOT_ITEM_SENTINEL,
	LEADING_DOT_PROPS_SENTINEL,
	readRegexLiteralValueToken,
	registerCompiledTemplateSelector,
	SentinelPropertySubToken,
	tryReadEpistemicPostfix,
	withOperatorCarrierReadModeSync,
} from './liquid-4vl-tokens';
import {
	hoistIdentifierTokenConstructor,
	installContextAtScopePatch,
	readRhizomeIdentifier,
} from './rhizome-context-scope';
import {
	assertNotInvalidMatchesNullable,
	throwTrailingExpressionSyntaxError,
	validateRawExpressionTokensNullability,
} from './rhizome-expr-token-guards';
import { installFilterRenderDispatchPatch } from './rhizome-filter-dispatch';
import {
	BINARY_NON_HYPHEN_OP_TRIE,
	IsoDateLiteralToken,
	type OperatorTokenShape,
	readDurationLiteralToken,
	readIsoDateLiteralToken,
	RHIZOME_OPERATOR_PRECEDENCES,
	toRhizomePostfix,
	UNARY_OP_TRIE,
} from './rhizome-operators';
import {
	createRhizomeLiquidOperators,
	readContextLiquidInstance,
} from './temporal-liquid-extensions';
import { createRangeEvaluationToken, getRangeEvaluationCarrier } from './temporal-range-tokenizer';

const KERNEL_PATCHES_INSTALLED = Symbol.for('rhizome.kernelPatchesInstalled');
const INLINE_SYNC_TOKENIZER_SYMBOL = Symbol.for('rhizome.inlineSyncTokenizer');
const ACTIVE_SYNC_FILTER_STACK_SYMBOL = Symbol.for('rhizome.activeSyncFilterStack');

type SyncTrackedTokenizer = Tokenizer & {
	[INLINE_SYNC_TOKENIZER_SYMBOL]?: boolean;
	[ACTIVE_SYNC_FILTER_STACK_SYMBOL]?: string[];
};

const SYNC_ARG_FILTER_NAMES: ReadonlySet<string> = new Set([
	'where',
	'reject',
	'has',
	'map',
	'unique',
	'pick',
	'sort',
	'group',
	'window',
	'table',
	'list',
	'heading',
	'cumulative',
	'pivot',
	'sum',
	'avg',
	'min',
	'max',
	'wikilink',
	'embed',
	'lookup',
	'targets',
	'tree',
	'inside',
	'encloses',
	'content',
]);

/**
 * Marks `tokenizer` as compiling a synchronous inline `◊ ...` expression so Pass 1 immediately
 * rejects asynchronous filters (`| content`) with an exact source-span diagnostic.
 */
export function markInlineSyncTokenizer(tokenizer: Tokenizer): void {
	(tokenizer as SyncTrackedTokenizer)[INLINE_SYNC_TOKENIZER_SYMBOL] = true;
}

let fallbackStandaloneLiquid: Liquid | null = null;
let fallbackFilterInitializer: ((liquid: Liquid) => void) | null = null;

/**
 * Registers an initializer used to populate Rhizome filters onto the standalone fallback `Liquid` instance.
 */
export function setFallbackFilterInitializer(initFn: (liquid: Liquid) => void): void {
	fallbackFilterInitializer = initFn;
	if (fallbackStandaloneLiquid) {
		initFn(fallbackStandaloneLiquid);
	}
}

function getFallbackStandaloneLiquid(): Liquid {
	if (!fallbackStandaloneLiquid) {
		const inst = new Liquid({
			operators: createRhizomeLiquidOperators(),
			ownPropertyOnly: true,
			groupedExpressions: true,
			strictFilters: true,
		});
		fallbackStandaloneLiquid = inst;
		if (fallbackFilterInitializer) {
			fallbackFilterInitializer(inst);
		}
	}
	return fallbackStandaloneLiquid;
}

/**
 * Ensures `ctx` carries a `liquid` instance, `ownPropertyOnly: true`, and Rhizome's
 * arithmetic/temporal `operators` table even when constructed standalone via `new Context(scope)`.
 */
export function ensureRhizomeContextReady(ctx: Context): void {
	const internal = ctx as unknown as {
		liquid?: Liquid;
		ownPropertyOnly?: boolean;
		opts: { operators: Record<string, unknown> };
	};
	internal.ownPropertyOnly = true;
	if (!internal.liquid) {
		internal.liquid = readContextLiquidInstance(ctx) ?? getFallbackStandaloneLiquid();
	}
	if (!internal.opts.operators['+']) {
		internal.opts = {
			...internal.opts,
			operators: createRhizomeLiquidOperators(),
		};
	}
}

function isBlankChar(ch: string | undefined): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

interface InternalTokenizer extends Tokenizer {
	readonly N: number;
	matchTrie(trie: unknown): number;
}

type EnrichedFilterToken = LiquidFilterToken & {
	[RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
};

/**
 * Installs all idempotent Rhizome LiquidJS kernel extensions in a single deterministic sequence:
 * - `@*` identifier lexing (plus compact `@today+7d` positive day offsets) and `Context` scope protection;
 * - `[<Expr>, ...]` array literals, standalone duration literals (`7d`, `2w`), and unquoted ISO dates (`2026-11-28`);
 * - 5-level left-associative arithmetic & boolean operator precedence with whitespace-delimited binary `'-'`;
 * - `(<FilteredExpr>)` grouped expressions (including leading unary `not`) and `(a..b)` / `a..b` ranges;
 * - Unified `<ArgList>` filter tokenization, Pass-1 filter validation, and lazy vs. eager `Filter.prototype.render` dispatch.
 */
export function installRhizomeKernelPatches(): void {
	const tokenizerProto = Tokenizer.prototype as InternalTokenizer & {
		[KERNEL_PATCHES_INSTALLED]?: boolean;
	};
	if (tokenizerProto[KERNEL_PATCHES_INSTALLED]) {
		return;
	}

	const sampleEqTokenizer = new Tokenizer('a == b');
	const sampleExpr = sampleEqTokenizer.readExpression();
	const sampleOp = sampleExpr.postfix.find(TypeGuards.isOperatorToken);
	if (!sampleOp) {
		throw new Error('Failed to locate LiquidJS OperatorToken prototype.');
	}
	const OperatorTokenCtor = sampleOp.constructor as new (
		input: string,
		begin: number,
		end: number,
		file?: string,
	) => OperatorTokenShape;
	const opProto = Object.getPrototypeOf(sampleOp) as {
		operator: string;
		getPrecedence: () => number;
	};

	const samplePropVal = new Tokenizer('a.b').readValue();
	if (!samplePropVal || !TypeGuards.isPropertyAccessToken(samplePropVal)) {
		throw new Error('Failed to locate LiquidJS PropertyAccessToken constructor.');
	}
	const PropertyAccessTokenCtor = samplePropVal.constructor as new (
		variable: ValueToken | undefined,
		props: Array<ValueToken | LiquidIdentifierToken>,
		input: string,
		begin: number,
		end: number,
	) => PropertyAccessToken;

	const sampleFilteredVal = new Tokenizer('a | json').readFilteredValue();
	const FilteredValueTokenCtor = sampleFilteredVal.constructor as new (
		initial: Expression,
		filters: LiquidFilterToken[],
		input: string,
		begin: number,
		end: number,
		file?: string,
	) => ValueToken;

	const sampleFilterTok = sampleFilteredVal.filters[0];
	if (!sampleFilterTok) {
		throw new Error('Failed to locate LiquidJS FilterToken constructor.');
	}
	const FilterTokenCtor = sampleFilterTok.constructor as new (
		name: string,
		args: LiquidFilterArg[],
		input: string,
		begin: number,
		end: number,
		file?: string,
	) => EnrichedFilterToken;

	// 1. Operator precedence patch (`4`..`0`)
	opProto.getPrecedence = function patchedGetPrecedence(this: { operator: string }): number {
		return RHIZOME_OPERATOR_PRECEDENCES[this.operator] ?? 0;
	};

	// 2. `@`-prefixed context lookup guard + Expression.prototype.evaluate context readiness
	installContextAtScopePatch();
	const exprProto = Expression.prototype as unknown as {
		evaluate: (this: Expression, ctx: Context, lenient?: boolean) => unknown;
		step: (
			this: Expression,
			token: Token,
			operands: unknown[],
			ctx: Context,
			lenient?: boolean,
		) => unknown;
	};
	const origExprEvaluate = exprProto.evaluate;
	exprProto.evaluate = function patchedExpressionEvaluate(
		this: Expression,
		ctx: Context,
		lenient?: boolean,
	): unknown {
		if (ctx) {
			ensureRhizomeContextReady(ctx);
		}
		if (this.postfix.length === 1) {
			const single = this.postfix[0];
			if (single instanceof IsoDateLiteralToken || single instanceof ArrayLiteralToken) {
				return single.initial.evaluate(ctx, lenient);
			}
		}
		return origExprEvaluate.call(this, ctx, lenient);
	};
	const origExprStep = exprProto.step;
	exprProto.step = function patchedExpressionStep(
		this: Expression,
		token: Token,
		operands: unknown[],
		ctx: Context,
		lenient?: boolean,
	): unknown {
		if (token instanceof IsoDateLiteralToken || token instanceof ArrayLiteralToken) {
			return token.initial.evaluate(ctx, lenient);
		}
		if (!TypeGuards.isOperatorToken(token) && ctx) {
			return withOperatorCarrierReadModeSync(ctx, () =>
				origExprStep.call(this, token, operands, ctx, lenient),
			);
		}
		return origExprStep.call(this, token, operands, ctx, lenient);
	};

	// 3. `@`-prefixed identifier + compact `@today+Nd` patch, `nil` retirement, and `.prop` / `.(Classifier)` property segments
	const identProto = tokenizerProto as unknown as {
		readIdentifier: (this: Tokenizer) => LiquidIdentifierToken;
		readLiteral: (this: Tokenizer) => ValueToken | undefined;
		readProperties: (
			this: Tokenizer,
			isBegin?: boolean,
		) => Array<ValueToken | LiquidIdentifierToken>;
	};
	const originalReadIdentifier = identProto.readIdentifier;
	hoistIdentifierTokenConstructor(originalReadIdentifier);
	identProto.readIdentifier = function patchedReadIdentifier(
		this: Tokenizer,
	): LiquidIdentifierToken {
		return readRhizomeIdentifier(this, originalReadIdentifier);
	};

	const originalReadLiteral = identProto.readLiteral;
	identProto.readLiteral = function patchedReadLiteral(this: Tokenizer): ValueToken | undefined {
		this.skipBlank();
		const litBegin = this.p;
		const tok = originalReadLiteral.call(this);
		if (tok && tok.getText() === 'nil') {
			throw this.error("'nil' is not supported in Rhizome; use 'null'.", litBegin);
		}
		return tok;
	};

	const readClassifierSegmentSubToken = (
		tokenizer: Tokenizer,
		dotPos: number,
	): SentinelPropertySubToken => {
		const group = scanBalancedParenSegment(tokenizer.input, tokenizer.p);
		if (!group) {
			throw tokenizer.error('Unclosed ".(" classifier selector: add a matching ")".', dotPos);
		}
		const compiled = compileClassifierSelector(group.inner);
		if (!compiled.ok) {
			throw tokenizer.error(compiled.message, dotPos);
		}
		const segBegin = tokenizer.p;
		tokenizer.p = group.nextPos;
		const sentinelKey = registerCompiledTemplateSelector(group.inner, compiled.selector);
		return new SentinelPropertySubToken(
			sentinelKey,
			true,
			tokenizer.input,
			segBegin,
			tokenizer.p,
			tokenizer.file,
		);
	};

	identProto.readProperties = function patchedReadProperties(
		this: Tokenizer,
		isBegin = true,
	): Array<ValueToken | LiquidIdentifierToken> {
		const props: Array<ValueToken | LiquidIdentifierToken> = [];

		if (isBegin) {
			if (this.peek() === '.' && this.peek(1) !== '.') {
				const dotPos = this.p;
				this.advance(1);
				const next = this.peek();
				if (next === '(') {
					props.push(
						new SentinelPropertySubToken(
							LEADING_DOT_ITEM_SENTINEL,
							false,
							this.input,
							dotPos,
							dotPos + 1,
							this.file,
						),
					);
					props.push(readClassifierSegmentSubToken(this, dotPos));
				} else if (next === '"' || next === "'") {
					const q = this.readQuoted();
					if (!q) {
						throw this.error('Unclosed quoted property key after ".".', dotPos);
					}
					props.push(
						new SentinelPropertySubToken(
							LEADING_DOT_PROPS_SENTINEL,
							false,
							this.input,
							dotPos,
							dotPos + 1,
							this.file,
						),
					);
					props.push(q);
				} else {
					const idTok = this.readIdentifier();
					if (!idTok.size()) {
						return props;
					}
					props.push(
						new SentinelPropertySubToken(
							LEADING_DOT_PROPS_SENTINEL,
							false,
							this.input,
							dotPos,
							dotPos + 1,
							this.file,
						),
					);
					props.push(idTok);
				}
			} else {
				const firstId = this.readIdentifier();
				if (!firstId.size()) {
					return props;
				}
				props.push(firstId);
			}
		}

		while (!this.end()) {
			if (this.peek() === '[') {
				this.advance(1);
				const bracketVal = this.readValue();
				if (!bracketVal) {
					throw this.error(`expected value inside "[]", got ${this.snapshot()}`);
				}
				if (this.read() !== ']') {
					throw this.error('unclosed "[" in property access');
				}
				props.push(bracketVal);
			} else if (this.peek() === '.' && this.peek(1) !== '.') {
				const dotPos = this.p;
				this.advance(1);
				const ch = this.peek();
				if (ch === '(') {
					props.push(readClassifierSegmentSubToken(this, dotPos));
				} else if (ch === '"' || ch === "'") {
					const q = this.readQuoted();
					if (!q) {
						throw this.error('Unclosed quoted property key after ".".', dotPos);
					}
					props.push(q);
				} else {
					const idTok = this.readIdentifier();
					if (!idTok.size()) {
						throw this.error(
							`expected property name after ".", got ${this.snapshot()}`,
							dotPos,
						);
					}
					props.push(idTok);
				}
			} else {
				break;
			}
		}

		return props;
	};

	// 4. Unified `readExpressionTokens` + left-associative `readExpression` + strict `readFilteredValue`
	tokenizerProto.readExpressionTokens = function* patchedReadExpressionTokens(
		this: InternalTokenizer,
	): Generator<Token, void, unknown> {
		let expectOperand = true;
		let sawOperator = false;

		while (this.p < this.N) {
			if (expectOperand) {
				this.skipBlank();
				const unaryEnd = this.matchTrie(UNARY_OP_TRIE);
				if (unaryEnd !== -1) {
					const opBegin = this.p;
					this.p = unaryEnd;
					sawOperator = true;
					yield new OperatorTokenCtor(this.input, opBegin, unaryEnd, this.file);
					continue;
				}
				const operand =
					(this.peek() === '/' ? readRegexLiteralValueToken(this) : undefined) ??
					this.readValue();
				if (operand) {
					expectOperand = false;
					sawOperator = false;
					yield operand;
					continue;
				}
				if (sawOperator) {
					throw this.error(`Expected operand after operator, got ${this.snapshot()}`);
				}
				return;
			}

			const beforeBlank = this.p;
			this.skipBlank();
			const hadLeadingBlank = this.p > beforeBlank;
			if (this.end()) {
				return;
			}

			if (this.peek() === '-' || this.peek() === '+') {
				if (hadLeadingBlank && isBlankChar(this.peek(1))) {
					const opBegin = this.p;
					this.advance(1);
					expectOperand = true;
					sawOperator = true;
					yield new OperatorTokenCtor(this.input, opBegin, this.p, this.file);
					continue;
				}
				return;
			}

			assertNotInvalidMatchesNullable(this);

			const epistemicPostfix = tryReadEpistemicPostfix(this);
			if (epistemicPostfix !== null) {
				expectOperand = false;
				sawOperator = false;
				yield new OperatorTokenCtor(
					this.input,
					epistemicPostfix.opBegin,
					epistemicPostfix.opEnd,
					this.file,
				);
				yield epistemicPostfix.specToken;
				continue;
			}

			const binEnd = this.matchTrie(BINARY_NON_HYPHEN_OP_TRIE);
			if (binEnd !== -1) {
				const matchedOp = this.input.slice(this.p, binEnd);
				const lastChar = matchedOp[matchedOp.length - 1]!;
				const nextChar = this.input[binEnd];
				const wordTailConflict =
					(/[a-zA-Z]/.test(lastChar) &&
						nextChar !== undefined &&
						/[a-zA-Z0-9_?-]/.test(nextChar)) ||
					(lastChar === '?' &&
						matchedOp.length > 2 &&
						/[a-zA-Z]/.test(matchedOp[matchedOp.length - 2]!) &&
						nextChar !== undefined &&
						/[a-zA-Z0-9_-]/.test(nextChar));
				if (!wordTailConflict) {
					const opBegin = this.p;
					this.p = binEnd;
					expectOperand = true;
					sawOperator = true;
					yield new OperatorTokenCtor(this.input, opBegin, binEnd, this.file);
					continue;
				}
			}

			return;
		}

		if (sawOperator) {
			throw this.error('Expected operand after operator at end of expression.');
		}
	};

	const LAST_RAW_TOKENS_SYMBOL = Symbol.for('rhizome.lastRawExpressionTokens');

	tokenizerProto.readExpression = function patchedReadExpression(this: Tokenizer): Expression {
		const rawTokens = [...this.readExpressionTokens()];
		validateRawExpressionTokensNullability(rawTokens, this);
		(this as unknown as Record<symbol, readonly Token[]>)[LAST_RAW_TOKENS_SYMBOL] = rawTokens;
		const expr = new Expression([]);
		(expr as unknown as { postfix: Token[] }).postfix = toRhizomePostfix(rawTokens);
		return expr;
	};

	tokenizerProto.readFilteredValue = function patchedReadFilteredValue(
		this: Tokenizer,
	): ReturnType<Tokenizer['readFilteredValue']> {
		const begin = this.p;
		const initial = this.readExpression();
		const lastRawTokens =
			(this as unknown as Record<symbol, readonly Token[] | undefined>)[
				LAST_RAW_TOKENS_SYMBOL
			] ?? [];
		this.assert(initial.valid(), () => `invalid value expression: ${this.snapshot()}`);
		const filters = this.readFilters();
		this.skipBlank();
		if (!this.end()) {
			throwTrailingExpressionSyntaxError(this, lastRawTokens, false);
		}
		return new FilteredValueTokenCtor(
			initial,
			filters,
			this.input,
			begin,
			this.p,
			this.file,
		) as ReturnType<Tokenizer['readFilteredValue']>;
	};

	// 5. `readGroupOrRange` supporting `(lhs .. rhs)`, `(not expr)`, `(a + b | filter)`, and nesting cap
	tokenizerProto.readGroupOrRange = function patchedReadGroupOrRange(
		this: Tokenizer,
	): ReturnType<Tokenizer['readGroupOrRange']> {
		this.skipBlank();
		if (this.peek() !== '(') {
			return undefined;
		}
		const begin = this.p;
		enterNestedSyntaxGroup(this, 'parenthesized expression', begin);
		try {
			this.advance(1); // consume '('
			this.skipBlank();
			if (this.peek() === ')') {
				throw this.error('empty group expression "()" is not allowed', begin);
			}
			const contentBegin = this.p;

			// Probe for standalone parenthesized range `(lhs .. rhs)`
			let rangeToken: Token | undefined;
			let rangeStaticErr: Error | undefined;
			try {
				const maybeVal = this.readValue();
				const carrier = getRangeEvaluationCarrier(maybeVal);
				this.skipBlank();
				if (carrier && !carrier.isParenthesized && this.peek() === ')') {
					this.advance(1);
					rangeToken = createRangeEvaluationToken(
						this.input,
						begin,
						this.p,
						carrier.lhsToken,
						carrier.rhsToken,
						this.file,
						true,
					);
				}
			} catch (err: unknown) {
				if (
					err instanceof Error &&
					(err.message.startsWith('Reversed numeric range') ||
						err.message.includes('starts on or after'))
				) {
					rangeStaticErr = err;
				}
				rangeToken = undefined;
			}
			if (rangeStaticErr) {
				throw rangeStaticErr;
			}
			if (rangeToken) {
				return rangeToken as unknown as ReturnType<Tokenizer['readGroupOrRange']>;
			}

			// Rewind and parse as general grouped `(<FilteredExpr>)`
			this.p = contentBegin;
			const initial = this.readExpression();
			const lastRawTokens =
				(this as unknown as Record<symbol, readonly Token[] | undefined>)[
					LAST_RAW_TOKENS_SYMBOL
				] ?? [];
			this.assert(initial.valid(), () => `invalid value expression: ${this.snapshot()}`);
			const filters = this.readFilters();
			this.skipBlank();
			if (this.peek() !== ')') {
				throwTrailingExpressionSyntaxError(this, lastRawTokens, true);
			}
			this.advance(1);
			return new FilteredValueTokenCtor(
				initial,
				filters,
				this.input,
				begin,
				this.p,
				this.file,
			) as unknown as ReturnType<Tokenizer['readGroupOrRange']>;
		} finally {
			exitNestedSyntaxGroup(this);
		}
	};

	// 6. `readValue` supporting `/regex/imsu`, `[...]`, durations, ISO dates, `(...)`, subscripts, and bare `..` ranges
	tokenizerProto.readValue = function patchedReadValue(this: Tokenizer): ValueToken | undefined {
		this.skipBlank();
		if (this.peek() === '/') {
			return readRegexLiteralValueToken(this);
		}
		const begin = this.p;

		let variable: ValueToken | undefined = this.readLiteral() || this.readQuoted();
		if (!variable) {
			variable =
				readDurationLiteralToken(this) ||
				readIsoDateLiteralToken(this) ||
				this.readNumber();
		}
		if (!variable && this.peek() === '[') {
			variable = readArrayLiteralToken(this);
		} else if (!variable && this.peek() === '(') {
			variable = this.readGroupOrRange();
		}

		const props = (
			this as unknown as {
				readProperties(isBegin?: boolean): Array<ValueToken | LiquidIdentifierToken>;
			}
		).readProperties(!variable);
		const lhs: ValueToken | undefined = props.length
			? new PropertyAccessTokenCtor(variable, props, this.input, begin, this.p)
			: variable;

		if (!lhs) {
			return undefined;
		}

		if (!TypeGuards.isRangeToken(lhs) && !getRangeEvaluationCarrier(lhs)) {
			if (this.peek() === '.' && this.peek(1) === '.' && this.peek(2) !== '.') {
				this.advance(2);
				this.assert(
					this.p < (this as unknown as InternalTokenizer).N && !isBlankChar(this.peek()),
					() =>
						`unexpected token ${this.snapshot()}, value expected immediately after ".."`,
				);
				const rhs = this.readValueOrThrow();
				return createRangeEvaluationToken(
					this.input,
					begin,
					this.p,
					lhs,
					rhs,
					this.file,
					false,
				) as unknown as ValueToken;
			}
		}

		return lhs;
	};

	// 7. `readFilter` using unified `<ArgList>` + Pass-1 filter validation
	tokenizerProto.readFilter = function patchedReadFilter(
		this: Tokenizer,
	): LiquidFilterToken | null {
		this.skipBlank();
		if (this.end() || this.peek() === ')' || this.peek() !== '|') {
			return null;
		}
		this.advance(1);
		const nameToken = this.readIdentifier();
		if (!nameToken.size()) {
			this.assert(this.end(), 'expected filter name');
			return null;
		}
		const filterName = nameToken.getText();
		const syncTracked = this as SyncTrackedTokenizer;
		if (filterName === 'content') {
			if (syncTracked[INLINE_SYNC_TOKENIZER_SYMBOL] === true) {
				const inlineErr = this.error(
					"Filter '| content' is asynchronous and cannot be used inside an inline '◊' expression.",
					nameToken.begin,
				) as Error & { hint?: string };
				inlineErr.hint =
					"Move '| content' into a fenced 'rhizome' codeblock (e.g. '{{ this | content }}').";
				throw inlineErr;
			}
			const syncStack = syncTracked[ACTIVE_SYNC_FILTER_STACK_SYMBOL];
			if (syncStack && syncStack.length > 0) {
				const enclosingFilter = syncStack[syncStack.length - 1]!;
				const syncErr = this.error(
					`Filter '| content' is asynchronous and cannot be evaluated inside synchronous '| ${enclosingFilter}' arguments.`,
					nameToken.begin,
				) as Error & { hint?: string };
				syncErr.hint = `Enrich items with '| content: "*" as prose' before '| ${enclosingFilter}' (e.g. '{{ notes | content: "*" as prose | ${enclosingFilter}: ... }}').`;
				throw syncErr;
			}
		}
		this.skipBlank();

		let parsedArgs: ParsedArgList;
		if (this.peek() === ':') {
			this.advance(1); // consume ':'
			if (SYNC_ARG_FILTER_NAMES.has(filterName)) {
				let stack = syncTracked[ACTIVE_SYNC_FILTER_STACK_SYMBOL];
				if (!stack) {
					stack = [];
					syncTracked[ACTIVE_SYNC_FILTER_STACK_SYMBOL] = stack;
				}
				stack.push(filterName);
				try {
					parsedArgs = parseArgListFromTokenizer(this, {
						stopAtFilterDelimiters: true,
						requireNonEmpty: true,
					});
				} finally {
					stack.pop();
				}
			} else {
				parsedArgs = parseArgListFromTokenizer(this, {
					stopAtFilterDelimiters: true,
					requireNonEmpty: true,
				});
			}
		} else if (this.peek() === '|' || this.peek() === ')' || this.end()) {
			parsedArgs = Object.freeze({
				positional: Object.freeze([]),
				named: Object.freeze([]),
			});
		} else {
			if (filterName === 'icon') {
				const bareModMatch = /^(as|asc|desc)(?![a-zA-Z0-9_-])/i.exec(this.remaining());
				if (bareModMatch) {
					const kw = bareModMatch[1]!.toLowerCase();
					const msg =
						kw === 'as'
							? "Unexpected 'as' clause on '| icon': wrap the icon pipeline in parentheses to name a projected field."
							: `Sort direction '${kw}' is not supported in '| icon' (only '| sort' accepts 'asc' / 'desc').`;
					const tokErr = this.error(msg, nameToken.begin) as Error & { hint?: string };
					tokErr.hint =
						'Wrap the icon pipeline in parentheses to name a projected field, e.g. \'("star" | icon) as Status\'.';
					throw tokErr;
				}
			}
			throw this.error(`expected ":" after filter '${filterName}', got ${this.snapshot()}`);
		}

		const validator = getFilterPass1Validator(filterName);
		if (validator) {
			validator(parsedArgs, filterName, (msg) => this.error(msg, nameToken.begin));
		}

		const legacyArgs: LiquidFilterArg[] = [
			...parsedArgs.positional.map((p) => p.expr),
			...parsedArgs.named.map((n): [string, ValueToken] => [n.key, n.expr]),
		];
		const token = new FilterTokenCtor(
			filterName,
			legacyArgs,
			this.input,
			nameToken.begin,
			this.p,
			this.file,
		);
		token[RHIZOME_PARSED_ARGS_SYMBOL] = parsedArgs;
		return token;
	};

	// 8. `Filter.prototype.render` lazy vs. structured-eager vs. legacy-eager dispatch
	installFilterRenderDispatchPatch(ensureRhizomeContextReady);

	Object.defineProperty(tokenizerProto, KERNEL_PATCHES_INSTALLED, {
		value: true,
		enumerable: false,
		configurable: false,
		writable: false,
	});
}
