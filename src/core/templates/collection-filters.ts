import {
	compareDateIntervals,
	matchesRejectBoundary,
	matchesWhereBoundary,
	type DateInterval,
} from '@core/search';
import type { Context } from 'liquidjs';
import { coerceResultToTruth4VL } from './liquid-4vl-predicates';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	EMPTY_EVALUATED_ARG_LIST,
	EMPTY_PARSED_ARG_LIST,
	type EvaluatedArgList,
	markLazyFilter,
	markStructuredEagerFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import {
	evalExprOuterSync,
	evalExprWithItem4VLSync,
	evalExprWithItemSync,
} from './rhizome-context-scope';
import {
	canonicalRhizomeValueKey,
	coerceToTemporalGroupDrop,
	isVacuousSortOrGroupValue,
} from './sort-group-filters';
import {
	coerceOperandToDateInterval,
	parseFiniteRangeNumber,
	readContextTemporalMeta,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';

function coerceStringOrDropToDateInterval(
	val: unknown,
	allowEpochNumber: boolean,
	timeZone: string,
	referenceTimeMs: number,
	allowBareYearString = true,
): DateInterval | null {
	const u = unwrapLiquidValue(val);
	if (u instanceof TemporalDrop) {
		return u.toDateInterval();
	}
	if (allowEpochNumber && typeof u === 'number') {
		return coerceOperandToDateInterval(u, timeZone, referenceTimeMs);
	}
	const drop = coerceToTemporalGroupDrop(u, timeZone, referenceTimeMs, allowBareYearString);
	return drop ? drop.toDateInterval() : null;
}

interface PreparedWhereTarget {
	readonly hasExpectedArg: boolean;
	readonly uExpected: unknown;
	readonly isVacuous: boolean;
	readonly isArray: boolean;
	readonly interval: DateInterval | null;
	readonly canonicalKey: string;
	readonly timeZone: string;
	readonly referenceTimeMs: number;
}

function prepareWhereTarget(
	expectedVal: unknown,
	hasExpectedArg: boolean,
	timeZone: string,
	referenceTimeMs: number,
): PreparedWhereTarget {
	if (!hasExpectedArg) {
		return {
			hasExpectedArg: false,
			uExpected: undefined,
			isVacuous: true,
			isArray: false,
			interval: null,
			canonicalKey: '',
			timeZone,
			referenceTimeMs,
		};
	}

	const uExpected = unwrapLiquidValue(expectedVal);
	const isVacuous = isVacuousSortOrGroupValue(uExpected);
	const isArray = Array.isArray(uExpected);
	const interval = isVacuous
		? null
		: coerceStringOrDropToDateInterval(
				uExpected,
				uExpected instanceof TemporalDrop,
				timeZone,
				referenceTimeMs,
				true,
			);
	const canonicalKey = isVacuous
		? 'v:null'
		: canonicalRhizomeValueKey(uExpected, timeZone, referenceTimeMs);

	return {
		hasExpectedArg: true,
		uExpected,
		isVacuous,
		isArray,
		interval,
		canonicalKey,
		timeZone,
		referenceTimeMs,
	};
}

function matchesPreparedWhereTarget(actualVal: unknown, target: PreparedWhereTarget): boolean {
	const uActual = unwrapLiquidValue(actualVal);

	if (!target.hasExpectedArg) {
		return uActual !== false && !isVacuousSortOrGroupValue(uActual);
	}

	if (target.isVacuous) {
		return isVacuousSortOrGroupValue(uActual);
	}
	if (isVacuousSortOrGroupValue(uActual)) {
		return false;
	}

	if (Array.isArray(uActual) && !target.isArray) {
		return (uActual as readonly unknown[]).some((el) => matchesPreparedWhereTarget(el, target));
	}

	const intExpected =
		target.interval ??
		(uActual instanceof TemporalDrop
			? coerceStringOrDropToDateInterval(
					target.uExpected,
					true,
					target.timeZone,
					target.referenceTimeMs,
					true,
				)
			: null);
	if (intExpected !== null) {
		const intActual = coerceStringOrDropToDateInterval(
			uActual,
			typeof target.uExpected !== 'number',
			target.timeZone,
			target.referenceTimeMs,
			true,
		);
		if (intActual) {
			return (
				compareDateIntervals(intActual, '=', intExpected) ||
				compareDateIntervals(intExpected, '=', intActual)
			);
		}
	}

	if (intExpected === null && typeof uActual === 'string') {
		return `s:${JSON.stringify(uActual)}` === target.canonicalKey;
	}

	return (
		canonicalRhizomeValueKey(uActual, target.timeZone, target.referenceTimeMs) ===
		target.canonicalKey
	);
}

function makePredicateValidator(allowedNamed: ReadonlySet<string>) {
	return (args: ParsedArgList, filterName: string, err: (message: string) => Error): void => {
		const syntax = `| ${filterName}`;
		assertNoDirectionModifiers(args, `'${syntax}'`, err);
		assertNoAsClauses(args, `'${syntax}'`, err);
		assertAllowedNamedKeys(args, allowedNamed, `'${syntax}'`, err);
		if (args.positional.length < 1 || args.positional.length > 2) {
			throw err(
				`'${syntax}' expects 1 predicate expression or 2 arguments '<ItemExpr>, <TargetExpr>'.`,
			);
		}
		assertNotQuotedPropertyKey(args.positional[0]!.expr, syntax, err);
	};
}

registerFilterPass1Validator('where', makePredicateValidator(new Set()));
registerFilterPass1Validator('reject', makePredicateValidator(new Set()));
registerFilterPass1Validator('find', makePredicateValidator(new Set(['index'])));
registerFilterPass1Validator('has', makePredicateValidator(new Set()));

registerFilterPass1Validator('map', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| map'", err);
	assertNoAsClauses(args, "'| map'", err);
	assertAllowedNamedKeys(args, new Set(), "'| map'", err);
	if (args.positional.length !== 1) {
		throw err("'| map' expects exactly 1 expression (e.g. '| map: file.basename').");
	}
	assertNotQuotedPropertyKey(args.positional[0]!.expr, '| map', err);
});

