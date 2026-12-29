import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';

const LN_BETA_TINY = 1e-30;
const LENTZ_EPS = 1e-14;
const LENTZ_MAX_ITER = 200;
const INV_BETA_EPS = 1e-13;
const PERT_MODE_EPS = 1e-6;
const PERT_BISECTION_STEPS = 40;

const LANCZOS_COEFFS = Object.freeze([
	676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406,
	12.507343278686905, -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7,
]);

/** Lanczos approximation of `ln(Gamma(z))` for `z > 0` accurate to `< 1e-15`. */
export function lnGamma(z: number): number {
	if (z < 0.5) {
		return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z);
	}
	const zm1 = z - 1;
	let x = 0.9999999999998099;
	for (let i = 0; i < LANCZOS_COEFFS.length; i++) {
		x += LANCZOS_COEFFS[i]! / (zm1 + i + 1);
	}
	const t = zm1 + 7.5;
	return 0.5 * Math.log(2 * Math.PI) + (zm1 + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Log Beta function `ln B(a, b) = ln Gamma(a) + ln Gamma(b) - ln Gamma(a + b)`. */
export function lnBeta(a: number, b: number): number {
	return lnGamma(a) + lnGamma(b) - lnGamma(a + b);
}

function betaContinuedFraction(x: number, a: number, b: number): number {
	const qab = a + b;
	const qap = a + 1;
	const qam = a - 1;
	let c = 1;
	let d = 1 - (qab * x) / qap;
	if (Math.abs(d) < LN_BETA_TINY) d = LN_BETA_TINY;
	d = 1 / d;
	let h = d;

	for (let m = 1; m <= LENTZ_MAX_ITER; m++) {
		const m2 = 2 * m;
		let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
		d = 1 + aa * d;
		if (Math.abs(d) < LN_BETA_TINY) d = LN_BETA_TINY;
		c = 1 + aa / c;
		if (Math.abs(c) < LN_BETA_TINY) c = LN_BETA_TINY;
		d = 1 / d;
		h *= d * c;

		aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
		d = 1 + aa * d;
		if (Math.abs(d) < LN_BETA_TINY) d = LN_BETA_TINY;
		c = 1 + aa / c;
		if (Math.abs(c) < LN_BETA_TINY) c = LN_BETA_TINY;
		d = 1 / d;
		const del = d * c;
		h *= del;
		if (Math.abs(del - 1) < LENTZ_EPS) {
			break;
		}
	}
	return h;
}

/**
 * Regularized Incomplete Beta function `I_x(a, b)` via Lentz's modified continued fraction,
 * accurate to `< 1e-12` across `a, b > 0` and `x in [0, 1]`.
 */
export function regularizedIncompleteBeta(x: number, a: number, b: number): number {
	if (x <= 0) return 0;
	if (x >= 1) return 1;
	if (a === 1 && b === 1) return x;

	const logBt = a * Math.log(x) + b * Math.log(1 - x) - lnBeta(a, b);
	const bt = logBt < -700 ? 0 : Math.exp(logBt);
	const symmetryPivot = (a + 1) / (a + b + 2);

	if (x < symmetryPivot) {
		return (bt * betaContinuedFraction(x, a, b)) / a;
	}
	return 1 - (bt * betaContinuedFraction(1 - x, b, a)) / b;
}

/**
 * Safeguarded Newton–bisection inverse `I_p^{-1}(a, b)` solving `I_x(a, b) = p` for `p in [0, 1]`.
 */
export function inverseRegularizedIncompleteBeta(
	p: number,
	a: number,
	b: number,
	lnBetaAB = lnBeta(a, b),
): number {
	if (p <= 0) return 0;
	if (p >= 1) return 1;
	if (a === 1 && b === 1) return p;

	let lo = 0;
	let hi = 1;
	let x = a / (a + b);
	if (x <= 1e-12) x = 1e-12;
	if (x >= 1 - 1e-12) x = 1 - 1e-12;

	const a1 = a - 1;
	const b1 = b - 1;

	for (let iter = 0; iter < 64; iter++) {
		const cdf = regularizedIncompleteBeta(x, a, b);
		const err = cdf - p;
		if (Math.abs(err) <= INV_BETA_EPS) {
			return x;
		}
		if (err < 0) {
			lo = x;
		} else {
			hi = x;
		}
		if (hi - lo <= INV_BETA_EPS) {
			return 0.5 * (lo + hi);
		}
		const logPdf = a1 * Math.log(x) + b1 * Math.log(1 - x) - lnBetaAB;
		const pdf = logPdf < -700 ? 0 : Math.exp(logPdf);
		if (pdf <= 0) {
			x = 0.5 * (lo + hi);
			continue;
		}
		const candidate = x - err / pdf;
		if (candidate <= lo || candidate >= hi) {
			x = 0.5 * (lo + hi);
		} else {
			x = candidate;
		}
	}
	return 0.5 * (lo + hi);
}

export interface CalibratedRangeParams {
	readonly trueLow: number;
	readonly trueHigh: number;
	readonly v: number;
	readonly w: number;
	readonly isSymmetric: boolean;
}

const SYMMETRIC_PERT_LN_BETA = lnBeta(3, 3);
const SYMMETRIC_PERT_Q05 = inverseRegularizedIncompleteBeta(0.05, 3, 3, SYMMETRIC_PERT_LN_BETA);

/**
 * Calibrates a 2-point (`likely === null`, implicit midpoint `(low + high) / 2`) or 3-point
 * Hubbard `pert90` Beta range (`P5 = low`, `mode = likely`, `P95 = high`) using Vose's
 * cancellation-free `confidence = 4` parameterization (`v = 1 + 4m`, `w = 5 - 4m`, `v + w = 6`)
 * and deterministic 40-step bisection (`Beta(3, 3)` symmetric fast path at midpoint).
 */
export function calibratePert90(
	low: number,
	likely: number | null,
	high: number,
): CalibratedRangeParams {
	const midpoint = 0.5 * (low + high);
	const span90 = high - low;
	const mode = likely ?? midpoint;
	if (likely === null || Math.abs(mode - midpoint) <= 1e-12 * span90) {
		const span = span90 / (1 - 2 * SYMMETRIC_PERT_Q05);
		return {
			trueLow: midpoint - 0.5 * span,
			trueHigh: midpoint + 0.5 * span,
			v: 3,
			w: 3,
			isSymmetric: true,
		};
	}

	const targetSkewRatio = (mode - low) / span90;
	let mLo = PERT_MODE_EPS;
	let mHi = 1 - PERT_MODE_EPS;

	const evalSkewRatioAt = (m: number): number => {
		const v = 1 + 4 * m;
		const w = 5 - 4 * m;
		const lnb = lnBeta(v, w);
		const q05 = inverseRegularizedIncompleteBeta(0.05, v, w, lnb);
		const q95 = inverseRegularizedIncompleteBeta(0.95, v, w, lnb);
		return (m - q05) / (q95 - q05);
	};

	const rLo = evalSkewRatioAt(mLo);
	const rHi = evalSkewRatioAt(mHi);
	let m: number;

	if (targetSkewRatio <= rLo) {
		m = mLo;
	} else if (targetSkewRatio >= rHi) {
		m = mHi;
	} else {
		for (let step = 0; step < PERT_BISECTION_STEPS; step++) {
			const mid = 0.5 * (mLo + mHi);
			const rMid = evalSkewRatioAt(mid);
			if (rMid < targetSkewRatio) {
				mLo = mid;
			} else {
				mHi = mid;
			}
		}
		m = 0.5 * (mLo + mHi);
	}

	const v = 1 + 4 * m;
	const w = 5 - 4 * m;
	const lnb = lnBeta(v, w);
	const q05 = inverseRegularizedIncompleteBeta(0.05, v, w, lnb);
	const q95 = inverseRegularizedIncompleteBeta(0.95, v, w, lnb);
	const span = span90 / (q95 - q05);
	const trueLow = low - q05 * span;
	const trueHigh = trueLow + span;

	return {
		trueLow,
		trueHigh,
		v,
		w,
		isSymmetric: false,
	};
}

function buildSymmetricPertUnitQuantiles(): Float64Array {
	const arr = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const half = UNCERTAIN_SCENARIO_COUNT >> 1;
	for (let k = 0; k < half; k++) {
		const p = (k + 0.5) / UNCERTAIN_SCENARIO_COUNT;
		const q = inverseRegularizedIncompleteBeta(p, 3, 3, SYMMETRIC_PERT_LN_BETA);
		arr[k] = q;
		arr[UNCERTAIN_SCENARIO_COUNT - 1 - k] = 1 - q;
	}
	return arr;
}

/** Precomputed midpoint quantiles `I_{p_k}^{-1}(3, 3)` for symmetric `pert90` (`Beta(3, 3)`) on `[0, 1]`. */
export const UNIT_SYMMETRIC_PERT_QUANTILES: Float64Array = buildSymmetricPertUnitQuantiles();

/** Returns `true` when `(v, w)` represents symmetric `Beta(3, 3)` (`pert90` midpoint). */
export function isSymmetricPertShape(v: number, w: number): boolean {
	return Math.abs(v - 3) <= 1e-7 && Math.abs(w - 3) <= 1e-7;
}

/**
 * Evaluates the `k`-th (`0 <= k < UNCERTAIN_SCENARIO_COUNT`) sorted, wall-clamped scenario
 * quantile for a `pert90` (`v + w = 6`) distribution.
 */
export function evalSortedRangeSampleAt(
	k: number,
	trueLow: number,
	span: number,
	v: number,
	w: number,
	clampMin: number,
	clampMax: number,
	lnb: number,
): number {
	const u = isSymmetricPertShape(v, w)
		? UNIT_SYMMETRIC_PERT_QUANTILES[k]!
		: inverseRegularizedIncompleteBeta((k + 0.5) / UNCERTAIN_SCENARIO_COUNT, v, w, lnb);
	let x = trueLow + u * span;
	if (x < clampMin) x = clampMin;
	if (x > clampMax) x = clampMax;
	return x === 0 ? 0 : x;
}

/**
 * Fills `out` (`length === UNCERTAIN_SCENARIO_COUNT`) with sorted, optionally wall-clamped scenario
 * quantiles for a calibrated `pert90` (`v + w = 6`) distribution.
 */
export function fillSortedRangeQuantiles(
	trueLow: number,
	span: number,
	v: number,
	w: number,
	clampMin: number,
	clampMax: number,
	out: Float64Array,
): void {
	if (isSymmetricPertShape(v, w)) {
		const table = UNIT_SYMMETRIC_PERT_QUANTILES;
		for (let k = 0; k < UNCERTAIN_SCENARIO_COUNT; k++) {
			let x = trueLow + table[k]! * span;
			if (x < clampMin) x = clampMin;
			if (x > clampMax) x = clampMax;
			out[k] = x === 0 ? 0 : x;
		}
		return;
	}
	const lnb = lnBeta(v, w);
	for (let k = 0; k < UNCERTAIN_SCENARIO_COUNT; k++) {
		let x =
			trueLow +
			inverseRegularizedIncompleteBeta((k + 0.5) / UNCERTAIN_SCENARIO_COUNT, v, w, lnb) *
				span;
		if (x < clampMin) x = clampMin;
		if (x > clampMax) x = clampMax;
		out[k] = x === 0 ? 0 : x;
	}
}
