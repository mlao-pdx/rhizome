import { FORBIDDEN_KEYS, isVacuousOccurrence } from '@core/search';
import { isAnyUncertainDrop } from '@core/uncertain';
import {
	evalQuotedToken,
	Tokenizer,
	TokenKind,
	TypeGuards,
	type Context,
	type ValueToken,
} from 'liquidjs';
import { DurationDrop, DurationOffsetDrop } from './duration-drop';
import { hasClassifierSegmentSubToken, SentinelPropertySubToken } from './liquid-4vl-tokens';
import { NumericIntervalDrop } from './numeric-interval-drop';
import type { ParsedNamedArg, ParsedPositionalArg, ParsedTargetPath } from './rhizome-arg-parser';
import {
	evalExprOuterSync,
	evalExprWithItemSync,
	UNSAFE_PROTOTYPE_KEYS,
} from './rhizome-context-scope';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import type { WindowNeighbors } from './window-neighbors';

export const BRACKET_ORIG_INPUT_SYMBOL = Symbol.for('rhizome.bracketOrigInput');
const TELEMETRY_SYM = Symbol.for('rhizome.renderTelemetryCollector');

export function notifyTargetPathSkip(
	ctx: Context | undefined,
	path: string,
	reason: string,
	hint: string,
): void {
	if (!ctx) return;
	const globals = (ctx as unknown as { readonly globals?: Record<PropertyKey, unknown> }).globals;
	const col = globals?.[TELEMETRY_SYM] as
		{ recordTargetPathSkip?(p: string, r: string, h: string): void } | undefined;
	col?.recordTargetPathSkip?.(path, reason, hint);
}

export type TargetPathSegmentPart =
	| {
			readonly kind: 'static';
			readonly key: string;
			readonly bracketIndex: number | null;
	  }
	| {
			readonly kind: 'dynamic';
			readonly expr: ValueToken;
			readonly rawExpr: string;
	  };

export interface ResolvedTargetStep {
	readonly key: string;
	readonly intIndex: number | null;
	readonly rawPath: string;
}

const PURE_NON_NEGATIVE_INT_RE = /^(?:0|[1-9]\d*)$/;

function sliceBalancedBracketInterior(
	tokenizer: Tokenizer,
	bracketOpenPos: number,
): { readonly raw: string; readonly closePos: number } {
	const start = tokenizer.p;
	let depthBracket = 1;
	let quote: string | null = null;
	while (!tokenizer.end()) {
		const ch = tokenizer.peek();
		if (quote !== null) {
			if (ch === '\\') {
				tokenizer.advance(Math.min(2, tokenizer.input.length - tokenizer.p));
				continue;
			}
			if (ch === quote) quote = null;
			tokenizer.advance(1);
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			tokenizer.advance(1);
			continue;
		}
		if (ch === '[') depthBracket++;
		else if (ch === ']') {
			depthBracket--;
			if (depthBracket === 0) {
				const closePos = tokenizer.p;
				const raw = tokenizer.input.slice(start, closePos).trim();
				tokenizer.advance(1);
				return { raw, closePos };
			}
		}
		tokenizer.advance(1);
	}
	throw tokenizer.error('Expected "]" to close target path bracket expression.', bracketOpenPos);
}

/**
 * Parses `[ "quoted" ]`, `[ <NonNegativeInt> ]`, or dynamic `[ <FilteredExpr> ]` inside a `<TargetPath>`,
 * preserving exact character offsets from `tokenizer.input`.
 */
