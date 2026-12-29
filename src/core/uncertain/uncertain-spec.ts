import { calibratePert90, calibrateUniform90, fillSortedRangeQuantiles } from './beta-pert';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';

export type UncertainDomain = 'boolean' | 'number' | 'duration' | 'date' | 'datetime';

export type UncertainTemporalGrain = 'day' | 'minute' | 'second' | 'ms';

export type UncertainDurationUnit = 'y' | 'q' | 'mo' | 'w' | 'd' | 'h' | 'min' | 's' | 'ms';

const DOMAIN_CODES: readonly UncertainDomain[] = Object.freeze([
	'boolean',
	'number',
	'duration',
	'date',
	'datetime',
]);

const TEMPORAL_GRAINS: readonly UncertainTemporalGrain[] = Object.freeze([
	'day',
	'minute',
	'second',
	'ms',
]);

const DURATION_UNITS: readonly UncertainDurationUnit[] = Object.freeze([
	'y',
	'q',
	'mo',
	'w',
	'd',
	'h',
	'min',
	's',
	'ms',
]);

const FLAG_IS_PERCENT = 1 << 0;
const FLAG_HAS_MIN_WALL = 1 << 1;
const FLAG_HAS_MAX_WALL = 1 << 2;

export interface UncertainSpecInit {
	readonly domain: UncertainDomain;
	readonly arity: 1 | 2 | 3;
	readonly min: number | null;
	readonly low: number;
	readonly likely: number | null;
	readonly high: number;
	readonly max: number | null;
	readonly isPercent?: boolean;
	readonly temporalGrain?: UncertainTemporalGrain;
	readonly durationUnit?: UncertainDurationUnit;
	readonly durationGrain?: 'day' | 'ms';
}

const momentScratch = new Float64Array(UNCERTAIN_SCENARIO_COUNT);

function encodeDomain(domain: UncertainDomain): number {
	const idx = DOMAIN_CODES.indexOf(domain);
	return idx >= 0 ? idx : 1;
}

function encodeSubKind(init: UncertainSpecInit): number {
	if (init.domain === 'date' || init.domain === 'datetime') {
		const idx = TEMPORAL_GRAINS.indexOf(
			init.temporalGrain ?? (init.domain === 'date' ? 'day' : 'minute'),
		);
		return idx >= 0 ? idx : 0;
	}
	if (init.domain === 'duration') {
		const unitIdx = DURATION_UNITS.indexOf(init.durationUnit ?? 'd');
		const grainBit = init.durationGrain === 'ms' ? 16 : 0;
		return (unitIdx >= 0 ? unitIdx : 4) | grainBit;
	}
	return 0;
}

/**
 * Compact, immutable `48`-byte parametric uncertain value descriptor stored at rest
 * in `NormalizedDocumentCache` (`byteLength === 48`, zero sample arrays at rest):
 * `[0..15]` `Float64` `(trueLow, span)`, `[16..43]` `Float32[7]` normalized bounds/moments,
 * `[44..47]` `Uint32` packed `(domain, arity, flags, subKind)`.
 */
export class UncertainSpec {
	public readonly buffer: ArrayBuffer;

	public constructor(bufferOrInit: ArrayBuffer | UncertainSpecInit) {
		if (bufferOrInit instanceof ArrayBuffer) {
			if (bufferOrInit.byteLength !== 48) {
				throw new RangeError(
					`UncertainSpec buffer must be 48 bytes (got ${String(bufferOrInit.byteLength)})`,
				);
			}
			this.buffer = bufferOrInit;
			return;
		}
		this.buffer = UncertainSpec.pack(bufferOrInit);
	}

