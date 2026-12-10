import type { Context, Liquid } from 'liquidjs';
import type { DurationDrop } from './duration-drop';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import {
	createReducerAccumulator,
	feedValueIntoReducerAccumulator,
	finalizeReducerAccumulator,
	type ReducerKind,
} from './reducer-utils';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	EMPTY_PARSED_ARG_LIST,
	type EvaluatedArgList,
	markLazyFilter,
	markStructuredEagerFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprWithItemSync } from './rhizome-context-scope';
import {
	numberFilter,
	type NumberFormatSignOption,
	type NumberFormatStyleOption,
} from './number-filter';
import {
	parseFiniteRangeNumber,
	readContextTemporalMeta,
	type TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import { getWindowNeighborsFromCollection } from './window-filter';

export { numberFilter, type NumberFormatSignOption, type NumberFormatStyleOption };

function normalizeMathZero(n: number): number | null {
	if (!Number.isFinite(n)) return null;
	return n === 0 ? 0 : n;
}

registerFilterPass1Validator('round', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| round'", err);
	assertNoAsClauses(args, "'| round'", err);
	assertAllowedNamedKeys(args, new Set(), "'| round'", err);
	if (args.positional.length > 1) {
		throw err("'| round' accepts at most 1 precision argument (e.g. '| round: 2').");
	}
});

for (const unaryMath of ['floor', 'ceil', 'abs'] as const) {
	registerFilterPass1Validator(unaryMath, (args, _name, err) => {
		const syntax = `| ${unaryMath}`;
		assertNoDirectionModifiers(args, `'${syntax}'`, err);
		assertNoAsClauses(args, `'${syntax}'`, err);
		assertAllowedNamedKeys(args, new Set(), `'${syntax}'`, err);
		if (args.positional.length > 0) {
			throw err(`'${syntax}' takes no arguments.`);
		}
	});
}

registerFilterPass1Validator('clamp', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| clamp'", err);
	assertNoAsClauses(args, "'| clamp'", err);
	assertAllowedNamedKeys(args, new Set(['min', 'max']), "'| clamp'", err);
	if (args.positional.length > 0) {
		throw err(
			"'| clamp' uses named 'min:' and/or 'max:' bounds (e.g. '| clamp: min: 0, max: 100').",
		);
	}
	if (args.named.length === 0) {
		throw err(
			"'| clamp' requires at least 'min:' or 'max:' (e.g. '| clamp: min: 0, max: 100').",
		);
	}
});

for (const reducerName of ['sum', 'avg', 'min', 'max'] as const) {
	registerFilterPass1Validator(reducerName, (args, _name, err) => {
		const syntax = `| ${reducerName}`;
		assertNoDirectionModifiers(args, `'${syntax}'`, err);
		assertNoAsClauses(args, `'${syntax}'`, err);
		assertAllowedNamedKeys(args, new Set(), `'${syntax}'`, err);
		if (args.positional.length > 1) {
			throw err(`'${syntax}' accepts at most 1 expression.`);
		}
		if (args.positional.length === 1) {
			assertNotQuotedPropertyKey(args.positional[0]!.expr, syntax, err);
		}
	});
}

/**
 * `round [: <PrecisionExpr>]` filter with `null` propagation on non-numeric inputs.
 */
export const roundFilter = markStructuredEagerFilter(function roundFilterImpl(
	value: unknown,
	args: EvaluatedArgList,
): number | null {
	const num = parseFiniteRangeNumber(unwrapLiquidValue(value));
	if (num === null) return null;
	const rawPrec = args.positional.length > 0 ? parseFiniteRangeNumber(args.positional[0]) : 0;
	const prec = rawPrec !== null ? Math.max(-100, Math.min(100, Math.trunc(rawPrec))) : 0;
	if (prec === 0) {
		return normalizeMathZero(Math.round(num));
	}
	if (prec > 0) {
		const factor = 10 ** prec;
		return normalizeMathZero(Math.round(num * factor) / factor);
	}
	const divisor = 10 ** -prec;
	return normalizeMathZero(Math.round(num / divisor) * divisor);
});

/**
 * `floor` filter with `null` propagation on non-numeric inputs.
 */
export const floorFilter = markStructuredEagerFilter(function floorFilterImpl(
	value: unknown,
): number | null {
	const num = parseFiniteRangeNumber(unwrapLiquidValue(value));
	if (num === null) return null;
	return normalizeMathZero(Math.floor(num));
});

/**
 * `ceil` filter with `null` propagation on non-numeric inputs.
 */
export const ceilFilter = markStructuredEagerFilter(function ceilFilterImpl(
	value: unknown,
): number | null {
	const num = parseFiniteRangeNumber(unwrapLiquidValue(value));
	if (num === null) return null;
	return normalizeMathZero(Math.ceil(num));
});

