import { Drop } from 'liquidjs';
import { MS_PER_DAY, MS_PER_MINUTE, MS_PER_SECOND } from '../search/duration-algebra';
import { TemporalDrop } from '../templates/temporal-drop';
import { UNCERTAIN_SCENARIO_COUNT } from './beta-pert';
import {
	formatUncertainCompactNumber,
	UNCERTAIN_DROP_BRAND_SYMBOL,
	UncertainDuration,
	UncertainNumber,
	type UncertainNumberFormatDescriptor,
} from './uncertain-continuous-drops';
import {
	computeSampleMean,
	computeSortedQuantile,
	mergeUncertainLeafSources,
	type UncertainLeafSource,
} from './uncertain-provenance';
import type { UncertainTemporalGrain } from './uncertain-spec';
import { snapTemporalInstantToInterval } from './uncertain-temporal-ops';

export { snapTemporalInstantToInterval };

/**
 * Lifted `N = 2,000`-scenario half-open temporal window distribution `[startMs[i], endMs[i])`.
 */
export class UncertainTemporalInterval extends Drop {
	public readonly [UNCERTAIN_DROP_BRAND_SYMBOL] = true;
	public readonly startMs: Float64Array;
	public readonly endMs: Float64Array;
	public readonly grain: UncertainTemporalGrain;
	public readonly timeZone: string;
	public readonly referenceTimeMs: number;
	public readonly language: string;
	public readonly sources: readonly UncertainLeafSource[];
	private sortedStartCache: Float64Array | null = null;
	private meanStartCache: number | null = null;

	public constructor(init: {
		readonly startMs: Float64Array;
		readonly endMs: Float64Array;
		readonly grain: UncertainTemporalGrain;
		readonly timeZone: string;
		readonly referenceTimeMs?: number;
		readonly language?: string;
		readonly sources?: readonly UncertainLeafSource[];
	}) {
		super();
		this.startMs = init.startMs;
		this.endMs = init.endMs;
		this.grain = init.grain;
		this.timeZone = init.timeZone;
		this.referenceTimeMs = init.referenceTimeMs ?? 0;
		this.language = init.language ?? 'en';
		this.sources = init.sources ?? Object.freeze([]);
	}

	private ensureSortedStart(): Float64Array {
		if (!this.sortedStartCache) {
			const copy = new Float64Array(this.startMs);
			copy.sort();
			this.sortedStartCache = copy;
		}
		return this.sortedStartCache;
	}

	public get meanStartMs(): number {
		if (this.meanStartCache === null) {
			this.meanStartCache = computeSampleMean(this.ensureSortedStart());
		}
		return this.meanStartCache;
	}

	public get p5StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.05);
	}

	public get p50StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.5);
	}

	public get p80StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.8);
	}

	public get p95StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.95);
	}

	public get minStartMs(): number {
		return this.ensureSortedStart()[0]!;
	}

	public get maxStartMs(): number {
		const s = this.ensureSortedStart();
		return s[s.length - 1]!;
	}

	private wrapTemporalDrop(ms: number): TemporalDrop {
		const interval = snapTemporalInstantToInterval(ms, this.grain, this.timeZone);
		return TemporalDrop.fromDateInterval(interval, this.timeZone, this.referenceTimeMs);
	}

	public get mean(): TemporalDrop {
		return this.wrapTemporalDrop(this.meanStartMs);
	}

	public get p5(): TemporalDrop {
		return this.wrapTemporalDrop(this.p5StartMs);
	}

	public get p50(): TemporalDrop {
		return this.wrapTemporalDrop(this.p50StartMs);
	}

	public get p80(): TemporalDrop {
		return this.wrapTemporalDrop(this.p80StartMs);
	}

	public get p95(): TemporalDrop {
		return this.wrapTemporalDrop(this.p95StartMs);
	}

	public get min(): TemporalDrop {
		return this.wrapTemporalDrop(this.minStartMs);
	}

	public get max(): TemporalDrop {
		return this.wrapTemporalDrop(this.maxStartMs);
	}

	public get start(): UncertainTemporalInterval {
		const width =
			this.grain === 'day'
				? MS_PER_DAY
				: this.grain === 'ms'
					? 1
					: this.grain === 'second'
						? MS_PER_SECOND
						: MS_PER_MINUTE;
		const ends = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			ends[i] = this.startMs[i]! + width;
		}
		return new UncertainTemporalInterval({
			startMs: this.startMs,
			endMs: ends,
			grain: this.grain,
			timeZone: this.timeZone,
			referenceTimeMs: this.referenceTimeMs,
			language: this.language,
			sources: this.sources,
		});
	}

	public get end(): UncertainTemporalInterval {
		const width =
			this.grain === 'day'
				? MS_PER_DAY
				: this.grain === 'ms'
					? 1
					: this.grain === 'second'
						? MS_PER_SECOND
						: MS_PER_MINUTE;
		const starts = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			starts[i] = this.endMs[i]! - width;
		}
		return new UncertainTemporalInterval({
			startMs: starts,
			endMs: this.endMs,
			grain: this.grain,
			timeZone: this.timeZone,
			referenceTimeMs: this.referenceTimeMs,
			language: this.language,
			sources: this.sources,
		});
	}

	public get duration(): UncertainDuration {
		const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		if (this.grain === 'day') {
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
				out[i] = Math.round((this.endMs[i]! - this.startMs[i]!) / MS_PER_DAY);
			}
			return new UncertainDuration(out, 'day', {
				language: this.language,
				sources: this.sources,
			});
		}
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			out[i] = this.endMs[i]! - this.startMs[i]!;
		}
		return new UncertainDuration(out, 'ms', {
			displayGrain: this.grain,
			language: this.language,
			sources: this.sources,
		});
	}

	public override valueOf(): UncertainTemporalInterval {
		return this;
	}

	public override toString(): string {
		return `${this.p5.toString()} .. ${this.p95.toString()}`;
	}

	public override liquidMethodMissing(): undefined {
		return undefined;
	}
}

/**
 * Lifted `N = 2,000`-scenario closed numeric interval distribution `[lowSamples[i], highSamples[i]]`.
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

	public get min(): number {
		return this.start.min;
	}

	public get max(): number {
		return this.end.max;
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