	private static pack(init: UncertainSpecInit): ArrayBuffer {
		const buf = new ArrayBuffer(48);
		const view = new DataView(buf);

		if (init.domain === 'boolean') {
			const p = Math.min(1, Math.max(0, init.low));
			const k = Math.round(p * UNCERTAIN_SCENARIO_COUNT);
			const exactMean = k / UNCERTAIN_SCENARIO_COUNT;
			const exactVar = exactMean * (1 - exactMean);
			view.setFloat64(0, exactMean, true);
			view.setFloat64(8, 1, true);
			view.setFloat32(16, 0, true);
			view.setFloat32(20, exactMean, true);
			view.setFloat32(24, exactMean, true);
			view.setFloat32(28, exactMean, true);
			view.setFloat32(32, 1, true);
			view.setFloat32(36, exactMean, true);
			view.setFloat32(40, Math.sqrt(exactVar), true);
			const header = encodeDomain('boolean') | (1 << 3) | (FLAG_IS_PERCENT << 5);
			view.setUint32(44, header >>> 0, true);
			return buf;
		}

		const cal =
			init.arity === 3 && init.likely !== null
				? calibratePert90(init.low, init.likely, init.high)
				: calibrateUniform90(init.low, init.high);

		const trueLow = cal.trueLow;
		const span = cal.trueHigh - cal.trueLow;
		const invSpan = span > 0 ? 1 / span : 0;

		const hasMinWall = init.min !== null && Number.isFinite(init.min);
		const hasMaxWall = init.max !== null && Number.isFinite(init.max);
		const minNorm =
			hasMinWall && init.min !== null
				? (init.min - trueLow) * invSpan
				: Number.NEGATIVE_INFINITY;
		const lowNorm = (init.low - trueLow) * invSpan;
		const likelyVal =
			init.arity === 3 && init.likely !== null ? init.likely : (init.low + init.high) * 0.5;
		const likelyNorm = (likelyVal - trueLow) * invSpan;
		const highNorm = (init.high - trueLow) * invSpan;
		const maxNorm =
			hasMaxWall && init.max !== null
				? (init.max - trueLow) * invSpan
				: Number.POSITIVE_INFINITY;

		const clipsLower = hasMinWall && init.min !== null && init.min > cal.trueLow;
		const clipsUpper = hasMaxWall && init.max !== null && init.max < cal.trueHigh;

		let meanNorm: number;
		let stdNorm: number;
		if (!clipsLower && !clipsUpper) {
			const v = cal.v;
			const w = cal.w;
			const vw = v + w;
			meanNorm = v / vw;
			stdNorm = Math.sqrt((v * w) / (vw * vw * (vw + 1)));
		} else {
			fillSortedRangeQuantiles(
				0,
				1,
				cal.v,
				cal.w,
				hasMinWall ? minNorm : Number.NEGATIVE_INFINITY,
				hasMaxWall ? maxNorm : Number.POSITIVE_INFINITY,
				momentScratch,
			);
			let sum = 0;
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
				sum += momentScratch[i]!;
			}
			meanNorm = sum / UNCERTAIN_SCENARIO_COUNT;
			let sq = 0;
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
				const d = momentScratch[i]! - meanNorm;
				sq += d * d;
			}
			stdNorm = Math.sqrt(sq / UNCERTAIN_SCENARIO_COUNT);
		}

		view.setFloat64(0, trueLow, true);
		view.setFloat64(8, span, true);
		view.setFloat32(16, minNorm, true);
		view.setFloat32(20, lowNorm, true);
		view.setFloat32(24, likelyNorm, true);
		view.setFloat32(28, highNorm, true);
		view.setFloat32(32, maxNorm, true);
		view.setFloat32(36, meanNorm, true);
		view.setFloat32(40, stdNorm, true);

		let flags = 0;
		if (init.isPercent) flags |= FLAG_IS_PERCENT;
		if (hasMinWall) flags |= FLAG_HAS_MIN_WALL;
		if (hasMaxWall) flags |= FLAG_HAS_MAX_WALL;

		const vScaled =
			init.arity === 3
				? Math.min(65535, Math.max(0, Math.round(((cal.v - 1) / 4) * 65535)))
				: 0;
		const header =
			encodeDomain(init.domain) |
			((init.arity & 3) << 3) |
			((flags & 7) << 5) |
			((encodeSubKind(init) & 31) << 8) |
			((vScaled & 0xffff) << 16);
		view.setUint32(44, header >>> 0, true);
		return buf;
	}

	public get byteLength(): number {
		return this.buffer.byteLength;
	}

	private get header(): number {
		return new DataView(this.buffer).getUint32(44, true);
	}

	public get domain(): UncertainDomain {
		return DOMAIN_CODES[this.header & 7] ?? 'number';
	}

	public get arity(): 1 | 2 | 3 {
		const a = (this.header >>> 3) & 3;
		return a === 1 ? 1 : a === 3 ? 3 : 2;
	}

	public get isPercent(): boolean {
		return Boolean((this.header >>> 5) & 7 & FLAG_IS_PERCENT);
	}

	public get hasMinWall(): boolean {
		return Boolean((this.header >>> 5) & 7 & FLAG_HAS_MIN_WALL);
	}

	public get hasMaxWall(): boolean {
		return Boolean((this.header >>> 5) & 7 & FLAG_HAS_MAX_WALL);
	}

	public get temporalGrain(): UncertainTemporalGrain {
		const sub = (this.header >>> 8) & 31;
		return TEMPORAL_GRAINS[sub & 3] ?? 'day';
	}

	public get durationUnit(): UncertainDurationUnit {
		const sub = (this.header >>> 8) & 31;
		return DURATION_UNITS[sub & 15] ?? 'd';
	}

	public get durationGrain(): 'day' | 'ms' {
		const sub = (this.header >>> 8) & 31;
		return sub & 16 ? 'ms' : 'day';
	}

	public get trueLow(): number {
		return new DataView(this.buffer).getFloat64(0, true);
	}

	public get span(): number {
		return new DataView(this.buffer).getFloat64(8, true);
	}

	public get trueHigh(): number {
		if (this.domain === 'boolean') return 1;
		return this.trueLow + this.span;
	}

	public get min(): number {
		if (this.domain === 'boolean') return 0;
		if (!this.hasMinWall) return Number.NEGATIVE_INFINITY;
		const view = new DataView(this.buffer);
		return view.getFloat64(0, true) + view.getFloat32(16, true) * view.getFloat64(8, true);
	}

	public get low(): number {
		const view = new DataView(this.buffer);
		if (this.domain === 'boolean') return view.getFloat64(0, true);
		return view.getFloat64(0, true) + view.getFloat32(20, true) * view.getFloat64(8, true);
	}

	public get likely(): number | null {
		if (this.arity !== 3) return null;
		const view = new DataView(this.buffer);
		return view.getFloat64(0, true) + view.getFloat32(24, true) * view.getFloat64(8, true);
	}

	public get high(): number {
		const view = new DataView(this.buffer);
		if (this.domain === 'boolean') return view.getFloat64(0, true);
		return view.getFloat64(0, true) + view.getFloat32(28, true) * view.getFloat64(8, true);
	}

	public get max(): number {
		if (this.domain === 'boolean') return 1;
		if (!this.hasMaxWall) return Number.POSITIVE_INFINITY;
		const view = new DataView(this.buffer);
		return view.getFloat64(0, true) + view.getFloat32(32, true) * view.getFloat64(8, true);
	}

	public get v(): number {
		if (this.arity !== 3) return 1;
		const view = new DataView(this.buffer);
		const likelyNorm = view.getFloat32(24, true);
		const clampedM = Math.min(1 - 1e-6, Math.max(1e-6, likelyNorm));
		return 1 + 4 * clampedM;
	}

	public get w(): number {
		if (this.arity !== 3) return 1;
		return 6 - this.v;
	}

	public get mean(): number {
		const view = new DataView(this.buffer);
		if (this.domain === 'boolean') return view.getFloat64(0, true);
		return view.getFloat64(0, true) + view.getFloat32(36, true) * view.getFloat64(8, true);
	}

	public get variance(): number {
		const view = new DataView(this.buffer);
		const stdNorm = view.getFloat32(40, true);
		if (this.domain === 'boolean') return stdNorm * stdNorm;
		const s = view.getFloat64(8, true);
		const std = stdNorm * s;
		return std * std;
	}

	public get effectiveLow(): number {
		if (this.domain === 'boolean') return this.low > 0 && this.low < 1 ? 0 : this.low;
		return Math.max(this.min, this.trueLow);
	}

	public get effectiveHigh(): number {
		if (this.domain === 'boolean') return this.low > 0 && this.low < 1 ? 1 : this.low;
		return Math.min(this.max, this.trueHigh);
	}
}

export function isUncertainSpec(val: unknown): val is UncertainSpec {
	return val instanceof UncertainSpec;
}
