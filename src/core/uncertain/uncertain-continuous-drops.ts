import { Drop } from 'liquidjs';
import { type DurationGrain, type DurationSpanValue } from '../search/duration-algebra';
import { DurationDrop } from '../templates/duration-drop';
import {
	computeSampleMean,
	computeSortedQuantile,
	type UncertainLeafSource,
} from './uncertain-provenance';

export function applyDecimalRound(n: number, prec: number): number {
	if (!Number.isFinite(n)) return n;
	if (prec === 0) {
		const r = Math.round(n);
		return r === 0 ? 0 : r;
	}
	if (prec > 0) {
		const factor = 10 ** prec;
		if (!Number.isFinite(factor)) return n === 0 ? 0 : n;
		const scaled = n * factor;
		if (!Number.isFinite(scaled)) return n === 0 ? 0 : n;
		const r = Math.round(scaled) / factor;
		return r === 0 ? 0 : r;
	}
	const divisor = 10 ** -prec;
	if (!Number.isFinite(divisor)) return 0;
	const r = Math.round(n / divisor) * divisor;
	return r === 0 ? 0 : r;
}

export function formatUncertainCompactNumber(
	val: number,
	isPercent: boolean,
	quantumPrecision?: number | null,
): string {
	if (isPercent) {
		if (quantumPrecision !== null && quantumPrecision !== undefined) {
			const pct = applyDecimalRound(val * 100, quantumPrecision - 2);
			return `${String(pct === 0 ? 0 : pct)}%`;
		}
		const pct = Number((val * 100).toPrecision(4));
		return `${String(pct === 0 ? 0 : pct)}%`;
	}
	if (quantumPrecision !== null && quantumPrecision !== undefined) {
		const rounded = applyDecimalRound(val, quantumPrecision);
		return String(rounded === 0 ? 0 : rounded);
	}
	const rounded = Math.abs(val) >= 100 ? Math.round(val * 10) / 10 : Number(val.toPrecision(4));
	return String(rounded === 0 ? 0 : rounded);
}

export interface UncertainNumberFormatDescriptor {
	readonly format: (n: number) => string;
	readonly filterSuffix: string;
}

export const UNCERTAIN_DROP_BRAND_SYMBOL = Symbol.for('rhizome.uncertainDropBrand');

/**
 * Lifted `N = 2,000`-scenario floating-point distribution Drop.
 */
export class UncertainNumber extends Drop {
	public readonly [UNCERTAIN_DROP_BRAND_SYMBOL] = true;
	public readonly samples: Float64Array;
	public readonly isPercent: boolean;
	public readonly quantumPrecision: number | null;
	public readonly numberFormat: UncertainNumberFormatDescriptor | null;
	public readonly sources: readonly UncertainLeafSource[];
	private sortedCache: Float64Array | null = null;
	private meanCache: number | null = null;

	public constructor(
		samples: Float64Array,
		options?: {
			readonly isPercent?: boolean;
			readonly quantumPrecision?: number | null;
			readonly numberFormat?: UncertainNumberFormatDescriptor | null;
			readonly sources?: readonly UncertainLeafSource[];
		},
	) {
		super();
		this.samples = samples;
		this.isPercent = options?.isPercent ?? false;
		this.quantumPrecision = options?.quantumPrecision ?? null;
		this.numberFormat = options?.numberFormat ?? null;
		this.sources = options?.sources ?? Object.freeze([]);
	}

	private ensureSorted(): Float64Array {
		if (!this.sortedCache) {
			const copy = new Float64Array(this.samples);
			copy.sort();
			this.sortedCache = copy;
		}
		return this.sortedCache;
	}

	private snapQuantile(raw: number): number {
		if (this.quantumPrecision === null) return raw;
		return applyDecimalRound(raw, this.quantumPrecision);
	}

	public get mean(): number {
		if (this.meanCache === null) {
			this.meanCache = computeSampleMean(this.ensureSorted());
		}
		return this.meanCache;
	}

	public get p5(): number {
		return this.snapQuantile(computeSortedQuantile(this.ensureSorted(), 0.05));
	}

	public get p50(): number {
		return this.snapQuantile(computeSortedQuantile(this.ensureSorted(), 0.5));
	}

	public get p80(): number {
		return this.snapQuantile(computeSortedQuantile(this.ensureSorted(), 0.8));
	}

	public get p95(): number {
		return this.snapQuantile(computeSortedQuantile(this.ensureSorted(), 0.95));
	}

