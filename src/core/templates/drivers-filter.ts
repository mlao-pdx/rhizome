import { MS_PER_DAY } from '@core/search';
import {
	type AnyUncertainDrop,
	computeUncertainDrivers,
	formatDriverWikiLink,
	isAnyUncertainDrop,
	readUncertainSubjectMeta,
	snapTemporalInstantToInterval,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import type { Liquid } from 'liquidjs';
import {
	type DriversRenderSpec,
	type FormattedDriverOutcomeLabels,
	renderDriverAnchorHtml,
	renderOneTimeDriversMarkdownTable,
	renderReactiveDriversCardHtml,
} from './drivers-svg-render';
import { DurationDrop } from './duration-drop';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterOutputSize, checkFilterRenderLimit } from './render-limits';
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
import { parseFiniteRangeNumber, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { CUSTOM_REACTIVE_OUTPUT_SYMBOL, escapeUncertainHtml } from './uncertain-inline-render';

export interface DriverRow {
	readonly driver: string;
	readonly link: string;
	readonly share: number;
	readonly rho: number;
	readonly lowOutcome: unknown;
	readonly highOutcome: unknown;
	readonly swing: unknown;
	readonly polarity: 'positive' | 'negative';
	readonly items: number;
}

const ALLOWED_DRIVERS_KEYS: ReadonlySet<string> = new Set(['top', 'title']);

registerFilterPass1Validator('drivers', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| drivers'", err);
	assertNoAsClauses(args, "'| drivers'", err);
	assertAllowedNamedKeys(args, ALLOWED_DRIVERS_KEYS, "'| drivers'", err);
	if (args.positional.length > 0) {
		throw err(
			"'| drivers' takes no positional arguments; pass optional 'top: <N>' or 'title: \"...\"' as named arguments (e.g. '| drivers: top: 5').",
		);
	}
});

function formatOutcomeForDrop(
	target: AnyUncertainDrop,
	scalar: number,
): { readonly value: unknown; readonly label: string } {
	if (target instanceof UncertainBoolean) {
		const clamped = Math.max(0, Math.min(1, scalar));
		const prop = Math.round(clamped * 10000) / 10000;
		const pct = Math.round(clamped * 1000) / 10;
		return { value: prop, label: `${String(pct === 0 ? 0 : pct)}%` };
	}
	if (target instanceof UncertainNumber || target instanceof UncertainNumericInterval) {
		const rounded = Math.round(scalar * 10000) / 10000;
		const label = target.isPercent
			? `${String(Number((scalar * 100).toPrecision(4)))}%`
			: String(
					Math.abs(scalar) >= 100
						? Math.round(scalar * 10) / 10
						: Number(scalar.toPrecision(4)),
				);
		return { value: rounded === 0 ? 0 : rounded, label };
	}
	if (target instanceof UncertainDuration) {
		const grain = target.grain === 'day' ? 'day' : target.displayGrain;
		const rounded = Math.round(scalar);
		const norm = rounded === 0 ? 0 : rounded;
		const span =
			grain === 'day'
				? Object.freeze({
						months: 0,
						days: norm,
						ms: 0,
						grain: 'day' as const,
						steps: Object.freeze([{ amount: norm, unit: 'd' as const }]),
						anchor: null,
					})
				: Object.freeze({
						months: 0,
						days: 0,
						ms: norm,
						grain,
						steps: Object.freeze([{ amount: norm, unit: 'ms' as const }]),
						anchor: null,
					});
		const d = new DurationDrop(span, target.language);
		return { value: d, label: d.toString() };
	}
	const interval = snapTemporalInstantToInterval(scalar, target.grain, target.timeZone);
	const t = TemporalDrop.fromDateInterval(interval, target.timeZone, target.referenceTimeMs);
	return { value: t, label: t.toString() };
}

function formatSwingForDrop(
	target: AnyUncertainDrop,
	swingScalar: number,
): { readonly value: unknown; readonly label: string } {
	if (target instanceof UncertainTemporalInterval) {
		const days = Math.round((swingScalar / MS_PER_DAY) * 10) / 10;
		const span = Object.freeze({
			months: 0,
			days,
			ms: 0,
			grain: 'day' as const,
			steps: Object.freeze([{ amount: days, unit: 'd' as const }]),
			anchor: null,
		});
		const d = new DurationDrop(span, target.language);
		return { value: d, label: d.toString() };
	}
	return formatOutcomeForDrop(target, swingScalar);
}

