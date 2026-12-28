import {
	type DurationGrain,
	type DurationSpanValue,
	finerDurationGrain,
	MS_PER_DAY,
	toMeanDurationMs,
} from '@core/search';
import {
	BoundedProvenanceCollector,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainDuration,
	UncertainNumber,
	type UncertainTemporalGrain,
	UncertainTemporalInterval,
} from '@core/uncertain';
import type { DurationDrop } from './duration-drop';
import {
	buildTemporalDropFromStartVector,
	combineQuantumPrecisions,
	finerTempGrain,
	foldUncertainDurationSample,
	foldUncertainTemporalSample,
	upgradeDurationVectorsToMs,
} from './reducer-uncertain';
import type { ReducerAccumulator, ReducerKind, UncertainAccumulatorVectors } from './reducer-utils';
import type { TemporalDrop } from './temporal-drop';

export function ensureUncertainVectors(
	acc: ReducerAccumulator,
	targetDomain: 'number' | 'duration' | 'temporal',
	timeZone: string,
	referenceTimeMs: number,
): UncertainAccumulatorVectors {
	if (acc.uncertain) return acc.uncertain;
	const sumVec = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const minVec = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const maxVec = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	minVec.fill(Number.POSITIVE_INFINITY);
	maxVec.fill(Number.NEGATIVE_INFINITY);
	let durGrain: 'day' | 'ms' = 'day';
	let durDisplayGrain: DurationGrain = 'day';
	let tempGrain: UncertainTemporalGrain = 'day';
	let isPercent = true;
	let quantumPrecision: number | null = Number.NEGATIVE_INFINITY;

	if (acc.valueCount > 0) {
		if (targetDomain === 'number') {
			sumVec.fill(acc.numSum);
			minVec.fill(acc.numMin);
			maxVec.fill(acc.numMax);
			isPercent = false;
			quantumPrecision = acc.numCrispQuantum;
		} else if (targetDomain === 'duration' && acc.durSum && acc.durMin && acc.durMax) {
			durGrain = acc.durSum.grain === 'day' ? 'day' : 'ms';
			durDisplayGrain = acc.durSum.grain;
			const toS = (sp: DurationSpanValue) => {
				const ms = toMeanDurationMs(sp);
				return durGrain === 'day' ? ms / MS_PER_DAY : ms;
			};
			sumVec.fill(toS(acc.durSum));
			minVec.fill(toS(acc.durMin.span));
			maxVec.fill(toS(acc.durMax.span));
		} else if (targetDomain === 'temporal' && acc.tempMin && acc.tempMax) {
			minVec.fill(acc.tempMin.start);
			maxVec.fill(acc.tempMax.start);
			tempGrain = acc.tempCrispGrain;
			timeZone = acc.tempMin.timeZone;
			referenceTimeMs = acc.tempMin.referenceTimeMs;
		}
	}

	const u: UncertainAccumulatorVectors = {
		sumVec,
		minVec,
		maxVec,
		provenance: new BoundedProvenanceCollector(),
		isPercent,
		quantumPrecision,
		numberFormat: undefined,
		durGrain,
		durDisplayGrain,
		tempGrain,
		timeZone,
		referenceTimeMs,
	};
	acc.uncertain = u;
	return u;
}

