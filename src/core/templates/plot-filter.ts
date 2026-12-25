import { MS_PER_DAY, parseSingleTemporalAtom, toMeanDurationMs } from '@core/search';
import {
	isAnyUncertainDrop,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import type { Liquid } from 'liquidjs';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import { extractDriversSubjectTitles } from './drivers-svg-render';
import {
	type PlotTargetOverlay,
	renderOneTimeFrozenPlotBlock,
	renderReactiveBooleanPlotHtml,
	renderReactiveContinuousPlotHtml,
} from './plot-svg-render';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterOutputSize, checkFilterRenderLimit } from './render-limits';
import { readRenderTelemetryCollector } from './render-telemetry';
import { inspectDropSplitClusterTelemetry } from './uncertain-cluster-format';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_EVALUATED_ARG_LIST,
	type EvaluatedArgList,
	markStructuredEagerFilter,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { isReactiveTemplateContext, readTemplateTargetState } from './template-target-state';
import {
	normalizeRelativeTemporalString,
	parseFiniteRangeNumber,
	readContextTemporalMeta,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';

const ALLOWED_PLOT_KEYS: ReadonlySet<string> = new Set(['target', 'title']);

registerFilterPass1Validator('plot', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| plot'", err);
	assertNoAsClauses(args, "'| plot'", err);
	assertAllowedNamedKeys(args, ALLOWED_PLOT_KEYS, "'| plot'", err);
	if (args.positional.length > 0) {
		throw err(
			"'| plot' takes no positional arguments; pass optional 'target:' or 'title:' as named arguments (e.g. '| plot: target: 2027-03-15, title: \"Forecast\"').",
		);
	}
});

function describeVal(val: unknown): string {
	if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
		return String(val);
	}
	return typeof val;
}

function resolvePlotTargetOverlay(
	rawTarget: unknown,
	drop:
		UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainNumericInterval,
	timeZone: string,
	referenceTimeMs: number,
): PlotTargetOverlay | null {
	const u = unwrapLiquidValue(rawTarget);
	if (u === null || u === undefined || u === '') return null;
	if (isAnyUncertainDrop(u)) {
		const err = new Error(
			"'target:' in '| plot' must be a crisp number, duration, or date rather than an uncertain range.",
		) as Error & { hint?: string };
		err.hint =
			"Pass a deterministic threshold to 'target:' (or compare two uncertain values directly with '<=').";
		throw err;
	}

	if (drop instanceof UncertainNumber || drop instanceof UncertainNumericInterval) {
		const n = parseFiniteRangeNumber(u);
		if (n === null) {
			throw new Error(
				`'target:' in '| plot' expected a finite number, got '${describeVal(u)}'.`,
			);
		}
		const label = drop.isPercent
			? `${String(Number((n * 100).toPrecision(4)))}%`
			: String(Number(n.toPrecision(4)));
		const serializedLiteral = drop.isPercent
			? `${String(Number((n * 100).toPrecision(6)))}%`
			: String(n);
		return { scalar: n, label, serializedLiteral };
	}

	if (drop instanceof UncertainDuration) {
		if (!isDurationDropInstance(u)) {
			throw new Error(
				`'target:' in '| plot' on a duration distribution expected a duration (e.g. '14d'), got '${describeVal(u)}'.`,
			);
		}
		const sp = coerceToDurationSpan(u);
		if (!sp) return null;
		const ms = toMeanDurationMs(sp);
		const scalar = drop.grain === 'day' ? ms / MS_PER_DAY : ms;
		const serialized =
			sp.steps && sp.steps.length === 1
				? `${String(sp.steps[0]!.amount)}${sp.steps[0]!.unit}`
				: `${String(Math.round(ms))}ms`;
		return { scalar, label: u.toString(), serializedLiteral: serialized };
	}

	if (u instanceof TemporalDrop) {
		const it = u.toDateInterval();
		const iso = u.toString();
		return { scalar: it.start, label: iso, serializedLiteral: JSON.stringify(iso) };
	}
	if (typeof u === 'string') {
		const parsed = parseSingleTemporalAtom(normalizeRelativeTemporalString(u.trim()), {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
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
		`'target:' in '| plot' on a date/time distribution expected an ISO date or temporal value, got '${describeVal(u)}'.`,
	);
}

/**
 * Block-level density & cumulative probability chart filter (`<UncertainExpr> | plot [: target: ..., title: ...]`).
 */
export const plotFilter = markStructuredEagerFilter(function plotFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): string {
	checkFilterRenderLimit(this);
	const u = unwrapLiquidValue(value);
	if (u === null || u === undefined || u === '') return '';

	if (!isAnyUncertainDrop(u)) {
		const err = new Error(
			`'| plot' requires an uncertain '~low, high~' distribution, '| estimate' forecast, or uncertain comparison, got ${typeof u}.`,
		) as Error & { hint?: string };
		err.hint =
			"Pipe an uncertain value into '| plot' (for example, '{{ ~10d, 15d, 25d~ | plot }}' or '{{ query.tasks | estimate: .days | default: ~2d, 5d~ | plot }}').";
		throw err;
	}

	const ctx = getFilterContext(this);
	const isReactive = isReactiveTemplateContext(ctx);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);

	let title: string | null = null;
	if (args.named.has('title')) {
		const rawTitle = unwrapLiquidValue(args.named.get('title'));
		if (
			typeof rawTitle === 'string' ||
			typeof rawTitle === 'number' ||
			typeof rawTitle === 'boolean'
		) {
			title = String(rawTitle).trim();
		}
	}

	if (u instanceof UncertainBoolean) {
		const out = isReactive
			? renderReactiveBooleanPlotHtml(u, title)
			: renderOneTimeFrozenPlotBlock(u, null, title);
		checkFilterOutputSize(out.length, this);
		return out;
	}

	if (ctx) {
		const collector = readRenderTelemetryCollector(ctx);
		if (collector) {
			const hostDocPath = readTemplateTargetState(ctx)?.sourcePath ?? null;
			const subj = extractDriversSubjectTitles(u, this, hostDocPath);
			const splitItem = inspectDropSplitClusterTelemetry(
				u,
				subj.subjectTitleText,
				hostDocPath,
			);
			if (splitItem) collector.recordSplitCluster(splitItem);
		}
	}

	const targetOverlay = args.named.has('target')
		? resolvePlotTargetOverlay(args.named.get('target'), u, timeZone, referenceTimeMs)
		: null;

	const out = isReactive
		? renderReactiveContinuousPlotHtml(u, targetOverlay, title)
		: renderOneTimeFrozenPlotBlock(u, targetOverlay, title);
	checkFilterOutputSize(out.length, this);
	return out;
});

export function registerPlotLiquidFilter(liquid: Liquid): void {
	liquid.registerFilter('plot', plotFilter);
}
