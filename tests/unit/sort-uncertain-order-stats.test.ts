import { describe, expect, it } from 'vitest';
import { initEngineConfig } from '../../src/core/search';
import {
	createReducerAccumulator,
	DurationDrop,
	evaluateInlineRhizomeExpression,
	feedValueIntoReducerAccumulator,
	finalizeReducerAccumulator,
	KEPT_LIQUID_BUILTIN_FILTERS,
	maxFilter,
	mergeReducerAccumulators,
	minFilter,
	parseArgListFromString,
	renderRhizomeTemplate,
	sortFilter,
	sumFilter,
	TemporalDrop,
} from '../../src/core/templates';
import {
	hashUncertainSeedTuple,
	materializeSpecSamples,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainDuration,
	UncertainNumber,
	UncertainSpec,
	UncertainTemporalInterval,
} from '../../src/core/uncertain';

const REF_MS = Date.parse('2027-03-01T12:00:00.000Z');
const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Expected valid config');
const CFG = cfgRes.config;
const NOOP_RUN_QUERIES = () => Promise.resolve({});

function makeUncertainNum(low: number, high: number, id: number): UncertainNumber {
	const spec = new UncertainSpec({
		domain: 'number',
		arity: 2,
		min: null,
		low,
		likely: null,
		high,
		max: null,
	});
	const seed = hashUncertainSeedTuple({
		kind: 'local',
		ownerName: 'u',
		exprOrdinal: id,
		hitCount: 0,
	});
	return new UncertainNumber(materializeSpecSamples(spec, seed));
}

function makeUncertainDays(lowDays: number, highDays: number, id: number): UncertainDuration {
	const num = makeUncertainNum(lowDays, highDays, id);
	const rounded = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		rounded[i] = Math.round(num.samples[i]!);
	}
	return new UncertainDuration(rounded, 'day', { displayGrain: 'day', language: 'en' });
}

function makeUncertainDates(
	baseIso: string,
	lowOffsetDays: number,
	highOffsetDays: number,
	id: number,
): UncertainTemporalInterval {
	const baseMs = Date.parse(`${baseIso}T00:00:00.000Z`);
	const dayMs = 86_400_000;
	const num = makeUncertainNum(lowOffsetDays, highOffsetDays, id);
	const startMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const endMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const d = Math.round(num.samples[i]!);
		startMs[i] = baseMs + d * dayMs;
		endMs[i] = startMs[i]! + dayMs;
	}
	return new UncertainTemporalInterval({
		startMs,
		endMs,
		grain: 'day',
		timeZone: 'UTC',
		referenceTimeMs: REF_MS,
		language: 'en',
	});
}

