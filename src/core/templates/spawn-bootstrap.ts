import {
	type AnyUncertainDrop,
	computeSampleVariance,
	formatUncertainSeedKey,
	hashUncertainSeedTuple,
	packSamplesToSketchBase64,
	readUncertainSubjectMeta,
	shuffleFloat64InPlace,
	SplitMix64,
	UNCERTAIN_SCENARIO_COUNT,
	UNCERTAIN_SKETCH_META_SYMBOL,
	UncertainBoolean,
	UncertainDuration,
	type UncertainLeafDomainKind,
	type UncertainLeafSource,
	UncertainNumber,
	UncertainNumericInterval,
	type UncertainSeedTuple,
	UncertainTemporalInterval,
} from '@core/uncertain';

function buildQmcIndexPermutation(n: number, seed: bigint): Int32Array {
	const perm = new Int32Array(n);
	for (let i = 0; i < n; i++) perm[i] = i;
	const rng = new SplitMix64(seed);
	for (let i = n - 1; i > 0; i--) {
		const j = rng.nextInt(i + 1);
		const tmp = perm[i]!;
		perm[i] = perm[j]!;
		perm[j] = tmp;
	}
	return perm;
}

export interface PreparedSpawnTemplate {
	readonly estimatedBytesPerDraw: number;
	instantiate(seedTuple: UncertainSeedTuple): AnyUncertainDrop;
}

function buildPreparedLeafFactory(
	u: AnyUncertainDrop,
	hostDocPath: string | null,
	fallbackLabel: string,
	sortedRepresentative: Float64Array | null,
	bernoulliProb: number | null,
): (seedTuple: UncertainSeedTuple) => UncertainLeafSource {
	const single = u.sources.length === 1 ? u.sources[0]! : null;
	const subj = readUncertainSubjectMeta(u);
	const propOrVar = single?.propOrVar ?? subj?.name ?? fallbackLabel;
	const label = single?.label ?? propOrVar;
	const docPath = single?.docPath ?? subj?.docPath ?? hostDocPath;
	const preserveUpstreamName =
		propOrVar.length > 0 &&
		!propOrVar.startsWith('~') &&
		propOrVar !== '[...]' &&
		propOrVar !== 'spawn' &&
		!propOrVar.includes('..');
	const numberFormat =
		u instanceof UncertainNumber || u instanceof UncertainNumericInterval
			? u.numberFormat
			: null;
	const domainKind: UncertainLeafDomainKind =
		u instanceof UncertainBoolean
			? 'boolean'
			: u instanceof UncertainDuration
				? 'duration'
				: u instanceof UncertainTemporalInterval
					? 'temporal'
					: (u instanceof UncertainNumber || u instanceof UncertainNumericInterval) &&
						  u.isPercent
						? 'percent'
						: 'number';

	if (single && single.spec !== null) {
		const resolvedFmt = numberFormat ?? single.numberFormat ?? null;
		const durExtra =
			u instanceof UncertainDuration
				? { durationGrain: u.grain, durationDisplayGrain: u.displayGrain }
				: {};
		return (seedTuple) =>
			Object.freeze({
				seedKey: formatUncertainSeedKey(seedTuple),
				seedTuple,
				label,
				docPath,
				propOrVar,
				approxVariance: single.approxVariance,
				spec: single.spec,
				itemCount: 1,
				domainKind,
				numberFormat: resolvedFmt,
				...(preserveUpstreamName ? { preserveUpstreamName: true } : {}),
				...durExtra,
			});
	}

	if (bernoulliProb !== null) {
		const p = Math.max(0, Math.min(1, bernoulliProb));
		const v = p * (1 - p);
		const approxVariance = v > 0 ? v : 1e-12;
		return (seedTuple) =>
			Object.freeze({
				seedKey: formatUncertainSeedKey(seedTuple),
				seedTuple,
				label,
				docPath,
				propOrVar,
				approxVariance,
				spec: null,
				bernoulliProb: p,
				itemCount: 1,
				domainKind: 'boolean',
				...(preserveUpstreamName ? { preserveUpstreamName: true } : {}),
			});
	}

	const vec = sortedRepresentative ?? new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const rawVar = computeSampleVariance(vec);
	const approxVariance = rawVar > 0 ? rawVar : 1e-12;
	const sketchBase64 = single?.sketchBase64 ?? packSamplesToSketchBase64(vec);
	const durExtra =
		u instanceof UncertainDuration
			? { durationGrain: u.grain, durationDisplayGrain: u.displayGrain }
			: {};
	const intExtra =
		u instanceof UncertainNumber && u.quantumPrecision === 0 ? { isIntegerQuantum: true } : {};

	return (seedTuple) =>
		Object.freeze({
			seedKey: formatUncertainSeedKey(seedTuple),
			seedTuple,
			label,
			docPath,
			propOrVar,
			approxVariance,
			spec: null,
			sketchBase64,
			itemCount: 1,
			domainKind,
			numberFormat,
			...(preserveUpstreamName ? { preserveUpstreamName: true } : {}),
			...durExtra,
			...intExtra,
		});
}

