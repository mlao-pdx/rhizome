import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	avgFilter,
	compareRhizomeValues,
	cumulativeFilter,
	DurationDrop,
	flattenFilter,
	groupFilter,
	isGroupByBucket,
	isVacuousSortOrGroupValue,
	listFilter,
	maxFilter,
	minFilter,
	parseArgListFromString,
	pickFilter,
	sentenceFilter,
	sortFilter,
	sumFilter,
	tableFilter,
	TemporalDrop,
	uriFilter,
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
import { assertProperty } from '../support/assertProperty';

const RESERVED_WORDS = new Set([
	'__proto__',
	'prototype',
	'constructor',
	'as',
	'asc',
	'desc',
	'true',
	'false',
	'nil',
	'null',
	'empty',
	'blank',
	'not',
	'and',
	'or',
	'contains',
	'name',
	'items',
	'size',
	'groups',
	'file',
	'properties',
	'tags',
	'aliases',
	'cssclasses',
	'headings',
	'links',
	'embeds',
	'blocks',
	'tasks',
	'backlinks',
	'locations',
]);

const safeKeyArb = fc
	.stringMatching(/^[a-zA-Z_][a-zA-Z0-9_]{0,8}$/)
	.filter((k) => !RESERVED_WORDS.has(k.toLowerCase()));

const scalarValueArb = fc.oneof(
	fc.constant(null),
	fc.constant(''),
	fc.integer({ min: -1000, max: 1000 }),
	fc.string({ minLength: 1, maxLength: 10 }),
	fc.boolean(),
);

const cellValueArb = fc.oneof(
	scalarValueArb,
	fc.array(scalarValueArb, { minLength: 0, maxLength: 4 }),
);

const recordArb = fc.dictionary(safeKeyArb, cellValueArb, { maxKeys: 6 });

