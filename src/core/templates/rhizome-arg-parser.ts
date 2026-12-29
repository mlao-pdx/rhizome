import {
	evalQuotedToken,
	TokenKind,
	Tokenizer,
	TypeGuards,
	type Context,
	type Token,
	type ValueToken,
} from 'liquidjs';
import { assertWritableUserIdentifier, UNSAFE_PROTOTYPE_KEYS } from './rhizome-context-scope';
import { hasClassifierSegmentSubToken, SentinelPropertySubToken } from './liquid-4vl-tokens';
import {
	parseTargetBracketSegment,
	resolveImplicitDynamicLeafSegmentsSync,
	resolveRuntimeTargetSteps,
	type ResolvedTargetStep,
	type TargetPathSegmentPart,
} from './target-path-dynamic';
import type { WindowNeighbors } from './window-neighbors';

export {
	assertStaticOnlyTargetPath,
	type ResolvedTargetStep,
	type TargetPathSegmentPart,
} from './target-path-dynamic';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

/** Symbol storing the parsed {@link ParsedArgList} on a LiquidJS `FilterToken`. */
export const RHIZOME_PARSED_ARGS_SYMBOL = Symbol.for('rhizome.parsedFilterArgs');

/** Symbol marking a filter as lazy (receiving raw {@link ParsedArgList} AST tokens). */
export const RHIZOME_LAZY_FILTER_SYMBOL = Symbol.for('rhizome.lazyFilter');

/** Symbol marking an eager filter that receives a structured {@link EvaluatedArgList}. */
export const RHIZOME_STRUCTURED_EAGER_FILTER_SYMBOL = Symbol.for('rhizome.structuredEagerFilter');

/** Sort direction postfix modifier (`asc` or `desc`). */
export type ArgSortDirection = 'asc' | 'desc';

/** Validated multi-segment target path parsed after the `as` keyword. */
export interface ParsedTargetPath {
	/** Static segments (or static leading prefix when `hasDynamicSegments` is `true`). */
	readonly segments: readonly string[];
	readonly parts: readonly TargetPathSegmentPart[];
	readonly hasDynamicSegments: boolean;
	readonly raw: string;
}

/**
 * Positional argument parsed by {@link parseArgListFromTokenizer}: `<Expr> [asc|desc] [as <TargetPath>]`.
 */
export interface ParsedPositionalArg {
	readonly kind: 'positional';
	readonly expr: ValueToken;
	readonly rawExpr: string;
	readonly direction: ArgSortDirection | null;
	readonly targetPath: ParsedTargetPath | null;
	readonly begin: number;
	readonly end: number;
}

/**
 * Named option argument parsed by {@link parseArgListFromTokenizer}: `<Identifier>: <Expr> [as <TargetPath>]`.
 */
export interface ParsedNamedArg {
	readonly kind: 'named';
	readonly key: string;
	readonly expr: ValueToken;
	readonly rawExpr: string;
	readonly targetPath: ParsedTargetPath | null;
	readonly begin: number;
	readonly end: number;
}

/**
 * Unified `<ArgList>` AST produced for both Rhizome filters and Rhizome tags.
 */
export interface ParsedArgList {
	readonly positional: readonly ParsedPositionalArg[];
	readonly named: readonly ParsedNamedArg[];
	/** True when parsed directly after filter name without a `:` separator (`| sort desc`). */
	readonly colonless?: boolean;
}

/**
 * Outer-evaluated argument bundle passed to structured eager Rhizome filters.
 */
export interface EvaluatedArgList {
	readonly positional: readonly unknown[];
	readonly named: ReadonlyMap<string, unknown>;
	readonly duplicateNamedKeys: readonly string[];
}

/**
 * Pass-1 validator registered per filter name to reject invalid arity, quoted property paths,
 * unknown option keys, or disallowed `asc`/`desc`/`as` modifiers at compile time.
 */
export type FilterPass1Validator = (
	args: ParsedArgList,
	filterName: string,
	createError: (message: string) => Error,
) => void;

export const EMPTY_PARSED_ARG_LIST: ParsedArgList = Object.freeze({
	positional: Object.freeze([]),
	named: Object.freeze([]),
});

export const EMPTY_EVALUATED_ARG_LIST: EvaluatedArgList = Object.freeze({
	positional: Object.freeze([]),
	named: new Map<string, unknown>(),
	duplicateNamedKeys: Object.freeze([]),
});

let filterPass1Validators: Map<string, FilterPass1Validator> | undefined;