export function parseTargetBracketSegment(tokenizer: Tokenizer): TargetPathSegmentPart {
	const bracketPos = tokenizer.p;
	tokenizer.advance(1);
	tokenizer.skipBlank();
	if (tokenizer.peek() === ']') {
		throw tokenizer.error(
			'Empty bracket segment "[]" is not allowed in target path.',
			bracketPos,
		);
	}

	const savedInner = tokenizer.p;
	const subQuoted = tokenizer.readQuoted();
	if (subQuoted) {
		tokenizer.skipBlank();
		if (tokenizer.peek() === ']') {
			const seg = evalQuotedToken(subQuoted);
			if (seg.length === 0) {
				throw tokenizer.error(
					'Empty quoted key \'""\' is not allowed in target path after "as".',
					savedInner,
				);
			}
			if (UNSAFE_PROTOTYPE_KEYS.has(seg)) {
				throw tokenizer.error(
					`Unsafe target path segment '${seg}' is not allowed after "as".`,
					savedInner,
				);
			}
			tokenizer.advance(1);
			return Object.freeze({ kind: 'static', key: seg, bracketIndex: null });
		}
	}
	tokenizer.p = savedInner;

	const { raw: rawInner, closePos } = sliceBalancedBracketInterior(tokenizer, bracketPos);
	if (PURE_NON_NEGATIVE_INT_RE.test(rawInner)) {
		const idx = Number(rawInner);
		if (Number.isSafeInteger(idx)) {
			return Object.freeze({ kind: 'static', key: rawInner, bracketIndex: idx });
		}
	}

	const patchedInput =
		tokenizer.input.slice(0, bracketPos) +
		'(' +
		tokenizer.input.slice(bracketPos + 1, closePos) +
		')';
	const subTokenizer = new Tokenizer(patchedInput, undefined, tokenizer.file);
	subTokenizer.p = bracketPos;
	const expr = subTokenizer.readValue();
	subTokenizer.skipBlank();
	if (!expr || !subTokenizer.end()) {
		throw tokenizer.error(
			`Invalid bracket expression '[${rawInner}]' in target path.`,
			savedInner,
		);
	}
	Object.defineProperty(expr, BRACKET_ORIG_INPUT_SYMBOL, {
		value: tokenizer.input,
		enumerable: false,
	});
	return Object.freeze({ kind: 'dynamic', expr, rawExpr: rawInner });
}

export function assertStaticOnlyTargetPath(
	targetPath: ParsedTargetPath | null,
	constructLabel: string,
	createError: (message: string) => Error,
): void {
	if (targetPath !== null && targetPath.hasDynamicSegments) {
		throw createError(
			`Dynamic bracket target path 'as ${targetPath.raw}' is not supported in ${constructLabel}; ${constructLabel} requires a static target path known before execution.`,
		);
	}
}

function coerceEvaluatedDynamicSegment(
	rawVal: unknown,
	rawExpr: string,
	rawPath: string,
	ctx: Context,
): ResolvedTargetStep | null {
	const u = unwrapLiquidValue(rawVal);
	const recordSkip = (reason: string, hint: string): null => {
		notifyTargetPathSkip(ctx, rawPath, reason, hint);
		return null;
	};

	if (u instanceof TemporalDrop) {
		const iso = u.toString();
		if (iso.length === 0 || FORBIDDEN_KEYS.has(iso) || UNSAFE_PROTOTYPE_KEYS.has(iso)) {
			return recordSkip(
				`Bracket key \`[${rawExpr}]\` evaluated to an empty or reserved key; write skipped.`,
				'Ensure dynamic date keys evaluate to a valid calendar date.',
			);
		}
		return { key: iso, intIndex: null, rawPath };
	}

	if (
		u === null ||
		u === undefined ||
		isVacuousOccurrence(u) ||
		typeof u === 'boolean' ||
		isAnyUncertainDrop(u) ||
		u instanceof DurationDrop ||
		u instanceof DurationOffsetDrop ||
		u instanceof NumericIntervalDrop ||
		typeof u === 'object'
	) {
		return recordSkip(
			`Bracket key \`[${rawExpr}]\` evaluated to a missing, uncertain, or non-key value; write skipped.`,
			'Use a crisp non-empty string, finite number, or date as a dynamic target path key.',
		);
	}
	if (typeof u === 'number') {
		if (!Number.isFinite(u)) {
			return recordSkip(
				`Bracket key \`[${rawExpr}]\` evaluated to \`${String(u)}\`; write skipped.`,
				'Ensure dynamic numeric keys evaluate to a finite number.',
			);
		}
		const clean = u === 0 ? 0 : u;
		return {
			key: String(clean),
			intIndex: Number.isSafeInteger(clean) ? clean : null,
			rawPath,
		};
	}
	if (typeof u === 'string') {
		if (u.length === 0) {
			return recordSkip(
				`Bracket key \`[${rawExpr}]\` evaluated to an empty string; write skipped.`,
				'Filter out blank keys or provide a non-empty fallback with `| default:`.',
			);
		}
		if (FORBIDDEN_KEYS.has(u) || UNSAFE_PROTOTYPE_KEYS.has(u)) {
			return recordSkip(
				`Bracket key \`[${rawExpr}]\` evaluated to reserved prototype key \`${u}\`; write skipped.`,
				'Avoid reserved object keys (`__proto__`, `constructor`, `prototype`).',
			);
		}
		return { key: u, intIndex: null, rawPath };
	}
	return recordSkip(
		`Bracket key \`[${rawExpr}]\` evaluated to an unsupported key; write skipped.`,
		'Use a crisp string, finite number, or date key.',
	);
}