export function mergeUncertainAccumulators(
	target: ReducerAccumulator,
	source: Readonly<ReducerAccumulator>,
	dom: 'number' | 'duration' | 'temporal',
): void {
	const tz = target.uncertain?.timeZone ?? source.uncertain?.timeZone ?? 'UTC';
	const refMs = target.uncertain?.referenceTimeMs ?? source.uncertain?.referenceTimeMs ?? 0;
	const tu = ensureUncertainVectors(target, dom, tz, refMs);
	if (target.domain === 'unknown') target.durLanguage = source.durLanguage;
	target.domain = dom;
	target.valueCount += source.valueCount;

	if (source.uncertain) {
		const su = source.uncertain;
		tu.provenance.addAll(su.provenance.finish());
		tu.isPercent = tu.isPercent && su.isPercent;
		tu.quantumPrecision = combineQuantumPrecisions(tu.quantumPrecision, su.quantumPrecision);
		if (tu.numberFormat === undefined) {
			tu.numberFormat = su.numberFormat;
		} else if (
			tu.numberFormat !== null &&
			su.numberFormat !== undefined &&
			(su.numberFormat === null ||
				tu.numberFormat.filterSuffix !== su.numberFormat.filterSuffix)
		) {
			tu.numberFormat = null;
		}
		let sFactor = 1;
		if (dom === 'duration') {
			if (tu.durGrain === 'day' && su.durGrain === 'ms') {
				upgradeDurationVectorsToMs(tu.sumVec, tu.minVec, tu.maxVec);
				tu.durGrain = 'ms';
			} else if (tu.durGrain === 'ms' && su.durGrain === 'day') {
				sFactor = MS_PER_DAY;
			}
			tu.durDisplayGrain =
				tu.durGrain === 'day'
					? 'day'
					: finerDurationGrain(tu.durDisplayGrain, su.durDisplayGrain);
		} else if (dom === 'temporal') {
			tu.tempGrain = finerTempGrain(tu.tempGrain, su.tempGrain);
		}
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const nextSum = tu.sumVec[i]! + su.sumVec[i]! * sFactor;
			tu.sumVec[i] = nextSum === 0 ? 0 : nextSum;
			const mn = su.minVec[i]! * sFactor;
			const mx = su.maxVec[i]! * sFactor;
			if (mn < tu.minVec[i]!) tu.minVec[i] = mn === 0 ? 0 : mn;
			if (mx > tu.maxVec[i]!) tu.maxVec[i] = mx === 0 ? 0 : mx;
		}
		return;
	}

	if (dom === 'number') {
		tu.isPercent = false;
		tu.quantumPrecision = combineQuantumPrecisions(tu.quantumPrecision, source.numCrispQuantum);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const nextSum = tu.sumVec[i]! + source.numSum;
			tu.sumVec[i] = nextSum === 0 ? 0 : nextSum;
			if (source.numMin < tu.minVec[i]!) tu.minVec[i] = source.numMin;
			if (source.numMax > tu.maxVec[i]!) tu.maxVec[i] = source.numMax;
		}
	} else if (dom === 'duration' && source.durSum && source.durMin && source.durMax) {
		const next = foldUncertainDurationSample(
			tu.sumVec,
			tu.minVec,
			tu.maxVec,
			tu.durGrain,
			tu.durDisplayGrain,
			tu.provenance,
			source.durSum,
		);
		tu.durGrain = next.grain;
		tu.durDisplayGrain = next.displayGrain;
	} else if (dom === 'temporal' && source.tempMin && source.tempMax) {
		tu.tempGrain = finerTempGrain(tu.tempGrain, source.tempCrispGrain);
		tu.tempGrain = foldUncertainTemporalSample(
			tu.minVec,
			tu.maxVec,
			tu.tempGrain,
			tu.provenance,
			source.tempMin,
		);
		tu.tempGrain = foldUncertainTemporalSample(
			tu.minVec,
			tu.maxVec,
			tu.tempGrain,
			tu.provenance,
			source.tempMax,
		);
	}
}

