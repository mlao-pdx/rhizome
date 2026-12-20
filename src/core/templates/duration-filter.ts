import type { DurationUnit } from '@core/search';
import { UncertainDuration } from '@core/uncertain';
import { evalQuotedToken, type Liquid, TypeGuards } from 'liquidjs';
import { coerceToDurationSpan } from './duration-drop';
import {
	CALENDAR_UNITS,
	type DurationFormatStyle,
	formatDurationSpan,
	UNIT_ORDER,
	VALID_STYLES,
} from './duration-format';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_EVALUATED_ARG_LIST,
	type EvaluatedArgList,
	markStructuredEagerFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { readContextLanguage } from './sort-group-filters';
import { unwrapLiquidValue } from './temporal-drop';

/** Validates and parses `'compact' | 'short' | 'long' | 'digital'` style option. */
export function parseDurationStyleOption(
	raw: unknown,
	createError: (msg: string) => Error = (m) => new Error(m),
): DurationFormatStyle {
	if (typeof raw === 'string') {
		const lower = raw.trim().toLowerCase();
		if (VALID_STYLES.has(lower)) return lower as DurationFormatStyle;
	}
	const label =
		typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean'
			? String(raw)
			: typeof raw;
	throw createError(
		`Invalid 'style:' option '${label}' in '| duration': expected "compact", "short", "long", or "digital".`,
	);
}

/** Parses and validates a `/` or `,`-separated `<PatternExpr>` unit list, sorted largest-to-smallest. */
export function parseDurationPatternUnits(
	rawPattern: string,
	style: DurationFormatStyle | null,
	createError: (msg: string) => Error = (m) => new Error(m),
): readonly DurationUnit[] {
	const trimmed = rawPattern.trim();
	if (trimmed.length === 0) {
		throw createError('\'| duration\' pattern cannot be empty (e.g. "y/mo" or "d/h/min").');
	}
	const parts = trimmed.split(/[/,]/);
	const seen = new Set<DurationUnit>();
	const units: DurationUnit[] = [];
	for (let i = 0; i < parts.length; i++) {
		const token = parts[i]!.trim().toLowerCase();
		if (token.length === 0) {
			throw createError(`Invalid empty unit in '| duration' pattern "${rawPattern}".`);
		}
		const canonical: DurationUnit | null =
			token === 'm'
				? 'min'
				: Object.prototype.hasOwnProperty.call(UNIT_ORDER, token)
					? (token as DurationUnit)
					: null;
		if (canonical === null) {
			throw createError(
				`Unknown duration unit '${token}' in '| duration' pattern "${rawPattern}": supported units are y, q, mo, w, d, h, min, s, ms.`,
			);
		}
		if (seen.has(canonical)) {
			throw createError(
				`Duplicate unit '${canonical}' in '| duration' pattern "${rawPattern}".`,
			);
		}
		if (style === 'digital' && CALENDAR_UNITS.has(canonical)) {
			throw createError(
				`Calendar unit '${canonical}' in pattern "${rawPattern}" cannot be combined with 'style: "digital"' (digital format supports clock units h, min, s, ms only).`,
			);
		}
		seen.add(canonical);
		units.push(canonical);
	}
	units.sort((a, b) => UNIT_ORDER[a] - UNIT_ORDER[b]);
	return Object.freeze(units);
}

/**
 * Pass-1 validator for `duration [: <PatternExpr>, style: "compact" | "short" | "long" | "digital"]`.
 */
export function validateDurationFilterArgs(
	args: ParsedArgList,
	_name: string,
	createError: (message: string) => Error,
): void {
	assertNoDirectionModifiers(args, "'| duration'", createError);
	assertNoAsClauses(args, "'| duration'", createError);
	assertAllowedNamedKeys(args, new Set(['style']), "'| duration'", createError);
	if (args.positional.length > 1) {
		throw createError(
			"'| duration' accepts at most 1 pattern argument (e.g. '| duration: \"y/mo\"').",
		);
	}

	let staticStyle: DurationFormatStyle | null = null;
	for (const named of args.named) {
		if (named.key === 'style' && TypeGuards.isQuotedToken(named.expr)) {
			staticStyle = parseDurationStyleOption(evalQuotedToken(named.expr), createError);
		}
	}

	if (args.positional.length === 1) {
		const posExpr = args.positional[0]!.expr;
		if (TypeGuards.isQuotedToken(posExpr)) {
			parseDurationPatternUnits(evalQuotedToken(posExpr), staticStyle, createError);
		}
	}
}

registerFilterPass1Validator('duration', validateDurationFilterArgs);

/**
 * Liquid `duration` filter:
 * `val | duration [: <PatternExpr>, style: "compact" | "short" | "long" | "digital"]`.
 */
export const durationFilter = markStructuredEagerFilter(function durationFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): string | null {
	const rawStyle = args.named.get('style');
	const unwrappedStyle = rawStyle !== undefined ? unwrapLiquidValue(rawStyle) : undefined;
	const style: DurationFormatStyle =
		unwrappedStyle !== undefined && unwrappedStyle !== null
			? parseDurationStyleOption(unwrappedStyle)
			: 'compact';

	const rawPattern =
		args.positional.length > 0 ? unwrapLiquidValue(args.positional[0]) : undefined;
	let patternUnits = null;
	if (rawPattern !== undefined && rawPattern !== null) {
		if (typeof rawPattern !== 'string') {
			const desc =
				typeof rawPattern === 'number' || typeof rawPattern === 'boolean'
					? String(rawPattern)
					: typeof rawPattern;
			throw new Error(
				`Invalid pattern '${desc}' in '| duration': expected a string of units such as "y/mo" or "d/h/min".`,
			);
		}
		patternUnits = parseDurationPatternUnits(rawPattern, style);
	}

	const ctx = getFilterContext(this);
	const language = readContextLanguage(ctx);
	const uVal = unwrapLiquidValue(value);
	if (uVal instanceof UncertainDuration) {
		const f5 = formatDurationSpan(uVal.p5.span, { patternUnits, style, language });
		const f95 = formatDurationSpan(uVal.p95.span, { patternUnits, style, language });
		return `${f5} .. ${f95}`;
	}
	const span = coerceToDurationSpan(value, true);
	if (span === null) return null;
	return formatDurationSpan(span, { patternUnits, style, language });
});

export function registerDurationLiquidFilter(liquid: Liquid): void {
	liquid.registerFilter('duration', durationFilter);
}
