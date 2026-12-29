import { Drop } from 'liquidjs';
import {
	MS_PER_DAY,
	MS_PER_MINUTE,
	MS_PER_SECOND,
	subtractDateIntervals,
} from '../search/duration-algebra';
import { DurationDrop } from '../templates/duration-drop';
import { TemporalDrop } from '../templates/temporal-drop';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import { buildDurationSpanFromScalar, UncertainDuration } from './uncertain-continuous-drops';
import { UncertainNumericInterval } from './uncertain-numeric-interval-drop';
import {
	computeSampleMean,
	computeSortedQuantile,
	UNCERTAIN_DROP_BRAND_SYMBOL,
	type UncertainLeafSource,
} from './uncertain-provenance';
import type { UncertainTemporalGrain } from './uncertain-spec';
import { snapTemporalInstantToInterval } from './uncertain-temporal-ops';

export { snapTemporalInstantToInterval, UncertainNumericInterval };

/**
 * Lifted `UNCERTAIN_SCENARIO_COUNT`-scenario half-open temporal window distribution
 * `[startMs[i], endMs[i])`.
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

	public get p10StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.1);
	}

	public get p25StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.25);
	}

	public get p50StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.5);
	}

	public get p75StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.75);
	}

	public get p80StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.8);
	}

	public get p90StartMs(): number {
		return computeSortedQuantile(this.ensureSortedStart(), 0.9);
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

	public sampleAt(index: number): TemporalDrop {
		const startSnap = snapTemporalInstantToInterval(
			this.startMs[index] ?? 0,
			this.grain,
			this.timeZone,
		);
		const rawEnd = this.endMs[index] ?? startSnap.end;
		if (rawEnd <= startSnap.end) {
			return TemporalDrop.fromDateInterval(startSnap, this.timeZone, this.referenceTimeMs);
		}
		const endLast = snapTemporalInstantToInterval(rawEnd - 1, this.grain, this.timeZone);
		const finalEnd = Math.max(startSnap.end, endLast.end);
		const raw =
			startSnap.raw === endLast.raw ? startSnap.raw : `${startSnap.raw}..${endLast.raw}`;
		return TemporalDrop.fromDateInterval(
			Object.freeze({ start: startSnap.start, end: finalEnd, grain: this.grain, raw }),
			this.timeZone,
			this.referenceTimeMs,
		);
	}

	public get mean(): TemporalDrop {
		return this.wrapTemporalDrop(this.meanStartMs);
	}

	public get p5(): TemporalDrop {
		return this.wrapTemporalDrop(this.p5StartMs);
	}

	public get p10(): TemporalDrop {
		return this.wrapTemporalDrop(this.p10StartMs);
	}

	public get p25(): TemporalDrop {
		return this.wrapTemporalDrop(this.p25StartMs);
	}

	public get p50(): TemporalDrop {
		return this.wrapTemporalDrop(this.p50StartMs);
	}

	public get p75(): TemporalDrop {
		return this.wrapTemporalDrop(this.p75StartMs);
	}

	public get p80(): TemporalDrop {
		return this.wrapTemporalDrop(this.p80StartMs);
	}

	public get p90(): TemporalDrop {
		return this.wrapTemporalDrop(this.p90StartMs);
	}

	public get p95(): TemporalDrop {
		return this.wrapTemporalDrop(this.p95StartMs);
	}

	public get low(): TemporalDrop {
		return this.p5;
	}

	public get high(): TemporalDrop {
		return this.p95;
	}

	public get spread(): DurationDrop {
		const hiInt = snapTemporalInstantToInterval(this.p95StartMs, this.grain, this.timeZone);
		const loInt = snapTemporalInstantToInterval(this.p5StartMs, this.grain, this.timeZone);
		const diff = subtractDateIntervals(hiInt, loInt, this.timeZone);
		if (diff) {
			return new DurationDrop(diff, this.language);
		}
		const deltaMs = Math.max(0, this.p95StartMs - this.p5StartMs);
		if (this.grain === 'day') {
			return new DurationDrop(
				buildDurationSpanFromScalar(deltaMs / MS_PER_DAY, 'day'),
				this.language,
			);
		}
		return new DurationDrop(buildDurationSpanFromScalar(deltaMs, this.grain), this.language);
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

	public get width(): UncertainDuration {
		return this.duration;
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