export function finalizeUncertainAccumulator(
	acc: Readonly<ReducerAccumulator>,
	u: UncertainAccumulatorVectors,
	kind: Exclude<ReducerKind, 'count'>,
):
	| number
	| TemporalDrop
	| DurationDrop
	| UncertainNumber
	| UncertainDuration
	| UncertainTemporalInterval
	| null {
	const sources = u.provenance.finish();
	if (acc.domain === 'number') {
		const qPrec =
			u.quantumPrecision === null || u.quantumPrecision === Number.NEGATIVE_INFINITY
				? null
				: u.quantumPrecision;
		const numFmt = u.numberFormat ?? null;
		if (kind === 'sum') {
			return new UncertainNumber(new Float64Array(u.sumVec), {
				isPercent: u.isPercent,
				quantumPrecision: qPrec,
				numberFormat: numFmt,
				sources,
			});
		}
		if (kind === 'avg') {
			const avg = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
				avg[i] = u.sumVec[i]! / acc.valueCount;
			}
			return new UncertainNumber(avg, {
				isPercent: u.isPercent,
				numberFormat: numFmt,
				sources,
			});
		}
		const src = kind === 'min' ? u.minVec : u.maxVec;
		return new UncertainNumber(new Float64Array(src), {
			isPercent: u.isPercent,
			quantumPrecision: qPrec,
			numberFormat: numFmt,
			sources,
		});
	}
	if (acc.domain === 'duration') {
		if (kind === 'sum') {
			return new UncertainDuration(new Float64Array(u.sumVec), u.durGrain, {
				displayGrain: u.durDisplayGrain,
				language: acc.durLanguage,
				sources,
			});
		}
		if (kind === 'avg') {
			const avg = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			let allInt = u.durGrain === 'day';
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
				const v = u.sumVec[i]! / acc.valueCount;
				avg[i] = v;
				if (allInt && !Number.isInteger(v)) allInt = false;
			}
			if (u.durGrain === 'day' && !allInt) {
				for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) avg[i] = avg[i]! * MS_PER_DAY;
				return new UncertainDuration(avg, 'ms', {
					displayGrain: 'minute',
					language: acc.durLanguage,
					sources,
				});
			}
			return new UncertainDuration(avg, u.durGrain, {
				displayGrain: u.durDisplayGrain,
				language: acc.durLanguage,
				sources,
			});
		}
		const src = kind === 'min' ? u.minVec : u.maxVec;
		return new UncertainDuration(new Float64Array(src), u.durGrain, {
			displayGrain: u.durDisplayGrain,
			language: acc.durLanguage,
			sources,
		});
	}
	if (kind === 'min' || kind === 'max') {
		return buildTemporalDropFromStartVector(
			kind === 'min' ? u.minVec : u.maxVec,
			u.tempGrain,
			u.timeZone,
			u.referenceTimeMs,
			acc.durLanguage,
			sources,
		);
	}
	return null;
}

export function mergeCrispAccumulators(
	target: ReducerAccumulator,
	source: Readonly<ReducerAccumulator>,
	compareTemporal: (a: TemporalDrop, b: TemporalDrop) => number,
	addDurations: (a: DurationSpanValue, b: DurationSpanValue) => DurationSpanValue | null,
	compareDurations: (a: DurationSpanValue, op: '<' | '>', b: DurationSpanValue) => boolean | null,
): void {
	if (target.domain === 'unknown') {
		Object.assign(target, source);
		return;
	}
	target.valueCount += source.valueCount;
	if (target.domain === 'number') {
		target.numCrispQuantum = combineQuantumPrecisions(
			target.numCrispQuantum,
			source.numCrispQuantum,
		);
		const nextSum = target.numSum + source.numSum;
		target.numSum = nextSum === 0 ? 0 : nextSum;
		if (source.numMin < target.numMin) target.numMin = source.numMin;
		if (source.numMax > target.numMax) target.numMax = source.numMax;
	} else if (target.domain === 'temporal') {
		target.tempCrispGrain = finerTempGrain(target.tempCrispGrain, source.tempCrispGrain);
		if (
			source.tempMin &&
			(!target.tempMin || compareTemporal(source.tempMin, target.tempMin) < 0)
		) {
			target.tempMin = source.tempMin;
		}
		if (
			source.tempMax &&
			(!target.tempMax || compareTemporal(source.tempMax, target.tempMax) > 0)
		) {
			target.tempMax = source.tempMax;
		}
	} else {
		if (source.durSum) {
			const next = target.durSum ? addDurations(target.durSum, source.durSum) : source.durSum;
			if (!next) {
				target.domain = 'conflict';
				return;
			}
			target.durSum = next;
		}
		if (
			source.durMin &&
			(!target.durMin ||
				compareDurations(source.durMin.span, '<', target.durMin.span) === true)
		) {
			target.durMin = source.durMin;
		}
		if (
			source.durMax &&
			(!target.durMax ||
				compareDurations(source.durMax.span, '>', target.durMax.span) === true)
		) {
			target.durMax = source.durMax;
		}
	}
}
