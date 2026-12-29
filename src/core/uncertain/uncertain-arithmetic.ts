import { hashDerivedSeedString, SplitMix64 } from './qmc-shuffle';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import { UncertainNumber } from './uncertain-continuous-drops';
import { mergeUncertainLeafSources, type UncertainLeafSource } from './uncertain-provenance';

export function broadcastNumber(
	val: number | UncertainNumber,
	scalarIsPercent = false,
): {
	readonly samples: Float64Array | null;
	readonly scalar: number;
	readonly isPercent: boolean;
	readonly sources: readonly UncertainLeafSource[];
} {
	if (val instanceof UncertainNumber) {
		return { samples: val.samples, scalar: 0, isPercent: val.isPercent, sources: val.sources };
	}
	return { samples: null, scalar: val, isPercent: scalarIsPercent, sources: Object.freeze([]) };
}

export interface UncertainScalarPercentHints {
	readonly lhsIsPercent?: boolean;
	readonly rhsIsPercent?: boolean;
}

export function addUncertainNumbers(
	lhs: number | UncertainNumber,
	rhs: number | UncertainNumber,
	sign: 1 | -1,
	hints?: UncertainScalarPercentHints,
): UncertainNumber {
	const l = broadcastNumber(lhs, Boolean(hints?.lhsIsPercent));
	const r = broadcastNumber(rhs, Boolean(hints?.rhsIsPercent));
	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const lv = l.samples ? l.samples[i]! : l.scalar;
		const rv = r.samples ? r.samples[i]! : r.scalar;
		const v = lv + sign * rv;
		out[i] = v === 0 ? 0 : v;
	}
	const isUnitWholeScalar = (b: {
		readonly samples: Float64Array | null;
		readonly scalar: number;
	}) => b.samples === null && (b.scalar === 0 || Math.abs(b.scalar) === 1);
	const keepPercent =
		(l.isPercent && (r.isPercent || isUnitWholeScalar(r))) ||
		(r.isPercent && isUnitWholeScalar(l));
	return new UncertainNumber(out, {
		isPercent: keepPercent,
		sources: mergeUncertainLeafSources(l.sources, r.sources),
	});
}

export function multiplyUncertainNumbers(
	lhs: number | UncertainNumber,
	rhs: number | UncertainNumber,
	hints?: UncertainScalarPercentHints,
): UncertainNumber {
	const l = broadcastNumber(lhs, Boolean(hints?.lhsIsPercent));
	const r = broadcastNumber(rhs, Boolean(hints?.rhsIsPercent));
	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const lv = l.samples ? l.samples[i]! : l.scalar;
		const rv = r.samples ? r.samples[i]! : r.scalar;
		const v = lv * rv;
		out[i] = v === 0 ? 0 : v;
	}
	return new UncertainNumber(out, {
		isPercent: l.isPercent && r.isPercent,
		sources: mergeUncertainLeafSources(l.sources, r.sources),
	});
}

export function divideSampleArraysWithResampling(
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
			const q = lv / rScalar;
			out[i] = q === 0 ? 0 : q;
		}
		return out;
	}

	let validCount = 0;
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const rv = rSamples[i]!;
		if (rv !== 0 && Number.isFinite(rv)) validCount++;
	}
	if (validCount === 0) return null;

	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	if (validCount === UNCERTAIN_SCENARIO_COUNT) {
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const lv = lSamples ? lSamples[i]! : lScalar;
			const q = lv / rSamples[i]!;
			out[i] = q === 0 ? 0 : q;
		}
		return out;
	}

	const validQuotients = new Float64Array(validCount);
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
 * - Direct division when all `UNCERTAIN_SCENARIO_COUNT` scenarios of `B` are non-zero.
 * - `null` (`VACUOUS`) when all `UNCERTAIN_SCENARIO_COUNT` scenarios of `B` equal `0`.
 * - Deterministic resampling from `Q_valid` into `B[i] === 0` slots when `0 < zeroCount < UNCERTAIN_SCENARIO_COUNT`.
 */
export function fallbackSampleSalt(samples: Float64Array | null, scalar: number): string {
	if (!samples || samples.length === 0) return `c:${String(scalar)}`;
	const midIdx = Math.max(0, (samples.length >>> 1) - 1);
	const lastIdx = samples.length - 1;
	return `s:${String(samples[0]!)}:${String(samples[midIdx]!)}:${String(samples[lastIdx]!)}`;
}

export function divideUncertainNumbers(
	lhs: number | UncertainNumber,
	rhs: number | UncertainNumber,
	seedSalt = '',
	hints?: UncertainScalarPercentHints,
): UncertainNumber | null {
	const l = broadcastNumber(lhs, Boolean(hints?.lhsIsPercent));
	const r = broadcastNumber(rhs, Boolean(hints?.rhsIsPercent));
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

export {
	addUncertainDurations,
	divideUncertainDurationByNumber,
	divideUncertainDurations,
	multiplyUncertainDuration,
} from './uncertain-duration-arithmetic';
