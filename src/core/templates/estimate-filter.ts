import {
	type DurationGrain,
	finerDurationGrain,
	isVacuousOccurrence,
	MS_PER_DAY,
	toMeanDurationMs,
} from '@core/search';
import {
	createSampleProvenanceSource,
	hashUncertainSeedTuple,
	packSamplesToSketchBase64,
	shuffleFloat64InPlace,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainDuration,
	UncertainNumber,
} from '@core/uncertain';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import { buildPredictiveEstimateQuantiles } from './estimate-math';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import { readRenderTelemetryCollector } from './render-telemetry';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprWithItemSync } from './rhizome-context-scope';
import {
	parseFiniteRangeNumber,
	readContextTemporalMeta,
	unwrapLiquidValue,
} from './temporal-drop';
import { readTemplateTargetState } from './template-target-state';
import { nextUncertainLocalOrInlineSeed } from './uncertain-liquid-tokens';
import { getWindowNeighborsFromCollection } from './window-filter';

const MIN_ESTIMATE_ITEMS = 3;

registerFilterPass1Validator('estimate', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| estimate'", err);
	assertNoAsClauses(args, "'| estimate'", err);
	assertAllowedNamedKeys(args, new Set(), "'| estimate'", err);
	if (args.positional.length > 1) {
		throw err("'| estimate' accepts at most 1 expression (e.g. '| estimate: .cycleTime').");
	}
	if (args.positional.length === 1) {
		assertNotQuotedPropertyKey(args.positional[0]!.expr, '| estimate', err);
	}
});

/**
 * Empirical small-sample predictive estimator (`items | estimate [: <Expr>]`, `Uncertainty.md` §4.3):
 * - Extracts valid crisp or uncertain `number` or `DurationDrop` observations (skipping vacuous
 *   and invalid entries; returning `null` on mixed number + duration).
 * - Returns `null` when valid item count `n < 3` (recording a helpful `Template Walkthrough`
 *   notice in `rhizome-sample` when `0 < n < 3` so `| default: ~low, likely, high~` hands off cleanly).
 * - Preserves single-item scale, widens small-sample tails via Student-`t_{n-1}` predictive factor
 *   `sqrt(1 + 1 / n)`, shuffles `UNCERTAIN_SCENARIO_COUNT` quantiles via the call-site AST seed
 *   tuple, and attaches `"estimated from N items"` provenance.
 */
