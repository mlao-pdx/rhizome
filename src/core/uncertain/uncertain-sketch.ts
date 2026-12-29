import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import { computeSampleMean, computeSortedQuantile } from './uncertain-provenance';
import {
	decodeBase64Bytes32,
	encodeBase64Bytes32,
	readSketchBits,
	UNCERTAIN_SKETCH_BASE64_LENGTH,
	UNCERTAIN_SKETCH_BYTE_LENGTH,
	writeSketchBits,
} from './uncertain-sketch-base64';
import type { UncertainTemporalGrain } from './uncertain-spec';

export {
	decodeBase64Bytes32,
	encodeBase64Bytes32,
	UNCERTAIN_SKETCH_BASE64_LENGTH,
	UNCERTAIN_SKETCH_BYTE_LENGTH,
};

export interface DecodedUncertainSketch {
	readonly min: number;
	readonly span: number;
	readonly max: number;
	/** 9 interior normalized quantiles in `[0, 1]` for `[p1, p5, p10, p25, p50, p75, p90, p95, p99]`. */
	readonly quantilesNorm: readonly number[];
	readonly auxNorm: number;
	readonly minWallPct: number;
	readonly maxWallPct: number;
	readonly isPercent: boolean;
	readonly subGrain: UncertainTemporalGrain;
	readonly hasIntervalWidth: boolean;
	readonly bimodalJumpProb: number | null;
}

const SKETCH_KNOT_PROBS: readonly number[] = Object.freeze([
	0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99,
]);
const SUB_GRAINS: readonly UncertainTemporalGrain[] = Object.freeze([
	'day',
	'minute',
	'second',
	'ms',
]);
const QUANT_MAX = 2047; // 11-bit resolution (`~0.049%` of span)
const BIMODAL_MIN_WALL_SENTINEL = 127;
const BIMODAL_MAX_WALL_SENTINEL = 127;

function measureWallPcts(sorted: Float64Array, min: number, max: number): [number, number] {
	const n = sorted.length;
	if (n === 0 || max <= min) return [100, 0];
	const eps = Math.max(1e-12, (max - min) * 1e-9);
	let uniqueCount = 0;
	let rStart = 0;
	let loCount = 0;
	let hiCount = 0;
	while (rStart < n) {
		const anchor = sorted[rStart]!;
		let rEnd = rStart + 1;
		while (rEnd < n && sorted[rEnd]! - anchor <= eps) rEnd++;
		if (uniqueCount === 0) loCount = rEnd - rStart;
		hiCount = rEnd - rStart;
		uniqueCount++;
		rStart = rEnd;
	}
	if (uniqueCount <= 1) return [100, 0];
	const avgRun = n / uniqueCount;
	const boundaryMinCount = Math.max(2, Math.ceil(0.01 * n), Math.ceil(avgRun * 2.2));
	const minPct = loCount >= boundaryMinCount ? Math.round((loCount / n) * 100) : 0;
	const remPct = Math.max(0, 100 - minPct);
	const maxPct =
		hiCount >= boundaryMinCount ? Math.min(remPct, Math.round((hiCount / n) * 100)) : 0;
	return [minPct, maxPct];
}

function detectBimodalJumpProb(sorted: Float64Array, span: number): number | null {
	const n = sorted.length;
	if (n < 40 || !(span > 0)) return null;
	const p5 = computeSortedQuantile(sorted, 0.05);
	const p95 = computeSortedQuantile(sorted, 0.95);
	const iqr90 = p95 - p5;
	if (!(iqr90 > span * 0.05)) return null;

	const iLo = Math.max(1, Math.floor(n * 0.1));
	const iHi = Math.min(n - 2, Math.ceil(n * 0.9));
	let maxGap = 0;
	let bestIdx = -1;
	for (let i = iLo; i <= iHi; i++) {
		const gap = sorted[i + 1]! - sorted[i]!;
		if (gap > maxGap) {
			maxGap = gap;
			bestIdx = i;
		}
	}
	if (bestIdx < 0 || maxGap < iqr90 * 0.25) return null;
	return (bestIdx + 1) / n;
}

