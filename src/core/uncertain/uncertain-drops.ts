import { Drop } from 'liquidjs';
import { MS_PER_MINUTE, MS_PER_SECOND } from '../search/duration-algebra';
import type { Truth4VL } from '../search/epistemic-4vl';
import {
	formatUncertainSeedKey,
	hashUncertainSeedTuple,
	materializeBernoulliMask,
	materializeSpecSamples,
	type UncertainSeedTuple,
} from './qmc-shuffle';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import { UncertainDuration, UncertainNumber } from './uncertain-continuous-drops';
import {
	snapTemporalInstantToInterval,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from './uncertain-interval-drops';
import {
	computeSampleVariance,
	mergeUncertainLeafSources,
	UNCERTAIN_DROP_BRAND_SYMBOL,
	type UncertainLeafSource,
} from './uncertain-provenance';
import type { UncertainSpec } from './uncertain-spec';

export { UncertainDuration, UncertainNumber, UncertainNumericInterval, UncertainTemporalInterval };

/**
 * Lifted `UNCERTAIN_SCENARIO_COUNT`-scenario boolean outcome Drop carrying a
 * `Uint8Array(UNCERTAIN_SCENARIO_COUNT)` bitmask, 4-bucket geometric breakdown
 * (`{ match, earlyOnly, lateOnly, spansBoth }` summing to `1.0`), `tieBreakStrict` parity flag
 * (toggled by `not` / `!=` so `eval4VL(not expr) === not4VL(eval4VL(expr))` across all
 * `UNCERTAIN_SCENARIO_COUNT + 1` match counts `0..UNCERTAIN_SCENARIO_COUNT`), and leaf provenance.
 */
export class UncertainBoolean extends Drop {
	public readonly [UNCERTAIN_DROP_BRAND_SYMBOL] = true;
	public readonly mask: Uint8Array;
	public readonly matchCount: number;
	public readonly earlyCount: number;
	public readonly lateCount: number;
	public readonly bothCount: number;
	public readonly tieBreakStrict: boolean;
	public readonly sources: readonly UncertainLeafSource[];

	public constructor(init: {
		readonly mask: Uint8Array;
		readonly matchCount?: number;
		readonly earlyCount?: number;
		readonly lateCount?: number;
		readonly bothCount?: number;
		readonly tieBreakStrict?: boolean;
		readonly sources?: readonly UncertainLeafSource[];
	}) {
		super();
		this.mask = init.mask;
		let mc = init.matchCount;
		if (mc === undefined) {
			mc = 0;
			for (let i = 0; i < init.mask.length; i++) {
				if (init.mask[i]! !== 0) mc++;
			}
		}
		this.matchCount = mc;
		const nonMatch = UNCERTAIN_SCENARIO_COUNT - mc;
		if (
			init.earlyCount !== undefined &&
			init.lateCount !== undefined &&
			init.bothCount !== undefined &&
			init.earlyCount + init.lateCount + init.bothCount === nonMatch
		) {
			this.earlyCount = init.earlyCount;
			this.lateCount = init.lateCount;
			this.bothCount = init.bothCount;
		} else {
			this.earlyCount = nonMatch;
			this.lateCount = 0;
			this.bothCount = 0;
		}
		this.tieBreakStrict = init.tieBreakStrict ?? false;
		this.sources = init.sources ?? Object.freeze([]);
	}

	public static constant(val: boolean): UncertainBoolean {
		const mask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
		if (val) mask.fill(1);
		return new UncertainBoolean({
			mask,
			matchCount: val ? UNCERTAIN_SCENARIO_COUNT : 0,
			earlyCount: val ? 0 : UNCERTAIN_SCENARIO_COUNT,
			lateCount: 0,
			bothCount: 0,
			tieBreakStrict: false,
		});
	}

	public get match(): number {
		return this.matchCount / UNCERTAIN_SCENARIO_COUNT;
	}

	public get true(): number {
		return this.match;
	}

	public get false(): number {
		return (UNCERTAIN_SCENARIO_COUNT - this.matchCount) / UNCERTAIN_SCENARIO_COUNT;
	}

	public get early(): number {
		return this.earlyCount / UNCERTAIN_SCENARIO_COUNT;
	}

	public get earlyOnly(): number {
		return this.early;
	}

	public get late(): number {
		return this.lateCount / UNCERTAIN_SCENARIO_COUNT;
	}

	public get lateOnly(): number {
		return this.late;
	}

	public get both(): number {
		return this.bothCount / UNCERTAIN_SCENARIO_COUNT;
	}

	public get spansBoth(): number {
		return this.both;
	}

	/**
	 * Collapses a bare `UncertainBoolean` at `>= 50%` (`matchCount >= UNCERTAIN_SCENARIO_COUNT / 2`,
	 * or `>` when `tieBreakStrict` is odd under `not`), preserving
	 * `eval4VL(not expr) === not4VL(eval4VL(expr))` across all `0..UNCERTAIN_SCENARIO_COUNT` counts.
	 */
	public collapseTo4VL(): Truth4VL {
		const half = UNCERTAIN_SCENARIO_COUNT >>> 1;
		const isTrue = this.tieBreakStrict ? this.matchCount > half : this.matchCount >= half;
		return isTrue ? 'TRUE' : 'FALSE';
	}

	public isBorderline(): boolean {
		return (
			this.matchCount * 5 >= UNCERTAIN_SCENARIO_COUNT * 2 &&
			this.matchCount * 5 <= UNCERTAIN_SCENARIO_COUNT * 3
		);
	}

	public not(): UncertainBoolean {
		const out = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			out[i] = this.mask[i]! === 0 ? 1 : 0;
		}
		const newMatch = UNCERTAIN_SCENARIO_COUNT - this.matchCount;
		return new UncertainBoolean({
			mask: out,
			matchCount: newMatch,
			earlyCount: this.matchCount,
			lateCount: 0,
			bothCount: 0,
			tieBreakStrict: !this.tieBreakStrict,
			sources: this.sources,
		});
	}

	public and(other: UncertainBoolean): UncertainBoolean {
		const out = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
		let mc = 0;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const v = this.mask[i]! !== 0 && other.mask[i]! !== 0 ? 1 : 0;
			out[i] = v;
			mc += v;
		}
		return new UncertainBoolean({
			mask: out,
			matchCount: mc,
			tieBreakStrict: this.tieBreakStrict && other.tieBreakStrict,
			sources: mergeUncertainLeafSources(this.sources, other.sources),
		});
	}

	public or(other: UncertainBoolean): UncertainBoolean {
		const out = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
		let mc = 0;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const v = this.mask[i]! !== 0 || other.mask[i]! !== 0 ? 1 : 0;
			out[i] = v;
			mc += v;
		}
		return new UncertainBoolean({
			mask: out,
			matchCount: mc,
			tieBreakStrict: this.tieBreakStrict || other.tieBreakStrict,
			sources: mergeUncertainLeafSources(this.sources, other.sources),
		});
	}

	public sampleAt(index: number): boolean {
		return (this.mask[index] ?? 0) !== 0;
	}

	public override valueOf(): UncertainBoolean {
		return this;
	}

	public override toString(): string {
		const pct = Math.round(this.match * 1000) / 10;
		return `${String(pct)}%`;
	}

	public override liquidMethodMissing(): undefined {
		return undefined;
	}
}

