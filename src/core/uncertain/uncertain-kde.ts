import {
	computeWithinClusterBandwidth,
	detectUncertainClusters,
	type UncertainCluster,
	type UncertainPointSpike,
} from './uncertain-clusters';
import { computeSampleMean, computeSortedQuantile } from './uncertain-provenance';

export type { UncertainCluster, UncertainPointSpike };

export interface UncertainKdeResult {
	readonly min: number;
	readonly max: number;
	readonly mean: number;
	readonly p1: number;
	readonly p5: number;
	readonly p25: number;
	readonly p50: number;
	readonly p75: number;
	readonly p95: number;
	readonly p99: number;
	/** Viewport horizontal domain (`[min, max]`, or `[p1, p99]` under heavy-tail guard). */
	readonly xMin: number;
	readonly xMax: number;
	readonly clippedLeft: boolean;
	readonly clippedRight: boolean;
	/** Normalized continuous density `y[0..bins-1]` in `[0, 1]`. */
	readonly density: Float64Array;
	/** Monotone empirical cumulative probability `cdf[0..bins-1]` in `[0, 1]`. */
	readonly cdf: Float64Array;
	/** Point masses concentrating `>= 1%` (`>= Math.ceil(0.01 * UNCERTAIN_SCENARIO_COUNT)`) of scenarios inside `[xMin, xMax]`. */
	readonly spikes: readonly UncertainPointSpike[];
	/** Salient separated outcome clusters (`length >= 2` when genuinely multi-modal). */
	readonly clusters: readonly UncertainCluster[];
	/** `true` when `clusters.length >= 2` and `p50` lands inside a low-density trough (`< 20%`). */
	readonly hollowMiddle: boolean;
}

