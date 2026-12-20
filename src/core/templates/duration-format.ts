import {
	DAYS_PER_QUARTER_MEAN,
	DAYS_PER_YEAR_MEAN,
	type DurationSpanValue,
	epochDaysFromCivil,
	MEAN_MONTH_MS,
	MS_PER_DAY,
	MS_PER_HOUR,
	MS_PER_MINUTE,
	MS_PER_SECOND,
	MS_PER_WEEK,
	toMeanDurationMs,
} from '../search/duration-algebra';
import type { DurationUnit } from '../search/temporal-shift';
import { Temporal } from '@js-temporal/polyfill';
import {
	type DurationFormatStyle,
	ECMA_UNIT_NAME,
	formatQuarterLocalized,
	getListFormatter,
	getUnitFormatter,
	hasNarrowMonthMinuteCollision,
	resolveSafeLocale,
} from './duration-intl';

export type { DurationFormatStyle };

const VALID_STYLES: ReadonlySet<string> = new Set(['compact', 'short', 'long', 'digital']);
const CALENDAR_UNITS: ReadonlySet<DurationUnit> = new Set(['y', 'q', 'mo', 'w', 'd']);

const UNIT_ORDER: Readonly<Record<DurationUnit, number>> = Object.freeze({
	y: 0,
	q: 1,
	mo: 2,
	w: 3,
	d: 4,
	h: 5,
	min: 6,
	s: 7,
	ms: 8,
});

const UNIT_MEAN_MS: Readonly<Record<DurationUnit, number>> = Object.freeze({
	y: DAYS_PER_YEAR_MEAN * MS_PER_DAY,
	q: DAYS_PER_QUARTER_MEAN * MS_PER_DAY,
	mo: MEAN_MONTH_MS,
	w: MS_PER_WEEK,
	d: MS_PER_DAY,
	h: MS_PER_HOUR,
	min: MS_PER_MINUTE,
	s: MS_PER_SECOND,
	ms: 1,
});

export interface DurationSlot {
	readonly unit: DurationUnit;
	readonly value: number;
}

export { CALENDAR_UNITS, UNIT_ORDER, VALID_STYLES };

function decomposeAnchoredWithPattern(
	span: DurationSpanValue,
	units: readonly DurationUnit[],
): { readonly negative: boolean; readonly slots: readonly DurationSlot[] } {
	const anchor = span.anchor!;
	const sMs = anchor.startInterval.start;
	const eMs = anchor.endInterval.start;
	const negative = eMs < sMs;
	const loMs = negative ? eMs : sMs;
	const hiMs = negative ? sMs : eMs;

	let curZdt = Temporal.Instant.fromEpochMilliseconds(loMs).toZonedDateTimeISO(anchor.timeZone);
	const endZdt = Temporal.Instant.fromEpochMilliseconds(hiMs).toZonedDateTimeISO(anchor.timeZone);
	const rawSlots: DurationSlot[] = [];
	let idx = 0;

	while (
		idx < units.length &&
		(units[idx] === 'y' || units[idx] === 'q' || units[idx] === 'mo')
	) {
		const u = units[idx]!;
		if (u === 'y') {
			const yrs =
				span.grain === 'day'
					? curZdt.toPlainDate().until(endZdt.toPlainDate(), { largestUnit: 'years' })
							.years
					: curZdt.until(endZdt, { largestUnit: 'years' }).years;
			rawSlots.push({ unit: 'y', value: yrs });
			if (yrs !== 0) curZdt = curZdt.add({ years: yrs });
		} else {
			const mos =
				span.grain === 'day'
					? curZdt.toPlainDate().until(endZdt.toPlainDate(), { largestUnit: 'months' })
							.months
					: curZdt.until(endZdt, { largestUnit: 'months' }).months;
			const val = u === 'q' ? Math.trunc(mos / 3) : mos;
			rawSlots.push({ unit: u, value: val });
			if (val !== 0) curZdt = curZdt.add({ months: u === 'q' ? val * 3 : val });
		}
		idx++;
	}

	if (idx < units.length) {
		let remMs =
			span.grain === 'day'
				? (epochDaysFromCivil(endZdt.year, endZdt.month, endZdt.day) -
						epochDaysFromCivil(curZdt.year, curZdt.month, curZdt.day)) *
					MS_PER_DAY
				: endZdt.epochMilliseconds - curZdt.epochMilliseconds;
		if (remMs < 0) remMs = 0;
		for (; idx < units.length; idx++) {
			const u = units[idx]!;
			const unitMs = UNIT_MEAN_MS[u];
			const val = Math.floor(remMs / unitMs);
			remMs -= val * unitMs;
			rawSlots.push({ unit: u, value: val });
		}
	}

	const nonZero = rawSlots.filter((s) => s.value > 0);
	return nonZero.length > 0
		? { negative, slots: nonZero }
		: { negative: false, slots: [{ unit: units[units.length - 1]!, value: 0 }] };
}

