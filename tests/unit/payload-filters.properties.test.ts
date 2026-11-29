import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	aggFilter,
	compareRhizomeValues,
	groupFilter,
	isVacuousSortOrGroupValue,
	listFilter,
	mergeValues,
	parseArgListFromString,
	percentFilter,
	pickFilter,
	pruneFilter,
	sentenceFilter,
	sortFilter,
	tableFilter,
	uriFilter,
} from '../../src/core/templates';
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
	it('Pure Immutability Invariant: pick, prune, merge, agg, and percent never mutate input objects or arrays', async () => {
		await assertProperty(
			'templates/payload-filters__immutability-invariant',
			fc.property(
				fc.array(recordArb, { minLength: 0, maxLength: 8 }),
				fc.array(safeKeyArb, { minLength: 1, maxLength: 4 }),
				(rows, keys) => {
					const snapshotBefore = JSON.stringify(rows);
					const parsedKeys = parseArgListFromString(keys.join(', '));

					pickFilter(rows, parsedKeys);
					pruneFilter(rows, parsedKeys);
					mergeValues(rows);
					if (rows.length > 0) {
						mergeValues(rows[0], rows);
						mergeValues(rows, rows[0]);
						mergeValues(rows, rows);
					}
					aggFilter(rows, parsedKeys);

					expect(JSON.stringify(rows)).toBe(snapshotBefore);
				},
			),
		);
	});

	it('Merge Algebraic & Vacuous Collision Invariant: (arr | merge) === ({} | merge: arr) and leading vacuous scalars never produce [null, ...]', async () => {
		await assertProperty(
			'templates/payload-filters__merge-fold-and-vacuous-collision',
			fc.property(fc.array(recordArb, { minLength: 0, maxLength: 10 }), (rows) => {
				const foldShorthand = mergeValues(rows);
				const foldExplicit = mergeValues({}, rows);
				expect(foldShorthand).toEqual(foldExplicit);

				const scalarOnlyRows = rows.map((r) => {
					const copy: Record<string, unknown> = {};
					for (const [k, v] of Object.entries(r)) {
						if (!Array.isArray(v)) {
							copy[k] = v;
						}
					}
					return copy;
				});
				const mergedScalars = mergeValues(scalarOnlyRows) as Record<string, unknown>;
				for (const val of Object.values(mergedScalars)) {
					if (Array.isArray(val)) {
						for (const item of val) {
							expect(item).not.toBeNull();
							expect(item).not.toBe('');
						}
					}
				}
			}),
		);
	});

	it('Aggregate Mathematical Invariant: valueCount, sum, average, min <= average <= max, and interval === [min, max] hold across arbitrary numeric/null/array rows', async () => {
		const numericOrNullOrArrayArb = fc.oneof(
			fc.constant(null),
			fc.constant(undefined),
			fc.constant(''),
			fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
			fc.array(
				fc.oneof(
					fc.constant(null),
					fc.constant(''),
					fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
				),
				{ minLength: 0, maxLength: 5 },
			),
		);
		const valArgs = parseArgListFromString('val');

		await assertProperty(
			'templates/payload-filters__aggregate-numeric-invariants',
			fc.property(
				fc.array(numericOrNullOrArrayArb, { minLength: 0, maxLength: 15 }),
				(rawValues) => {
					const rows = rawValues.map((v) => ({ val: v }));
					const agg = aggFilter(rows, valArgs);

					expect(agg).toHaveLength(rows.length);
					expect(agg.totalIndexCount).toBe(rows.length);

					const expectedValidNumbers: number[] = [];
					for (let i = 0; i < rows.length; i++) {
						const v = rawValues[i];
						const items = Array.isArray(v) ? v : [v];
						for (const item of items) {
							if (typeof item === 'number' && Number.isFinite(item)) {
								expectedValidNumbers.push(item === 0 ? 0 : item);
							}
						}

						const step = agg[i] as Record<string, unknown>;
						expect(step.indexCount).toBe(i + 1);
						expect(step.valueCount).toBe(expectedValidNumbers.length);

						if (expectedValidNumbers.length === 0) {
							expect(step.sum).toBeNull();
							expect(step.average).toBeNull();
							expect(step.min).toBeNull();
							expect(step.max).toBeNull();
							expect(step.interval).toBeNull();
						} else {
							const minVal = step.min as number;
							const maxVal = step.max as number;
							const avgVal = step.average as number;
							expect(minVal).toBeLessThanOrEqual(maxVal);
							expect(avgVal).toBeGreaterThanOrEqual(minVal - 1e-7);
							expect(avgVal).toBeLessThanOrEqual(maxVal + 1e-7);
							expect(step.interval).toEqual([minVal, maxVal]);
						}
					}

					if (rows.length > 0) {
						const lastStep = agg[rows.length - 1] as Record<string, unknown>;
						expect(agg.totalValueCount).toBe(lastStep.valueCount);
						expect(agg.totalSum).toBe(lastStep.sum);
						expect(agg.totalAverage).toBe(lastStep.average);
						expect(agg.totalMin).toBe(lastStep.min);
						expect(agg.totalMax).toBe(lastStep.max);
						expect(agg.totalInterval).toEqual(lastStep.interval);
					} else {
						expect(agg.totalValueCount).toBe(0);
						expect(agg.totalSum).toBeNull();
						expect(agg.totalAverage).toBeNull();
						expect(agg.totalMin).toBeNull();
						expect(agg.totalMax).toBeNull();
						expect(agg.totalInterval).toBeNull();
					}
				},
			),
		);
	});

	it('Multi-Selector Same-outputKey Equivalence Invariant: agg("a as v, b as v") matches agg("v") on [{ v: [a, b] }]', async () => {
		const scalarNumOrNullArb = fc.oneof(
			fc.constant(null),
			fc.constant(''),
			fc.integer({ min: -5000, max: 5000 }),
		);
		const splitArgs = parseArgListFromString('a as v, b as v');
		const combArgs = parseArgListFromString('v');

		await assertProperty(
			'templates/payload-filters__aggregate-same-outputkey-equivalence',
			fc.property(
				fc.array(fc.tuple(scalarNumOrNullArb, scalarNumOrNullArb), {
					minLength: 0,
					maxLength: 12,
				}),
				(pairs) => {
					const splitRows = pairs.map(([a, b]) => ({ a, b }));
					const combinedRows = pairs.map(([a, b]) => ({ v: [a, b] }));

					const aggSplit = aggFilter(splitRows, splitArgs);
					const aggCombined = aggFilter(combinedRows, combArgs);

					expect(aggSplit).toEqual(aggCombined);
					expect(aggSplit.v).toEqual(aggCombined.v);
					expect(aggSplit.totalValueCount).toBe(aggCombined.totalValueCount);
					expect(aggSplit.totalSum).toBe(aggCombined.totalSum);
					expect(aggSplit.totalAverage).toBe(aggCombined.totalAverage);
					expect(aggSplit.totalMin).toBe(aggCombined.totalMin);
					expect(aggSplit.totalMax).toBe(aggCombined.totalMax);
					expect(aggSplit.totalInterval).toEqual(aggCombined.totalInterval);
				},
			),
		);
	});

	it('Percent Safety Invariant: percent returns null iff either input is non-numeric or total is 0, and finite number otherwise', async () => {
		const numOrBadArb = fc.oneof(
			fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true }),
			fc.constant(0),
			fc.constant(null),
			fc.constant(''),
			fc.constant('not-a-number'),
		);

		await assertProperty(
			'templates/payload-filters__percentage-safety',
			fc.property(numOrBadArb, numOrBadArb, (val, total) => {
				const res = percentFilter(val, {
					positional: [total],
					named: new Map(),
					duplicateNamedKeys: [],
				});
				const validVal = typeof val === 'number' && Number.isFinite(val);
				const validTotal =
					typeof total === 'number' && Number.isFinite(total) && total !== 0;
				const finiteQuotient =
					validVal && validTotal && Number.isFinite((val / total) * 100);

				if (!finiteQuotient) {
					expect(res).toBeNull();
				} else {
					expect(typeof res).toBe('number');
					expect(Number.isFinite(res)).toBe(true);
				}
			}),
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

	it('URI Filter RFC 3986 & Markdown Link Safety Invariant: uri escapes spaces as %20, escapes ( and ) as %28/%29, and round-trips through mode: "decode"', async () => {
		const decodeArgs = {
			positional: [],
			named: new Map<string, unknown>([['mode', 'decode']]),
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
				const encoded = uriFilter(text, emptyArgs);
				expect(encoded.includes(' ')).toBe(false);
				expect(encoded.includes('(')).toBe(false);
				expect(encoded.includes(')')).toBe(false);
				const decoded = uriFilter(encoded, decodeArgs);
				expect(decoded).toBe(text);
			}),
		);
	});
});
