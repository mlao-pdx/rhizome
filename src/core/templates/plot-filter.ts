import {
	FanSeriesDrop,
	isAnyUncertainDrop,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { extractDriversSubjectTitles } from './drivers-svg-render';
import { unwrapCollectionInput } from './numeric-interval-drop';
import { renderOneTimeFrozenFanBlock, renderReactiveFanPlotHtml } from './plot-fan-render';
import { resolveFanSeriesFromItems, resolveSharedPlotTargetOverlay } from './plot-fan-series';
import {
	type PlotTargetOverlay,
	renderOneTimeFrozenPlotBlock,
	renderReactiveBooleanPlotHtml,
	renderReactiveContinuousPlotHtml,
} from './plot-svg-render';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterOutputSize, checkFilterRenderLimit } from './render-limits';
import { readRenderTelemetryCollector } from './render-telemetry';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprOuterSync } from './rhizome-context-scope';
import { isReactiveTemplateContext, readTemplateTargetState } from './template-target-state';
import { readContextTemporalMeta, unwrapLiquidValue } from './temporal-drop';
import { inspectDropSplitClusterTelemetry } from './uncertain-cluster-format';
import {
	buildFanPlotExplainCalloutMarkdown,
	buildPlotExplainCalloutMarkdown,
} from './uncertain-explain-callout';

const ALLOWED_PLOT_KEYS: ReadonlySet<string> = new Set(['target', 'title', 'x', 'y', 'explain']);

registerFilterPass1Validator('plot', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| plot'", err);
	assertNoAsClauses(args, "'| plot'", err);
	assertAllowedNamedKeys(args, ALLOWED_PLOT_KEYS, "'| plot'", err);
	if (args.positional.length > 0) {
		throw err(
			"'| plot' takes no positional arguments; pass optional 'target:', 'title:', 'x:', 'y:', or 'explain:' as named arguments.",
		);
	}
});

function resolvePlotTargetOverlay(
	rawTarget: unknown,
	drop:
		UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainNumericInterval,
	timeZone: string,
	referenceTimeMs: number,
): PlotTargetOverlay | null {
	const domain =
		drop instanceof UncertainDuration
			? 'duration'
			: drop instanceof UncertainTemporalInterval
				? 'temporal'
				: drop.isPercent
					? 'percent'
					: 'number';
	return resolveSharedPlotTargetOverlay({
		rawTarget,
		domain,
		durationGrain: drop instanceof UncertainDuration ? drop.grain : 'day',
		formatNumber: (n) =>
			drop instanceof UncertainNumber || drop instanceof UncertainNumericInterval
				? drop.formatScalarValue(n)
				: String(n),
		timeZone,
		referenceTimeMs,
	});
}

function renderSingleUncertainPlot(
	filterThis: LiquidFilterThis | void,
	u:
		| UncertainNumber
		| UncertainDuration
		| UncertainTemporalInterval
		| UncertainNumericInterval
		| UncertainBoolean,
	rawTarget: unknown,
	hasTarget: boolean,
	title: string | null,
	explain: boolean,
): string {
	const ctx = getFilterContext(filterThis);
	const isReactive = isReactiveTemplateContext(ctx);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);

	if (u instanceof UncertainBoolean) {
		let out = isReactive
			? renderReactiveBooleanPlotHtml(u, title)
			: renderOneTimeFrozenPlotBlock(u, null, title, explain);
		if (isReactive && explain) {
			out = `${out}\n${buildPlotExplainCalloutMarkdown(u, null)}\n`;
		}
		checkFilterOutputSize(out.length, filterThis);
		return out;
	}

	if (ctx) {
		const collector = readRenderTelemetryCollector(ctx);
		if (collector) {
			const hostDocPath = readTemplateTargetState(ctx)?.sourcePath ?? null;
			const subj = extractDriversSubjectTitles(u, filterThis, hostDocPath);
			const splitItem = inspectDropSplitClusterTelemetry(
				u,
				subj.subjectTitleText,
				hostDocPath,
			);
			if (splitItem) collector.recordSplitCluster(splitItem);
		}
	}

	const targetOverlay = hasTarget
		? resolvePlotTargetOverlay(rawTarget, u, timeZone, referenceTimeMs)
		: null;

	let out = isReactive
		? renderReactiveContinuousPlotHtml(u, targetOverlay, title)
		: renderOneTimeFrozenPlotBlock(u, targetOverlay, title, explain);
	if (isReactive && explain) {
		out = `${out}\n${buildPlotExplainCalloutMarkdown(u, targetOverlay)}\n`;
	}
	checkFilterOutputSize(out.length, filterThis);
	return out;
}

