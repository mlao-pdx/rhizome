import { Drop } from 'liquidjs';
import {
	DAYS_PER_QUARTER_MEAN,
	DAYS_PER_YEAR_MEAN,
	MEAN_MONTH_MS,
	MS_PER_DAY,
	MS_PER_HOUR,
} from '../search/duration-algebra';
import { DurationDrop } from '../templates/duration-drop';
import { TemporalDrop } from '../templates/temporal-drop';
import {
	buildDurationSpanFromScalar,
	formatUncertainCompactNumber,
	type UncertainNumberFormatDescriptor,
} from './uncertain-continuous-drops';
import { snapTemporalInstantToInterval } from './uncertain-interval-drops';
import { decodeStandardBase64, encodeStandardBase64 } from './uncertain-sketch-base64';
import type { UncertainDurationUnit } from './uncertain-spec';

const FAN_SKETCH_VERSION = 1;
const FAN_QUANTUM_MAX = 2047;
export const FAN_SKETCH_MAX_STEPS = 256;

export type FanSketchDomain = 'number' | 'percent' | 'duration' | 'temporal';

export interface FanSketchStep {
	readonly xLabel: string;
	readonly xNorm: number;
	readonly p5: number;
	readonly p25: number;
	readonly p50: number;
	readonly p75: number;
	readonly p95: number;
}

export interface DecodedFanSketch {
	readonly domain: FanSketchDomain;
	readonly durationGrain: 'day' | 'ms';
	readonly temporalGrain: 'day' | 'minute' | 'second' | 'ms';
	readonly yMin: number;
	readonly yMax: number;
	readonly steps: readonly FanSketchStep[];
}

function domainToCode(domain: FanSketchDomain): number {
	return domain === 'number' ? 0 : domain === 'percent' ? 1 : domain === 'duration' ? 2 : 3;
}

function codeToDomain(code: number): FanSketchDomain | null {
	return code === 0
		? 'number'
		: code === 1
			? 'percent'
			: code === 2
				? 'duration'
				: code === 3
					? 'temporal'
					: null;
}

function stripControlChars(s: string): string {
	let out = '';
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		out += c <= 0x1f || c === 0x7f ? ' ' : s[i]!;
	}
	return out;
}

function hasControlChars(s: string): boolean {
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c <= 0x1f || c === 0x7f) return true;
	}
	return false;
}

function quantizeKnot(val: number, yMin: number, span: number): number {
	if (span <= 0) return 0;
	const norm = Math.max(0, Math.min(1, (val - yMin) / span));
	return Math.round(norm * FAN_QUANTUM_MAX);
}

