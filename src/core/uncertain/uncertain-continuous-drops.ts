import { Drop } from 'liquidjs';
import {
	computeSampleMean,
	computeSortedQuantile,
	UNCERTAIN_DROP_BRAND_SYMBOL,
	type UncertainLeafSource,
} from './uncertain-provenance';

export { UNCERTAIN_DROP_BRAND_SYMBOL };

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

/**
 * Lifted `UNCERTAIN_SCENARIO_COUNT`-scenario floating-point distribution Drop.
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

	private snapQuantile(p: number): number {
		const raw = computeSortedQuantile(this.ensureSorted(), p);
		return this.quantumPrecision === null ? raw : applyDecimalRound(raw, this.quantumPrecision);
	}

	public get mean(): number {
		if (this.meanCache === null) {
			this.meanCache = computeSampleMean(this.ensureSorted());
		}
		return this.meanCache;
	}

	public get p5(): number {
		return this.snapQuantile(0.05);
	}

	public get p10(): number {
		return this.snapQuantile(0.1);
	}

	public get p25(): number {
		return this.snapQuantile(0.25);
	}

	public get p50(): number {
		return this.snapQuantile(0.5);
	}

	public get p75(): number {
		return this.snapQuantile(0.75);
	}

	public get p80(): number {
		return this.snapQuantile(0.8);
	}

	public get p90(): number {
		return this.snapQuantile(0.9);
	}

	public get p95(): number {
		return this.snapQuantile(0.95);
	}

	public get low(): number {
		return this.p5;
	}

	public get high(): number {
		return this.p95;
	}

	public get spread(): number {
		const raw = this.p95 - this.p5;
		if (raw <= 0) return 0;
		return this.quantumPrecision === null ? raw : applyDecimalRound(raw, this.quantumPrecision);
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

	public sampleAt(index: number): number {
		const v = this.samples[index] ?? 0;
		return v === 0 ? 0 : v;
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

export { buildDurationSpanFromScalar, UncertainDuration } from './uncertain-duration-drop';