export function prepareSpawnTemplateForDrop(
	u: AnyUncertainDrop,
	hostDocPath: string | null,
	fallbackLabel: string,
): PreparedSpawnTemplate {
	const n = UNCERTAIN_SCENARIO_COUNT;

	if (u instanceof UncertainNumber) {
		const sorted = u.samples.slice().sort((a, b) => a - b);
		const makeLeaf = buildPreparedLeafFactory(u, hostDocPath, fallbackLabel, sorted, null);
		const meta = (u as unknown as Record<PropertyKey, unknown>)[UNCERTAIN_SKETCH_META_SYMBOL];
		return {
			estimatedBytesPerDraw: n * 8 + 256,
			instantiate: (seedTuple) => {
				const samples = sorted.slice();
				shuffleFloat64InPlace(samples, hashUncertainSeedTuple(seedTuple));
				const out = new UncertainNumber(samples, {
					isPercent: u.isPercent,
					quantumPrecision: u.quantumPrecision,
					numberFormat: u.numberFormat,
					sources: Object.freeze([makeLeaf(seedTuple)]),
				});
				if (meta !== undefined) {
					Object.defineProperty(out, UNCERTAIN_SKETCH_META_SYMBOL, {
						value: meta,
						enumerable: false,
					});
				}
				return out;
			},
		};
	}

	if (u instanceof UncertainDuration) {
		const sorted = u.samples.slice().sort((a, b) => a - b);
		const makeLeaf = buildPreparedLeafFactory(u, hostDocPath, fallbackLabel, sorted, null);
		return {
			estimatedBytesPerDraw: n * 8 + 256,
			instantiate: (seedTuple) => {
				const samples = sorted.slice();
				shuffleFloat64InPlace(samples, hashUncertainSeedTuple(seedTuple));
				return new UncertainDuration(samples, u.grain, {
					displayGrain: u.displayGrain,
					language: u.language,
					sources: Object.freeze([makeLeaf(seedTuple)]),
				});
			},
		};
	}

	if (u instanceof UncertainTemporalInterval) {
		const order = new Int32Array(n);
		for (let i = 0; i < n; i++) order[i] = i;
		order.sort((a, b) => u.startMs[a]! - u.startMs[b]! || a - b);
		const sortedStart = new Float64Array(n);
		const sortedEnd = new Float64Array(n);
		for (let i = 0; i < n; i++) {
			sortedStart[i] = u.startMs[order[i]!]!;
			sortedEnd[i] = u.endMs[order[i]!]!;
		}
		const makeLeaf = buildPreparedLeafFactory(u, hostDocPath, fallbackLabel, sortedStart, null);
		return {
			estimatedBytesPerDraw: n * 16 + 256,
			instantiate: (seedTuple) => {
				const perm = buildQmcIndexPermutation(n, hashUncertainSeedTuple(seedTuple));
				const startMs = new Float64Array(n);
				const endMs = new Float64Array(n);
				for (let i = 0; i < n; i++) {
					const idx = perm[i]!;
					startMs[i] = sortedStart[idx]!;
					endMs[i] = sortedEnd[idx]!;
				}
				return new UncertainTemporalInterval({
					startMs,
					endMs,
					grain: u.grain,
					timeZone: u.timeZone,
					referenceTimeMs: u.referenceTimeMs,
					language: u.language,
					sources: Object.freeze([makeLeaf(seedTuple)]),
				});
			},
		};
	}

	if (u instanceof UncertainNumericInterval) {
		const order = new Int32Array(n);
		for (let i = 0; i < n; i++) order[i] = i;
		order.sort(
			(a, b) =>
				u.lowSamples[a]! + u.highSamples[a]! - (u.lowSamples[b]! + u.highSamples[b]!) ||
				a - b,
		);
		const sortedLow = new Float64Array(n);
		const sortedHigh = new Float64Array(n);
		const sortedMid = new Float64Array(n);
		for (let i = 0; i < n; i++) {
			const idx = order[i]!;
			sortedLow[i] = u.lowSamples[idx]!;
			sortedHigh[i] = u.highSamples[idx]!;
			sortedMid[i] = 0.5 * (sortedLow[i]! + sortedHigh[i]!);
		}
		const makeLeaf = buildPreparedLeafFactory(u, hostDocPath, fallbackLabel, sortedMid, null);
		return {
			estimatedBytesPerDraw: n * 16 + 256,
			instantiate: (seedTuple) => {
				const perm = buildQmcIndexPermutation(n, hashUncertainSeedTuple(seedTuple));
				const low = new Float64Array(n);
				const high = new Float64Array(n);
				for (let i = 0; i < n; i++) {
					const idx = perm[i]!;
					low[i] = sortedLow[idx]!;
					high[i] = sortedHigh[idx]!;
				}
				return new UncertainNumericInterval(low, high, {
					isPercent: u.isPercent,
					quantumPrecision: u.quantumPrecision,
					numberFormat: u.numberFormat,
					sources: Object.freeze([makeLeaf(seedTuple)]),
				});
			},
		};
	}

	const ones = Math.min(n, Math.max(0, u.matchCount));
	const makeLeaf = buildPreparedLeafFactory(u, hostDocPath, fallbackLabel, null, ones / n);
	return {
		estimatedBytesPerDraw: n + 256,
		instantiate: (seedTuple) => {
			const tmp = new Float64Array(n);
			tmp.fill(1, 0, ones);
			if (ones > 0 && ones < n) shuffleFloat64InPlace(tmp, hashUncertainSeedTuple(seedTuple));
			const mask = new Uint8Array(n);
			for (let i = 0; i < n; i++) mask[i] = tmp[i]! > 0.5 ? 1 : 0;
			return new UncertainBoolean({
				mask,
				earlyCount: u.earlyCount,
				lateCount: u.lateCount,
				bothCount: u.bothCount,
				tieBreakStrict: u.tieBreakStrict,
				sources: Object.freeze([makeLeaf(seedTuple)]),
			});
		},
	};
}

export function spawnSingleUncertainDrop(
	u: AnyUncertainDrop,
	seedTuple: UncertainSeedTuple,
	hostDocPath: string | null,
	fallbackLabel: string,
): AnyUncertainDrop {
	return prepareSpawnTemplateForDrop(u, hostDocPath, fallbackLabel).instantiate(seedTuple);
}

import {
	type EmpiricalBootstrapResult,
	prepareDiscreteUniformTemplate,
	prepareEmpiricalBootstrapTemplate,
	spawnDiscreteUniformFromInterval,
	spawnEmpiricalBootstrapFromArray,
} from './spawn-array-bootstrap';

export {
	type EmpiricalBootstrapResult,
	prepareDiscreteUniformTemplate,
	prepareEmpiricalBootstrapTemplate,
	spawnDiscreteUniformFromInterval,
	spawnEmpiricalBootstrapFromArray,
};