export const estimateFilter = markLazyFilter(function estimateFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): UncertainNumber | UncertainDuration | null {
	const unwrapped = unwrapLiquidValue(input);
	if (!Array.isArray(unwrapped) || unwrapped.length === 0) return null;
	const items: readonly unknown[] = unwrapped;

	const ctx = getFilterContext(this);
	const { language } = readContextTemporalMeta(ctx);
	const lang = language && language.trim().length > 0 ? language.trim() : 'en';
	const keyExpr = args.positional[0]?.expr ?? null;
	const rawArgLabel = args.positional[0]?.rawExpr ?? '';
	const exprLabel = keyExpr ? `| estimate: ${rawArgLabel}` : '| estimate';

	type EstimateDomain = 'unknown' | 'number' | 'duration' | 'conflict';
	let domain: EstimateDomain = 'unknown';
	let validItemCount = 0;
	const nums: number[] = [];
	const durScalars: number[] = [];
	let durGrain: 'day' | 'ms' = 'day';
	let durDisp: DurationGrain = 'day';

	const pushScalarObs = (rawVal: unknown, countItem: boolean): void => {
		if (domain === 'conflict') return;
		const u = unwrapLiquidValue(rawVal);
		if (Array.isArray(u)) {
			for (let j = 0; j < u.length; j++) pushScalarObs(u[j], countItem);
			return;
		}
		if (isVacuousOccurrence(u)) return;
		if (u instanceof UncertainNumber) {
			if (domain !== 'unknown' && domain !== 'number') {
				domain = 'conflict';
				return;
			}
			domain = 'number';
			if (countItem) validItemCount++;
			// Pool 20 stratified quantiles from uncertain input
			for (let q = 0; q < 20; q++) {
				const idx = Math.floor(((q + 0.5) / 20) * UNCERTAIN_SCENARIO_COUNT);
				nums.push(u.samples[idx]!);
			}
			return;
		}
		if (u instanceof UncertainDuration) {
			if (domain !== 'unknown' && domain !== 'duration') {
				domain = 'conflict';
				return;
			}
			domain = 'duration';
			if (countItem) validItemCount++;
			if (durGrain === 'day' && u.grain === 'ms') {
				for (let k = 0; k < durScalars.length; k++)
					durScalars[k] = durScalars[k]! * MS_PER_DAY;
				durGrain = 'ms';
			}
			durDisp = durGrain === 'day' ? 'day' : finerDurationGrain(durDisp, u.displayGrain);
			const factor = u.grain === 'day' && durGrain === 'ms' ? MS_PER_DAY : 1;
			for (let q = 0; q < 20; q++) {
				const idx = Math.floor(((q + 0.5) / 20) * UNCERTAIN_SCENARIO_COUNT);
				durScalars.push(u.samples[idx]! * factor);
			}
			return;
		}
		if (isDurationDropInstance(u)) {
			const sp = coerceToDurationSpan(u);
			if (!sp) return;
			if (domain !== 'unknown' && domain !== 'duration') {
				domain = 'conflict';
				return;
			}
			domain = 'duration';
			if (countItem) validItemCount++;
			if (durGrain === 'day' && sp.grain !== 'day') {
				for (let k = 0; k < durScalars.length; k++)
					durScalars[k] = durScalars[k]! * MS_PER_DAY;
				durGrain = 'ms';
			}
			durDisp = durGrain === 'day' ? 'day' : finerDurationGrain(durDisp, sp.grain);
			const ms = toMeanDurationMs(sp);
			durScalars.push(
				durGrain === 'day' && sp.months === 0 && sp.grain === 'day'
					? sp.days
					: durGrain === 'day'
						? ms / MS_PER_DAY
						: ms,
			);
			return;
		}
		if (typeof u === 'number') {
			if (!Number.isFinite(u)) return;
			if (domain !== 'unknown' && domain !== 'number') {
				domain = 'conflict';
				return;
			}
			domain = 'number';
			if (countItem) validItemCount++;
			nums.push(u === 0 ? 0 : u);
			return;
		}
		if (typeof u === 'string') {
			const parsedNum = parseFiniteRangeNumber(u);
			if (parsedNum !== null) {
				if (domain !== 'unknown' && domain !== 'number') {
					domain = 'conflict';
					return;
				}
				domain = 'number';
				if (countItem) validItemCount++;
				nums.push(parsedNum === 0 ? 0 : parsedNum);
			}
		}
	};

	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(this);
		const neighbors = getWindowNeighborsFromCollection(items, i);
		const v = keyExpr ? evalExprWithItemSync(keyExpr, ctx, items[i], neighbors) : items[i];
		pushScalarObs(v, true);
		if ((domain as EstimateDomain) === 'conflict') return null;
	}

	const finalDomain = domain as EstimateDomain;
	if (finalDomain === 'unknown' || finalDomain === 'conflict') return null;

	if (validItemCount < MIN_ESTIMATE_ITEMS) {
		if (validItemCount > 0 && ctx) {
			const telemetry = readRenderTelemetryCollector(ctx);
			if (telemetry && telemetry.estimateColdStarts.length < 8) {
				telemetry.estimateColdStarts.push({ label: exprLabel, count: validItemCount });
			}
		}
		return null;
	}

	const seedTuple = nextUncertainLocalOrInlineSeed(ctx, args);
	const seed = hashUncertainSeedTuple(seedTuple);
	const provLabel = `estimated from ${String(validItemCount)} items`;
	const hostDocPath = readTemplateTargetState(ctx)?.sourcePath || null;

	if (finalDomain === 'number') {
		nums.sort((a, b) => a - b);
		const samples = buildPredictiveEstimateQuantiles(nums);
		const sketchBase64 = packSamplesToSketchBase64(samples);
		shuffleFloat64InPlace(samples, seed);
		const src = createSampleProvenanceSource({
			seedTuple,
			samples,
			label: provLabel,
			docPath: hostDocPath,
			propOrVar: rawArgLabel || null,
			sketchBase64,
			itemCount: validItemCount,
		});
		return new UncertainNumber(samples, { sources: Object.freeze([src]) });
	}

	durScalars.sort((a, b) => a - b);
	const samples = buildPredictiveEstimateQuantiles(durScalars);
	const sketchBase64 = packSamplesToSketchBase64(samples, {
		subGrain: durGrain === 'day' ? 'day' : 'minute',
	});
	shuffleFloat64InPlace(samples, seed);
	const src = createSampleProvenanceSource({
		seedTuple,
		samples,
		label: provLabel,
		docPath: hostDocPath,
		propOrVar: rawArgLabel || null,
		sketchBase64,
		itemCount: validItemCount,
	});
	return new UncertainDuration(samples, durGrain, {
		displayGrain: durDisp,
		language: lang,
		sources: Object.freeze([src]),
	});
});
