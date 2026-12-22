import { describe, expect, it, vi } from 'vitest';
import {
	avgFilter,
	createQueryTagEnvironment,
	createRhizomeLiquidInstance,
	cumulativeFilter,
	flattenFilter,
	groupFilter,
	hasFilter,
	isGroupByBucket,
	mapFilter,
	maxFilter,
	minFilter,
	parseArgListFromString,
	pickFilter,
	rejectFilter,
	renderRhizomeTemplate,
	sortFilter,
	sumFilter,
	tableFilter,
	TemporalDrop,
	uniqueFilter,
	whereFilter,
} from '../../src/core/templates';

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

	describe('scalar reducers (sum, avg, min, max) & flatten', () => {
		it('computes sum, avg, min, and max over numbers, numeric strings, nested arrays, chaotic text outliers, temporal intervals, and domain conflicts', () => {
			expect(sumFilter([])).toBe(0);
			expect(avgFilter([])).toBeNull();
			expect(minFilter([])).toBeNull();
			expect(maxFilter([])).toBeNull();

			expect(sumFilter([null, '', 'TBD', 'N/A'])).toBe(0);
			expect(avgFilter([null, '', 'TBD', 'N/A'])).toBeNull();
			expect(minFilter([null, '', 'TBD', 'N/A'])).toBeNull();
			expect(maxFilter([null, '', 'TBD', 'N/A'])).toBeNull();

			const mixedNums = [{ scores: [10, '20', null, '', 'TBD'] }, { scores: 30 }];
			expect(sumFilter(mixedNums, parseArgListFromString('scores'))).toBe(60);
			expect(avgFilter(mixedNums, parseArgListFromString('scores'))).toBe(20);
			expect(minFilter(mixedNums, parseArgListFromString('scores'))).toBe(10);
			expect(maxFilter(mixedNums, parseArgListFromString('scores'))).toBe(30);

			const temporalRows = [
				{ due: '2026-03-10' },
				{ due: '2026-03-01..2026-03-05' },
				{ due: null },
				{ due: 'TBD' },
			];
			expect(sumFilter(temporalRows, parseArgListFromString('due'))).toBeNull();
			expect(avgFilter(temporalRows, parseArgListFromString('due'))).toBeNull();
			const minDue = minFilter(temporalRows, parseArgListFromString('due'));
			const maxDue = maxFilter(temporalRows, parseArgListFromString('due'));
			expect(minDue).toBeInstanceOf(TemporalDrop);
			expect(String(minDue)).toBe('2026-03-01..2026-03-05');
			expect(String(maxDue)).toBe('2026-03-10');

			// True domain conflict: number + temporal -> null
			const conflicted = [{ v: 42 }, { v: '2026-03-10' }];
			expect(sumFilter(conflicted, parseArgListFromString('v'))).toBeNull();
			expect(avgFilter(conflicted, parseArgListFromString('v'))).toBeNull();
			expect(minFilter(conflicted, parseArgListFromString('v'))).toBeNull();
			expect(maxFilter(conflicted, parseArgListFromString('v'))).toBeNull();
		});

		it('flattens nested arrays by 1 level by default or by explicit positive integer depth while skipping null/undefined', () => {
			expect(flattenFilter([['a', ['inner1', 'inner2']], null, undefined, ['b']])).toEqual([
				'a',
				['inner1', 'inner2'],
				'b',
			]);

			expect(
				flattenFilter([['a', ['inner1', null, 'inner2']], ['b']], {
					positional: [2],
					named: new Map(),
					duplicateNamedKeys: [],
				}),
			).toEqual(['a', 'inner1', 'inner2', 'b']);

			expect(flattenFilter('not-an-array')).toEqual([]);
		});
	});

	describe('group rollups, GROUP_BY_BUCKET_SYMBOL branding, table omission, and cumulative', () => {
		it('attaches repeatable sum/count/avg/min/max rollups onto 1-level and multi-level group buckets bottom-up and omits items/groups in | table', () => {
			const tasks = [
				{ team: 'Core', stage: 'open', hours: 4, done: true, due: '2026-04-02' },
				{ team: 'Core', stage: 'open', hours: null, done: false, due: '2026-04-05' },
				{ team: 'Core', stage: 'closed', hours: 6, done: true, due: '2026-04-01' },
				{ team: null, stage: 'open', hours: 2, done: false, due: null },
			];

			const buckets = groupFilter(
				tasks,
				parseArgListFromString(
					'team, stage, sum: hours, avg: hours as meanHours, count: done as completed, min: due as firstDue, max: due as lastDue',
				),
			);

			expect(buckets).toHaveLength(2);
			const core = buckets[0]!;
			expect(isGroupByBucket(core)).toBe(true);
			expect(core.name).toBe('Core');
			expect(core.size).toBe(3);
			expect(core.hours).toBe(10);
			expect(core.meanHours).toBe(5);
			expect(core.completed).toBe(2);
			expect(String(core.firstDue)).toBe('2026-04-01');
			expect(String(core.lastDue)).toBe('2026-04-05');

			expect(core.groups).toHaveLength(2);
			expect(core.groups?.[0]?.hours).toBe(4);
			expect(core.groups?.[0]?.meanHours).toBe(4);
			expect(core.groups?.[0]?.completed).toBe(1);
			expect(core.groups?.[1]?.hours).toBe(6);

			const unfiled = buckets[1]!;
			expect(unfiled.name).toBeNull();
			expect(unfiled.hours).toBe(2);
			expect(unfiled.completed).toBe(0);
			expect(unfiled.firstDue).toBeNull();

			// Default `| table` on GroupByBucket[] omits `items` and `groups` while keeping `name`, `size`, and rollups
			const flatGrouped = groupFilter(
				tasks,
				parseArgListFromString('team, sum: hours, count: done as completed'),
			);
			const mdTable = tableFilter(flatGrouped);
			expect(mdTable).toBe(
				[
					'',
					'| name | size | hours | completed |',
					'| :--- | :--- | :--- | :--- |',
					'| Core | 3 | 10 | 2 |',
					'|  | 1 | 2 | 0 |',
					'',
				].join('\n'),
			);
		});

		it('computes single-pass running metrics in | cumulative while preserving record prototypes and bucket branding', () => {
			const rows = [
				{ title: 'Chapter 1', words: 1000, edited: true },
				{ title: 'Chapter 2', words: null, edited: false },
				{ title: 'Chapter 3', words: 2000, edited: true },
			];

			const cum = cumulativeFilter(
				rows,
				parseArgListFromString(
					'sum: words as runningWords, avg: words as avgWords, count: edited as editedSoFar, min: words as minWords, max: words as maxWords',
				),
			) as Array<Record<string, unknown>>;

			expect(cum).toHaveLength(3);
			expect(cum[0]).toMatchObject({
				title: 'Chapter 1',
				runningWords: 1000,
				avgWords: 1000,
				editedSoFar: 1,
				minWords: 1000,
				maxWords: 1000,
			});
			expect(cum[1]).toMatchObject({
				title: 'Chapter 2',
				runningWords: 1000,
				avgWords: 1000,
				editedSoFar: 1,
			});
			expect(cum[2]).toMatchObject({
				title: 'Chapter 3',
				runningWords: 3000,
				avgWords: 1500,
				editedSoFar: 2,
				minWords: 1000,
				maxWords: 2000,
			});
			expect('runningWords' in rows[0]!).toBe(false);
		});
	});

	describe('End-to-end Liquid pipeline integration & single-word filter library', () => {
		it('chains pick, cumulative, sum, min, max, infix arithmetic, and round in a Rhizome template', async () => {
			const runQueries = vi.fn(async () => ({
				orders: [
					{
						file: { basename: 'Order 1', size: 100 },
						properties: { amount: 25, due: '2026-04-02' },
					},
					{
						file: { basename: 'Order 2', size: 200 },
						properties: { amount: null, due: '2026-04-05' },
					},
					{
						file: { basename: 'Order 3', size: 300 },
						properties: { amount: 75, due: '2026-04-01' },
					},
				],
			}));
			const template = [
				'{%- query orders -%}#order{%- endquery -%}',
				'{%- assign (query.orders | sum: .amount) as total -%}',
				'{%- assign (query.orders | avg: .amount) as mean -%}',
				'{%- assign (query.orders | min: .due) as first_due -%}',
				'{%- assign (query.orders | max: .due) as last_due -%}',
				'{%- assign (query.orders | pick: file.basename as title, .amount | cumulative: sum: amount as cumSum, count: (amount is present) as valCount, count: true as rowNum) as enriched -%}',
				'TotalSum={{ total }}',
				'TotalAvg={{ mean }}',
				'Span={{ first_due }}..{{ last_due }}',
				'{%- for row in enriched %}',
				'Row {{ row.rowNum }} ({{ row.title }}): cum={{ row.cumSum }} share={{ row.cumSum / total * 100 | round: 1 }}%',
				'{%- endfor %}',
				'RoundTen={{ 34 / 100 * 100 | round: -1 }}',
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
			expect(res.markdown).toContain('Span=2026-04-01..2026-04-05');
			expect(res.markdown).toContain('Row 1 (Order 1): cum=25 share=25%');
			expect(res.markdown).toContain('Row 2 (Order 2): cum=25 share=25%');
			expect(res.markdown).toContain('Row 3 (Order 3): cum=100 share=100%');
			expect(res.markdown).toContain('RoundTen=30');
		});

		it('supports pick & cumulative with parenthesized filter/arithmetic pipelines and deep target paths without mutating frozen inputs', () => {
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

			const rows = [{ file: { stat: { size: 1024 } } }, { file: { stat: { size: 3072 } } }];
			expect(sumFilter(rows, parseArgListFromString('(file.stat.size / 1024)'))).toBe(4);
			expect(avgFilter(rows, parseArgListFromString('(file.stat.size / 1024)'))).toBe(2);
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
				'{%- query words -%}#word{%- endquery -%}{% assign "invalid-shadow" as language %}{{ query.words | map: w | sort | join: "," }}',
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
					'{%- query events -%}#event{%- endquery -%}',
					'{%- assign (query.events | group: properties.at) as grouped -%}',
					'GroupCount={{ grouped.size }}|GroupIds={{ grouped[0].items | map: id | join: "," }}|UniqCount={{ query.events | unique: properties.at | size }}',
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

		it('evaluates 1-arg where, reject, has, map, unique, sum, and @item self-references', () => {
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
					parseArgListFromString('((properties.status | lower) == "open")'),
				).map((n: unknown) => (n as { file: { basename: string } }).file.basename),
			).toEqual(['Alpha', 'Gamma']);

			expect(
				whereFilter(notes, parseArgListFromString('(file.size >= 200)')).map(
					(n: unknown) => (n as { file: { basename: string } }).file.basename,
				),
			).toEqual(['Beta', 'Gamma']);

			expect(whereFilter(notes, parseArgListFromString('(tags == "active")'))).toHaveLength(
				1,
			);
			expect(whereFilter(notes, parseArgListFromString('tags'))).toHaveLength(2);
			expect(
				whereFilter(notes, parseArgListFromString('(properties.due == null)')),
			).toHaveLength(1);

			expect(
				rejectFilter(
					notes,
					parseArgListFromString('((properties.status | lower) == "open")'),
				).map((n: unknown) => (n as { file: { basename: string } }).file.basename),
			).toEqual(['Beta']);

			expect(
				(
					whereFilter(notes, parseArgListFromString('((file.size / 100) == 3)'))[0] as {
						file: { basename: string };
					}
				)?.file.basename,
			).toBe('Beta');
			expect(
				hasFilter(notes, parseArgListFromString('((file.basename | lower) == "gamma")')),
			).toBe(true);
			expect(
				hasFilter(notes, parseArgListFromString('((file.basename | lower) == "delta")')),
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

		it('evaluates consolidated text, URI, and math filters, purges all retired filters, and surfaces Pass-1 retirement hints', async () => {
			const res = await renderRhizomeTemplate(
				[
					'case={{ "HeLLo" | lower }}/{{ "HeLLo" | upper }}',
					'trim={{ "  pad  " | trim }}|{{ "  pad  " | trim: side: "left" }}|{{ "  pad  " | trim: side: "right" }}',
					'squish={{ "  a \n\t  b   c  " | squish }}',
					'replace={{ "a-b-a" | replace: "a", "X" }}|{{ "a-b-a" | replace: "a", "X", at: "first" }}|{{ "a-b-a" | replace: "a", "X", at: "last" }}',
					'remove={{ "a-b-a" | remove: "a", at: "first" }}',
					'trunc={{ "one two three four" | truncate: 2, by: "words", ellipsis: "…" }}|{{ "abcdefghij" | truncate: 6, ellipsis: ".." }}',
					'slug={{ "Café & Crème (2026)!" | slug }}|{{ "Hello World" | slug }}',
					'uri={{ "My Note (Draft)!" | uri }}|{{ "https://example.com/Foo (Bar)" | uri: mode: "full" }}',
					'math={{ 3.7 | floor }}|{{ 3.2 | ceil }}|{{ -42 | abs }}|{{ 150 | clamp: min: 0, max: 100 }}|{{ 42.9 | floor }}',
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
					'slug=cafe-creme-2026|hello-world',
					'uri=My%20Note%20%28Draft%29%21|https://example.com/Foo%20%28Bar%29',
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
				// Chunk 2.2d retired 16 filters:
				'agg',
				'merge',
				'prune',
				'locations',
				'find',
				'compact',
				'percent',
				'int',
				'subpath',
				'extension',
				'segments',
				'push',
				'pop',
				'shift',
				'unshift',
				'sample',
			]) {
				expect(
					liquid.filters[retired],
					`Expected '${retired}' to be purged`,
				).toBeUndefined();
			}

			// Verify Pass-1 retirement diagnostics & hints for all 16 newly retired filters + retired options/forms
			const retirementCases: ReadonlyArray<readonly [string, string]> = [
				['{{ [] | agg: .x }}', 'cumulative'],
				['{{ this | merge: this }}', 'pick'],
				['{{ this | prune: .x }}', 'pick'],
				['{{ this | locations }}', '.locations'],
				['{{ [] | find: (.x == 1) }}', 'first'],
				['{{ [] | compact }}', 'where'],
				['{{ 5 | percent: 10 }}', 'style: "percent"'],
				['{{ 0.5 | percentage }}', 'style: "percent"'],
				['{{ "a.png" | wikilink: embed: true }}', '| embed'],
				['{{ 4.2 | int }}', 'floor'],
				['{{ "a#b" | subpath }}', '.subpath'],
				['{{ "a.md" | extension }}', 'file.extension'],
				['{{ "a/b.md" | segments }}', 'split'],
				['{{ [] | push: 1 }}', 'concat'],
				['{{ [] | pop }}', 'slice'],
				['{{ [] | shift }}', 'slice'],
				['{{ [] | unshift: 1 }}', 'concat'],
				['{{ [1, 2] | sample }}', 'deterministic'],
				['{{ [] | where: .status, "open" }}', '=='],
				['{{ [] | reject: .status, "open" }}', '=='],
				['{{ [] | has: .status, "open" }}', '=='],
				['{{ "a%20b" | uri: mode: "decode" }}', 'component'],
				['{{ "A B" | slug: cased: true }}', 'slug'],
				['{{ [] | cumulative: .words }}', 'sum:'],
				['{{ [] | group: .team, sum: .hours as name }}', 'reserved'],
				['{{ [] | cumulative: sum: .hours as file }}', 'reserved'],
			];
			for (const [src, expectedHintFrag] of retirementCases) {
				const diagRes = await renderRhizomeTemplate(src, { runQueries: async () => ({}) });
				expect(diagRes.ok, `Expected '${src}' to fail Pass 1`).toBe(false);
				const combined = `${diagRes.diagnostics[0]?.issue ?? ''} ${diagRes.diagnostics[0]?.hint ?? ''}`;
				expect(combined.toLowerCase()).toContain(expectedHintFrag.toLowerCase());
			}
		});

		it('preserves multi-segment as <TargetPath> in cumulative, prevents structural key collisions on comma/colon strings, and guards replace pre-allocation', async () => {
			const deepCum = cumulativeFilter(
				[
					{ workH: 4, homeH: 2 },
					{ workH: 6, homeH: 3 },
				],
				parseArgListFromString('sum: workH as work.hours, sum: homeH as home.hours'),
			) as Array<{ work: { hours: number }; home: { hours: number } }>;
			expect(deepCum[0]?.work.hours).toBe(4);
			expect(deepCum[1]?.work.hours).toBe(10);
			expect(deepCum[1]?.home.hours).toBe(5);

			// ["x,s:y"] and ["x", "y"] never collide in `unique` or `group`
			const trickyArrays = [{ v: ['x,s:y'] }, { v: ['x', 'y'] }];
			expect(uniqueFilter(trickyArrays, parseArgListFromString('v'))).toHaveLength(2);
			expect(groupFilter(trickyArrays, parseArgListFromString('v'))).toHaveLength(2);

			// `replace` rejects > 3.25 MiB expansion before allocating joined strings
			const bigPad = 'z'.repeat(10_000);
			const baseStr = 'a'.repeat(500);
			const overflowEmptySearch = await renderRhizomeTemplate(
				'{% assign this.properties.s as s %}{% assign this.properties.p as p %}{{ s | replace: "", p }}',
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
