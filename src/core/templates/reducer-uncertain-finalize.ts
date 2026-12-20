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

	if (acc.valueCount > 0) {
		if (targetDomain === 'number') {
			sumVec.fill(acc.numSum);
			minVec.fill(acc.numMin);
			maxVec.fill(acc.numMax);
			isPercent = false;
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
			const g = acc.tempMin.grain;
			tempGrain = g === 'ms' || g === 'second' || g === 'minute' ? g : 'day';
		}
	}

	const u: UncertainAccumulatorVectors = {
		sumVec,
		minVec,
		maxVec,
		provenance: new BoundedProvenanceCollector(),
		isPercent,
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
		}
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			tu.sumVec[i] = tu.sumVec[i]! + su.sumVec[i]! * sFactor;
			const mn = su.minVec[i]! * sFactor;
			const mx = su.maxVec[i]! * sFactor;
			if (mn < tu.minVec[i]!) tu.minVec[i] = mn;
			if (mx > tu.maxVec[i]!) tu.maxVec[i] = mx;
		}
		return;
	}

	if (dom === 'number') {
		tu.isPercent = false;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			tu.sumVec[i] = tu.sumVec[i]! + source.numSum;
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
		if (kind === 'sum') {
			return new UncertainNumber(new Float64Array(u.sumVec), {
				isPercent: u.isPercent,
				sources,
			});
		}
		if (kind === 'avg') {
			const avg = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
				avg[i] = u.sumVec[i]! / acc.valueCount;
			}
			return new UncertainNumber(avg, { isPercent: u.isPercent, sources });
		}
		const src = kind === 'min' ? u.minVec : u.maxVec;
		return new UncertainNumber(new Float64Array(src), { isPercent: u.isPercent, sources });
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
		const nextSum = target.numSum + source.numSum;
		target.numSum = nextSum === 0 ? 0 : nextSum;
		if (source.numMin < target.numMin) target.numMin = source.numMin;
		if (source.numMax > target.numMax) target.numMax = source.numMax;
	} else if (target.domain === 'temporal') {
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
