import { isVacuousOccurrence, MS_PER_DAY, toMeanDurationMs } from '@core/search';
import {
	type AnyUncertainDrop,
	computeSampleVariance,
	formatUncertainSeedKey,
	hashUncertainSeedTuple,
	isAnyUncertainDrop,
	packSamplesToSketchBase64,
	shuffleFloat64InPlace,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	UncertainDuration,
	type UncertainLeafSource,
	UncertainNumber,
	UncertainNumericInterval,
	type UncertainSeedTuple,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { DurationDrop } from './duration-drop';
import { NumericIntervalDrop } from './numeric-interval-drop';
import { type PreparedSpawnTemplate, prepareSpawnTemplateForDrop } from './spawn-bootstrap';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { PercentScalarCarrier } from './uncertain-seed-state';

export type PreparedBootstrapResult =
	| { readonly kind: 'empty' }
	| { readonly kind: 'invalid' }
	| { readonly kind: 'template'; readonly template: PreparedSpawnTemplate };

export type EmpiricalBootstrapResult =
	| { readonly kind: 'empty' }
	| { readonly kind: 'invalid' }
	| { readonly kind: 'drop'; readonly drop: AnyUncertainDrop };

function buildSortedQuantilePool<T>(
	items: readonly T[],
	extractIntoPool: (item: T, out: number[], scenarioCount: number) => void,
): Float64Array {
	const n = UNCERTAIN_SCENARIO_COUNT;
	const pool: number[] = [];
	for (let i = 0; i < items.length; i++) {
		extractIntoPool(items[i]!, pool, n);
	}
	pool.sort((a, b) => a - b);
	const samples = new Float64Array(n);
	for (let s = 0; s < n; s++) {
		samples[s] = pool[Math.min(pool.length - 1, Math.floor(((s + 0.5) / n) * pool.length))]!;
	}
	return samples;
}

export function prepareEmpiricalBootstrapTemplate(
	rawItems: readonly unknown[],
	hostDocPath: string | null,
	timeZone: string,
	referenceTimeMs: number,
	language: string,
): PreparedBootstrapResult {
	const nonVacuous: unknown[] = [];
	for (let i = 0; i < rawItems.length; i++) {
		const el = rawItems[i];
		if (el instanceof PercentScalarCarrier) {
			nonVacuous.push(el);
			continue;
		}
		const u = isAnyUncertainDrop(el) ? el : unwrapLiquidValue(el);
		if (u === null || u === undefined || isVacuousOccurrence(u)) continue;
		nonVacuous.push(u);
	}
	if (nonVacuous.length === 0) return { kind: 'empty' };

	const n = UNCERTAIN_SCENARIO_COUNT;
	const m = nonVacuous.length;

	const allBool = nonVacuous.every(
		(x): x is boolean | UncertainBoolean =>
			typeof x === 'boolean' || x instanceof UncertainBoolean,
	);
	if (allBool) {
		let sumP = 0;
		for (const x of nonVacuous) {
			sumP += x instanceof UncertainBoolean ? x.matchCount / n : x ? 1 : 0;
		}
		const ones = Math.round(Math.max(0, Math.min(1, sumP / m)) * n);
		const mask = new Uint8Array(n);
		mask.fill(1, 0, ones);
		return {
			kind: 'template',
			template: prepareSpawnTemplateForDrop(
				new UncertainBoolean({ mask }),
				hostDocPath,
				'[...]',
			),
		};
	}

	const allNum = nonVacuous.every(
		(x): x is number | PercentScalarCarrier | UncertainNumber =>
			(typeof x === 'number' && Number.isFinite(x)) ||
			x instanceof PercentScalarCarrier ||
			x instanceof UncertainNumber,
	);
	if (allNum) {
		const isPct = nonVacuous.every(
			(x) =>
				x instanceof PercentScalarCarrier || (x instanceof UncertainNumber && x.isPercent),
		);
		const allInt = nonVacuous.every(
			(x) =>
				(typeof x === 'number' && Number.isSafeInteger(x)) ||
				(x instanceof UncertainNumber && x.quantumPrecision === 0),
		);
		const samples = buildSortedQuantilePool(nonVacuous, (x, pool, scCount) => {
			if (x instanceof UncertainNumber) {
				const sorted = x.samples.slice().sort((a, b) => a - b);
				for (let k = 0; k < 20; k++) {
					pool.push(sorted[Math.floor(((k + 0.5) / 20) * scCount)]!);
				}
			} else {
				const v = x instanceof PercentScalarCarrier ? x.numericValue : x;
				for (let k = 0; k < 20; k++) pool.push(v);
			}
		});
		const baseNum = new UncertainNumber(samples, {
			isPercent: isPct,
			quantumPrecision: allInt ? 0 : null,
		});
		return {
			kind: 'template',
			template: prepareSpawnTemplateForDrop(baseNum, hostDocPath, '[...]'),
		};
	}

	const allDur = nonVacuous.every(
		(x): x is DurationDrop | UncertainDuration =>
			x instanceof DurationDrop || x instanceof UncertainDuration,
	);
	if (allDur) {
		const hasMs = nonVacuous.some((x) =>
			x instanceof UncertainDuration ? x.grain === 'ms' : x.span.grain !== 'day',
		);
		const grain: 'day' | 'ms' = hasMs ? 'ms' : 'day';
		const samples = buildSortedQuantilePool(nonVacuous, (x, pool, scCount) => {
			if (x instanceof UncertainDuration) {
				const sorted = x.samples.slice().sort((a, b) => a - b);
				const scale = x.grain === grain ? 1 : MS_PER_DAY;
				for (let k = 0; k < 20; k++) {
					pool.push(sorted[Math.floor(((k + 0.5) / 20) * scCount)]! * scale);
				}
			} else {
				const meanMs = toMeanDurationMs(x.span);
				const scalar = grain === 'day' ? meanMs / MS_PER_DAY : meanMs;
				for (let k = 0; k < 20; k++) pool.push(scalar);
			}
		});
		const baseDur = new UncertainDuration(samples, grain, {
			displayGrain: grain === 'day' ? 'day' : 'minute',
			language,
		});
		return {
			kind: 'template',
			template: prepareSpawnTemplateForDrop(baseDur, hostDocPath, '[...]'),
		};
	}

	const allTemp = nonVacuous.every(
		(x): x is TemporalDrop | UncertainTemporalInterval =>
			x instanceof TemporalDrop || x instanceof UncertainTemporalInterval,
	);
	if (allTemp) {
		const starts = new Float64Array(n);
		const ends = new Float64Array(n);
		for (let s = 0; s < n; s++) {
			const pick = nonVacuous[Math.min(m - 1, Math.floor(((s + 0.5) / n) * m))]!;
			if (pick instanceof UncertainTemporalInterval) {
				starts[s] = pick.startMs[s]!;
				ends[s] = pick.endMs[s]!;
			} else {
				const iv = pick.toDateInterval();
				starts[s] = iv.start;
				ends[s] = iv.end;
			}
		}
		const baseTemp = new UncertainTemporalInterval({
			startMs: starts,
			endMs: ends,
			grain: 'day',
			timeZone,
			referenceTimeMs,
		});
		return {
			kind: 'template',
			template: prepareSpawnTemplateForDrop(baseTemp, hostDocPath, '[...]'),
		};
	}

	const allNumIv = nonVacuous.every(
		(x): x is NumericIntervalDrop | UncertainNumericInterval =>
			x instanceof NumericIntervalDrop || x instanceof UncertainNumericInterval,
	);
	if (allNumIv) {
		const lows = new Float64Array(n);
		const highs = new Float64Array(n);
		for (let s = 0; s < n; s++) {
			const pick = nonVacuous[Math.min(m - 1, Math.floor(((s + 0.5) / n) * m))]!;
			if (pick instanceof UncertainNumericInterval) {
				lows[s] = pick.lowSamples[s]!;
				highs[s] = pick.highSamples[s]!;
			} else {
				lows[s] = pick.low;
				highs[s] = pick.high;
			}
		}
		return {
			kind: 'template',
			template: prepareSpawnTemplateForDrop(
				new UncertainNumericInterval(lows, highs),
				hostDocPath,
				'[...]',
			),
		};
	}

	return { kind: 'invalid' };
}

export function prepareDiscreteUniformTemplate(
	drop: NumericIntervalDrop,
	hostDocPath: string | null,
): PreparedSpawnTemplate {
	const count = drop.high - drop.low + 1;
	const n = UNCERTAIN_SCENARIO_COUNT;
	const base = new Float64Array(n);
	for (let s = 0; s < n; s++) {
		base[s] = drop.low + Math.min(count - 1, Math.floor(((s + 0.5) / n) * count));
	}
	const rawVar = computeSampleVariance(base);
	const approxVariance = rawVar > 0 ? rawVar : 1e-12;
	const sketchBase64 = packSamplesToSketchBase64(base);

	return {
		estimatedBytesPerDraw: n * 8 + 256,
		instantiate: (seedTuple) => {
			const samples = base.slice();
			shuffleFloat64InPlace(samples, hashUncertainSeedTuple(seedTuple));
			const leaf: UncertainLeafSource = Object.freeze({
				seedKey: formatUncertainSeedKey(seedTuple),
				seedTuple,
				label: drop.raw,
				docPath: hostDocPath,
				propOrVar: drop.raw,
				approxVariance,
				spec: null,
				sketchBase64,
				itemCount: 1,
				domainKind: 'number',
				isIntegerQuantum: true,
			});
			return new UncertainNumber(samples, {
				quantumPrecision: 0,
				sources: Object.freeze([leaf]),
			});
		},
	};
}

export function spawnDiscreteUniformFromInterval(
	drop: NumericIntervalDrop,
	seedTuple: UncertainSeedTuple,
	hostDocPath: string | null,
): UncertainNumber {
	return prepareDiscreteUniformTemplate(drop, hostDocPath).instantiate(
		seedTuple,
	) as UncertainNumber;
}

export function spawnEmpiricalBootstrapFromArray(
	rawItems: readonly unknown[],
	seedTuple: UncertainSeedTuple,
	hostDocPath: string | null,
	timeZone: string,
	referenceTimeMs: number,
	language: string,
): EmpiricalBootstrapResult {
	const prepared = prepareEmpiricalBootstrapTemplate(
		rawItems,
		hostDocPath,
		timeZone,
		referenceTimeMs,
		language,
	);
	if (prepared.kind !== 'template') return prepared;
	return { kind: 'drop', drop: prepared.template.instantiate(seedTuple) };
}
