import type { DurationUnit } from '@core/search';

export type DurationFormatStyle = 'compact' | 'short' | 'long' | 'digital';

export const ECMA_UNIT_NAME: Readonly<Record<Exclude<DurationUnit, 'q'>, string>> = Object.freeze({
	y: 'year',
	mo: 'month',
	w: 'week',
	d: 'day',
	h: 'hour',
	min: 'minute',
	s: 'second',
	ms: 'millisecond',
});

interface QuarterLabels {
	readonly short: string;
	readonly longOne: string;
	readonly longOther: string;
}

const QUARTER_LOCALE_TABLE: Readonly<Record<string, QuarterLabels>> = Object.freeze({
	en: { short: 'qtr', longOne: 'quarter', longOther: 'quarters' },
	fr: { short: 'trim.', longOne: 'trimestre', longOther: 'trimestres' },
	de: { short: 'Quart.', longOne: 'Quartal', longOther: 'Quartale' },
	es: { short: 'trim.', longOne: 'trimestre', longOther: 'trimestres' },
	pt: { short: 'trim.', longOne: 'trimestre', longOther: 'trimestres' },
	it: { short: 'trim.', longOne: 'trimestre', longOther: 'trimestri' },
	nl: { short: 'kwart.', longOne: 'kwartaal', longOther: 'kwartalen' },
	ja: { short: '四半期', longOne: '四半期', longOther: '四半期' },
	zh: { short: '季度', longOne: '季度', longOther: '季度' },
	ko: { short: '분기', longOne: '분기', longOther: '분기' },
});

const MAX_DURATION_INTL_CACHE_SIZE = 256;
const unitFormatterCache = new Map<string, Intl.NumberFormat>();
const listFormatterCache = new Map<string, Intl.ListFormat>();
const pluralRulesCache = new Map<string, Intl.PluralRules>();
const narrowMonthMinuteCollisionCache = new Map<string, boolean>();

function setBoundedCache<V>(cache: Map<string, V>, key: string, val: V): void {
	if (cache.size >= MAX_DURATION_INTL_CACHE_SIZE) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	cache.set(key, val);
}

export function resolveSafeLocale(language: string): string {
	const trimmed = language.trim() || 'en';
	try {
		return Intl.getCanonicalLocales(trimmed)[0] ?? 'en';
	} catch {
		return 'en';
	}
}

export function getUnitFormatter(
	locale: string,
	ecmaUnit: string,
	unitDisplay: 'narrow' | 'short' | 'long',
): Intl.NumberFormat {
	const key = `${locale}|${ecmaUnit}|${unitDisplay}`;
	let fmt = unitFormatterCache.get(key);
	if (!fmt) {
		fmt = new Intl.NumberFormat(locale, { style: 'unit', unit: ecmaUnit, unitDisplay });
		setBoundedCache(unitFormatterCache, key, fmt);
	}
	return fmt;
}

function getPlainNumberFormatter(locale: string): Intl.NumberFormat {
	const key = `${locale}|plain`;
	let fmt = unitFormatterCache.get(key);
	if (!fmt) {
		fmt = new Intl.NumberFormat(locale, { useGrouping: false });
		setBoundedCache(unitFormatterCache, key, fmt);
	}
	return fmt;
}

export function getListFormatter(
	locale: string,
	style: 'narrow' | 'short' | 'long',
): Intl.ListFormat {
	const key = `${locale}|${style}`;
	let fmt = listFormatterCache.get(key);
	if (!fmt) {
		fmt = new Intl.ListFormat(locale, { type: 'unit', style });
		setBoundedCache(listFormatterCache, key, fmt);
	}
	return fmt;
}

export function hasNarrowMonthMinuteCollision(locale: string): boolean {
	const hit = narrowMonthMinuteCollisionCache.get(locale);
	if (hit !== undefined) return hit;
	const mo = getUnitFormatter(locale, 'month', 'narrow').format(1).trim();
	const min = getUnitFormatter(locale, 'minute', 'narrow').format(1).trim();
	const collides = mo === min;
	setBoundedCache(narrowMonthMinuteCollisionCache, locale, collides);
	return collides;
}

export function formatQuarterLocalized(
	signedVal: number,
	locale: string,
	style: 'compact' | 'short' | 'long',
): string {
	const numStr = getPlainNumberFormatter(locale).format(signedVal);
	if (style === 'compact') return `${numStr}q`;
	const baseLang = locale.split('-')[0]!.toLowerCase();
	const labels = QUARTER_LOCALE_TABLE[baseLang] ?? QUARTER_LOCALE_TABLE.en!;
	if (style === 'short') return `${numStr} ${labels.short}`;
	let pr = pluralRulesCache.get(locale);
	if (!pr) {
		pr = new Intl.PluralRules(locale);
		setBoundedCache(pluralRulesCache, locale, pr);
	}
	const word = pr.select(Math.abs(signedVal)) === 'one' ? labels.longOne : labels.longOther;
	return `${numStr} ${word}`;
}
