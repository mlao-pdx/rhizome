import { Temporal } from '@js-temporal/polyfill';
import {
	formatEpochMsToMinuteIso,
	MAX_SAFE_EPOCH_MS,
	parseSingleTemporalAtom,
	wallClockToUtcMs,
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
import { type DisplayGrain, TemporalDrop } from './temporal-drop';
import { isIteratorLike, isPromiseLike } from './rhizome-sync-eval';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

export interface OperatorTokenShape extends Token {
	readonly operator: string;
	getPrecedence(): number;
}

/**
 * Duration unit supported by standalone duration offset literals (e.g. `7d`, `2w`, `3mo`, `1y`).
 */
export type DurationOffsetUnit = 'y' | 'q' | 'mo' | 'w' | 'd' | 'h' | 'min' | 's' | 'ms';

const DURATION_LITERAL_RE = /^([+-]?\d+)(ms|min|mo|y|q|w|d|h|m|s)(?![a-zA-Z0-9_-])/i;
const ISO_DATE_LITERAL_RE = /^(\d{4}-\d{2}(?:-\d{2})?)(?![a-zA-Z0-9_:-])/;
const FINITE_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

/**
 * Unified 6-level operator precedence table (`5` tightest to `0` loosest),
 * matching `{% query %}` (`and` tighter than `or`, `not` tighter than `and`).
 */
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

/**
 * Non-hyphen binary operators matched via trie in binary-operator position (`expectOperand === false`).
 * Binary `'-'` is matched separately only when whitespace-delimited (`a - b`).
 */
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

/**
 * Unary prefix operator trie matched in operand position (`expectOperand === true`).
 */
export const UNARY_OP_TRIE = createTrie({
	not: true,
});

/**
 * Drop representing a relative duration offset token such as `7d`, `2w`, `3mo`, or `1y`.
 */
export class DurationOffsetDrop extends Drop {
	readonly amount: number;
	readonly unit: DurationOffsetUnit;
	readonly raw: string;

	constructor(amount: number, unit: DurationOffsetUnit, raw: string) {
		super();
		this.amount = amount;
		this.unit = unit;
		this.raw = raw;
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

	override evaluate(ctx: Context): TemporalDrop | string {
		const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
		const parsed = parseSingleTemporalAtom(this.rawIso, {
			allowYearOnly: false,
			allowRelative: false,
			timeZone,
			referenceTimeMs,
		});
		if (!parsed.ok) {
			return this.rawIso;
		}
		return TemporalDrop.fromDateInterval(parsed.interval, timeZone, referenceTimeMs);
	}

	override valid(): boolean {
		return true;
	}
}

/**
 * AST token for a standalone duration literal (`7d`, `2w`, `3mo`, `1y`, `12h`, `30min`, etc.).
 */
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

/**
 * AST token for an unquoted ISO calendar date literal (`YYYY-MM` or `YYYY-MM-DD`).
 */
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

function normalizeDurationUnit(rawUnit: string): DurationOffsetUnit {
	const lower = rawUnit.toLowerCase();
	if (lower === 'm') return 'min';
	return lower as DurationOffsetUnit;
}

/**
 * Attempts to read a standalone duration literal (`7d`, `-2w`, `3mo`, `1y`, etc.) at `tokenizer.p`.
 */
export function readDurationLiteralToken(tokenizer: Tokenizer): DurationLiteralToken | undefined {
	tokenizer.skipBlank();
	const rem = tokenizer.remaining();
	const match = DURATION_LITERAL_RE.exec(rem);
	if (!match) return undefined;
	const amount = Number(match[1]);
	if (!Number.isSafeInteger(amount)) return undefined;
	const raw = match[0];
	const begin = tokenizer.p;
	tokenizer.advance(raw.length);
	const drop = new DurationOffsetDrop(amount, normalizeDurationUnit(match[2]!), raw);
	return new DurationLiteralToken(drop, tokenizer.input, begin, tokenizer.p, tokenizer.file);
}

/**
 * Attempts to read an unquoted ISO date literal (`YYYY-MM` or `YYYY-MM-DD`) at `tokenizer.p`.
 */
export function readIsoDateLiteralToken(tokenizer: Tokenizer): IsoDateLiteralToken | undefined {
	tokenizer.skipBlank();
	const rem = tokenizer.remaining();
	const match = ISO_DATE_LITERAL_RE.exec(rem);
	if (!match) return undefined;
	const rawIso = match[1]!;
	const begin = tokenizer.p;
	tokenizer.advance(rawIso.length);
	return new IsoDateLiteralToken(rawIso, tokenizer.input, begin, tokenizer.p, tokenizer.file);
}

/**
 * Converts infix expression tokens into postfix order with left-associative binary operators
 * (`10 - 3 - 2 === 5`, `12 / 3 * 2 === 8`) and right-associative unary `not` (`not not x`).
 */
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
			allowYearOnly: false,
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

function buildDurationSpec(delta: number, unit: DurationOffsetUnit): Temporal.DurationLike {
	switch (unit) {
		case 'y':
			return { years: delta };
		case 'q':
			return { months: delta * 3 };
		case 'mo':
			return { months: delta };
		case 'w':
			return { weeks: delta };
		case 'd':
			return { days: delta };
		case 'h':
			return { hours: delta };
		case 'min':
			return { minutes: delta };
		case 's':
			return { seconds: delta };
		case 'ms':
			return { milliseconds: delta };
	}
}

/**
 * Shifts a {@link TemporalDrop} by `sign * duration.amount` in `drop.timeZone`, returning `null`
 * if the resulting date exceeds safe epoch bounds.
 */
export function shiftTemporalDropByDuration(
	drop: TemporalDrop,
	duration: DurationOffsetDrop,
	sign: 1 | -1,
): TemporalDrop | null {
	const delta = sign * duration.amount;
	const { unit } = duration;
	const { timeZone, referenceTimeMs, grain, isRange } = drop;
	const isCalendarUnit =
		unit === 'y' || unit === 'q' || unit === 'mo' || unit === 'w' || unit === 'd';

	try {
		const startZdt = Temporal.Instant.fromEpochMilliseconds(drop.start).toZonedDateTimeISO(
			timeZone,
		);
		const spec = buildDurationSpec(delta, unit);

		if (!isRange && grain === 'day' && isCalendarUnit) {
			const pd = startZdt.toPlainDate().add(spec);
			const nextPd = pd.add({ days: 1 });
			const start = wallClockToUtcMs(pd.year, pd.month, pd.day, 0, 0, 0, 0, timeZone);
			const end = wallClockToUtcMs(
				nextPd.year,
				nextPd.month,
				nextPd.day,
				0,
				0,
				0,
				0,
				timeZone,
			);
			if (Math.abs(start) > MAX_SAFE_EPOCH_MS || Math.abs(end) > MAX_SAFE_EPOCH_MS) {
				return null;
			}
			const raw = `${String(pd.year).padStart(4, '0')}-${String(pd.month).padStart(2, '0')}-${String(pd.day).padStart(2, '0')}`;
			return new TemporalDrop({
				start,
				end,
				grain: 'day',
				isRange: false,
				timeZone,
				referenceTimeMs,
				raw,
			});
		}

		if (!isRange && grain === 'month' && (unit === 'y' || unit === 'q' || unit === 'mo')) {
			const pd = startZdt.toPlainDate().with({ day: 1 }).add(spec);
			const nextPd = pd.add({ months: 1 });
			const start = wallClockToUtcMs(pd.year, pd.month, 1, 0, 0, 0, 0, timeZone);
			const end = wallClockToUtcMs(nextPd.year, nextPd.month, 1, 0, 0, 0, 0, timeZone);
			if (Math.abs(start) > MAX_SAFE_EPOCH_MS || Math.abs(end) > MAX_SAFE_EPOCH_MS) {
				return null;
			}
			const raw = `${String(pd.year).padStart(4, '0')}-${String(pd.month).padStart(2, '0')}`;
			return new TemporalDrop({
				start,
				end,
				grain: 'month',
				isRange: false,
				timeZone,
				referenceTimeMs,
				raw,
			});
		}

		if (!isRange && grain === 'year' && unit === 'y') {
			const targetYear = startZdt.year + delta;
			if (targetYear < 1000 || targetYear > 9999) return null;
			const start = wallClockToUtcMs(targetYear, 1, 1, 0, 0, 0, 0, timeZone);
			const end = wallClockToUtcMs(targetYear + 1, 1, 1, 0, 0, 0, 0, timeZone);
			const raw = String(targetYear).padStart(4, '0');
			return new TemporalDrop({
				start,
				end,
				grain: 'year',
				isRange: false,
				timeZone,
				referenceTimeMs,
				raw,
			});
		}

		const shiftedStart = startZdt.add(spec);
		const startMs = shiftedStart.epochMilliseconds;
		if (!isRange && !isCalendarUnit && grain === 'day') {
			const spanMs = unit === 'ms' ? 1 : unit === 's' ? 1_000 : 60_000;
			const endMs = startMs + spanMs;
			if (Math.abs(startMs) > MAX_SAFE_EPOCH_MS || Math.abs(endMs) > MAX_SAFE_EPOCH_MS) {
				return null;
			}
			const raw = formatEpochMsToMinuteIso(startMs, timeZone);
			return new TemporalDrop({
				start: startMs,
				end: endMs,
				grain: 'minute',
				isRange: false,
				timeZone,
				referenceTimeMs,
				raw,
			});
		}

		const endZdt = Temporal.Instant.fromEpochMilliseconds(drop.end).toZonedDateTimeISO(
			timeZone,
		);
		const shiftedEnd = endZdt.add(spec);
		const endMs = shiftedEnd.epochMilliseconds;
		if (
			Math.abs(startMs) > MAX_SAFE_EPOCH_MS ||
			Math.abs(endMs) > MAX_SAFE_EPOCH_MS ||
			endMs <= startMs
		) {
			return null;
		}
		const outGrain: DisplayGrain = isCalendarUnit ? grain : 'minute';
		const raw = isRange
			? `${formatEpochMsToMinuteIso(startMs, timeZone)}..${formatEpochMsToMinuteIso(endMs - 1, timeZone)}`
			: formatEpochMsToMinuteIso(startMs, timeZone);
		return new TemporalDrop({
			start: startMs,
			end: endMs,
			grain: outGrain,
			isRange,
			timeZone,
			referenceTimeMs,
			raw,
		});
	} catch {
		return null;
	}
}

function toArithmeticNumber(val: unknown): number | null {
	if (typeof val === 'number') {
		return Number.isFinite(val) ? val : null;
	}
	if (typeof val === 'string') {
		const trimmed = val.trim();
		if (trimmed.length === 0 || !FINITE_NUMBER_RE.test(trimmed)) {
			return null;
		}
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
): number | TemporalDrop | null | Generator<unknown, number | null, unknown> {
	if (rhs instanceof DurationOffsetDrop) {
		const tDrop = coerceTemporalForDurationOp(lhs, ctx);
		if (tDrop) return shiftTemporalDropByDuration(tDrop, rhs, 1);
	}
	if (lhs instanceof DurationOffsetDrop) {
		const tDrop = coerceTemporalForDurationOp(rhs, ctx);
		if (tDrop) return shiftTemporalDropByDuration(tDrop, lhs, 1);
	}
	return evalNumericBinaryOp(lhs, rhs, (l, r) => normalizeZero(l + r));
}

function* resumeAddOp(
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): Generator<unknown, number | TemporalDrop | null, unknown> {
	const lResolved: unknown = isPromiseLike(lhs) || isIteratorLike(lhs) ? yield lhs : lhs;
	const rResolved: unknown = isPromiseLike(rhs) || isIteratorLike(rhs) ? yield rhs : rhs;
	const out = evalAddResolved(lResolved, rResolved, ctx);
	return isIteratorLike(out) ? yield* out : out;
}

function evalSubtractResolved(
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): number | TemporalDrop | null | Generator<unknown, number | null, unknown> {
	if (rhs instanceof DurationOffsetDrop) {
		const tDrop = coerceTemporalForDurationOp(lhs, ctx);
		if (tDrop) return shiftTemporalDropByDuration(tDrop, rhs, -1);
	}
	return evalNumericBinaryOp(lhs, rhs, (l, r) => normalizeZero(l - r));
}

function* resumeSubtractOp(
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): Generator<unknown, number | TemporalDrop | null, unknown> {
	const lResolved: unknown = isPromiseLike(lhs) || isIteratorLike(lhs) ? yield lhs : lhs;
	const rResolved: unknown = isPromiseLike(rhs) || isIteratorLike(rhs) ? yield rhs : rhs;
	const out = evalSubtractResolved(lResolved, rResolved, ctx);
	return isIteratorLike(out) ? yield* out : out;
}

/**
 * Extends `baseOperators` with Rhizome's binary `*`, `/`, `%`, `+`, `-` operators
 * (supporting numeric arithmetic with `null` propagation on `/ 0`, `% 0`, or missing values,
 * plus `TemporalDrop` +/- {@link DurationOffsetDrop} date shifting).
 */
export function buildRhizomeOperators(baseOperators: Operators): Operators {
	return {
		...baseOperators,
		'*': (lhs: unknown, rhs: unknown) =>
			evalNumericBinaryOp(lhs, rhs, (l, r) => normalizeZero(l * r)),
		'/': (lhs: unknown, rhs: unknown) =>
			evalNumericBinaryOp(lhs, rhs, (l, r) => (r === 0 ? null : normalizeZero(l / r))),
		'%': (lhs: unknown, rhs: unknown) =>
			evalNumericBinaryOp(lhs, rhs, (l, r) => (r === 0 ? null : normalizeZero(l % r))),
		'+': (lhs: unknown, rhs: unknown, ctx: Context) => {
			if (
				isPromiseLike(lhs) ||
				isIteratorLike(lhs) ||
				isPromiseLike(rhs) ||
				isIteratorLike(rhs)
			) {
				return resumeAddOp(lhs, rhs, ctx);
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
			return evalSubtractResolved(lhs, rhs, ctx);
		},
	} as unknown as Operators;
}
