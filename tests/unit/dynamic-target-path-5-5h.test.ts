import { describe, expect, it } from 'vitest';
import { initEngineConfig } from '../../src/core/search';
import {
	buildTemplateExplainPlanCallout,
	parseRhizomeTemplatePass1,
	parseRhizomeTemplatePass1ForAnalysis,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
	RenderTelemetryCollector,
} from '../../src/core/templates';

const REF_MS = Date.UTC(2027, 2, 1, 12, 0, 0);
const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Engine config init failed');
const CFG = cfgRes.config;

async function evalTpl(
	source: string,
	trigger: 'dynamicCodeblock' | 'newNote' = 'dynamicCodeblock',
) {
	return renderRhizomeTemplate(source, {
		runQueries: async () => ({
			items: [
				{
					file: {
						path: 'A.md',
						name: 'A.md',
						basename: 'A',
						extension: 'md',
						folder: '',
					},
					properties: { col: 'Revenue', amt: 120 },
				},
				{
					file: {
						path: 'B.md',
						name: 'B.md',
						basename: 'B',
						extension: 'md',
						folder: '',
					},
					properties: { col: 'Cost', amt: 45 },
				},
			],
		}),
		runtimeContext: {
			referenceTimeMs: REF_MS,
			timeZone: 'UTC',
			resolvedConfig: CFG,
			trigger,
			isReactive: trigger === 'dynamicCodeblock',
			enableTargetStaging: trigger === 'newNote',
			sourcePath: 'Projects/Sheet.md',
		},
	});
}

