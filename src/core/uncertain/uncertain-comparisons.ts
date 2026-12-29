import type { NumericInterval, QueryBaseComparisonOperator } from '../search/comparison-operator';
import { type DurationSpanValue, MS_PER_DAY, toMeanDurationMs } from '../search/duration-algebra';
import type { DateInterval } from '../search/types';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import { UncertainDuration, UncertainNumber } from './uncertain-continuous-drops';
import { UncertainBoolean } from './uncertain-drops';
import { UncertainNumericInterval, UncertainTemporalInterval } from './uncertain-interval-drops';
import { mergeUncertainLeafSources, type UncertainLeafSource } from './uncertain-provenance';

export type UncertainCompareBaseOp = Exclude<QueryBaseComparisonOperator, 'matches'>;

/**
 * Classifies one scenario's closed numeric interval/scalar `[xLo, xHi]` vs `[yLo, yHi]`
 * into `'match' | 'early' | 'late' | 'both'` under Rhizome's unified interval algebra (§3.5 item 1).
 */
function classifyClosedNumericScenario(
	op: Exclude<UncertainCompareBaseOp, '!='>,
	xLo: number,
	xHi: number,
	yLo: number,
	yHi: number,
): 0 | 1 | 2 | 3 {
	// 0: match, 1: earlyOnly, 2: lateOnly, 3: spansBoth
	switch (op) {
		case '==': {
			if (xLo === yLo && xHi === yHi) return 0;
			const below = xLo < yLo || xHi < yHi;
			const above = xLo > yLo || xHi > yHi;
			if (below && above) return 3;
			return below ? 1 : 2;
		}
		case 'in': {
			if (xLo >= yLo && xHi <= yHi) return 0;
			const below = xLo < yLo;
			const above = xHi > yHi;
			if (below && above) return 3;
			return below ? 1 : 2;
		}
		case 'contains': {
			if (yLo >= xLo && yHi <= xHi) return 0;
			const lacksLeft = xLo > yLo;
			const lacksRight = xHi < yHi;
			if (lacksLeft && lacksRight) return 3;
			return lacksRight ? 1 : 2;
		}
		case 'overlaps': {
			if (xLo <= yHi && yLo <= xHi) return 0;
			return xHi < yLo ? 1 : 2;
		}
		case '<=':
			return xHi <= yHi ? 0 : 2;
		case '<':
			return xHi < yLo ? 0 : 2;
		case '>=':
			return xLo >= yLo ? 0 : 1;
		case '>':
			return xLo > yHi ? 0 : 1;
	}
}

/**
 * Classifies one scenario's half-open temporal window `[xStart, xEnd)` vs `[yStart, yEnd)`
 * into `0` (`match`), `1` (`earlyOnly`), `2` (`lateOnly`), or `3` (`spansBoth`).
 */
function classifyHalfOpenTemporalScenario(
	op: Exclude<UncertainCompareBaseOp, '!='>,
	xStart: number,
	xEnd: number,
	yStart: number,
	yEnd: number,
): 0 | 1 | 2 | 3 {
	switch (op) {
		case '==': {
			if (xStart === yStart && xEnd === yEnd) return 0;
			const below = xStart < yStart || xEnd < yEnd;
			const above = xStart > yStart || xEnd > yEnd;
			if (below && above) return 3;
			return below ? 1 : 2;
		}
		case 'in': {
			if (xStart >= yStart && xEnd <= yEnd) return 0;
			const below = xStart < yStart;
			const above = xEnd > yEnd;
			if (below && above) return 3;
			return below ? 1 : 2;
		}
		case 'contains': {
			if (yStart >= xStart && yEnd <= xEnd) return 0;
			const lacksLeft = xStart > yStart;
			const lacksRight = xEnd < yEnd;
			if (lacksLeft && lacksRight) return 3;
			return lacksRight ? 1 : 2;
		}
		case 'overlaps': {
			if (xStart < yEnd && yStart < xEnd) return 0;
			return xEnd <= yStart ? 1 : 2;
		}
		case '<=':
			return xEnd <= yEnd ? 0 : 2;
		case '<':
			return xEnd <= yStart ? 0 : 2;
		case '>=':
			return xStart >= yStart ? 0 : 1;
		case '>':
			return xStart >= yEnd ? 0 : 1;
	}
}

