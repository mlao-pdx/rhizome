import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { compareDurationSpans, type DurationSpanValue, FORBIDDEN_KEYS } from '@core/search';
import type { Context } from 'liquidjs';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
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
import {
	type DisplayGrain,
	parseFiniteRangeNumber,
	readContextTemporalMeta,
	resolveDefaultSystemTimeZone,
	resolveValidTimeZone,
	TEMPORAL_CONTEXT_META_SYMBOL,
	type TemporalContextMeta,
	TemporalDrop,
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

/**
 * Sort direction for a single key expression in `sort`.
 */
export type SortDirection = 'asc' | 'desc';

const GRAIN_ORDER: Readonly<Record<DisplayGrain, number>> = Object.freeze({
	year: 0,
	quarter: 1,
	month: 2,
	week: 3,
	day: 4,
	minute: 5,
	second: 6,
	ms: 7,
});

const ALLOWED_SORT_NAMED_KEYS: ReadonlySet<string> = new Set(['exact']);

const collatorCache = new BoundedLruMap<string, Intl.Collator>(64);

/**
 * Returns a cached `Intl.Collator` configured with `{ usage: 'sort', sensitivity: 'base', numeric: true }`
 * for `language`, falling back to `'en'` if `language` is invalid or unsupported.
 */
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

/**
 * Reads the active `@language` tag from a LiquidJS `Context`, preferring the unshadowable
 * `TEMPORAL_CONTEXT_META_SYMBOL` on `ctx.globals` or `ctx.environments`, defaulting to `'en'`.
 */
export function readContextLanguage(ctx: Context | undefined): string {
	if (!ctx) return 'en';
	const ctxInternal = ctx as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const fromGlobals = ctxInternal.globals?.[TEMPORAL_CONTEXT_META_SYMBOL] as
		TemporalContextMeta | undefined;
	if (
		fromGlobals &&
		typeof fromGlobals.language === 'string' &&
		fromGlobals.language.trim().length > 0
	) {
		return fromGlobals.language.trim();
	}
	const fromEnvs = ctxInternal.environments?.[TEMPORAL_CONTEXT_META_SYMBOL] as
		TemporalContextMeta | undefined;
	if (fromEnvs && typeof fromEnvs.language === 'string' && fromEnvs.language.trim().length > 0) {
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

type ClassifiedValue =
	| { readonly rank: 1; readonly bool: number }
	| { readonly rank: 2; readonly num: number; readonly rawStr: string | null }
	| {
			readonly rank: 3;
			readonly start: number;
			readonly end: number;
			readonly grainRank: number;
	  }
	| { readonly rank: 3.5; readonly span: DurationSpanValue }
	| { readonly rank: 4; readonly str: string }
	| { readonly rank: 5; readonly items: readonly ClassifiedValue[] }
	| { readonly rank: 6; readonly entries: readonly [string, ClassifiedValue | null][] };

function classifySortKeyValue(
	val: unknown,
	timeZone: string,
	referenceTimeMs: number,
): ClassifiedValue | null {
	if (isVacuousSortOrGroupValue(val)) {
		return null;
	}
	const u = unwrapLiquidValue(val);
	if (typeof u === 'boolean') {
		return { rank: 1, bool: u ? 1 : 0 };
	}
	if (typeof u === 'number') {
		return { rank: 2, num: Number.isFinite(u) ? (u === 0 ? 0 : u) : 0, rawStr: null };
	}
	if (isDurationDropInstance(u)) {
		const span = coerceToDurationSpan(u);
		if (span) return { rank: 3.5, span };
	}
	if (u instanceof TemporalDrop) {
		return {
			rank: 3,
			start: u.start,
			end: u.end,
			grainRank: GRAIN_ORDER[u.grain],
		};
	}
	if (typeof u === 'string') {
		const numVal = parseFiniteRangeNumber(u);
		if (numVal !== null) {
			return { rank: 2, num: numVal === 0 ? 0 : numVal, rawStr: u };
		}
		const temporalDrop = coerceToTemporalGroupDrop(u, timeZone, referenceTimeMs, false);
		if (temporalDrop) {
			return {
				rank: 3,
				start: temporalDrop.start,
				end: temporalDrop.end,
				grainRank: GRAIN_ORDER[temporalDrop.grain],
			};
		}
		return { rank: 4, str: u };
	}
	if (Array.isArray(u)) {
		const classifiedItems: ClassifiedValue[] = [];
		for (const el of u as readonly unknown[]) {
			const cEl = classifySortKeyValue(el, timeZone, referenceTimeMs);
			if (cEl !== null) {
				classifiedItems.push(cEl);
			}
		}
		return { rank: 5, items: classifiedItems };
	}
	if (isPlainRecord(u)) {
		const keys = Object.keys(u)
			.filter((k) => !FORBIDDEN_KEYS.has(k))
			.sort();
		return {
			rank: 6,
			entries: keys.map((k) => [k, classifySortKeyValue(u[k], timeZone, referenceTimeMs)]),
		};
	}
	return { rank: 4, str: typeof u };
}

function comparePreclassifiedValues(
	ca: ClassifiedValue | null,
	cb: ClassifiedValue | null,
	natural: boolean,
	collator: Intl.Collator | null,
	useCodePointTieBreaker: boolean,
): number {
	if (ca === null && cb === null) return 0;
	if (ca === null) return 1;
	if (cb === null) return -1;

	if (ca.rank !== cb.rank) {
		return ca.rank - cb.rank;
	}

	if (ca.rank === 1 && cb.rank === 1) {
		return ca.bool - cb.bool;
	}
	if (ca.rank === 2 && cb.rank === 2) {
		if (ca.num !== cb.num) return ca.num < cb.num ? -1 : 1;
		if (useCodePointTieBreaker && ca.rawStr !== cb.rawStr) {
			if (ca.rawStr === null) return -1;
			if (cb.rawStr === null) return 1;
			return ca.rawStr < cb.rawStr ? -1 : 1;
		}
		return 0;
	}
	if (ca.rank === 3 && cb.rank === 3) {
		if (ca.start !== cb.start) return ca.start < cb.start ? -1 : 1;
		if (ca.end !== cb.end) return ca.end < cb.end ? -1 : 1;
		if (ca.grainRank !== cb.grainRank) return ca.grainRank - cb.grainRank;
		return 0;
	}
	if (ca.rank === 3.5 && cb.rank === 3.5) {
		if (compareDurationSpans(ca.span, '<', cb.span) === true) return -1;
		if (compareDurationSpans(ca.span, '>', cb.span) === true) return 1;
		return 0;
	}
	if (ca.rank === 4 && cb.rank === 4) {
		if (natural && collator) {
			const cmp = collator.compare(ca.str, cb.str);
			if (cmp !== 0) return cmp < 0 ? -1 : 1;
			if (!useCodePointTieBreaker) return 0;
		}
		return ca.str < cb.str ? -1 : ca.str > cb.str ? 1 : 0;
	}
	if (ca.rank === 5 && cb.rank === 5) {
		const minLen = Math.min(ca.items.length, cb.items.length);
		for (let i = 0; i < minLen; i++) {
			const elCmp = comparePreclassifiedValues(
				ca.items[i]!,
				cb.items[i]!,
				natural,
				collator,
				useCodePointTieBreaker,
			);
			if (elCmp !== 0) return elCmp;
		}
		return ca.items.length - cb.items.length;
	}
	if (ca.rank === 6 && cb.rank === 6) {
		const minLen = Math.min(ca.entries.length, cb.entries.length);
		for (let i = 0; i < minLen; i++) {
			const [ka, va] = ca.entries[i]!;
			const [kb, vb] = cb.entries[i]!;
			if (ka !== kb) return ka < kb ? -1 : 1;
			const valCmp = comparePreclassifiedValues(
				va,
				vb,
				natural,
				collator,
				useCodePointTieBreaker,
			);
			if (valCmp !== 0) return valCmp;
		}
		return ca.entries.length - cb.entries.length;
	}
	return 0;
}

/**
 * Total, transitive domain-aware comparator for `sort` with `NULLS LAST` semantics
 * (vacuous values always sort after non-vacuous values regardless of `direction`).
 * Natural locale collation is the default (`natural: true`) unless `exact: true` is passed.
 */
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

/**
 * Pass-1 validator for `sort [: <Expr> [asc|desc], ...] [, exact: <BoolExpr>]`.
 */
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

/**
 * Liquid `sort` filter: `items | sort [: <Expr> [asc|desc], ...] [, exact: true]`.
 * Uses natural locale-aware `Intl.Collator` (`sensitivity: 'base', numeric: true`) by default
 * with a deterministic UTF-16 code-point tie-breaker and `NULLS LAST` semantics; passing
 * `exact: true` opts into direct UTF-16 code-point string ordering.
 */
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
