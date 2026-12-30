import {
	type DurationGrain,
	type DurationSpanValue,
	finerDurationGrain,
	MS_PER_DAY,
	MS_PER_MINUTE,
	MS_PER_SECOND,
	toMeanDurationMs,
} from '@core/search';
import {
	applyDecimalRound,
	BoundedProvenanceCollector,
	snapTemporalInstantToInterval,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	type UncertainNumberFormatDescriptor,
	UncertainNumericInterval,
	type UncertainTemporalGrain,
	UncertainTemporalInterval,
} from '@core/uncertain';
import type { TemporalDrop } from './temporal-drop';

export function finerTempGrain(
	a: UncertainTemporalGrain,
	b: UncertainTemporalGrain,
): UncertainTemporalGrain {
	const rank: Record<UncertainTemporalGrain, number> = { day: 0, minute: 1, second: 2, ms: 3 };
	return rank[a] >= rank[b] ? a : b;
}

/**
 * Infers the coarsest decimal rounding quantum (`10^-q`, for `q` in `[-9..9]`) that represents `val`
 * cleanly within floating-point tolerance (`1e-12`), or `null` when `val` has finer/inexact precision.
 */
export function inferCrispQuantumPrecision(val: number): number | null {
	if (!Number.isFinite(val)) return null;
	if (val === 0) return -9;
	for (let q = -9; q <= 9; q++) {
		if (Math.abs(applyDecimalRound(val, q) - val) <= 1e-12) {
			return q;
		}
	}
	return null;
}

export function combineQuantumPrecisions(a: number | null, b: number | null): number | null {
	if (a === Number.NEGATIVE_INFINITY) return b;
	if (b === Number.NEGATIVE_INFINITY) return a;
	if (a === null || b === null) return null;
	return Math.max(a, b);
}

export function mergeFoldedNumericMeta(
	target: {
		quantumPrecision: number | null;
		numberFormat: UncertainNumberFormatDescriptor | null | undefined;
	},
	val: number | UncertainNumber,
): void {
	if (val instanceof UncertainNumber) {
		target.quantumPrecision = combineQuantumPrecisions(
			target.quantumPrecision,
			val.quantumPrecision,
		);
		if (target.numberFormat === undefined) {
			target.numberFormat = val.numberFormat;
		} else if (
			target.numberFormat !== null &&
			(val.numberFormat === null ||
				target.numberFormat.filterSuffix !== val.numberFormat.filterSuffix)
		) {
			target.numberFormat = null;
		}
		return;
	}
	target.quantumPrecision = combineQuantumPrecisions(
		target.quantumPrecision,
		inferCrispQuantumPrecision(val),
	);
}

export function foldUncertainNumberSample(
	sumVec: Float64Array,
	minVec: Float64Array,
	maxVec: Float64Array,
	provenance: BoundedProvenanceCollector,
	val: number | UncertainNumber,
): boolean {
	if (val instanceof UncertainNumber) {
		provenance.addAll(val.sources);
		const s = val.samples;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const raw = s[i]!;
			const x = raw === 0 ? 0 : raw;
			const nextSum = sumVec[i]! + x;
			sumVec[i] = nextSum === 0 ? 0 : nextSum;
			if (x < minVec[i]!) minVec[i] = x;
			if (x > maxVec[i]!) maxVec[i] = x;
		}
		return val.isPercent;
	}
	const normVal = val === 0 ? 0 : val;
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const nextSum = sumVec[i]! + normVal;
		sumVec[i] = nextSum === 0 ? 0 : nextSum;
		if (normVal < minVec[i]!) minVec[i] = normVal;
		if (normVal > maxVec[i]!) maxVec[i] = normVal;
	}
	return false;
}

export function upgradeDurationVectorsToMs(
	sumVec: Float64Array,
	minVec: Float64Array,
	maxVec: Float64Array,
): void {
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		sumVec[i] = sumVec[i]! * MS_PER_DAY;
		if (Number.isFinite(minVec[i]!)) minVec[i] = minVec[i]! * MS_PER_DAY;
		if (Number.isFinite(maxVec[i]!)) maxVec[i] = maxVec[i]! * MS_PER_DAY;
	}
}

