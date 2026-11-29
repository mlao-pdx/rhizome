import { describe, expect, it, vi } from 'vitest';
import {
	aggFilter,
	createQueryTagEnvironment,
	createRhizomeLiquidInstance,
	findFilter,
	groupFilter,
	hasFilter,
	mapFilter,
	mergeValues,
	parseArgListFromString,
	percentFilter,
	pickFilter,
	pruneFilter,
	rejectFilter,
	renderRhizomeTemplate,
	sortFilter,
	sumFilter,
	TemporalDrop,
	uniqueFilter,
	whereFilter,
} from '../../src/core/templates';

function evalPos(...vals: unknown[]) {
	return {
		positional: vals,
		named: new Map<string, unknown>(),
		duplicateNamedKeys: [],
	};
}

describe('Payload-Shaping, Aggregation, Text/URI, and Math Filters', () => {
	describe('pick filter', () => {
		it('picks root and deep-dotted paths from a single object and from an array of objects', () => {
			const propsA = Object.create(null) as Record<string, unknown>;
			propsA.status = 'open';
			propsA.Owner = 'Alice';
			propsA.owner = 'Bob';

			const propsB = Object.create(null) as Record<string, unknown>;
			propsB.status = 'done';

			const matchA = {
				file: { path: 'Projects/Alpha.md', basename: 'Alpha', size: 120 },
				tags: ['project', 'active'],
				properties: propsA,
			};
			const matchB = {
				file: { path: 'Projects/Beta.md', basename: 'Beta', size: 240 },
				tags: [],
				properties: propsB,
			};

			const singlePicked = pickFilter(
				matchA,
				parseArgListFromString(
					'file.basename, properties.status as state, properties.Owner, properties.owner, properties.missing',
				),
			);
			expect(singlePicked).toEqual({
				basename: 'Alpha',
				state: 'open',
				Owner: 'Alice',
				owner: 'Bob',
				missing: null,
			});

			const arrayPicked = pickFilter(
				[matchA, matchB],
				parseArgListFromString('file.basename as title, properties.status'),
			);
			expect(arrayPicked).toEqual([
				{ title: 'Alpha', status: 'open' },
				{ title: 'Beta', status: 'done' },
			]);
		});

		it('resolves same-leaf collisions without "as" via the shared vacuous-aware Collision Resolution Rule', () => {
			const row1 = {
				file: { name: null },
				properties: { name: 'Alpha' },
				extra: { name: '' },
				tail: { name: 'Beta' },
			};
			expect(
				pickFilter(
					row1,
					parseArgListFromString('file.name, properties.name, extra.name, tail.name'),
				),
			).toEqual({
				name: ['Alpha', 'Beta'],
			});

			const rowAllVacuous = {
				a: { key: null },
				b: { key: undefined },
				c: { key: '' },
			};
			expect(
				pickFilter(rowAllVacuous, parseArgListFromString('a.key, b.key, c.key')),
			).toEqual({
				key: null,
			});

			const rowWithInternalNullArray = {
				a: { items: [null, 'x', ''] },
				b: { items: 'y' },
			};
			expect(
				pickFilter(rowWithInternalNullArray, parseArgListFromString('a.items, b.items')),
			).toEqual({
				items: [null, 'x', '', 'y'],
			});
		});

		it('rejects FORBIDDEN_KEYS in path segments or aliases and never mutates input', () => {
			const input = Object.freeze({
				file: Object.freeze({ basename: 'Note' }),
			});
			expect(() => parseArgListFromString('file.basename as __proto__')).toThrow(/Unsafe/i);

			const out = pickFilter(
				input,
				parseArgListFromString(
					'__proto__.polluted, file.constructor, file.basename as safe',
				),
			) as Record<string, unknown>;

			expect(out).toEqual({ safe: 'Note' });
			expect(Object.prototype.hasOwnProperty.call(out, '__proto__')).toBe(false);
		});
	});

	describe('prune filter', () => {
		it('non-destructively removes root and deep-dotted paths from objects and arrays while preserving siblings and case-sensitivity', () => {
			const origProps = {
				Owner: 'Alice',
				owner: 'Bob',
				secret: 'xyz',
			};
			const origFile = {
				path: 'Notes/A.md',
				basename: 'A',
				size: 512,
			};
			const doc = {
				file: origFile,
				tags: ['a'],
				tagLocations: [{ tag: 'a', line: 1 }],
				properties: origProps,
			};

			const pruned = pruneFilter(
				doc,
				parseArgListFromString(
					'tagLocations, file.size, properties.Owner, properties.nonexistent.deep',
				),
			) as Record<string, unknown>;

			expect(pruned).toEqual({
				file: { path: 'Notes/A.md', basename: 'A' },
				tags: ['a'],
				properties: { owner: 'Bob', secret: 'xyz' },
			});
			expect(origFile.size).toBe(512);
			expect(origProps.Owner).toBe('Alice');
			expect(doc.tagLocations).toHaveLength(1);

			const arrPruned = pruneFilter(
				[doc],
				parseArgListFromString('tagLocations, properties.secret'),
			);
			expect(arrPruned).toEqual([
				{
					file: { path: 'Notes/A.md', basename: 'A', size: 512 },
					tags: ['a'],
					properties: { Owner: 'Alice', owner: 'Bob' },
				},
			]);
		});
	});

	describe('merge filter', () => {
		it('handles all 5 shape combinations with lhs dictating the output shape and vacuous-aware collision resolution', () => {
			expect(
				mergeValues(
					{ a: null, b: 'first', c: [null, 'x'] },
					{ a: 'filled', b: 'second', c: '', d: 42 },
				),
			).toEqual({
				a: 'filled',
				b: ['first', 'second'],
				c: [null, 'x'],
				d: 42,
			});

			expect(mergeValues({}, [{ k1: 'v1' }, { k1: 'v2', k2: 'v2' }])).toEqual({
				k1: ['v1', 'v2'],
				k2: 'v2',
			});

			expect(
				mergeValues([
					{ k1: '', k2: 'init' },
					{ k1: 'v1', k2: null },
					{ k1: 'v2', k2: 'final' },
				]),
			).toEqual({
				k1: ['v1', 'v2'],
				k2: ['init', 'final'],
			});

			expect(
				mergeValues([{ id: 1 }, { id: 2, source: 'local' }], { source: 'vault' }),
			).toEqual([
				{ id: 1, source: 'vault' },
				{ id: 2, source: ['local', 'vault'] },
			]);

			expect(
				mergeValues(
					[{ id: 1, tag: 'a' }, { id: 2, tag: 'b' }, { id: 3 }],
					[{ score: 10, tag: 'x' }, { score: 20 }],
				),
			).toEqual([
				{ id: 1, tag: ['a', 'x'], score: 10 },
				{ id: 2, tag: 'b', score: 20 },
				{ id: 3 },
			]);
		});
	});

	describe('agg filter (camelCase metrics)', () => {
		it('computes single-pass cumulative and total* camelCase metrics with SQL NULL semantics and single-attribute shorthand', () => {
			const rows = [
				{ properties: { amount: 10 } },
				{ properties: { amount: null } },
				{ properties: { amount: '' } },
				{ properties: { amount: 20 } },
			];

			const agg = aggFilter(rows, parseArgListFromString('properties.amount'));
			expect(agg).toHaveLength(4);

			expect(agg.totalIndexCount).toBe(4);
			expect(agg.totalValueCount).toBe(2);
			expect(agg.totalSum).toBe(30);
			expect(agg.totalAverage).toBe(15);
			expect(agg.totalMin).toBe(10);
			expect(agg.totalMax).toBe(20);
			expect(agg.totalInterval).toEqual([10, 20]);
			expect(agg.amount).toEqual({
				totalIndexCount: 4,
				totalValueCount: 2,
				totalSum: 30,
				totalAverage: 15,
				totalMin: 10,
				totalMax: 20,
				totalInterval: [10, 20],
			});

			const step0 = agg[0] as Record<string, unknown>;
			expect(step0.indexCount).toBe(1);
			expect(step0.valueCount).toBe(1);
			expect(step0.sum).toBe(10);
			expect(step0.average).toBe(10);
			expect(step0.interval).toEqual([10, 10]);
			expect(step0.totalSum).toBe(30);

			const step1 = agg[1] as Record<string, unknown>;
			expect(step1.indexCount).toBe(2);
			expect(step1.valueCount).toBe(1);
			expect(step1.sum).toBe(10);
			expect(step1.average).toBe(10);

			const step3 = agg[3] as Record<string, unknown>;
			expect(step3.indexCount).toBe(4);
			expect(step3.valueCount).toBe(2);
			expect(step3.sum).toBe(30);
			expect(step3.average).toBe(15);
			expect(step3.interval).toEqual([10, 20]);
		});

		it('unrolls array values within a single row so valueCount and average remain mathematically sound', () => {
			const rows = [{ scores: [10, 20, null, ''] }, { scores: 30 }];

			const agg = aggFilter(rows, parseArgListFromString('scores'));
			const step0 = agg[0] as Record<string, unknown>;
			expect(step0.indexCount).toBe(1);
			expect(step0.valueCount).toBe(2);
			expect(step0.sum).toBe(30);
			expect(step0.average).toBe(15);
			expect(step0.min).toBe(10);
			expect(step0.max).toBe(20);
			expect(step0.interval).toEqual([10, 20]);

			expect(agg.totalIndexCount).toBe(2);
			expect(agg.totalValueCount).toBe(3);
			expect(agg.totalSum).toBe(60);
			expect(agg.totalAverage).toBe(20);
			expect(agg.totalMin).toBe(10);
			expect(agg.totalMax).toBe(30);
			expect(agg.totalInterval).toEqual([10, 30]);
		});

		it('aggregates multiple attributes in a single pass, including temporal intervals and all-null attributes', () => {
			const rows = [
				{
					properties: {
						amount: 50,
						due: '2026-03-10',
						emptyAttr: null,
					},
				},
				{
					properties: {
						amount: 150,
						due: '2026-03-01..2026-03-05',
						emptyAttr: '',
					},
				},
			];

			const agg = aggFilter(
				rows,
				parseArgListFromString(
					'properties.amount, properties.due as dueDate, properties.emptyAttr as missing',
				),
			);

			const amountTotals = agg.amount as Record<string, unknown>;
			expect(amountTotals.totalSum).toBe(200);
			expect(amountTotals.totalAverage).toBe(100);
			expect(amountTotals.totalInterval).toEqual([50, 150]);

			const dueTotals = agg.dueDate as Record<string, unknown>;
			expect(dueTotals.totalValueCount).toBe(2);
			expect(dueTotals.totalSum).toBeNull();
			expect(dueTotals.totalAverage).toBeNull();
			expect(dueTotals.totalMin).toBeInstanceOf(TemporalDrop);
			expect(String(dueTotals.totalMin)).toBe('2026-03-01..2026-03-05');
			expect(String(dueTotals.totalMax)).toBe('2026-03-10');
			expect(dueTotals.totalInterval).toBeInstanceOf(TemporalDrop);
			expect(String(dueTotals.totalInterval)).toBe('2026-03-01..2026-03-10');

			const missingTotals = agg.missing as Record<string, unknown>;
			expect(missingTotals).toEqual({
				totalIndexCount: 2,
				totalValueCount: 0,
				totalSum: null,
				totalAverage: null,
				totalMin: null,
				totalMax: null,
				totalInterval: null,
			});
		});

		it('folds multiple selectors targeting the same outputKey into a single accumulator and caches unchanged intervals', () => {
			const rows = [
				{ a: { amount: 10 }, b: { amount: [20, null] } },
				{ a: { amount: null }, b: { amount: 30 } },
			];

			const agg = aggFilter(rows, parseArgListFromString('a.amount, b.amount'));
			expect(agg).toHaveLength(2);
			expect(agg.totalIndexCount).toBe(2);
			expect(agg.totalValueCount).toBe(3);
			expect(agg.totalSum).toBe(60);
			expect(agg.totalAverage).toBe(20);
			expect(agg.totalInterval).toEqual([10, 30]);

			const cacheRows = [
				{ amount: 10, due: '2026-03-01..2026-03-10' },
				{ amount: 50, due: '2026-03-20' },
				{ amount: 25, due: '2026-03-05' },
				{ amount: null, due: null },
			];
			const aggCache = aggFilter(cacheRows, parseArgListFromString('amount, due'));
			const step1 = aggCache[1] as {
				amount: { interval: unknown };
				due: { interval: unknown };
			};
			const step2 = aggCache[2] as {
				amount: { interval: unknown };
				due: { interval: unknown };
			};
			const step3 = aggCache[3] as {
				amount: { interval: unknown };
				due: { interval: unknown };
			};
			expect(step1.amount.interval).toBe(step2.amount.interval);
			expect(step2.amount.interval).toBe(step3.amount.interval);
			expect(step1.due.interval).toBe(step2.due.interval);
			expect(step2.due.interval).toBe(step3.due.interval);
		});
	});

	describe('percent filter', () => {
		it('computes (value / total) * 100 and returns null on zero total or vacuous/non-numeric inputs', () => {
			expect(percentFilter(25, evalPos(200))).toBe(12.5);
			expect(percentFilter('50', evalPos('200'))).toBe(25);
			expect(percentFilter(0, evalPos(100))).toBe(0);
			expect(percentFilter(-0, evalPos(100))).toBe(0);
			expect(percentFilter(10, evalPos(0))).toBeNull();
			expect(percentFilter(null, evalPos(100))).toBeNull();
			expect(percentFilter(10, evalPos(null))).toBeNull();
			expect(percentFilter('', evalPos(100))).toBeNull();
			expect(percentFilter('abc', evalPos(100))).toBeNull();
		});
	});

	describe('End-to-end Liquid pipeline integration & single-word filter library', () => {
		it('chains pick, prune, merge, agg, percent, and round in a Rhizome template', async () => {
			const runQueries = vi.fn(async () => ({
				orders: [
					{
						file: { basename: 'Order 1', size: 100 },
						tagLocations: [{ tag: 'order', line: 1 }],
						properties: { amount: 25, due: '2026-04-02' },
					},
					{
						file: { basename: 'Order 2', size: 200 },
						tagLocations: [{ tag: 'order', line: 1 }],
						properties: { amount: null, due: '2026-04-05' },
					},
					{
						file: { basename: 'Order 3', size: 300 },
						tagLocations: [{ tag: 'order', line: 1 }],
						properties: { amount: 75, due: '2026-04-01' },
					},
				],
			}));
			const template = [
				'{%- query orders -%}tag:order{%- endquery -%}',
				'{%- assign shaped = @query.orders | prune: tagLocations | pick: file.basename as title, properties.amount, properties.due -%}',
				'{%- assign stats = shaped | agg: amount as amountAgg, due as dueAgg -%}',
				'{%- assign enriched = shaped | merge: stats -%}',
				'{%- assign directStats = @query.orders | agg: properties.amount -%}',
				'{%- assign directEnriched = @query.orders | merge: directStats -%}',
				'TotalSum={{ stats.amountAgg.totalSum }}',
				'TotalAvg={{ stats.amountAgg.totalAverage }}',
				'TotalValCount={{ stats.amountAgg.totalValueCount }}/{{ stats.totalIndexCount }}',
				'Span={{ stats.dueAgg.totalInterval }}',
				'DirectLastCum={{ directEnriched[2].amount.sum }}',
				'{%- for row in enriched %}',
				'Row {{ row.indexCount }} ({{ row.title }}): cum={{ row.amountAgg.sum | default: "N/A" }} share={{ row.amountAgg.sum | percent: row.amountAgg.totalSum | round: 1 | default: "N/A" }}%',
				'{%- endfor %}',
				'RoundTen={{ 34 | percent: 100 | round: -1 }}',
			].join('\n');

			const res = await renderRhizomeTemplate(template, {
				runQueries,
				runtimeContext: {
					timeZone: 'UTC',
					referenceTimeMs: Date.UTC(2026, 3, 1, 0, 0, 0),
				},
			});

			expect(res.ok).toBe(true);
			expect(res.diagnostics).toEqual([]);
			expect(res.markdown).toContain('TotalSum=100');
			expect(res.markdown).toContain('TotalAvg=50');
			expect(res.markdown).toContain('TotalValCount=2/3');
			expect(res.markdown).toContain('Span=2026-04-01..2026-04-05');
			expect(res.markdown).toContain('DirectLastCum=100');
			expect(res.markdown).toContain('Row 1 (Order 1): cum=25 share=25%');
			expect(res.markdown).toContain('Row 2 (Order 2): cum=25 share=25%');
			expect(res.markdown).toContain('Row 3 (Order 3): cum=100 share=100%');
			expect(res.markdown).toContain('RoundTen=30');
		});

		it('supports pick & agg with parenthesized filter/arithmetic pipelines and deep target paths without mutating frozen inputs', () => {
			const frozenDoc = Object.freeze({
				file: Object.freeze({
					path: 'Projects/Alpha.md',
					basename: 'Alpha',
					stat: Object.freeze({ size: 2048 }),
				}),
				properties: Object.freeze({
					status: 'in_progress',
				}),
			});

			const picked = pickFilter(
				frozenDoc,
				parseArgListFromString(
					"(file.path | prepend: '[[' | append: '|' | append: file.basename | append: ']]') as link.wiki, (file.stat.size / 1024) as meta.size.kb, file, (properties.status | upper) as file.statusUpper",
				),
			) as Record<string, unknown>;

			expect(picked).toEqual({
				link: { wiki: '[[Projects/Alpha.md|Alpha]]' },
				meta: { size: { kb: 2 } },
				file: {
					path: 'Projects/Alpha.md',
					basename: 'Alpha',
					stat: { size: 2048 },
					statusUpper: 'IN_PROGRESS',
				},
			});
			expect('statusUpper' in frozenDoc.file).toBe(false);

			const agg = aggFilter(
				[{ file: { stat: { size: 1024 } } }, { file: { stat: { size: 3072 } } }],
				parseArgListFromString('(file.stat.size / 1024) as kb'),
			);
			expect(agg.totalSum).toBe(4);
			expect(agg.totalAverage).toBe(2);
		});

		it('sorts via sort (natural default + exact: true) with deep paths, compound keys, bracket keys, NULLS LAST, and Intl.Collator folding', async () => {
			const items = [
				{
					id: 'null-row',
					properties: { status: null, '+1': 99 },
					file: { basename: 'Note 100' },
				},
				{
					id: 'empty-row',
					properties: { status: '', '+1': 50 },
					file: { basename: 'Note 50' },
				},
				{
					id: 'b-high',
					properties: { status: 'open', '+1': 20 },
					file: { basename: 'Note 10' },
				},
				{
					id: 'a-low',
					properties: { status: 'open', '+1': 5 },
					file: { basename: 'Note 2' },
				},
				{
					id: 'c-done',
					properties: { status: 'done', '+1': 1 },
					file: { basename: 'Note 1' },
				},
			];

			const sortedAsc = sortFilter(
				items,
				parseArgListFromString('properties.status asc, properties["+1"] desc'),
			) as typeof items;
			expect(sortedAsc.map((x) => x.id)).toEqual([
				'c-done',
				'b-high',
				'a-low',
				'null-row',
				'empty-row',
			]);

			const sortedDesc = sortFilter(
				items,
				parseArgListFromString('properties.status desc, file.basename asc'),
			) as typeof items;
			expect(sortedDesc.map((x) => x.id)).toEqual([
				'a-low',
				'b-high',
				'c-done',
				'empty-row',
				'null-row',
			]);

			// Exact code-point order (`exact: true`) places "Note 10" before "Note 2"
			const exactNotes = sortFilter(
				items,
				parseArgListFromString('file.basename asc, exact: true'),
			) as typeof items;
			expect(exactNotes.map((x) => x.file.basename)).toEqual([
				'Note 1',
				'Note 10',
				'Note 100',
				'Note 2',
				'Note 50',
			]);

			// Default natural order places "Note 2" before "Note 10"
			const naturalNotes = sortFilter(
				items,
				parseArgListFromString('file.basename asc'),
			) as typeof items;
			expect(naturalNotes.map((x) => x.file.basename)).toEqual([
				'Note 1',
				'Note 2',
				'Note 10',
				'Note 50',
				'Note 100',
			]);

			const tplRes = await renderRhizomeTemplate(
				'{%- query words -%}tag:word{%- endquery -%}{% assign language = "invalid-shadow" %}{{ @query.words | map: w | sort | join: "," }}',
				{
					runQueries: async () => ({
						words: [{ w: 'Note 10' }, { w: 'Note 2' }, { w: 'Éclair' }],
					}),
					runtimeContext: { language: 'en' },
				},
			);
			expect(tplRes.ok).toBe(true);
			expect(tplRes.markdown).toBe('Éclair,Note 2,Note 10');
		});

		it('groups hierarchically via group with grain-partitioned temporal widening subsumption and null bucket last', async () => {
			const docs = [
				{ properties: { folder: 'Work', status: 'open' }, title: 'W1' },
				{ properties: { folder: null, status: 'open' }, title: 'Unfiled' },
				{ properties: { folder: 'Work', status: 'done' }, title: 'W2' },
				{ properties: { folder: 'Work', status: 'open' }, title: 'W3' },
			];

			const nestedGroups = groupFilter(
				docs,
				parseArgListFromString('properties.folder, properties.status'),
			);
			expect(nestedGroups).toHaveLength(2);
			expect(nestedGroups[0]?.name).toBe('Work');
			expect(nestedGroups[0]?.size).toBe(3);
			expect(nestedGroups[1]?.name).toBeNull();
			expect(nestedGroups[1]?.size).toBe(1);

			const res = await renderRhizomeTemplate(
				[
					'{%- query events -%}tag:event{%- endquery -%}',
					'{%- assign grouped = @query.events | group: properties.at -%}',
					'GroupCount={{ grouped.size }}|GroupIds={{ grouped[0].items | map: id | join: "," }}|UniqCount={{ @query.events | unique: properties.at | size }}',
				].join('\n'),
				{
					runQueries: async () => ({
						events: [
							{ id: 'ny-naive', properties: { at: '2026-10-15T08:00' } },
							{ id: 'berlin-offset', properties: { at: '2026-10-15T14:00+02:00' } },
							{ id: 'utc-z', properties: { at: '2026-10-15T12:00Z' } },
						],
					}),
					runtimeContext: {
						timeZone: 'America/New_York',
						referenceTimeMs: Date.UTC(2026, 9, 15, 12, 0, 0),
					},
				},
			);

			expect(res.ok).toBe(true);
			expect(res.markdown).toBe(
				'GroupCount=1|GroupIds=ny-naive,berlin-offset,utc-z|UniqCount=1',
			);
		});

		it('evaluates where, reject, find (with index: true), has, map, unique, sum, and @item self-references', () => {
			const notes = [
				{
					file: { basename: 'Alpha', size: 100 },
					tags: ['project', 'active'],
					properties: { status: 'Open', due: '2026-10-15' },
				},
				{
					file: { basename: 'Beta', size: 300 },
					tags: ['archive'],
					properties: { status: 'Done', due: '2026-11-05' },
				},
				{
					file: { basename: 'Gamma', size: 200 },
					tags: [],
					properties: { status: 'open', due: null },
				},
			];

			expect(
				whereFilter(
					notes,
					parseArgListFromString('(properties.status | lower), "open"'),
				).map((n: unknown) => (n as { file: { basename: string } }).file.basename),
			).toEqual(['Alpha', 'Gamma']);

			expect(
				whereFilter(notes, parseArgListFromString('(file.size >= 200)')).map(
					(n: unknown) => (n as { file: { basename: string } }).file.basename,
				),
			).toEqual(['Beta', 'Gamma']);

			expect(whereFilter(notes, parseArgListFromString('tags, "active"'))).toHaveLength(1);
			expect(whereFilter(notes, parseArgListFromString('tags'))).toHaveLength(2);
			expect(whereFilter(notes, parseArgListFromString('properties.due, nil'))).toHaveLength(
				1,
			);

			expect(
				rejectFilter(
					notes,
					parseArgListFromString('(properties.status | lower), "open"'),
				).map((n: unknown) => (n as { file: { basename: string } }).file.basename),
			).toEqual(['Beta']);

			expect(
				(
					findFilter(notes, parseArgListFromString('(file.size / 100), 3')) as {
						file: { basename: string };
					}
				)?.file.basename,
			).toBe('Beta');
			expect(
				findFilter(notes, parseArgListFromString('(file.size / 100), 3, index: true')),
			).toBe(1);
			expect(
				hasFilter(notes, parseArgListFromString('(file.basename | lower), "gamma"')),
			).toBe(true);
			expect(
				hasFilter(notes, parseArgListFromString('(file.basename | lower), "delta"')),
			).toBe(false);

			expect(mapFilter(notes, parseArgListFromString('(file.basename | upper)'))).toEqual([
				'ALPHA',
				'BETA',
				'GAMMA',
			]);
			expect(
				uniqueFilter(notes, parseArgListFromString('(properties.status | lower)')).map(
					(n: unknown) => (n as { file: { basename: string } }).file.basename,
				),
			).toEqual(['Alpha', 'Beta']);
			expect(sumFilter(notes, parseArgListFromString('(file.size / 100)'))).toBe(6);
			expect(mapFilter(['Alpha', 'Beta'], parseArgListFromString('(@item | lower)'))).toEqual(
				['alpha', 'beta'],
			);
			expect(
				sortFilter(
					['b_item', 'a_item'],
					parseArgListFromString('(@item | slice: 0, 1 | upper) desc'),
				),
			).toEqual(['b_item', 'a_item']);
		});

		it('evaluates consolidated text, URI, and math filters and purges all retired filters', async () => {
			const res = await renderRhizomeTemplate(
				[
					'case={{ "HeLLo" | lower }}/{{ "HeLLo" | upper }}',
					'trim={{ "  pad  " | trim }}|{{ "  pad  " | trim: side: "left" }}|{{ "  pad  " | trim: side: "right" }}',
					'squish={{ "  a \n\t  b   c  " | squish }}',
					'replace={{ "a-b-a" | replace: "a", "X" }}|{{ "a-b-a" | replace: "a", "X", at: "first" }}|{{ "a-b-a" | replace: "a", "X", at: "last" }}',
					'remove={{ "a-b-a" | remove: "a", at: "first" }}',
					'trunc={{ "one two three four" | truncate: 2, by: "words", ellipsis: "…" }}|{{ "abcdefghij" | truncate: 6, ellipsis: ".." }}',
					'slug={{ "Café & Crème (2026)!" | slug }}|{{ "Hello World" | slug: cased: true }}',
					'uri={{ "My Note (Draft)!" | uri }}|{{ "https://example.com/Foo (Bar)" | uri: mode: "full" }}|{{ "My%20Note%20%28Draft%29" | uri: mode: "decode" }}',
					'math={{ 3.7 | floor }}|{{ 3.2 | ceil }}|{{ -42 | abs }}|{{ 150 | clamp: min: 0, max: 100 }}|{{ "42.9" | int }}',
					'defaultFalse={{ false | default: "fallback" }}|{{ false | default: "fallback", allowFalse: true }}',
				].join('\n'),
				{ runQueries: async () => ({}) },
			);

			expect(res.ok).toBe(true);
			expect(res.markdown).toBe(
				[
					'case=hello/HELLO',
					'trim=pad|pad  |  pad',
					'squish=a b c',
					'replace=X-b-X|X-b-a|a-b-X',
					'remove=-b-a',
					'trunc=one two…|abcd..',
					'slug=cafe-creme-2026|Hello-World',
					'uri=My%20Note%20%28Draft%29%21|https://example.com/Foo%20%28Bar%29|My Note (Draft)',
					'math=3|4|42|100|42',
					'defaultFalse=fallback|false',
				].join('\n'),
			);

			const liquid = createRhizomeLiquidInstance(createQueryTagEnvironment());
			for (const retired of [
				'escape',
				'escape_once',
				'xml_escape',
				'newline_to_br',
				'strip_html',
				'cgi_escape',
				'uri_escape',
				'url_encode',
				'url_decode',
				'raw',
				'base64_encode',
				'base64_decode',
				'sha256',
				'hmac_sha256',
				'where_exp',
				'reject_exp',
				'find_exp',
				'find_index_exp',
				'has_exp',
				'group_by_exp',
				'date_to_xmlschema',
				'date_to_rfc822',
				'date_to_string',
				'date_to_long_string',
				'array_to_sentence_string',
				'number_of_words',
				'jsonify',
				'inspect',
				'percentage',
				'aggregate',
				'plus',
				'minus',
				'times',
				'divided_by',
				'modulo',
				'at_least',
				'at_most',
				'to_integer',
				'downcase',
				'upcase',
				'strip',
				'lstrip',
				'rstrip',
				'strip_newlines',
				'normalize_whitespace',
				'remove_first',
				'remove_last',
				'replace_first',
				'replace_last',
				'truncatewords',
				'slugify',
				'sort_natural',
				'group_by',
				'find_index',
				'uniq',
				'link_paths',
			]) {
				expect(
					liquid.filters[retired],
					`Expected '${retired}' to be purged`,
				).toBeUndefined();
			}
		});

		it('preserves multi-segment as <TargetPath> in agg, prevents structural key collisions on comma/colon strings, and guards replace pre-allocation', async () => {
			// Fix #4: multi-segment `as` paths on `agg` stay distinct and nested
			const deepAgg = aggFilter(
				[
					{ workH: 4, homeH: 2 },
					{ workH: 6, homeH: 3 },
				],
				parseArgListFromString('workH as work.hours, homeH as home.hours'),
			);
			expect((deepAgg.work as { hours: { totalSum: number } }).hours.totalSum).toBe(10);
			expect((deepAgg.home as { hours: { totalSum: number } }).hours.totalSum).toBe(5);
			expect((deepAgg[0] as { work: { hours: { sum: number } } }).work.hours.sum).toBe(4);

			// Fix #5: ["x,s:y"] and ["x", "y"] never collide in `unique` or `group`
			const trickyArrays = [{ v: ['x,s:y'] }, { v: ['x', 'y'] }];
			expect(uniqueFilter(trickyArrays, parseArgListFromString('v'))).toHaveLength(2);
			expect(groupFilter(trickyArrays, parseArgListFromString('v'))).toHaveLength(2);

			// Fix #1: `replace` rejects > 3.25 MiB expansion before allocating joined strings
			const bigPad = 'z'.repeat(10_000);
			const baseStr = 'a'.repeat(500);
			const overflowEmptySearch = await renderRhizomeTemplate(
				'{% assign s = @this.properties.s %}{% assign p = @this.properties.p %}{{ s | replace: "", p }}',
				{
					runQueries: async () => ({}),
					resolveHost: () => ({ properties: { s: baseStr, p: bigPad } }),
					runtimeContext: { sourcePath: 'Host.md' },
				},
			);
			expect(overflowEmptySearch.ok).toBe(false);
			expect(overflowEmptySearch.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		});
	});
});
