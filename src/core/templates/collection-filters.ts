import { matchesRejectBoundary, matchesWhereBoundary } from '@core/search';
import { TypeGuards } from 'liquidjs';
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
import { evalExprWithItem4VLSync, evalExprWithItemSync } from './rhizome-context-scope';
import { canonicalRhizomeValueKey, isVacuousSortOrGroupValue } from './sort-group-filters';
import { unwrapCollectionInput } from './numeric-interval-drop';
import { readContextTemporalMeta, unwrapLiquidValue } from './temporal-drop';
import {
	forwardFilteredArrayWindowNeighbors,
	getWindowNeighborsFromCollection,
} from './window-filter';

function validateSingleArgPredicate(
	args: ParsedArgList,
	filterName: string,
	createError: (message: string) => Error,
): void {
	const syntax = `| ${filterName}`;
	assertNoDirectionModifiers(args, `'${syntax}'`, createError);
	assertNoAsClauses(args, `'${syntax}'`, createError);
	assertAllowedNamedKeys(args, new Set(), `'${syntax}'`, createError);
	if (args.positional.length === 2) {
		const lhs = args.positional[0]!.rawExpr;
		const rhs = args.positional[1]!.rawExpr;
		const err = createError(
			`'${syntax}' takes 1 predicate expression; 2-argument '${syntax}: ${lhs}, ${rhs}' is retired (use '${syntax}: (${lhs} == ${rhs})').`,
		) as Error & { hint?: string };
		err.hint = `Use '==' inside parentheses instead: '${syntax}: (${lhs} == ${rhs})'.`;
		throw err;
	}
	if (args.positional.length !== 1) {
		throw createError(
			`'${syntax}' expects 1 predicate expression (e.g. '${syntax}: (.status == "open")').`,
		);
	}
	assertNotQuotedPropertyKey(args.positional[0]!.expr, syntax, createError);
}

registerFilterPass1Validator('where', validateSingleArgPredicate);
registerFilterPass1Validator('reject', validateSingleArgPredicate);
registerFilterPass1Validator('has', validateSingleArgPredicate);

registerFilterPass1Validator('map', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| map'", err);
	assertNoAsClauses(args, "'| map'", err);
	assertAllowedNamedKeys(args, new Set(), "'| map'", err);
	if (args.positional.length !== 1) {
		throw err("'| map' expects exactly 1 expression (e.g. '| map: file.basename').");
	}
	assertNotQuotedPropertyKey(args.positional[0]!.expr, '| map', err);
});

registerFilterPass1Validator('unique', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| unique'", err);
	assertNoAsClauses(args, "'| unique'", err);
	assertAllowedNamedKeys(args, new Set(), "'| unique'", err);
	if (args.positional.length > 1) {
		throw err("'| unique' accepts at most 1 expression.");
	}
	if (args.positional.length === 1) {
		assertNotQuotedPropertyKey(args.positional[0]!.expr, '| unique', err);
	}
});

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

registerFilterPass1Validator('flatten', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| flatten'", err);
	assertNoAsClauses(args, "'| flatten'", err);
	assertAllowedNamedKeys(args, new Set(), "'| flatten'", err);
	if (args.positional.length > 1) {
		throw err(
			"'| flatten' accepts at most 1 depth argument (e.g. '| flatten' or '| flatten: 2').",
		);
	}
	if (args.positional.length === 1) {
		const tok = args.positional[0]!.expr;
		const raw = args.positional[0]!.rawExpr;
		if (
			TypeGuards.isQuotedToken(tok) ||
			TypeGuards.isLiteralToken(tok) ||
			TypeGuards.isRangeToken(tok)
		) {
			throw err(`'| flatten' depth must be a positive integer (>= 1), got '${raw}'.`);
		}
		if (TypeGuards.isNumberToken(tok) || /^[+-]?\d+(?:\.\d+)?$/.test(raw)) {
			const n = Number(raw);
			if (!Number.isInteger(n) || n < 1) {
				throw err(`'| flatten' depth must be a positive integer (>= 1), got '${raw}'.`);
			}
		}
	}
});

function filterCollectionByWhere(
	filterThis: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
	includeMatch: boolean,
): unknown[] {
	const unwrapped = unwrapCollectionInput(input, includeMatch ? '| where' : '| reject');
	if (!Array.isArray(unwrapped) || args.positional.length === 0) return [];
	const items: readonly unknown[] = unwrapped;
	const ctx = getFilterContext(filterThis);
	const itemExpr = args.positional[0]!.expr;

	const out: unknown[] = [];
	const keptIndices: number[] = [];
	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(filterThis);
		}
		const item = items[i];
		const neighbors = getWindowNeighborsFromCollection(items, i);
		const truth = coerceResultToTruth4VL(
			evalExprWithItem4VLSync(itemExpr, ctx, item, neighbors),
		);
		const keep = includeMatch ? matchesWhereBoundary(truth) : matchesRejectBoundary(truth);
		if (keep) {
			out.push(item);
			keptIndices.push(i);
		}
	}
	forwardFilteredArrayWindowNeighbors(items, keptIndices, out);
	return out;
}