export function foldUncertainDurationSample(
	sumVec: Float64Array,
	minVec: Float64Array,
	maxVec: Float64Array,
	currentGrain: 'day' | 'ms',
	currentDisp: DurationGrain,
	provenance: BoundedProvenanceCollector,
	val: DurationSpanValue | UncertainDuration,
): { readonly grain: 'day' | 'ms'; readonly displayGrain: DurationGrain } {
	let grain = currentGrain;
	let disp = currentDisp;
	const incomingMs = val instanceof UncertainDuration ? val.grain === 'ms' : val.grain !== 'day';
	if (grain === 'day' && incomingMs) {
		upgradeDurationVectorsToMs(sumVec, minVec, maxVec);
		grain = 'ms';
	}
	const inDisp: DurationGrain = val instanceof UncertainDuration ? val.displayGrain : val.grain;
	disp = grain === 'day' ? 'day' : finerDurationGrain(disp, inDisp);

	if (val instanceof UncertainDuration) {
		provenance.addAll(val.sources);
		const factor = val.grain === 'day' && grain === 'ms' ? MS_PER_DAY : 1;
		const s = val.samples;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const raw = s[i]! * factor;
			const x = raw === 0 ? 0 : raw;
			const nextSum = sumVec[i]! + x;
			sumVec[i] = nextSum === 0 ? 0 : nextSum;
			if (x < minVec[i]!) minVec[i] = x;
			if (x > maxVec[i]!) maxVec[i] = x;
		}
	} else {
		const ms = toMeanDurationMs(val);
		const rawX =
			grain === 'day' && val.months === 0 && val.grain === 'day'
				? val.days
				: grain === 'day'
					? ms / MS_PER_DAY
					: ms;
		const x = rawX === 0 ? 0 : rawX;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const nextSum = sumVec[i]! + x;
			sumVec[i] = nextSum === 0 ? 0 : nextSum;
			if (x < minVec[i]!) minVec[i] = x;
			if (x > maxVec[i]!) maxVec[i] = x;
		}
	}
	return { grain, displayGrain: disp };
}

export function foldUncertainTemporalSample(
	minStart: Float64Array,
	maxStart: Float64Array,
	currentGrain: UncertainTemporalGrain,
	provenance: BoundedProvenanceCollector,
	val: TemporalDrop | UncertainTemporalInterval,
): UncertainTemporalGrain {
	if (val instanceof UncertainTemporalInterval) {
		provenance.addAll(val.sources);
		const nextG = finerTempGrain(currentGrain, val.grain);
		const s = val.startMs;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const x = s[i]!;
			if (x < minStart[i]!) minStart[i] = x;
			if (x > maxStart[i]!) maxStart[i] = x;
		}
		return nextG;
	}
	const g: UncertainTemporalGrain =
		val.grain === 'ms' || val.grain === 'second' || val.grain === 'minute' ? val.grain : 'day';
	const nextG = finerTempGrain(currentGrain, g);
	const x = val.start;
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		if (x < minStart[i]!) minStart[i] = x;
		if (x > maxStart[i]!) maxStart[i] = x;
	}
	return nextG;
}

export function buildTemporalDropFromStartVector(
	startVec: Float64Array,
	grain: UncertainTemporalGrain,
	timeZone: string,
	referenceTimeMs: number,
	language: string,
	sources: ReturnType<BoundedProvenanceCollector['finish']>,
): UncertainTemporalInterval {
	const starts = new Float64Array(startVec);
	const ends = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	if (grain === 'day') {
		const daySnapMemo = new Map<number, { readonly start: number; readonly end: number }>();
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const key = Math.round(starts[i]!);
			let snapped = daySnapMemo.get(key);
			if (!snapped) {
				const interval = snapTemporalInstantToInterval(key, 'day', timeZone);
				snapped = { start: interval.start, end: interval.end };
				daySnapMemo.set(key, snapped);
			}
			starts[i] = snapped.start;
			ends[i] = snapped.end;
		}
	} else {
		const width = grain === 'ms' ? 1 : grain === 'second' ? MS_PER_SECOND : MS_PER_MINUTE;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			ends[i] = starts[i]! + width;
		}
	}
	return new UncertainTemporalInterval({
		startMs: starts,
		endMs: ends,
		grain,
		timeZone,
		referenceTimeMs,
		language,
		sources,
	});
}

export function isDisallowedUncertainReducerInput(u: unknown): boolean {
	return u instanceof UncertainBoolean || u instanceof UncertainNumericInterval;
}