export type NumericOrIntervalOperand =
	number | NumericInterval | UncertainNumber | UncertainNumericInterval;

function unpackNumericOperand(val: NumericOrIntervalOperand): {
	readonly loArr: Float64Array | null;
	readonly hiArr: Float64Array | null;
	readonly loConst: number;
	readonly hiConst: number;
	readonly sources: readonly UncertainLeafSource[];
} {
	if (typeof val === 'number') {
		return { loArr: null, hiArr: null, loConst: val, hiConst: val, sources: Object.freeze([]) };
	}
	if (val instanceof UncertainNumber) {
		return {
			loArr: val.samples,
			hiArr: val.samples,
			loConst: 0,
			hiConst: 0,
			sources: val.sources,
		};
	}
	if (val instanceof UncertainNumericInterval) {
		return {
			loArr: val.lowSamples,
			hiArr: val.highSamples,
			loConst: 0,
			hiConst: 0,
			sources: val.sources,
		};
	}
	return {
		loArr: null,
		hiArr: null,
		loConst: val.low,
		hiConst: val.high,
		sources: Object.freeze([]),
	};
}

/**
 * Evaluates a 4-bucket `UncertainBoolean` across numbers, `NumericInterval`, `UncertainNumber`,
 * and `UncertainNumericInterval`.
 */
export function compareUncertainNumeric(
	lhs: NumericOrIntervalOperand,
	op: UncertainCompareBaseOp,
	rhs: NumericOrIntervalOperand,
): UncertainBoolean {
	const coreOp: Exclude<UncertainCompareBaseOp, '!='> = op === '!=' ? '==' : op;
	const L = unpackNumericOperand(lhs);
	const R = unpackNumericOperand(rhs);
	const mask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
	let matchCount = 0;
	let earlyCount = 0;
	let lateCount = 0;
	let bothCount = 0;

	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const xLo = L.loArr ? L.loArr[i]! : L.loConst;
		const xHi = L.hiArr ? L.hiArr[i]! : L.hiConst;
		const yLo = R.loArr ? R.loArr[i]! : R.loConst;
		const yHi = R.hiArr ? R.hiArr[i]! : R.hiConst;
		const bucket = classifyClosedNumericScenario(coreOp, xLo, xHi, yLo, yHi);
		if (bucket === 0) {
			mask[i] = 1;
			matchCount++;
		} else if (bucket === 1) {
			earlyCount++;
		} else if (bucket === 2) {
			lateCount++;
		} else {
			bothCount++;
		}
	}

	const base = new UncertainBoolean({
		mask,
		matchCount,
		earlyCount,
		lateCount,
		bothCount,
		tieBreakStrict: false,
		sources: mergeUncertainLeafSources(L.sources, R.sources),
	});
	return op === '!=' ? base.not() : base;
}

/**
 * Evaluates a 4-bucket `UncertainBoolean` across `DateInterval` and `UncertainTemporalInterval`.
 */
export function compareUncertainTemporal(
	lhs: DateInterval | UncertainTemporalInterval,
	op: UncertainCompareBaseOp,
	rhs: DateInterval | UncertainTemporalInterval,
): UncertainBoolean {
	const coreOp: Exclude<UncertainCompareBaseOp, '!='> = op === '!=' ? '==' : op;
	const lUnc = lhs instanceof UncertainTemporalInterval;
	const rUnc = rhs instanceof UncertainTemporalInterval;
	const mask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
	let matchCount = 0;
	let earlyCount = 0;
	let lateCount = 0;
	let bothCount = 0;

	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const xStart = lUnc ? lhs.startMs[i]! : lhs.start;
		const xEnd = lUnc ? lhs.endMs[i]! : lhs.end;
		const yStart = rUnc ? rhs.startMs[i]! : rhs.start;
		const yEnd = rUnc ? rhs.endMs[i]! : rhs.end;
		const bucket = classifyHalfOpenTemporalScenario(coreOp, xStart, xEnd, yStart, yEnd);
		if (bucket === 0) {
			mask[i] = 1;
			matchCount++;
		} else if (bucket === 1) {
			earlyCount++;
		} else if (bucket === 2) {
			lateCount++;
		} else {
			bothCount++;
		}
	}

	const base = new UncertainBoolean({
		mask,
		matchCount,
		earlyCount,
		lateCount,
		bothCount,
		tieBreakStrict: false,
		sources: mergeUncertainLeafSources(
			lUnc ? lhs.sources : Object.freeze([]),
			rUnc ? rhs.sources : Object.freeze([]),
		),
	});
	return op === '!=' ? base.not() : base;
}

