import {
	addOrSubtractDurationSpans,
	divideDurationByNumber,
	divideDurationSpans,
	isClockDurationUnit,
	normalizeDurationUnit as normalizeSharedDurationUnit,
	parseSingleTemporalAtom,
	scaleDurationSpan,
	shiftDateInterval,
	subtractDateIntervals,
	type DurationStep,
	type DurationUnit,
} from '@core/search';
import {
	createTrie,
	Expression,
	Token,
	TokenKind,
	Tokenizer,
	toValue,
	TypeGuards,
	type Context,
	type Operators,
} from 'liquidjs';
import {
	coerceToDurationSpan,
	DurationDrop,
	DurationOffsetDrop,
	isDurationDropInstance,
} from './duration-drop';
import { evalLiquid4VLArithmetic } from './liquid-4vl-arithmetic';
import { is4VLPredicateMode } from './liquid-4vl-tokens';
import { isIteratorLike, isPromiseLike } from './rhizome-sync-eval';
import {
	finestDisplayGrain,
	formatEpochMsAtGrain,
	TemporalDrop,
	type DisplayGrain,
} from './temporal-drop';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

export interface OperatorTokenShape extends Token {
	readonly operator: string;
	getPrecedence(): number;
}

export type DurationOffsetUnit = DurationUnit;

const DURATION_LITERAL_RE = /^([+-]?\d+)(ms|min|mo|y|q|w|d|h|m|s)(?![a-zA-Z0-9_-])/i;
const COMPACT_OFFSET_PART = String.raw`[+-]\d+(?:ms|min|mo|y|q|w|d|h|m|s)`;
const ISO_DATE_LITERAL_RE = new RegExp(
	String.raw`^(\d{4}-(?:Q\d+|W\d+|\d{2}(?:-\d{2}(?:${COMPACT_OFFSET_PART}(?![a-zA-Z0-9_])|(?:T| (?=\d{2}:\d{2}))\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?))(?![a-zA-Z0-9_:])`,
	'i',
);
const FINITE_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

export const RHIZOME_OPERATOR_PRECEDENCES: Readonly<Record<string, number>> = Object.freeze({
	'*': 5,
	'/': 5,
	'%': 5,
	'+': 4,
	'-': 4,
	'==': 3,
	'!=': 3,
	'>': 3,
	'<': 3,
	'>=': 3,
	'<=': 3,
	contains: 3,
	matches: 3,
	is: 3,
	not: 2,
	and: 1,
	or: 0,
});

export const BINARY_NON_HYPHEN_OP_TRIE = createTrie({
	'==': true,
	'!=': true,
	'>=': true,
	'<=': true,
	'>': true,
	'<': true,
	'+': true,
	'*': true,
	'/': true,
	'%': true,
	contains: true,
	matches: true,
	and: true,
	or: true,
});

export const UNARY_OP_TRIE = createTrie({
	not: true,
});

export { DurationDrop, DurationOffsetDrop };

class ConstantDropExpression<T> extends Expression {
	readonly constantValue: T;

	constructor(constantValue: T) {
		super([]);
		this.constantValue = constantValue;
	}
	override evaluate(): T {
		return this.constantValue;
	}
	override valid(): boolean {
		return true;
	}
}

class IsoDateLiteralExpression extends Expression {
	readonly rawIso: string;

	constructor(rawIso: string) {
		super([]);
		this.rawIso = rawIso;
	}

	override evaluate(ctx: Context): TemporalDrop {
		const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
		const parsed = parseSingleTemporalAtom(this.rawIso, {
			allowYearOnly: false,
			allowRelative: false,
			timeZone,
			referenceTimeMs,
		});
		if (!parsed.ok) {
			throw new Error(`Invalid temporal literal '${this.rawIso}' in timezone '${timeZone}'.`);
		}
		return TemporalDrop.fromDateInterval(parsed.interval, timeZone, referenceTimeMs);
	}

	override valid(): boolean {
		return true;
	}
}

export class DurationLiteralToken extends Token {
	readonly initial: Expression;
	readonly filters: LiquidFilterToken[] = [];
	readonly drop: DurationOffsetDrop;
	readonly content: DurationOffsetDrop;

	constructor(
		drop: DurationOffsetDrop,
		input: string,
		begin: number,
		end: number,
		file?: string,
	) {
		super(TokenKind.FilteredValue, input, begin, end, file);
		this.drop = drop;
		this.content = drop;
		this.initial = new ConstantDropExpression(drop);
	}
}

export class IsoDateLiteralToken extends Token {
	readonly initial: Expression;
	readonly filters: LiquidFilterToken[] = [];
	readonly rawIso: string;

