import { epochDaysFromCivil } from '../search/duration-algebra';
import { daysInMonth, isoWeeksInYear } from '../search/temporal';

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH_RE = /^(\d{4})-(\d{2})$/;
const ISO_QUARTER_RE = /^(\d{4})-Q([1-4])$/;
const ISO_WEEK_RE = /^(\d{4})-W(\d{2})$/;
const ISO_YEAR_RE = /^(\d{4})$/;

/**
 * Resolves a calendar date atom (`YYYY-MM-DD`, `YYYY-Www`, `YYYY-MM`, `YYYY-Q[1-4]`, `YYYY`)
 * to half-open proleptic Gregorian `[startEpochDay, endEpochDay)` integer day bounds.
 */
function resolveCalendarAtomEpochDayBounds(
	atom: string,
): readonly [startEpochDay: number, endEpochDay: number] | null {
	const s = atom.trim();
	const dayMatch = ISO_DAY_RE.exec(s);
	if (dayMatch) {
		const year = Number(dayMatch[1]);
		const month = Number(dayMatch[2]);
		const day = Number(dayMatch[3]);
		const maxDay = daysInMonth(year, month);
		if (year < 1000 || year > 9999 || maxDay === 0 || day < 1 || day > maxDay) {
			return null;
		}
		const start = epochDaysFromCivil(year, month, day);
		return [start, start + 1];
	}

	const monthMatch = ISO_MONTH_RE.exec(s);
	if (monthMatch) {
		const year = Number(monthMatch[1]);
		const month = Number(monthMatch[2]);
		if (year < 1000 || year > 9999 || month < 1 || month > 12) {
			return null;
		}
		const start = epochDaysFromCivil(year, month, 1);
		const nextYear = month === 12 ? year + 1 : year;
		const nextMonth = month === 12 ? 1 : month + 1;
		return [start, epochDaysFromCivil(nextYear, nextMonth, 1)];
	}

	const quarterMatch = ISO_QUARTER_RE.exec(s);
	if (quarterMatch) {
		const year = Number(quarterMatch[1]);
		const quarter = Number(quarterMatch[2]);
		if (year < 1000 || year > 9999) {
			return null;
		}
		const startMonth = (quarter - 1) * 3 + 1;
		const start = epochDaysFromCivil(year, startMonth, 1);
		const endYear = quarter === 4 ? year + 1 : year;
		const endMonth = quarter === 4 ? 1 : startMonth + 3;
		return [start, epochDaysFromCivil(endYear, endMonth, 1)];
	}

	const weekMatch = ISO_WEEK_RE.exec(s);
	if (weekMatch) {
		const isoYear = Number(weekMatch[1]);
		const isoWeek = Number(weekMatch[2]);
		if (isoYear < 1000 || isoYear > 9999 || isoWeek < 1 || isoWeek > isoWeeksInYear(isoYear)) {
			return null;
		}
		const jan4 = epochDaysFromCivil(isoYear, 1, 4);
		// 1970-01-01 was Thursday (ISO dayOfWeek 4 -> offset 3 from Monday)
		const jan4MondayOffset = (((jan4 + 3) % 7) + 7) % 7;
		const week1Monday = jan4 - jan4MondayOffset;
		const start = week1Monday + (isoWeek - 1) * 7;
		return [start, start + 7];
	}

	const yearMatch = ISO_YEAR_RE.exec(s);
	if (yearMatch) {
		const year = Number(yearMatch[1]);
		if (year < 1000 || year > 9999) {
			return null;
		}
		return [epochDaysFromCivil(year, 1, 1), epochDaysFromCivil(year + 1, 1, 1)];
	}

	return null;
}

/**
 * Resolves a calendar atom or `lhs..rhs` range to half-open `[startEpochDay, endEpochDay)`
 * bounds, or `null` when malformed or inverted.
 */
export function resolveCalendarDateEpochDayBounds(
	raw: string,
): readonly [startEpochDay: number, endEpochDay: number] | null {
	const sep = raw.indexOf('..');
	if (sep === -1) {
		return resolveCalendarAtomEpochDayBounds(raw);
	}
	if (raw.indexOf('..', sep + 2) !== -1) {
		return null;
	}
	const lhs = resolveCalendarAtomEpochDayBounds(raw.slice(0, sep));
	const rhs = resolveCalendarAtomEpochDayBounds(raw.slice(sep + 2));
	if (!lhs || !rhs || lhs[0] >= rhs[1]) {
		return null;
	}
	return [lhs[0], rhs[1]];
}

/**
 * Combines legacy `🛫` (`start`) and `⏳`/`⌛` (`scheduled`) task dates on passive read:
 * - Single date returns as-is; identical dates deduplicate.
 * - Ordered `D1.start <= D2.start` combines into `"D1..D2"`.
 * - Inverted `D1.start > D2.start` keeps `legacyStart` (`🛫` wins).
 */
export function combineLegacyPlannedDates(
	legacyStart: string | null,
	legacyScheduled: string | null,
): string | null {
	if (legacyStart === null) return legacyScheduled;
	if (legacyScheduled === null || legacyStart === legacyScheduled) return legacyStart;
	const startBounds = resolveCalendarDateEpochDayBounds(legacyStart);
	const schedBounds = resolveCalendarDateEpochDayBounds(legacyScheduled);
	if (startBounds && schedBounds && startBounds[0] <= schedBounds[0]) {
		if (startBounds[0] === schedBounds[0] && startBounds[1] === schedBounds[1]) {
			return legacyStart;
		}
		return `${legacyStart}..${legacyScheduled}`;
	}
	return legacyStart;
}

/**
 * Computes the half-open positive integer-day calendar span
 * `effectiveEnd.end - effectiveStart.start` where `effectiveStart = started ?? planned`
 * and `effectiveEnd = ended ?? due`, or `null` if either bound is absent or non-positive.
 */
export function computeTaskHalfOpenDurationDays(
	planned: string | null,
	started: string | null,
	due: string | null,
	ended: string | null,
): number | null {
	const effectiveStart = started ?? planned;
	const effectiveEnd = ended ?? due;
	if (effectiveStart === null || effectiveEnd === null) {
		return null;
	}
	const startBounds = resolveCalendarDateEpochDayBounds(effectiveStart);
	const endBounds = resolveCalendarDateEpochDayBounds(effectiveEnd);
	if (!startBounds || !endBounds) {
		return null;
	}
	const days = endBounds[1] - startBounds[0];
	return days > 0 ? days : null;
}
