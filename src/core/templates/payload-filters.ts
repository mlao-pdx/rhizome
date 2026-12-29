import type { Context, Liquid } from 'liquidjs';
import { chooseFilter } from './choose-filter';
import {
	defaultFilter,
	flattenFilter,
	hasFilter,
	mapFilter,
	rejectFilter,
	uniqueFilter,
	whereFilter,
} from './collection-filters';
import { registerContentLiquidFilter } from './content-filter';
import { cumulativeFilter } from './cumulative-filter';
import { registerDistCmpLiquidFilters } from './dist-cmp-filters';
import { registerDriversLiquidFilter } from './drivers-filter';
import { registerDurationLiquidFilter } from './duration-filter';
import { estimateFilter } from './estimate-filter';
import { registerFormattingLiquidFilters } from './formatting-filters';
import { lookupFilter, targetsFilter } from './graph-filters';
import { headingFilter } from './heading-filter';
import { registerIconLiquidFilter } from './icon-filter';
import { listFilter, sentenceFilter } from './list-filter';
import { registerMathFilters } from './math-filters';
import {
	createNonIntegerSequenceRangeError,
	isNumericIntervalDrop,
	unwrapCollectionInput,
} from './numeric-interval-drop';
import { registerPathAndWikilinkFilters } from './path-wikilink-filters';
import { pivotFilter } from './pivot-filter';
import { registerFanLiquidFilter } from './fan-filter';
import { plotFilter } from './plot-filter';
import { registerSpawnDrawLiquidFilters } from './spawn-draw-filters';
import {
	getFilterContext,
	isPlainRecord,
	type LiquidFilterThis,
	projectRecordFromPositionalArgs,
	validateProjectionPositionalArgs,
} from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	markStructuredEagerFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { setFallbackFilterInitializer } from './rhizome-kernel-patches';
import { registerSegmenterFilters } from './segmenter-filters';
import { groupFilter, sortFilter } from './sort-group-filters';
import { registerSpatialLiquidFilters } from './spatial-filters';
import { tableFilter } from './table-filter';
import {
	attachLiquidInstanceToOptions,
	registerTemporalLiquidExtensions,
	unwrapLiquidValue,
} from './temporal-drop';
import { registerTextAndUriFilters } from './text-uri-filters';
import { treeFilter } from './tree-filter';
import { registerTypographyLiquidFilter } from './typography-transforms';
import { windowFilter } from './window-filter';

const RETIRED_RHIZOME_FILTER_HINTS: Readonly<Record<string, string>> = Object.freeze({
	agg: "Use '| sum', '| avg', '| min', '| max', '| group' rollups (e.g. '| group: .status, sum: .hours'), or '| cumulative' instead of retired '| agg'.",
	merge: "Use '| pick', '| table', '| lookup ... as ...', '| inside ... as ...', '| encloses ... as ...', or '| cumulative' instead of retired '| merge'.",
	prune: "Use '| pick' to project the fields you want to keep instead of retired '| prune'.",
	locations:
		"Read '.locations.tags', '.locations.aliases', or '.locations.properties' directly (plus '| flatten' across note arrays) instead of retired '| locations'.",
	find: "Use '| where: (...) | first' instead of retired '| find'.",
	compact: "Use '| where: (@item is not null)' instead of retired '| compact'.",
	percent:
		"Use '| number: style: \"percent\"' (for 0..1 ratios) or infix '* 100' arithmetic (e.g. '{{ val / total * 100 | round: 1 }}') instead of retired '| percent'.",
	int: "Use '| round', '| floor', or '| ceil' instead of retired '| int'.",
	body: "Use '| content' instead of retired '| body'.",
});

for (const [retiredName, hint] of Object.entries(RETIRED_RHIZOME_FILTER_HINTS)) {
	registerFilterPass1Validator(retiredName, (_args, name, createError) => {
		const err = createError(`Filter '| ${name}' is retired in Rhizome.`) as Error & {
			hint?: string;
		};
		err.hint = hint;
		throw err;
	});
}

registerFilterPass1Validator('pick', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| pick'", err);
	assertNoAsClauses(args, "'| pick'", err, { allowPositional: true, allowNamed: false });
	assertAllowedNamedKeys(args, new Set(), "'| pick'", err);
	if (args.positional.length === 0) {
		throw err("'| pick' requires at least 1 field expression (e.g. '| pick: file.basename').");
	}
	validateProjectionPositionalArgs(args.positional, '| pick', err);
});

/**
 * Liquid `pick` filter: `items | pick: <Expr> [as <TargetPath>], ...`.
 */
import { getWindowNeighborsFromCollection } from './window-neighbors';

export const pickFilter = markLazyFilter(function pickFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown {
	const unwrapped = unwrapCollectionInput(input, '| pick');
	const ctx = getFilterContext(this);
	if (Array.isArray(unwrapped)) {
		return unwrapped.map((el, i) => {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			const neighbors = getWindowNeighborsFromCollection(unwrapped, i);
			return projectRecordFromPositionalArgs(el, args.positional, ctx, { neighbors });
		});
	}
	if (isPlainRecord(unwrapped)) {
		return projectRecordFromPositionalArgs(unwrapped, args.positional, ctx);
	}
	return {};
});

/**
 * Explicit allowlist of built-in LiquidJS filters kept in Rhizome's standard library.
 * Every other LiquidJS built-in filter is unregistered before Rhizome's single-word
 * filters are installed.
 */
export const KEPT_LIQUID_BUILTIN_FILTERS: ReadonlySet<string> = new Set([
	'size',
	'reverse',
	'slice',
	'concat',
	'capitalize',
	'append',
	'prepend',
	'split',
	'join',
	'json',
]);