export function encodeFanSketchBase64(sketch: DecodedFanSketch): string {
	const k = sketch.steps.length;
	if (k < 2 || k > FAN_SKETCH_MAX_STEPS) {
		throw new RangeError(
			`Fan sketch requires 2..${String(FAN_SKETCH_MAX_STEPS)} steps, got ${String(k)}.`,
		);
	}
	const encoder = new TextEncoder();
	const encodedLabels = new Array<Uint8Array>(k);
	let hasCustomX = false;
	let labelByteSum = 0;
	for (let i = 0; i < k; i++) {
		const st = sketch.steps[i]!;
		const cleanLabel = Array.from(stripControlChars(st.xLabel)).slice(0, 24).join('');
		const bytes = encoder.encode(cleanLabel);
		encodedLabels[i] = bytes;
		labelByteSum += 1 + bytes.length;
		const evenNorm = i / (k - 1);
		if (Math.abs(st.xNorm - evenNorm) > 1e-4) hasCustomX = true;
	}

	const subGrainCode =
		sketch.domain === 'duration'
			? sketch.durationGrain === 'ms'
				? 1
				: 0
			: sketch.domain === 'temporal'
				? sketch.temporalGrain === 'minute'
					? 1
					: sketch.temporalGrain === 'second'
						? 2
						: sketch.temporalGrain === 'ms'
							? 3
							: 0
				: 0;
	const flags =
		(domainToCode(sketch.domain) & 0x03) |
		((subGrainCode & 0x03) << 2) |
		(hasCustomX ? 0x10 : 0);

	const stepDataBytes = k * (10 + (hasCustomX ? 2 : 0)) + labelByteSum;
	const buf = new Uint8Array(20 + stepDataBytes);
	const view = new DataView(buf.buffer);
	const cleanYMin = sketch.yMin === 0 ? 0 : sketch.yMin;
	const cleanYMax = sketch.yMax === 0 ? 0 : sketch.yMax;
	buf[0] = FAN_SKETCH_VERSION;
	buf[1] = flags;
	view.setUint16(2, k, true);
	view.setFloat64(4, cleanYMin, true);
	view.setFloat64(12, cleanYMax, true);

	const span = cleanYMax - cleanYMin;
	let pos = 20;
	for (let i = 0; i < k; i++) {
		const st = sketch.steps[i]!;
		let q5 = quantizeKnot(st.p5, cleanYMin, span);
		let q25 = Math.max(q5, quantizeKnot(st.p25, cleanYMin, span));
		let q50 = Math.max(q25, quantizeKnot(st.p50, cleanYMin, span));
		let q75 = Math.max(q50, quantizeKnot(st.p75, cleanYMin, span));
		let q95 = Math.max(q75, quantizeKnot(st.p95, cleanYMin, span));
		q5 = Math.min(FAN_QUANTUM_MAX, q5);
		q25 = Math.min(FAN_QUANTUM_MAX, q25);
		q50 = Math.min(FAN_QUANTUM_MAX, q50);
		q75 = Math.min(FAN_QUANTUM_MAX, q75);
		q95 = Math.min(FAN_QUANTUM_MAX, q95);
		view.setUint16(pos, q5, true);
		view.setUint16(pos + 2, q25, true);
		view.setUint16(pos + 4, q50, true);
		view.setUint16(pos + 6, q75, true);
		view.setUint16(pos + 8, q95, true);
		pos += 10;
		if (hasCustomX) {
			const xq = Math.round(Math.max(0, Math.min(1, st.xNorm)) * 65535);
			view.setUint16(pos, xq, true);
			pos += 2;
		}
		const lbl = encodedLabels[i]!;
		buf[pos] = lbl.length;
		pos += 1;
		buf.set(lbl, pos);
		pos += lbl.length;
	}
	return encodeStandardBase64(buf);
}

export function decodeFanSketchBase64(rawBase64: string): DecodedFanSketch | null {
	const bytes = decodeStandardBase64(rawBase64);
	if (!bytes || bytes.length < 22) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (bytes[0] !== FAN_SKETCH_VERSION) return null;
	const flags = bytes[1]!;
	if ((flags & 0xe0) !== 0) return null;
	const domain = codeToDomain(flags & 0x03);
	if (!domain) return null;
	const subCode = (flags >>> 2) & 0x03;
	if ((domain === 'number' || domain === 'percent') && subCode !== 0) return null;
	if (domain === 'duration' && subCode > 1) return null;
	const hasCustomX = (flags & 0x10) !== 0;

	const k = view.getUint16(2, true);
	if (k < 2 || k > FAN_SKETCH_MAX_STEPS) return null;
	const yMin = view.getFloat64(4, true);
	const yMax = view.getFloat64(12, true);
	if (!Number.isFinite(yMin) || !Number.isFinite(yMax) || yMax < yMin) return null;

	const durationGrain: 'day' | 'ms' = subCode === 1 ? 'ms' : 'day';
	const temporalGrain: 'day' | 'minute' | 'second' | 'ms' =
		subCode === 1 ? 'minute' : subCode === 2 ? 'second' : subCode === 3 ? 'ms' : 'day';

	const decoder = new TextDecoder('utf-8', { fatal: true });
	const span = yMax - yMin;
	const steps = new Array<FanSketchStep>(k);
	let pos = 20;
	let prevX = -1;
	for (let i = 0; i < k; i++) {
		if (pos + 10 + (hasCustomX ? 2 : 0) + 1 > bytes.length) return null;
		const q5 = view.getUint16(pos, true);
		const q25 = view.getUint16(pos + 2, true);
		const q50 = view.getUint16(pos + 4, true);
		const q75 = view.getUint16(pos + 6, true);
		const q95 = view.getUint16(pos + 8, true);
		pos += 10;
		if (q5 > q25 || q25 > q50 || q50 > q75 || q75 > q95 || q95 > FAN_QUANTUM_MAX) {
			return null;
		}
		let xNorm = i / (k - 1);
		if (hasCustomX) {
			xNorm = view.getUint16(pos, true) / 65535;
			pos += 2;
			if (xNorm + 1e-6 < prevX) return null;
			prevX = xNorm;
		}
		const lblLen = bytes[pos]!;
		pos += 1;
		if (lblLen > 96 || pos + lblLen > bytes.length) return null;
		let xLabel: string;
		try {
			xLabel = decoder.decode(bytes.subarray(pos, pos + lblLen));
		} catch {
			return null;
		}
		if (hasControlChars(xLabel)) return null;
		pos += lblLen;

		const unq = (q: number) => (span === 0 ? yMin : yMin + (q / FAN_QUANTUM_MAX) * span);
		steps[i] = Object.freeze({
			xLabel,
			xNorm,
			p5: unq(q5),
			p25: unq(q25),
			p50: unq(q50),
			p75: unq(q75),
			p95: unq(q95),
		});
	}
	if (pos !== bytes.length) return null;

	return Object.freeze({
		domain,
		durationGrain,
		temporalGrain,
		yMin,
		yMax,
		steps: Object.freeze(steps),
	});
}