export function packSamplesToSketchBase64(
	samples: Float64Array,
	options?: {
		readonly isPercent?: boolean;
		readonly subGrain?: UncertainTemporalGrain;
		readonly intervalHighSamples?: Float64Array;
	},
): string {
	const sorted = new Float64Array(samples);
	sorted.sort();
	let min = sorted[0] ?? 0;
	let max = sorted[sorted.length - 1] ?? 0;
	let hasIntervalWidth = false;
	let auxNormInt = 0;

	if (options?.intervalHighSamples) {
		const sortedHi = new Float64Array(options.intervalHighSamples);
		sortedHi.sort();
		min = Math.min(min, sortedHi[0] ?? min);
		max = Math.max(max, sortedHi[sortedHi.length - 1] ?? max);
		const spanForWidth = max - min;
		if (spanForWidth > 0) {
			let widthSum = 0;
			for (let i = 0; i < samples.length; i++) {
				widthSum += Math.max(0, options.intervalHighSamples[i]! - samples[i]!);
			}
			const meanWidth = widthSum / Math.max(1, samples.length);
			if (meanWidth > spanForWidth * 1e-6) {
				hasIntervalWidth = true;
				auxNormInt = Math.round(
					Math.max(0, Math.min(1, meanWidth / spanForWidth)) * QUANT_MAX,
				);
			}
		}
	}

	const span = Math.max(0, max - min);
	const buf = new Uint8Array(UNCERTAIN_SKETCH_BYTE_LENGTH);
	const dv = new DataView(buf.buffer);
	dv.setFloat64(0, min === 0 ? 0 : min, true);
	dv.setFloat64(8, span === 0 ? 0 : span, true);

	const tail = buf.subarray(16, 32);
	let prevQ = 0;
	let bitPos = 0;
	for (let k = 0; k < SKETCH_KNOT_PROBS.length; k++) {
		const rawQ =
			span > 0 ? (computeSortedQuantile(sorted, SKETCH_KNOT_PROBS[k]!) - min) / span : 0;
		const qInt = Math.max(prevQ, Math.min(QUANT_MAX, Math.round(rawQ * QUANT_MAX)));
		prevQ = qInt;
		bitPos = writeSketchBits(tail, bitPos, 11, qInt);
	}

	const [minWallPct, maxWallPct] = measureWallPcts(sorted, min, max);
	let encodedMinWall = minWallPct;
	let encodedMaxWall = maxWallPct;
	if (!hasIntervalWidth) {
		const jumpProb =
			minWallPct === 0 || maxWallPct === 0 ? detectBimodalJumpProb(sorted, span) : null;
		if (jumpProb !== null) {
			auxNormInt = Math.max(1, Math.min(QUANT_MAX - 1, Math.round(jumpProb * QUANT_MAX)));
			if (minWallPct === 0) {
				encodedMinWall = BIMODAL_MIN_WALL_SENTINEL;
			} else {
				encodedMaxWall = BIMODAL_MAX_WALL_SENTINEL;
			}
		} else {
			const meanNorm = span > 0 ? (computeSampleMean(sorted) - min) / span : 0;
			auxNormInt = Math.max(0, Math.min(QUANT_MAX, Math.round(meanNorm * QUANT_MAX)));
		}
	}
	bitPos = writeSketchBits(tail, bitPos, 11, auxNormInt);
	bitPos = writeSketchBits(tail, bitPos, 7, encodedMinWall);
	bitPos = writeSketchBits(tail, bitPos, 7, encodedMaxWall);
	bitPos = writeSketchBits(tail, bitPos, 1, options?.isPercent ? 1 : 0);
	const grainIdx = Math.max(0, SUB_GRAINS.indexOf(options?.subGrain ?? 'day'));
	bitPos = writeSketchBits(tail, bitPos, 2, grainIdx);
	writeSketchBits(tail, bitPos, 1, hasIntervalWidth ? 1 : 0);

	return encodeBase64Bytes32(buf);
}

