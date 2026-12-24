import {
	addOrSubtractDurationSpans,
	compareDurationSpans,
	divideDurationByNumber,
	type DurationGrain,
	type DurationSpanValue,
	isVacuousOccurrence,
} from '@core/search';
import {
	type BoundedProvenanceCollector,
	UncertainDuration,
	UncertainNumber,
	type UncertainTemporalGrain,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { coerceToDurationSpan, DurationDrop, isDurationDropInstance } from './duration-drop';
import { coerceToTemporalGroupDrop } from './group-filter';
import {
	foldUncertainDurationSample,
	foldUncertainNumberSample,
	foldUncertainTemporalSample,
	isDisallowedUncertainReducerInput,
} from './reducer-uncertain';
import {
	ensureUncertainVectors,
	finalizeUncertainAccumulator,
	mergeCrispAccumulators,
	mergeUncertainAccumulators,
} from './reducer-uncertain-finalize';
import {
	type DisplayGrain,
	parseFiniteRangeNumber,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';

export * from './reducer-specs';

export type ReducerKind = 'sum' | 'count' | 'avg' | 'min' | 'max';

export const REDUCER_KIND_SET: ReadonlySet<string> = new Set<ReducerKind>([
	'sum',
	'count',
	'avg',
	'min',
	'max',
]);

export const GROUP_BUCKET_RESERVED_ROOT_KEYS: ReadonlySet<string> = new Set([
	'name',
	'items',
	'size',
	'groups',
]);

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
	'prose',
	'mentions',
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

export function compareTemporalDropsForReducer(a: TemporalDrop, b: TemporalDrop): number {
	if (a.start !== b.start) return a.start < b.start ? -1 : 1;
	if (a.end !== b.end) return a.end < b.end ? -1 : 1;
	const gDiff = TEMPORAL_GRAIN_ORDER[a.grain] - TEMPORAL_GRAIN_ORDER[b.grain];
	return gDiff === 0 ? 0 : gDiff < 0 ? -1 : 1;
}

export interface UncertainAccumulatorVectors {
	sumVec: Float64Array;
	minVec: Float64Array;
	maxVec: Float64Array;
	provenance: BoundedProvenanceCollector;
	isPercent: boolean;
	durGrain: 'day' | 'ms';
	durDisplayGrain: DurationGrain;
	tempGrain: UncertainTemporalGrain;
	timeZone: string;
	referenceTimeMs: number;
}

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
	uncertain: UncertainAccumulatorVectors | null;
}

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
		uncertain: null,
	};
}

function foldNumber(
	acc: ReducerAccumulator,
	num: number | UncertainNumber,
	tz: string,
	refMs: number,
): void {
	if (acc.domain === 'conflict') return;
	if (acc.domain === 'temporal' || acc.domain === 'duration') {
		acc.domain = 'conflict';
		return;
	}
	if (num instanceof UncertainNumber || acc.uncertain !== null) {
		const u = ensureUncertainVectors(acc, 'number', tz, refMs);
		acc.domain = 'number';
		acc.valueCount += 1;
		const pct = foldUncertainNumberSample(u.sumVec, u.minVec, u.maxVec, u.provenance, num);
		u.isPercent = u.isPercent && pct;
		return;
	}
	acc.domain = 'number';
	acc.valueCount += 1;
	const nextSum = acc.numSum + num;
	acc.numSum = nextSum === 0 ? 0 : nextSum;
	if (num < acc.numMin) acc.numMin = num;
	if (num > acc.numMax) acc.numMax = num;
}

function foldTemporal(
	acc: ReducerAccumulator,
	drop: TemporalDrop | UncertainTemporalInterval,
	tz: string,
	refMs: number,
): void {
	if (acc.domain === 'conflict') return;
	if (acc.domain === 'number' || acc.domain === 'duration') {
		acc.domain = 'conflict';
		return;
	}
	if (drop instanceof UncertainTemporalInterval || acc.uncertain !== null) {
		const u = ensureUncertainVectors(acc, 'temporal', tz, refMs);
		acc.domain = 'temporal';
		acc.valueCount += 1;
		u.tempGrain = foldUncertainTemporalSample(
			u.minVec,
			u.maxVec,
			u.tempGrain,
			u.provenance,
			drop,
		);
		return;
	}
	acc.domain = 'temporal';
	acc.valueCount += 1;
	if (!acc.tempMin || compareTemporalDropsForReducer(drop, acc.tempMin) < 0) acc.tempMin = drop;
	if (!acc.tempMax || compareTemporalDropsForReducer(drop, acc.tempMax) > 0) acc.tempMax = drop;
}