/**
 * Evaluates a 4-bucket `UncertainBoolean` across `DurationSpanValue` and `UncertainDuration`.
 * Returns `null` (`INVALID`) on interval-only operators (`in`, `contains`, `overlaps`).
 */
export function compareUncertainDuration(
	lhs: DurationSpanValue | UncertainDuration,
	op: UncertainCompareBaseOp,
	rhs: DurationSpanValue | UncertainDuration,
): UncertainBoolean | null {
	if (op === 'in' || op === 'contains' || op === 'overlaps') {
		return null;
	}
	const lUnc = lhs instanceof UncertainDuration;
	const rUnc = rhs instanceof UncertainDuration;
	const anyMs =
		(lUnc ? lhs.grain === 'ms' : lhs.grain !== 'day') ||
		(rUnc ? rhs.grain === 'ms' : rhs.grain !== 'day');
	const grain: 'day' | 'ms' = anyMs ? 'ms' : 'day';

	const toScalar = (v: DurationSpanValue): number => {
		if (grain === 'day' && v.months === 0 && v.grain === 'day') return v.days;
		const ms = toMeanDurationMs(v);
		return grain === 'day' ? ms / MS_PER_DAY : ms;
	};

	const lConst = lUnc ? 0 : toScalar(lhs);
	const rConst = rUnc ? 0 : toScalar(rhs);
	const lScale = lUnc && lhs.grain === 'day' && grain === 'ms' ? MS_PER_DAY : 1;
	const rScale = rUnc && rhs.grain === 'day' && grain === 'ms' ? MS_PER_DAY : 1;

	let lOperand: number | UncertainNumber = lConst;
	if (lUnc) {
		if (lScale === 1) lOperand = new UncertainNumber(lhs.samples, { sources: lhs.sources });
		else {
			const scaled = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) scaled[i] = lhs.samples[i]! * lScale;
			lOperand = new UncertainNumber(scaled, { sources: lhs.sources });
		}
	}
	let rOperand: number | UncertainNumber = rConst;
	if (rUnc) {
		if (rScale === 1) rOperand = new UncertainNumber(rhs.samples, { sources: rhs.sources });
		else {
			const scaled = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) scaled[i] = rhs.samples[i]! * rScale;
			rOperand = new UncertainNumber(scaled, { sources: rhs.sources });
		}
	}
	return compareUncertainNumeric(lOperand, op, rOperand);
}

/**
 * Evaluates a crisp 2VL comparison between an `UncertainBoolean`'s match probability (`[0, 1]`)
 * and an explicit numeric/proportion threshold (`(.finish <= 2027-03-15) >= 90%`).
 */
export function compareUncertainBooleanThreshold(
	ub: UncertainBoolean,
	op: '==' | '!=' | '<' | '<=' | '>' | '>=',
	threshold: number,
	ubOnLeft = true,
): boolean {
	const p = ub.match;
	const a = ubOnLeft ? p : threshold;
	const b = ubOnLeft ? threshold : p;
	switch (op) {
		case '==':
			return Math.abs(a - b) <= 1e-12;
		case '!=':
			return Math.abs(a - b) > 1e-12;
		case '<':
			return a < b;
		case '<=':
			return a <= b;
		case '>':
			return a > b;
		case '>=':
			return a >= b;
	}
}