export class FanSeriesDrop extends Drop {
	public readonly sketch: DecodedFanSketch;
	public readonly base64: string;
	public readonly numberFormat: UncertainNumberFormatDescriptor | null;
	public readonly durationUnit: UncertainDurationUnit;
	public readonly language: string;
	public readonly timeZone: string;
	public readonly referenceTimeMs: number;

	public constructor(params: {
		readonly sketch: DecodedFanSketch;
		readonly base64: string;
		readonly numberFormat?: UncertainNumberFormatDescriptor | null;
		readonly durationUnit?: UncertainDurationUnit;
		readonly language?: string;
		readonly timeZone: string;
		readonly referenceTimeMs: number;
	}) {
		super();
		this.sketch = params.sketch;
		this.base64 = params.base64;
		this.numberFormat = params.numberFormat ?? null;
		this.durationUnit =
			params.durationUnit ?? (params.sketch.durationGrain === 'day' ? 'd' : 'min');
		this.language = params.language ?? 'en';
		this.timeZone = params.timeZone;
		this.referenceTimeMs = params.referenceTimeMs;
	}

	public withNumberFormat(descriptor: UncertainNumberFormatDescriptor): FanSeriesDrop {
		return new FanSeriesDrop({
			sketch: this.sketch,
			base64: this.base64,
			numberFormat: descriptor,
			durationUnit: this.durationUnit,
			language: this.language,
			timeZone: this.timeZone,
			referenceTimeMs: this.referenceTimeMs,
		});
	}

	public formatScalar(val: number): string {
		const d = this.sketch.domain;
		if (d === 'number' || d === 'percent') {
			if (this.numberFormat) return this.numberFormat.format(val === 0 ? 0 : val);
			return formatUncertainCompactNumber(val, d === 'percent', null);
		}
		if (d === 'duration') {
			const msVal = this.sketch.durationGrain === 'day' ? val * MS_PER_DAY : val;
			const u = this.durationUnit;
			if (u === 'd') {
				const span = buildDurationSpanFromScalar(msVal / MS_PER_DAY, 'day');
				return new DurationDrop(span, this.language).toString();
			}
			if (u === 'min' || u === 's' || u === 'ms') {
				const gr = u === 'min' ? 'minute' : u === 's' ? 'second' : 'ms';
				const span = buildDurationSpanFromScalar(msVal, gr);
				return new DurationDrop(span, this.language).toString();
			}
			const unitMs =
				u === 'w'
					? 7 * MS_PER_DAY
					: u === 'mo'
						? MEAN_MONTH_MS
						: u === 'q'
							? DAYS_PER_QUARTER_MEAN * MS_PER_DAY
							: u === 'y'
								? DAYS_PER_YEAR_MEAN * MS_PER_DAY
								: MS_PER_HOUR;
			return `${formatUncertainCompactNumber(msVal / unitMs, false, null)}${u}`;
		}
		const iv = snapTemporalInstantToInterval(
			Math.round(val),
			this.sketch.temporalGrain,
			this.timeZone,
		);
		return TemporalDrop.fromDateInterval(iv, this.timeZone, this.referenceTimeMs).toString();
	}
}