function getFilterValidatorMap(): Map<string, FilterPass1Validator> {
	filterPass1Validators ??= new Map<string, FilterPass1Validator>();
	return filterPass1Validators;
}

/**
 * Registers (or updates) a Pass-1 compile-time argument validator for `filterName`.
 */
export function registerFilterPass1Validator(
	filterName: string,
	validator: FilterPass1Validator,
): void {
	getFilterValidatorMap().set(filterName, validator);
}

/**
 * Looks up a registered Pass-1 argument validator for `filterName`.
 */
export function getFilterPass1Validator(filterName: string): FilterPass1Validator | undefined {
	return filterPass1Validators?.get(filterName);
}

/**
 * Marks `fn` as a lazy filter handler so `Filter.prototype.render` passes `(value, parsedArgs)`
 * without eagerly evaluating per-item expressions in the outer scope.
 */
export function markLazyFilter<T extends (...args: never[]) => unknown>(fn: T): T {
	Object.defineProperty(fn, Symbol.for('rhizome.lazyFilter'), {
		value: true,
		enumerable: false,
		configurable: false,
		writable: false,
	});
	return fn;
}

/**
 * Marks `fn` as a structured eager filter handler receiving `(value, evaluatedArgs)` where
 * positional and named arguments have already been evaluated in the outer context.
 */
export function markStructuredEagerFilter<
	T extends (
		this: { readonly context?: Context; readonly token?: LiquidFilterToken } | void,
		value: unknown,
		args: EvaluatedArgList,
	) => unknown,
>(fn: T): T {
	Object.defineProperty(fn, Symbol.for('rhizome.structuredEagerFilter'), {
		value: true,
		enumerable: false,
		configurable: false,
		writable: false,
	});
	return fn;
}

const PLAIN_OPTION_KEY_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*/;
const PLAIN_KEYWORD_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*/;
const BINARY_OP_START_RE =
	/^(?:\?(?:==|!=|>=|<=|>|<|in|contains|overlaps|matches)\??|(?:==|!=|>=|<=|>|<)\??|[+\-*/%]|(?:and|or|in\??|contains\??|overlaps\??|matches|is)(?![a-zA-Z0-9_-]))/;

