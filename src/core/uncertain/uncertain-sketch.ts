import { UNCERTAIN_SCENARIO_COUNT } from './beta-pert';
import { computeSampleMean, computeSortedQuantile } from './uncertain-provenance';
import type { UncertainTemporalGrain } from './uncertain-spec';

export const UNCERTAIN_SKETCH_BYTE_LENGTH = 32;
export const UNCERTAIN_SKETCH_BASE64_LENGTH = 44;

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
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_INV = (() => {
	const table = new Int16Array(128).fill(-1);
	for (let i = 0; i < BASE64_ALPHABET.length; i++) {
		table[BASE64_ALPHABET.charCodeAt(i)] = i;
	}
	return table;
})();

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

function writeBits(buf: Uint8Array, bitOffset: number, bitWidth: number, value: number): number {
	const clamped = Math.max(0, Math.min((1 << bitWidth) - 1, Math.round(value)));
	for (let b = 0; b < bitWidth; b++) {
		const bitPos = bitOffset + b;
		if (((clamped >>> b) & 1) !== 0) {
			buf[bitPos >>> 3]! |= 1 << (bitPos & 7);
		}
	}
	return bitOffset + bitWidth;
}

function readBits(buf: Uint8Array, bitOffset: number, bitWidth: number): number {
	let out = 0;
	for (let b = 0; b < bitWidth; b++) {
		const bitPos = bitOffset + b;
		if (((buf[bitPos >>> 3]! >>> (bitPos & 7)) & 1) !== 0) {
			out |= 1 << b;
		}
	}
	return out;
}

/**
 * Pure cross-platform encoder converting a `32`-byte buffer into a canonical `44`-char Base64 string.
 */
export function encodeBase64Bytes32(bytes: Uint8Array): string {
	if (bytes.byteLength !== UNCERTAIN_SKETCH_BYTE_LENGTH) {
		throw new Error(`Expected 32 bytes for uncertain sketch, got ${String(bytes.byteLength)}.`);
	}
	let out = '';
	for (let i = 0; i < 30; i += 3) {
		const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
		out +=
			BASE64_ALPHABET[(n >>> 18) & 63]! +
			BASE64_ALPHABET[(n >>> 12) & 63]! +
			BASE64_ALPHABET[(n >>> 6) & 63]! +
			BASE64_ALPHABET[n & 63]!;
	}
	const tail = (bytes[30]! << 8) | bytes[31]!;
	out +=
		BASE64_ALPHABET[(tail >>> 10) & 63]! +
		BASE64_ALPHABET[(tail >>> 4) & 63]! +
		BASE64_ALPHABET[(tail & 15) << 2]! +
		'=';
	return out;
}

/**
 * Pure cross-platform strict Base64 decoder accepting only canonical `44`-char `32`-byte encodings.
 */
export function decodeBase64Bytes32(b64: string): Uint8Array | null {
	if (typeof b64 !== 'string' || b64.length !== UNCERTAIN_SKETCH_BASE64_LENGTH) return null;
	if (b64[43] !== '=') return null;
	const out = new Uint8Array(UNCERTAIN_SKETCH_BYTE_LENGTH);
	let byteIdx = 0;
	for (let i = 0; i < 40; i += 4) {
		const c0 = b64.charCodeAt(i);
		const c1 = b64.charCodeAt(i + 1);
		const c2 = b64.charCodeAt(i + 2);
		const c3 = b64.charCodeAt(i + 3);
		if ((c0 | c1 | c2 | c3) >= 128) return null;
		const v0 = BASE64_INV[c0]!;
		const v1 = BASE64_INV[c1]!;
		const v2 = BASE64_INV[c2]!;
		const v3 = BASE64_INV[c3]!;
		if ((v0 | v1 | v2 | v3) < 0) return null;
		const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
		out[byteIdx++] = (n >>> 16) & 255;
		out[byteIdx++] = (n >>> 8) & 255;
		out[byteIdx++] = n & 255;
	}
	const t0 = b64.charCodeAt(40);
	const t1 = b64.charCodeAt(41);
	const t2 = b64.charCodeAt(42);
	if ((t0 | t1 | t2) >= 128) return null;
	const w0 = BASE64_INV[t0]!;
	const w1 = BASE64_INV[t1]!;
	const w2 = BASE64_INV[t2]!;
	if ((w0 | w1 | w2) < 0 || (w2 & 3) !== 0) return null;
	const tail = (w0 << 10) | (w1 << 4) | (w2 >>> 2);
	out[30] = (tail >>> 8) & 255;
	out[31] = tail & 255;
	return out;
}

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
		bitPos = writeBits(tail, bitPos, 11, qInt);
	}
	if (!hasIntervalWidth) {
		const meanNorm = span > 0 ? (computeSampleMean(sorted) - min) / span : 0;
		auxNormInt = Math.max(0, Math.min(QUANT_MAX, Math.round(meanNorm * QUANT_MAX)));
	}
	bitPos = writeBits(tail, bitPos, 11, auxNormInt);

	const [minWallPct, maxWallPct] = measureWallPcts(sorted, min, max);
	bitPos = writeBits(tail, bitPos, 7, minWallPct);
	bitPos = writeBits(tail, bitPos, 7, maxWallPct);
	bitPos = writeBits(tail, bitPos, 1, options?.isPercent ? 1 : 0);
	const grainIdx = Math.max(0, SUB_GRAINS.indexOf(options?.subGrain ?? 'day'));
	bitPos = writeBits(tail, bitPos, 2, grainIdx);
	writeBits(tail, bitPos, 1, hasIntervalWidth ? 1 : 0);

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
		const q = readBits(tail, bitPos, 11);
		bitPos += 11;
		if (k > 0 && q < qInts[k - 1]!) return null;
		qInts.push(q);
	}
	const auxInt = readBits(tail, bitPos, 11);
	bitPos += 11;
	const minWallPct = readBits(tail, bitPos, 7);
	bitPos += 7;
	const maxWallPct = readBits(tail, bitPos, 7);
	bitPos += 7;
	if (minWallPct > 100 || maxWallPct > 100 || minWallPct + maxWallPct > 100) return null;
	const isPercent = readBits(tail, bitPos, 1) === 1;
	bitPos += 1;
	const subGrain = SUB_GRAINS[readBits(tail, bitPos, 2)] ?? 'day';
	bitPos += 2;
	const hasIntervalWidth = readBits(tail, bitPos, 1) === 1;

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
	});
}

export function reconstructSamplesFromSketch(decoded: DecodedUncertainSketch): Float64Array {
	const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	if (decoded.span === 0) {
		out.fill(decoded.min);
		return out;
	}
	const knotsP = [0, ...SKETCH_KNOT_PROBS, 1];
	const knotsV = [
		decoded.min,
		...decoded.quantilesNorm.map((q) => decoded.min + q * decoded.span),
		decoded.max,
	];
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
