import { describe, expect, it } from 'vitest';
import {
	evaluateInlineRhizomeExpression,
	paragraphsFilter,
	renderRhizomeTemplate,
	sentencesFilter,
	stripRhizomeIconSpans,
	wordsFilter,
} from '../../src/core/templates';

describe('| number and Intl.Segmenter text filters (paragraphs, sentences, words)', () => {
	it('formats numbers via Intl.NumberFormat(@language) across decimals, percent, compact, currency, sign, and null propagation', async () => {
		const source = [
			'plain={{ 92450 | number }}',
			'dec={{ 4.5 | number: 2 }}',
			'neg_zero={{ -0 | number }}',
			'pct={{ 0.724 | number: 1, style: "percent" }}',
			'compact={{ 1250000 | number: style: "compact" }}',
			'usd={{ 1299.5 | number: currency: "USD" }}',
			'usd_compact={{ 2500000 | number: currency: "USD", style: "compact" }}',
			'signed={{ 1240 | number: sign: "always" }}',
			'str_num={{ "1024.5" | number: 2 }}',
			'vacuous={{ null | number | default: "NULL" }}|{{ "" | number | default: "NULL" }}|{{ @today | number | default: "NULL" }}|{{ 7d | number | default: "NULL" }}',
		].join('\n');

		const enRes = await renderRhizomeTemplate(source, {
			runQueries: async () => ({}),
			runtimeContext: { language: 'en-US' },
		});
		expect(enRes.ok).toBe(true);
		expect(enRes.markdown).toContain('plain=92,450');
		expect(enRes.markdown).toContain('dec=4.50');
		expect(enRes.markdown).toContain('neg_zero=0');
		expect(enRes.markdown).toContain('pct=72.4%');
		expect(enRes.markdown).toContain('compact=1.3M');
		expect(enRes.markdown).toContain('usd=$1,299.50');
		expect(enRes.markdown).toContain('usd_compact=$2.5M');
		expect(enRes.markdown).toContain('signed=+1,240');
		expect(enRes.markdown).toContain('str_num=1,024.50');
		expect(enRes.markdown).toContain('vacuous=NULL|NULL|NULL|NULL');

		const deRes = await renderRhizomeTemplate('{{ 92450.5 | number: 2 }}', {
			runQueries: async () => ({}),
			runtimeContext: { language: 'de-DE' },
		});
		expect(deRes.ok).toBe(true);
		expect(deRes.markdown).toBe('92.450,50');
	});

	it('rejects invalid | number arguments with actionable diagnostics', async () => {
		const styleCurr = await renderRhizomeTemplate('{{ 10 | number: style: "currency" }}', {
			runQueries: async () => ({}),
		});
		expect(styleCurr.ok).toBe(false);
		expect(
			`${styleCurr.diagnostics[0]?.issue ?? ''} ${styleCurr.diagnostics[0]?.hint ?? ''}`,
		).toContain('currency: "USD"');

		for (const bad of [
			'{{ 10 | number: -1 }}',
			'{{ 10 | number: 21 }}',
			'{{ 10 | number: 1.5 }}',
			'{{ 10 | number: "2" }}',
			'{{ 10 | number: currency: "DOLLARS" }}',
			'{{ 10 | number: currency: "USD", style: "percent" }}',
			'{{ 10 | number: currency: "USD", style: "decimal" }}',
			'{{ 10 | number: sign: "never" }}',
		]) {
			const res = await renderRhizomeTemplate(bad, { runQueries: async () => ({}) });
			expect(res.ok, `Expected '${bad}' to fail Pass-1 validation`).toBe(false);
		}
	});

	it('segments paragraphs, sentences, and words across locales while ignoring .rhizome-icon spans', async () => {
		const md = '  First paragraph. Second sentence!  \n\n   \nThird paragraph here. ';
		expect(paragraphsFilter(md)).toEqual([
			'First paragraph. Second sentence!',
			'Third paragraph here.',
		]);
		expect(sentencesFilter(md)).toEqual([
			'First paragraph.',
			'Second sentence!',
			'Third paragraph here.',
		]);
		expect(wordsFilter('Hello, world! 42 items.')).toEqual(['Hello', 'world', '42', 'items']);
		expect(paragraphsFilter(null)).toEqual([]);
		expect(sentencesFilter('')).toEqual([]);
		expect(wordsFilter([])).toEqual([]);

		const withIcon =
			'Alpha<span class="rhizome-icon rhizome-icon-accent" aria-hidden="true"><svg viewBox="0 0 24 24"><text>ignoredsvgword</text></svg></span>Beta';
		expect(stripRhizomeIconSpans(withIcon)).toBe('Alpha Beta');
		expect(wordsFilter(withIcon)).toEqual(['Alpha', 'Beta']);

		const unclosedIcon = 'Before <span class="rhizome-icon">Trailing words preserved';
		expect(wordsFilter(unclosedIcon)).toContain('Trailing');
		expect(wordsFilter(unclosedIcon)).toContain('preserved');

		const jaRes = await renderRhizomeTemplate(
			'{{ "吾輩は猫である。名前はまだ無い。" | sentences | json }}|{{ ["One two", "Three"] | words | size }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { language: 'ja' },
			},
		);
		expect(jaRes.ok).toBe(true);
		expect(jaRes.markdown).toBe('["吾輩は猫である。","名前はまだ無い。"]|3');

		const inlineWords = evaluateInlineRhizomeExpression(
			'"Quick brown fox" | words | size',
			null,
		);
		expect(inlineWords.ok).toBe(true);
		if (inlineWords.ok) {
			expect(inlineWords.markdown).toBe('3');
		}
	});
});