function decomposeDurationToSlots(
	span: DurationSpanValue,
	patternUnits: readonly DurationUnit[] | null,
): { readonly negative: boolean; readonly slots: readonly DurationSlot[] } {
	if (patternUnits !== null) {
		if (
			span.anchor !== null &&
			patternUnits.some((u) => u === 'y' || u === 'q' || u === 'mo')
		) {
			return decomposeAnchoredWithPattern(span, patternUnits);
		}
		if (
			patternUnits.every((u) => u === 'y' || u === 'q' || u === 'mo') &&
			span.months !== 0 &&
			span.days === 0 &&
			span.ms === 0
		) {
			const negative = span.months < 0;
			let remMo = Math.abs(span.months);
			const slots: DurationSlot[] = [];
			for (const u of patternUnits) {
				const factor = u === 'y' ? 12 : u === 'q' ? 3 : 1;
				const v = Math.floor(remMo / factor);
				remMo -= v * factor;
				if (v > 0) slots.push({ unit: u, value: v });
			}
			return slots.length > 0
				? { negative, slots }
				: {
						negative: false,
						slots: [{ unit: patternUnits[patternUnits.length - 1]!, value: 0 }],
					};
		}
		const meanMs = toMeanDurationMs(span);
		const negative = meanMs < 0;
		let remMs = Math.abs(meanMs);
		const slots: DurationSlot[] = [];
		for (const u of patternUnits) {
			const unitMs = UNIT_MEAN_MS[u];
			const v = Math.floor(remMs / unitMs);
			remMs -= v * unitMs;
			if (v > 0) slots.push({ unit: u, value: v });
		}
		return slots.length > 0
			? { negative, slots }
			: {
					negative: false,
					slots: [{ unit: patternUnits[patternUnits.length - 1]!, value: 0 }],
				};
	}

	if (span.anchor !== null && span.grain === 'day') {
		return decomposeAnchoredWithPattern(span, ['y', 'mo', 'd']);
	}
	if (span.grain === 'day') {
		if (span.months === 0) {
			const d = Math.abs(span.days);
			return { negative: span.days < 0 && d > 0, slots: [{ unit: 'd', value: d }] };
		}
		if (span.days === 0 || Math.sign(span.months) === Math.sign(span.days)) {
			const absMo = Math.abs(span.months);
			const y = Math.floor(absMo / 12);
			const mo = absMo % 12;
			const d = Math.abs(span.days);
			const slots: DurationSlot[] = [];
			if (y > 0) slots.push({ unit: 'y', value: y });
			if (mo > 0) slots.push({ unit: 'mo', value: mo });
			if (d > 0) slots.push({ unit: 'd', value: d });
			return slots.length > 0
				? { negative: span.months < 0, slots }
				: { negative: false, slots: [{ unit: 'd', value: 0 }] };
		}
		const meanMs = toMeanDurationMs(span);
		const d = Math.round(Math.abs(meanMs) / MS_PER_DAY);
		return { negative: meanMs < 0 && d > 0, slots: [{ unit: 'd', value: d }] };
	}

	const clockUnits: DurationUnit[] =
		span.grain === 'minute'
			? ['d', 'h', 'min']
			: span.grain === 'second'
				? ['d', 'h', 'min', 's']
				: ['d', 'h', 'min', 's', 'ms'];
	const meanMs = toMeanDurationMs(span);
	const fixedMs = span.days * MS_PER_DAY + span.ms;
	const sameSignMonthsAndFixed =
		span.months !== 0 && (fixedMs === 0 || Math.sign(span.months) === Math.sign(fixedMs));
	let remMs = Math.round(Math.abs(sameSignMonthsAndFixed ? fixedMs : meanMs));
	const slots: DurationSlot[] = [];
	if (sameSignMonthsAndFixed) {
		const absMo = Math.abs(span.months);
		if (absMo >= 12) slots.push({ unit: 'y', value: Math.floor(absMo / 12) });
		if (absMo % 12 > 0) slots.push({ unit: 'mo', value: absMo % 12 });
	}
	for (const u of clockUnits) {
		const unitMs = UNIT_MEAN_MS[u];
		const v = Math.floor(remMs / unitMs);
		remMs -= v * unitMs;
		if (v > 0) slots.push({ unit: u, value: v });
	}
	if (slots.length === 0) {
		const zeroUnit: DurationUnit =
			span.grain === 'minute' ? 'min' : span.grain === 'second' ? 's' : 'ms';
		return { negative: false, slots: [{ unit: zeroUnit, value: 0 }] };
	}
	return { negative: meanMs < 0, slots };
}

