import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import {
	FanSeriesDrop,
	UNCERTAIN_SKETCH_META_SYMBOL,
	UncertainNumber,
	type UncertainNumberFormatDescriptor,
	UncertainNumericInterval,
} from '@core/uncertain';
import { evalQuotedToken, TypeGuards } from 'liquidjs';
import { resolveSafeLocale } from './duration-intl';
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
import { readContextLanguage } from './sort-group-filters';
import { parseFiniteRangeNumber, unwrapLiquidValue } from './temporal-drop';

export type NumberFormatStyleOption = 'decimal' | 'percent' | 'compact';
export type NumberFormatSignOption = 'auto' | 'always';

const ALLOWED_NUMBER_NAMED_KEYS: ReadonlySet<string> = new Set(['style', 'currency', 'sign']);
const ISO_4217_CURRENCY_RE = /^[A-Za-z]{3}$/;
const MAX_NUMBER_FORMAT_CACHE_SIZE = 256;
const numberFormatterCache = new BoundedLruMap<string, Intl.NumberFormat>(
	MAX_NUMBER_FORMAT_CACHE_SIZE,
);

function getCachedNumberFormatter(
	locale: string,
	intlStyle: 'decimal' | 'percent' | 'currency',
	currency: string | undefined,
	notation: 'standard' | 'compact',
	signDisplay: NumberFormatSignOption,
	decimals: number | undefined,
): Intl.NumberFormat {
	const key = `${locale}|${intlStyle}|${currency ?? ''}|${notation}|${signDisplay}|${decimals === undefined ? '' : String(decimals)}`;
	const hit = numberFormatterCache.get(key);
	if (hit !== undefined) {
		return hit;
	}
	const opts: Intl.NumberFormatOptions = {
		style: intlStyle,
		notation,
		signDisplay,
	};
	if (currency !== undefined) {
		opts.currency = currency;
	}
	if (decimals !== undefined) {
		opts.minimumFractionDigits = decimals;
		opts.maximumFractionDigits = decimals;
	}
	let formatter: Intl.NumberFormat;
	try {
		formatter = new Intl.NumberFormat(locale, opts);
	} catch {
		throw new Error(
			currency !== undefined
				? `Invalid ISO-4217 currency code '${currency}' in '| number'.`
				: "Invalid formatting options in '| number'.",
		);
	}
	numberFormatterCache.set(key, formatter);
	return formatter;
}

function validateNumberStyleString(
	raw: string,
	createError: (message: string) => Error,
): NumberFormatStyleOption {
	const clean = raw.trim().toLowerCase();
	if (clean === 'decimal' || clean === 'percent' || clean === 'compact') {
		return clean;
	}
	if (clean === 'currency') {
		const err = createError(
			`Invalid 'style:' value '"currency"' in '| number': pass 'currency: "<ISO-4217>"' (e.g. 'currency: "USD"') instead.`,
		) as Error & { hint?: string };
		err.hint = `Use 'currency: "USD"' (optionally combined with 'style: "compact"') instead of 'style: "currency"'.`;
		throw err;
	}
	throw createError(
		`Invalid 'style:' value '${raw}' in '| number': expected '"decimal"', '"percent"', or '"compact"'.`,
	);
}

function validateNumberSignString(
	raw: string,
	createError: (message: string) => Error,
): NumberFormatSignOption {
	const clean = raw.trim().toLowerCase();
	if (clean === 'auto' || clean === 'always') {
		return clean;
	}
	throw createError(
		`Invalid 'sign:' value '${raw}' in '| number': expected '"auto"' or '"always"'.`,
	);
}

function validateCurrencyCode(raw: string, createError: (message: string) => Error): string {
	const clean = raw.trim();
	if (!ISO_4217_CURRENCY_RE.test(clean)) {
		throw createError(
			`Invalid 'currency:' value '${raw}' in '| number': expected a 3-letter ISO-4217 currency code (e.g. '"USD"', '"EUR"', '"JPY"').`,
		);
	}
	return clean.toUpperCase();
}