function clamp01(v: number): number {
	if (!Number.isFinite(v)) return 0;
	return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Projects a domain scalar `x` into normalized `[0, 1]` viewport coordinates `[xMin, xMax]`.
 */
export function normalizePlotX(x: number, xMin: number, xMax: number): number {
	const span = xMax - xMin;
	if (span <= 0) return 0.5;
	return clamp01((x - xMin) / span);
}

const kdeCache32 = new WeakMap<Float64Array, UncertainKdeResult>();
const kdeCache64 = new WeakMap<Float64Array, UncertainKdeResult>();

/**
 * Evaluates a deterministic, boundary-reflected binned Gaussian KDE over `samples`,
 * separating `>= 1%` point-mass spikes before smoothing with a gap-immune within-cluster
 * bandwidth, clamping extreme heavy-tail viewports to `[P1, P99]`, and identifying salient
 * multi-cluster splits (memoized per immutable `Float64Array` scenario buffer).
 */
export function computeUncertainKde(samples: Float64Array, bins: 32 | 64 = 64): UncertainKdeResult {
	const cache = bins === 32 ? kdeCache32 : kdeCache64;
	const cached = cache.get(samples);
	if (cached !== undefined) return cached;

	const n = samples.length;
	if (n === 0) {
		const empty = Object.freeze({
			min: 0,
			max: 0,
			mean: 0,
			p1: 0,
			p5: 0,
			p25: 0,
			p50: 0,
			p75: 0,
			p95: 0,
			p99: 0,
			xMin: 0,
			xMax: 0,
			clippedLeft: false,
			clippedRight: false,
			density: new Float64Array(bins),
			cdf: new Float64Array(bins),
			spikes: Object.freeze([]),
			clusters: Object.freeze([]),
			hollowMiddle: false,
		});
		cache.set(samples, empty);
		return empty;
	}

	const sorted = new Float64Array(samples);
	sorted.sort();

	const min = sorted[0]!;
	const max = sorted[n - 1]!;
	const mean = computeSampleMean(sorted);
	const p1 = computeSortedQuantile(sorted, 0.01);
	const p5 = computeSortedQuantile(sorted, 0.05);
	const p25 = computeSortedQuantile(sorted, 0.25);
	const p50 = computeSortedQuantile(sorted, 0.5);
	const p75 = computeSortedQuantile(sorted, 0.75);
	const p95 = computeSortedQuantile(sorted, 0.95);
	const p99 = computeSortedQuantile(sorted, 0.99);
	const rawSpan = max - min;

	if (!(rawSpan > 0)) {
		const density = new Float64Array(bins);
		const cdf = new Float64Array(bins);
		const mid = bins >>> 1;
		for (let b = mid; b < bins; b++) cdf[b] = 1;
		const degen = Object.freeze({
			min,
			max,
			mean,
			p1,
			p5,
			p25,
			p50,
			p75,
			p95,
			p99,
			xMin: min,
			xMax: max,
			clippedLeft: false,
			clippedRight: false,
			density,
			cdf,
			spikes: Object.freeze([{ value: min, xNorm: 0.5, share: 1 }]),
			clusters: Object.freeze([{ center: min, share: 1 }]),
			hollowMiddle: false,
		});
		cache.set(samples, degen);
		return degen;
	}

	// Heavy-tail / near-zero quotient axis guard (`Uncertainty.md` §5.1 item 2):
	const iqr90 = p95 - p5;
	const iqr98 = p99 - p1;
	const heavyTail = iqr98 > 0 && ((iqr90 > 0 && rawSpan > 10 * iqr90) || rawSpan > 4 * iqr98);
	const xMin = heavyTail ? p1 : min;
	const xMax = heavyTail ? p99 : max;
	const clippedLeft = heavyTail && min < xMin;
	const clippedRight = heavyTail && max > xMax;
	const activeSpan = xMax - xMin;

	// Detect genuine `>= 1%` wall/point-mass spikes across `sorted` without mistaking
	// discrete day-snapped or integer-snapped histogram bins (`uniqueCount <= 128`) for spikes:
	const eps = Math.max(1e-12, rawSpan * 1e-9);
	const runs: Array<{ readonly start: number; readonly end: number; readonly anchor: number }> =
		[];
	let rStart = 0;
	while (rStart < n) {
		const anchor = sorted[rStart]!;
		let rEnd = rStart + 1;
		while (rEnd < n && sorted[rEnd]! - anchor <= eps) rEnd++;
		runs.push({ start: rStart, end: rEnd, anchor });
		rStart = rEnd;
	}
	const uniqueCount = runs.length;
	const avgRun = n / Math.max(1, uniqueCount);
	const boundaryMinCount = Math.max(2, Math.ceil(0.01 * n), Math.ceil(avgRun * 2.2));
	const interiorMinCount =
		uniqueCount > 200
			? Math.max(2, Math.ceil(0.01 * n))
			: Math.max(Math.ceil(0.15 * n), Math.ceil(avgRun * 4));

	const isSpikeSample = new Uint8Array(n);
	const spikes: UncertainPointSpike[] = [];

	for (let rIdx = 0; rIdx < runs.length; rIdx++) {
		const r = runs[rIdx]!;
		const runLen = r.end - r.start;
		const isBoundary = rIdx === 0 || rIdx === runs.length - 1;
		const thresh = isBoundary ? boundaryMinCount : interiorMinCount;
		if (runLen >= thresh) {
			for (let k = r.start; k < r.end; k++) isSpikeSample[k] = 1;
			if (r.anchor >= xMin - eps && r.anchor <= xMax + eps) {
				spikes.push(
					Object.freeze({
						value: r.anchor,
						xNorm: normalizePlotX(r.anchor, xMin, xMax),
						share: runLen / n,
					}),
				);
			}
		}
	}

	// Compute empirical CDF across all `N` samples on `[xMin, xMax]`:
	const cdf = new Float64Array(bins);
	let sCursor = 0;
	for (let b = 0; b < bins; b++) {
		const xb = b === bins - 1 ? xMax : xMin + (b / (bins - 1)) * activeSpan;
		while (sCursor < n && sorted[sCursor]! <= xb + eps) {
			sCursor++;
		}
		cdf[b] = sCursor / n;
	}

	// Bin continuous (non-spike) samples inside `[xMin, xMax]`:
	const hist = new Float64Array(bins);
	const contValues = new Float64Array(n);
	let contCount = 0;
	let contMean = 0;
	let contM2 = 0;
	for (let i = 0; i < n; i++) {
		if (isSpikeSample[i] !== 0) continue;
		const v = sorted[i]!;
		if (v < xMin - eps || v > xMax + eps) continue;
		contValues[contCount] = v;
		contCount++;
		const delta = v - contMean;
		contMean += delta / contCount;
		contM2 += delta * (v - contMean);

		const pos = clamp01((v - xMin) / activeSpan) * (bins - 1);
		const lo = Math.floor(pos);
		const hi = Math.min(bins - 1, lo + 1);
		const frac = pos - lo;
		hist[lo]! += 1 - frac;
		hist[hi]! += frac;
	}

	const density = new Float64Array(bins);
	if (contCount > 0) {
		const binStep = activeSpan / (bins - 1);
		const contStd = contCount > 1 ? Math.sqrt(contM2 / contCount) : activeSpan * 0.1;
		const contIqr = Math.max(binStep, Math.min(activeSpan, p75 - p25));
		const bw = computeWithinClusterBandwidth(
			contValues,
			contCount,
			contStd,
			contIqr,
			binStep,
			activeSpan,
		);
		const sigmaBins = bw / binStep;
		const radius = Math.min(bins - 1, Math.max(2, Math.ceil(3.5 * sigmaBins)));

		const kernel = new Float64Array(radius + 1);
		const invTwoVar = 1 / (2 * sigmaBins * sigmaBins);
		for (let d = 0; d <= radius; d++) {
			kernel[d] = Math.exp(-d * d * invTwoVar);
		}

		// Boundary-reflected convolution over `[0 .. bins - 1]`:
		let maxD = 0;
		for (let b = 0; b < bins; b++) {
			let acc = hist[b]! * kernel[0]!;
			for (let d = 1; d <= radius; d++) {
				const w = kernel[d]!;
				let left = b - d;
				if (left < 0) left = -left;
				let right = b + d;
				if (right >= bins) right = 2 * (bins - 1) - right;
				acc += (hist[left]! + hist[right]!) * w;
			}
			density[b] = acc;
			if (acc > maxD) maxD = acc;
		}
		if (maxD > 0) {
			for (let b = 0; b < bins; b++) {
				density[b] = density[b]! / maxD;
			}
		}
	}

	const frozenSpikes = Object.freeze(spikes);
	const { clusters, hollowMiddle } = detectUncertainClusters({
		sorted,
		density,
		spikes: frozenSpikes,
		xMin,
		xMax,
		p50,
	});

	const result = Object.freeze({
		min,
		max,
		mean,
		p1,
		p5,
		p25,
		p50,
		p75,
		p95,
		p99,
		xMin,
		xMax,
		clippedLeft,
		clippedRight,
		density,
		cdf,
		spikes: frozenSpikes,
		clusters,
		hollowMiddle,
	});
	cache.set(samples, result);
	return result;
}