export type AnyUncertainDrop =
	| UncertainNumber
	| UncertainDuration
	| UncertainTemporalInterval
	| UncertainNumericInterval
	| UncertainBoolean;

export function isAnyUncertainDrop(val: unknown): val is AnyUncertainDrop {
	return (
		val instanceof UncertainNumber ||
		val instanceof UncertainDuration ||
		val instanceof UncertainTemporalInterval ||
		val instanceof UncertainNumericInterval ||
		val instanceof UncertainBoolean
	);
}

export interface InflateSpecOptions {
	readonly timeZone: string;
	readonly referenceTimeMs?: number;
	readonly language?: string;
	readonly label?: string;
	readonly docPath?: string | null;
	readonly propOrVar?: string | null;
}

/**
 * Inflates an `UncertainSpec` into its corresponding `UNCERTAIN_SCENARIO_COUNT`-scenario
 * Uncertain Drop using `seedTuple` and attaches a single-leaf provenance descriptor.
 */
export function inflateUncertainSpec(
	spec: UncertainSpec,
	seedTuple: UncertainSeedTuple,
	options: InflateSpecOptions,
): UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainBoolean {
	const seedKey = formatUncertainSeedKey(seedTuple);
	const seed = hashUncertainSeedTuple(seedTuple);
	const leafSource: UncertainLeafSource = Object.freeze({
		seedKey,
		seedTuple,
		label: options.label ?? options.propOrVar ?? '~...~',
		docPath: options.docPath ?? (seedTuple.kind === 'prop' ? seedTuple.docPath : null),
		propOrVar:
			options.propOrVar ?? (seedTuple.kind === 'prop' ? seedTuple.lowerPropertyKey : null),
		approxVariance: spec.variance > 0 ? spec.variance : 1e-12,
		spec,
		itemCount: 1,
	});
	const sources = Object.freeze([leafSource]);

	if (spec.domain === 'boolean') {
		const mask = materializeBernoulliMask(spec.low, seed);
		return new UncertainBoolean({ mask, sources });
	}

	const rawSamples = materializeSpecSamples(spec, seed);
	if (spec.domain === 'number') {
		return new UncertainNumber(rawSamples, { isPercent: spec.isPercent, sources });
	}

	if (spec.domain === 'duration') {
		return new UncertainDuration(rawSamples, spec.durationGrain, {
			displayGrain: spec.durationGrain === 'day' ? 'day' : 'minute',
			...(options.language !== undefined ? { language: options.language } : {}),
			sources,
		});
	}

	const grain = spec.temporalGrain;
	const startMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const endMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	if (grain === 'day') {
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const snapped = snapTemporalInstantToInterval(rawSamples[i]!, 'day', options.timeZone);
			startMs[i] = snapped.start;
			endMs[i] = snapped.end;
		}
	} else {
		const width = grain === 'ms' ? 1 : grain === 'second' ? MS_PER_SECOND : MS_PER_MINUTE;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const st =
				width === 1
					? Math.round(rawSamples[i]!)
					: Math.round(rawSamples[i]! / width) * width;
			startMs[i] = st;
			endMs[i] = st + width;
		}
	}
	return new UncertainTemporalInterval({
		startMs,
		endMs,
		grain,
		timeZone: options.timeZone,
		...(options.referenceTimeMs !== undefined
			? { referenceTimeMs: options.referenceTimeMs }
			: {}),
		...(options.language !== undefined ? { language: options.language } : {}),
		sources,
	});
}

export function createSampleProvenanceSource(params: {
	readonly seedTuple: UncertainSeedTuple;
	readonly samples: Float64Array;
	readonly label: string;
	readonly docPath?: string | null;
	readonly propOrVar?: string | null;
	readonly sketchBase64?: string | null;
	readonly bernoulliProb?: number | null;
	readonly itemCount?: number;
}): UncertainLeafSource {
	return Object.freeze({
		seedKey: formatUncertainSeedKey(params.seedTuple),
		seedTuple: params.seedTuple,
		label: params.label,
		docPath: params.docPath ?? null,
		propOrVar: params.propOrVar ?? null,
		approxVariance: Math.max(1e-12, computeSampleVariance(params.samples)),
		spec: null,
		sketchBase64: params.sketchBase64 ?? null,
		bernoulliProb: params.bernoulliProb ?? null,
		itemCount: params.itemCount ?? 1,
	});
}