for (const zeroOrOneName of ['unique', 'compact', 'sum'] as const) {
	registerFilterPass1Validator(zeroOrOneName, (args, _name, err) => {
		const syntax = `| ${zeroOrOneName}`;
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

registerFilterPass1Validator('default', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| default'", err);
	assertNoAsClauses(args, "'| default'", err);
	assertAllowedNamedKeys(args, new Set(['allowFalse']), "'| default'", err);
	if (args.positional.length !== 1) {
		throw err(
			"'| default' expects 1 fallback value expression (e.g. '| default: \"Untitled\"').",
		);
	}
});

function filterCollectionByWhere(
	filterThis: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
	includeMatch: boolean,
): unknown[] {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped) || args.positional.length === 0) return [];
	const items: readonly unknown[] = unwrapped;
	const ctx = getFilterContext(filterThis);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);

	const itemExpr = args.positional[0]!.expr;
	const hasExpected = args.positional.length >= 2;
	if (!hasExpected) {
		const out: unknown[] = [];
		for (let i = 0; i < items.length; i++) {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(filterThis);
			}
			const item = items[i];
			const truth = coerceResultToTruth4VL(evalExprWithItem4VLSync(itemExpr, ctx, item));
			const keep = includeMatch ? matchesWhereBoundary(truth) : matchesRejectBoundary(truth);
			if (keep) {
				out.push(item);
			}
		}
		return out;
	}

	const expectedVal = evalExprOuterSync(args.positional[1]!.expr, ctx);
	const preparedTarget = prepareWhereTarget(expectedVal, true, timeZone, referenceTimeMs);

	const out: unknown[] = [];
	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(filterThis);
		}
		const item = items[i];
		const actualVal = evalExprWithItemSync(itemExpr, ctx, item);
		if (matchesPreparedWhereTarget(actualVal, preparedTarget) === includeMatch) {
			out.push(item);
		}
	}
	return out;
}

function searchFirstInCollection(
	filterThis: LiquidFilterThis | void,
	ctx: Context,
	input: unknown,
	args: ParsedArgList,
): [number, unknown] | null {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped) || args.positional.length === 0) return null;
	const items: readonly unknown[] = unwrapped;
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);

	const itemExpr = args.positional[0]!.expr;
	const hasExpected = args.positional.length >= 2;
	if (!hasExpected) {
		for (let i = 0; i < items.length; i++) {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(filterThis);
			}
			const item = items[i];
			const truth = coerceResultToTruth4VL(evalExprWithItem4VLSync(itemExpr, ctx, item));
			if (matchesWhereBoundary(truth)) {
				return [i, item];
			}
		}
		return null;
	}

	const expectedVal = evalExprOuterSync(args.positional[1]!.expr, ctx);
	const preparedTarget = prepareWhereTarget(expectedVal, true, timeZone, referenceTimeMs);

	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(filterThis);
		}
		const item = items[i];
		const actualVal = evalExprWithItemSync(itemExpr, ctx, item);
		if (matchesPreparedWhereTarget(actualVal, preparedTarget)) {
			return [i, item];
		}
	}
	return null;
}

/**
 * Liquid `where` filter supporting 1-arg predicate `<Expr>` and 2-arg `<ItemExpr>, <TargetExpr>`.
 */
