import { isVacuousOccurrence } from '@core/search';
import { TypeGuards } from 'liquidjs';
import { coerceToTemporalGroupDrop } from './group-filter';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	markLazyFilter,
	type ParsedArgList,
	type ParsedPositionalArg,
	registerFilterPass1Validator,
	resolveDynamicLeafTargetSegmentsSync,
	resolveStaticTargetSegments,
	writeDeepTargetPath,
} from './rhizome-arg-parser';
import { hasClassifierSegmentSubToken } from './liquid-4vl-tokens';
import { evalExprWithItemSync } from './rhizome-context-scope';
import {
	type DisplayGrain,
	finestDisplayGrain,
	formatEpochMsAtGrain,
	parseFiniteRangeNumber,
	readContextTemporalMeta,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import { coerceNumericEndpointToTemporalDrop } from './temporal-range-tokenizer';

type AttributeDomain = 'unknown' | 'number' | 'temporal';

/**
 * Per-attribute cumulative metrics at a single index step, augmented with the
 * whole-array `total*` `camelCase` summary metrics.
 */
export interface AggregateStepMetrics {
	indexCount: number;
	valueCount: number;
	sum: number | null;
	average: number | null;
	min: number | TemporalDrop | null;
	max: number | TemporalDrop | null;
	interval: [number, number] | TemporalDrop | null;
	totalIndexCount: number;
	totalValueCount: number;
	totalSum: number | null;
	totalAverage: number | null;
	totalMin: number | TemporalDrop | null;
	totalMax: number | TemporalDrop | null;
	totalInterval: [number, number] | TemporalDrop | null;
}

/**
 * Whole-array `camelCase` summary metrics attached to `result.<attr>` (and mirrored at
 * top-level on `result` when aggregating a single attribute).
 */
export interface AggregateTotalMetrics {
	totalIndexCount: number;
	totalValueCount: number;
	totalSum: number | null;
	totalAverage: number | null;
	totalMin: number | TemporalDrop | null;
	totalMax: number | TemporalDrop | null;
	totalInterval: [number, number] | TemporalDrop | null;
}

interface GroupedAttributeSelector {
	readonly outputSegments: readonly string[];
	readonly args: ParsedPositionalArg[];
}

interface AttributeAccumulator {
	readonly group: GroupedAttributeSelector;
	domain: AttributeDomain;
	valueCount: number;
	numSum: number;
	numMin: number;
	numMax: number;
	tempMin: TemporalDrop | null;
	tempMax: TemporalDrop | null;
	tempFinestGrain: DisplayGrain | null;
	cachedNumInterval: [number, number] | null;
	cachedTempInterval: TemporalDrop | null;
}

function createAttributeAccumulator(group: GroupedAttributeSelector): AttributeAccumulator {
	return {
		group,
		domain: 'unknown',
		valueCount: 0,
		numSum: 0,
		numMin: Number.POSITIVE_INFINITY,
		numMax: Number.NEGATIVE_INFINITY,
		tempMin: null,
		tempMax: null,
		tempFinestGrain: null,
		cachedNumInterval: null,
		cachedTempInterval: null,
	};
}

function buildCoveringTemporalInterval(
	minDrop: TemporalDrop,
	maxDrop: TemporalDrop,
	grain: DisplayGrain,
	timeZone: string,
	referenceTimeMs: number,
): TemporalDrop {
	const start = minDrop.start;
	const end = Math.max(start + 1, maxDrop.end);
	const leftIso = formatEpochMsAtGrain(start, grain, timeZone);
	const rightIso = formatEpochMsAtGrain(Math.max(start, end - 1), grain, timeZone);
	return new TemporalDrop({
		start,
		end,
		grain,
		isRange: true,
		timeZone,
		referenceTimeMs,
		raw: `${leftIso}..${rightIso}`,
	});
}

function foldNumberIntoAccumulator(acc: AttributeAccumulator, val: number): void {
	acc.valueCount += 1;
	const nextSum = acc.numSum + val;
	acc.numSum = nextSum === 0 ? 0 : nextSum;
	let boundsChanged = false;
	if (val < acc.numMin) {
		acc.numMin = val;
		boundsChanged = true;
	}
	if (val > acc.numMax) {
		acc.numMax = val;
		boundsChanged = true;
	}
	if (boundsChanged) {
		acc.cachedNumInterval = null;
	}
}

function foldTemporalIntoAccumulator(acc: AttributeAccumulator, drop: TemporalDrop): void {
	acc.valueCount += 1;
	let boundsChanged = false;
	if (
		acc.tempMin === null ||
		drop.start < acc.tempMin.start ||
		(drop.start === acc.tempMin.start && drop.end < acc.tempMin.end)
	) {
		acc.tempMin = drop;
		boundsChanged = true;
	}
	if (
		acc.tempMax === null ||
		drop.end > acc.tempMax.end ||
		(drop.end === acc.tempMax.end && drop.start > acc.tempMax.start)
	) {
		acc.tempMax = drop;
		boundsChanged = true;
	}
	const nextGrain =
		acc.tempFinestGrain === null
			? drop.grain
			: finestDisplayGrain(acc.tempFinestGrain, drop.grain);
	if (nextGrain !== acc.tempFinestGrain) {
		acc.tempFinestGrain = nextGrain;
		boundsChanged = true;
	}
	if (boundsChanged) {
		acc.cachedTempInterval = null;
	}
}

function feedCandidateIntoAccumulator(
	acc: AttributeAccumulator,
	rawCandidate: unknown,
	timeZone: string,
	referenceTimeMs: number,
): void {
	const c = unwrapLiquidValue(rawCandidate);
	if (isVacuousOccurrence(c)) {
		return;
	}

	if (c instanceof TemporalDrop) {
		if (acc.domain === 'number') return;
		acc.domain = 'temporal';
		foldTemporalIntoAccumulator(acc, c);
		return;
	}

	if (typeof c === 'number') {
		if (acc.domain === 'temporal') {
			const coerced = coerceNumericEndpointToTemporalDrop(
				c,
				String(c),
				false,
				timeZone,
				referenceTimeMs,
			);
			if (coerced) {
				foldTemporalIntoAccumulator(acc, coerced);
			}
			return;
		}
		if (!Number.isFinite(c)) return;
		const clean = c === 0 ? 0 : c;
		acc.domain = 'number';
		foldNumberIntoAccumulator(acc, clean);
		return;
	}

	if (typeof c === 'string') {
		if (acc.domain !== 'temporal') {
			const num = parseFiniteRangeNumber(c);
			if (num !== null) {
				const clean = num === 0 ? 0 : num;
				acc.domain = 'number';
				foldNumberIntoAccumulator(acc, clean);
				return;
			}
		}
		if (acc.domain !== 'number') {
			const temp = coerceToTemporalGroupDrop(c, timeZone, referenceTimeMs);
			if (temp) {
				acc.domain = 'temporal';
				foldTemporalIntoAccumulator(acc, temp);
			}
		}
	}
}

function buildStepMetricsFromAccumulator(
	acc: AttributeAccumulator,
	indexCount: number,
	totalIndexCount: number,
	timeZone: string,
	referenceTimeMs: number,
): AggregateStepMetrics {
	if (acc.valueCount === 0 || acc.domain === 'unknown') {
		return {
			indexCount,
			valueCount: 0,
			sum: null,
			average: null,
			min: null,
			max: null,
			interval: null,
			totalIndexCount,
			totalValueCount: 0,
			totalSum: null,
			totalAverage: null,
			totalMin: null,
			totalMax: null,
			totalInterval: null,
		};
	}

	if (acc.domain === 'number') {
		const sum = acc.numSum === 0 ? 0 : acc.numSum;
		const rawAvg = sum / acc.valueCount;
		const average = rawAvg === 0 ? 0 : rawAvg;
		const min = acc.numMin === 0 ? 0 : acc.numMin;
		const max = acc.numMax === 0 ? 0 : acc.numMax;
		if (acc.cachedNumInterval === null) {
			acc.cachedNumInterval = [min, max];
		}
		return {
			indexCount,
			valueCount: acc.valueCount,
			sum,
			average,
			min,
			max,
			interval: acc.cachedNumInterval,
			totalIndexCount,
			totalValueCount: 0,
			totalSum: null,
			totalAverage: null,
			totalMin: null,
			totalMax: null,
			totalInterval: null,
		};
	}

	const minDrop = acc.tempMin!;
	const maxDrop = acc.tempMax!;
	const grain = acc.tempFinestGrain ?? minDrop.grain;
	if (acc.cachedTempInterval === null) {
		acc.cachedTempInterval = buildCoveringTemporalInterval(
			minDrop,
			maxDrop,
			grain,
			timeZone,
			referenceTimeMs,
		);
	}
	return {
		indexCount,
		valueCount: acc.valueCount,
		sum: null,
		average: null,
		min: minDrop,
		max: maxDrop,
		interval: acc.cachedTempInterval,
		totalIndexCount,
		totalValueCount: 0,
		totalSum: null,
		totalAverage: null,
		totalMin: null,
		totalMax: null,
		totalInterval: null,
	};
}

/**
 * Pass-1 validator for `agg: <Expr> [as <TargetPath>], ...`.
 */
export function validateAggFilterArgs(
	args: ParsedArgList,
	_name: string,
	err: (message: string) => Error,
): void {
	assertNoDirectionModifiers(args, "'| agg'", err);
	assertNoAsClauses(args, "'| agg'", err, { allowPositional: true, allowNamed: false });
	assertAllowedNamedKeys(args, new Set(), "'| agg'", err);
	if (args.positional.length === 0) {
		throw err("'| agg' requires at least one expression (e.g. '| agg: properties.hours').");
	}
	for (const pos of args.positional) {
		assertNotQuotedPropertyKey(pos.expr, '| agg', err);
		if (pos.targetPath !== null) continue;
		if (resolveStaticTargetSegments(pos) !== null) continue;
		if (
			TypeGuards.isPropertyAccessToken(pos.expr) &&
			pos.expr.variable === undefined &&
			pos.expr.props.length >= 2 &&
			!hasClassifierSegmentSubToken(pos.expr)
		) {
			continue;
		}
		throw err(
			`Expression '${pos.rawExpr}' in '| agg' requires an explicit 'as <key>' alias (e.g. '${pos.rawExpr} as total').`,
		);
	}
}

registerFilterPass1Validator('agg', validateAggFilterArgs);

/**
 * Liquid `agg` filter: computes single-pass cumulative (per-index) and whole-array
 * (`total*`) `camelCase` aggregations across an array of objects for one or more expressions,
 * returning an indexable array with summary properties attached.
 */
export const aggFilter = markLazyFilter(function aggFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList,
): unknown[] & Record<string, unknown> {
	const ctx = getFilterContext(this);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);

	const unwrappedInput = unwrapLiquidValue(input);
	const rows: readonly unknown[] = Array.isArray(unwrappedInput) ? unwrappedInput : [];

	const groupedSelectors: GroupedAttributeSelector[] = [];
	const byKey = new Map<string, GroupedAttributeSelector>();
	for (const pos of args.positional) {
		const segs = resolveDynamicLeafTargetSegmentsSync(pos, ctx);
		if (!segs || segs.length === 0) continue;
		const canonicalPathKey = JSON.stringify(segs);
		const existing = byKey.get(canonicalPathKey);
		if (existing) {
			existing.args.push(pos);
		} else {
			const group: GroupedAttributeSelector = { outputSegments: segs, args: [pos] };
			byKey.set(canonicalPathKey, group);
			groupedSelectors.push(group);
		}
	}

	const totalIndexCount = rows.length;
	const accumulators = groupedSelectors.map((group) => createAttributeAccumulator(group));
	const stepsByRow: AggregateStepMetrics[][] = [];

	for (let i = 0; i < totalIndexCount; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const row = rows[i];
		const indexCount = i + 1;
		const rowSteps: AggregateStepMetrics[] = [];
		for (let s = 0; s < accumulators.length; s++) {
			const acc = accumulators[s]!;
			for (const pos of acc.group.args) {
				const rawVal = evalExprWithItemSync(pos.expr, ctx, row);
				if (Array.isArray(rawVal)) {
					for (const candidate of rawVal) {
						feedCandidateIntoAccumulator(acc, candidate, timeZone, referenceTimeMs);
					}
				} else {
					feedCandidateIntoAccumulator(acc, rawVal, timeZone, referenceTimeMs);
				}
			}
			rowSteps.push(
				buildStepMetricsFromAccumulator(
					acc,
					indexCount,
					totalIndexCount,
					timeZone,
					referenceTimeMs,
				),
			);
		}
		stepsByRow.push(rowSteps);
	}

	const totalMetricsByAttr: AggregateTotalMetrics[] = accumulators.map((acc, s) => {
		const finalStep =
			totalIndexCount > 0
				? stepsByRow[totalIndexCount - 1]![s]!
				: buildStepMetricsFromAccumulator(
						acc,
						0,
						totalIndexCount,
						timeZone,
						referenceTimeMs,
					);
		return {
			totalIndexCount,
			totalValueCount: finalStep.valueCount,
			totalSum: finalStep.sum,
			totalAverage: finalStep.average,
			totalMin: finalStep.min,
			totalMax: finalStep.max,
			totalInterval: finalStep.interval,
		};
	});

	const result = [] as unknown as unknown[] & Record<string, unknown>;
	const isSingleAttr = accumulators.length === 1;

	for (let i = 0; i < totalIndexCount; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const indexCount = i + 1;
		const stepObj: Record<string, unknown> = {};
		const rowSteps = stepsByRow[i]!;

		for (let s = 0; s < accumulators.length; s++) {
			const stepMetrics = rowSteps[s]!;
			const totals = totalMetricsByAttr[s]!;
			stepMetrics.totalValueCount = totals.totalValueCount;
			stepMetrics.totalSum = totals.totalSum;
			stepMetrics.totalAverage = totals.totalAverage;
			stepMetrics.totalMin = totals.totalMin;
			stepMetrics.totalMax = totals.totalMax;
			stepMetrics.totalInterval = totals.totalInterval;

			if (isSingleAttr) {
				stepObj.valueCount = stepMetrics.valueCount;
				stepObj.sum = stepMetrics.sum;
				stepObj.average = stepMetrics.average;
				stepObj.min = stepMetrics.min;
				stepObj.max = stepMetrics.max;
				stepObj.interval = stepMetrics.interval;
				stepObj.totalValueCount = stepMetrics.totalValueCount;
				stepObj.totalSum = stepMetrics.totalSum;
				stepObj.totalAverage = stepMetrics.totalAverage;
				stepObj.totalMin = stepMetrics.totalMin;
				stepObj.totalMax = stepMetrics.totalMax;
				stepObj.totalInterval = stepMetrics.totalInterval;
			}
		}

		for (let s = 0; s < accumulators.length; s++) {
			writeDeepTargetPath(stepObj, accumulators[s]!.group.outputSegments, rowSteps[s]!);
		}

		stepObj.indexCount = indexCount;
		stepObj.totalIndexCount = totalIndexCount;

		result.push(stepObj);
	}

	if (isSingleAttr) {
		const totals = totalMetricsByAttr[0]!;
		result.totalValueCount = totals.totalValueCount;
		result.totalSum = totals.totalSum;
		result.totalAverage = totals.totalAverage;
		result.totalMin = totals.totalMin;
		result.totalMax = totals.totalMax;
		result.totalInterval = totals.totalInterval;
	}

	for (let s = 0; s < accumulators.length; s++) {
		const totals = totalMetricsByAttr[s]!;
		writeDeepTargetPath(result, accumulators[s]!.group.outputSegments, { ...totals });
	}

	result.totalIndexCount = totalIndexCount;

	return result;
});
