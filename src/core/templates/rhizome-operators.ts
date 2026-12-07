import {
	isClockDurationUnit,
	normalizeDurationUnit as normalizeSharedDurationUnit,
	parseSingleTemporalAtom,
	shiftDateInterval,
	type DurationStep,
	type DurationUnit,
} from '@core/search';
import {
	createTrie,
	Drop,
	Expression,
	Token,
	TokenKind,
	Tokenizer,
	toValue,
	TypeGuards,
	type Context,
	type Operators,
} from 'liquidjs';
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

/**
 * Drop representing a relative duration offset token (`7d`, `2w`, `3mo`, `1q`, `30min`, `500ms`)
 * or combined duration (`1w + 2d`).
 */
export class DurationOffsetDrop extends Drop {
	readonly amount: number;
	readonly unit: DurationOffsetUnit;
	readonly raw: string;
	readonly steps: readonly DurationStep[];

	constructor(
		amount: number,
		unit: DurationOffsetUnit,
		raw: string,
		steps?: readonly DurationStep[],
	) {
		super();
		this.amount = amount;
		this.unit = unit;
		this.raw = raw;
		this.steps = steps ?? Object.freeze([{ amount, unit }]);
	}

	override toString(): string {
		return this.raw;
	}
}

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

/**
 * Shifts a {@link TemporalDrop} by `sign * duration` using shared `shiftDateInterval`,
 * returning `null` if the resulting interval overflows safe epoch bounds or lands on a skipped date.
 */
export function shiftTemporalDropByDuration(
	drop: TemporalDrop,
	duration: DurationOffsetDrop,
	sign: 1 | -1,
): TemporalDrop | null {
	let current: TemporalDrop | null = drop;
	for (let i = 0; i < duration.steps.length; i++) {
		const step = duration.steps[i]!;
		current = shiftSingleStepDrop(current, sign * step.amount, step.unit);
		if (!current) return null;
	}
	return current;
}

