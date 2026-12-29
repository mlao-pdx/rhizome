import { describe, expect, it } from 'vitest';
import { initEngineConfig } from '../../src/core/search';
import { evaluateInlineRhizomeExpression, renderRhizomeTemplate } from '../../src/core/templates';

const REF_MS = Date.UTC(2027, 2, 1, 12, 0, 0);
const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Engine config init failed');
const CFG = cfgRes.config;

async function evalTpl(source: string) {
	let word = 17;
	return renderRhizomeTemplate(source, {
		runQueries: async () => ({}),
		runtimeContext: {
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
			isReactive: true,
			sourcePath: 'Projects/Plan.md',
			randomValues: (buf) => {
				for (let i = 0; i < buf.length; i++) {
					word = (Math.imul(word, 1664525) + 1013904223) >>> 0;
					buf[i] = word;
				}
			},
		},
	});
}

describe('Chunk 5.5h — First-Class Integer a..b Collection Parity & @index (Spec §1.1, §5.3, Template Syntax §5)', () => {
	it('unwraps safe-integer NumericIntervalDrops identically to [low..high] across all 25 collection, reducer, & sampling filters with @item, @index, and @prev/@next', async () => {
		const tpl = [
			'map={{ 10..13 | map: (@item * 10 + @index) | json }}',
			'pick={{ 3..5 | pick: @item as val, @index as idx | json }}',
			'where={{ -2..3 | where: (@item >= 0 and @index < 5) | json }}',
			'reject={{ 1..5 | reject: (@item == 3) | json }}',
			'has_t={{ 1..5 | has: (@item == 4 and @index == 3) }}',
			'has_f={{ 1..5 | has: (@item == 9) }}',
			'unique={{ 1..4 | unique: (@item % 2) | json }}',
			'win={{ 10..12 | window | map: ((@prev | default: 0) + @item + (@next | default: 0)) | json }}',
			'sort={{ 1..4 | sort: @item desc | json }}',
			'group={{ 1..4 | group: (@item % 2), sum: @item as total | map: total | json }}',
			'cum={{ 1..4 | cumulative: sum: @item as running | map: running | json }}',
			'pivot={{ 1..4 | pivot: (@item <= 2) as firstHalf, (@item % 2) | json }}',
			'sum={{ 1..10 | sum }}',
			'avg={{ 1..10 | avg }}',
			'min={{ -5..5 | min }}',
			'max={{ -5..5 | max }}',
			'size={{ -2..2 | size }}',
			'first={{ 4..8 | first }}',
			'last={{ 4..8 | last }}',
			'reverse={{ 1..4 | reverse | json }}',
			'slice={{ 1..6 | slice: 2, 3 | json }}',
			'concat={{ 1..2 | concat: 5..6 | json }}',
			'sentence={{ 1..3 | sentence }}',
			'list:',
			'{{ 1..3 | list: (@index + 1) as ord, (@item * 10) as score }}',
		].join('\n');

		const res = await evalTpl(tpl);
		expect(res.ok, JSON.stringify(res.diagnostics)).toBe(true);
		if (!res.ok) return;

		expect(res.markdown).toContain('map=[100,111,122,133]');
		expect(res.markdown).toContain(
			'pick=[{"val":3,"idx":0},{"val":4,"idx":1},{"val":5,"idx":2}]',
		);
		expect(res.markdown).toContain('where=[0,1,2]');
		expect(res.markdown).toContain('reject=[1,2,4,5]');
		expect(res.markdown).toContain('has_t=true');
		expect(res.markdown).toContain('has_f=false');
		expect(res.markdown).toContain('unique=[1,2]');
		expect(res.markdown).toContain('win=[21,33,23]');
		expect(res.markdown).toContain('sort=[4,3,2,1]');
		expect(res.markdown).toContain('group=[4,6]');
		expect(res.markdown).toContain('cum=[1,3,6,10]');
		expect(res.markdown).toContain('sum=55');
		expect(res.markdown).toContain('avg=5.5');
		expect(res.markdown).toContain('min=-5');
		expect(res.markdown).toContain('max=5');
		expect(res.markdown).toContain('size=5');
		expect(res.markdown).toContain('first=4');
		expect(res.markdown).toContain('last=8');
		expect(res.markdown).toContain('reverse=[4,3,2,1]');
		expect(res.markdown).toContain('slice=[3,4,5]');
		expect(res.markdown).toContain('concat=[1,2,5,6]');
		expect(res.markdown).toContain('sentence=1, 2, and 3');
		expect(res.markdown).toContain('  - score: 10');
	});

	it('keeps non-integer 1.5..4.5 as a crisp interval on min/max while emitting an actionable 1..5 / ~1.5, 4.5~ hint on sequence-only filters', async () => {
		const okMinMax = await evalTpl('min={{ 1.5..4.5 | min }}|max={{ 1.5..4.5 | max }}');
		expect(okMinMax.ok, JSON.stringify(okMinMax.diagnostics)).toBe(true);
		if (okMinMax.ok) {
			expect(okMinMax.markdown).toBe('min=1.5|max=4.5');
		}

		const seqExprs = [
			'{{ 1.5..4.5 | map: @item }}',
			'{{ 1.5..4.5 | where: (@item > 2) }}',
			'{{ 1.5..4.5 | sum }}',
			'{{ 1.5..4.5 | reverse }}',
			'{{ 1.5..4.5 | slice: 0, 2 }}',
			'{{ 1..2 | concat: 1.5..4.5 }}',
			'{{ 1.5..4.5 | spawn }}',
			'{{ 1.5..4.5 | draw }}',
		];

		for (const expr of seqExprs) {
			const bad = await evalTpl(expr);
			expect(bad.ok, `Expected failure on: ${expr}`).toBe(false);
			const combined = bad.diagnostics.map((d) => `${d.issue} ${d.hint ?? ''}`).join(' ');
			expect(combined).toContain('1..5');
			expect(combined).toContain('~1.5, 4.5~');
		}

		// Inline expression parity:
		const inlineRes = evaluateInlineRhizomeExpression(
			'1..5 | map: (@item + @index) | sum',
			null,
			{
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				isReactive: true,
			},
		);
		expect(inlineRes.ok && inlineRes.markdown).toBe('25');
	});
});