describe('Payload-Shaping & Aggregation Filter Property Invariants', () => {
	it('Pure Immutability Invariant: pick, group rollups, cumulative, flatten, and scalar reducers never mutate input objects or arrays', async () => {
		await assertProperty(
			'templates/payload-filters__immutability-invariant',
			fc.property(
				fc.array(recordArb, { minLength: 0, maxLength: 8 }),
				fc.array(safeKeyArb, { minLength: 1, maxLength: 4 }),
				(rows, keys) => {
					const snapshotBefore = JSON.stringify(rows);
					const uniqueKeys = [...new Set(keys)];
					const parsedKeys = parseArgListFromString(uniqueKeys.join(', '));

					pickFilter(rows, parsedKeys);
					flattenFilter(rows);
					const k0 = uniqueKeys[0]!;
					sumFilter(rows, parseArgListFromString(k0));
					avgFilter(rows, parseArgListFromString(k0));
					minFilter(rows, parseArgListFromString(k0));
					maxFilter(rows, parseArgListFromString(k0));
					groupFilter(rows, parseArgListFromString(`${k0}, sum: ${k0} as total_${k0}`));
					cumulativeFilter(rows, parseArgListFromString(`sum: ${k0} as run_${k0}`));

					expect(JSON.stringify(rows)).toBe(snapshotBefore);
				},
			),
		);
	});

	it('Cumulative & Scalar Reducer Equivalence Invariant: last row of cumulative matches whole-array sum/avg/min/max and min <= avg <= max across numeric/null/chaotic/array rows', async () => {
		const numericOrChaoticOrArrayArb = fc.oneof(
			fc.constant(null),
			fc.constant(undefined),
			fc.constant(''),
			fc.constant('TBD'),
			fc.constant('N/A'),
			fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
			fc.array(
				fc.oneof(
					fc.constant(null),
					fc.constant(''),
					fc.constant('outlier'),
					fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
				),
				{ minLength: 0, maxLength: 5 },
			),
		);
		const valArg = parseArgListFromString('val');
		const cumArgs = parseArgListFromString(
			'sum: val as s, avg: val as a, min: val as mn, max: val as mx, count: (val is present) as c',
		);

		await assertProperty(
			'templates/payload-filters__cumulative-and-reducer-numeric-invariants',
			fc.property(
				fc.array(numericOrChaoticOrArrayArb, { minLength: 0, maxLength: 15 }),
				(rawValues) => {
					const rows = rawValues.map((v) => ({ val: v }));
					const cum = cumulativeFilter(rows, cumArgs) as Array<Record<string, unknown>>;
					expect(cum).toHaveLength(rows.length);

					const wholeSum = sumFilter(rows, valArg);
					const wholeAvg = avgFilter(rows, valArg);
					const wholeMin = minFilter(rows, valArg);
					const wholeMax = maxFilter(rows, valArg);

					const seenNums: number[] = [];
					for (let i = 0; i < rows.length; i++) {
						const v = rawValues[i];
						const items = Array.isArray(v) ? v : [v];
						for (const item of items) {
							if (typeof item === 'number' && Number.isFinite(item)) {
								seenNums.push(item === 0 ? 0 : item);
							}
						}
						const step = cum[i]!;
						if (seenNums.length === 0) {
							expect(step.s).toBe(0);
							expect(step.a).toBeNull();
							expect(step.mn).toBeNull();
							expect(step.mx).toBeNull();
						} else {
							const minVal = step.mn as number;
							const maxVal = step.mx as number;
							const avgVal = step.a as number;
							expect(minVal).toBeLessThanOrEqual(maxVal);
							expect(avgVal).toBeGreaterThanOrEqual(minVal - 1e-7);
							expect(avgVal).toBeLessThanOrEqual(maxVal + 1e-7);
						}
					}

					if (rows.length > 0) {
						const last = cum[rows.length - 1]!;
						expect(last.s).toBe(wholeSum);
						expect(last.a).toBe(wholeAvg);
						expect(last.mn).toBe(wholeMin);
						expect(last.mx).toBe(wholeMax);
					} else {
						expect(wholeSum).toBe(0);
						expect(wholeAvg).toBeNull();
						expect(wholeMin).toBeNull();
						expect(wholeMax).toBeNull();
					}
				},
			),
		);
	});

	it('Hierarchical Group Rollup Conservation Invariant: parent bucket sum/count/min/max equal the associative fold of child buckets and match scalar reducers on bucket.items', async () => {
		const rowItemArb = fc.record({
			k1: fc.option(fc.constantFrom('Alpha', 'Beta'), { nil: null }),
			k2: fc.option(fc.constantFrom('Sub1', 'Sub2'), { nil: null }),
			n: fc.oneof(
				fc.constant(null),
				fc.constant(''),
				fc.constant('TBD'),
				fc.integer({ min: -500, max: 500 }),
				fc.array(fc.integer({ min: -100, max: 100 }), { minLength: 0, maxLength: 3 }),
			),
			flag: fc.boolean(),
		});

		const groupArgs = parseArgListFromString(
			'k1, k2, sum: n as sumN, avg: n as avgN, min: n as minN, max: n as maxN, count: flag as flagCount',
		);
		const nArg = parseArgListFromString('n');

		await assertProperty(
			'templates/payload-filters__group-hierarchical-rollup-conservation',
			fc.property(fc.array(rowItemArb, { minLength: 0, maxLength: 16 }), (rows) => {
				const buckets = groupFilter(rows, groupArgs);
				let totalSumAcrossRoots = 0;
				let totalFlagsAcrossRoots = 0;

				for (const b of buckets) {
					expect(isGroupByBucket(b)).toBe(true);
					expect(b.sumN).toBe(sumFilter(b.items, nArg));
					expect(b.avgN).toBe(avgFilter(b.items, nArg));
					expect(b.minN).toBe(minFilter(b.items, nArg));
					expect(b.maxN).toBe(maxFilter(b.items, nArg));

					const childGroups = b.groups ?? [];
					const sumChildren = childGroups.reduce(
						(acc, g) => acc + ((g.sumN as number) ?? 0),
						0,
					);
					const countChildren = childGroups.reduce(
						(acc, g) => acc + ((g.flagCount as number) ?? 0),
						0,
					);
					expect(b.sumN).toBe(sumChildren === 0 ? 0 : sumChildren);
					expect(b.flagCount).toBe(countChildren);

					totalSumAcrossRoots += b.sumN as number;
					totalFlagsAcrossRoots += b.flagCount as number;
				}

				expect(totalSumAcrossRoots === 0 ? 0 : totalSumAcrossRoots).toBe(
					sumFilter(rows, nArg),
				);
				expect(totalFlagsAcrossRoots).toBe(rows.filter((r) => r.flag).length);
			}),
		);
	});

	it('Flatten Depth & Null-Skipping Monotonicity Invariant: flatten(1) preserves depth-2 arrays, flatten(d+1) === flatten(1)(flatten(d)), and null/undefined are stripped', async () => {
		const nestedArb: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
			leaf: fc.oneof(
				fc.constant(null),
				fc.constant(undefined),
				fc.integer({ min: -50, max: 50 }),
				fc.string({ minLength: 0, maxLength: 6 }),
				fc.boolean(),
			),
			node: fc.oneof(
				{ maxDepth: 3 },
				tie('leaf'),
				fc.array(tie('node'), { minLength: 0, maxLength: 4 }),
			),
		})).node;

		const mkDepth = (d: number) => ({
			positional: [d],
			named: new Map<string, unknown>(),
			duplicateNamedKeys: [],
		});

		await assertProperty(
			'templates/payload-filters__flatten-depth-composition-invariant',
			fc.property(
				fc.array(nestedArb, { minLength: 0, maxLength: 8 }),
				fc.integer({ min: 1, max: 3 }),
				(arr, d) => {
					const flatD = flattenFilter(arr, mkDepth(d));
					const flatStep = flattenFilter(flatD, mkDepth(1));
					const flatDPlus1 = flattenFilter(arr, mkDepth(d + 1));

					expect(flatStep).toEqual(flatDPlus1);
					for (const el of flatD) {
						expect(el).not.toBeNull();
						expect(el).not.toBeUndefined();
					}
				},
			),
		);
	});

	it('Sort Total-Order & NULLS LAST Invariant: compareRhizomeValues is antisymmetric, transitive, and places vacuous values last in both asc and desc', async () => {
		const mixedValueArb = fc.oneof(
			fc.constant(null),
			fc.constant(undefined),
			fc.constant(''),
			fc.constant([]),
			fc.constant({}),
			fc.boolean(),
			fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
			fc.string({ minLength: 1, maxLength: 12 }),
			fc.constantFrom(
				'2026-01-01',
				'2026-01-01..2026-01-31',
				'Note 2',
				'Note 10',
				'Éclair',
				'eclair',
			),
			fc.array(scalarValueArb, { minLength: 1, maxLength: 3 }),
		);

		await assertProperty(
			'templates/payload-filters__sort-total-order-and-nulls-last',
			fc.property(
				mixedValueArb,
				mixedValueArb,
				mixedValueArb,
				fc.constantFrom<'asc' | 'desc'>('asc', 'desc'),
				fc.boolean(),
				(a, b, c, dir, exact) => {
					const opts = { exact, language: 'en' };
					const ab = compareRhizomeValues(a, b, dir, opts);
					const ba = compareRhizomeValues(b, a, dir, opts);
					const bc = compareRhizomeValues(b, c, dir, opts);
					const ac = compareRhizomeValues(a, c, dir, opts);

					expect(Math.sign(ab) + Math.sign(ba)).toBe(0);

					if (ab <= 0 && bc <= 0) {
						expect(ac).toBeLessThanOrEqual(0);
						if (ab < 0 || bc < 0) {
							expect(ac).toBeLessThan(0);
						}
					}

					const sortArgs = parseArgListFromString(
						exact ? `v ${dir}, exact: true` : `v ${dir}`,
					);
					const sorted = sortFilter([{ v: a }, { v: b }, { v: c }], sortArgs) as {
						v: unknown;
					}[];
					let seenVacuous = false;
					for (const row of sorted) {
						const vac = isVacuousSortOrGroupValue(row.v);
						if (seenVacuous) {
							expect(vac).toBe(true);
						}
						if (vac) {
							seenVacuous = true;
						}
					}
				},
			),
		);
	});

	it('Temporal Widening Subsumption Permutation Invariant: any permutation of covered days and covering range produces the same widened bucket name and preserves relative arrival order', async () => {
		const baseEntries = [
			{ id: 0, due: '2026-10-01' },
			{ id: 1, due: '2026-10-15' },
			{ id: 2, due: '2026-10-28' },
			{ id: 3, due: '2026-10-01..2026-10-31' },
		];
		const dueArgs = parseArgListFromString('due');

		await assertProperty(
			'templates/payload-filters__group-by-temporal-subsumption-permutation',
			fc.property(
				fc.shuffledSubarray(baseEntries, { minLength: 4, maxLength: 4 }),
				(perm) => {
					const groups = groupFilter(perm, dueArgs);
					expect(groups).toHaveLength(1);
					expect(String(groups[0]?.name)).toBe('2026-10-01..2026-10-31');
					expect(groups[0]?.size).toBe(4);
					expect(groups[0]?.items).toEqual(perm);
				},
			),
		);
	});

	it('Deep-Target Pick Immutability Invariant: pick with deep target paths never mutates nested input records', async () => {
		await assertProperty(
			'templates/payload-filters__deep-pick-immutability',
			fc.property(
				fc.array(recordArb, { minLength: 1, maxLength: 6 }),
				safeKeyArb,
				safeKeyArb,
				(rows, k1, k2) => {
					const nestedRows = rows.map((r) => ({ nested: r }));
					const snapshot = JSON.stringify(nestedRows);
					pickFilter(
						nestedRows,
						parseArgListFromString(`nested, nested.${k1} as nested.${k2}`),
					);
					expect(JSON.stringify(nestedRows)).toBe(snapshot);
				},
			),
		);
	});

	it('GFM Table Structural & Pipe-Escaping Invariant: tableFilter preserves column delimiter counts across all rows and escapes internal pipes/newlines', async () => {
		const trickyStringArb = fc.oneof(
			fc.string({ minLength: 0, maxLength: 16 }),
			fc.constantFrom(
				'[[Note|Alias]]',
				'a | b \\| c',
				'a \\\\| b \\\\\\| c',
				'line1\nline2\r\nline3',
				'2026-10-15',
				'{already}',
			),
		);
		const trickyKeyArb = fc
			.oneof(safeKeyArb, fc.constantFrom('Book Title', 'Col | Pipe', 'Line\nBreak', 'Rating'))
			.filter((k) => k !== '__proto__' && k !== 'prototype' && k !== 'constructor');

		const tableCellArb = fc.oneof(
			fc.constant(null),
			fc.constant(undefined),
			trickyStringArb,
			fc.integer({ min: -1000, max: 1000 }),
			fc.boolean(),
			fc.array(trickyStringArb, { minLength: 0, maxLength: 4 }),
			fc.dictionary(safeKeyArb, scalarValueArb, { maxKeys: 4 }),
		);
		const tableRowArb = fc.dictionary(trickyKeyArb, tableCellArb, { maxKeys: 5 });

		await assertProperty(
			'templates/payload-filters__table-gfm-structural-invariant',
			fc.property(
				fc.array(tableRowArb, { minLength: 0, maxLength: 8 }),
				fc.array(trickyKeyArb, { minLength: 0, maxLength: 2 }),
				(rows, rightCols) => {
					const snapshotBefore = JSON.stringify(rows);
					const alignArgs =
						rightCols.length > 0
							? parseArgListFromString(
									`right: [${rightCols.map((c) => JSON.stringify(c)).join(', ')}]`,
								)
							: undefined;
					const out = tableFilter(rows, alignArgs);
					expect(JSON.stringify(rows)).toBe(snapshotBefore);

					const discoveredCols = new Set<string>();
					for (const r of rows) {
						for (const k of Object.keys(r)) {
							discoveredCols.add(k);
						}
					}

					if (rows.length === 0 || discoveredCols.size === 0) {
						expect(out).toBe('');
						return;
					}

					expect(out.startsWith('\n| ')).toBe(true);
					expect(out.endsWith(' |\n')).toBe(true);
					const lines = out.slice(1, -1).split('\n');
					expect(lines).toHaveLength(rows.length + 2);

					const expectedUnescapedPipes = discoveredCols.size + 1;
					for (const line of lines) {
						expect(line.includes('\r')).toBe(false);
						expect(line.startsWith('| ')).toBe(true);
						expect(line.endsWith(' |')).toBe(true);
						const unescapedPipes =
							line.replace(/\\\\/g, '').replace(/\\\|/g, '').split('|').length - 1;
						expect(unescapedPipes).toBe(expectedUnescapedPipes);
					}
				},
			),
		);
	});

	it('Markdown List & Sentence Structural and Horizon Badge Invariant: listFilter and sentenceFilter never mutate inputs or leak FORBIDDEN_KEYS, emit valid bullet lines, and use (size+) iff depth horizon is hit', async () => {
		const singleLineScalarArb = fc.oneof(
			fc.constant(null),
			fc.constant(''),
			fc.integer({ min: -500, max: 500 }),
			fc.boolean(),
			fc.stringMatching(/^[a-zA-Z0-9 _-]{1,12}$/).filter((s) => !s.includes('__proto__')),
		);
		const nestedRowArb = fc.dictionary(safeKeyArb, singleLineScalarArb, {
			minKeys: 1,
			maxKeys: 4,
		});
		const markersExprArb = fc.constantFrom(
			'"-"',
			'"1."',
			'["-", "..."]',
			'["1.", "..."]',
			'["1.", "-"]',
			'["1.", "-", "..."]',
			'["-", "1.", "-"]',
		);

		await assertProperty(
			'templates/payload-filters__list-and-sentence-structural-invariant',
			fc.property(
				fc.array(nestedRowArb, { minLength: 0, maxLength: 8 }),
				markersExprArb,
				safeKeyArb,
				safeKeyArb,
				(rows, markersExpr, groupKey, pickKey) => {
					const snapshotBefore = JSON.stringify(rows);

					const sentenceOut = sentenceFilter(rows);
					const listOut = listFilter(
						rows,
						parseArgListFromString(`markers: ${markersExpr}`),
					);
					expect(typeof sentenceOut).toBe('string');
					expect(typeof listOut).toBe('string');
					expect(JSON.stringify(rows)).toBe(snapshotBefore);

					if (listOut.length > 0) {
						for (const line of listOut.split('\n')) {
							expect(line.includes('\r')).toBe(false);
							expect(line.includes('__proto__')).toBe(false);
							expect(/^(?: {2})*(?:- |\d+\. ).+/.test(line)).toBe(true);
						}
					}

					const rowsWithPickAndGroup = rows.map((r, idx) => ({
						...r,
						[groupKey]: idx % 2 === 0 ? 'GroupA' : 'GroupB',
						[pickKey]: `Item_${idx}`,
					}));
					const grouped = groupFilter(
						rowsWithPickAndGroup,
						parseArgListFromString(groupKey),
					);
					if (grouped.length > 0) {
						const truncatedList = listFilter(
							grouped,
							parseArgListFromString(`${pickKey}, markers: "1."`),
						);
						const firstTruncatedLine = truncatedList.split('\n')[0] ?? '';
						expect(firstTruncatedLine).toContain(`(${grouped[0]!.size}+)`);

						const fullList = listFilter(
							grouped,
							parseArgListFromString(`${pickKey}, markers: ["1.", "..."]`),
						);
						const firstFullLine = fullList.split('\n')[0] ?? '';
						expect(firstFullLine).toContain(`(${grouped[0]!.size})`);
						expect(firstFullLine).not.toContain(`(${grouped[0]!.size}+)`);
					}
				},
			),
		);
	});

	it('URI Filter RFC 3986 & Markdown Link Safety Invariant: uri escapes spaces as %20, escapes ( and ) as %28/%29 in both component and full modes, and round-trips through decodeURIComponent', async () => {
		const fullArgs = {
			positional: [],
			named: new Map<string, unknown>([['mode', 'full']]),
			duplicateNamedKeys: [],
		};
		const emptyArgs = {
			positional: [],
			named: new Map<string, unknown>(),
			duplicateNamedKeys: [],
		};

		await assertProperty(
			'templates/payload-filters__uri-rfc3986-markdown-roundtrip',
			fc.property(fc.string({ minLength: 0, maxLength: 40 }), (text) => {
				// Filter out lone UTF-16 surrogates where JS encodeURIComponent throws URIError
				let wellFormed = true;
				try {
					encodeURIComponent(text);
				} catch {
					wellFormed = false;
				}
				if (!wellFormed) return;

				const encoded = uriFilter(text, emptyArgs);
				expect(encoded.includes(' ')).toBe(false);
				expect(encoded.includes('(')).toBe(false);
				expect(encoded.includes(')')).toBe(false);
				expect(decodeURIComponent(encoded)).toBe(text);

				const fullEncoded = uriFilter(text, fullArgs);
				expect(fullEncoded.includes(' ')).toBe(false);
				expect(fullEncoded.includes('(')).toBe(false);
				expect(fullEncoded.includes(')')).toBe(false);
			}),
		);
	});

	it('Scenario-Wise Sort vs. Min/Max/Sum/Reverse & NULLS LAST Invariant: across crisp and uncertain numbers, durations, and dates, sort asc/desc first/last equal min/max, sum is conserved, reverse(sort asc) == sort desc, and vacuous slots sort last', async () => {
		const refMs = Date.parse('2027-03-01T00:00:00.000Z');
		const dayMs = 86_400_000;

		const numElemArb = fc.oneof(
			fc.integer({ min: -200, max: 200 }),
			fc
				.tuple(
					fc.integer({ min: -100, max: 100 }),
					fc.integer({ min: 1, max: 60 }),
					fc.integer({ min: 1, max: 50 }),
				)
				.map(([lo, span, ord]) => {
					const spec = new UncertainSpec({
						domain: 'number',
						arity: 2,
						min: null,
						low: lo,
						likely: null,
						high: lo + span,
						max: null,
					});
					const seed = hashUncertainSeedTuple({
						kind: 'local',
						ownerName: 'propNum',
						exprOrdinal: ord,
						hitCount: 0,
					});
					return new UncertainNumber(materializeSpecSamples(spec, seed));
				}),
		);

		const durElemArb = fc.oneof(
			fc.integer({ min: 0, max: 40 }).map(
				(d) =>
					new DurationDrop(
						{
							months: 0,
							days: d,
							ms: 0,
							grain: 'day',
							steps: [{ amount: d, unit: 'd' }],
							anchor: null,
						},
						'en',
					),
			),
			fc
				.tuple(
					fc.integer({ min: 0, max: 20 }),
					fc.integer({ min: 1, max: 20 }),
					fc.integer({ min: 1, max: 50 }),
				)
				.map(([lo, span, ord]) => {
					const spec = new UncertainSpec({
						domain: 'number',
						arity: 2,
						min: null,
						low: lo,
						likely: null,
						high: lo + span,
						max: null,
					});
					const seed = hashUncertainSeedTuple({
						kind: 'local',
						ownerName: 'propDur',
						exprOrdinal: ord,
						hitCount: 0,
					});
					const raw = materializeSpecSamples(spec, seed);
					const rounded = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						rounded[i] = Math.round(raw[i]!);
					}
					return new UncertainDuration(rounded, 'day', {
						displayGrain: 'day',
						language: 'en',
					});
				}),
		);

		const dateElemArb = fc.oneof(
			fc.integer({ min: 0, max: 40 }).map(
				(d) =>
					new TemporalDrop({
						start: refMs + d * dayMs,
						end: refMs + (d + 1) * dayMs,
						grain: 'day',
						isRange: false,
						timeZone: 'UTC',
						referenceTimeMs: refMs,
						raw: '2027-03-01',
					}),
			),
			fc
				.tuple(
					fc.integer({ min: 0, max: 20 }),
					fc.integer({ min: 1, max: 20 }),
					fc.integer({ min: 1, max: 50 }),
				)
				.map(([lo, span, ord]) => {
					const spec = new UncertainSpec({
						domain: 'number',
						arity: 2,
						min: null,
						low: lo,
						likely: null,
						high: lo + span,
						max: null,
					});
					const seed = hashUncertainSeedTuple({
						kind: 'local',
						ownerName: 'propDate',
						exprOrdinal: ord,
						hitCount: 0,
					});
					const raw = materializeSpecSamples(spec, seed);
					const startMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
					const endMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
					for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
						const d = Math.round(raw[i]!);
						startMs[i] = refMs + d * dayMs;
						endMs[i] = startMs[i]! + dayMs;
					}
					return new UncertainTemporalInterval({
						startMs,
						endMs,
						grain: 'day',
						timeZone: 'UTC',
						referenceTimeMs: refMs,
						language: 'en',
					});
				}),
		);

		const vacuousSlotArb = fc.constantFrom<unknown>(null, undefined, '');

		const readNumVector = (v: unknown): Float64Array => {
			if (v instanceof UncertainNumber) return v.samples;
			const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			out.fill(Number(v));
			return out;
		};
		const readDurVector = (v: unknown): Float64Array => {
			if (v instanceof UncertainDuration) return v.samples;
			const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			out.fill((v as DurationDrop).span.days);
			return out;
		};
		const readDateVector = (v: unknown): Float64Array => {
			if (v instanceof UncertainTemporalInterval) return v.startMs;
			const out = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
			out.fill((v as TemporalDrop).start);
			return out;
		};

		const expectSameVector = (actual: Float64Array, expected: Float64Array): void => {
			expect(actual.length).toBe(expected.length);
			for (let i = 0; i < actual.length; i++) {
				if (!Object.is(actual[i], expected[i])) {
					expect(actual[i]).toBe(expected[i]);
				}
			}
		};

		const ascArgs = parseArgListFromString('asc');
		const descArgs = parseArgListFromString('desc');

		await assertProperty(
			'templates/payload-filters__scenario-sort-min-max-nulls-last',
			fc.property(
				fc.array(
					fc.oneof(
						{ weight: 4, arbitrary: numElemArb },
						{ weight: 1, arbitrary: vacuousSlotArb },
					),
					{
						minLength: 1,
						maxLength: 6,
					},
				),
				fc.array(durElemArb, { minLength: 1, maxLength: 5 }),
				fc.array(dateElemArb, { minLength: 1, maxLength: 5 }),
				(numWithNulls, durArr, dateArr) => {
					const sortedNumAsc = sortFilter(numWithNulls, ascArgs);
					const sortedNumDesc = sortFilter(numWithNulls, descArgs);

					// NULLS LAST in both asc and desc
					const nonVacCount = numWithNulls.filter(
						(x) => !isVacuousSortOrGroupValue(x),
					).length;
					for (let k = 0; k < sortedNumAsc.length; k++) {
						expect(isVacuousSortOrGroupValue(sortedNumAsc[k])).toBe(k >= nonVacCount);
						expect(isVacuousSortOrGroupValue(sortedNumDesc[k])).toBe(k >= nonVacCount);
					}

					if (nonVacCount > 0) {
						const expMin = readNumVector(minFilter(numWithNulls));
						const expMax = readNumVector(maxFilter(numWithNulls));
						const expSum = readNumVector(sumFilter(numWithNulls));

						expectSameVector(readNumVector(sortedNumAsc[0]), expMin);
						expectSameVector(readNumVector(sortedNumAsc[nonVacCount - 1]), expMax);
						expectSameVector(readNumVector(sortedNumDesc[0]), expMax);
						expectSameVector(readNumVector(sortedNumDesc[nonVacCount - 1]), expMin);

						// Reverse symmetry across non-vacuous prefix
						const ascNonVac = sortedNumAsc.slice(0, nonVacCount);
						const descNonVac = sortedNumDesc.slice(0, nonVacCount);
						const revAsc = [...ascNonVac].reverse();
						for (let r = 0; r < nonVacCount; r++) {
							expectSameVector(
								readNumVector(revAsc[r]),
								readNumVector(descNonVac[r]),
							);
						}

						// Sum conservation
						const sortedSum = readNumVector(sumFilter(sortedNumAsc));
						let maxDiff = 0;
						for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
							const diff = Math.abs(sortedSum[i]! - expSum[i]!);
							if (diff > maxDiff) maxDiff = diff;
						}
						expect(maxDiff).toBeLessThan(5e-10);
					}

					// Duration parity
					const sDurAsc = sortFilter(durArr, ascArgs);
					const sDurDesc = sortFilter(durArr, descArgs);
					expectSameVector(readDurVector(sDurAsc[0]), readDurVector(minFilter(durArr)));
					expectSameVector(
						readDurVector(sDurAsc[durArr.length - 1]),
						readDurVector(maxFilter(durArr)),
					);
					expectSameVector(readDurVector(sDurDesc[0]), readDurVector(maxFilter(durArr)));
					expectSameVector(
						readDurVector(sDurDesc[durArr.length - 1]),
						readDurVector(minFilter(durArr)),
					);

					// Date parity
					const sDateAsc = sortFilter(dateArr, ascArgs);
					const sDateDesc = sortFilter(dateArr, descArgs);
					expectSameVector(
						readDateVector(sDateAsc[0]),
						readDateVector(minFilter(dateArr)),
					);
					expectSameVector(
						readDateVector(sDateAsc[dateArr.length - 1]),
						readDateVector(maxFilter(dateArr)),
					);
					expectSameVector(
						readDateVector(sDateDesc[0]),
						readDateVector(maxFilter(dateArr)),
					);
					expectSameVector(
						readDateVector(sDateDesc[dateArr.length - 1]),
						readDateVector(minFilter(dateArr)),
					);
				},
			),
		);
	});
});