	constructor(rawIso: string, input: string, begin: number, end: number, file?: string) {
		super(TokenKind.FilteredValue, input, begin, end, file);
		this.rawIso = rawIso;
		this.initial = new IsoDateLiteralExpression(rawIso);
	}
}

export function readDurationLiteralToken(tokenizer: Tokenizer): DurationLiteralToken | undefined {
	tokenizer.skipBlank();
	const rem = tokenizer.remaining();
	const match = DURATION_LITERAL_RE.exec(rem);
	if (!match) return undefined;
	const amount = Number(match[1]);
	const unit = normalizeSharedDurationUnit(match[2]!);
	if (!Number.isSafeInteger(amount) || !unit) return undefined;
	const raw = match[0];
	const begin = tokenizer.p;
	tokenizer.advance(raw.length);
	const drop = new DurationOffsetDrop(amount, unit, raw);
	return new DurationLiteralToken(drop, tokenizer.input, begin, tokenizer.p, tokenizer.file);
}

/**
 * Reads an unquoted ISO temporal literal (`YYYY-Q[1-4]`, `YYYY-W01..W53`, `YYYY-MM`,
 * `YYYY-MM-DD`, compact offsets, or `YYYY-MM-DD[T ]HH:mm[:ss[.sss]][Z|±HH:mm]`) at `tokenizer.p`,
 * throwing `TokenizationError` if malformed (e.g. `2025-W53`, `2026-W1`, `2026-Q5`, `2026-02-30`).
 */
export function readIsoDateLiteralToken(tokenizer: Tokenizer): IsoDateLiteralToken | undefined {
	tokenizer.skipBlank();
	const rem = tokenizer.remaining();
	const match = ISO_DATE_LITERAL_RE.exec(rem);
	if (!match) return undefined;
	const rawIso = match[1]!;
	const begin = tokenizer.p;
	const check = parseSingleTemporalAtom(rawIso, {
		allowYearOnly: false,
		allowRelative: false,
		timeZone: 'UTC',
		referenceTimeMs: 0,
	});
	if (!check.ok) {
		throw tokenizer.error(`Invalid temporal literal '${rawIso}'.`, begin);
	}
	tokenizer.advance(rawIso.length);
	return new IsoDateLiteralToken(rawIso, tokenizer.input, begin, tokenizer.p, tokenizer.file);
}

export function toRhizomePostfix(tokens: Iterable<Token>): Token[] {
	const out: Token[] = [];
	const ops: OperatorTokenShape[] = [];
	for (const token of tokens) {
		if (TypeGuards.isOperatorToken(token)) {
			const opTok = token as unknown as OperatorTokenShape;
			if (opTok.operator !== 'not') {
				const prec = RHIZOME_OPERATOR_PRECEDENCES[opTok.operator] ?? opTok.getPrecedence();
				while (ops.length > 0) {
					const top = ops[ops.length - 1]!;
					const topPrec =
						RHIZOME_OPERATOR_PRECEDENCES[top.operator] ?? top.getPrecedence();
					if (topPrec >= prec) {
						out.push(ops.pop()!);
					} else {
						break;
					}
				}
			}
			ops.push(opTok);
		} else {
			out.push(token);
		}
	}
	while (ops.length > 0) {
		out.push(ops.pop()!);
	}
	return out;
}

