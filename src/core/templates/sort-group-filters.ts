import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import type { Context } from 'liquidjs';
import {
	canonicalRhizomeValueKey,
	coerceToTemporalGroupDrop,
	type GroupByBucket,
	groupFilter,
	isVacuousSortOrGroupValue,
} from './group-filter';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNotQuotedPropertyKey,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprOuterSync, evalExprWithItemSync } from './rhizome-context-scope';
import { classifySortKeyValue, comparePreclassifiedValues } from './sort-key-classifier';
import {
	readContextTemporalMeta,
	resolveDefaultSystemTimeZone,
	resolveValidTimeZone,
	TEMPORAL_CONTEXT_META_SYMBOL,
	type TemporalContextMeta,
	unwrapLiquidValue,
} from './temporal-drop';
import {
	forwardFilteredArrayWindowNeighbors,
	getWindowNeighborsFromCollection,
} from './window-filter';

export {
	canonicalRhizomeValueKey,
	coerceToTemporalGroupDrop,
	type GroupByBucket,
	groupFilter,
	isVacuousSortOrGroupValue,
};

export type SortDirection = 'asc' | 'desc';

const ALLOWED_SORT_NAMED_KEYS: ReadonlySet<string> = new Set(['exact']);

const collatorCache = new BoundedLruMap<string, Intl.Collator>(64);

export function getNaturalSortCollator(language: string): Intl.Collator {
	const cleanLang = language.trim() || 'en';
	let collator = collatorCache.get(cleanLang);
	if (collator) return collator;

	try {
		collator = new Intl.Collator(cleanLang, {
			usage: 'sort',
			sensitivity: 'base',
			numeric: true,
		});
	} catch {
		collator = new Intl.Collator('en', {
			usage: 'sort',
			sensitivity: 'base',
			numeric: true,
		});
	}
	collatorCache.set(cleanLang, collator);
	return collator;
}

export function readContextLanguage(ctx: Context | undefined): string {
	if (!ctx) return 'en';
	const ctxInternal = ctx as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const fromGlobals = ctxInternal.globals?.[TEMPORAL_CONTEXT_META_SYMBOL] as
		TemporalContextMeta | undefined;
	if (fromGlobals?.language && fromGlobals.language.trim().length > 0) {
		return fromGlobals.language.trim();
	}
	const fromEnvs = ctxInternal.environments?.[TEMPORAL_CONTEXT_META_SYMBOL] as
		TemporalContextMeta | undefined;
	if (fromEnvs?.language && fromEnvs.language.trim().length > 0) {
		return fromEnvs.language.trim();
	}
	try {
		const rawLang: unknown = ctx.getSync(['@language']);
		if (typeof rawLang === 'string' && rawLang.trim().length > 0) {
			return rawLang.trim();
		}
	} catch {
		// Fall back to globals or 'en'
	}
	if (
		ctxInternal.globals &&
		typeof ctxInternal.globals['@language'] === 'string' &&
		ctxInternal.globals['@language'].trim().length > 0
	) {
		return ctxInternal.globals['@language'].trim();
	}
	return 'en';
}

export function compareRhizomeValues(
	aVal: unknown,
	bVal: unknown,
	direction: SortDirection = 'asc',
	options?: {
		readonly exact?: boolean;
		readonly natural?: boolean;
		readonly language?: string;
		readonly timeZone?: string;
		readonly referenceTimeMs?: number;
		readonly useCodePointTieBreaker?: boolean;
	},
): number {
	const timeZone =
		options?.timeZone !== undefined
			? resolveValidTimeZone(options.timeZone)
			: resolveDefaultSystemTimeZone();
	const referenceTimeMs = options?.referenceTimeMs ?? 0;

	const ca = classifySortKeyValue(aVal, timeZone, referenceTimeMs);
	const cb = classifySortKeyValue(bVal, timeZone, referenceTimeMs);
	if (ca === null && cb === null) return 0;
	if (ca === null) return 1;
	if (cb === null) return -1;

	const natural =
		options?.exact !== undefined
			? !options.exact
			: options?.natural !== undefined
				? options.natural
				: true;
	const collator = natural ? getNaturalSortCollator(options?.language ?? 'en') : null;
	const useCodePointTieBreaker = options?.useCodePointTieBreaker ?? true;

	const rawCmp = comparePreclassifiedValues(ca, cb, natural, collator, useCodePointTieBreaker);
	if (rawCmp === 0) return 0;
	return direction === 'desc' ? -rawCmp : rawCmp;
}

