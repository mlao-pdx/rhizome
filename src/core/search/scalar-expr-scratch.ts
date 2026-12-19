import type { DurationGrain } from './duration-algebra';
import type { CompiledScalarExpr } from './scalar-expr-plan';
import type { CalendarShiftMemo, DurationStep } from './temporal-shift';
import type { DateInterval, NormalizedDocument } from './types';

export const MAX_FAST_EXPR_DEPTH = 64;
export const MAX_FAST_DUR_DEPTH = 32;

export interface FastNumReg {
	tag: 'num' | 'vacuous' | 'invalid' | 'host_vacuous' | 'multi';
	num: number;
}

export interface FastTempReg {
	tag: 'int' | 'vacuous' | 'invalid' | 'host_vacuous' | 'multi';
	interval: DateInterval | null;
}

export interface DurReg {
	tag: 'dur' | 'vacuous' | 'invalid' | 'host_vacuous' | 'multi';
	months: number;
	days: number;
	ms: number;
	grain: DurationGrain;
	steps: readonly DurationStep[] | null;
	hasAnchor: boolean;
	anchorStart: DateInterval | null;
	anchorEnd: DateInterval | null;
	anchorTz: string;
}

export type EvalFastTempFn = (
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	timeZone: string,
	memo: CalendarShiftMemo | undefined,
	scratch: EvaluationScratch,
	out: FastTempReg,
	depth: number,
	strictNormalizedOnly: boolean,
) => void;

export type EvalFastNumFn = (
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	out: FastNumReg,
	timeZone: string,
	memo: CalendarShiftMemo | undefined,
	scratch: EvaluationScratch,
	depth: number,
) => void;

/**
 * Per-query-pass reusable scratch registers and bounded recursion pools for zero-allocation
 * single-value numeric, temporal, and duration fast paths.
 */
export interface EvaluationScratch {
	readonly numL: FastNumReg;
	readonly numR: FastNumReg;
	readonly numPoolL: readonly FastNumReg[];
	readonly numPoolR: readonly FastNumReg[];
	readonly tempL: FastTempReg;
	readonly tempR: FastTempReg;
	readonly tempPool: readonly FastTempReg[];
	readonly durL: DurReg;
	readonly durR: DurReg;
	readonly durPoolL: readonly DurReg[];
	readonly durPoolR: readonly DurReg[];
	readonly intPoolL: readonly FastTempReg[];
	readonly intPoolR: readonly FastTempReg[];
	readonly numScalarPool: readonly FastNumReg[];
}

function makeFastNumReg(): FastNumReg {
	return { tag: 'vacuous', num: 0 };
}

function makeFastTempReg(): FastTempReg {
	return { tag: 'vacuous', interval: null };
}

function makeDurReg(): DurReg {
	return {
		tag: 'vacuous',
		months: 0,
		days: 0,
		ms: 0,
		grain: 'day',
		steps: null,
		hasAnchor: false,
		anchorStart: null,
		anchorEnd: null,
		anchorTz: 'UTC',
	};
}

/** Allocates an isolated {@link EvaluationScratch} instance. */
export function createEvaluationScratch(): EvaluationScratch {
	return {
		numL: makeFastNumReg(),
		numR: makeFastNumReg(),
		numPoolL: Array.from({ length: MAX_FAST_EXPR_DEPTH }, makeFastNumReg),
		numPoolR: Array.from({ length: MAX_FAST_EXPR_DEPTH }, makeFastNumReg),
		tempL: makeFastTempReg(),
		tempR: makeFastTempReg(),
		tempPool: Array.from({ length: MAX_FAST_EXPR_DEPTH }, makeFastTempReg),
		durL: makeDurReg(),
		durR: makeDurReg(),
		durPoolL: Array.from({ length: MAX_FAST_DUR_DEPTH }, makeDurReg),
		durPoolR: Array.from({ length: MAX_FAST_DUR_DEPTH }, makeDurReg),
		intPoolL: Array.from({ length: MAX_FAST_DUR_DEPTH }, makeFastTempReg),
		intPoolR: Array.from({ length: MAX_FAST_DUR_DEPTH }, makeFastTempReg),
		numScalarPool: Array.from({ length: MAX_FAST_DUR_DEPTH }, makeFastNumReg),
	};
}

const scratchByMemo = new WeakMap<CalendarShiftMemo, EvaluationScratch>();

/**
 * Returns the {@link EvaluationScratch} bound to `memo` for zero per-document heap allocations
 * across a query pass, or allocates a fresh local instance when `memo` is omitted.
 */
export function getOrCreateEvaluationScratch(memo?: CalendarShiftMemo): EvaluationScratch {
	if (memo === undefined) {
		return createEvaluationScratch();
	}
	let scratch = scratchByMemo.get(memo);
	if (scratch === undefined) {
		scratch = createEvaluationScratch();
		scratchByMemo.set(memo, scratch);
	}
	return scratch;
}