/**
 * `abs` filter with `null` propagation on non-numeric inputs.
 */
export const absFilter = markStructuredEagerFilter(function absFilterImpl(
	value: unknown,
): number | null {
	const num = parseFiniteRangeNumber(unwrapLiquidValue(value));
	if (num === null) return null;
	return normalizeMathZero(Math.abs(num));
});

/**
 * `clamp [: min: <Expr>, max: <Expr>]` filter (replaces `at_least` and `at_most`).
 */
export const clampFilter = markStructuredEagerFilter(function clampFilterImpl(
	value: unknown,
	args: EvaluatedArgList,
): number | null {
	let num = parseFiniteRangeNumber(unwrapLiquidValue(value));
	if (num === null) return null;

	const rawMin = args.named.get('min');
	const rawMax = args.named.get('max');
	const minVal = rawMin !== undefined ? parseFiniteRangeNumber(rawMin) : null;
	const maxVal = rawMax !== undefined ? parseFiniteRangeNumber(rawMax) : null;

	if (minVal !== null && num < minVal) {
		num = minVal;
	}
	if (maxVal !== null && num > maxVal) {
		num = maxVal;
	}
	if (minVal !== null && maxVal !== null && minVal > maxVal) {
		num = minVal;
	}
	return normalizeMathZero(num);
});

function runScalarReducerFilter(
	filterThis: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
	kind: Exclude<ReducerKind, 'count'>,
): number | TemporalDrop | DurationDrop | null {
	const unwrapped = unwrapLiquidValue(input);
	const acc = createReducerAccumulator();
	if (!Array.isArray(unwrapped)) {
		return finalizeReducerAccumulator(acc, kind);
	}
	const items: readonly unknown[] = unwrapped;
	const ctx = getFilterContext(filterThis);
	const { timeZone, referenceTimeMs, language } = readContextTemporalMeta(ctx);
	const lang = language && language.trim().length > 0 ? language.trim() : 'en';
	const keyExpr = args.positional[0]?.expr ?? null;

	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(filterThis);
		}
		const item = items[i];
		const neighbors = getWindowNeighborsFromCollection(items, i);
		const val = keyExpr ? evalExprWithItemSync(keyExpr, ctx, item, neighbors) : item;
		feedValueIntoReducerAccumulator(acc, val, timeZone, referenceTimeMs, lang);
	}
	return finalizeReducerAccumulator(acc, kind);
}

/**
 * Liquid `sum` filter: `items | sum [: <Expr>]` (`0` when empty; `null` on domain conflict or temporal input).
 */
export const sumFilter = markLazyFilter(function sumFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): number | TemporalDrop | DurationDrop | null {
	return runScalarReducerFilter(this, input, args, 'sum');
});

/**
 * Liquid `avg` filter: `items | avg [: <Expr>]` (arithmetic mean; `null` when empty, temporal, or conflicted).
 */
export const avgFilter = markLazyFilter(function avgFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): number | TemporalDrop | DurationDrop | null {
	return runScalarReducerFilter(this, input, args, 'avg');
});

/**
 * Liquid `min` filter: `items | min [: <Expr>]` (minimum finite number, earliest `TemporalDrop`, or shortest `DurationDrop`; `null` when empty or conflicted).
 */
export const minFilter = markLazyFilter(function minFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): number | TemporalDrop | DurationDrop | null {
	return runScalarReducerFilter(this, input, args, 'min');
});

/**
 * Liquid `max` filter: `items | max [: <Expr>]` (maximum finite number, latest `TemporalDrop`, or longest `DurationDrop`; `null` when empty or conflicted).
 */
export const maxFilter = markLazyFilter(function maxFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): number | TemporalDrop | DurationDrop | null {
	return runScalarReducerFilter(this, input, args, 'max');
});

/**
 * Registers Rhizome's math and scalar reducer filters on `liquid`.
 */
export function registerMathFilters(liquid: Liquid): void {
	const bindLazy = (
		fn: (this: LiquidFilterThis, input: unknown, args: ParsedArgList) => unknown,
	) =>
		markLazyFilter(function (
			this: { context: Context; liquid: Liquid },
			input: unknown,
			args: ParsedArgList,
		) {
			return fn.call(this, input, args);
		});

	liquid.registerFilter('round', roundFilter);
	liquid.registerFilter('floor', floorFilter);
	liquid.registerFilter('ceil', ceilFilter);
	liquid.registerFilter('abs', absFilter);
	liquid.registerFilter('clamp', clampFilter);
	liquid.registerFilter('number', numberFilter);
	liquid.registerFilter('sum', bindLazy(sumFilter));
	liquid.registerFilter('avg', bindLazy(avgFilter));
	liquid.registerFilter('min', bindLazy(minFilter));
	liquid.registerFilter('max', bindLazy(maxFilter));
}