export const plotFilter = markLazyFilter(function plotFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): string {
	checkFilterRenderLimit(this);
	const ctx = getFilterContext(this);
	const isReactive = isReactiveTemplateContext(ctx);

	const titleArg = args.named.find((n) => n.key === 'title');
	const targetArg = args.named.find((n) => n.key === 'target');
	const explainArg = args.named.find((n) => n.key === 'explain');
	const xArg = args.named.find((n) => n.key === 'x');
	const yArg = args.named.find((n) => n.key === 'y');

	let title: string | null = null;
	if (titleArg) {
		const rawTitle = unwrapLiquidValue(evalExprOuterSync(titleArg.expr, ctx));
		if (
			typeof rawTitle === 'string' ||
			typeof rawTitle === 'number' ||
			typeof rawTitle === 'boolean'
		) {
			title = String(rawTitle).trim();
		}
	}

	let explain = false;
	if (explainArg) {
		const rawExp = unwrapLiquidValue(evalExprOuterSync(explainArg.expr, ctx));
		if (typeof rawExp !== 'boolean') {
			throw new Error("Option 'explain:' in '| plot' must evaluate to 'true' or 'false'.");
		}
		explain = rawExp;
	}

	const rawTarget = targetArg ? evalExprOuterSync(targetArg.expr, ctx) : undefined;

	if (isAnyUncertainDrop(value)) {
		if (xArg || yArg) {
			const err = new Error(
				"Options 'x:' and 'y:' in '| plot' apply only to sequence/trajectory inputs (such as '| cumulative' or '| spawn: N').",
			) as Error & { hint?: string };
			err.hint = "Omit 'x:' and 'y:' when plotting a single uncertain value.";
			throw err;
		}
		return renderSingleUncertainPlot(
			this,
			value,
			rawTarget,
			Boolean(targetArg),
			title,
			explain,
		);
	}

	const u = unwrapLiquidValue(value);
	if (u === null || u === undefined || u === '') return '';

	if (u instanceof FanSeriesDrop) {
		const targetOverlay = targetArg
			? resolveSharedPlotTargetOverlay({
					rawTarget,
					domain: u.sketch.domain,
					durationGrain: u.sketch.durationGrain,
					formatNumber: (n) => u.formatScalar(n),
					timeZone: u.timeZone,
					referenceTimeMs: u.referenceTimeMs,
				})
			: null;
		let out = isReactive
			? renderReactiveFanPlotHtml(u, targetOverlay, title)
			: renderOneTimeFrozenFanBlock(u, targetOverlay, title, explain);
		if (isReactive && explain) {
			out = `${out}\n${buildFanPlotExplainCalloutMarkdown(u, targetOverlay)}\n`;
		}
		checkFilterOutputSize(out.length, this);
		return out;
	}

	const seqCandidate = unwrapCollectionInput(u, '| plot');
	if (Array.isArray(seqCandidate)) {
		const resolved = resolveFanSeriesFromItems(
			seqCandidate,
			xArg ? xArg.expr : null,
			yArg ? yArg.expr : null,
			ctx,
			this,
		);
		if (resolved.kind === 'empty') return '';
		if (resolved.kind === 'single') {
			return renderSingleUncertainPlot(
				this,
				resolved.drop,
				rawTarget,
				Boolean(targetArg),
				title,
				explain,
			);
		}
		const fan = resolved.fan;
		const targetOverlay = targetArg
			? resolveSharedPlotTargetOverlay({
					rawTarget,
					domain: fan.sketch.domain,
					durationGrain: fan.sketch.durationGrain,
					formatNumber: (n) => fan.formatScalar(n),
					timeZone: fan.timeZone,
					referenceTimeMs: fan.referenceTimeMs,
				})
			: null;
		let out = isReactive
			? renderReactiveFanPlotHtml(resolved.fan, targetOverlay, title)
			: renderOneTimeFrozenFanBlock(resolved.fan, targetOverlay, title, explain);
		if (isReactive && explain) {
			out = `${out}\n${buildFanPlotExplainCalloutMarkdown(resolved.fan, targetOverlay)}\n`;
		}
		checkFilterOutputSize(out.length, this);
		return out;
	}

	const err = new Error(
		`'| plot' requires an uncertain '~low, high~' distribution, sequence funnel, or '| fan' sketch, got ${typeof u}.`,
	) as Error & { hint?: string };
	err.hint =
		"Pipe an uncertain value or cumulative sequence into '| plot' (for example, '{{ ~10d, 15d, 25d~ | plot }}' or '{{ steps | plot: x: .week, y: .total }}').";
	throw err;
});
