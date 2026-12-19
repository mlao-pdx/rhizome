import {
	normalizeDurationUnit as normalizeSharedDurationUnit,
	parseSingleTemporalAtom,
	type DurationUnit,
} from '@core/search';
import {
	createTrie,
	Expression,
	Token,
	TokenKind,
	Tokenizer,
	TypeGuards,
	type Context,
} from 'liquidjs';
import { DurationOffsetDrop } from './duration-drop';
import { TemporalDrop } from './temporal-drop';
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
