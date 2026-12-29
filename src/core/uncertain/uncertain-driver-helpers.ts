import {
	hashUncertainSeedTuple,
	materializeSpecSamples,
	shuffleFloat64InPlace,
} from './qmc-shuffle';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import { UncertainDuration, UncertainNumber } from './uncertain-continuous-drops';
import { type AnyUncertainDrop, UncertainBoolean } from './uncertain-drops';
import { UncertainNumericInterval, UncertainTemporalInterval } from './uncertain-interval-drops';
import type { UncertainLeafSource } from './uncertain-provenance';
import { decodeUncertainSketch, reconstructSamplesFromSketch } from './uncertain-sketch';
import { UNCERTAIN_SKETCH_META_SYMBOL } from './uncertain-sketch-drops';

export const UNCERTAIN_SUBJECT_SYMBOL = Symbol.for('rhizome.uncertainSubjectMeta');

export interface UncertainSubjectMeta {
	readonly name: string;
	readonly docPath: string | null;
}

export function attachUncertainSubjectMeta<T extends object>(
	drop: T,
	meta: UncertainSubjectMeta,
): T {
	Object.defineProperty(drop, UNCERTAIN_SUBJECT_SYMBOL, {
		value: Object.freeze(meta),
		enumerable: false,
		configurable: true,
	});
	return drop;
}

export function readUncertainSubjectMeta(val: unknown): UncertainSubjectMeta | null {
	if (!val || typeof val !== 'object') return null;
	const raw = (val as Record<PropertyKey, unknown>)[UNCERTAIN_SUBJECT_SYMBOL];
	return raw && typeof raw === 'object' && 'name' in raw ? (raw as UncertainSubjectMeta) : null;
}

/**
 * Shallow-clones an Uncertain Drop sharing its immutable scenario typed-array buffers while
 * replacing `sources` (and preserving any attached sketch metadata).
 */
export function cloneUncertainDropWithSources(
	drop: AnyUncertainDrop,
	sources: readonly UncertainLeafSource[],
): AnyUncertainDrop {
	let cloned: AnyUncertainDrop;
	if (drop instanceof UncertainNumber) {
		cloned = new UncertainNumber(drop.samples, {
			isPercent: drop.isPercent,
			quantumPrecision: drop.quantumPrecision,
			numberFormat: drop.numberFormat,
			sources,
		});
	} else if (drop instanceof UncertainDuration) {
		cloned = new UncertainDuration(drop.samples, drop.grain, {
			displayGrain: drop.displayGrain,
			language: drop.language,
			sources,
		});
	} else if (drop instanceof UncertainTemporalInterval) {
		cloned = new UncertainTemporalInterval({
			startMs: drop.startMs,
			endMs: drop.endMs,
			grain: drop.grain,
			timeZone: drop.timeZone,
			referenceTimeMs: drop.referenceTimeMs,
			language: drop.language,
			sources,
		});
	} else if (drop instanceof UncertainNumericInterval) {
		cloned = new UncertainNumericInterval(drop.lowSamples, drop.highSamples, {
			isPercent: drop.isPercent,
			quantumPrecision: drop.quantumPrecision,
			numberFormat: drop.numberFormat,
			sources,
		});
	} else {
		cloned = new UncertainBoolean({
			mask: drop.mask,
			matchCount: drop.matchCount,
			earlyCount: drop.earlyCount,
			lateCount: drop.lateCount,
			bothCount: drop.bothCount,
			tieBreakStrict: drop.tieBreakStrict,
			sources,
		});
	}
	const sketchMeta = (drop as unknown as Record<PropertyKey, unknown>)[
		UNCERTAIN_SKETCH_META_SYMBOL
	];
	if (sketchMeta !== undefined) {
		Object.defineProperty(cloned, UNCERTAIN_SKETCH_META_SYMBOL, {
			value: sketchMeta,
			enumerable: false,
		});
	}
	return cloned;
}

export function astSiteGroupKey(src: UncertainLeafSource): string {
	const t = src.seedTuple;
	if (t.kind === 'export') {
		return `export\0${t.canonicalSortedExportPaths}\0${t.ownerName}\0${String(t.exprOrdinal)}`;
	}
	if (t.kind === 'local') {
		return `local\0${t.ownerName}\0${String(t.exprOrdinal)}`;
	}
	if (t.kind === 'inline') {
		return `inline\0${String(t.spanOrdinal)}\0${String(t.exprOrdinal)}`;
	}
	return src.seedKey;
}

/**
 * Returns a shallow-cloned Uncertain Drop stamped with `{% assign <varName> %}` subject
 * metadata: single-site direct leaves use `<varName>`, multi-site anonymous direct leaves are
 * qualified as `<varName> (<~...~>)`, and deeper already-named variables stay untouched.
 */
