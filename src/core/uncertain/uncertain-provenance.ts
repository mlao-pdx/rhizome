import type { UncertainSeedTuple } from './qmc-shuffle';
import type { UncertainNumberFormatDescriptor } from './uncertain-continuous-drops';
import type { UncertainSpec } from './uncertain-spec';

export const UNCERTAIN_DROP_BRAND_SYMBOL = Symbol.for('rhizome.uncertainDropBrand');
export const MAX_UNCERTAIN_LEAF_SOURCES = 128;

export type UncertainLeafDomainKind = 'number' | 'percent' | 'duration' | 'temporal' | 'boolean';

export interface UncertainLeafSource {
	readonly seedKey: string;
	readonly seedTuple: UncertainSeedTuple;
	readonly label: string;
	readonly docPath: string | null;
	readonly propOrVar: string | null;
	readonly approxVariance: number;
	readonly spec: UncertainSpec | null;
	readonly sketchBase64?: string | null;
	readonly bernoulliProb?: number | null;
	readonly itemCount: number;
	readonly domainKind?: UncertainLeafDomainKind | undefined;
	readonly numberFormat?: UncertainNumberFormatDescriptor | null | undefined;
	readonly durationGrain?: 'day' | 'ms' | undefined;
	readonly durationDisplayGrain?: string | null | undefined;
	readonly isIntegerQuantum?: boolean | undefined;
	readonly preserveUpstreamName?: boolean | undefined;
}

/**
 * Merges two bounded provenance leaf arrays, deduplicating by `seedKey` and retaining at most
 * `MAX_UNCERTAIN_LEAF_SOURCES` (`64`) entries ranked descending by `approxVariance`.
 */
export function mergeUncertainLeafSources(
	lhs: readonly UncertainLeafSource[],
	rhs: readonly UncertainLeafSource[],
): readonly UncertainLeafSource[] {
	if (lhs.length === 0) return rhs;
	if (rhs.length === 0) return lhs;

	const byKey = new Map<string, UncertainLeafSource>();
	for (let i = 0; i < lhs.length; i++) {
		const entry = lhs[i]!;
		byKey.set(entry.seedKey, entry);
	}
	for (let i = 0; i < rhs.length; i++) {
		const entry = rhs[i]!;
		const prev = byKey.get(entry.seedKey);
		if (!prev) {
			byKey.set(entry.seedKey, entry);
		} else if (entry.approxVariance > prev.approxVariance) {
			byKey.set(entry.seedKey, entry);
		}
	}

	const merged = Array.from(byKey.values());
	if (merged.length <= MAX_UNCERTAIN_LEAF_SOURCES) {
		return Object.freeze(merged);
	}
	merged.sort((a, b) => b.approxVariance - a.approxVariance);
	return Object.freeze(merged.slice(0, MAX_UNCERTAIN_LEAF_SOURCES));
}

/**
 * Streaming bounded provenance heap (`<= 64` entries, `<= 4 KB` working memory) used by
 * `32 KB` lifted reducers (`sum`, `avg`, `group`, `cumulative`, `pivot`).
 */
export class BoundedProvenanceCollector {
	private readonly byKey = new Map<string, UncertainLeafSource>();

	public addAll(sources: readonly UncertainLeafSource[]): void {
		for (let i = 0; i < sources.length; i++) {
			const s = sources[i]!;
			const existing = this.byKey.get(s.seedKey);
			if (!existing) {
				this.byKey.set(s.seedKey, s);
				if (this.byKey.size > MAX_UNCERTAIN_LEAF_SOURCES * 2) {
					this.compact();
				}
			} else if (s.approxVariance > existing.approxVariance) {
				this.byKey.set(s.seedKey, s);
			}
		}
	}

	private compact(): void {
		const entries = Array.from(this.byKey.values());
		entries.sort((a, b) => b.approxVariance - a.approxVariance);
		this.byKey.clear();
		const keep = Math.min(entries.length, MAX_UNCERTAIN_LEAF_SOURCES);
		for (let i = 0; i < keep; i++) {
			const e = entries[i]!;
			this.byKey.set(e.seedKey, e);
		}
	}

	public finish(): readonly UncertainLeafSource[] {
		if (this.byKey.size === 0) return Object.freeze([]);
		const entries = Array.from(this.byKey.values());
		if (entries.length > MAX_UNCERTAIN_LEAF_SOURCES) {
			entries.sort((a, b) => b.approxVariance - a.approxVariance);
			return Object.freeze(entries.slice(0, MAX_UNCERTAIN_LEAF_SOURCES));
		}
		return Object.freeze(entries);
	}
}

/**
 * Linear-interpolated order statistic `q_p` (`p in [0, 1]`) on a sorted `Float64Array(N)`.
 */
export function computeSortedQuantile(sorted: Float64Array, p: number): number {
	const n = sorted.length;
	if (n === 0) return 0;
	if (p <= 0) return sorted[0]!;
	if (p >= 1) return sorted[n - 1]!;
	const idx = p * (n - 1);
	const lo = Math.floor(idx);
	const hi = Math.min(n - 1, lo + 1);
	const frac = idx - lo;
	const val = sorted[lo]! * (1 - frac) + sorted[hi]! * frac;
	return val === 0 ? 0 : val;
}

export function computeSampleMean(samples: Float64Array): number {
	const n = samples.length;
	if (n === 0) return 0;
	// Kahan compensated summation so permuted sample arrays of identical quantile sets
	// produce identical IEEE-754 means regardless of shuffle order.
	let sum = 0;
	let c = 0;
	for (let i = 0; i < n; i++) {
		const y = samples[i]! - c;
		const t = sum + y;
		c = t - sum - y;
		sum = t;
	}
	const m = sum / n;
	return m === 0 ? 0 : m;
}

export function computeSampleVariance(
	samples: Float64Array,
	mean = computeSampleMean(samples),
): number {
	const n = samples.length;
	if (n === 0) return 0;
	let sq = 0;
	for (let i = 0; i < n; i++) {
		const d = samples[i]! - mean;
		sq += d * d;
	}
	return sq / n;
}