	public get min(): number {
		return this.ensureSorted()[0]!;
	}

	public get max(): number {
		const s = this.ensureSorted();
		return s[s.length - 1]!;
	}

	public override valueOf(): UncertainNumber {
		return this;
	}

	public formatScalarValue(val: number): string {
		if (this.numberFormat !== null) {
			return this.numberFormat.format(val === 0 ? 0 : val);
		}
		return formatUncertainCompactNumber(val, this.isPercent, this.quantumPrecision);
	}

	public override toString(): string {
		return `${this.formatScalarValue(this.p5)} .. ${this.formatScalarValue(this.p95)}`;
	}

	public override liquidMethodMissing(): undefined {
		return undefined;
	}
}

function buildDurationSpanFromScalar(val: number, grain: DurationGrain): DurationSpanValue {
	if (grain === 'day') {
		const days = Math.round(val);
		const normDays = days === 0 ? 0 : days;
		return Object.freeze({
			months: 0,
			days: normDays,
			ms: 0,
			grain: 'day',
			steps: Object.freeze([{ amount: normDays, unit: 'd' as const }]),
			anchor: null,
		});
	}
	const ms = Math.round(val);
	const normMs = ms === 0 ? 0 : ms;
	return Object.freeze({
		months: 0,
		days: 0,
		ms: normMs,
		grain,
		steps: Object.freeze([{ amount: normMs, unit: 'ms' as const }]),
		anchor: null,
	});
}

/**
 * Lifted `N = 2,000`-scenario signed timespan distribution (`day` or `ms` scalar samples).
 */
export class UncertainDuration extends Drop {
	public readonly [UNCERTAIN_DROP_BRAND_SYMBOL] = true;
	public readonly samples: Float64Array;
	public readonly grain: 'day' | 'ms';
	public readonly displayGrain: DurationGrain;
	public readonly language: string;
	public readonly sources: readonly UncertainLeafSource[];
	private sortedCache: Float64Array | null = null;
	private meanCache: number | null = null;

	public constructor(
		samples: Float64Array,
		grain: 'day' | 'ms',
		options?: {
			readonly displayGrain?: DurationGrain;
			readonly language?: string;
			readonly sources?: readonly UncertainLeafSource[];
		},
	) {
		super();
		this.samples = samples;
		this.grain = grain;
		this.displayGrain = options?.displayGrain ?? (grain === 'day' ? 'day' : 'minute');
		this.language = options?.language ?? 'en';
		this.sources = options?.sources ?? Object.freeze([]);
	}

	private ensureSorted(): Float64Array {
		if (!this.sortedCache) {
			const copy = new Float64Array(this.samples);
			copy.sort();
			this.sortedCache = copy;
		}
		return this.sortedCache;
	}

	public get meanScalar(): number {
		if (this.meanCache === null) {
			this.meanCache = computeSampleMean(this.ensureSorted());
		}
		return this.meanCache;
	}

	public get p5Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.05);
	}

	public get p50Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.5);
	}

	public get p80Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.8);
	}

	public get p95Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.95);
	}

	public get minScalar(): number {
		return this.ensureSorted()[0]!;
	}

	public get maxScalar(): number {
		const s = this.ensureSorted();
		return s[s.length - 1]!;
	}

	private wrapDrop(scalar: number): DurationDrop {
		const targetGrain: DurationGrain = this.grain === 'day' ? 'day' : this.displayGrain;
		return new DurationDrop(buildDurationSpanFromScalar(scalar, targetGrain), this.language);
	}

	public get mean(): DurationDrop {
		return this.wrapDrop(this.meanScalar);
	}

	public get p5(): DurationDrop {
		return this.wrapDrop(this.p5Scalar);
	}

	public get p50(): DurationDrop {
		return this.wrapDrop(this.p50Scalar);
	}

	public get p80(): DurationDrop {
		return this.wrapDrop(this.p80Scalar);
	}

	public get p95(): DurationDrop {
		return this.wrapDrop(this.p95Scalar);
	}

	public get min(): DurationDrop {
		return this.wrapDrop(this.minScalar);
	}

	public get max(): DurationDrop {
		return this.wrapDrop(this.maxScalar);
	}

	public override valueOf(): UncertainDuration {
		return this;
	}

	public override toString(): string {
		return `${this.p5.toString()} .. ${this.p95.toString()}`;
	}

	public override liquidMethodMissing(): undefined {
		return undefined;
	}
}
