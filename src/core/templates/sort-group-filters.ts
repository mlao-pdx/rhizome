import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import type { Context } from 'liquidjs';
import {
	canonicalRhizomeValueKey,
	coerceToTemporalGroupDrop,
	type GroupByBucket,
	groupFilter,
	isVacuousSortOrGroupValue,
} from './group-filter';
import { getFilterContext, isPlainRecord, type LiquidFilterThis } from './projection-evaluator';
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
import { unwrapCollectionInput } from './numeric-interval-drop';
import { classifySortKeyValue, comparePreclassifiedValues } from './sort-key-classifier';
import { trySortUncertainOrderStatistics } from './sort-uncertain-order-stats';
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

function collectionDefinesOwnKey(items: readonly unknown[], key: string): boolean {
	for (let i = 0; i < items.length; i++) {
		const u = unwrapLiquidValue(items[i]);
		if (isPlainRecord(u)) {
			if (Object.prototype.hasOwnProperty.call(u, key)) return true;
			if (
				isPlainRecord(u.properties) &&
				Object.prototype.hasOwnProperty.call(u.properties, key)
			) {
				return true;
			}
		}
	}
	return false;
}

function resolveBareOrIdentitySortDirection(
	args: ParsedArgList,
	items: readonly unknown[],
): SortDirection | null {
	const keySpecs = args.positional;
	if (keySpecs.length === 0) return 'asc';
	if (keySpecs.length !== 1) return null;
	const spec = keySpecs[0]!;
	const raw = spec.rawExpr.trim();
	const lower = raw.toLowerCase();
	if ((lower === 'asc' || lower === 'desc') && spec.direction === null) {
		if (args.colonless === true) return lower;
		if (!collectionDefinesOwnKey(items, raw)) return lower;
		return null;
	}
	if (raw === '@item') {
		return spec.direction ?? 'asc';
	}
	return null;
}

export function validateSortFilterArgs(
	args: ParsedArgList,
	_name: string,
	err: (message: string) => Error,
): void {
	assertNoAsClauses(args, "'| sort'", err);
	assertAllowedNamedKeys(args, ALLOWED_SORT_NAMED_KEYS, "'| sort'", err);
	if (args.colonless === true) {
		if (args.positional.length !== 1 || args.positional[0]!.direction !== null) {
			throw err(
				`Expected ':' after filter 'sort' when sorting by property keys (use '| sort asc', '| sort desc', or '| sort: .prop [asc|desc]').`,
			);
		}
	}
	for (const pos of args.positional) {
		assertNotQuotedPropertyKey(pos.expr, '| sort', err);
		const raw = pos.rawExpr.trim();
		const lower = raw.toLowerCase();
		if (lower === 'asc' || lower === 'desc') {
			if (pos.direction !== null) {
				throw err(
					`Ambiguous '${pos.rawExpr} ${pos.direction}' in '| sort'; write '.${pos.rawExpr} ${pos.direction}' to sort by a property named '${pos.rawExpr}', or use a single bare direction.`,
				);
			}
			if (args.positional.length > 1) {
				throw err(
					`Ambiguous bare '${pos.rawExpr}' in multi-key '| sort'; write '.${pos.rawExpr}' to sort by a property named '${pos.rawExpr}', or attach '${pos.rawExpr}' after a key expression (e.g. '.title ${lower}').`,
				);
			}
		}
	}
}

registerFilterPass1Validator('sort', validateSortFilterArgs);

export const sortFilter = markLazyFilter(function sortFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown[] {
	const unwrapped = unwrapCollectionInput(input, '| sort');
	if (!Array.isArray(unwrapped)) {
		return [];
	}
	const items: readonly unknown[] = unwrapped;
	const ctx = getFilterContext(this);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);

	const exactNamed = args.named.find((n) => n.key === 'exact');
	const exactVal = exactNamed ? evalExprOuterSync(exactNamed.expr, ctx) : false;
	const natural = !(exactVal === true);
	const language = natural ? readContextLanguage(ctx) : 'en';
	const collator = natural ? getNaturalSortCollator(language) : null;

	const keySpecs = args.positional;
	const identityDir = resolveBareOrIdentitySortDirection(args, items);
	if (identityDir !== null) {
		const orderStats = trySortUncertainOrderStatistics(
			items,
			identityDir,
			{ timeZone, referenceTimeMs, language },
			this,
		);
		if (orderStats !== null) {
			return orderStats;
		}
	}

	if (items.length <= 1) {
		const copy = [...items];
		forwardFilteredArrayWindowNeighbors(
			items,
			items.map((_, idx) => idx),
			copy,
		);
		return copy;
	}

	const keyCount = Math.max(1, keySpecs.length);

	const decorated = items.map((item, index) => {
		if ((index & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const neighbors = getWindowNeighborsFromCollection(items, index);
		const classifiedKeys =
			identityDir !== null
				? [classifySortKeyValue(item, timeZone, referenceTimeMs)]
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
			const dir: SortDirection = identityDir ?? keySpecs[s]?.direction ?? 'asc';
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
				const dir: SortDirection = identityDir ?? keySpecs[s]?.direction ?? 'asc';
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
