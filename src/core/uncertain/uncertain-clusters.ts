import { computeSortedQuantile } from './uncertain-provenance';

export interface UncertainPointSpike {
	readonly value: number;
	readonly xNorm: number;
	readonly share: number;
}

export interface UncertainCluster {
	readonly center: number;
	readonly share: number;
}

/**
 * Computes a gap-immune within-cluster scale and minimum discrete-lattice bandwidth floor over
 * sorted continuous (non-spike) samples:
 * - On smooth continuous mixtures, sliding `25%`-mass quantile windows (`~0.64 * sigma`) keep
 *   Silverman's bandwidth from blowing up across empty bimodal gaps.
 * - On quantized / lattice-stepped distributions (`<= 32` distinct steps such as `| round` or
 *   narrow `d`-grained durations), floors bandwidth at `0.65 * medianLatticeStep` so discrete
 *   grid steps (`1, 2, 3, 4...`) fuse smoothly while genuine multi-step bimodal gaps stay split.
 */
export function computeWithinClusterBandwidth(
	contValues: Float64Array,
	contCount: number,
	contStd: number,
	contIqr: number,
	binStep: number,
	activeSpan: number,
): number {
	const globalScale = Math.min(contStd > 0 ? contStd : contIqr, contIqr / 1.34);
	const eps = Math.max(1e-12, binStep * 1e-6);
	const stepDeltas: number[] = [];
	for (let i = 1; i < contCount && stepDeltas.length <= 40; i++) {
		const d = contValues[i]! - contValues[i - 1]!;
		if (d > eps) stepDeltas.push(d);
	}
	const isCoarseLattice = stepDeltas.length > 0 && stepDeltas.length <= 32;
	let latticeFloor = 0;
	if (isCoarseLattice) {
		stepDeltas.sort((a, b) => a - b);
		const medianStep = stepDeltas[stepDeltas.length >>> 1]!;
		latticeFloor = medianStep * 0.68;
	}

	let scale = globalScale;
	if (!isCoarseLattice && contCount >= 32) {
		const win = Math.max(8, Math.floor(contCount * 0.25));
		const stride = Math.max(1, Math.floor((contCount - win) / 32));
		const minValidSpan = binStep * 1.5;
		let minSpan = Number.POSITIVE_INFINITY;
		let hadZeroOrStepWindow = false;
		for (let i = 0; i + win < contCount; i += stride) {
			const span = contValues[i + win]! - contValues[i]!;
			if (span <= minValidSpan) {
				hadZeroOrStepWindow = true;
				continue;
			}
			if (span < minSpan) {
				minSpan = span;
			}
		}
		if (Number.isFinite(minSpan) && !hadZeroOrStepWindow) {
			scale = Math.min(globalScale, Math.max(binStep * 1.5, minSpan / 0.64));
		}
	}

	const rawBw = Math.max(latticeFloor, 0.9 * scale * Math.pow(contCount, -0.2));
	return Math.max(binStep * 1.25, Math.min(activeSpan * 0.3, rawBw));
}

interface RawPeak {
	readonly bin: number;
	readonly height: number;
}

/**
 * Detects salient separated clusters on `density` (combined with any interior `>= 10%` spikes)
 * using topographic valley prominence (`>= 35%` drop from the smaller peak) and `>= 10%` basin mass,
 * merging any `< 10%` sliver basins into their adjacent basin so shares partition all `n` samples.
 */