function readFirstStringCodePoint(str: string): string | null {
	if (str.length === 0) return null;
	const cp = str.codePointAt(0);
	return cp !== undefined ? String.fromCodePoint(cp) : null;
}

function readLastStringCodePoint(str: string): string | null {
	const len = str.length;
	if (len === 0) return null;
	const lo = str.charCodeAt(len - 1);
	if (lo >= 0xdc00 && lo <= 0xdfff && len >= 2) {
		const hi = str.charCodeAt(len - 2);
		if (hi >= 0xd800 && hi <= 0xdbff) {
			return str.slice(len - 2);
		}
	}
	return str[len - 1]!;
}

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

	const firstFilter = markStructuredEagerFilter(function firstFilterImpl(
		value: unknown,
	): unknown {
		const u = unwrapLiquidValue(value);
		if (Array.isArray(u)) return u.length > 0 ? (u[0] ?? null) : null;
		if (typeof u === 'string') return readFirstStringCodePoint(u);
		if (isNumericIntervalDrop(u)) {
			if (!Number.isSafeInteger(u.low) || !Number.isSafeInteger(u.high)) {
				throw createNonIntegerSequenceRangeError(u, '| first');
			}
			return u.first ?? null;
		}
		if (u !== null && typeof u === 'object' && Symbol.iterator in u) {
			for (const item of u as Iterable<unknown>) {
				return unwrapLiquidValue(item) ?? null;
			}
		}
		return null;
	});

	const lastFilter = markStructuredEagerFilter(function lastFilterImpl(value: unknown): unknown {
		const u = unwrapLiquidValue(value);
		if (Array.isArray(u)) return u.length > 0 ? (u[u.length - 1] ?? null) : null;
		if (typeof u === 'string') return readLastStringCodePoint(u);
		if (isNumericIntervalDrop(u)) {
			if (!Number.isSafeInteger(u.low) || !Number.isSafeInteger(u.high)) {
				throw createNonIntegerSequenceRangeError(u, '| last');
			}
			return u.last ?? null;
		}
		if (u !== null && typeof u === 'object' && Symbol.iterator in u) {
			let hasAny = false;
			let tail: unknown = null;
			for (const item of u as Iterable<unknown>) {
				hasAny = true;
				tail = unwrapLiquidValue(item) ?? null;
			}
			return hasAny ? tail : null;
		}
		return null;
	});

	const concatFilter = markStructuredEagerFilter(function concatFilterImpl(
		value: unknown,
		args,
	): unknown[] {
		const lhs = unwrapCollectionInput(value, '| concat');
		const lhsArr: readonly unknown[] = Array.isArray(lhs)
			? lhs
			: lhs === null || lhs === undefined
				? []
				: [lhs];
		if (args.positional.length === 0) {
			return [...lhsArr];
		}
		const rhs = unwrapCollectionInput(args.positional[0], '| concat');
		const rhsArr: readonly unknown[] = Array.isArray(rhs)
			? rhs
			: rhs === null || rhs === undefined
				? []
				: [rhs];
		return [...lhsArr, ...rhsArr];
	});

	liquid.registerFilter('first', firstFilter);
	liquid.registerFilter('last', lastFilter);
	liquid.registerFilter('concat', concatFilter);
	liquid.registerFilter('pick', bindLazy(pickFilter));
	liquid.registerFilter('sort', bindLazy(sortFilter));
	liquid.registerFilter('group', bindLazy(groupFilter));
	liquid.registerFilter('pivot', bindLazy(pivotFilter));
	liquid.registerFilter('window', bindLazy(windowFilter));
	liquid.registerFilter('where', bindLazy(whereFilter));
	liquid.registerFilter('reject', bindLazy(rejectFilter));
	liquid.registerFilter('has', bindLazy(hasFilter));
	liquid.registerFilter('map', bindLazy(mapFilter));
	liquid.registerFilter('flatten', flattenFilter);
	liquid.registerFilter('unique', bindLazy(uniqueFilter));
	liquid.registerFilter('cumulative', bindLazy(cumulativeFilter));
	liquid.registerFilter('default', defaultFilter);
	liquid.registerFilter('table', bindLazy(tableFilter));
	liquid.registerFilter('list', bindLazy(listFilter));
	liquid.registerFilter('heading', bindLazy(headingFilter));
	liquid.registerFilter('sentence', sentenceFilter);
	liquid.registerFilter('targets', targetsFilter);
	liquid.registerFilter('lookup', bindLazy(lookupFilter));
	liquid.registerFilter('tree', bindLazy(treeFilter));
	liquid.registerFilter('estimate', bindLazy(estimateFilter));
	liquid.registerFilter('choose', bindLazy(chooseFilter));

	registerTextAndUriFilters(liquid);
	registerSegmenterFilters(liquid);
	registerMathFilters(liquid);
	registerDurationLiquidFilter(liquid);
	registerPathAndWikilinkFilters(liquid);
	registerSpatialLiquidFilters(liquid);
	registerIconLiquidFilter(liquid);
	registerFormattingLiquidFilters(liquid);
	registerTypographyLiquidFilter(liquid);
	registerContentLiquidFilter(liquid);
	registerDistCmpLiquidFilters(liquid);
	registerFanLiquidFilter(liquid);
	registerSpawnDrawLiquidFilters(liquid);
	liquid.registerFilter('plot', bindLazy(plotFilter));
	registerDriversLiquidFilter(liquid);
}

setFallbackFilterInitializer((liquid) => {
	registerTemporalLiquidExtensions(liquid);
	registerPayloadLiquidFilters(liquid);
});
