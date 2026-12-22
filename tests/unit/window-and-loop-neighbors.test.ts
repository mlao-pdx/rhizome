import { describe, expect, it } from 'vitest';
import {
	evaluateInlineRhizomeExpression,
	getWindowNeighbors,
	renderRhizomeTemplate,
	windowFilter,
} from '../../src/core/templates';

describe('| window, @prev / @next, and @loop.prev / @loop.next', () => {
	it('pins WeakMap neighbors with zero own enumerable properties and survives where, cumulative, and reverse', async () => {
		const rawItems = [
			{ file: { path: 'Log/Day 1.md', basename: 'Day 1' }, properties: { weight: 180 } },
			{ file: { path: 'Log/Day 2.md', basename: 'Day 2' }, properties: { weight: 178 } },
			{ file: { path: 'Log/Day 3.md', basename: 'Day 3' }, properties: { weight: 181 } },
		];

		const windowed = windowFilter(rawItems) as Record<string, unknown>[];
		expect(windowed).toHaveLength(3);
		for (let i = 0; i < windowed.length; i++) {
			expect(Object.keys(windowed[i]!)).toEqual(['file', 'properties']);
		}
		expect(getWindowNeighbors(windowed[0]).prev).toBeNull();
		expect(getWindowNeighbors(windowed[0]).next).toBe(windowed[1]);
		expect(getWindowNeighbors(windowed[2]).prev).toBe(windowed[1]);
		expect(getWindowNeighbors(windowed[2]).next).toBeNull();

		const source = [
			'{% query logs %}{% endquery %}',
			'deltas={{ query.logs | window | map: (.weight - (@prev.properties.weight | default: .weight)) | json }}',
			'spikes={{ query.logs | window | where: (@prev is not null and .weight > @prev.properties.weight) | map: (file.basename | append: " from " | append: @prev.file.basename) | json }}',
			'cum_prev={{ query.logs | window | cumulative: sum: .weight as total | map: (@prev.file.basename | default: "START") | json }}',
			'rev_next={{ query.logs | window | reverse | map: (@next.file.basename | default: "END") | json }}',
			'unwindowed={{ query.logs | map: @prev | json }}',
			'root_prev={{ @prev is null }}|root_next={{ @next is null }}',
			'{{ query.logs | window | table }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async () => ({ logs: rawItems }),
		});
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('deltas=[0,-2,3]');
		expect(res.markdown).toContain('spikes=["Day 3 from Day 2"]');
		expect(res.markdown).toContain('cum_prev=["START","Day 1","Day 2"]');
		expect(res.markdown).toContain('rev_next=["END","Day 3","Day 2"]');
		expect(res.markdown).toContain('unwindowed=[null,null,null]');
		expect(res.markdown).toContain('root_prev=true|root_next=true');
		expect(res.markdown).toContain('| file | properties |');
		expect(res.markdown).not.toContain('@prev');
		expect(res.markdown).not.toContain('@next');
	});

	it('preserves primitive sequence neighbors across | window | where: | map: and inline ◊ expressions', () => {
		const inlineWhere = evaluateInlineRhizomeExpression(
			'[10, 25, 22, 30] | window | where: (@item < (@prev | default: 0)) | json',
			null,
		);
		expect(inlineWhere.ok).toBe(true);
		if (inlineWhere.ok) {
			expect(inlineWhere.markdown).toBe('[22]');
		}

		const inlineChainedDelta = evaluateInlineRhizomeExpression(
			'[10, 25, 22, 30] | window | where: (@prev is not null) | map: (@item - @prev) | json',
			null,
		);
		expect(inlineChainedDelta.ok).toBe(true);
		if (inlineChainedDelta.ok) {
			expect(inlineChainedDelta.markdown).toBe('[15,-3,8]');
		}
	});

	it('exposes pure read-only @loop.prev and @loop.next in {% for %} and {% rhizome %} without advancing @loop.index or bloating JSON', async () => {
		const source = [
			'{% assign ["Ch 1", "Ch 2", "Ch 3"] as chapters %}',
			'{%- for ch in chapters -%}',
			'[{{ @loop.index }}:{{ @loop.prev | default: "NONE" }}->{{ ch }}->{{ @loop.next | default: "NONE" }}]',
			'{%- endfor -%}',
			'|json={{ chapters | slice: 0, 1 | map: @item | size }}',
			'{%- for x in [10, 20] -%}',
			'{% if @loop.first %}loop_json={{ @loop | json }}{% endif %}',
			'{%- endfor -%}',
			'{% rhizome',
			'for n in [1, 4, 9]',
			'  if @loop.prev is not null',
			'    echo (" +" | append: (n - @loop.prev))',
			'  endif',
			'endfor %}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, { runQueries: async () => ({}) });
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain(
			'[1:NONE->Ch 1->Ch 2][2:Ch 1->Ch 2->Ch 3][3:Ch 2->Ch 3->NONE]',
		);
		expect(res.markdown).toContain('loop_json={"idx":0,"length":2,"name":"x-[10, 20]"}');
		expect(res.markdown).toContain('+3 +5');
	});

	it('rejects arguments on | window and rejects {% assign ... as @prev %}', async () => {
		for (const bad of [
			'{{ [1, 2] | window: 2 }}',
			'{{ [1, 2] | window: size: 2 }}',
			'{% assign 1 as @prev %}',
			'{% assign 1 as @next %}',
		]) {
			const res = await renderRhizomeTemplate(bad, { runQueries: async () => ({}) });
			expect(res.ok, `Expected '${bad}' to fail`).toBe(false);
		}
	});
});
