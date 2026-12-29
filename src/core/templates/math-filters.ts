import {
	applyDecimalRound,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainNumber,
	UncertainNumericInterval,
} from '@core/uncertain';
import type { Context, Liquid } from 'liquidjs';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import {
	createReducerAccumulator,
	feedValueIntoReducerAccumulator,
	finalizeReducerAccumulator,
	type ReducerKind,
	type ReducerOutputValue,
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
import { isNumericIntervalDrop, unwrapCollectionInput } from './numeric-interval-drop';
import {
	parseFiniteRangeNumber,
	readContextTemporalMeta,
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

function mapUncertainSamples(
	u: UncertainNumber,
	fn: (x: number) => number,
	quantumPrecision: number | null,
): UncertainNumber {
	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const v = fn(u.samples[i]!);
		out[i] = v === 0 ? 0 : v;
	}
	return new UncertainNumber(out, {
		isPercent: u.isPercent,
		quantumPrecision,
		numberFormat: u.numberFormat,
		sources: u.sources,
	});
}

function mapMonotoneIntervalSamples(
	u: UncertainNumericInterval,
	fn: (x: number) => number,
	quantumPrecision: number | null,
): UncertainNumericInterval {
	const lo = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const hi = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const a = fn(u.lowSamples[i]!);
		const b = fn(u.highSamples[i]!);
		const normA = a === 0 ? 0 : a;
		const normB = b === 0 ? 0 : b;
		lo[i] = normA <= normB ? normA : normB;
		hi[i] = normA <= normB ? normB : normA;
	}
	return new UncertainNumericInterval(lo, hi, {
		isPercent: u.isPercent,
		quantumPrecision,
		numberFormat: u.numberFormat,
		sources: u.sources,
	});
}

function mapAbsIntervalSamples(u: UncertainNumericInterval): UncertainNumericInterval {
	const lo = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const hi = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const l = u.lowSamples[i]!;
		const h = u.highSamples[i]!;
		const absL = Math.abs(l);
		const absH = Math.abs(h);
		const maxAbs = Math.max(absL, absH);
		lo[i] = l <= 0 && h >= 0 ? 0 : Math.min(absL, absH);
		hi[i] = maxAbs === 0 ? 0 : maxAbs;
	}
	return new UncertainNumericInterval(lo, hi, {
		isPercent: u.isPercent,
		quantumPrecision: u.quantumPrecision,
		numberFormat: u.numberFormat,
		sources: u.sources,
	});
}

/**
 * `round [: <PrecisionExpr>]` filter with `null` propagation on non-numeric inputs.
 */
export const roundFilter = markStructuredEagerFilter(function roundFilterImpl(
	value: unknown,
	args: EvaluatedArgList,
): number | UncertainNumber | UncertainNumericInterval | null {
	const u = unwrapLiquidValue(value);
	const rawPrec = args.positional.length > 0 ? parseFiniteRangeNumber(args.positional[0]) : 0;
	const prec = rawPrec !== null ? Math.max(-100, Math.min(100, Math.trunc(rawPrec))) : 0;
	const applyRound = (n: number): number => applyDecimalRound(n, prec);
	if (u instanceof UncertainNumber) return mapUncertainSamples(u, applyRound, prec);
	if (u instanceof UncertainNumericInterval) {
		return mapMonotoneIntervalSamples(u, applyRound, prec);
	}
	const num = parseFiniteRangeNumber(u);
	return num === null ? null : normalizeMathZero(applyRound(num));
});

export const floorFilter = markStructuredEagerFilter(function floorFilterImpl(
	value: unknown,
): number | UncertainNumber | UncertainNumericInterval | null {
	const u = unwrapLiquidValue(value);
	if (u instanceof UncertainNumber) return mapUncertainSamples(u, Math.floor, 0);
	if (u instanceof UncertainNumericInterval) return mapMonotoneIntervalSamples(u, Math.floor, 0);
	const num = parseFiniteRangeNumber(u);
	return num === null ? null : normalizeMathZero(Math.floor(num));
});