function coerceTemporalForDurationOp(val: unknown, ctx: Context): TemporalDrop | null {
	if (val instanceof TemporalDrop) return val;
	if (typeof val === 'string') {
		const trimmed = val.trim();
		if (trimmed.length === 0) return null;
		const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
		const parsed = parseSingleTemporalAtom(trimmed, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		if (parsed.ok) {
			return TemporalDrop.fromDateInterval(parsed.interval, timeZone, referenceTimeMs);
		}
	}
	return null;
}

function shiftSingleStepDrop(
	drop: TemporalDrop,
	amount: number,
	unit: DurationOffsetUnit,
): TemporalDrop | null {
	if (!Number.isSafeInteger(amount)) return null;
	const { timeZone, referenceTimeMs, grain, isRange } = drop;
	const shifted = shiftDateInterval(drop.toDateInterval(), amount, unit, timeZone);
	if (!shifted) return null;

	let outGrain: DisplayGrain = grain;
	let outIsRange = isRange;

	if (amount !== 0) {
		if (isClockDurationUnit(unit)) {
			const clockGrain: DisplayGrain =
				unit === 'ms' ? 'ms' : unit === 's' ? 'second' : 'minute';
			outGrain = finestDisplayGrain(grain, clockGrain);
			if (
				grain === 'year' ||
				grain === 'quarter' ||
				grain === 'month' ||
				grain === 'week' ||
				grain === 'day'
			) {
				outIsRange = true;
			}
		} else if (!isRange && shifted.grain !== 'range') {
			if (
				shifted.grain === 'year' ||
				shifted.grain === 'quarter' ||
				shifted.grain === 'month' ||
				shifted.grain === 'week' ||
				shifted.grain === 'day'
			) {
				outGrain = shifted.grain;
				outIsRange = false;
			}
		} else {
			const calGrain: DisplayGrain =
				unit === 'y'
					? 'year'
					: unit === 'q'
						? 'quarter'
						: unit === 'mo'
							? 'month'
							: unit === 'w'
								? 'week'
								: 'day';
			outGrain = finestDisplayGrain(grain, calGrain);
			outIsRange = true;
		}
	}

	const leftIso = formatEpochMsAtGrain(shifted.start, outGrain, timeZone);
	const raw = outIsRange
		? `${leftIso}..${formatEpochMsAtGrain(Math.max(shifted.start, shifted.end - 1), outGrain, timeZone)}`
		: leftIso;
	return new TemporalDrop({
		start: shifted.start,
		end: shifted.end,
		grain: outGrain,
		isRange: outIsRange,
		timeZone,
		referenceTimeMs,
		raw,
	});
}

export function shiftTemporalDropBySteps(
	drop: TemporalDrop,
	steps: readonly DurationStep[],
	sign: 1 | -1,
): TemporalDrop | null {
	let current: TemporalDrop | null = drop;
	for (let i = 0; i < steps.length; i++) {
		const step = steps[i]!;
		current = shiftSingleStepDrop(current, sign * step.amount, step.unit);
		if (!current) return null;
	}
	return current;
}

/**
 * Shifts a {@link TemporalDrop} by `sign * duration` using shared `shiftDateInterval`,
 * returning `null` if the resulting interval overflows safe epoch bounds or lands on a skipped date.
 */
export function shiftTemporalDropByDuration(
	drop: TemporalDrop,
	duration: DurationOffsetDrop | DurationDrop,
	sign: 1 | -1,
): TemporalDrop | null {
	const steps = duration instanceof DurationDrop ? duration.toShiftSteps() : duration.steps;
	return steps ? shiftTemporalDropBySteps(drop, steps, sign) : null;
}

function readCtxLanguage(ctx: Context): string {
	const meta = readContextTemporalMeta(ctx);
	return meta.language && meta.language.trim().length > 0 ? meta.language.trim() : 'en';
}

function toArithmeticNumber(val: unknown): number | null {
	if (typeof val === 'number') {
		return Number.isFinite(val) ? val : null;
	}
	if (typeof val === 'string') {
		const trimmed = val.trim();
		if (trimmed.length === 0 || !FINITE_NUMBER_RE.test(trimmed)) return null;
		const n = Number(trimmed);
		return Number.isFinite(n) ? n : null;
	}
	return null;
}

function normalizeZero(n: number): number | null {
	if (!Number.isFinite(n)) return null;
	return n === 0 ? 0 : n;
}

type ResolvedArithResult = number | TemporalDrop | DurationDrop | DurationOffsetDrop | null;

function evalBinaryArithSync(
	op: '*' | '/' | '%' | '+' | '-',
	lVal: unknown,
	rVal: unknown,
	ctx: Context,
): ResolvedArithResult {
	const lDur = isDurationDropInstance(lVal);
	const rDur = isDurationDropInstance(rVal);

	if (op === '%') {
		if (lDur || rDur) return null;
		const l = toArithmeticNumber(lVal);
		const r = toArithmeticNumber(rVal);
		return l !== null && r !== null && r !== 0 ? normalizeZero(l % r) : null;
	}

	if (op === '*') {
		if (lDur && rDur) return null;
		if (lDur || rDur) {
			const span = coerceToDurationSpan(lDur ? lVal : rVal);
			const num = toArithmeticNumber(lDur ? rVal : lVal);
			if (!span || num === null) return null;
			const scaled = scaleDurationSpan(span, num);
			return scaled ? new DurationDrop(scaled, readCtxLanguage(ctx)) : null;
		}
		const l = toArithmeticNumber(lVal);
		const r = toArithmeticNumber(rVal);
		return l !== null && r !== null ? normalizeZero(l * r) : null;
	}

	if (op === '/') {
		if (lDur && rDur) {
			const lSpan = coerceToDurationSpan(lVal);
			const rSpan = coerceToDurationSpan(rVal);
			if (!lSpan || !rSpan) return null;
			return divideDurationSpans(lSpan, rSpan);
		}
		if (lDur) {
			const span = coerceToDurationSpan(lVal);
			const num = toArithmeticNumber(rVal);
			if (!span || num === null || num === 0) return null;
			const scaled = divideDurationByNumber(span, num);
			return scaled ? new DurationDrop(scaled, readCtxLanguage(ctx)) : null;
		}
		if (rDur) return null;
		const l = toArithmeticNumber(lVal);
		const r = toArithmeticNumber(rVal);
		return l !== null && r !== null && r !== 0 ? normalizeZero(l / r) : null;
	}

	if (op === '+') {
		if (lDur && rDur) {
			const lSpan = coerceToDurationSpan(lVal);
			const rSpan = coerceToDurationSpan(rVal);
			if (!lSpan || !rSpan) return null;
			const combined = addOrSubtractDurationSpans(lSpan, rSpan, 1);
			return combined ? new DurationDrop(combined, readCtxLanguage(ctx)) : null;
		}
		if (rDur) {
			const tDrop = coerceTemporalForDurationOp(lVal, ctx);
			return tDrop ? shiftTemporalDropByDuration(tDrop, rVal, 1) : null;
		}
		if (lDur) {
			const tDrop = coerceTemporalForDurationOp(rVal, ctx);
			return tDrop ? shiftTemporalDropByDuration(tDrop, lVal, 1) : null;
		}
		const l = toArithmeticNumber(lVal);
		const r = toArithmeticNumber(rVal);
		return l !== null && r !== null ? normalizeZero(l + r) : null;
	}

	// op === '-'
	if (lDur && rDur) {
		const lSpan = coerceToDurationSpan(lVal);
		const rSpan = coerceToDurationSpan(rVal);
		if (!lSpan || !rSpan) return null;
		const combined = addOrSubtractDurationSpans(lSpan, rSpan, -1);
		return combined ? new DurationDrop(combined, readCtxLanguage(ctx)) : null;
	}
	if (rDur) {
		const tDrop = coerceTemporalForDurationOp(lVal, ctx);
		return tDrop ? shiftTemporalDropByDuration(tDrop, rVal, -1) : null;
	}
	if (lDur) return null;

	const l = toArithmeticNumber(lVal);
	const r = toArithmeticNumber(rVal);
	if (l !== null && r !== null) {
		return normalizeZero(l - r);
	}

	const lTemp = coerceTemporalForDurationOp(lVal, ctx);
	const rTemp = coerceTemporalForDurationOp(rVal, ctx);
	if (lTemp && rTemp) {
		const { timeZone, language } = readContextTemporalMeta(ctx);
		const span = subtractDateIntervals(
			lTemp.toDateInterval(),
			rTemp.toDateInterval(),
			timeZone,
		);
		const lang = language && language.trim().length > 0 ? language.trim() : 'en';
		return span ? new DurationDrop(span, lang) : null;
	}
	return null;
}

function* resumeArithOp(
	op: '*' | '/' | '%' | '+' | '-',
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): Generator<unknown, unknown, unknown> {
	const lStep: unknown = isPromiseLike(lhs) || isIteratorLike(lhs) ? yield lhs : lhs;
	const rStep: unknown = isPromiseLike(rhs) || isIteratorLike(rhs) ? yield rhs : rhs;
	if (is4VLPredicateMode(ctx)) {
		return evalLiquid4VLArithmetic(op, lStep, rStep, ctx);
	}
	const lVal: unknown = yield toValue(lStep);
	const rVal: unknown = yield toValue(rStep);
	return evalBinaryArithSync(op, lVal, rVal, ctx);
}

export function buildRhizomeOperators(baseOperators: Operators): Operators {
	const makeArithHandler =
		(op: '*' | '/' | '%' | '+' | '-') => (lhs: unknown, rhs: unknown, ctx: Context) => {
			if (
				isPromiseLike(lhs) ||
				isIteratorLike(lhs) ||
				isPromiseLike(rhs) ||
				isIteratorLike(rhs)
			) {
				return resumeArithOp(op, lhs, rhs, ctx);
			}
			if (is4VLPredicateMode(ctx)) {
				return evalLiquid4VLArithmetic(op, lhs, rhs, ctx);
			}
			const lVal: unknown = toValue(lhs);
			if (isPromiseLike(lVal) || isIteratorLike(lVal)) {
				return resumeArithOp(op, lVal, rhs, ctx);
			}
			const rVal: unknown = toValue(rhs);
			if (isPromiseLike(rVal) || isIteratorLike(rVal)) {
				return resumeArithOp(op, lVal, rVal, ctx);
			}
			return evalBinaryArithSync(op, lVal, rVal, ctx);
		};

	return {
		...baseOperators,
		'*': makeArithHandler('*'),
		'/': makeArithHandler('/'),
		'%': makeArithHandler('%'),
		'+': makeArithHandler('+'),
		'-': makeArithHandler('-'),
	} as unknown as Operators;
}