export function detectUncertainClusters(params: {
	readonly sorted: Float64Array;
	readonly density: Float64Array;
	readonly spikes: readonly UncertainPointSpike[];
	readonly xMin: number;
	readonly xMax: number;
	readonly p50: number;
}): {
	readonly clusters: readonly UncertainCluster[];
	readonly hollowMiddle: boolean;
} {
	const { sorted, density, spikes, xMin, xMax, p50 } = params;
	const n = sorted.length;
	const bins = density.length;
	const activeSpan = xMax - xMin;
	if (n === 0 || bins < 4 || !(activeSpan > 0)) {
		return { clusters: Object.freeze([]), hollowMiddle: false };
	}

	const p50Pos = Math.max(0, Math.min(1, (p50 - xMin) / activeSpan)) * (bins - 1);
	const pLo = Math.floor(p50Pos);
	const pHi = Math.min(bins - 1, pLo + 1);
	const pFrac = p50Pos - pLo;
	const p50Dens = density[pLo]! * (1 - pFrac) + density[pHi]! * pFrac;

	const eff = new Float64Array(density);
	for (const sp of spikes) {
		if (sp.share >= 0.1) {
			const sb = Math.max(0, Math.min(bins - 1, Math.round(sp.xNorm * (bins - 1))));
			eff[sb] = Math.max(eff[sb]!, Math.min(1, sp.share * 2));
		}
	}

	const rawPeaks: RawPeak[] = [];
	let b = 0;
	while (b < bins) {
		const h = eff[b]!;
		let end = b;
		while (end + 1 < bins && Math.abs(eff[end + 1]! - h) <= 1e-6) {
			end++;
		}
		const leftLower = b === 0 || eff[b - 1]! < h - 1e-6;
		const rightLower = end === bins - 1 || eff[end + 1]! < h - 1e-6;
		if (h >= 0.2 && leftLower && rightLower) {
			rawPeaks.push({ bin: (b + end) >>> 1, height: h });
		}
		b = end + 1;
	}

	if (rawPeaks.length <= 1) {
		return {
			clusters: Object.freeze([{ center: p50, share: 1 }]),
			hollowMiddle: false,
		};
	}

	const merged: RawPeak[] = [rawPeaks[0]!];
	for (let i = 1; i < rawPeaks.length; i++) {
		const prev = merged[merged.length - 1]!;
		const cur = rawPeaks[i]!;
		let valley = Number.POSITIVE_INFINITY;
		for (let k = prev.bin; k <= cur.bin; k++) {
			if (eff[k]! < valley) valley = eff[k]!;
		}
		const smaller = Math.min(prev.height, cur.height);
		const dropFrac = smaller > 0 ? (smaller - valley) / smaller : 0;
		if (dropFrac < 0.35 || cur.bin - prev.bin < 3) {
			if (cur.height > prev.height) {
				merged[merged.length - 1] = cur;
			}
		} else {
			merged.push(cur);
		}
	}

	if (merged.length <= 1) {
		return {
			clusters: Object.freeze([{ center: p50, share: 1 }]),
			hollowMiddle: false,
		};
	}

	const cutValues: number[] = [];
	const valleyDepths: number[] = [];
	for (let i = 0; i < merged.length - 1; i++) {
		const leftBin = merged[i]!.bin;
		const rightBin = merged[i + 1]!.bin;
		let minVal = Number.POSITIVE_INFINITY;
		let minStart = leftBin;
		let minEnd = leftBin;
		for (let k = leftBin; k <= rightBin; k++) {
			const v = eff[k]!;
			if (v < minVal - 1e-6) {
				minVal = v;
				minStart = k;
				minEnd = k;
			} else if (Math.abs(v - minVal) <= 1e-6) {
				minEnd = k;
			}
		}
		const valleyBin = (minStart + minEnd) * 0.5;
		cutValues.push(xMin + (valleyBin / (bins - 1)) * activeSpan);
		valleyDepths.push(minVal);
	}

	const basins: Array<{ start: number; end: number }> = [];
	let cursor = 0;
	for (let c = 0; c < cutValues.length; c++) {
		const cut = cutValues[c]!;
		let next = cursor;
		while (next < n && sorted[next]! <= cut) next++;
		basins.push({ start: cursor, end: next });
		cursor = next;
	}
	basins.push({ start: cursor, end: n });

	// Iteratively merge any `< 10%` sliver basin into its adjacent neighbor across the shallower valley:
	const minBasinCount = Math.ceil(0.1 * n);
	while (basins.length > 1) {
		let smallestIdx = -1;
		let smallestCount = minBasinCount;
		for (let i = 0; i < basins.length; i++) {
			const len = basins[i]!.end - basins[i]!.start;
			if (len < smallestCount) {
				smallestCount = len;
				smallestIdx = i;
			}
		}
		if (smallestIdx < 0) break;
		const mergeLeft =
			smallestIdx === basins.length - 1
				? true
				: smallestIdx === 0
					? false
					: valleyDepths[smallestIdx - 1]! >= valleyDepths[smallestIdx]!;
		if (mergeLeft) {
			basins[smallestIdx - 1]!.end = basins[smallestIdx]!.end;
			basins.splice(smallestIdx, 1);
			valleyDepths.splice(smallestIdx - 1, 1);
		} else {
			basins[smallestIdx + 1]!.start = basins[smallestIdx]!.start;
			basins.splice(smallestIdx, 1);
			valleyDepths.splice(smallestIdx, 1);
		}
	}

	if (basins.length <= 1) {
		return {
			clusters: Object.freeze([{ center: p50, share: 1 }]),
			hollowMiddle: false,
		};
	}

	const clusters: UncertainCluster[] = basins.map((bs) => {
		const slice = sorted.subarray(bs.start, bs.end);
		const center = computeSortedQuantile(slice, 0.5);
		const share = (bs.end - bs.start) / n;
		return Object.freeze({ center, share });
	});

	const onSpike = spikes.some(
		(sp) => sp.share >= 0.1 && Math.abs(sp.value - p50) <= activeSpan * 0.02,
	);
	const hollowMiddle = !onSpike && p50Dens < 0.2;

	return {
		clusters: Object.freeze(clusters),
		hollowMiddle,
	};
}