function combineDurationDrops(
	lhs: DurationOffsetDrop,
	rhs: DurationOffsetDrop,
	sign: 1 | -1,
): DurationOffsetDrop | null {
	const nextSteps: DurationStep[] = [...lhs.steps];
	for (const s of rhs.steps) {
		const signed = sign * s.amount;
		if (!Number.isSafeInteger(signed)) return null;
		nextSteps.push({ amount: signed, unit: s.unit });
	}
	const op = sign === 1 ? '+' : '-';
	return new DurationOffsetDrop(
		nextSteps[0]!.amount,
		nextSteps[0]!.unit,
		`${lhs.raw}${op}${rhs.raw}`,
		Object.freeze(nextSteps),
	);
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

function resolveOperandToValueSyncOrPending(operand: unknown): unknown {
	if (isPromiseLike(operand) || isIteratorLike(operand)) {
		return resumeOperandToValue(operand);
	}
	return toValue(operand);
}

function* resumeOperandToValue(operand: unknown): Generator<unknown, unknown, unknown> {
	const resolved: unknown = yield operand;
	return yield toValue(resolved);
}

function* resumeNumericBinaryOp(
	lPendingOrVal: unknown,
	rhs: unknown,
	compute: (l: number, r: number) => number | null,
): Generator<unknown, number | null, unknown> {
	const lVal: unknown =
		isPromiseLike(lPendingOrVal) || isIteratorLike(lPendingOrVal)
			? yield lPendingOrVal
			: lPendingOrVal;
	const rCandidate: unknown = resolveOperandToValueSyncOrPending(rhs);
	const rVal: unknown =
		isPromiseLike(rCandidate) || isIteratorLike(rCandidate) ? yield rCandidate : rCandidate;
	const l = toArithmeticNumber(lVal);
	const r = toArithmeticNumber(rVal);
	if (l === null || r === null) return null;
	return compute(l, r);
}

function evalNumericBinaryOp(
	lhs: unknown,
	rhs: unknown,
	compute: (l: number, r: number) => number | null,
): number | null | Generator<unknown, number | null, unknown> {
	const lVal: unknown = resolveOperandToValueSyncOrPending(lhs);
	if (isPromiseLike(lVal) || isIteratorLike(lVal)) {
		return resumeNumericBinaryOp(lVal, rhs, compute);
	}
	const rVal: unknown = resolveOperandToValueSyncOrPending(rhs);
	if (isPromiseLike(rVal) || isIteratorLike(rVal)) {
		return resumeNumericBinaryOp(lVal, rVal, compute);
	}
	const l = toArithmeticNumber(lVal);
	const r = toArithmeticNumber(rVal);
	if (l === null || r === null) return null;
	return compute(l, r);
}

function evalAddResolved(
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): number | TemporalDrop | DurationOffsetDrop | null | Generator<unknown, number | null, unknown> {
	if (lhs instanceof DurationOffsetDrop && rhs instanceof DurationOffsetDrop) {
		return combineDurationDrops(lhs, rhs, 1);
	}
	if (rhs instanceof DurationOffsetDrop) {
		const tDrop = coerceTemporalForDurationOp(lhs, ctx);
		return tDrop ? shiftTemporalDropByDuration(tDrop, rhs, 1) : null;
	}
	if (lhs instanceof DurationOffsetDrop) {
		const tDrop = coerceTemporalForDurationOp(rhs, ctx);
		return tDrop ? shiftTemporalDropByDuration(tDrop, lhs, 1) : null;
	}
	return evalNumericBinaryOp(lhs, rhs, (l, r) => normalizeZero(l + r));
}

function* resumeAddOp(
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): Generator<unknown, number | TemporalDrop | DurationOffsetDrop | null, unknown> {
	const lResolved: unknown = isPromiseLike(lhs) || isIteratorLike(lhs) ? yield lhs : lhs;
	const rResolved: unknown = isPromiseLike(rhs) || isIteratorLike(rhs) ? yield rhs : rhs;
	if (is4VLPredicateMode(ctx)) {
		return evalLiquid4VLArithmetic('+', lResolved, rResolved, ctx) as unknown as null;
	}
	const out = evalAddResolved(lResolved, rResolved, ctx);
	return isIteratorLike(out) ? yield* out : out;
}

function evalSubtractResolved(
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): number | TemporalDrop | DurationOffsetDrop | null | Generator<unknown, number | null, unknown> {
	if (lhs instanceof DurationOffsetDrop && rhs instanceof DurationOffsetDrop) {
		return combineDurationDrops(lhs, rhs, -1);
	}
	if (rhs instanceof DurationOffsetDrop) {
		const tDrop = coerceTemporalForDurationOp(lhs, ctx);
		return tDrop ? shiftTemporalDropByDuration(tDrop, rhs, -1) : null;
	}
	if (lhs instanceof DurationOffsetDrop) {
		return null;
	}
	return evalNumericBinaryOp(lhs, rhs, (l, r) => normalizeZero(l - r));
}

function* resumeSubtractOp(
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): Generator<unknown, number | TemporalDrop | DurationOffsetDrop | null, unknown> {
	const lResolved: unknown = isPromiseLike(lhs) || isIteratorLike(lhs) ? yield lhs : lhs;
	const rResolved: unknown = isPromiseLike(rhs) || isIteratorLike(rhs) ? yield rhs : rhs;
	if (is4VLPredicateMode(ctx)) {
		return evalLiquid4VLArithmetic('-', lResolved, rResolved, ctx) as unknown as null;
	}
	const out = evalSubtractResolved(lResolved, rResolved, ctx);
	return isIteratorLike(out) ? yield* out : out;
}

function* resume4VLMulOp(
	op: '*' | '/' | '%',
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): Generator<unknown, unknown, unknown> {
	const lResolved: unknown = isPromiseLike(lhs) || isIteratorLike(lhs) ? yield lhs : lhs;
	const rResolved: unknown = isPromiseLike(rhs) || isIteratorLike(rhs) ? yield rhs : rhs;
	return evalLiquid4VLArithmetic(op, lResolved, rResolved, ctx);
}

export function buildRhizomeOperators(baseOperators: Operators): Operators {
	const makeMulHandler =
		(op: '*' | '/' | '%', compute: (l: number, r: number) => number | null) =>
		(lhs: unknown, rhs: unknown, ctx: Context) => {
			if (is4VLPredicateMode(ctx)) {
				if (
					isPromiseLike(lhs) ||
					isIteratorLike(lhs) ||
					isPromiseLike(rhs) ||
					isIteratorLike(rhs)
				) {
					return resume4VLMulOp(op, lhs, rhs, ctx);
				}
				return evalLiquid4VLArithmetic(op, lhs, rhs, ctx);
			}
			return evalNumericBinaryOp(lhs, rhs, compute);
		};

	return {
		...baseOperators,
		'*': makeMulHandler('*', (l, r) => normalizeZero(l * r)),
		'/': makeMulHandler('/', (l, r) => (r === 0 ? null : normalizeZero(l / r))),
		'%': makeMulHandler('%', (l, r) => (r === 0 ? null : normalizeZero(l % r))),
		'+': (lhs: unknown, rhs: unknown, ctx: Context) => {
			if (
				isPromiseLike(lhs) ||
				isIteratorLike(lhs) ||
				isPromiseLike(rhs) ||
				isIteratorLike(rhs)
			) {
				return resumeAddOp(lhs, rhs, ctx);
			}
			if (is4VLPredicateMode(ctx)) {
				return evalLiquid4VLArithmetic('+', lhs, rhs, ctx);
			}
			return evalAddResolved(lhs, rhs, ctx);
		},
		'-': (lhs: unknown, rhs: unknown, ctx: Context) => {
			if (
				isPromiseLike(lhs) ||
				isIteratorLike(lhs) ||
				isPromiseLike(rhs) ||
				isIteratorLike(rhs)
			) {
				return resumeSubtractOp(lhs, rhs, ctx);
			}
			if (is4VLPredicateMode(ctx)) {
				return evalLiquid4VLArithmetic('-', lhs, rhs, ctx);
			}
			return evalSubtractResolved(lhs, rhs, ctx);
		},
	} as unknown as Operators;
}
