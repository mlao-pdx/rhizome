import { describe, expect, it } from 'vitest';
import {
	evaluateInlineRhizomeExpression,
	parseArgListFromString,
	pivotFilter,
	renderRhizomeTemplate,
} from '../../src/core/templates';

describe('| pivot cross-tabulation filter', () => {
	const sampleNotes = [
		{
			file: { basename: 'Task 1' },
			properties: {
				status: 'open',
				priority: 'p2',
				tags: ['backend', 'api'],
				hours: 4,
				owner: 'Alice',
			},
		},
		{
			file: { basename: 'Task 2' },
			properties: {
				status: 'open',
				priority: 'p1',
				tags: ['api'],
				hours: 6,
				owner: 'Bob',
			},
		},
		{
			file: { basename: 'Task 3' },
			properties: {
				status: 'done',
				priority: 'p1',
				tags: ['ui'],
				hours: 2,
				owner: 'Carol',
			},
		},
		{
			file: { basename: 'Task 4' },
			properties: {
				status: null,
				priority: 'p10',
				tags: [],
				hours: 5,
				owner: 'Dan',
			},
		},
	];

	it('builds default count matrices with natural column sorting, empty: fill, and null row last', async () => {
		const rows = pivotFilter(
			sampleNotes,
			parseArgListFromString('properties.status as Status, properties.priority, empty: 0'),
		);
		expect(rows).toEqual([
			{ Status: 'open', p1: 1, p2: 1, p10: 0 },
			{ Status: 'done', p1: 1, p2: 0, p10: 0 },
			{ Status: null, p1: 0, p2: 0, p10: 1 },
		]);
		expect(Object.keys(rows[0]!)).toEqual(['Status', 'p1', 'p2', 'p10']);

		const tpl = await renderRhizomeTemplate(
			[
				'{%- query items -%}{%- endquery -%}',
				'{{ query.items | pivot: .status as Status, .priority, empty: 0 | table }}',
			].join('\n'),
			{ runQueries: async () => ({ items: sampleNotes }) },
		);
		expect(tpl.ok).toBe(true);
		expect(tpl.markdown.trim()).toBe(
			[
				'| Status | p1 | p2 | p10 |',
				'| :--- | :--- | :--- | :--- |',
				'| open | 1 | 1 | 0 |',
				'| done | 1 | 0 | 0 |',
				'|  | 0 | 0 | 1 |',
			].join('\n'),
		);
	});

	it('fans out multi-value <ColExpr> arrays, supports sum/avg/min/max/count/value reducers, and guards row-key position 0', () => {
		const fanned = pivotFilter(
			sampleNotes,
			parseArgListFromString(
				'properties.status, properties.tags, sum: properties.hours, empty: 0',
			),
		);
		expect(fanned).toEqual([
			{ status: 'open', api: 10, backend: 4, ui: 0 },
			{ status: 'done', api: 0, backend: 0, ui: 2 },
			{ status: null, api: 0, backend: 0, ui: 0 },
		]);

		// value: collision promotion (single scalar vs colliding array)
		const valMatrix = pivotFilter(
			sampleNotes,
			parseArgListFromString('properties.status, properties.tags, value: properties.owner'),
		);
		expect(valMatrix).toEqual([
			{ status: 'open', api: ['Alice', 'Bob'], backend: 'Alice', ui: null },
			{ status: 'done', api: null, backend: null, ui: 'Carol' },
			{ status: null, api: null, backend: null, ui: null },
		]);

		// Row-key clobber immunity when a dynamic column equals the row target key ('status')
		const clobberItems = [
			{ properties: { status: 'active', col: 'status', score: 99 } },
			{ properties: { status: 'active', col: 'other', score: 10 } },
		];
		const safeRows = pivotFilter(
			clobberItems,
			parseArgListFromString('properties.status, properties.col, sum: properties.score'),
		);
		expect(Object.keys(safeRows[0]!)).toEqual(['status', 'other']);
		expect(safeRows[0]!.status).toBe('active');
		expect(safeRows[0]!.other).toBe(10);

		const inlineRes = evaluateInlineRhizomeExpression(
			'this.tasks | pivot: status, priority, empty: 0 | json',
			{
				file: { path: 'Host.md', basename: 'Host' },
				properties: {},
				tasks: [
					{
						text: 'T1',
						status: 'todo',
						symbol: ' ',
						done: false,
						cancelled: false,
						priority: 'high',
						planned: null,
						started: null,
						due: null,
						ended: null,
						duration: null,
						effort: null,
						recurrence: null,
						created: null,
						modified: null,
						id: null,
						dependsOn: [],
						blocked: false,
						tags: [],
						origin: 'Host.md#L1',
					},
					{
						text: 'T2',
						status: 'todo',
						symbol: ' ',
						done: false,
						cancelled: false,
						priority: 'low',
						planned: null,
						started: null,
						due: null,
						ended: null,
						duration: null,
						effort: null,
						recurrence: null,
						created: null,
						modified: null,
						id: null,
						dependsOn: [],
						blocked: false,
						tags: [],
						origin: 'Host.md#L2',
					},
				],
			},
		);
		expect(inlineRes.ok).toBe(true);
		if (inlineRes.ok) {
			expect(inlineRes.markdown).toBe('[{"status":"todo","high":1,"low":1}]');
		}
	});

	it('validates Pass-1 arguments (arity, quote-purity, as clauses, and duplicate/unknown reducers)', async () => {
		for (const bad of [
			'{{ [] | pivot: .status }}',
			'{{ [] | pivot: "status", .priority }}',
			'{{ [] | pivot: .status, "priority" }}',
			'{{ [] | pivot: .status, .priority as col }}',
			'{{ [] | pivot: .status, .priority, sum: "hours" }}',
			'{{ [] | pivot: .status, .priority, sum: .hours, avg: .hours }}',
			'{{ [] | pivot: .status, .priority, median: .hours }}',
		]) {
			const res = await renderRhizomeTemplate(bad, { runQueries: async () => ({}) });
			expect(res.ok, `Expected '${bad}' to fail Pass-1 validation`).toBe(false);
		}
	});
});
