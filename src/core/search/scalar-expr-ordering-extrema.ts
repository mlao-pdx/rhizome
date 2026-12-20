import type { Truth4VL } from './epistemic-4vl';
import { parseFiniteJsonNumber } from './property-assessment';
import type { ScalarOutcome } from './scalar-expr-plan';
import type { TemporalCoercionContext } from './target-coercion';
import { parseTemporalExpr } from './temporal';
import type { DateInterval } from './types';

export function tryEvalOrderingExtrema4VL(
	lhsOutcomes: readonly ScalarOutcome[],
	op: '<' | '<=' | '>' | '>=',
	rhsOutcomes: readonly ScalarOutcome[],
	temporalCtx: TemporalCoercionContext,
): Truth4VL | null {
	let sawNum = false;
	let sawTemp = false;
	for (let s = 0; s < 2; s++) {
		const side = s === 0 ? lhsOutcomes : rhsOutcomes;
		for (let i = 0; i < side.length; i++) {
			const o = side[i]!;
			if (o.state !== 'value') continue;
			if (o.value.kind === 'number') sawNum = true;
			else if (o.value.kind === 'temporal') sawTemp = true;
			else if (
				o.value.kind === 'checkbox' ||
				o.value.kind === 'duration' ||
				o.value.kind === 'numeric_interval' ||
				o.value.kind === 'uncertain'
			) {
				return null;
			}
		}
	}
	if (sawNum && !sawTemp) {
		let lMin = Infinity,
			lMax = -Infinity,
			lValid = false,
			lInv = false;
		for (let i = 0; i < lhsOutcomes.length; i++) {
			const o = lhsOutcomes[i]!;
			if (o.state === 'vacuous') continue;
			if (o.state !== 'value') {
				lInv = true;
				continue;
			}
			const n =
				o.value.kind === 'number'
					? o.value.value
					: o.value.kind === 'text'
						? parseFiniteJsonNumber(o.value.value)
						: null;
			if (n === null) lInv = true;
			else {
				lValid = true;
				if (n < lMin) lMin = n;
				if (n > lMax) lMax = n;
			}
		}
		let rMin = Infinity,
			rMax = -Infinity,
			rValid = false,
			rInv = false;
		for (let i = 0; i < rhsOutcomes.length; i++) {
			const o = rhsOutcomes[i]!;
			if (o.state === 'vacuous') continue;
			if (o.state !== 'value') {
				rInv = true;
				continue;
			}
			const n =
				o.value.kind === 'number'
					? o.value.value
					: o.value.kind === 'text'
						? parseFiniteJsonNumber(o.value.value)
						: null;
			if (n === null) rInv = true;
			else {
				rValid = true;
				if (n < rMin) rMin = n;
				if (n > rMax) rMax = n;
			}
		}
		if (!lValid || !rValid) return null;
		const hit =
			op === '<'
				? lMin < rMax
				: op === '<='
					? lMin <= rMax
					: op === '>'
						? lMax > rMin
						: lMax >= rMin;
		return hit ? 'TRUE' : lInv || rInv ? 'INVALID' : 'FALSE';
	}
	if (sawTemp && !sawNum) {
		const parseIntv = (
			o: ScalarOutcome,
			isRhs: boolean,
		): DateInterval | 'vacuous' | 'invalid' => {
			if (o.state === 'vacuous') return 'vacuous';
			if (o.state !== 'value') return 'invalid';
			if (o.value.kind === 'temporal') return o.value.interval;
			if (o.value.kind === 'text') {
				const p = parseTemporalExpr(o.value.value, {
					allowYearOnly: true,
					allowRelative: isRhs,
					timeZone: temporalCtx.timeZone,
					referenceTimeMs: isRhs ? temporalCtx.referenceTimeMs : undefined,
				});
				return p.ok ? p.interval : 'invalid';
			}
			return 'invalid';
		};
		let lMinEnd = Infinity,
			lMaxStart = -Infinity,
			lValid = false,
			lInv = false;
		for (let i = 0; i < lhsOutcomes.length; i++) {
			const r = parseIntv(lhsOutcomes[i]!, false);
			if (r === 'vacuous') continue;
			if (r === 'invalid') lInv = true;
			else {
				lValid = true;
				if (r.end < lMinEnd) lMinEnd = r.end;
				if (r.start > lMaxStart) lMaxStart = r.start;
			}
		}
		let rMaxStart = -Infinity,
			rMaxEnd = -Infinity,
			rMinStart = Infinity,
			rMinEnd = Infinity,
			rValid = false,
			rInv = false;
		for (let i = 0; i < rhsOutcomes.length; i++) {
			const r = parseIntv(rhsOutcomes[i]!, true);
			if (r === 'vacuous') continue;
			if (r === 'invalid') rInv = true;
			else {
				rValid = true;
				if (r.start > rMaxStart) rMaxStart = r.start;
				if (r.end > rMaxEnd) rMaxEnd = r.end;
				if (r.start < rMinStart) rMinStart = r.start;
				if (r.end < rMinEnd) rMinEnd = r.end;
			}
		}
		if (!lValid || !rValid) return null;
		const hit =
			op === '<'
				? lMinEnd <= rMaxStart
				: op === '<='
					? lMinEnd <= rMaxEnd
					: op === '>'
						? lMaxStart >= rMinEnd
						: lMaxStart >= rMinStart;
		return hit ? 'TRUE' : lInv || rInv ? 'INVALID' : 'FALSE';
	}
	return null;
}