/**
 * Liquid `where` filter: `items | where: <PredicateExpr>` (keeps items evaluating to 4VL `TRUE`).
 */
export const whereFilter = markLazyFilter(function whereFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): unknown[] {
	return filterCollectionByWhere(this, input, args, true);
});

/**
 * Liquid `reject` filter: `items | reject: <PredicateExpr>` (retains 4VL `FALSE`, `VACUOUS`, and `INVALID`).
 */
export const rejectFilter = markLazyFilter(function rejectFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): unknown[] {
	return filterCollectionByWhere(this, input, args, false);
});

/**
 * Liquid `has` filter: `items | has: <PredicateExpr>` (returns `true` if any item evaluates to 4VL `TRUE`).
 */
export const hasFilter = markLazyFilter(function hasFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): boolean {
	const unwrapped = unwrapCollectionInput(input, '| has');
	if (!Array.isArray(unwrapped) || args.positional.length === 0) return false;
	const items: readonly unknown[] = unwrapped;
	const ctx = getFilterContext(this);
	const itemExpr = args.positional[0]!.expr;

	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const neighbors = getWindowNeighborsFromCollection(items, i);
		const truth = coerceResultToTruth4VL(
			evalExprWithItem4VLSync(itemExpr, ctx, items[i], neighbors),
		);
		if (matchesWhereBoundary(truth)) {
			return true;
		}
	}
	return false;
});

/**
 * Liquid `map` filter: `items | map: <Expr>`.
 */
export const mapFilter = markLazyFilter(function mapFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): unknown[] {
	const unwrapped = unwrapCollectionInput(input, '| map');
	if (!Array.isArray(unwrapped) || args.positional.length === 0) return [];
	const items: readonly unknown[] = unwrapped;
	const ctx = getFilterContext(this);
	const expr = args.positional[0]!.expr;

	return items.map((item, i) => {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const neighbors = getWindowNeighborsFromCollection(items, i);
		const val = evalExprWithItemSync(expr, ctx, item, neighbors);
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
	const unwrapped = unwrapCollectionInput(input, '| unique');
	if (!Array.isArray(unwrapped)) return [];
	const items: readonly unknown[] = unwrapped;

	const ctx = getFilterContext(this);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
	const keyExpr = args.positional[0]?.expr ?? null;

	const seen = new Set<string>();
	const out: unknown[] = [];
	const keptIndices: number[] = [];
	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const item = items[i];
		const neighbors = getWindowNeighborsFromCollection(items, i);
		const targetVal = keyExpr
			? evalExprWithItemSync(keyExpr, ctx, item, neighbors)
			: unwrapLiquidValue(item);
		const key = canonicalRhizomeValueKey(targetVal, timeZone, referenceTimeMs, '| unique');
		if (!seen.has(key)) {
			seen.add(key);
			out.push(item);
			keptIndices.push(i);
		}
	}
	forwardFilteredArrayWindowNeighbors(items, keptIndices, out);
	return out;
});

/**
 * Liquid `flatten` filter: `items | flatten [: <DepthExpr>]`.
 * Flattens nested arrays by `1` level by default (preserving inner multi-value arrays)
 * or by an explicit positive integer `<DepthExpr>`, skipping `null` and `undefined` entries.
 */
export const flattenFilter = markStructuredEagerFilter(function flattenFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): unknown[] {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped)) return [];

	let depth = 1;
	if (args.positional.length > 0) {
		const rawDepth = unwrapLiquidValue(args.positional[0]);
		if (typeof rawDepth !== 'number' || !Number.isInteger(rawDepth) || rawDepth < 1) {
			throw new Error(
				`'| flatten' depth must evaluate to a positive integer (>= 1), got '${String(rawDepth)}'.`,
			);
		}
		depth = rawDepth;
	}

	const out: unknown[] = [];
	const stack: { arr: readonly unknown[]; idx: number; remaining: number }[] = [
		{ arr: unwrapped, idx: 0, remaining: depth },
	];
	let steps = 0;

	while (stack.length > 0) {
		const frame = stack[stack.length - 1]!;
		if (frame.idx >= frame.arr.length) {
			stack.pop();
			continue;
		}
		if ((++steps & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const el = unwrapLiquidValue(frame.arr[frame.idx++]);
		if (el === null || el === undefined) {
			continue;
		}
		if (frame.remaining > 0 && Array.isArray(el)) {
			stack.push({ arr: el, idx: 0, remaining: frame.remaining - 1 });
		} else {
			out.push(el);
		}
	}

	return out;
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