export function stampAssignedVariableProvenance<T extends AnyUncertainDrop>(
	drop: T,
	varName: string,
	docPath: string | null,
): T {
	let nextSources = drop.sources;
	if (drop.sources.length > 0) {
		const ownerTag = `assign:${varName}`;
		const siteKeys = new Set<string>();
		for (const src of drop.sources) {
			siteKeys.add(astSiteGroupKey(src));
		}
		const isSingleAstSite = siteKeys.size === 1;
		let changed = false;
		const mapped: UncertainLeafSource[] = drop.sources.map((src) => {
			const isDirectOwner =
				(src.seedTuple.kind === 'local' || src.seedTuple.kind === 'export') &&
				src.seedTuple.ownerName === ownerTag;
			if (!isDirectOwner || src.preserveUpstreamName === true) {
				return src;
			}
			const rawLeafName = src.propOrVar ?? src.label;
			const nextDoc = src.docPath ?? docPath;
			if (isSingleAstSite) {
				if (src.label === varName && src.propOrVar === varName && src.docPath === nextDoc) {
					return src;
				}
				changed = true;
				return Object.freeze({
					...src,
					label: varName,
					propOrVar: varName,
					docPath: nextDoc,
				});
			}
			const qualified =
				rawLeafName === varName || rawLeafName.startsWith(`${varName} (`)
					? rawLeafName
					: `${varName} (${rawLeafName})`;
			if (src.label === qualified && src.propOrVar === qualified && src.docPath === nextDoc) {
				return src;
			}
			changed = true;
			return Object.freeze({
				...src,
				label: qualified,
				propOrVar: qualified,
				docPath: nextDoc,
			});
		});
		if (changed) {
			nextSources = Object.freeze(mapped);
		}
	}
	const cloned = cloneUncertainDropWithSources(drop, nextSources) as T;
	return attachUncertainSubjectMeta(cloned, { name: varName, docPath });
}

export function formatObsidianNoteLinkTarget(docPath: string): string {
	return docPath.trim().replace(/\.md$/i, '');
}

export function formatDriverWikiLink(docPath: string | null, displayName: string): string {
	const safeDisplay = displayName.replace(/[\r\n|[\]]+/g, ' ').trim() || '~...~';
	if (docPath && docPath.trim().length > 0) {
		const target = formatObsidianNoteLinkTarget(docPath);
		if (target.length > 0) {
			return `[[${target}|${safeDisplay}]]`;
		}
	}
	return safeDisplay;
}

export function rematerializeLeafVector(source: UncertainLeafSource): {
	readonly vec: Float64Array;
	readonly isBoolean: boolean;
} | null {
	const seed = hashUncertainSeedTuple(source.seedTuple);
	if (source.spec !== null) {
		const vec = materializeSpecSamples(source.spec, seed);
		return { vec, isBoolean: source.spec.domain === 'boolean' };
	}
	if (typeof source.bernoulliProb === 'number' && Number.isFinite(source.bernoulliProb)) {
		const vec = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		const k = Math.round(
			Math.min(1, Math.max(0, source.bernoulliProb)) * UNCERTAIN_SCENARIO_COUNT,
		);
		vec.fill(1, 0, k);
		if (k > 0 && k < UNCERTAIN_SCENARIO_COUNT) shuffleFloat64InPlace(vec, seed);
		return { vec, isBoolean: true };
	}
	if (source.sketchBase64) {
		const decoded = decodeUncertainSketch(source.sketchBase64);
		if (decoded) {
			const vec = reconstructSamplesFromSketch(decoded);
			shuffleFloat64InPlace(vec, seed);
			return { vec, isBoolean: false };
		}
	}
	return null;
}

export function computeAverageRanks(values: Float64Array): {
	readonly ranks: Float64Array;
	readonly sortedIndices: Int32Array;
	readonly mean: number;
	readonly std: number;
} {
	const n = values.length;
	const idx = new Int32Array(n);
	for (let i = 0; i < n; i++) idx[i] = i;
	idx.sort((a, b) => values[a]! - values[b]! || a - b);

	const ranks = new Float64Array(n);
	const eps = 1e-12;
	let start = 0;
	while (start < n) {
		const baseVal = values[idx[start]!]!;
		let end = start + 1;
		while (end < n && Math.abs(values[idx[end]!]! - baseVal) <= eps) {
			end++;
		}
		const avgRank = (start + 1 + end) / 2;
		for (let k = start; k < end; k++) {
			ranks[idx[k]!] = avgRank;
		}
		start = end;
	}

	const mean = (n + 1) / 2;
	let sq = 0;
	for (let i = 0; i < n; i++) {
		const d = ranks[i]! - mean;
		sq += d * d;
	}
	return { ranks, sortedIndices: idx, mean, std: n > 0 ? Math.sqrt(sq / n) : 0 };
}

export function extractOutcomeVector(target: AnyUncertainDrop): {
	readonly y: Float64Array;
	readonly baselineScalar: number;
	readonly isBooleanTarget: boolean;
} {
	if (target instanceof UncertainBoolean) {
		const y = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) y[i] = target.mask[i]!;
		return { y, baselineScalar: target.match, isBooleanTarget: true };
	}
	if (target instanceof UncertainNumber) {
		return { y: target.samples, baselineScalar: target.p50, isBooleanTarget: false };
	}
	if (target instanceof UncertainDuration) {
		return { y: target.samples, baselineScalar: target.p50Scalar, isBooleanTarget: false };
	}
	if (target instanceof UncertainTemporalInterval) {
		return { y: target.startMs, baselineScalar: target.p50StartMs, isBooleanTarget: false };
	}
	const mid = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		mid[i] = (target.lowSamples[i]! + target.highSamples[i]!) / 2;
	}
	const sorted = new Float64Array(mid).sort();
	return {
		y: mid,
		baselineScalar: sorted[UNCERTAIN_SCENARIO_COUNT >>> 1] ?? 0,
		isBooleanTarget: false,
	};
}
