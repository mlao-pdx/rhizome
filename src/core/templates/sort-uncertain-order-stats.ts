import {
	type DurationGrain,
	type DurationSpanValue,
	finerDurationGrain,
	MS_PER_DAY,
	toMeanDurationMs,
} from '@core/search';
import {
	BoundedProvenanceCollector,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainDuration,
	UncertainNumber,
	type UncertainNumberFormatDescriptor,
	type UncertainTemporalGrain,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { coerceToDurationSpan, type DurationDrop, isDurationDropInstance } from './duration-drop';
import { coerceToTemporalGroupDrop, isVacuousSortOrGroupValue } from './group-filter';
import type { LiquidFilterThis } from './projection-evaluator';
import {
	buildTemporalDropFromStartVector,
	finerTempGrain,
	mergeFoldedNumericMeta,
} from './reducer-uncertain';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import type { SortDirection } from './sort-group-filters';
import { parseFiniteRangeNumber, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { forwardFilteredArrayWindowNeighbors, forwardWindowNeighbors } from './window-filter';

interface ScenarioSortSlot {
	readonly samples: Float64Array | null;
	readonly scalar: number;
}

function chargeScenarioSortMemory(filterThis: LiquidFilterThis | void, units: number): void {
	if (!filterThis || typeof filterThis !== 'object' || !filterThis.context) return;
	const mem = (filterThis.context as { memoryLimit?: { use?: (n: number) => void } }).memoryLimit;
	if (mem && typeof mem.use === 'function') {
		mem.use(units);
	}
}

function sortSlotsScenarioWise(
	slots: readonly ScenarioSortSlot[],
	direction: SortDirection,
	filterThis: LiquidFilterThis | void,
): Float64Array[] {
	const k = slots.length;
	chargeScenarioSortMemory(filterThis, k * UNCERTAIN_SCENARIO_COUNT);
	const out = new Array<Float64Array>(k);
	for (let r = 0; r < k; r++) {
		if ((r & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(filterThis);
		out[r] = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	}
	const scratch = new Float64Array(k);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		if ((i & 255) === 0) checkFilterRenderLimit(filterThis);
		for (let r = 0; r < k; r++) {
			const slot = slots[r]!;
			scratch[r] = slot.samples ? slot.samples[i]! : slot.scalar;
		}
		scratch.sort();
		for (let r = 0; r < k; r++) {
			const v = scratch[direction === 'desc' ? k - 1 - r : r]!;
			out[r]![i] = v === 0 ? 0 : v;
		}
	}
	return out;
}

function cloneCleanSamples(src: Float64Array, filterThis: LiquidFilterThis | void): Float64Array {
	chargeScenarioSortMemory(filterThis, UNCERTAIN_SCENARIO_COUNT);
	const clean = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const x = src[i]!;
		clean[i] = x === 0 ? 0 : x;
	}
	return clean;
}

/**
 * Attempts scenario-by-scenario order-statistic sorting on a keyless/identity `| sort` array.
 *
 * Returns `null` when `items` contains no quantitative `Uncertain*` values or when non-vacuous
 * elements span mixed domains. Vacuous slots (`null`, `undefined`, `""`, `[]`) sort last.
 */
export function trySortUncertainOrderStatistics(
	items: readonly unknown[],
	direction: SortDirection,
	options: {
		readonly timeZone: string;
		readonly referenceTimeMs: number;
		readonly language: string;
	},
	filterThis: LiquidFilterThis | void,
): unknown[] | null {
	if (items.length === 0) return null;

	let anyUncertain = false;
	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(filterThis);
		const u = unwrapLiquidValue(items[i]);
		if (
			u instanceof UncertainNumber ||
			u instanceof UncertainDuration ||
			u instanceof UncertainTemporalInterval
		) {
			anyUncertain = true;
			break;
		}
	}
	if (!anyUncertain) return null;

	const nonVacuous: unknown[] = [];
	const nonVacuousIndices: number[] = [];
	const vacuousOriginal: unknown[] = [];
	const vacuousIndices: number[] = [];

	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(filterThis);
		const raw = items[i];
		const u = unwrapLiquidValue(raw);
		if (isVacuousSortOrGroupValue(u)) {
			vacuousOriginal.push(raw);
			vacuousIndices.push(i);
			continue;
		}
		nonVacuous.push(u);
		nonVacuousIndices.push(i);
	}

	const finishWithNeighbors = (sortedPrefix: readonly unknown[]): unknown[] => {
		const combined = [...sortedPrefix, ...vacuousOriginal];
		forwardFilteredArrayWindowNeighbors(
			items,
			[...nonVacuousIndices, ...vacuousIndices],
			combined,
		);
		return combined;
	};

	// 1. Homogeneous numeric domain (`number` / numeric string / `UncertainNumber`)
	if (
		nonVacuous.every(
			(v) =>
				v instanceof UncertainNumber ||
				(typeof v === 'number' && Number.isFinite(v)) ||
				(typeof v === 'string' && parseFiniteRangeNumber(v) !== null),
		)
	) {
		if (nonVacuous.length === 1 && nonVacuous[0] instanceof UncertainNumber) {
			const single = nonVacuous[0];
			const rebuilt = new UncertainNumber(cloneCleanSamples(single.samples, filterThis), {
				isPercent: single.isPercent,
				quantumPrecision: single.quantumPrecision,
				numberFormat: single.numberFormat,
				sources: single.sources,
			});
			forwardWindowNeighbors(single, rebuilt);
			return finishWithNeighbors([rebuilt]);
		}

		const provenance = new BoundedProvenanceCollector();
		let allPercent = true;
		const meta: {
			quantumPrecision: number | null;
			numberFormat: UncertainNumberFormatDescriptor | null | undefined;
		} = { quantumPrecision: Number.NEGATIVE_INFINITY, numberFormat: undefined };

		const slots: ScenarioSortSlot[] = nonVacuous.map((v) => {
			if (v instanceof UncertainNumber) {
				provenance.addAll(v.sources);
				allPercent = allPercent && v.isPercent;
				mergeFoldedNumericMeta(meta, v);
				return { samples: v.samples, scalar: 0 };
			}
			allPercent = false;
			const num = typeof v === 'number' ? v : parseFiniteRangeNumber(v)!;
			mergeFoldedNumericMeta(meta, num);
			return { samples: null, scalar: num === 0 ? 0 : num };
		});

		const sortedVecs = sortSlotsScenarioWise(slots, direction, filterThis);
		const sources = provenance.finish();
		const qPrec =
			meta.quantumPrecision === null || meta.quantumPrecision === Number.NEGATIVE_INFINITY
				? null
				: meta.quantumPrecision;
		const fmt = meta.numberFormat ?? null;
		return finishWithNeighbors(
			sortedVecs.map(
				(vec) =>
					new UncertainNumber(vec, {
						isPercent: allPercent,
						quantumPrecision: qPrec,
						numberFormat: fmt,
						sources,
					}),
			),
		);
	}

	// 2. Homogeneous duration domain (`DurationDrop` / `UncertainDuration`)
	if (nonVacuous.every((v) => v instanceof UncertainDuration || isDurationDropInstance(v))) {
		const spans: (UncertainDuration | DurationSpanValue)[] = [];
		let anyMs = false;
		let dispGrain: DurationGrain | null = null;
		let lang = options.language;

		for (let idx = 0; idx < nonVacuous.length; idx++) {
			const v = nonVacuous[idx]!;
			if (v instanceof UncertainDuration) {
				if (idx === 0) lang = v.language;
				if (v.grain === 'ms') anyMs = true;
				dispGrain = dispGrain
					? finerDurationGrain(dispGrain, v.displayGrain)
					: v.displayGrain;
				spans.push(v);
			} else {
				const sp = coerceToDurationSpan(v);
				if (!sp) return null;
				if (idx === 0 && 'language' in (v as DurationDrop)) {
					lang = (v as DurationDrop).language;
				}
				if (sp.grain !== 'day') anyMs = true;
				dispGrain = dispGrain ? finerDurationGrain(dispGrain, sp.grain) : sp.grain;
				spans.push(sp);
			}
		}

		if (nonVacuous.length === 1 && nonVacuous[0] instanceof UncertainDuration) {
			const single = nonVacuous[0];
			const rebuilt = new UncertainDuration(
				cloneCleanSamples(single.samples, filterThis),
				single.grain,
				{
					displayGrain: single.displayGrain,
					language: single.language,
					sources: single.sources,
				},
			);
			forwardWindowNeighbors(single, rebuilt);
			return finishWithNeighbors([rebuilt]);
		}

		const grain: 'day' | 'ms' = anyMs ? 'ms' : 'day';
		const finalDisp: DurationGrain = grain === 'day' ? 'day' : (dispGrain ?? 'minute');
		const provenance = new BoundedProvenanceCollector();

		const slots: ScenarioSortSlot[] = spans.map((item) => {
			if (item instanceof UncertainDuration) {
				provenance.addAll(item.sources);
				if (item.grain === 'day' && grain === 'ms') {
					chargeScenarioSortMemory(filterThis, UNCERTAIN_SCENARIO_COUNT);
					const scaled = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						scaled[i] = item.samples[i]! * MS_PER_DAY;
					}
					return { samples: scaled, scalar: 0 };
				}
				return { samples: item.samples, scalar: 0 };
			}
			const ms = toMeanDurationMs(item);
			const rawScalar =
				grain === 'day' && item.months === 0 && item.grain === 'day'
					? item.days
					: grain === 'day'
						? ms / MS_PER_DAY
						: ms;
			return { samples: null, scalar: rawScalar === 0 ? 0 : rawScalar };
		});

		const sortedVecs = sortSlotsScenarioWise(slots, direction, filterThis);
		const sources = provenance.finish();
		return finishWithNeighbors(
			sortedVecs.map(
				(vec) =>
					new UncertainDuration(vec, grain, {
						displayGrain: finalDisp,
						language: lang,
						sources,
					}),
			),
		);
	}

	// 3. Homogeneous temporal domain (`TemporalDrop` / temporal ISO string / `UncertainTemporalInterval`)
	const tempItems: (TemporalDrop | UncertainTemporalInterval)[] = [];
	for (const v of nonVacuous) {
		if (v instanceof UncertainTemporalInterval || v instanceof TemporalDrop) {
			tempItems.push(v);
			continue;
		}
		if (typeof v === 'string') {
			const coerced = coerceToTemporalGroupDrop(
				v,
				options.timeZone,
				options.referenceTimeMs,
				false,
			);
			if (coerced) {
				tempItems.push(coerced);
				continue;
			}
		}
		return null;
	}

	if (tempItems.length === 1 && tempItems[0] instanceof UncertainTemporalInterval) {
		return finishWithNeighbors([tempItems[0]]);
	}

	const provenance = new BoundedProvenanceCollector();
	let tempGrain: UncertainTemporalGrain = 'day';
	const effectiveTz = tempItems[0]?.timeZone ?? options.timeZone;
	const effectiveRefMs = tempItems[0]?.referenceTimeMs ?? options.referenceTimeMs;
	const slots: ScenarioSortSlot[] = tempItems.map((item) => {
		if (item instanceof UncertainTemporalInterval) {
			provenance.addAll(item.sources);
			tempGrain = finerTempGrain(tempGrain, item.grain);
			return { samples: item.startMs, scalar: 0 };
		}
		const g: UncertainTemporalGrain =
			item.grain === 'ms' || item.grain === 'second' || item.grain === 'minute'
				? item.grain
				: 'day';
		tempGrain = finerTempGrain(tempGrain, g);
		return { samples: null, scalar: item.start === 0 ? 0 : item.start };
	});

	const sortedVecs = sortSlotsScenarioWise(slots, direction, filterThis);
	const sources = provenance.finish();
	return finishWithNeighbors(
		sortedVecs.map((vec) =>
			buildTemporalDropFromStartVector(
				vec,
				tempGrain,
				effectiveTz,
				effectiveRefMs,
				options.language,
				sources,
			),
		),
	);
}
