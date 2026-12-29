import { Drop } from 'liquidjs';
import { type DurationGrain, type DurationSpanValue } from '../search/duration-algebra';
import { DurationDrop } from '../templates/duration-drop';
import {
	computeSampleMean,
	computeSortedQuantile,
	UNCERTAIN_DROP_BRAND_SYMBOL,
	type UncertainLeafSource,
} from './uncertain-provenance';

export function buildDurationSpanFromScalar(val: number, grain: DurationGrain): DurationSpanValue {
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
 * Lifted `UNCERTAIN_SCENARIO_COUNT`-scenario signed timespan distribution (`day` or `ms` scalar samples).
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

	public get p10Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.1);
	}

	public get p25Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.25);
	}

	public get p50Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.5);
	}

	public get p75Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.75);
	}

	public get p80Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.8);
	}

	public get p90Scalar(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.9);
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

	public sampleAt(index: number): DurationDrop {
		return this.wrapDrop(this.samples[index] ?? 0);
	}

	public get mean(): DurationDrop {
		return this.wrapDrop(this.meanScalar);
	}

	public get p5(): DurationDrop {
		return this.wrapDrop(this.p5Scalar);
	}

	public get p10(): DurationDrop {
		return this.wrapDrop(this.p10Scalar);
	}

	public get p25(): DurationDrop {
		return this.wrapDrop(this.p25Scalar);
	}

	public get p50(): DurationDrop {
		return this.wrapDrop(this.p50Scalar);
	}

	public get p75(): DurationDrop {
		return this.wrapDrop(this.p75Scalar);
	}

	public get p80(): DurationDrop {
		return this.wrapDrop(this.p80Scalar);
	}

	public get p90(): DurationDrop {
		return this.wrapDrop(this.p90Scalar);
	}

	public get p95(): DurationDrop {
		return this.wrapDrop(this.p95Scalar);
	}

	public get low(): DurationDrop {
		return this.p5;
	}

	public get high(): DurationDrop {
		return this.p95;
	}

	public get spread(): DurationDrop {
		return this.wrapDrop(Math.max(0, Math.round(this.p95Scalar) - Math.round(this.p5Scalar)));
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
