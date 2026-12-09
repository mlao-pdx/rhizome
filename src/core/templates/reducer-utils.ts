import {
	addOrSubtractDurationSpans,
	compareDurationSpans,
	divideDurationByNumber,
	type DurationSpanValue,
	isVacuousOccurrence,
} from '@core/search';
import { coerceToDurationSpan, DurationDrop, isDurationDropInstance } from './duration-drop';
import { coerceToTemporalGroupDrop } from './group-filter';
import {
	type DisplayGrain,
	parseFiniteRangeNumber,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';

export * from './reducer-specs';

/**
 * Supported reducer names across scalar filters, `| group` rollups, and `| cumulative`.
 */
export type ReducerKind = 'sum' | 'count' | 'avg' | 'min' | 'max';

/**
 * Allowlist of valid repeatable named reducer keys on `| group` and `| cumulative`.
 */
export const REDUCER_KIND_SET: ReadonlySet<string> = new Set<ReducerKind>([
	'sum',
	'count',
	'avg',
	'min',
	'max',
]);

/**
 * Reserved root keys on `GroupByBucket` records that cannot be overwritten by `| group` rollups.
 */
export const GROUP_BUCKET_RESERVED_ROOT_KEYS: ReadonlySet<string> = new Set([
	'name',
	'items',
	'size',
	'groups',
]);

/**
 * Reserved 12-key `VaultQueryMatch` root keys that cannot be overwritten by `| cumulative`.
 */
export const VAULT_QUERY_MATCH_RESERVED_ROOT_KEYS: ReadonlySet<string> = new Set([
	'file',
	'properties',
	'tags',
	'aliases',
	'cssclasses',
	'headings',
	'links',
	'embeds',
	'blocks',
	'tasks',
	'backlinks',
	'locations',
]);

const TEMPORAL_GRAIN_ORDER: Readonly<Record<DisplayGrain, number>> = Object.freeze({
	year: 0,
	quarter: 1,
	month: 2,
	week: 3,
	day: 4,
	minute: 5,
	second: 6,
	ms: 7,
});

/**
 * Compares two `TemporalDrop`s using `| sort`'s exact tie-break order (`start`, `end`, `grain`).
 */
export function compareTemporalDropsForReducer(a: TemporalDrop, b: TemporalDrop): number {
	if (a.start !== b.start) return a.start < b.start ? -1 : 1;
	if (a.end !== b.end) return a.end < b.end ? -1 : 1;
	const gDiff = TEMPORAL_GRAIN_ORDER[a.grain] - TEMPORAL_GRAIN_ORDER[b.grain];
	return gDiff === 0 ? 0 : gDiff < 0 ? -1 : 1;
}

/**
 * Domain-tagged accumulator shared by `sum`/`avg`/`min`/`max`, `| group` rollups, and `| cumulative`.
 * Designed so Chunk 2.2e `DurationDrop` plugs in cleanly as an additional `'duration'` domain.
 */
export interface ReducerAccumulator {
	domain: 'unknown' | 'number' | 'temporal' | 'duration' | 'conflict';
	valueCount: number;
	numSum: number;
	numMin: number;
	numMax: number;
	tempMin: TemporalDrop | null;
	tempMax: TemporalDrop | null;
	durSum: DurationSpanValue | null;
	durMin: DurationDrop | null;
	durMax: DurationDrop | null;
	durLanguage: string;
}

/**
 * Creates a fresh empty {@link ReducerAccumulator}.
 */
export function createReducerAccumulator(): ReducerAccumulator {
	return {
		domain: 'unknown',
		valueCount: 0,
		numSum: 0,
		numMin: Infinity,
		numMax: -Infinity,
		tempMin: null,
		tempMax: null,
		durSum: null,
		durMin: null,
		durMax: null,
		durLanguage: 'en',
	};
}

function foldNumberIntoAccumulator(acc: ReducerAccumulator, num: number): void {
	if (acc.domain === 'conflict') return;
	if (acc.domain === 'temporal' || acc.domain === 'duration') {
		acc.domain = 'conflict';
		return;
	}
	acc.domain = 'number';
	acc.valueCount += 1;
	const nextSum = acc.numSum + num;
	acc.numSum = nextSum === 0 ? 0 : nextSum;
	if (num < acc.numMin) acc.numMin = num;
	if (num > acc.numMax) acc.numMax = num;
}

function foldTemporalIntoAccumulator(acc: ReducerAccumulator, drop: TemporalDrop): void {
	if (acc.domain === 'conflict') return;
	if (acc.domain === 'number' || acc.domain === 'duration') {
		acc.domain = 'conflict';
		return;
	}
	acc.domain = 'temporal';
	acc.valueCount += 1;
	if (acc.tempMin === null || compareTemporalDropsForReducer(drop, acc.tempMin) < 0) {
		acc.tempMin = drop;
	}
	if (acc.tempMax === null || compareTemporalDropsForReducer(drop, acc.tempMax) > 0) {
		acc.tempMax = drop;
	}
}

function foldDurationIntoAccumulator(
	acc: ReducerAccumulator,
	span: DurationSpanValue,
	asDrop: DurationDrop,
): void {
	if (acc.domain === 'conflict') return;
	if (acc.domain === 'number' || acc.domain === 'temporal') {
		acc.domain = 'conflict';
		return;
	}
	if (acc.domain === 'unknown') {
		acc.durLanguage = asDrop.language;
	}
	acc.domain = 'duration';
	acc.valueCount += 1;
	const unanchored: DurationSpanValue =
		span.anchor === null ? span : Object.freeze({ ...span, anchor: null });
	if (acc.durSum === null) {
		acc.durSum = unanchored;
	} else {
		const next = addOrSubtractDurationSpans(acc.durSum, unanchored, 1);
		if (next === null) {
			acc.domain = 'conflict';
			return;
		}
		acc.durSum = next;
	}
	if (acc.durMin === null || compareDurationSpans(span, '<', acc.durMin.span) === true) {
		acc.durMin = asDrop;
	}
	if (acc.durMax === null || compareDurationSpans(span, '>', acc.durMax.span) === true) {
		acc.durMax = asDrop;
	}
}

/**
 * Feeds a candidate value (recursively flattening nested arrays) into `acc`, skipping vacuous
 * values and chaotic non-numeric/non-temporal text outliers while flagging cross-domain conflicts.
 */
export function feedValueIntoReducerAccumulator(
	acc: ReducerAccumulator,
	candidate: unknown,
	timeZone: string,
	referenceTimeMs: number,
	language = 'en',
): void {
	if (acc.domain === 'conflict') return;
	const u = unwrapLiquidValue(candidate);
	if (Array.isArray(u)) {
		for (let i = 0; i < u.length; i++) {
			feedValueIntoReducerAccumulator(acc, u[i], timeZone, referenceTimeMs, language);
			if ((acc.domain as ReducerAccumulator['domain']) === 'conflict') return;
		}
		return;
	}
	if (isVacuousOccurrence(u)) {
		return;
	}
	if (isDurationDropInstance(u)) {
		const span = coerceToDurationSpan(u);
		if (span) {
			const drop = u instanceof DurationDrop ? u : new DurationDrop(span, language);
			foldDurationIntoAccumulator(acc, span, drop);
		}
		return;
	}
	if (u instanceof TemporalDrop) {
		foldTemporalIntoAccumulator(acc, u);
		return;
	}
	if (typeof u === 'number') {
		if (Number.isFinite(u)) {
			foldNumberIntoAccumulator(acc, u);
		}
		return;
	}
	if (typeof u === 'string') {
		const num = parseFiniteRangeNumber(u);
		if (num !== null) {
			foldNumberIntoAccumulator(acc, num);
			return;
		}
		const temp = coerceToTemporalGroupDrop(u, timeZone, referenceTimeMs, false);
		if (temp !== null) {
			foldTemporalIntoAccumulator(acc, temp);
		}
	}
}

/**
 * Merges `source` into `target` associatively for bottom-up multi-level `| group` rollups.
 */
export function mergeReducerAccumulators(
	target: ReducerAccumulator,
	source: Readonly<ReducerAccumulator>,
): void {
	if (source.domain === 'unknown') return;
	if (target.domain === 'conflict' || source.domain === 'conflict') {
		target.domain = 'conflict';
		return;
	}
	if (target.domain === 'unknown') {
		target.domain = source.domain;
		target.valueCount = source.valueCount;
		target.numSum = source.numSum;
		target.numMin = source.numMin;
		target.numMax = source.numMax;
		target.tempMin = source.tempMin;
		target.tempMax = source.tempMax;
		target.durSum = source.durSum;
		target.durMin = source.durMin;
		target.durMax = source.durMax;
		target.durLanguage = source.durLanguage;
		return;
	}
	if (target.domain !== source.domain) {
		target.domain = 'conflict';
		return;
	}
	target.valueCount += source.valueCount;
	if (target.domain === 'number') {
		const nextSum = target.numSum + source.numSum;
		target.numSum = nextSum === 0 ? 0 : nextSum;
		if (source.numMin < target.numMin) target.numMin = source.numMin;
		if (source.numMax > target.numMax) target.numMax = source.numMax;
	} else if (target.domain === 'temporal') {
		if (
			source.tempMin !== null &&
			(target.tempMin === null ||
				compareTemporalDropsForReducer(source.tempMin, target.tempMin) < 0)
		) {
			target.tempMin = source.tempMin;
		}
		if (
			source.tempMax !== null &&
			(target.tempMax === null ||
				compareTemporalDropsForReducer(source.tempMax, target.tempMax) > 0)
		) {
			target.tempMax = source.tempMax;
		}
	} else {
		if (source.durSum !== null) {
			if (target.durSum === null) {
				target.durSum = source.durSum;
			} else {
				const next = addOrSubtractDurationSpans(target.durSum, source.durSum, 1);
				if (next === null) {
					target.domain = 'conflict';
					return;
				}
				target.durSum = next;
			}
		}
		if (
			source.durMin !== null &&
			(target.durMin === null ||
				compareDurationSpans(source.durMin.span, '<', target.durMin.span) === true)
		) {
			target.durMin = source.durMin;
		}
		if (
			source.durMax !== null &&
			(target.durMax === null ||
				compareDurationSpans(source.durMax.span, '>', target.durMax.span) === true)
		) {
			target.durMax = source.durMax;
		}
	}
}

/**
 * Finalizes `acc` for scalar reducers `'sum' | 'avg' | 'min' | 'max'`.
 */
export function finalizeReducerAccumulator(
	acc: Readonly<ReducerAccumulator>,
	kind: Exclude<ReducerKind, 'count'>,
): number | TemporalDrop | DurationDrop | null {
	if (acc.domain === 'conflict') {
		return null;
	}
	if (acc.domain === 'unknown' || acc.valueCount === 0) {
		return kind === 'sum' ? 0 : null;
	}
	if (acc.domain === 'number') {
		switch (kind) {
			case 'sum':
				return acc.numSum === 0 ? 0 : acc.numSum;
			case 'avg': {
				const mean = acc.numSum / acc.valueCount;
				return mean === 0 ? 0 : mean;
			}
			case 'min':
				return acc.numMin === 0 ? 0 : acc.numMin;
			case 'max':
				return acc.numMax === 0 ? 0 : acc.numMax;
		}
	}
	if (acc.domain === 'duration') {
		switch (kind) {
			case 'sum':
				return acc.durSum ? new DurationDrop(acc.durSum, acc.durLanguage) : null;
			case 'avg': {
				if (!acc.durSum) return null;
				const mean = divideDurationByNumber(acc.durSum, acc.valueCount);
				return mean ? new DurationDrop(mean, acc.durLanguage) : null;
			}
			case 'min':
				return acc.durMin;
			case 'max':
				return acc.durMax;
		}
	}
	if (kind === 'min') return acc.tempMin;
	if (kind === 'max') return acc.tempMax;
	return null;
}