registerFilterPass1Validator('number', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| number'", err);
	assertNoAsClauses(args, "'| number'", err);
	assertAllowedNamedKeys(args, ALLOWED_NUMBER_NAMED_KEYS, "'| number'", err);
	if (args.positional.length > 1) {
		throw err(
			"'| number' accepts at most 1 positional decimals argument (0..20, e.g. '| number: 2').",
		);
	}
	if (args.positional.length === 1) {
		const decTok = args.positional[0]!.expr;
		const decRaw = args.positional[0]!.rawExpr;
		if (
			TypeGuards.isQuotedToken(decTok) ||
			TypeGuards.isLiteralToken(decTok) ||
			TypeGuards.isRangeToken(decTok)
		) {
			throw err(
				`'| number' decimals argument must be an integer from 0 to 20, got '${decRaw}'.`,
			);
		}
		if (TypeGuards.isNumberToken(decTok) || /^[+-]?\d+(?:\.\d+)?$/.test(decRaw)) {
			const n = Number(decRaw);
			if (!Number.isInteger(n) || n < 0 || n > 20) {
				throw err(
					`'| number' decimals argument must be an integer from 0 to 20, got '${decRaw}'.`,
				);
			}
		}
	}

	const styleArg = args.named.find((n) => n.key === 'style');
	let staticStyle: NumberFormatStyleOption | null = null;
	if (styleArg && TypeGuards.isQuotedToken(styleArg.expr)) {
		staticStyle = validateNumberStyleString(evalQuotedToken(styleArg.expr), err);
	}

	const currencyArg = args.named.find((n) => n.key === 'currency');
	if (currencyArg) {
		if (TypeGuards.isQuotedToken(currencyArg.expr)) {
			validateCurrencyCode(evalQuotedToken(currencyArg.expr), err);
		}
		if (staticStyle === 'percent' || staticStyle === 'decimal') {
			throw err(
				`Cannot combine 'currency:' with 'style: "${staticStyle}"' in '| number' (use 'currency:' alone or with 'style: "compact"').`,
			);
		}
	}

	const signArg = args.named.find((n) => n.key === 'sign');
	if (signArg && TypeGuards.isQuotedToken(signArg.expr)) {
		validateNumberSignString(evalQuotedToken(signArg.expr), err);
	}
});

function serializeNumberFilterSuffix(
	decimals: number | undefined,
	style: NumberFormatStyleOption | undefined,
	currency: string | undefined,
	signDisplay: NumberFormatSignOption,
): string {
	const parts: string[] = [];
	if (decimals !== undefined) parts.push(String(decimals));
	if (style !== undefined) parts.push(`style: ${JSON.stringify(style)}`);
	if (currency !== undefined) parts.push(`currency: ${JSON.stringify(currency)}`);
	if (signDisplay !== 'auto') parts.push(`sign: ${JSON.stringify(signDisplay)}`);
	return parts.length === 0 ? ' | number' : ` | number: ${parts.join(', ')}`;
}

/**
 * `@language`-localized numeric formatting filter:
 * `val | number [: <DecimalsExpr>, style: "decimal" | "percent" | "compact", currency: <Expr>, sign: "auto" | "always"]`.
 */
