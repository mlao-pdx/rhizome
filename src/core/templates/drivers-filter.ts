import { MS_PER_DAY } from '@core/search';
import {
	type AnyUncertainDrop,
	applyDecimalRound,
	buildDurationSpanFromScalar,
	computeUncertainDrivers,
	isAnyUncertainDrop,
	snapTemporalInstantToInterval,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { evalQuotedToken, type Liquid, TypeGuards } from 'liquidjs';
import {
	type DriversRenderSpec,
	extractDriversSubjectTitles,
	type FormattedDriverOutcomeLabels,
	renderOneTimeDriversMarkdownTable,
	renderReactiveDriversCardHtml,
} from './drivers-svg-render';
import { resolveDriversVersusInput, validateDriversGoalString } from './drivers-versus-helpers';
import { DurationDrop } from './duration-drop';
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
import { readTemplateTargetState } from './template-target-state';
import {
	parseFiniteRangeNumber,
	readContextTemporalMeta,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import { CUSTOM_REACTIVE_OUTPUT_SYMBOL } from './uncertain-inline-render';

export interface DriverRow {
	readonly driver: string;
	readonly link: string;
	readonly share: number;
	readonly rho: number;
	readonly lowOutcome: unknown;
	readonly highOutcome: unknown;
	readonly swing: unknown;
	readonly evppi: unknown;
	readonly polarity: 'positive' | 'negative';
	readonly items: number;
}

const ALLOWED_DRIVERS_KEYS: ReadonlySet<string> = new Set(['top', 'title', 'versus', 'goal']);

registerFilterPass1Validator('drivers', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| drivers'", err);
	assertNoAsClauses(args, "'| drivers'", err);
	assertAllowedNamedKeys(args, ALLOWED_DRIVERS_KEYS, "'| drivers'", err);
	if (args.positional.length > 0) {
		throw err(
			"'| drivers' takes no positional arguments; pass optional 'top:', 'title:', 'versus:', or 'goal:' as named arguments (e.g. '| drivers: top: 5' or '| drivers: versus: 0').",
		);
	}
	const goalArg = args.named.find((n) => n.key === 'goal');
	if (goalArg) {
		if (TypeGuards.isQuotedToken(goalArg.expr)) {
			validateDriversGoalString(evalQuotedToken(goalArg.expr), err);
		} else if (
			TypeGuards.isNumberToken(goalArg.expr) ||
			TypeGuards.isLiteralToken(goalArg.expr) ||
			TypeGuards.isRangeToken(goalArg.expr)
		) {
			validateDriversGoalString(goalArg.rawExpr, err);
		}
	}
});

function buildDayDurationDrop(days: number, language: string): DurationDrop {
	const norm = days === 0 ? 0 : days;
	return new DurationDrop(
		Object.freeze({
			months: 0,
			days: norm,
			ms: 0,
			grain: 'day' as const,
			steps: Object.freeze([{ amount: norm, unit: 'd' as const }]),
			anchor: null,
		}),
		language,
	);
}

function formatOutcomeForDrop(
	target: AnyUncertainDrop,
	scalar: number,
): { readonly value: unknown; readonly label: string } {
	if (target instanceof UncertainBoolean) {
		const clamped = Math.max(0, Math.min(1, scalar));
		const prop = Math.round(clamped * 10000) / 10000;
		const pct = Math.round(clamped * 1000) / 10;
		return { value: prop === 0 ? 0 : prop, label: `${String(pct === 0 ? 0 : pct)}%` };
	}
	if (target instanceof UncertainNumber || target instanceof UncertainNumericInterval) {
		const rounded =
			target.quantumPrecision !== null
				? applyDecimalRound(scalar, target.quantumPrecision)
				: Math.round(scalar * 10000) / 10000;
		const norm = rounded === 0 ? 0 : rounded;
		return { value: norm, label: target.formatScalarValue(scalar) };
	}
	if (target instanceof UncertainDuration) {
		const grain = target.grain === 'day' ? 'day' : target.displayGrain;
		const d = new DurationDrop(buildDurationSpanFromScalar(scalar, grain), target.language);
		return { value: d, label: d.toString() };
	}
	const interval = snapTemporalInstantToInterval(scalar, target.grain, target.timeZone);
	const t = TemporalDrop.fromDateInterval(interval, target.timeZone, target.referenceTimeMs);
	return { value: t, label: t.toString() };
}

function formatRoundedDayMagnitude(
	rawDays: number,
	language: string,
): { readonly value: DurationDrop; readonly label: string } {
	const days =
		rawDays > 0 && rawDays < 0.05
			? Math.max(0.01, Math.round(rawDays * 100) / 100)
			: Math.round(rawDays * 10) / 10;
	const d = buildDayDurationDrop(days, language);
	return { value: d, label: d.toString() };
}

function formatMagnitudeForDrop(
	target: AnyUncertainDrop,
	magnitudeScalar: number,
): { readonly value: unknown; readonly label: string } {
	const cleanScalar = magnitudeScalar > 0 ? magnitudeScalar : 0;
	if (target instanceof UncertainTemporalInterval) {
		if (target.grain !== 'day') {
			const d = new DurationDrop(
				buildDurationSpanFromScalar(cleanScalar, target.grain),
				target.language,
			);
			return { value: d, label: d.toString() };
		}
		return formatRoundedDayMagnitude(cleanScalar / MS_PER_DAY, target.language);
	}
	if (target instanceof UncertainDuration && target.grain === 'day') {
		return formatRoundedDayMagnitude(cleanScalar, target.language);
	}
	const base = formatOutcomeForDrop(target, cleanScalar);
	if (
		(target instanceof UncertainNumber || target instanceof UncertainNumericInterval) &&
		target.numberFormat?.filterSuffix.includes('sign: "always"')
	) {
		return { value: base.value, label: base.label.replace(/^\+/, '') };
	}
	return base;
}

/**
 * Sensitivity & decision information-value filter (`<UncertainExpr> | drivers [: top:, title:, versus:, goal:]`),
 * returning a composable `DriverRow[]` array that renders as a Tornado / Decision-Flip card on direct
 * reactive emission and a GFM Markdown table with `[[Note|prop]]` WikiLinks on one-time emission.
 */
export const driversFilter = markStructuredEagerFilter(function driversFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): DriverRow[] {
	checkFilterRenderLimit(this);
	const u = unwrapLiquidValue(value);
	if (u === null || u === undefined || u === '') {
		return [];
	}

	if (!isAnyUncertainDrop(u)) {
		const err = new Error(
			`'| drivers' requires an uncertain '~low, high~' value, '| estimate' forecast, or uncertain comparison, got ${typeof u}.`,
		) as Error & { hint?: string };
		err.hint =
			"Pipe an uncertain outcome or comparison into '| drivers' (for example, '{{ finishDate | drivers }}' or '{{ (finishDate <= 2027-03-15) | drivers }}').";
		throw err;
	}

	let topLimit = 10;
	if (args.named.has('top')) {
		const rawTop = parseFiniteRangeNumber(args.named.get('top'));
		if (rawTop === null || rawTop < 1 || !Number.isInteger(rawTop)) {
			throw new Error(
				`'top:' in '| drivers' must be a positive integer (1..64), got '${String(args.named.get('top'))}'.`,
			);
		}
		topLimit = Math.min(64, rawTop);
	}

	let customTitle: string | null = null;
	if (args.named.has('title')) {
		const rawTitle = unwrapLiquidValue(args.named.get('title'));
		if (
			typeof rawTitle === 'string' ||
			typeof rawTitle === 'number' ||
			typeof rawTitle === 'boolean'
		) {
			const trimmed = String(rawTitle).trim();
			if (trimmed.length > 0) customTitle = trimmed;
		}
	}

	const ctx = getFilterContext(this);
	const hostDocPath = readTemplateTargetState(ctx)?.sourcePath || null;
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
	const resolvedVersus = resolveDriversVersusInput({
		target: u,
		args,
		timeZone,
		referenceTimeMs,
	});
	const effTarget = resolvedVersus ? resolvedVersus.effectiveTarget : u;

	const analysis = computeUncertainDrivers(
		effTarget,
		topLimit,
		hostDocPath,
		resolvedVersus ? resolvedVersus.versusConfig : null,
	);
	if (analysis.entries.length === 0) {
		const empty: DriverRow[] = [];
		Object.defineProperty(empty, CUSTOM_REACTIVE_OUTPUT_SYMBOL, {
			value: () => '',
			enumerable: false,
		});
		return empty;
	}

	const formattedOutcomes: FormattedDriverOutcomeLabels[] = [];
	let estimatedChars = 200;
	const rows: DriverRow[] = analysis.entries.map((entry) => {
		const low = formatOutcomeForDrop(effTarget, entry.lowScalar);
		const high = formatOutcomeForDrop(effTarget, entry.highScalar);
		const sw = formatMagnitudeForDrop(effTarget, entry.swingScalar);
		const ev =
			entry.evppiScalar !== null
				? formatMagnitudeForDrop(effTarget, entry.evppiScalar)
				: null;
		estimatedChars +=
			entry.link.length +
			low.label.length +
			high.label.length +
			sw.label.length +
			(ev ? ev.label.length : 0) +
			260;
		formattedOutcomes.push({
			lowLabel: low.label,
			highLabel: high.label,
			swingLabel: sw.label,
			evppiLabel: ev ? ev.label : null,
		});
		return Object.freeze({
			driver: entry.driver,
			link: entry.link,
			share: Math.round(entry.share * 10000) / 10000,
			rho: Math.round(entry.rho * 10000) / 10000,
			lowOutcome: low.value,
			highOutcome: high.value,
			swing: sw.value,
			evppi: ev ? ev.value : null,
			polarity: entry.polarity,
			items: entry.items,
		});
	});
	checkFilterOutputSize(estimatedChars, this);

	const baselineFormatted = formatOutcomeForDrop(effTarget, analysis.baselineScalar);
	const versusInfo =
		resolvedVersus && analysis.evpiScalar !== null
			? {
					versusLabel: resolvedVersus.versusLabel,
					evpiLabel: formatMagnitudeForDrop(effTarget, analysis.evpiScalar).label,
				}
			: null;
	const subjectTitles = extractDriversSubjectTitles(effTarget, this, hostDocPath);
	const collector = ctx ? readRenderTelemetryCollector(ctx) : null;
	if (collector) {
		const splitItem = inspectDropSplitClusterTelemetry(
			effTarget,
			subjectTitles.subjectTitleText,
			hostDocPath,
		);
		if (splitItem) collector.recordSplitCluster(splitItem);
	}
	const isDurOrTemp =
		effTarget instanceof UncertainDuration || effTarget instanceof UncertainTemporalInterval;

	Object.defineProperty(rows, CUSTOM_REACTIVE_OUTPUT_SYMBOL, {
		value: (isReactive: boolean): string => {
			const splitCount = isReactive
				? (inspectDropSplitClusterTelemetry(
						effTarget,
						subjectTitles.subjectTitleText,
						hostDocPath,
					)?.clusters.length ?? 1)
				: 1;
			const renderSpec: DriversRenderSpec = {
				customTitle,
				...subjectTitles,
				baselineLabel: baselineFormatted.label,
				isDurationOrTemporal: isDurOrTemp,
				clusterCount: splitCount,
				versusInfo,
				analysis,
				formattedOutcomes,
			};
			const rendered = isReactive
				? renderReactiveDriversCardHtml(renderSpec)
				: renderOneTimeDriversMarkdownTable(renderSpec);
			checkFilterOutputSize(rendered.length, this);
			return rendered;
		},
		enumerable: false,
	});

	return rows;
});

export function registerDriversLiquidFilter(liquid: Liquid): void {
	liquid.registerFilter('drivers', driversFilter);
}