export function decodeUncertainSketch(base64: string): DecodedUncertainSketch | null {
	const bytes = decodeBase64Bytes32(base64);
	if (!bytes) return null;
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const min = dv.getFloat64(0, true);
	const span = dv.getFloat64(8, true);
	if (!Number.isFinite(min) || !Number.isFinite(span) || span < 0) return null;
	const max = min + span;
	if (!Number.isFinite(max)) return null;

	const tail = bytes.subarray(16, 32);
	const qInts: number[] = [];
	let bitPos = 0;
	for (let k = 0; k < 9; k++) {
		const q = readSketchBits(tail, bitPos, 11);
		bitPos += 11;
		if (k > 0 && q < qInts[k - 1]!) return null;
		qInts.push(q);
	}
	const auxInt = readSketchBits(tail, bitPos, 11);
	bitPos += 11;
	const rawMinWall = readSketchBits(tail, bitPos, 7);
	bitPos += 7;
	const rawMaxWall = readSketchBits(tail, bitPos, 7);
	bitPos += 7;
	const isPercent = readSketchBits(tail, bitPos, 1) === 1;
	bitPos += 1;
	const subGrain = SUB_GRAINS[readSketchBits(tail, bitPos, 2)] ?? 'day';
	bitPos += 2;
	const hasIntervalWidth = readSketchBits(tail, bitPos, 1) === 1;

	let minWallPct = rawMinWall;
	let maxWallPct = rawMaxWall;
	let bimodalJumpProb: number | null = null;
	if (!hasIntervalWidth && rawMinWall === BIMODAL_MIN_WALL_SENTINEL && rawMaxWall <= 100) {
		minWallPct = 0;
		bimodalJumpProb = auxInt / QUANT_MAX;
	} else if (!hasIntervalWidth && rawMaxWall === BIMODAL_MAX_WALL_SENTINEL && rawMinWall <= 100) {
		maxWallPct = 0;
		bimodalJumpProb = auxInt / QUANT_MAX;
	}
	if (minWallPct > 100 || maxWallPct > 100 || minWallPct + maxWallPct > 100) return null;
	if (bimodalJumpProb !== null && (bimodalJumpProb <= 0.05 || bimodalJumpProb >= 0.95)) {
		return null;
	}

	return Object.freeze({
		min: min === 0 ? 0 : min,
		span: span === 0 ? 0 : span,
		max: max === 0 ? 0 : max,
		quantilesNorm: Object.freeze(qInts.map((q) => q / QUANT_MAX)),
		auxNorm: auxInt / QUANT_MAX,
		minWallPct,
		maxWallPct,
		isPercent,
		subGrain,
		hasIntervalWidth,
		bimodalJumpProb,
	});
}

function buildReconstructionKnots(decoded: DecodedUncertainSketch): {
	readonly knotsP: readonly number[];
	readonly knotsV: readonly number[];
} {
	const baseP = [0, ...SKETCH_KNOT_PROBS, 1];
	const baseV = [
		decoded.min,
		...decoded.quantilesNorm.map((q) => decoded.min + q * decoded.span),
		decoded.max,
	];
	const pJump = decoded.bimodalJumpProb;
	if (pJump === null) return { knotsP: baseP, knotsV: baseV };

	const knotsP: number[] = [];
	const knotsV: number[] = [];
	let replacedBoundaryKnot = false;
	for (let k = 0; k < baseP.length; k++) {
		const pk = baseP[k]!;
		if (!replacedBoundaryKnot && k >= 1 && k <= 9 && Math.abs(pJump - pk) <= 0.03) {
			const pLo = Math.max(baseP[k - 1]! + 1e-4, pJump - 1e-3);
			const pHi = Math.min(baseP[k + 1]! - 1e-4, pJump + 1e-3);
			knotsP.push(pLo, pHi);
			knotsV.push(baseV[k - 1]!, baseV[k + 1]!);
			replacedBoundaryKnot = true;
			continue;
		}
		knotsP.push(pk);
		knotsV.push(baseV[k]!);
	}
	if (!replacedBoundaryKnot) {
		let ins = 1;
		while (ins < knotsP.length - 1 && knotsP[ins]! < pJump) ins++;
		const pLo = Math.max(knotsP[ins - 1]! + 1e-4, pJump - 1e-3);
		const pHi = Math.min(knotsP[ins]! - 1e-4, pJump + 1e-3);
		if (pLo < pHi) {
			knotsP.splice(ins, 0, pLo, pHi);
			knotsV.splice(
				ins,
				0,
				knotsV[Math.max(0, ins - 1)]!,
				knotsV[Math.min(knotsV.length - 1, ins)]!,
			);
		}
	}
	return { knotsP, knotsV };
}

export function reconstructSamplesFromSketch(decoded: DecodedUncertainSketch): Float64Array {
	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	if (decoded.span === 0) {
		out.fill(decoded.min);
		return out;
	}
	const { knotsP, knotsV } = buildReconstructionKnots(decoded);
	const loWallFrac = decoded.minWallPct / 100;
	const hiWallFrac = 1 - decoded.maxWallPct / 100;

	let seg = 0;
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const u = i / (UNCERTAIN_SCENARIO_COUNT - 1);
		if (decoded.minWallPct > 0 && u <= loWallFrac) {
			out[i] = decoded.min;
			continue;
		}
		if (decoded.maxWallPct > 0 && u >= hiWallFrac) {
			out[i] = decoded.max;
			continue;
		}
		while (seg < knotsP.length - 2 && u > knotsP[seg + 1]!) seg++;
		const p0 = knotsP[seg]!;
		const p1 = knotsP[seg + 1]!;
		const t = p1 > p0 ? (u - p0) / (p1 - p0) : 0;
		const v = knotsV[seg]! + t * (knotsV[seg + 1]! - knotsV[seg]!);
		out[i] = i > 0 && v < out[i - 1]! ? out[i - 1]! : v;
	}
	return out;
}