function foldDuration(
	acc: ReducerAccumulator,
	val: { span: DurationSpanValue; drop: DurationDrop } | UncertainDuration,
	tz: string,
	refMs: number,
): void {
	if (acc.domain === 'conflict') return;
	if (acc.domain === 'number' || acc.domain === 'temporal') {
		acc.domain = 'conflict';
		return;
	}
	if (acc.domain === 'unknown') {
		acc.durLanguage = val instanceof UncertainDuration ? val.language : val.drop.language;
	}
	if (val instanceof UncertainDuration || acc.uncertain !== null) {
		const u = ensureUncertainVectors(acc, 'duration', tz, refMs);
		acc.domain = 'duration';
		acc.valueCount += 1;
		const next = foldUncertainDurationSample(
			u.sumVec,
			u.minVec,
			u.maxVec,
			u.durGrain,
			u.durDisplayGrain,
			u.provenance,
			val instanceof UncertainDuration ? val : val.span,
		);
		u.durGrain = next.grain;
		u.durDisplayGrain = next.displayGrain;
		return;
	}
	acc.domain = 'duration';
	acc.valueCount += 1;
	const { span, drop: asDrop } = val;
	const unanchored = span.anchor === null ? span : Object.freeze({ ...span, anchor: null });
	if (!acc.durSum) acc.durSum = unanchored;
	else {
		const next = addOrSubtractDurationSpans(acc.durSum, unanchored, 1);
		if (!next) {
			acc.domain = 'conflict';
			return;
		}
		acc.durSum = next;
	}
	if (!acc.durMin || compareDurationSpans(span, '<', acc.durMin.span) === true)
		acc.durMin = asDrop;
	if (!acc.durMax || compareDurationSpans(span, '>', acc.durMax.span) === true)
		acc.durMax = asDrop;
}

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
	if (isVacuousOccurrence(u)) return;
	if (isDisallowedUncertainReducerInput(u)) {
		acc.domain = 'conflict';
		return;
	}
	if (u instanceof UncertainNumber) return foldNumber(acc, u, timeZone, referenceTimeMs);
	if (u instanceof UncertainDuration) return foldDuration(acc, u, timeZone, referenceTimeMs);
	if (u instanceof UncertainTemporalInterval)
		return foldTemporal(acc, u, timeZone, referenceTimeMs);
	if (isDurationDropInstance(u)) {
		const span = coerceToDurationSpan(u);
		if (span) {
			const drop = u instanceof DurationDrop ? u : new DurationDrop(span, language);
			foldDuration(acc, { span, drop }, timeZone, referenceTimeMs);
		}
		return;
	}
	if (u instanceof TemporalDrop) return foldTemporal(acc, u, timeZone, referenceTimeMs);
	if (typeof u === 'number') {
		if (Number.isFinite(u)) foldNumber(acc, u, timeZone, referenceTimeMs);
		return;
	}
	if (typeof u === 'string') {
		const num = parseFiniteRangeNumber(u);
		if (num !== null) return foldNumber(acc, num, timeZone, referenceTimeMs);
		const temp = coerceToTemporalGroupDrop(u, timeZone, referenceTimeMs, false);
		if (temp !== null) foldTemporal(acc, temp, timeZone, referenceTimeMs);
	}
}

export function mergeReducerAccumulators(
	target: ReducerAccumulator,
	source: Readonly<ReducerAccumulator>,
): void {
	if (source.domain === 'unknown') return;
	if (target.domain === 'conflict' || source.domain === 'conflict') {
		target.domain = 'conflict';
		return;
	}
	if (target.domain !== 'unknown' && target.domain !== source.domain) {
		target.domain = 'conflict';
		return;
	}
	if (target.uncertain !== null || source.uncertain !== null) {
		mergeUncertainAccumulators(target, source, source.domain);
		return;
	}
	mergeCrispAccumulators(
		target,
		source,
		compareTemporalDropsForReducer,
		(a, b) => addOrSubtractDurationSpans(a, b, 1),
		compareDurationSpans,
	);
}

export type ReducerOutputValue =
	| number
	| TemporalDrop
	| DurationDrop
	| UncertainNumber
	| UncertainDuration
	| UncertainTemporalInterval
	| null;

export function finalizeReducerAccumulator(
	acc: Readonly<ReducerAccumulator>,
	kind: Exclude<ReducerKind, 'count'>,
): ReducerOutputValue {
	if (acc.domain === 'conflict') return null;
	if (acc.domain === 'unknown' || acc.valueCount === 0) return kind === 'sum' ? 0 : null;
	if (acc.uncertain) return finalizeUncertainAccumulator(acc, acc.uncertain, kind);
	if (acc.domain === 'number') {
		if (kind === 'sum') return acc.numSum === 0 ? 0 : acc.numSum;
		if (kind === 'avg') {
			const mean = acc.numSum / acc.valueCount;
			return mean === 0 ? 0 : mean;
		}
		return kind === 'min'
			? acc.numMin === 0
				? 0
				: acc.numMin
			: acc.numMax === 0
				? 0
				: acc.numMax;
	}
	if (acc.domain === 'duration') {
		if (kind === 'sum')
			return acc.durSum ? new DurationDrop(acc.durSum, acc.durLanguage) : null;
		if (kind === 'avg') {
			const mean = acc.durSum ? divideDurationByNumber(acc.durSum, acc.valueCount) : null;
			return mean ? new DurationDrop(mean, acc.durLanguage) : null;
		}
		return kind === 'min' ? acc.durMin : acc.durMax;
	}
	return kind === 'min' ? acc.tempMin : kind === 'max' ? acc.tempMax : null;
}
