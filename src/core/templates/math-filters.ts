import type { Liquid } from 'liquidjs';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	type EvaluatedArgList,
	markStructuredEagerFilter,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { parseFiniteRangeNumber, unwrapLiquidValue } from './temporal-drop';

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

for (const unaryMath of ['floor', 'ceil', 'abs', 'int'] as const) {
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

/**
 * `int` filter (replaces `to_integer`): truncates finite numbers or numeric strings toward zero,
 * returning `null` for `null` / non-numeric values.
 */
export const intFilter = markStructuredEagerFilter(function intFilterImpl(
	value: unknown,
): number | null {
	const u = unwrapLiquidValue(value);
	if (typeof u === 'boolean') return u ? 1 : 0;
	const num = parseFiniteRangeNumber(u);
	if (num === null) return null;
	return normalizeMathZero(Math.trunc(num));
});

/**
 * Registers Rhizome's math filters on `liquid`.
 */
export function registerMathFilters(liquid: Liquid): void {
	liquid.registerFilter('round', roundFilter);
	liquid.registerFilter('floor', floorFilter);
	liquid.registerFilter('ceil', ceilFilter);
	liquid.registerFilter('abs', absFilter);
	liquid.registerFilter('clamp', clampFilter);
	liquid.registerFilter('int', intFilter);
}