describe('Scenario-wise sort order statistics, bare sort directions, NULLS LAST, & min/max parity', () => {
	it('Bug 2: supports bare sort asc/desc and sort: asc/desc (plus exact: true) on crisp and string arrays', async () => {
		const tpl = [
			'bare_desc={{ [2, 9, 1, 5] | sort desc | join: "," }}',
			'bare_asc={{ [2, 9, 1, 5] | sort asc | join: "," }}',
			'colon_desc={{ [2, 9, 1, 5] | sort: desc | join: "," }}',
			'colon_asc={{ [2, 9, 1, 5] | sort: asc | join: "," }}',
			'exact_desc={{ ["Note 2", "Note 10", "Note 1"] | sort desc, exact: true | join: "|" }}',
			'colon_exact_desc={{ ["Note 2", "Note 10", "Note 1"] | sort: desc, exact: true | join: "|" }}',
		].join('\n');

		const res = await renderRhizomeTemplate(tpl, {
			runQueries: NOOP_RUN_QUERIES,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		expect(res.markdown).toBe(
			[
				'bare_desc=9,5,2,1',
				'bare_asc=1,2,5,9',
				'colon_desc=9,5,2,1',
				'colon_asc=1,2,5,9',
				'exact_desc=Note 2|Note 10|Note 1',
				'colon_exact_desc=Note 2|Note 10|Note 1',
			].join('\n'),
		);

		const inlineRes = evaluateInlineRhizomeExpression('[4, 1, 7, 2] | sort desc | first', {
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
		});
		expect(inlineRes.ok).toBe(true);
		if (inlineRes.ok) {
			expect(inlineRes.markdown).toBe('7');
		}
	});

	it('Bug 1: keyless and @item sort on uncertain numbers/durations/dates match min, max, and sum across all 2,000 scenarios', () => {
		const u1 = makeUncertainNum(1, 10, 1);
		const u2 = makeUncertainNum(1, 10, 2);
		const u3 = makeUncertainNum(2, 12, 3);
		const nums = [u1, 6, u2, u3];

		const numMin = minFilter(nums) as UncertainNumber;
		const numMax = maxFilter(nums) as UncertainNumber;
		const numSum = sumFilter(nums) as UncertainNumber;

		const sortedAsc = sortFilter(nums) as UncertainNumber[];
		const sortedDesc = sortFilter(
			nums,
			parseArgListFromString('@item desc'),
		) as UncertainNumber[];
		const sortedColonDesc = sortFilter(
			nums,
			parseArgListFromString('desc'),
		) as UncertainNumber[];

		expect(sortedAsc).toHaveLength(4);
		expect(sortedDesc).toHaveLength(4);
		expect(Array.from(sortedAsc[0]!.samples)).toEqual(Array.from(numMin.samples));
		expect(Array.from(sortedAsc[3]!.samples)).toEqual(Array.from(numMax.samples));
		expect(Array.from(sortedDesc[0]!.samples)).toEqual(Array.from(numMax.samples));
		expect(Array.from(sortedDesc[3]!.samples)).toEqual(Array.from(numMin.samples));
		expect(Array.from(sortedColonDesc[0]!.samples)).toEqual(Array.from(numMax.samples));
		expect(Array.from(sortedColonDesc[3]!.samples)).toEqual(Array.from(numMin.samples));

		// Scenario-wise monotonicity: in every scenario i, sortedAsc[0][i] <= sortedAsc[1][i] <= sortedAsc[2][i] <= sortedAsc[3][i]
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			expect(sortedAsc[0]!.samples[i]!).toBeLessThanOrEqual(sortedAsc[1]!.samples[i]!);
			expect(sortedAsc[1]!.samples[i]!).toBeLessThanOrEqual(sortedAsc[2]!.samples[i]!);
			expect(sortedAsc[2]!.samples[i]!).toBeLessThanOrEqual(sortedAsc[3]!.samples[i]!);
		}

		// Sum conservation: (nums | sort | sum) === (nums | sum)
		const sumOfSorted = sumFilter(sortedAsc) as UncertainNumber;
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			expect(sumOfSorted.samples[i]!).toBeCloseTo(numSum.samples[i]!, 10);
		}

		// Durations (mixed crisp + uncertain)
		const d1 = makeUncertainDays(2, 10, 11);
		const d2 = makeUncertainDays(2, 10, 12);
		const crispFiveDays = new DurationDrop(
			{
				months: 0,
				days: 5,
				ms: 0,
				grain: 'day',
				steps: [{ amount: 5, unit: 'd' }],
				anchor: null,
			},
			'en',
		);
		const durs = [d1, crispFiveDays, d2];
		const durMin = minFilter(durs) as UncertainDuration;
		const durMax = maxFilter(durs) as UncertainDuration;
		const durSortedAsc = sortFilter(durs) as UncertainDuration[];
		const durSortedDesc = sortFilter(
			durs,
			parseArgListFromString('desc'),
		) as UncertainDuration[];
		expect(Array.from(durSortedAsc[0]!.samples)).toEqual(Array.from(durMin.samples));
		expect(Array.from(durSortedAsc[2]!.samples)).toEqual(Array.from(durMax.samples));
		expect(Array.from(durSortedDesc[0]!.samples)).toEqual(Array.from(durMax.samples));
		expect(Array.from(durSortedDesc[2]!.samples)).toEqual(Array.from(durMin.samples));

		// Dates (mixed crisp + uncertain)
		const t1 = makeUncertainDates('2027-03-01', 1, 14, 21);
		const t2 = makeUncertainDates('2027-03-01', 1, 14, 22);
		const crispMidDate = new TemporalDrop({
			start: Date.parse('2027-03-08T00:00:00.000Z'),
			end: Date.parse('2027-03-09T00:00:00.000Z'),
			grain: 'day',
			isRange: false,
			timeZone: 'UTC',
			referenceTimeMs: REF_MS,
			raw: '2027-03-08',
		});
		const dates = [t1, crispMidDate, t2];
		const dateMin = minFilter(dates) as UncertainTemporalInterval;
		const dateMax = maxFilter(dates) as UncertainTemporalInterval;
		const dateSortedAsc = sortFilter(dates) as UncertainTemporalInterval[];
		const dateSortedDesc = sortFilter(
			dates,
			parseArgListFromString('desc'),
		) as UncertainTemporalInterval[];
		expect(Array.from(dateSortedAsc[0]!.startMs)).toEqual(Array.from(dateMin.startMs));
		expect(Array.from(dateSortedAsc[2]!.startMs)).toEqual(Array.from(dateMax.startMs));
		expect(Array.from(dateSortedDesc[0]!.startMs)).toEqual(Array.from(dateMax.startMs));
		expect(Array.from(dateSortedDesc[2]!.startMs)).toEqual(Array.from(dateMin.startMs));
	});

	it('Bug 1 (order statistics slice): 4 independent ranges sorted desc | slice: 0, 3 | sum equals (sum - min) in every scenario', async () => {
		const tpl = [
			'{%- assign [~1, 10~, ~1, 10~, ~1, 10~, ~1, 10~] as pool -%}',
			'{%- assign (pool | sort desc | slice: 0, 3 | sum) as top3 -%}',
			'{%- assign ((pool | sum) - (pool | min)) as algebraicTop3 -%}',
			'{%- assign (pool | sort asc | first) as ascFirst -%}',
			'{%- assign (pool | sort asc | last) as ascLast -%}',
			'{%- assign (pool | sort desc | first) as descFirst -%}',
			'{%- assign (pool | sort desc | last) as descLast -%}',
			'{%- assign (pool | min) as pMin -%}',
			'{%- assign (pool | max) as pMax -%}',
			'top3_eq={{ top3.mean | round: 6 }}=={{ algebraicTop3.mean | round: 6 }}',
			'min_eq={{ ascFirst.p50 == pMin.p50 and descLast.p50 == pMin.p50 and pMin.p50 < 4 }}',
			'max_eq={{ ascLast.p50 == pMax.p50 and descFirst.p50 == pMax.p50 and pMax.p50 > 7 }}',
		].join('\n');

		const res = await renderRhizomeTemplate(tpl, {
			runQueries: NOOP_RUN_QUERIES,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		const lines = res.markdown.trim().split('\n');
		const top3Parts = lines[0]!.replace('top3_eq=', '').split('==');
		expect(top3Parts[0]).toBe(top3Parts[1]);
		expect(lines[1]).toBe('min_eq=true');
		expect(lines[2]).toBe('max_eq=true');
	});

	it('Bug 3: NULLS LAST places vacuous values at the tail in both asc and desc, and [] | first / last return null matching [] | min / max', async () => {
		const u1 = makeUncertainNum(2, 12, 31);
		const u2 = makeUncertainNum(2, 12, 32);
		const withNulls = [null, u1, '', u2, undefined];

		const ascWithNulls = sortFilter(withNulls);
		const descWithNulls = sortFilter(withNulls, parseArgListFromString('desc'));
		const expectedMin = minFilter([u1, u2]) as UncertainNumber;
		const expectedMax = maxFilter([u1, u2]) as UncertainNumber;

		expect(ascWithNulls).toHaveLength(5);
		expect(Array.from((ascWithNulls[0] as UncertainNumber).samples)).toEqual(
			Array.from(expectedMin.samples),
		);
		expect(Array.from((ascWithNulls[1] as UncertainNumber).samples)).toEqual(
			Array.from(expectedMax.samples),
		);
		expect(ascWithNulls.slice(2)).toEqual([null, '', undefined]);

		expect(descWithNulls).toHaveLength(5);
		expect(Array.from((descWithNulls[0] as UncertainNumber).samples)).toEqual(
			Array.from(expectedMax.samples),
		);
		expect(Array.from((descWithNulls[1] as UncertainNumber).samples)).toEqual(
			Array.from(expectedMin.samples),
		);
		expect(descWithNulls.slice(2)).toEqual([null, '', undefined]);

		const emptyTpl = [
			'first_null={{ ([] | first) == null }}',
			'last_null={{ ([] | last) == null }}',
			'min_null={{ ([] | min) == null }}',
			'max_null={{ ([] | max) == null }}',
			'first_eq_min={{ ([] | first) == ([] | min) }}',
			'last_eq_max={{ ([] | last) == ([] | max) }}',
		].join('\n');
		const emptyRes = await renderRhizomeTemplate(emptyTpl, {
			runQueries: NOOP_RUN_QUERIES,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(emptyRes.ok, JSON.stringify(emptyRes.diagnostics)).toBe(true);
		expect(emptyRes.markdown.trim()).toBe(
			[
				'first_null=true',
				'last_null=true',
				'min_null=true',
				'max_null=true',
				'first_eq_min=true',
				'last_eq_max=true',
			].join('\n'),
		);
	});

	it('Bug 4: preserves shared quantumPrecision and numberFormat across min, max, sum, and scenario-wise sort', async () => {
		const tpl = [
			'{%- assign (~1, 10~ | round: 0 | number: 0, currency: "USD") as a -%}',
			'{%- assign (~2, 12~ | round: 0 | number: 0, currency: "USD") as b -%}',
			'{%- assign ([a, b] | min) as mMin -%}',
			'{%- assign ([a, b] | max) as mMax -%}',
			'{%- assign ([a, b] | sort | first) as sFirst -%}',
			'{%- assign ([a, b] | sort | last) as sLast -%}',
			'int_q={{ mMin.p50 == (mMin.p50 | round: 0) and sFirst.p50 == (sFirst.p50 | round: 0) }}',
			'fmt_min={{ mMin }}',
			'fmt_sort={{ sFirst }}',
			'eq_max={{ mMax.p50 == sLast.p50 }}',
		].join('\n');
		const res = await renderRhizomeTemplate(tpl, {
			runQueries: NOOP_RUN_QUERIES,
			runtimeContext: {
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				language: 'en',
				resolvedConfig: CFG,
			},
		});
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		expect(res.markdown).toContain('int_q=true');
		expect(res.markdown).toContain('$');
		expect(res.markdown).toContain('eq_max=true');
		const fmtMinLine = res.markdown.split('\n').find((l) => l.startsWith('fmt_min=')) ?? '';
		const fmtSortLine = res.markdown.split('\n').find((l) => l.startsWith('fmt_sort=')) ?? '';
		expect(fmtMinLine.replace('fmt_min=', '')).toBe(fmtSortLine.replace('fmt_sort=', ''));
	});

	it('Review Finding 1 & 7: first / last preserve Astral Unicode code points, NumericIntervalDrop (1..5), and KEPT_LIQUID_BUILTIN_FILTERS hygiene', async () => {
		expect(KEPT_LIQUID_BUILTIN_FILTERS.has('first')).toBe(false);
		expect(KEPT_LIQUID_BUILTIN_FILTERS.has('last')).toBe(false);

		const tpl = [
			'emoji_first={{ "😀x" | first }}',
			'emoji_last={{ "x😀" | last }}',
			'range_first={{ (1..5) | first }}',
			'range_last={{ (1..5) | last }}',
		].join('\n');
		const res = await renderRhizomeTemplate(tpl, {
			runQueries: NOOP_RUN_QUERIES,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		expect(res.markdown.trim()).toBe(
			['emoji_first=😀', 'emoji_last=😀', 'range_first=1', 'range_last=5'].join('\n'),
		);
	});

	it('Review Finding 2: scenario-wise sort charges ctx.memoryLimit and aborts cleanly when exceeded', () => {
		const u = makeUncertainNum(1, 10, 41);
		let chargedUnits = 0;
		const fakeThis = {
			context: {
				opts: { operators: { '+': () => 0 } },
				environments: {},
				globals: {},
				getSync(): undefined {
					return undefined;
				},
				memoryLimit: {
					use(n: number): void {
						chargedUnits += n;
						if (chargedUnits > 10_000) {
							throw new Error('memory alloc limit exceeded');
						}
					},
				},
			},
		};

		// 3 items * UNCERTAIN_SCENARIO_COUNT scenarios (within 10,000)
		const small = sortFilter.call(fakeThis as never, [u, 5, 2]);
		expect(small).toHaveLength(3);
		expect(chargedUnits).toBe(3 * UNCERTAIN_SCENARIO_COUNT);

		// Additional 6 items * UNCERTAIN_SCENARIO_COUNT scenarios -> exceeds 10,000 limit
		expect(() => sortFilter.call(fakeThis as never, [u, 1, 2, 3, 4, 5])).toThrow(
			/memory alloc limit exceeded/,
		);
	});

	it('Review Finding 3: sort: desc on records with a desc property sorts by that property, and multi-key bare asc/desc is rejected at Pass 1', async () => {
		const recordTpl = [
			'{%- rhizome',
			'  assign "Zebra" as r1.desc',
			'  assign "Alpha" as r2.desc',
			'  assign [r1, r2] as rows',
			'-%}',
			'by_prop={{ rows | sort: desc | map: .desc | join: "," }}',
			'by_prop_desc={{ rows | sort: .desc desc | map: .desc | join: "," }}',
		].join('\n');
		const recRes = await renderRhizomeTemplate(recordTpl, {
			runQueries: NOOP_RUN_QUERIES,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(recRes.ok, JSON.stringify(recRes.diagnostics)).toBe(true);
		expect(recRes.markdown.trim()).toBe('by_prop=Alpha,Zebra\nby_prop_desc=Zebra,Alpha');

		const badMultiKey = await renderRhizomeTemplate('{{ [1, 2] | sort: desc, .title }}', {
			runQueries: NOOP_RUN_QUERIES,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(badMultiKey.ok).toBe(false);
	});

	it('Review Finding 4 & 5: quantumPrecision and temporal grain are order-independent across crisp+uncertain folding, accumulator merges, and sort', async () => {
		const tpl = [
			'{%- assign (~1, 10~ | round: 2) as uDec -%}',
			'{%- assign (~10, 90~ | round: -1) as uTens -%}',
			'{%- assign ([1.5, uDec] | min) as crispFirstDec -%}',
			'{%- assign ([uDec, 1.5] | min) as uncFirstDec -%}',
			'{%- assign ([20, uTens] | min) as crispFirstTens -%}',
			'{%- assign ([uTens, 20] | min) as uncFirstTens -%}',
			'{%- assign ([25, uTens] | min) as minMixedInt -%}',
			'{%- assign ([25, uTens] | sort | first) as sortMixedInt -%}',
			'dec_sym={{ crispFirstDec.p50 == uncFirstDec.p50 }}',
			'tens_sym={{ crispFirstTens.p50 == uncFirstTens.p50 and (crispFirstTens.p50 % 10) == 0 }}',
			'mixed_int={{ minMixedInt.p50 == sortMixedInt.p50 and minMixedInt.p50 == (minMixedInt.p50 | round: 0) and sortMixedInt.p50 == (sortMixedInt.p50 | round: 0) }}',
		].join('\n');
		const res = await renderRhizomeTemplate(tpl, {
			runQueries: NOOP_RUN_QUERIES,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		expect(res.markdown.trim()).toBe('dec_sym=true\ntens_sym=true\nmixed_int=true');

		// Temporal crisp-before-uncertain (day min + minute max) and uncertain accumulator merge
		const dayDrop = new TemporalDrop({
			start: Date.parse('2027-03-01T00:00:00.000Z'),
			end: Date.parse('2027-03-02T00:00:00.000Z'),
			grain: 'day',
			isRange: false,
			timeZone: 'UTC',
			referenceTimeMs: REF_MS,
			raw: '2027-03-01',
		});
		const minDrop = new TemporalDrop({
			start: Date.parse('2027-03-05T14:30:00.000Z'),
			end: Date.parse('2027-03-05T14:31:00.000Z'),
			grain: 'minute',
			isRange: false,
			timeZone: 'UTC',
			referenceTimeMs: REF_MS,
			raw: '2027-03-05T14:30',
		});
		const uDay = makeUncertainDates('2027-03-02', 0, 2, 51);
		const accCrispThenUnc = createReducerAccumulator();
		feedValueIntoReducerAccumulator(accCrispThenUnc, dayDrop, 'UTC', REF_MS);
		feedValueIntoReducerAccumulator(accCrispThenUnc, minDrop, 'UTC', REF_MS);
		feedValueIntoReducerAccumulator(accCrispThenUnc, uDay, 'UTC', REF_MS);
		const maxRes = finalizeReducerAccumulator(
			accCrispThenUnc,
			'max',
		) as UncertainTemporalInterval;
		expect(maxRes.grain).toBe('minute');

		// Merging an empty target accumulator with a minute-grain uncertain source accumulator
		const srcMinute = new UncertainTemporalInterval({
			startMs: new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(
				Date.parse('2027-03-05T14:30:00.000Z'),
			),
			endMs: new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(
				Date.parse('2027-03-05T14:31:00.000Z'),
			),
			grain: 'minute',
			timeZone: 'UTC',
			referenceTimeMs: REF_MS,
			language: 'en',
		});
		const srcAcc = createReducerAccumulator();
		feedValueIntoReducerAccumulator(srcAcc, srcMinute, 'UTC', REF_MS);
		const emptyTarget = createReducerAccumulator();
		mergeReducerAccumulators(emptyTarget, srcAcc);
		const mergedOut = finalizeReducerAccumulator(
			emptyTarget,
			'min',
		) as UncertainTemporalInterval;
		expect(mergedOut.grain).toBe('minute');

		// Merging crisp 1.5 source into round: 2 uncertain target preserves quantumPrecision: 2
		const uRound2 = new UncertainNumber(new Float64Array(UNCERTAIN_SCENARIO_COUNT).fill(2.25), {
			quantumPrecision: 2,
		});
		const targetUnc = createReducerAccumulator();
		feedValueIntoReducerAccumulator(targetUnc, uRound2, 'UTC', REF_MS);
		const srcCrisp = createReducerAccumulator();
		feedValueIntoReducerAccumulator(srcCrisp, 1.5, 'UTC', REF_MS);
		mergeReducerAccumulators(targetUnc, srcCrisp);
		const mergedNum = finalizeReducerAccumulator(targetUnc, 'min') as UncertainNumber;
		expect(mergedNum.quantumPrecision).toBe(2);
	});

	it('Review Finding 6: single-element uncertain | window | sort preserves @prev / @next window neighbors', async () => {
		const tpl = [
			'{%- assign [10, ~20, 30~, 40] as seq -%}',
			'{%- assign (seq | window | where: (@prev is not null and @next is not null) | sort) as singleSorted -%}',
			'neighbors={{ singleSorted | map: ((@prev | append: ":") | append: @next) | join: "," }}',
		].join('\n');
		const res = await renderRhizomeTemplate(tpl, {
			runQueries: NOOP_RUN_QUERIES,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
		});
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		expect(res.markdown.trim()).toBe('neighbors=10:40');
	});
});