export const whereFilter = markLazyFilter(function whereFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): unknown[] {
	return filterCollectionByWhere(this, input, args, true);
});

/**
 * Liquid `reject` filter supporting 1-arg predicate `<Expr>` and 2-arg `<ItemExpr>, <TargetExpr>`.
 */
export const rejectFilter = markLazyFilter(function rejectFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): unknown[] {
	return filterCollectionByWhere(this, input, args, false);
});

/**
 * Liquid `find` filter supporting 1-arg `<Expr>`, 2-arg `<ItemExpr>, <TargetExpr>`, and
 * optional `index: true` to return the 0-based matching index instead of the item.
 */
export const findFilter = markLazyFilter(function findFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): unknown {
	const ctx = getFilterContext(this);
	const indexOpt = args.named.find((n) => n.key === 'index');
	const returnIndex = indexOpt ? evalExprOuterSync(indexOpt.expr, ctx) === true : false;
	const found = searchFirstInCollection(this, ctx, input, args);
	if (!found) return null;
	return returnIndex ? found[0] : found[1];
});

/**
 * Liquid `has` filter supporting 1-arg `<Expr>` and 2-arg `<ItemExpr>, <TargetExpr>`.
 */
export const hasFilter = markLazyFilter(function hasFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): boolean {
	const ctx = getFilterContext(this);
	return searchFirstInCollection(this, ctx, input, args) !== null;
});

/**
 * Liquid `map` filter: `items | map: <Expr>`.
 */
export const mapFilter = markLazyFilter(function mapFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): unknown[] {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped) || args.positional.length === 0) return [];
	const ctx = getFilterContext(this);
	const expr = args.positional[0]!.expr;

	return unwrapped.map((item, i) => {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const val = evalExprWithItemSync(expr, ctx, item);
		return val === undefined ? null : val;
	});
});

/**
 * Liquid `unique` filter: `items | unique [: <Expr>]`.
 */
export const uniqueFilter = markLazyFilter(function uniqueFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown[] {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped)) return [];
	const items: readonly unknown[] = unwrapped;

	const ctx = getFilterContext(this);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
	const keyExpr = args.positional[0]?.expr ?? null;

	const seen = new Set<string>();
	const out: unknown[] = [];
	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const item = items[i];
		const targetVal = keyExpr
			? evalExprWithItemSync(keyExpr, ctx, item)
			: unwrapLiquidValue(item);
		const key = canonicalRhizomeValueKey(targetVal, timeZone, referenceTimeMs);
		if (!seen.has(key)) {
			seen.add(key);
			out.push(item);
		}
	}
	return out;
});

/**
 * Liquid `compact` filter: `items | compact [: <Expr>]`.
 * Removes `null` / `undefined` elements (or items whose `<Expr>` evaluates to `null` / `undefined`).
 */
export const compactFilter = markLazyFilter(function compactFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown[] {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped)) return [];
	const items: readonly unknown[] = unwrapped;
	const ctx = getFilterContext(this);
	const keyExpr = args.positional[0]?.expr ?? null;
	const out: unknown[] = [];
	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const item = items[i];
		const checkVal = keyExpr
			? evalExprWithItemSync(keyExpr, ctx, item)
			: unwrapLiquidValue(item);
		if (checkVal !== null && checkVal !== undefined) {
			out.push(item);
		}
	}
	return out;
});

/**
 * Liquid `sum` filter: `items | sum [: <Expr>]`.
 */
export const sumFilter = markLazyFilter(function sumFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): number {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped)) return 0;
	const items: readonly unknown[] = unwrapped;
	const ctx = getFilterContext(this);
	const keyExpr = args.positional[0]?.expr ?? null;
	let total = 0;

	const addValue = (candidate: unknown): void => {
		const u = unwrapLiquidValue(candidate);
		if (Array.isArray(u)) {
			for (const el of u as readonly unknown[]) addValue(el);
			return;
		}
		const num = parseFiniteRangeNumber(u);
		if (num !== null) {
			total += num;
		}
	};

	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const item = items[i];
		const val = keyExpr ? evalExprWithItemSync(keyExpr, ctx, item) : item;
		addValue(val);
	}
	return total === 0 ? 0 : total;
});

/**
 * Liquid `default` filter: `val | default: <Expr> [, allowFalse: true]`.
 */
export const defaultFilter = markStructuredEagerFilter(function defaultFilterImpl(
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): unknown {
	const fallback = args.positional[0];
	const allowFalse = args.named.get('allowFalse') === true;
	const u = unwrapLiquidValue(value);
	if (u === false) {
		return allowFalse ? false : fallback;
	}
	if (isVacuousSortOrGroupValue(u)) {
		return fallback;
	}
	return value;
});
