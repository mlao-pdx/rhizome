import {
	detectIntervalClockGrain,
	type DurationGrain,
	finerDurationGrain,
	MS_PER_DAY,
	toMeanDurationMs,
} from '@core/search';
import {
	applyDecimalRound,
	mergeUncertainLeafSources,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	UncertainDuration,
	type UncertainLeafSource,
	UncertainNumber,
	UncertainNumericInterval,
	type UncertainTemporalGrain,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import { coerceToTemporalGroupDrop } from './group-filter';
import { NumericIntervalDrop } from './numeric-interval-drop';
import { parseFiniteRangeNumber, TemporalDrop } from './temporal-drop';

/**
 * Muxes two branch values (`tVal`, `fVal`) scenario-by-scenario across `cond.mask`
 * (`cond.mask[i] !== 0 ? T[i] : F[i]`), attaching flat union provenance
 * (`cond.sources ∪ T.sources ∪ F.sources`, `Uncertainty.md` §4.4).
 */
export function muxUncertainChooseBranches(
	cond: UncertainBoolean,
	tVal: unknown,
	fVal: unknown,
	options: {
		readonly timeZone: string;
		readonly referenceTimeMs: number;
		readonly language: string;
	},
): unknown {
	const mask = cond.mask;
	const { timeZone, referenceTimeMs, language } = options;

	// Boolean branch muxing
	const asBoolMask = (
		v: unknown,
	): {
		readonly bits: Uint8Array | null;
		readonly c: number;
		readonly src: readonly UncertainLeafSource[];
	} | null => {
		if (v instanceof UncertainBoolean) return { bits: v.mask, c: 0, src: v.sources };
		if (typeof v === 'boolean') return { bits: null, c: v ? 1 : 0, src: Object.freeze([]) };
		return null;
	};
	const bT = asBoolMask(tVal);
	const bF = asBoolMask(fVal);
	if (bT && bF) {
		const out = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
		let mc = 0;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const v = mask[i] !== 0 ? (bT.bits ? bT.bits[i]! : bT.c) : bF.bits ? bF.bits[i]! : bF.c;
			out[i] = v;
			mc += v;
		}
		const sources = mergeUncertainLeafSources(
			cond.sources,
			mergeUncertainLeafSources(bT.src, bF.src),
		);
		return new UncertainBoolean({ mask: out, matchCount: mc, sources });
	}

	// Duration branch muxing
	const isDurBranch = (v: unknown): boolean =>
		v instanceof UncertainDuration || isDurationDropInstance(v);
	if (isDurBranch(tVal) && isDurBranch(fVal)) {
		const tUnc = tVal instanceof UncertainDuration ? tVal : null;
		const fUnc = fVal instanceof UncertainDuration ? fVal : null;
		const tSpan = tUnc ? null : coerceToDurationSpan(tVal);
		const fSpan = fUnc ? null : coerceToDurationSpan(fVal);
		if ((!tUnc && !tSpan) || (!fUnc && !fSpan)) return null;

		const anyMs =
			(tUnc ? tUnc.grain === 'ms' : tSpan!.grain !== 'day') ||
			(fUnc ? fUnc.grain === 'ms' : fSpan!.grain !== 'day');
		const grain: 'day' | 'ms' = anyMs ? 'ms' : 'day';
		const tDisp: DurationGrain = tUnc ? tUnc.displayGrain : tSpan!.grain;
		const fDisp: DurationGrain = fUnc ? fUnc.displayGrain : fSpan!.grain;
		const displayGrain: DurationGrain =
			grain === 'day' ? 'day' : finerDurationGrain(tDisp, fDisp);

		const toSc = (sp: NonNullable<typeof tSpan>) => {
			const ms = toMeanDurationMs(sp);
			return grain === 'day' && sp.months === 0 && sp.grain === 'day'
				? sp.days
				: grain === 'day'
					? ms / MS_PER_DAY
					: ms;
		};
		const tConst = tSpan ? toSc(tSpan) : 0;
		const fConst = fSpan ? toSc(fSpan) : 0;
		const tScale = tUnc && tUnc.grain === 'day' && grain === 'ms' ? MS_PER_DAY : 1;
		const fScale = fUnc && fUnc.grain === 'day' && grain === 'ms' ? MS_PER_DAY : 1;

		const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			out[i] =
				mask[i] !== 0
					? tUnc
						? tUnc.samples[i]! * tScale
						: tConst
					: fUnc
						? fUnc.samples[i]! * fScale
						: fConst;
		}
		const sources = mergeUncertainLeafSources(
			cond.sources,
			mergeUncertainLeafSources(
				tUnc ? tUnc.sources : Object.freeze([]),
				fUnc ? fUnc.sources : Object.freeze([]),
			),
		);
		return new UncertainDuration(out, grain, { displayGrain, language, sources });
	}

	// Numeric interval branch muxing
	const mergeMuxedQuantum = (
		a: { readonly q: number | null; readonly crispVals: readonly number[] | null },
		b: { readonly q: number | null; readonly crispVals: readonly number[] | null },
	): number | null => {
		const fits = (vals: readonly number[], q: number) =>
			vals.every((v) => Math.abs(applyDecimalRound(v, q) - v) <= 1e-12);
		if (a.q !== null && b.q !== null) return Math.max(a.q, b.q);
		if (a.q !== null && b.crispVals !== null && fits(b.crispVals, a.q)) return a.q;
		if (b.q !== null && a.crispVals !== null && fits(a.crispVals, b.q)) return b.q;
		return null;
	};
	const asNumInt = (v: unknown) => {
		if (v instanceof UncertainNumericInterval) {
			return {
				lo: v.lowSamples,
				hi: v.highSamples,
				cLo: 0,
				cHi: 0,
				pct: v.isPercent,
				q: v.quantumPrecision,
				fmt: v.numberFormat,
				crispVals: null,
				src: v.sources,
			};
		}
		if (v instanceof NumericIntervalDrop) {
			return {
				lo: null,
				hi: null,
				cLo: v.low,
				cHi: v.high,
				pct: false,
				q: null,
				fmt: null,
				crispVals: [v.low, v.high],
				src: Object.freeze([]),
			};
		}
		return null;
	};
	if (
		tVal instanceof UncertainNumericInterval ||
		fVal instanceof UncertainNumericInterval ||
		(tVal instanceof NumericIntervalDrop && fVal instanceof NumericIntervalDrop)
	) {
		const iT = asNumInt(tVal);
		const iF = asNumInt(fVal);
		if (iT && iF) {
			const lo = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			const hi = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
				if (mask[i] !== 0) {
					lo[i] = iT.lo ? iT.lo[i]! : iT.cLo;
					hi[i] = iT.hi ? iT.hi[i]! : iT.cHi;
				} else {
					lo[i] = iF.lo ? iF.lo[i]! : iF.cLo;
					hi[i] = iF.hi ? iF.hi[i]! : iF.cHi;
				}
			}
			const sources = mergeUncertainLeafSources(
				cond.sources,
				mergeUncertainLeafSources(iT.src, iF.src),
			);
			return new UncertainNumericInterval(lo, hi, {
				isPercent: iT.pct && iF.pct,
				quantumPrecision: mergeMuxedQuantum(iT, iF),
				numberFormat:
					iT.fmt && iF.fmt && iT.fmt.filterSuffix === iF.fmt.filterSuffix
						? iT.fmt
						: (iT.fmt ?? iF.fmt),
				sources,
			});
		}
	}

	// Temporal branch muxing
	const asTemp = (
		v: unknown,
	): {
		readonly s: Float64Array | null;
		readonly e: Float64Array | null;
		readonly cs: number;
		readonly ce: number;
		readonly g: UncertainTemporalGrain;
		readonly src: readonly UncertainLeafSource[];
	} | null => {
		if (v instanceof UncertainTemporalInterval) {
			return { s: v.startMs, e: v.endMs, cs: 0, ce: 0, g: v.grain, src: v.sources };
		}
		if (v instanceof TemporalDrop) {
			const it = v.toDateInterval();
			const cg: UncertainTemporalGrain = detectIntervalClockGrain(it, timeZone) ?? 'day';
			return { s: null, e: null, cs: it.start, ce: it.end, g: cg, src: Object.freeze([]) };
		}
		if (typeof v === 'string') {
			const td = coerceToTemporalGroupDrop(v, timeZone, referenceTimeMs, false);
			if (td) {
				const it = td.toDateInterval();
				const cg: UncertainTemporalGrain = detectIntervalClockGrain(it, timeZone) ?? 'day';
				return {
					s: null,
					e: null,
					cs: it.start,
					ce: it.end,
					g: cg,
					src: Object.freeze([]),
				};
			}
		}
		return null;
	};
	const tTemp = asTemp(tVal);
	const fTemp = asTemp(fVal);
	if (tTemp && fTemp) {
		const rank: Record<UncertainTemporalGrain, number> = {
			day: 0,
			minute: 1,
			second: 2,
			ms: 3,
		};
		const grain: UncertainTemporalGrain = rank[tTemp.g] >= rank[fTemp.g] ? tTemp.g : fTemp.g;
		const startMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		const endMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			if (mask[i] !== 0) {
				startMs[i] = tTemp.s ? tTemp.s[i]! : tTemp.cs;
				endMs[i] = tTemp.e ? tTemp.e[i]! : tTemp.ce;
			} else {
				startMs[i] = fTemp.s ? fTemp.s[i]! : fTemp.cs;
				endMs[i] = fTemp.e ? fTemp.e[i]! : fTemp.ce;
			}
		}
		const sources = mergeUncertainLeafSources(
			cond.sources,
			mergeUncertainLeafSources(tTemp.src, fTemp.src),
		);
		return new UncertainTemporalInterval({
			startMs,
			endMs,
			grain,
			timeZone,
			referenceTimeMs,
			language,
			sources,
		});
	}

	// Numeric branch muxing
	const asNum = (v: unknown) => {
		if (v instanceof UncertainNumber) {
			return {
				s: v.samples,
				c: 0,
				pct: v.isPercent,
				q: v.quantumPrecision,
				fmt: v.numberFormat,
				crispVals: null,
				src: v.sources,
			};
		}
		const n = parseFiniteRangeNumber(v);
		if (n !== null) {
			const norm = n === 0 ? 0 : n;
			return {
				s: null,
				c: norm,
				pct: false,
				q: null,
				fmt: null,
				crispVals: [norm],
				src: Object.freeze([]),
			};
		}
		return null;
	};
	const nT = asNum(tVal);
	const nF = asNum(fVal);
	if (nT && nF) {
		const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			out[i] = mask[i] !== 0 ? (nT.s ? nT.s[i]! : nT.c) : nF.s ? nF.s[i]! : nF.c;
		}
		const sources = mergeUncertainLeafSources(
			cond.sources,
			mergeUncertainLeafSources(nT.src, nF.src),
		);
		return new UncertainNumber(out, {
			isPercent: nT.pct && nF.pct,
			quantumPrecision: mergeMuxedQuantum(nT, nF),
			numberFormat:
				nT.fmt && nF.fmt && nT.fmt.filterSuffix === nF.fmt.filterSuffix
					? nT.fmt
					: (nT.fmt ?? nF.fmt),
			sources,
		});
	}

	// Non-numeric / mismatched domains fall back to >= 50% collapsed branch
	return cond.collapseTo4VL() === 'TRUE' ? tVal : fVal;
}
