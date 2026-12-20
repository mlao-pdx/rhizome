import {
	type DurationGrain,
	type DurationSpanValue,
	finerDurationGrain,
	MS_PER_DAY,
	toMeanDurationMs,
} from '../search/duration-algebra';
import { UNCERTAIN_SCENARIO_COUNT } from './beta-pert';
import { hashDerivedSeedString, SplitMix64 } from './qmc-shuffle';
import { UncertainDuration, UncertainNumber } from './uncertain-continuous-drops';
import { mergeUncertainLeafSources, type UncertainLeafSource } from './uncertain-provenance';

function broadcastNumber(val: number | UncertainNumber): {
	readonly samples: Float64Array | null;
	readonly scalar: number;
	readonly isPercent: boolean;
	readonly sources: readonly UncertainLeafSource[];
} {
	if (val instanceof UncertainNumber) {
		return {
			samples: val.samples,
			scalar: 0,
			isPercent: val.isPercent,
			sources: val.sources,
		};
	}
	return { samples: null, scalar: val, isPercent: false, sources: Object.freeze([]) };
}

export function addUncertainNumbers(
	lhs: number | UncertainNumber,
	rhs: number | UncertainNumber,
	sign: 1 | -1,
): UncertainNumber {
	const l = broadcastNumber(lhs);
	const r = broadcastNumber(rhs);
	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const lv = l.samples ? l.samples[i]! : l.scalar;
		const rv = r.samples ? r.samples[i]! : r.scalar;
		const v = lv + sign * rv;
		out[i] = v === 0 ? 0 : v;
	}
	return new UncertainNumber(out, {
		isPercent: l.isPercent && r.isPercent,
		sources: mergeUncertainLeafSources(l.sources, r.sources),
	});
}

export function multiplyUncertainNumbers(
	lhs: number | UncertainNumber,
	rhs: number | UncertainNumber,
): UncertainNumber {
	const l = broadcastNumber(lhs);
	const r = broadcastNumber(rhs);
	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const lv = l.samples ? l.samples[i]! : l.scalar;
		const rv = r.samples ? r.samples[i]! : r.scalar;
		const v = lv * rv;
		out[i] = v === 0 ? 0 : v;
	}
	return new UncertainNumber(out, {
		isPercent: (l.isPercent && !r.isPercent) || (!l.isPercent && r.isPercent),
		sources: mergeUncertainLeafSources(l.sources, r.sources),
	});
}

function divideSampleArraysWithResampling(
	lSamples: Float64Array | null,
	lScalar: number,
	rSamples: Float64Array | null,
	rScalar: number,
	seedSalt: string,
): Float64Array | null {
	if (!rSamples) {
		if (rScalar === 0 || !Number.isFinite(rScalar)) return null;
		const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const lv = lSamples ? lSamples[i]! : lScalar;
			const v = lv / rScalar;
			out[i] = v === 0 ? 0 : v;
		}
		return out;
	}

	let zeroCount = 0;
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		if (rSamples[i]! === 0 || !Number.isFinite(rSamples[i]!)) {
			zeroCount++;
		}
	}
	if (zeroCount === UNCERTAIN_SCENARIO_COUNT) {
		return null;
	}

	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	if (zeroCount === 0) {
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const lv = lSamples ? lSamples[i]! : lScalar;
			const v = lv / rSamples[i]!;
			out[i] = v === 0 ? 0 : v;
		}
		return out;
	}

	const validQuotients = new Float64Array(UNCERTAIN_SCENARIO_COUNT - zeroCount);
	let validIdx = 0;
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const rv = rSamples[i]!;
		if (rv !== 0 && Number.isFinite(rv)) {
			const lv = lSamples ? lSamples[i]! : lScalar;
			const q = lv / rv;
			const normQ = q === 0 ? 0 : q;
			out[i] = normQ;
			validQuotients[validIdx++] = normQ;
		}
	}

	const rng = new SplitMix64(hashDerivedSeedString(`div:${seedSalt}`));
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const rv = rSamples[i]!;
		if (rv === 0 || !Number.isFinite(rv)) {
			const pick = rng.nextInt(validQuotients.length);
			out[i] = validQuotients[pick]!;
		}
	}
	return out;
}

/**
 * Total-function `A / B` around zero (§3.4 item 3):
 * - Direct division when all `2,000` scenarios of `B` are non-zero.
 * - `null` (`VACUOUS`) when all `2,000` scenarios of `B` equal `0`.
 * - Deterministic resampling from `Q_valid` into `B[i] === 0` slots when `0 < zeroCount < 2,000`.
 */
function fallbackSampleSalt(samples: Float64Array | null, scalar: number): string {
	if (!samples) return `c:${String(scalar)}`;
	return `s:${String(samples[0]!)}:${String(samples[999]!)}:${String(samples[1999]!)}`;
}

export function divideUncertainNumbers(
	lhs: number | UncertainNumber,
	rhs: number | UncertainNumber,
	seedSalt = '',
): UncertainNumber | null {
	const l = broadcastNumber(lhs);
	const r = broadcastNumber(rhs);
	const mergedSources = mergeUncertainLeafSources(l.sources, r.sources);
	const salt =
		seedSalt ||
		mergedSources.map((s) => s.seedKey).join('|') ||
		`${fallbackSampleSalt(l.samples, l.scalar)}/${fallbackSampleSalt(r.samples, r.scalar)}`;
	const out = divideSampleArraysWithResampling(l.samples, l.scalar, r.samples, r.scalar, salt);
	if (!out) return null;
	return new UncertainNumber(out, {
		isPercent: l.isPercent && !r.isPercent,
		sources: mergedSources,
	});
}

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
