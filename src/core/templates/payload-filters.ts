import { FORBIDDEN_KEYS } from '@core/search';
import type { Context, Liquid } from 'liquidjs';
import { aggFilter } from './aggregate-filter';
import {
	compactFilter,
	defaultFilter,
	findFilter,
	hasFilter,
	mapFilter,
	rejectFilter,
	sumFilter,
	uniqueFilter,
	whereFilter,
} from './collection-filters';
import { targetsFilter, lookupFilter } from './graph-filters';
import { headingFilter } from './heading-filter';
import { listFilter, sentenceFilter } from './list-filter';
import { registerMathFilters } from './math-filters';
import { registerPathAndWikilinkFilters } from './path-wikilink-filters';
import { registerSpatialLiquidFilters } from './spatial-filters';
import {
	getFilterContext,
	isPlainRecord,
	type LiquidFilterThis,
	projectRecordFromPositionalArgs,
	safeMergeKeyValue,
	shallowClonePlainRecord,
	validateProjectionPositionalArgs,
} from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	EMPTY_EVALUATED_ARG_LIST,
	EMPTY_PARSED_ARG_LIST,
	type EvaluatedArgList,
	extractStaticPropertyPath,
	markLazyFilter,
	markStructuredEagerFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { setFallbackFilterInitializer } from './rhizome-kernel-patches';
import { groupFilter, sortFilter } from './sort-group-filters';
import { tableFilter } from './table-filter';
import {
	attachLiquidInstanceToOptions,
	parseFiniteRangeNumber,
	registerTemporalLiquidExtensions,
	unwrapLiquidValue,
} from './temporal-drop';
import { registerTextAndUriFilters } from './text-uri-filters';
import { treeFilter } from './tree-filter';

registerFilterPass1Validator('pick', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| pick'", err);
	assertNoAsClauses(args, "'| pick'", err, { allowPositional: true, allowNamed: false });
	assertAllowedNamedKeys(args, new Set(), "'| pick'", err);
	if (args.positional.length === 0) {
		throw err("'| pick' requires at least 1 field expression (e.g. '| pick: file.basename').");
	}
	validateProjectionPositionalArgs(args.positional, '| pick', err);
});

registerFilterPass1Validator('prune', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| prune'", err);
	assertNoAsClauses(args, "'| prune'", err);
	assertAllowedNamedKeys(args, new Set(), "'| prune'", err);
	if (args.positional.length === 0) {
		throw err(
			"'| prune' requires at least 1 property path (e.g. '| prune: properties.secret').",
		);
	}
	for (const pos of args.positional) {
		assertNotQuotedPropertyKey(pos.expr, '| prune', err);
		if (extractStaticPropertyPath(pos.expr) === null) {
			throw err(
				`Invalid property path '${pos.rawExpr}' in '| prune': pass a static property path (e.g. 'properties.secret' or 'properties["due date"]').`,
			);
		}
	}
});

registerFilterPass1Validator('merge', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| merge'", err);
	assertNoAsClauses(args, "'| merge'", err);
	assertAllowedNamedKeys(args, new Set(), "'| merge'", err);
	if (args.positional.length > 1) {
		throw err("'| merge' accepts at most 1 object/array expression.");
	}
});

registerFilterPass1Validator('percent', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| percent'", err);
	assertNoAsClauses(args, "'| percent'", err);
	assertAllowedNamedKeys(args, new Set(), "'| percent'", err);
	if (args.positional.length !== 1) {
		throw err("'| percent' requires 1 total value expression (e.g. '| percent: total').");
	}
});

/**
 * Liquid `pick` filter: `items | pick: <Expr> [as <TargetPath>], ...`.
 */
export const pickFilter = markLazyFilter(function pickFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown {
	const unwrapped = unwrapLiquidValue(input);
	const ctx = getFilterContext(this);
	if (Array.isArray(unwrapped)) {
		return unwrapped.map((el, i) => {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			return projectRecordFromPositionalArgs(el, args.positional, ctx);
		});
	}
	if (isPlainRecord(unwrapped)) {
		return projectRecordFromPositionalArgs(unwrapped, args.positional, ctx);
	}
	return {};
});