function isBlankChar(ch: string | undefined): boolean {
	return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function validateTargetSegment(
	seg: string,
	quoted: boolean,
	isFirst: boolean,
	tokenizer: Tokenizer,
	pos: number,
): void {
	if (seg.length === 0) {
		throw tokenizer.error('Target path segment after "as" cannot be empty.', pos);
	}
	if (UNSAFE_PROTOTYPE_KEYS.has(seg)) {
		throw tokenizer.error(
			`Unsafe target path segment '${seg}' is not allowed after "as".`,
			pos,
		);
	}
	if (!quoted) {
		if (seg.startsWith('@')) {
			throw tokenizer.error(
				`Cannot project into read-only '@' variable '${seg}' after "as".`,
				pos,
			);
		}
		if (isFirst) {
			assertWritableUserIdentifier(seg, "'as <TargetPath>'", (msg) =>
				tokenizer.error(msg, pos),
			);
		}
	}
}

/**
 * Parses `<TargetPath>` immediately after the `as` keyword:
 * `( Identifier | QuotedString ) ( "." Identifier | "." QuotedString | "[" QuotedString "]" )*`.
 */
export function parseTargetPathFromTokenizer(tokenizer: Tokenizer): ParsedTargetPath {
	tokenizer.skipBlank();
	const pathBegin = tokenizer.p;
	const segments: string[] = [];
	const parts: TargetPathSegmentPart[] = [];
	let hasDynamicSegments = false;

	if (tokenizer.peek() === '[') {
		throw tokenizer.error(
			"Dynamic root variable names ('as [...]') are not supported; start target paths with a static identifier (e.g. 'as items[idx]').",
			pathBegin,
		);
	}

	const firstQuoted = tokenizer.readQuoted();
	if (firstQuoted) {
		const seg = evalQuotedToken(firstQuoted);
		validateTargetSegment(seg, true, true, tokenizer, pathBegin);
		segments.push(seg);
		parts.push(Object.freeze({ kind: 'static', key: seg, bracketIndex: null }));
	} else {
		const firstIdent = tokenizer.readNonEmptyIdentifier();
		if (!firstIdent) {
			throw tokenizer.error(
				`Expected target identifier or quoted string after 'as', got ${tokenizer.snapshot()}`,
				pathBegin,
			);
		}
		const seg = firstIdent.content;
		validateTargetSegment(seg, false, true, tokenizer, firstIdent.begin);
		segments.push(seg);
		parts.push(Object.freeze({ kind: 'static', key: seg, bracketIndex: null }));
	}

	while (!tokenizer.end()) {
		const ch = tokenizer.peek();
		if (ch === '.' && tokenizer.peek(1) !== '.') {
			const dotPos = tokenizer.p;
			tokenizer.advance(1);
			if (tokenizer.end() || isBlankChar(tokenizer.peek())) {
				throw tokenizer.error(
					'Expected property identifier or quoted key immediately after "." in target path.',
					dotPos,
				);
			}
			const subPos = tokenizer.p;
			const subQuoted = tokenizer.readQuoted();
			if (subQuoted) {
				const seg = evalQuotedToken(subQuoted);
				validateTargetSegment(seg, true, false, tokenizer, subPos);
				if (!hasDynamicSegments) segments.push(seg);
				parts.push(Object.freeze({ kind: 'static', key: seg, bracketIndex: null }));
				continue;
			}
			const subIdent = tokenizer.readNonEmptyIdentifier();
			if (!subIdent) {
				throw tokenizer.error(
					`Expected property identifier after "." in target path, got ${tokenizer.snapshot()}`,
					subPos,
				);
			}
			validateTargetSegment(subIdent.content, false, false, tokenizer, subIdent.begin);
			if (!hasDynamicSegments) segments.push(subIdent.content);
			parts.push(
				Object.freeze({ kind: 'static', key: subIdent.content, bracketIndex: null }),
			);
			continue;
		}

		if (ch === '[') {
			const part = parseTargetBracketSegment(tokenizer);
			if (part.kind === 'dynamic') {
				hasDynamicSegments = true;
			} else if (!hasDynamicSegments) {
				segments.push(part.key);
			}
			parts.push(part);
			continue;
		}

		break;
	}

	return Object.freeze({
		segments: Object.freeze(segments),
		parts: Object.freeze(parts),
		hasDynamicSegments,
		raw: tokenizer.input.slice(pathBegin, tokenizer.p).trim(),
	});
}

function tryReadDirection(tokenizer: Tokenizer): ArgSortDirection | null {
	const saved = tokenizer.p;
	tokenizer.skipBlank();
	const match = PLAIN_KEYWORD_RE.exec(tokenizer.remaining());
	if (!match) {
		tokenizer.p = saved;
		return null;
	}
	const word = match[0].toLowerCase();
	if (word === 'asc' || word === 'desc') {
		tokenizer.advance(match[0].length);
		return word;
	}
	tokenizer.p = saved;
	return null;
}

function tryReadAsClause(tokenizer: Tokenizer): ParsedTargetPath | null {
	const saved = tokenizer.p;
	tokenizer.skipBlank();
	const match = PLAIN_KEYWORD_RE.exec(tokenizer.remaining());
	if (!match || match[0] !== 'as') {
		tokenizer.p = saved;
		return null;
	}
	tokenizer.advance(2); // 'as'
	return parseTargetPathFromTokenizer(tokenizer);
}

export interface ParseArgListOptions {
	readonly stopAtFilterDelimiters?: boolean;
	readonly requireNonEmpty?: boolean;
	readonly allowPositionalAfterNamed?: boolean;
}

/**
 * Parses Rhizome's unified `<ArgList>` grammar from `tokenizer`:
 * `PositionalArg ("," PositionalArg)* ("," NamedArg)* | NamedArg ("," NamedArg)*`.
 */
export function parseArgListFromTokenizer(
	tokenizer: Tokenizer,
	options: ParseArgListOptions = {},
): ParsedArgList {
	const stopAtFilter = options.stopAtFilterDelimiters === true;
	const isAtStop = (): boolean =>
		tokenizer.end() || (stopAtFilter && (tokenizer.peek() === '|' || tokenizer.peek() === ')'));

	tokenizer.skipBlank();
	if (isAtStop()) {
		if (options.requireNonEmpty) {
			throw tokenizer.error(`Expected argument after ":", got ${tokenizer.snapshot()}`);
		}
		return Object.freeze({ positional: Object.freeze([]), named: Object.freeze([]) });
	}

	const positional: ParsedPositionalArg[] = [];
	const named: ParsedNamedArg[] = [];

	while (true) {
		tokenizer.skipBlank();
		const argBegin = tokenizer.p;

		if (tokenizer.peek() === ',') {
			throw tokenizer.error('Expected expression before "," in argument list.', argBegin);
		}

		// Probe for `Identifier ":"` named argument
		let matchedNamedKey: string | null = null;
		const keyMatch = PLAIN_OPTION_KEY_RE.exec(tokenizer.remaining());
		if (keyMatch) {
			const candidateKey = keyMatch[0];
			tokenizer.advance(candidateKey.length);
			tokenizer.skipBlank();
			if (tokenizer.peek() === ':' && tokenizer.peek(1) !== ':') {
				if (candidateKey === 'as') {
					throw tokenizer.error(
						"'as' is a keyword for 'as <TargetPath>', not a named option key.",
						argBegin,
					);
				}
				tokenizer.advance(1); // consume ':'
				matchedNamedKey = candidateKey;
			} else {
				tokenizer.p = argBegin;
			}
		}

		if (matchedNamedKey !== null) {
			tokenizer.skipBlank();
			const exprBegin = tokenizer.p;
			const expr = tokenizer.readValue();
			if (!expr) {
				throw tokenizer.error(
					`Expected expression after '${matchedNamedKey}:', got ${tokenizer.snapshot()}`,
					exprBegin,
				);
			}
			const rawExpr = tokenizer.input.slice(exprBegin, tokenizer.p).trim();
			const targetPath = tryReadAsClause(tokenizer);
			named.push(
				Object.freeze({
					kind: 'named',
					key: matchedNamedKey,
					expr,
					rawExpr,
					targetPath,
					begin: argBegin,
					end: tokenizer.p,
				}),
			);
		} else {
			const exprBegin = tokenizer.p;
			const expr = tokenizer.readValue();
			if (!expr) {
				throw tokenizer.error(
					`Expected expression in argument list, got ${tokenizer.snapshot()}`,
					exprBegin,
				);
			}
			const rawExpr = tokenizer.input.slice(exprBegin, tokenizer.p).trim();
			if (named.length > 0 && !options.allowPositionalAfterNamed) {
				const lastNamed = named[named.length - 1]!;
				throw tokenizer.error(
					`Positional argument '${rawExpr}' cannot appear after named option '${lastNamed.key}: ...'. Place all positional arguments before named options.`,
					argBegin,
				);
			}
			const direction = tryReadDirection(tokenizer);
			const targetPath = tryReadAsClause(tokenizer);
			positional.push(
				Object.freeze({
					kind: 'positional',
					expr,
					rawExpr,
					direction,
					targetPath,
					begin: argBegin,
					end: tokenizer.p,
				}),
			);
		}

		tokenizer.skipBlank();
		if (isAtStop()) {
			break;
		}
		if (tokenizer.peek() === ',') {
			const commaPos = tokenizer.p;
			tokenizer.advance(1);
			tokenizer.skipBlank();
			if (isAtStop()) {
				throw tokenizer.error('Unexpected trailing "," in argument list.', commaPos);
			}
			continue;
		}

		const remTrimmed = tokenizer.remaining().trimStart();
		if ((!stopAtFilter && remTrimmed.startsWith('|')) || BINARY_OP_START_RE.test(remTrimmed)) {
			throw tokenizer.error(
				`Unparenthesized operator or filter pipeline near ${tokenizer.snapshot()}: wrap complex argument expressions in parentheses '(...)'.`,
			);
		}
		throw tokenizer.error(
			`Unexpected token ${tokenizer.snapshot()} in argument list (separate arguments with ',' or wrap expressions in '(...)').`,
		);
	}

	return Object.freeze({
		positional: Object.freeze(positional),
		named: Object.freeze(named),
	});
}

/**
 * Convenience wrapper parsing a standalone raw argument string (such as `tagToken.args`)
 * using Rhizome's unified `<ArgList>` grammar.
 */
export function parseArgListFromString(
	rawArgs: string,
	file?: string,
	options?: ParseArgListOptions,
): ParsedArgList {
	const tokenizer = new Tokenizer(rawArgs, undefined, file);
	return parseArgListFromTokenizer(tokenizer, { stopAtFilterDelimiters: false, ...options });
}

function isIdentifierSubToken(token: Token): token is Token & { readonly content: string } {
	return token.kind === TokenKind.Word && 'content' in token;
}

/**
 * Resolves the explicit `as <TargetPath>` segments or falls back to the universal omission rule
 * (`x` -\> `[leaf(x)]` on bare property/variable paths like `file.basename`, `properties["due date"]`,
 * `@this.tags`, or `title`). Returns `null` when `arg.expr` is a literal, bare `@global`, or
 * computed `(...)` expression without an explicit `as` clause.
 */
export function resolveStaticTargetSegments(
	arg: ParsedPositionalArg | ParsedNamedArg,
): readonly string[] | null {
	if (arg.targetPath !== null) {
		return arg.targetPath.hasDynamicSegments ? null : arg.targetPath.segments;
	}
	if (
		!TypeGuards.isPropertyAccessToken(arg.expr) ||
		arg.expr.variable !== undefined ||
		hasClassifierSegmentSubToken(arg.expr)
	) {
		return null;
	}
	const props = arg.expr.props;
	if (props.length === 0) return null;

	if (props.length === 1) {
		const only = props[0]!;
		if (isIdentifierSubToken(only)) {
			const name = only.content;
			if (
				name.startsWith('@') ||
				name === 'this' ||
				name === 'query' ||
				UNSAFE_PROTOTYPE_KEYS.has(name)
			) {
				return null;
			}
			return Object.freeze([name]);
		}
		return null;
	}

	for (let i = 0; i < props.length - 1; i++) {
		const mid = props[i]!;
		if (mid instanceof SentinelPropertySubToken) {
			if (mid.isClassifier) return null;
			continue;
		}
		if (isIdentifierSubToken(mid) && UNSAFE_PROTOTYPE_KEYS.has(mid.content)) {
			return null;
		}
		if (TypeGuards.isQuotedToken(mid) && UNSAFE_PROTOTYPE_KEYS.has(evalQuotedToken(mid))) {
			return null;
		}
	}

	const last = props[props.length - 1]!;
	if (last instanceof SentinelPropertySubToken) {
		return null;
	}
	if (isIdentifierSubToken(last)) {
		const name = last.content;
		if (name.startsWith('@') || UNSAFE_PROTOTYPE_KEYS.has(name)) return null;
		return Object.freeze([name]);
	}
	if (TypeGuards.isQuotedToken(last)) {
		const name = evalQuotedToken(last);
		if (name.length === 0 || UNSAFE_PROTOTYPE_KEYS.has(name)) return null;
		return Object.freeze([name]);
	}
	return null;
}

export function resolveTargetStepsSync(
	arg: ParsedPositionalArg | ParsedNamedArg,
	ctx: Context,
	options?: {
		readonly useItemScope?: boolean;
		readonly item?: unknown;
		readonly neighbors?: WindowNeighbors | undefined;
	},
): readonly ResolvedTargetStep[] | null {
	const staticSegs = resolveStaticTargetSegments(arg);
	if (staticSegs !== null && arg.targetPath === null) {
		const rawPath = staticSegs.join('.');
		return staticSegs.map((key) => ({ key, intIndex: null, rawPath }));
	}
	return resolveRuntimeTargetSteps(arg, ctx, resolveImplicitDynamicLeafSegmentsSync, options);
}

export function resolveDynamicLeafTargetSegmentsSync(
	arg: ParsedPositionalArg | ParsedNamedArg,
	ctx: Context,
): readonly string[] | null {
	const staticSegs = resolveStaticTargetSegments(arg);
	if (staticSegs !== null) return staticSegs;
	const steps = resolveRuntimeTargetSteps(arg, ctx, resolveImplicitDynamicLeafSegmentsSync);
	return steps ? Object.freeze(steps.map((s) => s.key)) : null;
}

/**
 * Pass-1 check returning `true` iff `tok` is a dynamic bracket property lookup (`obj[keyExpr]`)
 * capable of resolving a target leaf segment at Pass 2 via {@link resolveDynamicLeafTargetSegmentsSync}.
 */
export function canResolveDynamicLeafTargetSegments(tok: ValueToken): boolean {
	if (
		!TypeGuards.isPropertyAccessToken(tok) ||
		tok.variable !== undefined ||
		hasClassifierSegmentSubToken(tok) ||
		tok.props.length < 2
	) {
		return false;
	}
	for (let i = 0; i < tok.props.length - 1; i++) {
		const mid = tok.props[i]!;
		if (mid instanceof SentinelPropertySubToken) {
			if (mid.isClassifier) return false;
			continue;
		}
		if (isIdentifierSubToken(mid) && UNSAFE_PROTOTYPE_KEYS.has(mid.content)) return false;
		if (TypeGuards.isQuotedToken(mid) && UNSAFE_PROTOTYPE_KEYS.has(evalQuotedToken(mid))) {
			return false;
		}
	}
	const last = tok.props[tok.props.length - 1]!;
	return (
		!(last instanceof SentinelPropertySubToken) &&
		!TypeGuards.isNumberToken(last) &&
		!TypeGuards.isRangeToken(last)
	);
}

/**
 * Pass-1 guard rejecting static quoted string literals (`"..."` / `'...'`) in property-key
 * filter positions, instructing the author to remove the quotes.
 */
export function assertNotQuotedPropertyKey(
	expr: ValueToken,
	filterCallSyntax: string,
	createError: (message: string) => Error,
): void {
	if (TypeGuards.isQuotedToken(expr)) {
		const inner = evalQuotedToken(expr).trim();
		const suggestion = inner.length > 0 ? `${filterCallSyntax}: ${inner}` : filterCallSyntax;
		throw createError(
			`Static string literal ${expr.getText()} is not a property lookup in '${filterCallSyntax}'. Remove quotes around property paths (e.g. '${suggestion}') — in Rhizome, quotes always denote a string literal.`,
		);
	}
}

/**
 * Rejects `asc` / `desc` direction modifiers when a filter or tag does not accept sort directions.
 */
export function assertNoDirectionModifiers(
	args: ParsedArgList,
	constructLabel: string,
	createError: (message: string) => Error,
): void {
	for (const pos of args.positional) {
		if (pos.direction !== null) {
			throw createError(
				`Sort direction '${pos.direction}' is not supported in ${constructLabel} (only '| sort' accepts 'asc' / 'desc').`,
			);
		}
	}
}

/**
 * Rejects `as <TargetPath>` clauses on arguments where field projection/aliasing is not supported.
 */
export function assertNoAsClauses(
	args: ParsedArgList,
	constructLabel: string,
	createError: (message: string) => Error,
	options: { readonly allowPositional?: boolean; readonly allowNamed?: boolean } = {},
): void {
	if (!options.allowPositional) {
		for (const pos of args.positional) {
			if (pos.targetPath !== null) {
				throw createError(`Unexpected 'as ${pos.targetPath.raw}' in ${constructLabel}.`);
			}
		}
	}
	if (!options.allowNamed) {
		for (const nam of args.named) {
			if (nam.targetPath !== null) {
				throw createError(
					`Unexpected 'as ${nam.targetPath.raw}' on option '${nam.key}:' in ${constructLabel}.`,
				);
			}
		}
	}
}

/**
 * Validates that every named argument key in `args` belongs to `allowedKeys` and has no duplicate keys.
 */
export function assertAllowedNamedKeys(
	args: ParsedArgList,
	allowedKeys: ReadonlySet<string>,
	constructLabel: string,
	createError: (message: string) => Error,
): void {
	const seen = new Set<string>();
	for (const nam of args.named) {
		if (!allowedKeys.has(nam.key)) {
			const allowedList = [...allowedKeys].map((k) => `'${k}:'`).join(', ');
			const hint =
				allowedKeys.size > 0
					? ` Supported options: ${allowedList}.`
					: ' This construct takes no named options.';
			throw createError(`Unknown option '${nam.key}:' in ${constructLabel}.${hint}`);
		}
		if (seen.has(nam.key)) {
			throw createError(`Duplicate option '${nam.key}:' in ${constructLabel}.`);
		}
		seen.add(nam.key);
	}
}

/**
 * Writes `value` into `targetObj` along `segments`, creating intermediate `null`-prototype or plain
 * nested objects safely while guarding against prototype pollution.
 */
export function writeDeepTargetPath(
	targetObj: Record<string, unknown>,
	segments: readonly string[],
	value: unknown,
): void {
	if (segments.length === 0) return;
	let cursor: Record<string, unknown> = targetObj;
	for (let i = 0; i < segments.length - 1; i++) {
		const seg = segments[i]!;
		if (UNSAFE_PROTOTYPE_KEYS.has(seg)) return;
		const existing = cursor[seg];
		if (typeof existing === 'object' && existing !== null && !Array.isArray(existing)) {
			cursor = existing as Record<string, unknown>;
		} else {
			const nextObj: Record<string, unknown> = {};
			cursor[seg] = nextObj;
			cursor = nextObj;
		}
	}
	const leaf = segments[segments.length - 1]!;
	if (UNSAFE_PROTOTYPE_KEYS.has(leaf)) return;
	cursor[leaf] = value;
}
