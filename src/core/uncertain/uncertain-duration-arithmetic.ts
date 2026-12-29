import {
	type DurationGrain,
	type DurationSpanValue,
	finerDurationGrain,
	MS_PER_DAY,
	toMeanDurationMs,
} from '../search/duration-algebra';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import {
	broadcastNumber,
	divideSampleArraysWithResampling,
	fallbackSampleSalt,
} from './uncertain-arithmetic';
import { UncertainDuration, UncertainNumber } from './uncertain-continuous-drops';
import { mergeUncertainLeafSources } from './uncertain-provenance';

function durationSpanToScalar(span: DurationSpanValue, targetGrain: 'day' | 'ms'): number {
	if (targetGrain === 'day' && span.months === 0 && span.grain === 'day') {
		return span.days;
	}
	const ms = toMeanDurationMs(span);
	return targetGrain === 'day' ? ms / MS_PER_DAY : ms;
}

export function addUncertainDurations(
	lhs: DurationSpanValue | UncertainDuration,
	rhs: DurationSpanValue | UncertainDuration,
	sign: 1 | -1,
	language = 'en',
): UncertainDuration {
	const lIsUnc = lhs instanceof UncertainDuration;
	const rIsUnc = rhs instanceof UncertainDuration;
	const anyMs =
		(lIsUnc ? lhs.grain === 'ms' : lhs.grain !== 'day') ||
		(rIsUnc ? rhs.grain === 'ms' : rhs.grain !== 'day');
	const grain: 'day' | 'ms' = anyMs ? 'ms' : 'day';
	const lDisp: DurationGrain = lIsUnc ? lhs.displayGrain : lhs.grain;
	const rDisp: DurationGrain = rIsUnc ? rhs.displayGrain : rhs.grain;
	const displayGrain: DurationGrain = grain === 'day' ? 'day' : finerDurationGrain(lDisp, rDisp);

	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const lScalar = lIsUnc ? 0 : durationSpanToScalar(lhs, grain);
	const rScalar = rIsUnc ? 0 : durationSpanToScalar(rhs, grain);
	const lFactor = lIsUnc && lhs.grain === 'day' && grain === 'ms' ? MS_PER_DAY : 1;
	const rFactor = rIsUnc && rhs.grain === 'day' && grain === 'ms' ? MS_PER_DAY : 1;

	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const lv = lIsUnc ? lhs.samples[i]! * lFactor : lScalar;
		const rv = rIsUnc ? rhs.samples[i]! * rFactor : rScalar;
		const v = lv + sign * rv;
		out[i] = v === 0 ? 0 : v;
	}
	return new UncertainDuration(out, grain, {
		displayGrain,
		language: lIsUnc ? lhs.language : rIsUnc ? rhs.language : language,
		sources: mergeUncertainLeafSources(
			lIsUnc ? lhs.sources : Object.freeze([]),
			rIsUnc ? rhs.sources : Object.freeze([]),
		),
	});
}

export function multiplyUncertainDuration(
	dur: DurationSpanValue | UncertainDuration,
	factor: number | UncertainNumber,
	language = 'en',
): UncertainDuration {
	const dIsUnc = dur instanceof UncertainDuration;
	const f = broadcastNumber(factor);
	const baseGrain: 'day' | 'ms' = dIsUnc ? dur.grain : dur.grain === 'day' ? 'day' : 'ms';
	const dScalar = dIsUnc ? 0 : durationSpanToScalar(dur, baseGrain);

	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	let allIntDays = baseGrain === 'day';
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const dv = dIsUnc ? dur.samples[i]! : dScalar;
		const fv = f.samples ? f.samples[i]! : f.scalar;
		const prod = dv * fv;
		out[i] = prod === 0 ? 0 : prod;
		if (allIntDays && !Number.isInteger(prod)) {
			allIntDays = false;
		}
	}
	if (baseGrain === 'day' && !allIntDays) {
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			out[i] = out[i]! * MS_PER_DAY;
		}
		return new UncertainDuration(out, 'ms', {
			displayGrain: 'minute',
			language: dIsUnc ? dur.language : language,
			sources: mergeUncertainLeafSources(dIsUnc ? dur.sources : Object.freeze([]), f.sources),
		});
	}
	return new UncertainDuration(out, baseGrain, {
		displayGrain: dIsUnc ? dur.displayGrain : dur.grain,
		language: dIsUnc ? dur.language : language,
		sources: mergeUncertainLeafSources(dIsUnc ? dur.sources : Object.freeze([]), f.sources),
	});
}