function prunePathFromObject(
	obj: Record<string, unknown>,
	segments: readonly string[],
	depth: number,
): Record<string, unknown> {
	const clone = shallowClonePlainRecord(obj);
	if (depth >= segments.length) {
		return clone;
	}
	const head = segments[depth]!;
	if (FORBIDDEN_KEYS.has(head) || !Object.prototype.hasOwnProperty.call(clone, head)) {
		return clone;
	}
	if (depth === segments.length - 1) {
		delete clone[head];
		return clone;
	}
	const child = unwrapLiquidValue(clone[head]);
	if (isPlainRecord(child)) {
		clone[head] = prunePathFromObject(child, segments, depth + 1);
	}
	return clone;
}

function pruneObjectAllPaths(
	item: unknown,
	paths: readonly (readonly string[])[],
): Record<string, unknown> {
	const u = unwrapLiquidValue(item);
	if (!isPlainRecord(u)) {
		return {};
	}
	let current = shallowClonePlainRecord(u);
	for (const segments of paths) {
		if (segments.length > 0) {
			current = prunePathFromObject(current, segments, 0);
		}
	}
	return current;
}

/**
 * Liquid `prune` filter: `items | prune: <PropertyPath>, ...`.
 */
export const pruneFilter = markLazyFilter(function pruneFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown {
	const paths: (readonly string[])[] = [];
	for (const pos of args.positional) {
		const segs = extractStaticPropertyPath(pos.expr);
		if (segs !== null) {
			paths.push(segs);
		}
	}
	const unwrapped = unwrapLiquidValue(input);
	if (Array.isArray(unwrapped)) {
		return unwrapped.map((el, i) => {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			return pruneObjectAllPaths(el, paths);
		});
	}
	if (isPlainRecord(unwrapped)) {
		return pruneObjectAllPaths(unwrapped, paths);
	}
	return {};
});

const sharedMergePromotedKeys = new Set<string>();

function mergeObjects(objs: readonly unknown[]): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	sharedMergePromotedKeys.clear();

	for (const rawObj of objs) {
		const u = unwrapLiquidValue(rawObj);
		if (!isPlainRecord(u)) continue;
		for (const key of Object.keys(u)) {
			if (FORBIDDEN_KEYS.has(key)) continue;
			safeMergeKeyValue(out, sharedMergePromotedKeys, key, unwrapLiquidValue(u[key]));
		}
	}

	sharedMergePromotedKeys.clear();
	return out;
}

/**
 * Core binary/unary `merge` implementation usable directly from TypeScript or Liquid filters.
 */
export function mergeValues(lhs: unknown, rhs?: unknown): unknown {
	const uLhs = unwrapLiquidValue(lhs);
	const uRhs = rhs === undefined ? undefined : unwrapLiquidValue(rhs);

	if (isPlainRecord(uLhs)) {
		if (uRhs === undefined) {
			return mergeObjects([uLhs]);
		}
		if (Array.isArray(uRhs)) {
			return mergeObjects([uLhs, ...(uRhs as readonly unknown[])]);
		}
		if (isPlainRecord(uRhs)) {
			return mergeObjects([uLhs, uRhs]);
		}
		return mergeObjects([uLhs]);
	}

	if (Array.isArray(uLhs)) {
		if (uRhs === undefined) {
			return mergeObjects(uLhs);
		}
		if (isPlainRecord(uRhs)) {
			return uLhs.map((item) => mergeObjects([item, uRhs]));
		}
		if (Array.isArray(uRhs)) {
			const maxLen = Math.max(uLhs.length, uRhs.length);
			const zipped: Record<string, unknown>[] = [];
			for (let i = 0; i < maxLen; i++) {
				if (i < uLhs.length && i < uRhs.length) {
					zipped.push(mergeObjects([uLhs[i], uRhs[i]]));
				} else if (i < uLhs.length) {
					zipped.push(mergeObjects([uLhs[i]]));
				} else {
					zipped.push(mergeObjects([uRhs[i]]));
				}
			}
			return zipped;
		}
		return uLhs.map((item) => mergeObjects([item]));
	}

	return {};
}