function extractSubjectTitles(
	target: AnyUncertainDrop,
	filterThis: LiquidFilterThis | void,
	hostDocPath: string | null,
): {
	readonly subjectTitleText: string;
	readonly subjectTitleHtml: string;
	readonly subjectTitleMarkdown: string;
} {
	const stamped = readUncertainSubjectMeta(target);
	if (stamped) {
		const doc = stamped.docPath ?? hostDocPath;
		return {
			subjectTitleText: stamped.name,
			subjectTitleHtml: renderDriverAnchorHtml(doc, stamped.name),
			subjectTitleMarkdown: formatDriverWikiLink(doc, stamped.name),
		};
	}

	const tok = (
		filterThis as
			| {
					readonly token?: {
						readonly input?: unknown;
						readonly begin?: unknown;
					};
			  }
			| undefined
	)?.token;
	if (tok && typeof tok.input === 'string' && typeof tok.begin === 'number') {
		const before = tok.input.slice(Math.max(0, tok.begin - 160), tok.begin);
		const lastOpen = Math.max(before.lastIndexOf('{{'), before.lastIndexOf('\u25CA'));
		const rawSegment = (
			lastOpen >= 0 ? before.slice(lastOpen).replace(/^(?:\{\{-?|\u25CA)/, '') : before
		)
			.replace(/\|[ \t]*$/, '')
			.trim();
		const unwrappedExpr = rawSegment.replace(/^\(([\s\S]*)\)$/, '$1').trim();
		if (unwrappedExpr.length > 0 && unwrappedExpr.length <= 80) {
			const identMatch =
				/^([a-zA-Z_][a-zA-Z0-9_]*)(\s*(?:<=|>=|==|!=|<|>|in\b|contains\b|overlaps\b)[\s\S]+)?$/.exec(
					unwrappedExpr,
				);
			if (identMatch) {
				const ident = identMatch[1]!;
				const rest = (identMatch[2] ?? '').replace(/\s+/g, ' ');
				return {
					subjectTitleText: `${ident}${rest}`,
					subjectTitleHtml: `${renderDriverAnchorHtml(hostDocPath, ident)}${escapeUncertainHtml(rest)}`,
					subjectTitleMarkdown: `${formatDriverWikiLink(hostDocPath, ident)}${rest}`,
				};
			}
			return {
				subjectTitleText: unwrappedExpr,
				subjectTitleHtml: `<code>${escapeUncertainHtml(unwrappedExpr)}</code>`,
				subjectTitleMarkdown: `\`${unwrappedExpr.replace(/`/g, '')}\``,
			};
		}
	}

	return {
		subjectTitleText: 'outcome',
		subjectTitleHtml: 'outcome',
		subjectTitleMarkdown: 'outcome',
	};
}

/**
 * Sensitivity analysis filter (`<UncertainExpr> | drivers [: top: <N>]`), returning a composable
 * `DriverRow[]` array that renders as a Tornado / Decision-Flip card on direct reactive emission
 * and a GFM Markdown table with `[[Note|prop]]` WikiLinks on one-time emission.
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
	const analysis = computeUncertainDrivers(u, topLimit, hostDocPath);
	if (analysis.entries.length === 0) {
		const empty: DriverRow[] = [];
		Object.defineProperty(empty, CUSTOM_REACTIVE_OUTPUT_SYMBOL, {
			value: () => '',
			enumerable: false,
		});
		return empty;
	}

	const formattedOutcomes: FormattedDriverOutcomeLabels[] = [];
	let estimatedChars = 160;
	const rows: DriverRow[] = analysis.entries.map((entry) => {
		const low = formatOutcomeForDrop(u, entry.lowScalar);
		const high = formatOutcomeForDrop(u, entry.highScalar);
		const sw = formatSwingForDrop(u, entry.swingScalar);
		estimatedChars +=
			entry.link.length + low.label.length + high.label.length + sw.label.length + 220;
		formattedOutcomes.push({
			lowLabel: low.label,
			highLabel: high.label,
			swingLabel: sw.label,
		});
		return Object.freeze({
			driver: entry.driver,
			link: entry.link,
			share: Math.round(entry.share * 10000) / 10000,
			rho: Math.round(entry.rho * 10000) / 10000,
			lowOutcome: low.value,
			highOutcome: high.value,
			swing: sw.value,
			polarity: entry.polarity,
			items: entry.items,
		});
	});
	checkFilterOutputSize(estimatedChars, this);

	const baselineFormatted = formatOutcomeForDrop(u, analysis.baselineScalar);
	const subjectTitles = extractSubjectTitles(u, this, hostDocPath);
	const renderSpec: DriversRenderSpec = {
		customTitle,
		...subjectTitles,
		baselineLabel: baselineFormatted.label,
		analysis,
		formattedOutcomes,
	};

	Object.defineProperty(rows, CUSTOM_REACTIVE_OUTPUT_SYMBOL, {
		value: (isReactive: boolean): string => {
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