export function validateSortFilterArgs(
	args: ParsedArgList,
	_name: string,
	err: (message: string) => Error,
): void {
	assertNoAsClauses(args, "'| sort'", err);
	assertAllowedNamedKeys(args, ALLOWED_SORT_NAMED_KEYS, "'| sort'", err);
	for (const pos of args.positional) {
		assertNotQuotedPropertyKey(pos.expr, '| sort', err);
	}
}

registerFilterPass1Validator('sort', validateSortFilterArgs);

export const sortFilter = markLazyFilter(function sortFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown[] {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped)) {
		return [];
	}
	const items: readonly unknown[] = unwrapped;
	if (items.length <= 1) {
		const copy = [...items];
		forwardFilteredArrayWindowNeighbors(
			items,
			items.map((_, idx) => idx),
			copy,
		);
		return copy;
	}

	const ctx = getFilterContext(this);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);

	const exactNamed = args.named.find((n) => n.key === 'exact');
	const exactVal = exactNamed ? evalExprOuterSync(exactNamed.expr, ctx) : false;
	const natural = !(exactVal === true);
	const language = natural ? readContextLanguage(ctx) : 'en';
	const collator = natural ? getNaturalSortCollator(language) : null;

	const keySpecs = args.positional;
	const keyCount = Math.max(1, keySpecs.length);

	const decorated = items.map((item, index) => {
		if ((index & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const neighbors = getWindowNeighborsFromCollection(items, index);
		const classifiedKeys =
			keySpecs.length === 0
				? [classifySortKeyValue(unwrapLiquidValue(item), timeZone, referenceTimeMs)]
				: keySpecs.map((spec) => {
						const rawKey = evalExprWithItemSync(spec.expr, ctx, item, neighbors);
						return classifySortKeyValue(rawKey, timeZone, referenceTimeMs);
					});
		return { item, index, classifiedKeys };
	});

	let compareSteps = 0;
	decorated.sort((a, b) => {
		if ((++compareSteps & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		for (let s = 0; s < keyCount; s++) {
			const dir: SortDirection = keySpecs[s]?.direction ?? 'asc';
			const aKey = a.classifiedKeys[s] ?? null;
			const bKey = b.classifiedKeys[s] ?? null;
			if (aKey === null && bKey === null) continue;
			if (aKey === null) return 1;
			if (bKey === null) return -1;

			const cmp = comparePreclassifiedValues(aKey, bKey, natural, collator, !natural);
			if (cmp !== 0) {
				return dir === 'desc' ? -cmp : cmp;
			}
		}

		if (natural) {
			for (let s = 0; s < keyCount; s++) {
				const dir: SortDirection = keySpecs[s]?.direction ?? 'asc';
				const aKey = a.classifiedKeys[s] ?? null;
				const bKey = b.classifiedKeys[s] ?? null;
				if (aKey === null || bKey === null) {
					continue;
				}
				const tieCmp = comparePreclassifiedValues(aKey, bKey, false, null, true);
				if (tieCmp !== 0) {
					return dir === 'desc' ? -tieCmp : tieCmp;
				}
			}
		}

		return a.index - b.index;
	});

	const sorted = decorated.map((d) => d.item);
	forwardFilteredArrayWindowNeighbors(
		items,
		decorated.map((d) => d.index),
		sorted,
	);
	return sorted;
});