/**
 * Liquid `merge` filter: `lhs | merge [: <Expr>]`.
 */
export const mergeFilter = markStructuredEagerFilter(function mergeFilterImpl(
	lhs: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): unknown {
	const rhs = args.positional.length > 0 ? args.positional[0] : undefined;
	return mergeValues(lhs, rhs);
});

/**
 * Liquid `percent` filter: `val | percent: <TotalExpr>`.
 */
export const percentFilter = markStructuredEagerFilter(function percentFilterImpl(
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): number | null {
	const numVal = parseFiniteRangeNumber(value);
	const numTotal = parseFiniteRangeNumber(args.positional[0]);
	if (numVal === null || numTotal === null || numTotal === 0) {
		return null;
	}
	const pct = (numVal / numTotal) * 100;
	if (!Number.isFinite(pct)) {
		return null;
	}
	return pct === 0 ? 0 : pct;
});

/**
 * Explicit allowlist of built-in LiquidJS filters kept in Rhizome's standard library.
 * Every other LiquidJS built-in filter is unregistered before Rhizome's single-word
 * filters are installed.
 */
export const KEPT_LIQUID_BUILTIN_FILTERS: ReadonlySet<string> = new Set([
	'size',
	'first',
	'last',
	'reverse',
	'slice',
	'concat',
	'push',
	'pop',
	'shift',
	'unshift',
	'sample',
	'capitalize',
	'append',
	'prepend',
	'split',
	'join',
	'json',
]);

/**
 * Purges retired LiquidJS built-in filters and registers Rhizome's complete single-word
 * filter library on `liquid`.
 */
export function registerPayloadLiquidFilters(liquid: Liquid): void {
	attachLiquidInstanceToOptions(liquid);

	const filterMap = liquid.filters as Record<string, unknown>;
	for (const existingName of Object.keys(filterMap)) {
		if (existingName !== 'date' && !KEPT_LIQUID_BUILTIN_FILTERS.has(existingName)) {
			delete filterMap[existingName];
		}
	}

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

	liquid.registerFilter('pick', bindLazy(pickFilter));
	liquid.registerFilter('prune', bindLazy(pruneFilter));
	liquid.registerFilter('merge', mergeFilter);
	liquid.registerFilter('percent', percentFilter);
	liquid.registerFilter('agg', bindLazy(aggFilter));
	liquid.registerFilter('sort', bindLazy(sortFilter));
	liquid.registerFilter('group', bindLazy(groupFilter));
	liquid.registerFilter('where', bindLazy(whereFilter));
	liquid.registerFilter('reject', bindLazy(rejectFilter));
	liquid.registerFilter('find', bindLazy(findFilter));
	liquid.registerFilter('has', bindLazy(hasFilter));
	liquid.registerFilter('map', bindLazy(mapFilter));
	liquid.registerFilter('unique', bindLazy(uniqueFilter));
	liquid.registerFilter('compact', bindLazy(compactFilter));
	liquid.registerFilter('sum', bindLazy(sumFilter));
	liquid.registerFilter('default', defaultFilter);
	liquid.registerFilter('table', bindLazy(tableFilter));
	liquid.registerFilter('list', bindLazy(listFilter));
	liquid.registerFilter('heading', bindLazy(headingFilter));
	liquid.registerFilter('sentence', sentenceFilter);
	liquid.registerFilter('targets', targetsFilter);
	liquid.registerFilter('lookup', bindLazy(lookupFilter));
	liquid.registerFilter('tree', bindLazy(treeFilter));

	registerTextAndUriFilters(liquid);
	registerMathFilters(liquid);
	registerPathAndWikilinkFilters(liquid);
	registerSpatialLiquidFilters(liquid);
}

setFallbackFilterInitializer((liquid) => {
	registerTemporalLiquidExtensions(liquid);
	registerPayloadLiquidFilters(liquid);
});