export function resolveImplicitDynamicLeafSegmentsSync(
	arg: ParsedPositionalArg | ParsedNamedArg,
	ctx: Context,
): readonly string[] | null {
	if (
		!TypeGuards.isPropertyAccessToken(arg.expr) ||
		arg.expr.variable !== undefined ||
		hasClassifierSegmentSubToken(arg.expr)
	) {
		return null;
	}
	const props = arg.expr.props;
	if (props.length < 2) return null;
	for (let i = 0; i < props.length - 1; i++) {
		const mid = props[i]!;
		if (mid instanceof SentinelPropertySubToken) {
			if (mid.isClassifier) return null;
			continue;
		}
		if (
			typeof (mid as { readonly content?: unknown }).content === 'string' &&
			!TypeGuards.isQuotedToken(mid) &&
			UNSAFE_PROTOTYPE_KEYS.has((mid as unknown as { readonly content: string }).content)
		) {
			return null;
		}
		if (TypeGuards.isQuotedToken(mid) && UNSAFE_PROTOTYPE_KEYS.has(evalQuotedToken(mid))) {
			return null;
		}
	}
	const last = props[props.length - 1]!;
	if (last instanceof SentinelPropertySubToken) return null;
	const evaluated = evalExprOuterSync(last, ctx, true);
	if (typeof evaluated !== 'string' && typeof evaluated !== 'number') return null;
	const key = String(evaluated);
	if (key.length === 0 || UNSAFE_PROTOTYPE_KEYS.has(key)) return null;
	return Object.freeze([key]);
}

export function resolveRuntimeTargetSteps(
	arg: ParsedPositionalArg | ParsedNamedArg,
	ctx: Context,
	fallbackDynamicLeaf: (
		arg: ParsedPositionalArg | ParsedNamedArg,
		ctx: Context,
	) => readonly string[] | null,
	options?: {
		readonly useItemScope?: boolean;
		readonly item?: unknown;
		readonly neighbors?: WindowNeighbors | undefined;
	},
): readonly ResolvedTargetStep[] | null {
	if (arg.targetPath !== null) {
		const parts = arg.targetPath.parts;
		const rawPath = arg.targetPath.raw;
		const out: ResolvedTargetStep[] = new Array<ResolvedTargetStep>(parts.length);
		for (let i = 0; i < parts.length; i++) {
			const p = parts[i]!;
			if (p.kind === 'static') {
				out[i] = { key: p.key, intIndex: p.bracketIndex, rawPath };
			} else {
				const raw = options?.useItemScope
					? evalExprWithItemSync(p.expr, ctx, options.item, options.neighbors)
					: evalExprOuterSync(p.expr, ctx);
				const coerced = coerceEvaluatedDynamicSegment(raw, p.rawExpr, rawPath, ctx);
				if (coerced === null) return null;
				out[i] = coerced;
			}
		}
		return out;
	}
	const fallback = fallbackDynamicLeaf(arg, ctx);
	if (!fallback) return null;
	const rawPath = fallback.join('.');
	return fallback.map((key) => ({ key, intIndex: null, rawPath }));
}

export function hasNumericSubscriptLeaf(expr: ValueToken, ctx: Context): boolean {
	if (!TypeGuards.isPropertyAccessToken(expr) || expr.props.length === 0) return false;
	const last = expr.props[expr.props.length - 1]!;
	if (TypeGuards.isNumberToken(last)) return true;
	if (
		last.kind === TokenKind.Word ||
		TypeGuards.isQuotedToken(last) ||
		last instanceof SentinelPropertySubToken
	) {
		return false;
	}
	return expr.props.length >= 2 && typeof evalExprOuterSync(last, ctx, true) === 'number';
}
