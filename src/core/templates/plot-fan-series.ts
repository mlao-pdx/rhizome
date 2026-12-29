import { MS_PER_DAY, parseSingleTemporalAtom, toMeanDurationMs } from '@core/search';
import {
	type DecodedFanSketch,
	encodeFanSketchBase64,
	FAN_SKETCH_MAX_STEPS,
	FanSeriesDrop,
	type FanSketchDomain,
	type FanSketchStep,
	isAnyUncertainDrop,
	snapTemporalInstantToInterval,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainDuration,
	UncertainNumber,
	type UncertainNumberFormatDescriptor,
	type UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import type { Context, ValueToken } from 'liquidjs';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import {
	autoResolveRecordUncertainValue,
	extractStepQuantiles,
	formatStepXLabelAndScalar,
	type RawExtractedStep,
} from './plot-fan-step-extract';
import type { PlotTargetOverlay } from './plot-svg-render';
import { isPlainRecord, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import { evalExprWithItemSync } from './rhizome-context-scope';
import {
	normalizeRelativeTemporalString,
	parseFiniteRangeNumber,
	readContextTemporalMeta,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import { getWindowNeighborsFromCollection } from './window-neighbors';

export type ResolvedPlotSequence =
	| { readonly kind: 'empty' }
	| {
			readonly kind: 'single';
			readonly drop:
				| UncertainNumber
				| UncertainDuration
				| UncertainTemporalInterval
				| UncertainNumericInterval;
	  }
	| { readonly kind: 'fan'; readonly fan: FanSeriesDrop };

export function resolveFanSeriesFromItems(
	items: readonly unknown[],
	xExpr: ValueToken | null,
	yExpr: ValueToken | null,
	ctx: Context,
	filterThis?: LiquidFilterThis | void,
): ResolvedPlotSequence {
	const meta = readContextTemporalMeta(ctx);
	const { timeZone, referenceTimeMs } = meta;
	const language = meta.language?.trim() || 'en';
	const extracted: RawExtractedStep[] = [];

	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(filterThis);
		}
		const rawItem = items[i];
		if (rawItem === null || rawItem === undefined) continue;
		const neighbors = getWindowNeighborsFromCollection(items, i);
		const xVal = xExpr ? evalExprWithItemSync(xExpr, ctx, rawItem, neighbors) : i + 1;
		const { xLabel, xScalar } = formatStepXLabelAndScalar(xVal, extracted.length + 1);
		const rawY = yExpr
			? evalExprWithItemSync(yExpr, ctx, rawItem, neighbors)
			: isPlainRecord(unwrapLiquidValue(rawItem)) && !isAnyUncertainDrop(rawItem)
				? autoResolveRecordUncertainValue(
						unwrapLiquidValue(rawItem) as Record<string, unknown>,
					)
				: rawItem;
		const step = extractStepQuantiles(rawY, xLabel, xScalar, timeZone, referenceTimeMs);
		if (step !== null) extracted.push(step);
	}

	if (extracted.length === 0) return { kind: 'empty' };
	const firstDom = extracted[0]!.domain;
	for (let i = 1; i < extracted.length; i++) {
		if (extracted[i]!.domain !== firstDom) {
			throw new Error(
				`Mixed Y-axis domains ('${firstDom}' and '${extracted[i]!.domain}') in sequence '| plot'; keep all steps in one consistent unit domain.`,
			);
		}
	}

	if (extracted.length === 1) {
		const only = extracted[0]!;
		if (only.singleItemDrop) return { kind: 'single', drop: only.singleItemDrop };
		const arr = new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(only.p50);
		if (only.domain === 'duration') {
			return {
				kind: 'single',
				drop: new UncertainDuration(arr, only.durationGrain, {
					displayGrain: only.durationDisplayGrain,
					language,
				}),
			};
		}
		if (only.domain === 'temporal') {
			const snapped = snapTemporalInstantToInterval(only.p50, only.temporalGrain, timeZone);
			const startArr = new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(snapped.start);
			const endArr = new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(snapped.end);
			return {
				kind: 'single',
				drop: new UncertainTemporalInterval({
					startMs: startArr,
					endMs: endArr,
					grain: only.temporalGrain,
					timeZone,
					referenceTimeMs,
				}),
			};
		}
		return {
			kind: 'single',
			drop: new UncertainNumber(arr, {
				isPercent: only.domain === 'percent',
				numberFormat: only.numberFormat,
			}),
		};
	}

	let strided = extracted;
	if (extracted.length > FAN_SKETCH_MAX_STEPS) {
		strided = new Array<RawExtractedStep>(FAN_SKETCH_MAX_STEPS);
		for (let j = 0; j < FAN_SKETCH_MAX_STEPS; j++) {
			const idx = Math.round((j * (extracted.length - 1)) / (FAN_SKETCH_MAX_STEPS - 1));
			strided[j] = extracted[idx]!;
		}
	}

	const k = strided.length;
	let allMonotonicIncreasing = strided.every((s) => s.xScalar !== null);
	if (allMonotonicIncreasing) {
		for (let i = 1; i < k; i++) {
			if (strided[i]!.xScalar! <= strided[i - 1]!.xScalar!) {
				allMonotonicIncreasing = false;
				break;
			}
		}
	}
	const xMin = allMonotonicIncreasing ? strided[0]!.xScalar! : 0;
	const xSpan = allMonotonicIncreasing ? strided[k - 1]!.xScalar! - xMin : 1;

	const grainRank = (g: 'day' | 'minute' | 'second' | 'ms'): number =>
		g === 'ms' ? 3 : g === 'second' ? 2 : g === 'minute' ? 1 : 0;

	let yMin = Infinity;
	let yMax = -Infinity;
	let numberFormat: UncertainNumberFormatDescriptor | null = null;
	let finestTemporalGrain: 'day' | 'minute' | 'second' | 'ms' = strided[0]!.temporalGrain;
	for (let i = 0; i < k; i++) {
		const s = strided[i]!;
		if (s.p5 < yMin) yMin = s.p5;
		if (s.p95 > yMax) yMax = s.p95;
		if (!numberFormat && s.numberFormat) numberFormat = s.numberFormat;
		if (grainRank(s.temporalGrain) > grainRank(finestTemporalGrain)) {
			finestTemporalGrain = s.temporalGrain;
		}
	}

	const steps: FanSketchStep[] = strided.map((s, i) =>
		Object.freeze({
			xLabel: s.xLabel,
			xNorm: allMonotonicIncreasing && xSpan > 0 ? (s.xScalar! - xMin) / xSpan : i / (k - 1),
			p5: s.p5,
			p25: s.p25,
			p50: s.p50,
			p75: s.p75,
			p95: s.p95,
		}),
	);

	const sketch: DecodedFanSketch = Object.freeze({
		domain: firstDom,
		durationGrain: strided[0]!.durationGrain,
		temporalGrain: finestTemporalGrain,
		yMin,
		yMax,
		steps: Object.freeze(steps),
	});
	const durDisp = strided[0]!.durationDisplayGrain;
	const durationUnit =
		durDisp === 'day' ? 'd' : durDisp === 'second' ? 's' : durDisp === 'ms' ? 'ms' : 'min';
	const base64 = encodeFanSketchBase64(sketch);
	return {
		kind: 'fan',
		fan: new FanSeriesDrop({
			sketch,
			base64,
			numberFormat,
			durationUnit,
			language,
			timeZone,
			referenceTimeMs,
		}),
	};
}

export function resolveSharedPlotTargetOverlay(params: {
	readonly rawTarget: unknown;
	readonly domain: FanSketchDomain;
	readonly durationGrain: 'day' | 'ms';
	readonly formatNumber: (n: number) => string;
	readonly timeZone: string;
	readonly referenceTimeMs: number;
}): PlotTargetOverlay | null {
	const u = unwrapLiquidValue(params.rawTarget);
	if (u === null || u === undefined || u === '') return null;
	if (isAnyUncertainDrop(u)) {
		const err = new Error(
			"'target:' in '| plot' must be a crisp number, duration, or date rather than an uncertain range.",
		) as Error & { hint?: string };
		err.hint =
			"Pass a deterministic threshold to 'target:' (or compare two uncertain values directly with '<=').";
		throw err;
	}
	const desc =
		typeof u === 'string' || typeof u === 'number' || typeof u === 'boolean'
			? String(u)
			: typeof u;
	if (params.domain === 'number' || params.domain === 'percent') {
		const n = parseFiniteRangeNumber(u);
		if (n === null) {
			throw new Error(`'target:' in '| plot' expected a finite number, got '${desc}'.`);
		}
		return {
			scalar: n,
			label: params.formatNumber(n),
			serializedLiteral:
				params.domain === 'percent'
					? `${String(Number((n * 100).toPrecision(6)))}%`
					: String(n),
		};
	}
	if (params.domain === 'duration') {
		if (!isDurationDropInstance(u)) {
			throw new Error(
				`'target:' in '| plot' on a duration distribution expected a duration (e.g. '14d'), got '${desc}'.`,
			);
		}
		const sp = coerceToDurationSpan(u);
		if (!sp) return null;
		const ms = toMeanDurationMs(sp);
		const scalar = params.durationGrain === 'day' ? ms / MS_PER_DAY : ms;
		const serialized =
			sp.steps && sp.steps.length === 1
				? `${String(sp.steps[0]!.amount)}${sp.steps[0]!.unit}`
				: `${String(Math.round(ms))}ms`;
		return { scalar, label: u.toString(), serializedLiteral: serialized };
	}
	if (u instanceof TemporalDrop) {
		const iso = u.toString();
		const iv = u.toDateInterval();
		return { scalar: iv.start, label: iso, serializedLiteral: JSON.stringify(iso) };
	}
	if (typeof u === 'string') {
		const parsed = parseSingleTemporalAtom(normalizeRelativeTemporalString(u.trim()), {
			allowYearOnly: true,
			allowRelative: true,
			timeZone: params.timeZone,
			referenceTimeMs: params.referenceTimeMs,
		});
		if (parsed.ok) {
			return {
				scalar: parsed.interval.start,
				label: parsed.interval.raw,
				serializedLiteral: JSON.stringify(parsed.interval.raw),
			};
		}
	}
	throw new Error(
		`'target:' in '| plot' on a date/time distribution expected an ISO date or temporal value, got '${desc}'.`,
	);
}
