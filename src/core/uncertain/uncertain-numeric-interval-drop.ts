import { Drop } from 'liquidjs';
import {
	formatUncertainCompactNumber,
	UncertainNumber,
	type UncertainNumberFormatDescriptor,
} from './uncertain-continuous-drops';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import {
	mergeUncertainLeafSources,
	UNCERTAIN_DROP_BRAND_SYMBOL,
	type UncertainLeafSource,
} from './uncertain-provenance';

/**
 * Lifted `UNCERTAIN_SCENARIO_COUNT`-scenario closed numeric interval distribution
 * `[lowSamples[i], highSamples[i]]`.
 */
export class UncertainNumericInterval extends Drop {
	public readonly [UNCERTAIN_DROP_BRAND_SYMBOL] = true;
	public readonly lowSamples: Float64Array;
	public readonly highSamples: Float64Array;
	public readonly isPercent: boolean;
	public readonly quantumPrecision: number | null;
	public readonly numberFormat: UncertainNumberFormatDescriptor | null;
	public readonly sources: readonly UncertainLeafSource[];
	private startCache: UncertainNumber | null = null;
	private endCache: UncertainNumber | null = null;
	private durationCache: UncertainNumber | null = null;
	private midpointCache: Float64Array | null = null;

	public constructor(
		lowSamples: Float64Array,
		highSamples: Float64Array,
		options?: {
			readonly isPercent?: boolean;
			readonly quantumPrecision?: number | null;
			readonly numberFormat?: UncertainNumberFormatDescriptor | null;
			readonly sources?: readonly UncertainLeafSource[];
		},
	) {
		super();
		this.lowSamples = lowSamples;
		this.highSamples = highSamples;
		this.isPercent = options?.isPercent ?? false;
		this.quantumPrecision = options?.quantumPrecision ?? null;
		this.numberFormat = options?.numberFormat ?? null;
		this.sources = options?.sources ?? Object.freeze([]);
	}

	public get start(): UncertainNumber {
		if (!this.startCache) {
			this.startCache = new UncertainNumber(this.lowSamples, {
				isPercent: this.isPercent,
				quantumPrecision: this.quantumPrecision,
				numberFormat: this.numberFormat,
				sources: this.sources,
			});
		}
		return this.startCache;
	}

	public get end(): UncertainNumber {
		if (!this.endCache) {
			this.endCache = new UncertainNumber(this.highSamples, {
				isPercent: this.isPercent,
				quantumPrecision: this.quantumPrecision,
				numberFormat: this.numberFormat,
				sources: this.sources,
			});
		}
		return this.endCache;
	}

	public get duration(): UncertainNumber {
		if (!this.durationCache) {
			const diff = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
				const d = this.highSamples[i]! - this.lowSamples[i]!;
				diff[i] = d === 0 ? 0 : d;
			}
			this.durationCache = new UncertainNumber(diff, {
				isPercent: this.isPercent,
				quantumPrecision: this.quantumPrecision,
				numberFormat: this.numberFormat,
				sources: this.sources,
			});
		}
		return this.durationCache;
	}

	public get width(): UncertainNumber {
		return this.duration;
	}

	public get spread(): number {
		const d = this.end.p95 - this.start.p5;
		return d <= 0 ? 0 : d;
	}

	public get min(): number {
		return this.start.min;
	}

	public get max(): number {
		return this.end.max;
	}

	public get midpointSamples(): Float64Array {
		if (!this.midpointCache) {
			const mid = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
				mid[i] = (this.lowSamples[i]! + this.highSamples[i]!) / 2;
			}
			this.midpointCache = mid;
		}
		return this.midpointCache;
	}

	public override valueOf(): UncertainNumericInterval {
		return this;
	}

	public formatScalarValue(val: number): string {
		if (this.numberFormat !== null) {
			return this.numberFormat.format(val === 0 ? 0 : val);
		}
		return formatUncertainCompactNumber(val, this.isPercent, this.quantumPrecision);
	}

	public override toString(): string {
		return `${this.formatScalarValue(this.start.p5)} .. ${this.formatScalarValue(this.end.p95)}`;
	}

	public override liquidMethodMissing(): undefined {
		return undefined;
	}

	public sampleAt(index: number): { readonly start: number; readonly end: number } {
		const lo = this.lowSamples[index] ?? 0;
		const hi = this.highSamples[index] ?? lo;
		return { start: Math.min(lo, hi), end: Math.max(lo, hi) };
	}

	public static fromEndpoints(
		start: UncertainNumber,
		end: UncertainNumber,
	): UncertainNumericInterval {
		return new UncertainNumericInterval(start.samples, end.samples, {
			isPercent: start.isPercent && end.isPercent,
			sources: mergeUncertainLeafSources(start.sources, end.sources),
		});
	}
}
