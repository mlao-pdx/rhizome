import { Drop } from 'liquidjs';
import { type DurationGrain, type DurationSpanValue } from '../search/duration-algebra';
import { DurationDrop } from '../templates/duration-drop';
import {
	computeSampleMean,
	computeSortedQuantile,
	type UncertainLeafSource,
} from './uncertain-provenance';

function formatCompactNumber(val: number, isPercent: boolean): string {
	if (isPercent) {
		const pct = Number((val * 100).toPrecision(4));
		return `${String(pct)}%`;
	}
	const rounded = Math.abs(val) >= 100 ? Math.round(val * 10) / 10 : Number(val.toPrecision(4));
	return String(rounded === 0 ? 0 : rounded);
}

export const UNCERTAIN_DROP_BRAND_SYMBOL = Symbol.for('rhizome.uncertainDropBrand');

/**
 * Lifted `N = 2,000`-scenario floating-point distribution Drop.
 */
export class UncertainNumber extends Drop {
	public readonly [UNCERTAIN_DROP_BRAND_SYMBOL] = true;
	public readonly samples: Float64Array;
	public readonly isPercent: boolean;
	public readonly sources: readonly UncertainLeafSource[];
	private sortedCache: Float64Array | null = null;
	private meanCache: number | null = null;

	public constructor(
		samples: Float64Array,
		options?: {
			readonly isPercent?: boolean;
			readonly sources?: readonly UncertainLeafSource[];
		},
	) {
		super();
		this.samples = samples;
		this.isPercent = options?.isPercent ?? false;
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

	public get mean(): number {
		if (this.meanCache === null) {
			this.meanCache = computeSampleMean(this.ensureSorted());
		}
		return this.meanCache;
	}

	public get p5(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.05);
	}

	public get p50(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.5);
	}

	public get p80(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.8);
	}

	public get p95(): number {
		return computeSortedQuantile(this.ensureSorted(), 0.95);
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

	public override toString(): string {
		return `${formatCompactNumber(this.p5, this.isPercent)} .. ${formatCompactNumber(this.p95, this.isPercent)}`;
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