function formatDigitalDuration(
	span: DurationSpanValue,
	patternUnits: readonly DurationUnit[] | null,
): string {
	const meanMs = toMeanDurationMs(span);
	const absMs = Math.round(Math.abs(meanMs));
	const units: readonly DurationUnit[] =
		patternUnits ?? (absMs % 1_000 !== 0 ? ['h', 'min', 's', 'ms'] : ['h', 'min', 's']);

	let remMs = absMs;
	const values: { readonly unit: DurationUnit; readonly val: number }[] = [];
	for (const u of units) {
		const unitMs = UNIT_MEAN_MS[u];
		const val = Math.floor(remMs / unitMs);
		remMs -= val * unitMs;
		values.push({ unit: u, val });
	}

	const sign = meanMs < 0 && values.some((v) => v.val > 0) ? '-' : '';
	const colonParts: string[] = [];
	let msSuffix = '';
	for (const { unit, val } of values) {
		if (unit === 'ms') {
			const paddedMs = String(val).padStart(3, '0');
			if (colonParts.length === 0) return `${sign}${paddedMs}`;
			msSuffix = `.${paddedMs}`;
		} else {
			colonParts.push(String(val).padStart(2, '0'));
		}
	}
	return `${sign}${colonParts.join(':')}${msSuffix}`;
}

/** Formats a `DurationSpanValue` using `<PatternExpr>`, `style`, and `@language`. */
export function formatDurationSpan(
	span: DurationSpanValue,
	options: {
		readonly patternUnits: readonly DurationUnit[] | null;
		readonly style: DurationFormatStyle;
		readonly language: string;
	},
): string {
	if (options.style === 'digital') {
		return formatDigitalDuration(span, options.patternUnits);
	}
	const nonDigitalStyle: 'compact' | 'short' | 'long' = options.style;
	const locale = resolveSafeLocale(options.language);
	const isEnglish = locale === 'en' || locale.startsWith('en-');
	const { negative, slots } = decomposeDurationToSlots(span, options.patternUnits);

	if (nonDigitalStyle === 'compact' && isEnglish) {
		return `${negative ? '-' : ''}${slots.map((s) => `${String(s.value)}${s.unit}`).join(' ')}`;
	}

	const collidesNarrow =
		nonDigitalStyle === 'compact' ? hasNarrowMonthMinuteCollision(locale) : false;
	const formattedParts = slots.map((slot, idx) => {
		const signedVal = idx === 0 && negative ? -slot.value : slot.value;
		if (slot.unit === 'q') {
			return formatQuarterLocalized(signedVal, locale, nonDigitalStyle);
		}
		const unitDisplay: 'narrow' | 'short' | 'long' =
			nonDigitalStyle === 'long'
				? 'long'
				: nonDigitalStyle === 'short'
					? 'short'
					: collidesNarrow && (slot.unit === 'mo' || slot.unit === 'min')
						? 'short'
						: 'narrow';
		return getUnitFormatter(locale, ECMA_UNIT_NAME[slot.unit], unitDisplay).format(signedVal);
	});

	const listStyle: 'narrow' | 'short' | 'long' =
		nonDigitalStyle === 'long' ? 'long' : nonDigitalStyle === 'short' ? 'short' : 'narrow';
	return getListFormatter(locale, listStyle).format(formattedParts);
}