export function divideUncertainDurationByNumber(
	dur: DurationSpanValue | UncertainDuration,
	divisor: number | UncertainNumber,
	language = 'en',
	seedSalt = '',
): UncertainDuration | null {
	const dIsUnc = dur instanceof UncertainDuration;
	const r = broadcastNumber(divisor);
	const baseGrain: 'day' | 'ms' = dIsUnc ? dur.grain : dur.grain === 'day' ? 'day' : 'ms';
	const dScalar = dIsUnc ? 0 : durationSpanToScalar(dur, baseGrain);
	const mergedSources = mergeUncertainLeafSources(
		dIsUnc ? dur.sources : Object.freeze([]),
		r.sources,
	);
	const salt =
		seedSalt ||
		mergedSources.map((s) => s.seedKey).join('|') ||
		`${fallbackSampleSalt(dIsUnc ? dur.samples : null, dScalar)}/${fallbackSampleSalt(r.samples, r.scalar)}`;
	const out = divideSampleArraysWithResampling(
		dIsUnc ? dur.samples : null,
		dScalar,
		r.samples,
		r.scalar,
		salt,
	);
	if (!out) return null;

	let allIntDays = baseGrain === 'day';
	if (allIntDays) {
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			if (!Number.isInteger(out[i]!)) {
				allIntDays = false;
				break;
			}
		}
	}
	if (baseGrain === 'day' && !allIntDays) {
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			out[i] = out[i]! * MS_PER_DAY;
		}
		return new UncertainDuration(out, 'ms', {
			displayGrain: 'minute',
			language: dIsUnc ? dur.language : language,
			sources: mergedSources,
		});
	}
	return new UncertainDuration(out, baseGrain, {
		displayGrain: dIsUnc ? dur.displayGrain : dur.grain,
		language: dIsUnc ? dur.language : language,
		sources: mergedSources,
	});
}

export function divideUncertainDurations(
	lhs: DurationSpanValue | UncertainDuration,
	rhs: DurationSpanValue | UncertainDuration,
	seedSalt = '',
): UncertainNumber | null {
	const lIsUnc = lhs instanceof UncertainDuration;
	const rIsUnc = rhs instanceof UncertainDuration;
	const anyMs =
		(lIsUnc ? lhs.grain === 'ms' : lhs.grain !== 'day') ||
		(rIsUnc ? rhs.grain === 'ms' : rhs.grain !== 'day');
	const grain: 'day' | 'ms' = anyMs ? 'ms' : 'day';
	const lFactor = lIsUnc && lhs.grain === 'day' && grain === 'ms' ? MS_PER_DAY : 1;
	const rFactor = rIsUnc && rhs.grain === 'day' && grain === 'ms' ? MS_PER_DAY : 1;

	let lSamples: Float64Array | null = null;
	if (lIsUnc) {
		if (lFactor === 1) lSamples = lhs.samples;
		else {
			lSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++)
				lSamples[i] = lhs.samples[i]! * lFactor;
		}
	}
	let rSamples: Float64Array | null = null;
	if (rIsUnc) {
		if (rFactor === 1) rSamples = rhs.samples;
		else {
			rSamples = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++)
				rSamples[i] = rhs.samples[i]! * rFactor;
		}
	}
	const lScalar = lIsUnc ? 0 : durationSpanToScalar(lhs, grain);
	const rScalar = rIsUnc ? 0 : durationSpanToScalar(rhs, grain);
	const mergedSources = mergeUncertainLeafSources(
		lIsUnc ? lhs.sources : Object.freeze([]),
		rIsUnc ? rhs.sources : Object.freeze([]),
	);
	const salt =
		seedSalt ||
		mergedSources.map((s) => s.seedKey).join('|') ||
		`${fallbackSampleSalt(lSamples, lScalar)}/${fallbackSampleSalt(rSamples, rScalar)}`;
	const out = divideSampleArraysWithResampling(lSamples, lScalar, rSamples, rScalar, salt);
	return out ? new UncertainNumber(out, { sources: mergedSources }) : null;
}
