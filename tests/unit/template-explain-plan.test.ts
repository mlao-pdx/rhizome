import { describe, expect, it } from 'vitest';
import {
	buildTemplateExplainPlanCallout,
	formatHumanCharSize,
	formatNodeSizeBadge,
	parseRhizomeTemplatePass1Async,
	renderParsedRhizomeTemplate,
	RenderTelemetryCollector,
} from '../../src/core/templates';

describe('Template Walkthrough & Spec §§7.1-7.4 Rules', () => {
	it('formats B/KB/MB units with >= 500 step-up and scales [~...] badges by driving query ratio', () => {
		expect(formatHumanCharSize(499)).toBe('499 B');
		expect(formatHumanCharSize(500)).toBe('0.5 KB');
		expect(formatHumanCharSize(12_700)).toBe('12.4 KB');
		expect(formatHumanCharSize(511_900)).toBe('499.9 KB');
		expect(formatHumanCharSize(512_000)).toBe('0.5 MB');

		expect(formatNodeSizeBadge(100, 1_000, 1)).toBe('');
		expect(formatNodeSizeBadge(100, 1_000, 10)).toBe(' [~1 KB]');
	});

	it('renders Summary + 1.-numbered Steps + Things to Check, summarizes loops once, expands Simple partials on 1st call & collapses 2nd+, expands Complex partials on 2nd+ calls, and checks caller scope, shadowing, & null @template.*', async () => {
		const files = new Map<string, string>([
			[
				'Rhizome/partials/card.md',
				'```rhizome\n- {{ item.file.basename }} (leak={{ outer_secret | default: "" }} typo={{ non_existent_global | default: "" }})\n{% assign "shadow" as shadow_var %}\n{% frontmatter "touched" as status %}\n```',
			],
			[
				'Rhizome/partials/complex.md',
				'```rhizome\n{% if flag %}{{ @template.file.basename }}{% endif %}\n```',
			],
		]);
		const source = [
			'{% assign "hidden" as outer_secret %}',
			'{% assign "outer" as shadow_var %}',
			'{% query items %}#item{% endquery %}',
			'{% heading 2 %}',
			'{{ "Section" | heading }}',
			'{% for row in query.items %}',
			'  {% render "card", row as item %}',
			'{% endfor %}',
			'{% render "card", query.items[0] as item %}',
			'{% render "complex", true as flag %}',
			'{% render "complex", false as flag %}',
			'{% endheading %}',
		].join('\n');

		const parsed = await parseRhizomeTemplatePass1Async(
			source,
			undefined,
			async (p) => files.get(p) ?? null,
		);
		const telemetry = new RenderTelemetryCollector();
		const rows = Array.from({ length: 10 }, (_, idx) => ({
			file: { basename: `Item_${String(idx).padStart(2, '0')}_${'x'.repeat(50)}` },
		}));
		const renderRes = await renderParsedRhizomeTemplate(
			source,
			parsed,
			{ items: rows },
			{ headingLevel: 1, trigger: 'dynamicCodeblock', template: null },
			undefined,
			{ allowFailedQueries: true, telemetry },
		);

		const plan = buildTemplateExplainPlanCallout({
			source,
			parsed,
			renderResult: renderRes,
			runtimeContext: { headingLevel: 1, trigger: 'dynamicCodeblock', template: null },
			metricsByName: new Map([
				[
					'items',
					{
						matchedCount: 1_000,
						sampledCount: 10,
						baseStrideCount: 10,
						referentialTopUpCount: 0,
						downsampled: true,
						effectiveCutoff: 5_000,
						cutoffBound: false,
						exceedsProductionCutoff: true,
					},
				],
			]),
			waveByQueryName: new Map([['items', 1]]),
			lazyQueryNames: new Set(),
			telemetry,
		});

		expect(plan.hasWarnings).toBe(true);
		expect(plan.calloutMarkdown).toContain('> [!warning]- Template Walkthrough');
		expect(plan.calloutMarkdown).toContain('1 query exceeds production cutoff');
		expect(plan.calloutMarkdown).toContain('> **Summary**');
		expect(plan.calloutMarkdown).toContain('> **Steps**');
		expect(plan.calloutMarkdown).toContain('> **Things to Check**');
		// Loop appears ONCE statically with scaled [~...] badge
		expect(
			plan.calloutMarkdown.match(/\*\*Loop `\{% for row in query\.items %\}`\*\*/g),
		).toHaveLength(1);
		expect(plan.calloutMarkdown).toMatch(
			/\*\*Loop `\{% for row in query\.items %\}`\*\* \[~\d/,
		);
		// Nested isolated scope callout indented at childIndent under 1. Render partial
		expect(plan.calloutMarkdown).toContain(
			'[!abstract]- Partial [[Rhizome/partials/card.md]] (isolated scope)',
		);
		expect(plan.calloutMarkdown).toContain(
			'References caller variable(s) `outer_secret` without passing them via `{% render %}`; they evaluate to `null` inside this partial.',
		);
		expect(plan.calloutMarkdown).not.toContain('nil');
		expect(plan.calloutMarkdown).not.toContain('unbound outer: `non_existent_global`');
		expect(plan.calloutMarkdown).toContain('`shadow_var` shadow an outer variable');
		// 2nd Simple partial call collapses to 1-line summary
		expect(plan.calloutMarkdown).toContain('repeat call #2');
		// Complex partial expands on BOTH 1st and 2nd static occurrences and flags null `@template.*`
		expect(
			plan.calloutMarkdown.match(
				/\[!abstract\]- Partial \[\[Rhizome\/partials\/complex\.md\]\] \(isolated scope\)/g,
			),
		).toHaveLength(2);
		expect(plan.calloutMarkdown).toContain('**Null `@template` Read**');
	});

	it('inverts {% layout %} frames, supports anonymous {% block %} child content & non-orphan {% capture %}, flags orphaned named-only layout content, floats Things to Check first on failure, and force-expands failing 2nd+ {% render %} call sites', async () => {
		const files = new Map<string, string>([
			[
				'Rhizome/layouts/named-only.md',
				'```rhizome\n# Frame\n{% block header %}Default Header{% endblock %}\n{% block body %}{% endblock %}\n```',
			],
			[
				'Rhizome/layouts/anon-slot.md',
				'```rhizome\n# Wrapper\n{% block %}{% endblock %}\n```',
			],
		]);

		const layoutSource = [
			"{% layout 'named-only' %}",
			'Orphaned text outside any named block!',
			'{% block body %}Overridden Body{% endblock %}',
		].join('\n');
		const parsedLayout = await parseRhizomeTemplatePass1Async(
			layoutSource,
			undefined,
			async (p) => files.get(p) ?? null,
		);
		const layoutRender = await renderParsedRhizomeTemplate(
			layoutSource,
			parsedLayout,
			{},
			undefined,
			undefined,
			{ allowFailedQueries: true },
		);
		const layoutPlan = buildTemplateExplainPlanCallout({
			source: layoutSource,
			parsed: parsedLayout,
			renderResult: layoutRender,
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(layoutPlan.hasWarnings).toBe(true);
		expect(layoutPlan.calloutMarkdown).toContain('**Orphaned child content**');
		expect(layoutPlan.calloutMarkdown).toContain(
			'**Layout slot `{% block %}` `header`** (renders layout default):',
		);
		expect(layoutPlan.calloutMarkdown).toContain(
			'**Layout slot `{% block %}` `body`** (overridden by child template):',
		);

		const anonSource = [
			"{% layout 'anon-slot' %}",
			'{% capture title_var %}Hello{% endcapture %}',
			'{{ title_var }} World',
		].join('\n');
		const parsedAnon = await parseRhizomeTemplatePass1Async(
			anonSource,
			undefined,
			async (p) => files.get(p) ?? null,
		);
		const anonRender = await renderParsedRhizomeTemplate(
			anonSource,
			parsedAnon,
			{},
			undefined,
			undefined,
			{ allowFailedQueries: true },
		);
		const anonPlan = buildTemplateExplainPlanCallout({
			source: anonSource,
			parsed: anonSource ? parsedAnon : parsedAnon,
			renderResult: anonRender,
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(anonPlan.hasWarnings).toBe(false);
		expect(anonPlan.calloutMarkdown).not.toContain('Orphaned child content');
		expect(anonPlan.calloutMarkdown).toContain(
			'**Layout slot `{% block %}` *(anonymous)*** (overridden by child template):',
		);
		expect(anonPlan.calloutMarkdown).toContain('Outputs `{{ title_var }}`');

		// Force-expand 2nd Simple {% render %} call site when runtime error occurs inside it, with Things to Check floated first
		const simpleBoomFiles = new Map<string, string>([
			['Rhizome/partials/simple-boom.md', '```rhizome\n{{ start_d..end_d }}\n```'],
		]);
		const fail2Source = [
			"{% render 'simple-boom', '2026-10-01' as start_d, '2026-10-05' as end_d %}",
			"{% render 'simple-boom', '2026-10-05' as start_d, '2026-10-01' as end_d %}",
		].join('\n');
		const parsedFail2 = await parseRhizomeTemplatePass1Async(
			fail2Source,
			undefined,
			async (p) => simpleBoomFiles.get(p) ?? null,
		);
		const telemetry = new RenderTelemetryCollector();
		const errRes = await renderParsedRhizomeTemplate(
			fail2Source,
			parsedFail2,
			{},
			undefined,
			undefined,
			{ allowFailedQueries: true, telemetry },
		);
		expect(errRes.ok).toBe(false);
		const errPlan = buildTemplateExplainPlanCallout({
			source: fail2Source,
			parsed: parsedFail2,
			renderResult: errRes,
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
			telemetry,
			fileSources: parsedFail2.env.fileSources,
		});
		expect(errPlan.calloutMarkdown).toContain(
			'> [!danger]+ Template Walkthrough — `TEMPLATE_RENDER_ERROR` (Failed)',
		);
		expect(errPlan.calloutMarkdown.indexOf('**Things to Check**')).toBeLessThan(
			errPlan.calloutMarkdown.indexOf('**Summary**'),
		);
		expect(errPlan.calloutMarkdown).toContain(
			'expanded: runtime error occurred inside this call site',
		);

		// Missing pinned `fromPath`, static query inside `{% if %}`, and `LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING`
		const interactiveFiles = new Map<string, string>([
			[
				'Rhizome/layouts/prompted.md',
				'```rhizome\n{% prompt text: "" as name %}{% block b %}{% endblock %}\n```',
			],
		]);
		const warnSrc =
			"{% layout 'prompted' %}\n{% assign @input.name as x %}\n{% block b %}{% if true %}{% query inner %}#tag{% endquery %}{% endif %}{{ this.file.basename }}{% endblock %}";
		const parsedWarn = await parseRhizomeTemplatePass1Async(
			warnSrc,
			undefined,
			async (p) => interactiveFiles.get(p) ?? null,
		);
		const warnRender = await renderParsedRhizomeTemplate(warnSrc, parsedWarn, { inner: [] });
		const warnPlan = buildTemplateExplainPlanCallout({
			source: warnSrc,
			parsed: parsedWarn,
			renderResult: warnRender,
			metricsByName: new Map(),
			waveByQueryName: new Map([['inner', 1]]),
			lazyQueryNames: new Set(),
			pinnedFromPath: 'Projects/Missing.md',
			pinnedFromMissing: true,
		});
		expect(warnPlan.hasWarnings).toBe(true);
		expect(warnPlan.calloutMarkdown).toContain('**Missing Pinned Host**');
		expect(warnPlan.calloutMarkdown).toContain('Projects/Missing.md');
		expect(warnPlan.calloutMarkdown).toContain('LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING');
		expect(warnPlan.calloutMarkdown).toContain('**Unconditional Query Placement**');
	});

	it('explains flatten, avg, min, max, group, cumulative, window, and content without flagging item-scoped expressions as outer caller leaks', async () => {
		const files = new Map<string, string>([
			[
				'Rhizome/partials/summary.md',
				[
					'```rhizome',
					'{{ rows | group: status, sum: hours, avg: hours as mean | table }}',
					'{{ rows | cumulative: sum: hours as running | window | size }}',
					'{{ rows | content: selector_field | size }}',
					'{{ rows | map: tags | flatten | size }}|{{ rows | avg: hours }}|{{ rows | min: hours }}|{{ rows | max: hours }}',
					'```',
				].join('\n'),
			],
		]);
		const source = [
			'{% assign 999 as hours %}',
			'{% assign "outer" as status %}',
			'{% assign "## Intro" as selector_field %}',
			'{% query tasks %}#task{% endquery %}',
			'{{ query.tasks | sort: .(Frodo > (Setup | Climax)) desc | size }}',
			'{{ this.(Frodo > (Setup | Climax)) }}',
			'{% render "summary", query.tasks as rows %}',
		].join('\n');

		const parsed = await parseRhizomeTemplatePass1Async(
			source,
			undefined,
			async (p) => files.get(p) ?? null,
		);
		const renderRes = await renderParsedRhizomeTemplate(source, parsed, {
			tasks: [{ status: 'open', hours: 5, tags: ['a', 'b'] }],
		});
		expect(renderRes.ok).toBe(true);

		const plan = buildTemplateExplainPlanCallout({
			source,
			parsed,
			renderResult: renderRes,
			metricsByName: new Map(),
			waveByQueryName: new Map([['tasks', 1]]),
			lazyQueryNames: new Set(),
		});

		expect(plan.hasWarnings).toBe(false);
		expect(plan.calloutMarkdown).not.toContain('Isolated Partial Scope');
		expect(plan.calloutMarkdown).toContain(
			'the `.Frodo` property under contexts `Setup` or `Climax` desc',
		);
		expect(plan.calloutMarkdown).toContain(
			'(the `.Frodo` property under contexts `Setup` or `Climax` on `this`)',
		);
		expect(plan.calloutMarkdown).toContain('Groups items');
		expect(plan.calloutMarkdown).toContain('Enriches each item with running step metrics');
		expect(plan.calloutMarkdown).toContain('Pins `@prev` and `@next` neighbor references');
		expect(plan.calloutMarkdown).toContain(
			'Reads Markdown note content without YAML frontmatter',
		);
		expect(plan.calloutMarkdown).toContain('Unwraps nested arrays');
		expect(plan.calloutMarkdown).toContain('averages');
		expect(plan.calloutMarkdown).toContain('finds minimum');
		expect(plan.calloutMarkdown).toContain('finds maximum');
	});
});
