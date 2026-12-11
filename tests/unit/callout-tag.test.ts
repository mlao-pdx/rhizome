import { describe, expect, it } from 'vitest';
import {
	buildTemplateExplainPlanCallout,
	formatCalloutBlockMarkdown,
	parseRhizomeTemplatePass1Async,
	renderRhizomeTemplate,
} from '../../src/core/templates';

describe('{% callout %} ... {% endcallout %} block tag', () => {
	it('renders default, titled, foldable, empty-body, multi-line, nested, and {% rhizome %} callouts', async () => {
		expect(formatCalloutBlockMarkdown('tip', 'Pro tip', 'open', '')).toBe('> [!tip]+ Pro tip');
		expect(formatCalloutBlockMarkdown('', '', null, '')).toBe('> [!note]');

		const source = [
			'{% callout -%}{%- endcallout %}',
			'===',
			'{% callout "warning", "Read carefully", fold: "open" -%}First line',
			'',
			'Second line{%- endcallout %}',
			'===',
			'{% callout "info", "Outer", fold: "closed" -%}{%- callout "tip", "Inner" -%}Deep text',
			'',
			'More deep{%- endcallout -%}{%- endcallout %}',
			'===',
			'{% rhizome',
			'callout "success", ("All " | append: 3 | append: " checks passed")',
			'  echo "Everything green"',
			'endcallout %}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, { runQueries: async () => ({}) });
		expect(res.ok).toBe(true);
		expect(res.markdown).toBe(
			[
				'> [!note]',
				'===',
				'> [!warning]+ Read carefully',
				'> First line',
				'>',
				'> Second line',
				'===',
				'> [!info]- Outer',
				'> > [!tip] Inner',
				'> > Deep text',
				'> >',
				'> > More deep',
				'===',
				'> [!success] All 3 checks passed',
				'> Everything green',
			].join('\n'),
		);
	});

	it('includes {% callout %} in template explain outlines and reports INVALID_CALLOUT_TAG_ARGS / unclosed errors', async () => {
		const sampleSrc = '{% callout "tip", "Summary" %}{{ "Hello" }}{% endcallout %}';
		const parsed = await parseRhizomeTemplatePass1Async(sampleSrc);
		const renderRes = await renderRhizomeTemplate(sampleSrc, { runQueries: async () => ({}) });
		const plan = buildTemplateExplainPlanCallout({
			source: sampleSrc,
			parsed,
			renderResult: renderRes,
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(plan.calloutMarkdown).toContain(
			'**Emit callout block**: Opens `{% callout "tip", "Summary" %}`',
		);
		expect(plan.calloutMarkdown).toContain('Outputs `{{ "Hello" }}`');

		const badFoldPlus = await renderRhizomeTemplate(
			'{% callout "tip", "Title", fold: "+" %}body{% endcallout %}',
			{ runQueries: async () => ({}) },
		);
		expect(badFoldPlus.ok).toBe(false);
		expect(badFoldPlus.diagnostics[0]?.code).toBe('INVALID_CALLOUT_TAG_ARGS');
		expect(badFoldPlus.diagnostics[0]?.hint).toContain('fold: "open"');

		const unquotedFold = await renderRhizomeTemplate(
			'{% callout "tip", "Title", fold: open %}body{% endcallout %}',
			{ runQueries: async () => ({}) },
		);
		expect(unquotedFold.ok).toBe(false);
		expect(unquotedFold.diagnostics[0]?.code).toBe('INVALID_CALLOUT_TAG_ARGS');
		expect(unquotedFold.diagnostics[0]?.hint).toContain('fold: "open"');

		for (const bad of [
			'{% callout "a", "b", "c" %}x{% endcallout %}',
			'{% callout "a", icon: "star" %}x{% endcallout %}',
			'{% callout "a" %}unclosed',
			'{% callout "a" %}x{% endcallout extra %}',
		]) {
			const errRes = await renderRhizomeTemplate(bad, { runQueries: async () => ({}) });
			expect(errRes.ok, `Expected '${bad}' to fail`).toBe(false);
		}

		// CalloutLocalEmitter shares BoundedEmitter's stringifyChunkWithBudget coercion
		const objParity = await renderRhizomeTemplate(
			'{{ @input }}|{% callout "note" %}{{ @input }}{% endcallout %}',
			{ runQueries: async () => ({}) },
		);
		expect(objParity.ok).toBe(true);
		expect(objParity.markdown).toBe('[object Object]|> [!note]\n> [object Object]');
	});
});