export const numberFilter = markStructuredEagerFilter(function numberFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): string | UncertainNumber | UncertainNumericInterval | FanSeriesDrop | null {
	checkFilterRenderLimit(this);
	const uVal = unwrapLiquidValue(value);
	const isUncNum = uVal instanceof UncertainNumber;
	const isUncInt = uVal instanceof UncertainNumericInterval;
	const isFanNum =
		uVal instanceof FanSeriesDrop &&
		(uVal.sketch.domain === 'number' || uVal.sketch.domain === 'percent');
	const isUnc = isUncNum || isUncInt || isFanNum;
	const num = isUnc ? 0 : parseFiniteRangeNumber(uVal);
	if (!isUnc && num === null) {
		return null;
	}
	const normalizedNum = num === 0 ? 0 : (num ?? 0);

	let decimals: number | undefined;
	if (args.positional.length > 0) {
		const rawDec = unwrapLiquidValue(args.positional[0]);
		if (rawDec !== null && rawDec !== undefined) {
			if (
				typeof rawDec !== 'number' ||
				!Number.isInteger(rawDec) ||
				rawDec < 0 ||
				rawDec > 20
			) {
				const decLabel =
					typeof rawDec === 'string' ||
					typeof rawDec === 'number' ||
					typeof rawDec === 'boolean'
						? String(rawDec)
						: typeof rawDec;
				throw new Error(
					`'| number' decimals argument must evaluate to an integer from 0 to 20, got '${decLabel}'.`,
				);
			}
			decimals = rawDec;
		}
	}

	const rawStyle = unwrapLiquidValue(args.named.get('style'));
	let style: NumberFormatStyleOption | undefined;
	if (rawStyle !== null && rawStyle !== undefined) {
		if (typeof rawStyle !== 'string') {
			throw new Error(
				`Option 'style:' in '| number' must evaluate to '"decimal"', '"percent"', or '"compact"'.`,
			);
		}
		style = validateNumberStyleString(rawStyle, (m) => new Error(m));
	}

	const rawCurrency = unwrapLiquidValue(args.named.get('currency'));
	let currency: string | undefined;
	if (rawCurrency !== null && rawCurrency !== undefined) {
		if (typeof rawCurrency !== 'string') {
			throw new Error(
				"Option 'currency:' in '| number' must evaluate to a 3-letter ISO-4217 currency code.",
			);
		}
		currency = validateCurrencyCode(rawCurrency, (m) => new Error(m));
	}

	if (currency !== undefined && (style === 'percent' || style === 'decimal')) {
		throw new Error(
			`Cannot combine 'currency:' with 'style: "${style}"' in '| number' (use 'currency:' alone or with 'style: "compact"').`,
		);
	}

	const rawSign = unwrapLiquidValue(args.named.get('sign'));
	let signDisplay: NumberFormatSignOption = 'auto';
	if (rawSign !== null && rawSign !== undefined) {
		if (typeof rawSign !== 'string') {
			throw new Error(
				`Option 'sign:' in '| number' must evaluate to '"auto"' or '"always"'.`,
			);
		}
		signDisplay = validateNumberSignString(rawSign, (m) => new Error(m));
	}

	const intlStyle: 'decimal' | 'percent' | 'currency' =
		currency !== undefined
			? 'currency'
			: style === 'percent' || (isUnc && uVal.isPercent && style === undefined)
				? 'percent'
				: 'decimal';
	const notation: 'standard' | 'compact' = style === 'compact' ? 'compact' : 'standard';
	const locale = resolveSafeLocale(readContextLanguage(getFilterContext(this)));
	const formatter = getCachedNumberFormatter(
		locale,
		intlStyle,
		currency,
		notation,
		signDisplay,
		decimals,
	);
	if (isUnc) {
		const descriptor: UncertainNumberFormatDescriptor = Object.freeze({
			format: (n: number) => formatter.format(n === 0 ? 0 : n),
			filterSuffix: serializeNumberFilterSuffix(decimals, style, currency, signDisplay),
		});
		if (uVal instanceof FanSeriesDrop) {
			return uVal.withNumberFormat(descriptor);
		}
		const nextSources =
			uVal.sources.length === 1
				? Object.freeze([Object.freeze({ ...uVal.sources[0]!, numberFormat: descriptor })])
				: uVal.sources;
		const cloned = isUncNum
			? new UncertainNumber(uVal.samples, {
					isPercent: uVal.isPercent,
					quantumPrecision: uVal.quantumPrecision,
					numberFormat: descriptor,
					sources: nextSources,
				})
			: new UncertainNumericInterval(uVal.lowSamples, uVal.highSamples, {
					isPercent: uVal.isPercent,
					quantumPrecision: uVal.quantumPrecision,
					numberFormat: descriptor,
					sources: nextSources,
				});
		const sketchMeta = (uVal as unknown as Record<PropertyKey, unknown>)[
			UNCERTAIN_SKETCH_META_SYMBOL
		];
		if (sketchMeta !== undefined) {
			Object.defineProperty(cloned, UNCERTAIN_SKETCH_META_SYMBOL, {
				value: sketchMeta,
				enumerable: false,
			});
		}
		return cloned;
	}
	const formatted = formatter.format(normalizedNum);
	checkFilterOutputSize(formatted.length, this);
	return formatted;
});