describe('Chunk 5.5h — Dynamic TargetPath [<FilteredExpr>] Indexing & Static-Schema Guards (Template Syntax §2)', () => {
	it('evaluates dynamic [<FilteredExpr>] target segments across assign, mock, frontmatter, pick, cumulative, group, table, and list', async () => {
		// 1. Copy-on-write array element update + chained nested object/array writes in {% assign %}:
		const assignRes = await evalTpl(
			[
				'{%- assign [10, 20, 30] as orig -%}',
				'{%- assign orig as copy -%}',
				'{%- assign 1 as idx -%}',
				'{%- assign 99 as copy[idx] -%}',
				'{%- for d in [6, 12] -%}',
				'{%- assign (1..d | spawn) as dice[d] -%}',
				'{%- endfor -%}',
				'{%- assign "Q1 Total" as rawCol -%}',
				'{%- assign 42 as metrics[rawCol | lower | replace: " ", "_"][0] -%}',
				'orig={{ orig | json }}|copy={{ copy | json }}|d6={{ dice["6"].min }}..{{ dice["6"].max }}|d12={{ dice["12"].min }}..{{ dice["12"].max }}|m={{ metrics.q1_total["0"] }}',
			].join('\n'),
		);
		expect(assignRes.ok, JSON.stringify(assignRes.diagnostics)).toBe(true);
		if (assignRes.ok) {
			expect(assignRes.markdown).toBe(
				'orig=[10,20,30]|copy=[10,99,30]|d6=1..6|d12=1..12|m=42',
			);
		}

		// 2. Provenance of dynamic bracket assign in | drivers (`dice.6`, `dice.12`):
		const driversRes = await evalTpl(
			[
				'{%- for d in [6, 12] -%}',
				'{%- assign (1..d | spawn) as dice[d] -%}',
				'{%- endfor -%}',
				'{{ (dice["6"] + dice["12"]) | drivers }}',
			].join('\n'),
		);
		expect(driversRes.ok).toBe(true);
		if (driversRes.ok) {
			expect(driversRes.markdown).toContain('>dice.6</a>');
			expect(driversRes.markdown).toContain('>dice.12</a>');
		}

		// 3. {% frontmatter %} dynamic bracket writes (nested record + existing list element) in newNote mode:
		const fmRes = await evalTpl(
			[
				'{%- target "Projects/Out.md" -%}',
				'{%- assign "Sprint 4" as slot -%}',
				'{%- assign 1 as tagIdx -%}',
				'{%- frontmatter ["alpha", "beta", "gamma"] as labels -%}',
				'{%- frontmatter "updated" as labels[tagIdx] -%}',
				'{%- frontmatter 85 as scores[slot | lower | replace: " ", "_"] -%}',
				'{{ this.properties.labels | json }}',
			].join('\n'),
			'newNote',
		);
		expect(fmRes.ok, JSON.stringify(fmRes.diagnostics)).toBe(true);
		if (fmRes.ok) {
			expect(fmRes.markdown).toBe('["alpha","updated","gamma"]');
			expect(fmRes.frontmatter).toMatchObject({
				labels: ['alpha', 'updated', 'gamma'],
				scores: { sprint_4: 85 },
			});
		}

		// 4. Item-scoped dynamic [<FilteredExpr>] in pick, cumulative, group, and table:
		const projRes = await evalTpl(
			[
				'{%- query items -%}#x{%- endquery -%}',
				'{%- assign "total_amt" as rollCol -%}',
				'pick={{ query.items | pick: .amt as byType[.col | lower] | json }}',
				'cum={{ query.items | cumulative: sum: .amt as running[.col | lower] | map: running | json }}',
				'grp={{ query.items | group: .col, sum: .amt as stats[rollCol] | map: stats.total_amt | json }}',
				'{{ query.items | table: .amt as (.col | upper) }}',
			].join('\n'),
		);
		// Note: `as (.col | upper)` is NOT valid syntax; `as cols[.col | lower]` IS! Let's check valid syntax separately below:
		expect(projRes.ok).toBe(false);

		const validProjRes = await evalTpl(
			[
				'{%- query items -%}#x{%- endquery -%}',
				'{%- assign "total_amt" as rollCol -%}',
				'pick={{ query.items | pick: .amt as byType[.col | lower] | json }}',
				'cum={{ query.items | cumulative: sum: .amt as running[.col | lower] | map: running | json }}',
				'grp={{ query.items | group: .col, sum: .amt as stats[.col | lower] | map: stats | json }}',
			].join('\n'),
		);
		expect(validProjRes.ok, JSON.stringify(validProjRes.diagnostics)).toBe(true);
		if (validProjRes.ok) {
			expect(validProjRes.markdown).toContain(
				'pick=[{"byType":{"revenue":120}},{"byType":{"cost":45}}]',
			);
			expect(validProjRes.markdown).toContain('cum=[{"revenue":120},{"cost":165}]');
			expect(validProjRes.markdown).toContain('grp=[{"revenue":120},{"cost":45}]');
		}

		// 5. Nested | group preserves original input sequence @index across levels, and TemporalDrop coerces as a dynamic key:
		const nestedGrpAndTemporalRes = await evalTpl(
			[
				'{%- assign 99 as byDate[@today] -%}',
				'dt={{ byDate["2027-03-01"] }}',
				'idx={{ ["b", "a", "b"] | group: @item, (@index) | map: .groups | flatten | map: .name | json }}',
			].join('\n'),
		);
		expect(
			nestedGrpAndTemporalRes.ok,
			JSON.stringify(nestedGrpAndTemporalRes.diagnostics),
		).toBe(true);
		if (nestedGrpAndTemporalRes.ok) {
			expect(nestedGrpAndTemporalRes.markdown).toBe('dt=99\nidx=[0,2,1]');
		}
	});

	it('skips out-of-bounds array indices and invalid dynamic keys safely as no-ops with Things to Check notices (Template Syntax §2 rule 3)', async () => {
		const sampleSrc = [
			'{%- assign [10, 20] as arr -%}',
			'{%- assign 30 as arr[2] -%}',
			'{%- assign 40 as arr[-1] -%}',
			'{%- assign 50 as arr[0.5] -%}',
			'{%- assign 1 as obj[~1, 3~] -%}',
			'{%- assign 2 as obj[null] -%}',
			'{%- assign "__proto__" as k -%}',
			'{%- assign 3 as obj[k] -%}',
			'arr={{ arr | json }}|obj_unset={{ obj == null }}',
		].join('\n');

		const parsed = parseRhizomeTemplatePass1(sampleSrc);
		const telemetry = new RenderTelemetryCollector();
		const renderRes = await renderParsedRhizomeTemplate(
			sampleSrc,
			parsed,
			{},
			{
				referenceTimeMs: REF_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				isReactive: true,
			},
			undefined,
			{ telemetry },
		);
		expect(renderRes.ok, JSON.stringify(renderRes.diagnostics)).toBe(true);
		if (renderRes.ok) {
			expect(renderRes.markdown).toBe('arr=[10,20]|obj_unset=true');
		}

		const plan = buildTemplateExplainPlanCallout({
			source: sampleSrc,
			parsed,
			renderResult: renderRes,
			runtimeContext: { referenceTimeMs: REF_MS, timeZone: 'UTC', resolvedConfig: CFG },
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
			telemetry,
		});
		expect(plan.hasWarnings).toBe(true);
		expect(plan.calloutMarkdown).toMatch(/concat/i);

		// Pass-1 expression linting inside dynamic bracket [<FilteredExpr>] preserves exact line/col spans across tags and filters:
		const lintTag = parseRhizomeTemplatePass1ForAnalysis(
			'Line1\n{% assign 1 as x[@this.name] %}',
		);
		const tagDiag = lintTag.env.diagnostics[0];
		expect(tagDiag).toBeDefined();
		expect(tagDiag?.span?.startLine).toBe(2);
		expect(tagDiag?.span?.startColumn).toBeGreaterThanOrEqual(17);

		const lintFilter = parseRhizomeTemplatePass1ForAnalysis(
			'Line1\n{{ items | pick: .amt as x[100 + 20%] }}',
		);
		expect(lintFilter.env.diagnostics.some((d) => d.code === 'WARN_PERCENT_ADDITION')).toBe(
			true,
		);
		expect(lintFilter.env.diagnostics[0]?.span?.startLine).toBe(2);
	});

	it('rejects root-less as [expr] and dynamic TargetPath segments on all static-schema constructs at Pass 1', async () => {
		const staticConstructCases = [
			'{% assign 1 as [k] %}',
			'{% export 1 as pkg[k] %}',
			'{% import pkg.val as local[k] %}',
			'{% prompt text as field[k] %}',
			'{% suggest [1, 2] as choice[k] %}',
			'{{ items | lookup: other, .id as joined[k] }}',
			'{{ items | inside: containers as parent[k] }}',
			'{{ items | encloses: children as kids[k] }}',
			'{{ items | content: "*" as sec[k] }}',
			'{% render "card", 1 as param[k] %}',
			'{% layout "frame", 1 as slot[k] %}body{% endlayout %}',
		];

		for (const src of staticConstructCases) {
			const pass1 = parseRhizomeTemplatePass1(src);
			expect(
				pass1.env.diagnostics.some((d) => d.severity === 'error'),
				`Expected Pass-1 error for: ${src}`,
			).toBe(true);
		}
	});
});
