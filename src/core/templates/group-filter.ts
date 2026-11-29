import {
	compareDateIntervals,
	type DateInterval,
	FORBIDDEN_KEYS,
	isVacuousOccurrence,
	parseSingleTemporalAtom,
	parseTemporalExpr,
} from '@core/search';
import type { Context } from 'liquidjs';
import { getFilterContext, isPlainRecord, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	markLazyFilter,
	type ParsedArgList,
	type ParsedPositionalArg,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprWithItemSync } from './rhizome-context-scope';
import {
	type DisplayGrain,
	finestDisplayGrain,
	normalizeRelativeTemporalString,
	parseFiniteRangeNumber,
	readContextTemporalMeta,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';

/**
 * Output bucket entry returned by the `group` filter.
 */
export interface GroupByBucket {
	readonly name: unknown;
	readonly items: unknown[];
	readonly size: number;
	readonly groups?: GroupByBucket[];
}

const TEMPORAL_START_CHAR_RE = /^[0-9@tTyYlLnN+-]/;
const BARE_UNSIGNED_YEAR_RE = /^\d{4}$/;

/**
 * Returns `true` when `val` is vacuous for sorting and grouping (`null`, `undefined`, `""`,
 * an empty array or array of only vacuous elements, or an empty plain object `{}`).
 */
export function isVacuousSortOrGroupValue(val: unknown): boolean {
	const u = unwrapLiquidValue(val);
	if (isVacuousOccurrence(u)) {
		return true;
	}
	if (Array.isArray(u)) {
		return u.every((el) => isVacuousSortOrGroupValue(el));
	}
	if (isPlainRecord(u)) {
		for (const key of Object.keys(u)) {
			if (!FORBIDDEN_KEYS.has(key)) {
				return false;
			}
		}
		return true;
	}
	return false;
}

/**
 * Coerces a `TemporalDrop` or temporal string into a `TemporalDrop` normalized to UTC epoch
 * milliseconds using `timeZone` for naive dates.
 */
export function coerceToTemporalGroupDrop(
	val: unknown,
	timeZone: string,
	referenceTimeMs: number,
	allowBareYearString = true,
): TemporalDrop | null {
	const u = unwrapLiquidValue(val);
	if (u instanceof TemporalDrop) return u;
	if (typeof u === 'string') {
		const trimmed = u.trim();
		if (trimmed.length === 0 || !TEMPORAL_START_CHAR_RE.test(trimmed)) return null;
		if (parseFiniteRangeNumber(trimmed) !== null) {
			if (!allowBareYearString || !BARE_UNSIGNED_YEAR_RE.test(trimmed)) {
				return null;
			}
		}
		const normalized = normalizeRelativeTemporalString(trimmed);
		const rangeParts = normalized.split('..');
		if (rangeParts.length === 2) {
			const leftRaw = rangeParts[0]?.trim() ?? '';
			const rightRaw = rangeParts[1]?.trim() ?? '';
			if (!leftRaw || !rightRaw) return null;
			const parseOpts = {
				allowYearOnly: true,
				allowRelative: true,
				timeZone,
				referenceTimeMs,
			};
			const leftRes = parseSingleTemporalAtom(leftRaw, parseOpts);
			if (!leftRes.ok) return null;
			const rightRes = parseSingleTemporalAtom(rightRaw, parseOpts);
			if (!rightRes.ok) return null;
			const leftDrop = TemporalDrop.fromDateInterval(
				leftRes.interval,
				timeZone,
				referenceTimeMs,
			);
			const rightDrop = TemporalDrop.fromDateInterval(
				rightRes.interval,
				timeZone,
				referenceTimeMs,
			);
			if (leftDrop.start >= rightDrop.end) return null;
			return new TemporalDrop({
				start: leftDrop.start,
				end: rightDrop.end,
				grain: finestDisplayGrain(leftDrop.grain, rightDrop.grain),
				isRange: true,
				timeZone,
				referenceTimeMs,
				raw: trimmed,
			});
		}

		const parsed = parseTemporalExpr(normalized, {
			allowYearOnly: allowBareYearString,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		if (parsed.ok) {
			return TemporalDrop.fromDateInterval(parsed.interval, timeZone, referenceTimeMs);
		}
	}
	return null;
}

/**
 * Builds a deterministic structural key for value-based bucketing and `unique` deduplication,
 * normalizing temporal values to their UTC millisecond interval `[start, end)`.
 */
export function canonicalRhizomeValueKey(
	val: unknown,
	timeZone: string,
	referenceTimeMs: number,
): string {
	const u = unwrapLiquidValue(val);
	if (isVacuousSortOrGroupValue(u)) return 'v:null';
	if (typeof u === 'boolean') return `b:${String(u)}`;
	if (typeof u === 'number') return `n:${String(u === 0 ? 0 : u)}`;
	if (u instanceof TemporalDrop) {
		return `t:${u.grain}:${String(u.start)}:${String(u.end)}`;
	}
	if (typeof u === 'string') {
		const temporalDrop = coerceToTemporalGroupDrop(u, timeZone, referenceTimeMs, false);
		if (temporalDrop) {
			return `t:${temporalDrop.grain}:${String(temporalDrop.start)}:${String(temporalDrop.end)}`;
		}
		return `s:${JSON.stringify(u)}`;
	}
	if (Array.isArray(u)) {
		const parts = u.map((el) => {
			const encoded = canonicalRhizomeValueKey(el, timeZone, referenceTimeMs);
			return `${String(encoded.length)}:${encoded}`;
		});
		return `a:[${parts.join(',')}]`;
	}
	if (isPlainRecord(u)) {
		const keys = Object.keys(u)
			.filter((k) => !FORBIDDEN_KEYS.has(k))
			.sort();
		const pairs = keys.map(
			(k) =>
				`${JSON.stringify(k)}:${canonicalRhizomeValueKey(u[k], timeZone, referenceTimeMs)}`,
		);
		return `o:{${pairs.join(',')}}`;
	}
	return `x:${typeof u}`;
}

interface IndexedEntry {
	readonly item: unknown;
	readonly index: number;
}

interface ActiveGroupBucket {
	name: unknown;
	entries: IndexedEntry[];
	active: boolean;
	subsumedInto: ActiveGroupBucket | null;
	interval: DateInterval | null;
}

function resolveActiveBucket(bucket: ActiveGroupBucket): ActiveGroupBucket {
	let curr = bucket;
	while (curr.subsumedInto !== null) {
		curr = curr.subsumedInto;
	}
	return curr;
}

function groupItemsAtLevel(
	items: readonly unknown[],
	selectors: readonly ParsedPositionalArg[],
	selectorIndex: number,
	filterThis: LiquidFilterThis | void,
	ctx: Context,
	timeZone: string,
	referenceTimeMs: number,
	stepCounter: { steps: number },
): GroupByBucket[] {
	const selector = selectors[selectorIndex]!;
	const bucketsInOrder: ActiveGroupBucket[] = [];
	const temporalByGrain = new Map<DisplayGrain, ActiveGroupBucket[]>();
	const exactTemporalMap = new Map<string, ActiveGroupBucket>();
	const valueBucketsByKey = new Map<string, ActiveGroupBucket>();
	let nullBucketEntries: IndexedEntry[] | null = null;

	const evaluatedValues: unknown[] = new Array(items.length);
	let hasUnambiguousTemporal = false;
	let hasNonYearNumeric = false;

	for (let i = 0; i < items.length; i++) {
		if ((++stepCounter.steps & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(filterThis);
		}
		const item = items[i];
		const rawVal = evalExprWithItemSync(selector.expr, ctx, item);
		evaluatedValues[i] = rawVal;
		const u = unwrapLiquidValue(rawVal);
		if (u instanceof TemporalDrop) {
			hasUnambiguousTemporal = true;
		} else if (typeof u === 'number' && Number.isFinite(u)) {
			if (!Number.isInteger(u) || u < 1000 || u > 9999) {
				hasNonYearNumeric = true;
			}
		} else if (typeof u === 'string') {
			const trimmed = u.trim();
			if (parseFiniteRangeNumber(trimmed) !== null) {
				if (!BARE_UNSIGNED_YEAR_RE.test(trimmed)) {
					hasNonYearNumeric = true;
				}
			} else if (coerceToTemporalGroupDrop(trimmed, timeZone, referenceTimeMs, false)) {
				hasUnambiguousTemporal = true;
			}
		}
	}

	const allowBareYearString = hasUnambiguousTemporal || !hasNonYearNumeric;

	for (let i = 0; i < items.length; i++) {
		if ((++stepCounter.steps & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(filterThis);
		}
		const item = items[i];
		const rawVal = evaluatedValues[i];
		const entry: IndexedEntry = { item, index: i };

		if (isVacuousSortOrGroupValue(rawVal)) {
			if (!nullBucketEntries) {
				nullBucketEntries = [];
			}
			nullBucketEntries.push(entry);
			continue;
		}

		const temporalDrop = coerceToTemporalGroupDrop(
			rawVal,
			timeZone,
			referenceTimeMs,
			allowBareYearString,
		);
		if (temporalDrop) {
			const grain = temporalDrop.grain;
			const exactKey = `${grain}:${String(temporalDrop.start)}:${String(temporalDrop.end)}`;
			const exactHit = exactTemporalMap.get(exactKey);
			if (exactHit) {
				const target = resolveActiveBucket(exactHit);
				target.entries.push(entry);
				continue;
			}

			const candInterval = temporalDrop.toDateInterval();
			let grainList = temporalByGrain.get(grain);
			if (!grainList) {
				grainList = [];
				temporalByGrain.set(grain, grainList);
			}

			let matchedBucket: ActiveGroupBucket | null = null;
			for (let b = 0; b < grainList.length; b++) {
				const g = grainList[b]!;
				if (!g.active || !g.interval) continue;

				if (compareDateIntervals(candInterval, '=', g.interval)) {
					g.entries.push(entry);
					exactTemporalMap.set(exactKey, g);
					matchedBucket = g;
					break;
				}

				if (compareDateIntervals(g.interval, '=', candInterval)) {
					g.name = temporalDrop;
					g.interval = candInterval;
					g.entries.push(entry);
					exactTemporalMap.set(exactKey, g);
					matchedBucket = g;

					let mergedAny = false;
					for (let j = 0; j < grainList.length; j++) {
						const other = grainList[j]!;
						if (other === g || !other.active || !other.interval) continue;
						if (compareDateIntervals(other.interval, '=', candInterval)) {
							other.active = false;
							other.subsumedInto = g;
							g.entries.push(...other.entries);
							other.entries = [];
							mergedAny = true;
						}
					}
					if (mergedAny) {
						g.entries.sort((x, y) => x.index - y.index);
					}
					break;
				}
			}

			if (!matchedBucket) {
				const freshBucket: ActiveGroupBucket = {
					name: temporalDrop,
					entries: [entry],
					active: true,
					subsumedInto: null,
					interval: candInterval,
				};
				grainList.push(freshBucket);
				bucketsInOrder.push(freshBucket);
				exactTemporalMap.set(exactKey, freshBucket);
			}
			continue;
		}

		const valKey = canonicalRhizomeValueKey(rawVal, timeZone, referenceTimeMs);
		let valBucket = valueBucketsByKey.get(valKey);
		if (!valBucket) {
			valBucket = {
				name: unwrapLiquidValue(rawVal),
				entries: [entry],
				active: true,
				subsumedInto: null,
				interval: null,
			};
			valueBucketsByKey.set(valKey, valBucket);
			bucketsInOrder.push(valBucket);
		} else {
			valBucket.entries.push(entry);
		}
	}

	const hasNextLevel = selectorIndex + 1 < selectors.length;
	const outputGroups: GroupByBucket[] = [];

	for (const bucket of bucketsInOrder) {
		if (!bucket.active) continue;
		const bucketItems = bucket.entries.map((e) => e.item);
		if (hasNextLevel) {
			outputGroups.push({
				name: bucket.name,
				items: bucketItems,
				size: bucketItems.length,
				groups: groupItemsAtLevel(
					bucketItems,
					selectors,
					selectorIndex + 1,
					filterThis,
					ctx,
					timeZone,
					referenceTimeMs,
					stepCounter,
				),
			});
		} else {
			outputGroups.push({
				name: bucket.name,
				items: bucketItems,
				size: bucketItems.length,
			});
		}
	}

	if (nullBucketEntries && nullBucketEntries.length > 0) {
		const nullItems = nullBucketEntries.map((e) => e.item);
		if (hasNextLevel) {
			outputGroups.push({
				name: null,
				items: nullItems,
				size: nullItems.length,
				groups: groupItemsAtLevel(
					nullItems,
					selectors,
					selectorIndex + 1,
					filterThis,
					ctx,
					timeZone,
					referenceTimeMs,
					stepCounter,
				),
			});
		} else {
			outputGroups.push({
				name: null,
				items: nullItems,
				size: nullItems.length,
			});
		}
	}

	return outputGroups;
}

/**
 * Pass-1 validator for `group: <Expr>, ...`.
 */
export function validateGroupFilterArgs(
	args: ParsedArgList,
	_name: string,
	err: (message: string) => Error,
): void {
	assertNoDirectionModifiers(args, "'| group'", err);
	assertNoAsClauses(args, "'| group'", err);
	assertAllowedNamedKeys(args, new Set(), "'| group'", err);
	if (args.positional.length === 0) {
		throw err(
			"'| group' requires at least one key expression (e.g. '| group: properties.status').",
		);
	}
	for (const pos of args.positional) {
		assertNotQuotedPropertyKey(pos.expr, '| group', err);
	}
}

registerFilterPass1Validator('group', validateGroupFilterArgs);

/**
 * Liquid `group` filter: `items | group: <Expr>, ...`.
 * Groups an array in first-seen order (`name: null` bucket last), supporting hierarchical
 * nested `groups`, grain-partitioned bidirectional `=` temporal interval bucketing, and
 * structural value bucketing.
 */
export const groupFilter = markLazyFilter(function groupFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): GroupByBucket[] {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped) || args.positional.length === 0) {
		return [];
	}
	const ctx = getFilterContext(this);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);

	return groupItemsAtLevel(unwrapped, args.positional, 0, this, ctx, timeZone, referenceTimeMs, {
		steps: 0,
	});
});
