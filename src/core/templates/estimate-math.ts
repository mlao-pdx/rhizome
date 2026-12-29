import {
	inverseRegularizedIncompleteBeta,
	lnBeta,
	UNCERTAIN_SCENARIO_COUNT,
} from '@core/uncertain';

/**
 * Inverse Student-t CDF `F_{t_\nu}^{-1}(p)` for degrees of freedom `nu >= 1` (`p in (0, 1)`),
 * computed exactly via the regularized Incomplete Beta identity
 * `I_x(nu / 2, 1 / 2) = 2 * min(p, 1 - p)` with `t^2 = nu * (1 - x) / x`.
 */
export function studentTQuantile(p: number, nu: number): number {
	if (p === 0.5) return 0;
	const tail = p < 0.5 ? 2 * p : 2 * (1 - p);
	const halfNu = 0.5 * nu;
	const x = inverseRegularizedIncompleteBeta(tail, halfNu, 0.5, lnBeta(halfNu, 0.5));
	if (x <= 0) return p < 0.5 ? -1e6 : 1e6;
	const mag = Math.sqrt((nu * (1 - x)) / x);
	return p < 0.5 ? -mag : mag;
}

function interpolateSortedOrderStats(sorted: readonly number[]): Float64Array {
	const m = sorted.length;
	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let k = 0; k < UNCERTAIN_SCENARIO_COUNT; k++) {
		const p = (k + 0.5) / UNCERTAIN_SCENARIO_COUNT;
		const idx = p * (m - 1);
		const lo = Math.floor(idx);
		const hi = Math.min(m - 1, lo + 1);
		const frac = idx - lo;
		const v = sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
		out[k] = v === 0 ? 0 : v;
	}
	return out;
}

/**
 * Builds `UNCERTAIN_SCENARIO_COUNT` sorted predictive midpoint quantiles from `n >= 3` historical
 * observations (`Uncertainty.md` §4.3 item 3):
 * - Uses log-space when all `x_i > 0` (preventing negative predictions on strictly positive
 *   counts/durations) and linear space when any `x_i <= 0`.
 * - Computes sample location `\hat{\mu}` and unbiased sample standard deviation `\hat{s}` (`n - 1`),
 *   widened by predictive Student-`t_{n-1}` factor `sqrt(1 + 1 / n)`.
 * - Smoothly blends from parametric Student-`t_{n-1}` predictive quantiles at small `n` (`3..5`)
 *   toward empirical order statistics as `n >= 20` grows (`empWeight = min(1, max(0, (n - 3) / 17))`).
 */
export function buildPredictiveEstimateQuantiles(sortedObs: readonly number[]): Float64Array {
	const n = sortedObs.length;
	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	if (n === 0) return out;

	const first = sortedObs[0]!;
	const last = sortedObs[n - 1]!;
	if (first === last) {
		out.fill(first === 0 ? 0 : first);
		return out;
	}

	const allPositive = first > 0;
	const transformed = allPositive ? sortedObs.map((x) => Math.log(x)) : sortedObs;

	let sum = 0;
	for (let i = 0; i < n; i++) sum += transformed[i]!;
	const muHat = sum / n;

	let sq = 0;
	for (let i = 0; i < n; i++) {
		const d = transformed[i]! - muHat;
		sq += d * d;
	}
	const sHat = Math.sqrt(sq / Math.max(1, n - 1));
	const predScale = sHat * Math.sqrt(1 + 1 / n);
	const nu = Math.max(1, n - 1);

	// Blend weight: 0 at n = 3 (100% Student-t predictive), ramping to 1 at n >= 20
	const empWeight = Math.min(1, Math.max(0, (n - 3) / 17));
	const empQuantiles = empWeight > 0 ? interpolateSortedOrderStats(sortedObs) : null;

	const half = UNCERTAIN_SCENARIO_COUNT >>> 1;
	for (let k = 0; k < half; k++) {
		const p = (k + 0.5) / UNCERTAIN_SCENARIO_COUNT;
		const tQuant = studentTQuantile(p, nu);
		const loZ = muHat + tQuant * predScale;
		const hiZ = muHat - tQuant * predScale;
		const tLo = allPositive ? Math.exp(loZ) : loZ;
		const tHi = allPositive ? Math.exp(hiZ) : hiZ;

		const revIdx = UNCERTAIN_SCENARIO_COUNT - 1 - k;
		if (empQuantiles && empWeight > 0) {
			const bLo = (1 - empWeight) * tLo + empWeight * empQuantiles[k]!;
			const bHi = (1 - empWeight) * tHi + empWeight * empQuantiles[revIdx]!;
			out[k] = bLo === 0 ? 0 : bLo;
			out[revIdx] = bHi === 0 ? 0 : bHi;
		} else {
			out[k] = tLo === 0 ? 0 : tLo;
			out[revIdx] = tHi === 0 ? 0 : tHi;
		}
	}
	return out;
}
