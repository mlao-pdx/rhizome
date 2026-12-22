import { compareDurationSpans, type DurationSpanValue, FORBIDDEN_KEYS } from '@core/search';
import {
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import { TaskPriorityDrop } from './task-projection';
import { coerceToTemporalGroupDrop, isVacuousSortOrGroupValue } from './group-filter';
import { NumericIntervalDrop } from './numeric-interval-drop';
import { isPlainRecord } from './projection-evaluator';
import {
	type DisplayGrain,
	parseFiniteRangeNumber,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';

const GRAIN_ORDER: Readonly<Record<DisplayGrain, number>> = Object.freeze({
	year: 0,
	quarter: 1,
	month: 2,
	week: 3,
	day: 4,
	minute: 5,
	second: 6,
	ms: 7,
});

export type ClassifiedSortValue =
	| { readonly rank: 1; readonly bool: number; readonly matchTie: number }
	| {
			readonly rank: 2;
			readonly num: number;
			readonly tieMean: number;
			readonly tieP95: number;
			readonly tieP5: number;
			readonly rawStr: string | null;
	  }
	| {
			readonly rank: 3;
			readonly start: number;
			readonly end: number;
			readonly grainRank: number;
			readonly tieMean: number;
			readonly tieP95: number;
			readonly tieP5: number;
	  }
	| {
			readonly rank: 3.5;
			readonly span: DurationSpanValue;
			readonly tieMean: number;
			readonly tieP95: number;
			readonly tieP5: number;
	  }
	| { readonly rank: 3.8; readonly prioRank: number }
	| { readonly rank: 4; readonly str: string }
	| { readonly rank: 5; readonly items: readonly ClassifiedSortValue[] }
	| { readonly rank: 6; readonly entries: readonly [string, ClassifiedSortValue | null][] };

export function classifySortKeyValue(
	val: unknown,
	timeZone: string,
	referenceTimeMs: number,
): ClassifiedSortValue | null {
	if (isVacuousSortOrGroupValue(val)) return null;
	if (val instanceof TaskPriorityDrop) return { rank: 3.8, prioRank: val.rank };
	const u = unwrapLiquidValue(val);
	if (u instanceof TaskPriorityDrop) return { rank: 3.8, prioRank: u.rank };
	if (u instanceof UncertainBoolean) {
		const m = u.match;
		return { rank: 1, bool: m >= 0.5 ? 1 : 0, matchTie: m };
	}
	if (typeof u === 'boolean') {
		const b = u ? 1 : 0;
		return { rank: 1, bool: b, matchTie: b };
	}
	if (u instanceof UncertainNumber) {
		return {
			rank: 2,
			num: u.p50,
			tieMean: u.mean,
			tieP95: u.p95,
			tieP5: u.p5,
			rawStr: null,
		};
	}
	if (u instanceof UncertainNumericInterval) {
		return {
			rank: 2,
			num: u.start.p50,
			tieMean: u.start.mean,
			tieP95: u.end.p95,
			tieP5: u.start.p5,
			rawStr: null,
		};
	}
	if (u instanceof NumericIntervalDrop) {
		return {
			rank: 2,
			num: u.low,
			tieMean: 0.5 * (u.low + u.high),
			tieP95: u.high,
			tieP5: u.low,
			rawStr: null,
		};
	}
	if (typeof u === 'number') {
		const n = Number.isFinite(u) ? (u === 0 ? 0 : u) : 0;
		return { rank: 2, num: n, tieMean: n, tieP95: n, tieP5: n, rawStr: null };
	}
	if (u instanceof UncertainDuration) {
		const p50Drop = u.p50;
		return {
			rank: 3.5,
			span: p50Drop.span,
			tieMean: u.meanScalar,
			tieP95: u.p95Scalar,
			tieP5: u.p5Scalar,
		};
	}
	if (isDurationDropInstance(u)) {
		const span = coerceToDurationSpan(u);
		if (span) return { rank: 3.5, span, tieMean: 0, tieP95: 0, tieP5: 0 };
	}
	if (u instanceof UncertainTemporalInterval) {
		const p50Drop = u.p50;
		return {
			rank: 3,
			start: p50Drop.start,
			end: p50Drop.end,
			grainRank: GRAIN_ORDER[p50Drop.grain],
			tieMean: u.meanStartMs,
			tieP95: u.p95StartMs,
			tieP5: u.p5StartMs,
		};
	}
	if (u instanceof TemporalDrop) {
		return {
			rank: 3,
			start: u.start,
			end: u.end,
			grainRank: GRAIN_ORDER[u.grain],
			tieMean: u.start,
			tieP95: u.start,
			tieP5: u.start,
		};
	}
	if (typeof u === 'string') {
		const numVal = parseFiniteRangeNumber(u);
		if (numVal !== null) {
			const n = numVal === 0 ? 0 : numVal;
			return { rank: 2, num: n, tieMean: n, tieP95: n, tieP5: n, rawStr: u };
		}
		const temporalDrop = coerceToTemporalGroupDrop(u, timeZone, referenceTimeMs, false);
		if (temporalDrop) {
			return {
				rank: 3,
				start: temporalDrop.start,
				end: temporalDrop.end,
				grainRank: GRAIN_ORDER[temporalDrop.grain],
				tieMean: temporalDrop.start,
				tieP95: temporalDrop.start,
				tieP5: temporalDrop.start,
			};
		}
		return { rank: 4, str: u };
	}
	if (Array.isArray(u)) {
		const classifiedItems: ClassifiedSortValue[] = [];
		for (const el of u as readonly unknown[]) {
			const cEl = classifySortKeyValue(el, timeZone, referenceTimeMs);
			if (cEl !== null) classifiedItems.push(cEl);
		}
		return { rank: 5, items: classifiedItems };
	}
	if (isPlainRecord(u)) {
		const keys = Object.keys(u)
			.filter((k) => !FORBIDDEN_KEYS.has(k))
			.sort();
		return {
			rank: 6,
			entries: keys.map((k) => [k, classifySortKeyValue(u[k], timeZone, referenceTimeMs)]),
		};
	}
	return { rank: 4, str: typeof u };
}

function cmpTie(a: number, b: number): number {
	return a === b ? 0 : a < b ? -1 : 1;
}

export function comparePreclassifiedValues(
	ca: ClassifiedSortValue | null,
	cb: ClassifiedSortValue | null,
	natural: boolean,
	collator: Intl.Collator | null,
	useCodePointTieBreaker: boolean,
): number {
	if (ca === null && cb === null) return 0;
	if (ca === null) return 1;
	if (cb === null) return -1;
	if (ca.rank !== cb.rank) return ca.rank - cb.rank;

	if (ca.rank === 1 && cb.rank === 1) {
		if (ca.matchTie !== cb.matchTie) return cmpTie(ca.matchTie, cb.matchTie);
		return ca.bool - cb.bool;
	}
	if (ca.rank === 2 && cb.rank === 2) {
		if (ca.num !== cb.num) return ca.num < cb.num ? -1 : 1;
		const tMean = cmpTie(ca.tieMean, cb.tieMean);
		if (tMean !== 0) return tMean;
		const tP95 = cmpTie(ca.tieP95, cb.tieP95);
		if (tP95 !== 0) return tP95;
		const tP5 = cmpTie(ca.tieP5, cb.tieP5);
		if (tP5 !== 0) return tP5;
		if (useCodePointTieBreaker && ca.rawStr !== cb.rawStr) {
			if (ca.rawStr === null) return -1;
			if (cb.rawStr === null) return 1;
			return ca.rawStr < cb.rawStr ? -1 : 1;
		}
		return 0;
	}
	if (ca.rank === 3 && cb.rank === 3) {
		if (ca.start !== cb.start) return ca.start < cb.start ? -1 : 1;
		if (ca.end !== cb.end) return ca.end < cb.end ? -1 : 1;
		const tMean = cmpTie(ca.tieMean, cb.tieMean);
		if (tMean !== 0) return tMean;
		const tP95 = cmpTie(ca.tieP95, cb.tieP95);
		if (tP95 !== 0) return tP95;
		const tP5 = cmpTie(ca.tieP5, cb.tieP5);
		if (tP5 !== 0) return tP5;
		if (ca.grainRank !== cb.grainRank) return ca.grainRank - cb.grainRank;
		return 0;
	}
	if (ca.rank === 3.5 && cb.rank === 3.5) {
		if (compareDurationSpans(ca.span, '<', cb.span) === true) return -1;
		if (compareDurationSpans(ca.span, '>', cb.span) === true) return 1;
		return (
			cmpTie(ca.tieMean, cb.tieMean) ||
			cmpTie(ca.tieP95, cb.tieP95) ||
			cmpTie(ca.tieP5, cb.tieP5)
		);
	}
	if (ca.rank === 3.8 && cb.rank === 3.8) {
		return ca.prioRank < cb.prioRank ? -1 : ca.prioRank > cb.prioRank ? 1 : 0;
	}
	if (ca.rank === 4 && cb.rank === 4) {
		if (natural && collator) {
			const cmp = collator.compare(ca.str, cb.str);
			if (cmp !== 0) return cmp < 0 ? -1 : 1;
			if (!useCodePointTieBreaker) return 0;
		}
		return ca.str < cb.str ? -1 : ca.str > cb.str ? 1 : 0;
	}
	if (ca.rank === 5 && cb.rank === 5) {
		const minLen = Math.min(ca.items.length, cb.items.length);
		for (let i = 0; i < minLen; i++) {
			const elCmp = comparePreclassifiedValues(
				ca.items[i]!,
				cb.items[i]!,
				natural,
				collator,
				useCodePointTieBreaker,
			);
			if (elCmp !== 0) return elCmp;
		}
		return ca.items.length - cb.items.length;
	}
	if (ca.rank === 6 && cb.rank === 6) {
		const minLen = Math.min(ca.entries.length, cb.entries.length);
		for (let i = 0; i < minLen; i++) {
			const [ka, va] = ca.entries[i]!;
			const [kb, vb] = cb.entries[i]!;
			if (ka !== kb) return ka < kb ? -1 : 1;
			const valCmp = comparePreclassifiedValues(
				va,
				vb,
				natural,
				collator,
				useCodePointTieBreaker,
			);
			if (valCmp !== 0) return valCmp;
		}
		return ca.entries.length - cb.entries.length;
	}
	return 0;
}