export const ceilFilter = markStructuredEagerFilter(function ceilFilterImpl(
	value: unknown,
): number | UncertainNumber | UncertainNumericInterval | null {
	const u = unwrapLiquidValue(value);
	if (u instanceof UncertainNumber) return mapUncertainSamples(u, Math.ceil, 0);
	if (u instanceof UncertainNumericInterval) return mapMonotoneIntervalSamples(u, Math.ceil, 0);
	const num = parseFiniteRangeNumber(u);
	return num === null ? null : normalizeMathZero(Math.ceil(num));
});

export const absFilter = markStructuredEagerFilter(function absFilterImpl(
	value: unknown,
): number | UncertainNumber | UncertainNumericInterval | null {
	const u = unwrapLiquidValue(value);
	if (u instanceof UncertainNumber) return mapUncertainSamples(u, Math.abs, u.quantumPrecision);
	if (u instanceof UncertainNumericInterval) return mapAbsIntervalSamples(u);
	const num = parseFiniteRangeNumber(u);
	return num === null ? null : normalizeMathZero(Math.abs(num));
});

export const clampFilter = markStructuredEagerFilter(function clampFilterImpl(
	value: unknown,
	args: EvaluatedArgList,
): number | UncertainNumber | UncertainNumericInterval | null {
	const rawMin = args.named.get('min');
	const rawMax = args.named.get('max');
	const minVal = rawMin !== undefined ? parseFiniteRangeNumber(rawMin) : null;
	const maxVal = rawMax !== undefined ? parseFiniteRangeNumber(rawMax) : null;
	const applyClamp = (x: number): number => {
		let n = x;
		if (minVal !== null && n < minVal) n = minVal;
		if (maxVal !== null && n > maxVal) n = maxVal;
		if (minVal !== null && maxVal !== null && minVal > maxVal) n = minVal;
		return n;
	};
	const u = unwrapLiquidValue(value);
	const boundsKeepQuantum = (q: number | null): number | null => {
		if (q === null) return null;
		const matchesQ = (b: number | null): boolean =>
			b === null || Math.abs(applyDecimalRound(b, q) - b) <= 1e-12;
		return matchesQ(minVal) && matchesQ(maxVal) ? q : null;
	};
	if (u instanceof UncertainNumber) {
		return mapUncertainSamples(u, applyClamp, boundsKeepQuantum(u.quantumPrecision));
	}
	if (u instanceof UncertainNumericInterval) {
		return mapMonotoneIntervalSamples(u, applyClamp, boundsKeepQuantum(u.quantumPrecision));
	}
	const num = parseFiniteRangeNumber(u);
	return num === null ? null : normalizeMathZero(applyClamp(num));
});

function runScalarReducerFilter(
	filterThis: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
	kind: Exclude<ReducerKind, 'count'>,
): ReducerOutputValue {
	const rawUnwrapped = unwrapLiquidValue(input);
	if (
		isNumericIntervalDrop(rawUnwrapped) &&
		(!Number.isSafeInteger(rawUnwrapped.low) || !Number.isSafeInteger(rawUnwrapped.high)) &&
		args.positional.length === 0 &&
		(kind === 'min' || kind === 'max')
	) {
		return kind === 'min' ? rawUnwrapped.min : rawUnwrapped.max;
	}
	const unwrapped = unwrapCollectionInput(rawUnwrapped, `| ${kind}`);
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
): ReducerOutputValue {
	return runScalarReducerFilter(this, input, args, 'sum');
});

export const avgFilter = markLazyFilter(function avgFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): ReducerOutputValue {
	return runScalarReducerFilter(this, input, args, 'avg');
});

export const minFilter = markLazyFilter(function minFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): ReducerOutputValue {
	return runScalarReducerFilter(this, input, args, 'min');
});

export const maxFilter = markLazyFilter(function maxFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): ReducerOutputValue {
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
