import { describe, expect, it } from 'vitest';
import { initEngineConfig } from '../../src/core/search';
import {
	analyzeRhizomeCodeBlock,
	clampHeadingLevel,
	groupFilter,
	headingFilter,
	parseArgListFromString,
	parseHeadingLevelSpec,
	pickFilter,
	renderRhizomeTemplate,
	resolveCodeBlockHeadingLevel,
	resolveHeadingLevel,
	TemporalDrop,
} from '../../src/core/templates';

describe('Liquid heading filter and {% heading <Expr> %} block tag', () => {
	describe('parseHeadingLevelSpec, resolveHeadingLevel, and clampHeadingLevel', () => {
		it('parses valid level specifiers (1..6, promote, demote) and rejects invalid values', () => {
			for (const n of [1, 2, 3, 4, 5, 6] as const) {
				expect(parseHeadingLevelSpec(n)).toBe(n);
				expect(parseHeadingLevelSpec(String(n))).toBe(n);
				expect(parseHeadingLevelSpec(`"${n}"`)).toBe(n);
			}
			expect(parseHeadingLevelSpec('promote')).toBe('promote');
			expect(parseHeadingLevelSpec('PROMOTE')).toBe('promote');
			expect(parseHeadingLevelSpec('demote')).toBe('demote');
			expect(parseHeadingLevelSpec('Demote')).toBe('demote');

			expect(parseHeadingLevelSpec(0)).toBeNull();
			expect(parseHeadingLevelSpec(7)).toBeNull();
			expect(parseHeadingLevelSpec(-1)).toBeNull();
			expect(parseHeadingLevelSpec('+2')).toBeNull();
			expect(parseHeadingLevelSpec('-2')).toBeNull();
			expect(parseHeadingLevelSpec('invalid')).toBeNull();
			expect(parseHeadingLevelSpec(null)).toBeNull();
		});

		it('resolves unclamped relative/absolute levels and clamps emitted ATX levels to 1..6', () => {
			expect(resolveHeadingLevel(2, null)).toBe(2);
			expect(resolveHeadingLevel(2, 4)).toBe(4);
			expect(resolveHeadingLevel(2, 'promote')).toBe(1);
			expect(resolveHeadingLevel(2, 'demote')).toBe(3);
			expect(resolveHeadingLevel(0, 'demote')).toBe(1);
			expect(resolveHeadingLevel(0, 'promote')).toBe(-1);
			expect(resolveHeadingLevel(6, 'demote')).toBe(7);

			expect(clampHeadingLevel(-3)).toBe(1);
			expect(clampHeadingLevel(0)).toBe(1);
			expect(clampHeadingLevel(1)).toBe(1);
			expect(clampHeadingLevel(6)).toBe(6);
			expect(clampHeadingLevel(9)).toBe(6);
		});
	});

	describe('resolveCodeBlockHeadingLevel', () => {
		const headings = [
			{ level: 1, position: { start: { line: 2 } } },
			{ level: 3, position: { start: { line: 8 } } },
			{ level: 2, position: { start: { line: 20 } } },
		];

		it('returns 0 when no heading precedes lineStart or when inputs are empty', () => {
			expect(resolveCodeBlockHeadingLevel(null, 10)).toBe(0);
			expect(resolveCodeBlockHeadingLevel(undefined, 10)).toBe(0);
			expect(resolveCodeBlockHeadingLevel([], 10)).toBe(0);
			expect(resolveCodeBlockHeadingLevel(headings, 0)).toBe(0);
			expect(resolveCodeBlockHeadingLevel(headings, 2)).toBe(0);
		});

		it('returns the level of the closest heading strictly preceding lineStart', () => {
			expect(resolveCodeBlockHeadingLevel(headings, 3)).toBe(1);
			expect(resolveCodeBlockHeadingLevel(headings, 8)).toBe(1);
			expect(resolveCodeBlockHeadingLevel(headings, 9)).toBe(3);
			expect(resolveCodeBlockHeadingLevel(headings, 20)).toBe(3);
			expect(resolveCodeBlockHeadingLevel(headings, 25)).toBe(2);
		});
	});

	describe('headingFilter on scalars, vacuous inputs, line breaks, and inline concatenation', () => {
		it('returns empty string for vacuous inputs and ignores FORBIDDEN_KEYS', () => {
			expect(headingFilter(null)).toBe('');
			expect(headingFilter(undefined)).toBe('');
			expect(headingFilter('')).toBe('');
			expect(headingFilter('   \n\t  ')).toBe('');
			expect(headingFilter([])).toBe('');
			expect(headingFilter([null, undefined, '', [], {}])).toBe('');
			expect(headingFilter({})).toBe('');
			expect(headingFilter({ Title: 'IgnoredPlainRecord' })).toBe('');
		});

		it('formats scalars, TemporalDrop values, and normalizes internal newlines onto a single heading line', () => {
			const drop = new TemporalDrop({
				start: Date.UTC(2026, 9, 15, 0, 0, 0, 0),
				end: Date.UTC(2026, 9, 16, 0, 0, 0, 0),
				grain: 'day',
				isRange: false,
				timeZone: 'UTC',
				referenceTimeMs: Date.UTC(2026, 9, 15, 0, 0, 0, 0),
				raw: '2026-10-15',
			});

			expect(headingFilter('Overview')).toBe('\n# Overview\n');
			expect(headingFilter('Overview', parseArgListFromString('level: 3'))).toBe(
				'\n### Overview\n',
			);
			expect(headingFilter(42, parseArgListFromString('level: 2'))).toBe('\n## 42\n');
			expect(headingFilter(true, parseArgListFromString('level: 4'))).toBe('\n#### true\n');
			expect(headingFilter(drop, parseArgListFromString('level: 5'))).toBe(
				'\n##### 2026-10-15\n',
			);
			expect(
				headingFilter(
					'Line 1\nLine 2\r\nLine 3\rLine 4',
					parseArgListFromString('level: 2'),
				),
			).toBe('\n## Line 1 Line 2 Line 3 Line 4\n');
		});

		it('guarantees leading and trailing newlines so inline template usage never concatenates onto surrounding text', async () => {
			const rendered = await renderRhizomeTemplate(
				'Intro text{{ "Section Title" | heading }}Body paragraph',
				{
					runQueries: async () => ({}),
					runtimeContext: { headingLevel: 2 },
				},
			);

			expect(rendered.ok).toBe(true);
			expect(rendered.markdown).toBe('Intro text\n## Section Title\nBody paragraph');
		});

		it('is pure and never mutates the ambient heading level across consecutive filter calls', async () => {
			const rendered = await renderRhizomeTemplate(
				[
					'{{ "BaseBefore" | heading }}',
					'{{ "DemotedOnce" | heading: level: "demote" }}',
					'{{ "PromotedOnce" | heading: level: "promote" }}',
					'{{ "ExplicitFive" | heading: level: 5 }}',
					'{{ "BaseAfter" | heading }}',
				].join(''),
				{
					runQueries: async () => ({}),
					runtimeContext: { headingLevel: 2 },
				},
			);

			expect(rendered.ok).toBe(true);
			expect(rendered.markdown).toBe(
				[
					'\n## BaseBefore\n',
					'\n### DemotedOnce\n',
					'\n# PromotedOnce\n',
					'\n##### ExplicitFive\n',
					'\n## BaseAfter\n',
				].join(''),
			);
		});
	});

	describe('headingFilter on group buckets, Missing value headings, and H6-to-list fallback', () => {
		const tasks = [
			{
				file: { basename: 'Task A' },
				properties: { status: 'open', priority: 'high', area: 'core' },
			},
			{
				file: { basename: 'Task B' },
				properties: { status: 'open', priority: 'low', area: 'ui' },
			},
			{
				file: { basename: 'Task C' },
				properties: { status: null, priority: 'high', area: 'core' },
			},
		];

		it('renders 1-level group buckets as headings without (size) badges and uses Missing value for vacuous bucket names', () => {
			const grouped = groupFilter(tasks, parseArgListFromString('properties.status'));

			expect(
				headingFilter(
					grouped,
					parseArgListFromString('file.basename, level: 2, markers: "1."'),
				),
			).toBe(
				['', '## open', '1. Task A', '2. Task B', '## Missing value', '1. Task C', ''].join(
					'\n',
				),
			);
		});

		it('advances nested group levels starting from H1 when initial headingLevel is 0', () => {
			const multiGrouped = groupFilter(
				tasks,
				parseArgListFromString('properties.status, properties.priority'),
			);

			expect(headingFilter(multiGrouped, parseArgListFromString('file.basename'))).toBe(
				[
					'',
					'# open',
					'## high',
					'- Task A',
					'## low',
					'- Task B',
					'# Missing value',
					'## high',
					'- Task C',
					'',
				].join('\n'),
			);
		});

		it('automatically transitions nested group subtrees beyond H6 into list rendering', () => {
			const threeLevel = groupFilter(
				tasks,
				parseArgListFromString('properties.status, properties.priority, properties.area'),
			);

			expect(
				headingFilter(
					threeLevel,
					parseArgListFromString('file.basename, level: 5, markers: ["1.", "-"]'),
				),
			).toBe(
				[
					'',
					'##### open',
					'###### high',
					'1. core (1)',
					'  - Task A',
					'###### low',
					'1. ui (1)',
					'  - Task B',
					'##### Missing value',
					'###### high',
					'1. core (1)',
					'  - Task C',
					'',
				].join('\n'),
			);
		});
	});

	describe('headingFilter on scalar projections, retired plain-record decomposition, and pick sub-pipelines', () => {
		const books = [
			{
				file: { basename: 'Dune' },
				properties: { author: 'Frank Herbert', rating: 5 },
			},
			{
				file: { basename: 'Neuromancer' },
				properties: { author: 'William Gibson', rating: 4.5 },
			},
		];

		it('renders 1-expr projected object arrays as headings, ignores plain records without GroupByBucket shape, and rejects retired as aliases on | heading', async () => {
			expect(headingFilter(books, parseArgListFromString('file.basename, level: 2'))).toBe(
				['', '## Dune', '## Neuromancer', ''].join('\n'),
			);

			expect(
				headingFilter(
					books,
					parseArgListFromString(
						'(file.basename | append: " — " | append: properties.author), level: 3',
					),
				),
			).toBe(
				['', '### Dune — Frank Herbert', '### Neuromancer — William Gibson', ''].join('\n'),
			);

			// Plain records and nested arrays without GroupByBucket shape are ignored by | heading
			expect(headingFilter({ Author: 'Frank Herbert', Meta: { Year: 1965 } })).toBe('');
			expect(headingFilter([['Group One', 'Item 1']])).toBe('');

			const picked = pickFilter(
				{ title: 'Chapter 1' },
				parseArgListFromString('(title | heading: level: 2) as title'),
			) as {
				title?: string;
			};
			expect(picked.title).toBe('\n## Chapter 1\n');

			// Unquoted property identifiers named `promote` or `demote` are valid leaf projections
			const propNamedItems = [{ promote: 'Alpha Section' }, { promote: 'Beta Section' }];
			const propNamedRes = await renderRhizomeTemplate(
				'{%- query items -%}#item{%- endquery -%}{{ query.items | heading: promote, level: 2 }}',
				{ runQueries: async () => ({ items: propNamedItems }) },
			);
			expect(propNamedRes.ok).toBe(true);
			expect(propNamedRes.markdown).toBe('\n## Alpha Section\n## Beta Section\n');

			const rejectedAs = await renderRhizomeTemplate(
				'{{ query.books | heading: file.basename as Title }}',
				{ runQueries: async () => ({ books }) },
			);
			expect(rejectedAs.ok).toBe(false);
			expect(rejectedAs.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		});
	});

	describe('{% heading <Expr> %} ... {% endheading %} block tag', () => {
		it('scopes heading level changes, supports nested "promote"/"demote" with post-H6 list fallback, and restores unclamped level on exit', async () => {
			const template = [
				'{%- assign 1 as base -%}',
				'{{- "RootAt6" | heading -}}',
				'{%- heading "demote" -%}',
				'{{- "DemotedTo7List" | heading -}}',
				'{{- ["OrderedA", "OrderedB"] | heading: markers: "1." -}}',
				'{%- heading "demote" -%}',
				'{{- "DemotedTo8List" | heading -}}',
				'{%- heading "promote" -%}',
				'{{- "PromotedBackTo7List" | heading -}}',
				'{%- endheading -%}',
				'{%- endheading -%}',
				'{%- endheading -%}',
				'{%- heading "promote" -%}',
				'{{- "PromotedFrom6To5" | heading -}}',
				'{%- heading (base + 1) -%}',
				'{{- "PinnedTo2" | heading -}}',
				'{%- endheading -%}',
				'{{- "RestoredTo5" | heading -}}',
				'{%- endheading -%}',
				'{{- "RestoredTo6" | heading -}}',
			].join('');

			const result = await renderRhizomeTemplate(template, {
				runQueries: async () => ({}),
				runtimeContext: { headingLevel: 6 },
			});

			expect(result.ok).toBe(true);
			expect(result.markdown).toBe(
				[
					'\n###### RootAt6\n',
					'\n- DemotedTo7List\n',
					'\n1. OrderedA\n2. OrderedB\n',
					'\n- DemotedTo8List\n',
					'\n- PromotedBackTo7List\n',
					'\n##### PromotedFrom6To5\n',
					'\n## PinnedTo2\n',
					'\n##### RestoredTo5\n',
					'\n###### RestoredTo6\n',
				].join(''),
			);
		});

		it('propagates active heading level into {% render %} partials and {% layout %} files and extracts nested {% query %} blocks', async () => {
			const files: Record<string, string> = {
				'Templates/layouts/wrapper.md':
					'```rhizome\n{{ "LayoutHeader" | heading }}{% heading "demote" %}{% block %}{% endblock %}{% endheading %}{{ "LayoutFooter" | heading }}\n```',
				'Templates/partials/section.md':
					'```rhizome\n{{ "PartialHeader" | heading }}{% heading "demote" %}{{ query.items | heading: file.basename }}{% endheading %}\n```',
			};

			const source = [
				'{% layout "wrapper" %}',
				'{% query items %}#item{% endquery %}',
				'{{ "BodyHeader" | heading }}',
				'{% heading "demote" %}',
				'{% render "section" %}',
				'{% endheading %}',
				'{{ "BodyAfterPartial" | heading }}',
			].join('');

			const result = await renderRhizomeTemplate(source, {
				folders: {
					rhizomeFolder: 'Templates',
				},
				readTemplateFile: async (path) => files[path] ?? null,
				runQueries: async (queries) => {
					expect(queries).toHaveProperty('items', '#item');
					return {
						items: [{ file: { basename: 'Leaf Item' } }],
					};
				},
				runtimeContext: { headingLevel: 1 },
			});

			expect(result.ok).toBe(true);
			expect(result.markdown).toBe(
				[
					'\n# LayoutHeader\n',
					'\n# BodyHeader\n',
					'\n## PartialHeader\n',
					'\n### Leaf Item\n',
					'\n# BodyAfterPartial\n',
					'\n# LayoutFooter\n',
				].join(''),
			);
		});

		it('emits Pass 1 diagnostics for invalid {% heading %} arguments, unclosed blocks, and unexpected {% endheading %} arguments', async () => {
			const missingArg = await renderRhizomeTemplate('{% heading %}text{% endheading %}', {
				runQueries: async () => ({}),
			});
			expect(missingArg.ok).toBe(false);
			expect(missingArg.diagnostics[0]?.code).toBe('INVALID_HEADING_TAG_ARGS');

			const invalidLevel = await renderRhizomeTemplate(
				'{% heading 7 %}text{% endheading %}',
				{
					runQueries: async () => ({}),
				},
			);
			expect(invalidLevel.ok).toBe(false);
			expect(invalidLevel.diagnostics[0]?.code).toBe('INVALID_HEADING_TAG_ARGS');

			const extraArgs = await renderRhizomeTemplate(
				'{% heading 2, 3 %}text{% endheading %}',
				{
					runQueries: async () => ({}),
				},
			);
			expect(extraArgs.ok).toBe(false);
			expect(extraArgs.diagnostics[0]?.code).toBe('INVALID_HEADING_TAG_ARGS');

			const unclosed = await renderRhizomeTemplate(
				'{% heading "demote" %}{{ "A" | heading }}',
				{
					runQueries: async () => ({}),
				},
			);
			expect(unclosed.ok).toBe(false);
			expect(unclosed.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');

			const endWithArgs = await renderRhizomeTemplate(
				'{% heading 2 %}text{% endheading extra %}',
				{
					runQueries: async () => ({}),
				},
			);
			expect(endWithArgs.ok).toBe(false);
			expect(endWithArgs.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		});

		it('highlights heading and endheading as liquid-keyword and quoted "promote"/"demote" as liquid-string in analyzeRhizomeCodeBlock', () => {
			const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
			if (!cfgRes.ok) throw new Error('Expected valid engine config');
			const src =
				'{% heading "demote" %}{% heading "promote" %}{% endheading %}{% endheading %}';
			const analysis = analyzeRhizomeCodeBlock(src, cfgRes.config, Date.now());
			expect(analysis.diagnostics).toHaveLength(0);

			const keywordTexts = analysis.tokens
				.filter((t) => t.kind === 'liquid-keyword')
				.map((t) => src.slice(t.startOffset, t.endOffset));
			expect(keywordTexts).toEqual(['heading', 'heading', 'endheading', 'endheading']);
		});
	});
});
