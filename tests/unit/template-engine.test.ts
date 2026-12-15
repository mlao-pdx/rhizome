import { describe, expect, it, vi } from 'vitest';
import { digestNormalizedDocument } from '../../src/core/cache/doc-digest';
import {
	createNormalizedFileInfo,
	initEngineConfig,
	normalizeObsidianMetadata,
	type NormalizedDocument,
} from '../../src/core/search';
import {
	DEFAULT_QUERY_CUTOFF,
	MAX_TEMPLATE_OUTPUT_CHARS,
	parseArgListFromString,
	parseQueryTagArgs,
	parseRhizomeTemplatePass1,
	parseRhizomeTemplatePass1Async,
	pickFilter,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
} from '../../src/core/templates';

describe('renderRhizomeTemplate, unified this/query/@* context, {% query %}, {% rhizome %}, and @loop', () => {
	it('batches multiple {% query %} blocks into a single runQueries call and binds results under query.<name> with zero inline tag emission', async () => {
		const runQueries = vi.fn(async (queries: Readonly<Record<string, string>>) => ({
			tasks: [{ file: { basename: 'Task A' } }, { file: { basename: 'Task B' } }],
			emptyList: [],
			_echo: Object.keys(queries),
		}));

		const template = [
			'{%- query tasks -%}',
			'  #task .status == "open"',
			'{%- endquery -%}',
			'{%- query emptyList -%}',
			'  #none',
			'{%- endquery -%}',
			'Tasks ({{ query.tasks.size }}):',
			'{% for item in query.tasks %}- {{ item.file.basename }}\n{% endfor %}',
			'Empty ({{ query.emptyList.size }})',
		].join('\n');

		const res = await renderRhizomeTemplate(template, { runQueries });
		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.queries).toHaveLength(2);
		expect(runQueries).toHaveBeenCalledTimes(1);
		expect(runQueries).toHaveBeenCalledWith({
			tasks: '\n  #task .status == "open"\n',
			emptyList: '\n  #none\n',
		});
		expect(res.markdown).toContain('Tasks (2):');
		expect(res.markdown).toContain('- Task A');
		expect(res.markdown).toContain('- Task B');
		expect(res.markdown).toContain('Empty (0)');
	});

	it('enforces the Unified Error Contract on query compilation/DAG failures in production and [] fallback in allowFailedQueries mode', async () => {
		const runQueries = vi.fn(async () => ({
			validQuery: [{ file: { basename: 'Note 1' } }],
		}));

		const template = [
			'{% query validQuery %}',
			'  #project',
			'{% endquery %}',
			'Count: {{ query.validQuery.size }}',
			'{% query brokenQuery %}',
			'  [invalid_syntax',
			'{% endquery %}',
			'After broken: {{ query.brokenQuery.size }}',
		].join('\n');

		const res = await renderRhizomeTemplate(template, { runQueries });
		expect(res.ok).toBe(false);
		expect(runQueries).not.toHaveBeenCalled();
		expect(res.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		expect(res.markdown).toContain('> [!danger] Query Error: `SYNTAX_ERROR`');
		expect(res.markdown).not.toContain('Count: 1');

		const parsed = parseRhizomeTemplatePass1(template);
		const sampleRes = await renderParsedRhizomeTemplate(
			template,
			parsed,
			{ validQuery: [{ file: { basename: 'Note 1' } }] },
			undefined,
			undefined,
			{ allowFailedQueries: true },
		);
		expect(sampleRes.ok).toBe(true);
		expect(sampleRes.markdown).toContain('Count: 1');
		expect(sampleRes.markdown).toContain('After broken: 0');
	});

	it('supports inline {% # ... %} comments inside {% query %} (including {% endquery %} text inside inline comment) while rejecting retired {% comment %} blocks', async () => {
		const runQueries = vi.fn(async () => ({
			q: [{ file: { basename: 'Matched' } }],
		}));

		const template = [
			'{% query q %}',
			'  #work {% # inline query comment %} .status == "active"',
			'{% endquery %}',
			'Found: {{ query.q.size }}',
		].join('\n');

		const res = await renderRhizomeTemplate(template, { runQueries });
		expect(res.ok).toBe(true);
		expect(res.queries).toHaveLength(1);
		expect(res.markdown.trim()).toBe('Found: 1');

		const retiredInQuery = await renderRhizomeTemplate(
			'{% query q %}#work {% comment %} retired {% endcomment %}{% endquery %}',
			{ runQueries },
		);
		expect(retiredInQuery.ok).toBe(false);
		expect(retiredInQuery.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		expect(retiredInQuery.diagnostics[0]?.hint).toContain('{% # ... %}');
	});

	it('allows {% endquery %} to close a query block when an inner retired {% comment %} is unclosed so SearchLexer reports SYNTAX_ERROR cleanly', async () => {
		const runQueries = vi.fn(async () => ({}));

		const template = [
			'{% query unclosedCommentQuery %}',
			'  tag:work {% comment %} forgot endcomment',
			'{% endquery %}',
			'Footer omitted on query syntax error',
		].join('\n');

		const res = await renderRhizomeTemplate(template, { runQueries });
		expect(res.ok).toBe(false);
		expect(res.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		expect(res.markdown).toContain('> [!danger] Query Error: `SYNTAX_ERROR`');
	});

	it('short-circuits with 0 vault scans and renders [!danger] callouts on duplicate query names, retired explain args, invalid tag args, or Liquid syntax errors', async () => {
		const runQueries = vi.fn(async () => ({}));

		const duplicateRes = await renderRhizomeTemplate(
			'{% query tasks %}tag:a{% endquery %}\n{% query tasks %}tag:b{% endquery %}',
			{ runQueries },
		);
		expect(duplicateRes.ok).toBe(false);
		expect(duplicateRes.diagnostics[0]?.code).toBe('DUPLICATE_QUERY_NAME');
		expect(duplicateRes.markdown).toContain(
			'> [!danger] Template Error: `DUPLICATE_QUERY_NAME`',
		);
		expect(duplicateRes.markdown).toContain('‼️{% query tasks %}‼️');
		expect(runQueries).not.toHaveBeenCalled();

		const badArgsRes = await renderRhizomeTemplate('{% query explain %}tag:a{% endquery %}', {
			runQueries,
		});
		expect(badArgsRes.ok).toBe(false);
		expect(badArgsRes.diagnostics[0]?.code).toBe('INVALID_QUERY_TAG_ARGS');
		expect(badArgsRes.diagnostics[0]?.hint).toContain('rhizome-sample');
		expect(runQueries).not.toHaveBeenCalled();

		const retiredExplainFlagRes = await renderRhizomeTemplate(
			'{% query tasks explain %}tag:a{% endquery %}',
			{ runQueries },
		);
		expect(retiredExplainFlagRes.ok).toBe(false);
		expect(retiredExplainFlagRes.diagnostics[0]?.code).toBe('INVALID_QUERY_TAG_ARGS');
		expect(retiredExplainFlagRes.diagnostics[0]?.hint).toContain('rhizome-sample');
		expect(runQueries).not.toHaveBeenCalled();

		const extraArgsRes = await renderRhizomeTemplate('{% query a, b %}tag:a{% endquery %}', {
			runQueries,
		});
		expect(extraArgsRes.ok).toBe(false);
		expect(extraArgsRes.diagnostics[0]?.code).toBe('INVALID_QUERY_TAG_ARGS');
		expect(runQueries).not.toHaveBeenCalled();

		const syntaxErrRes = await renderRhizomeTemplate(
			'{% query a %}tag:a{% endquery %}\n{% if unclosed %}',
			{ runQueries },
		);
		expect(syntaxErrRes.ok).toBe(false);
		expect(syntaxErrRes.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		expect(syntaxErrRes.markdown).toContain(
			'> [!danger] Template Error: `TEMPLATE_SYNTAX_ERROR`',
		);
		expect(runQueries).not.toHaveBeenCalled();
	});

	it('shields query bodies containing stray braces or {{ sequences from outer Liquid tokenization', async () => {
		const runQueries = vi.fn(async (queries: Readonly<Record<string, string>>) => ({
			quotedBraces: queries['quotedBraces']?.includes('{{hello')
				? [{ file: { basename: 'Braced' } }]
				: [],
		}));

		const validShieldedRes = await renderRhizomeTemplate(
			'{% query quotedBraces %}file.basename contains "{{hello"{% endquery %}\nMatched: {{ query.quotedBraces.size }}',
			{ runQueries },
		);
		expect(validShieldedRes.ok).toBe(true);
		expect(validShieldedRes.queries[0]?.query).toBe('file.basename contains "{{hello"');
		expect(validShieldedRes.markdown).toContain('Matched: 1');

		const strayBraceRes = await renderRhizomeTemplate(
			'{% query strayBrace %}{{% endquery %}\n{% query quotedBraces %}file.basename contains "{{hello"{% endquery %}',
			{ runQueries },
		);
		expect(strayBraceRes.ok).toBe(false);
		expect(strayBraceRes.queries).toHaveLength(2);
		expect(strayBraceRes.queries[0]?.query).toBe('{');
		expect(strayBraceRes.queries[1]?.query).toBe('file.basename contains "{{hello"');
		expect(strayBraceRes.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
	});

	it('does not swallow {% endquery %} when an unclosed inner tag is followed by an outer {% # ... %} inline comment', async () => {
		const template = [
			'{% query q %}',
			'  tag:work {% comment %} unclosed inside query',
			'{% endquery %}',
			'Visible text between blocks',
			'{% # outer inline comment %}',
			'Footer text',
		].join('\n');

		const parsed = parseRhizomeTemplatePass1(template);
		expect(parsed.env.diagnostics).toEqual([]);
		expect(parsed.env.queries).toHaveLength(1);
		const sampleRes = await renderParsedRhizomeTemplate(
			template,
			parsed,
			{},
			undefined,
			undefined,
			{ allowFailedQueries: true },
		);
		expect(sampleRes.ok).toBe(true);
		expect(sampleRes.markdown).toContain('Visible text between blocks');
		expect(sampleRes.markdown).toContain('Footer text');
		expect(sampleRes.markdown).not.toContain('outer inline comment');
	});

	it('resolves static partials and layouts inside configured vault folders while blocking path traversal, URLs, and ◊Rhizome 001 notes', async () => {
		const mockVaultFiles: Record<string, string> = {
			'◊Rhizome/partials/row.md': '```rhizome\n* {{ label }}: {{ count }}\n```',
			'◊Rhizome/layouts/frame.md': '```rhizome\nBEGIN\n{% block %}{% endblock %}\nEND\n```',
			'◊Rhizome/partials/secret-log.md':
				'---\n◊Rhizome:\n  "001": Do not index or query.\n---\n```rhizome\nSecret log body\n```',
			'◊Rhizome/partials/doc-with-hr.md':
				'---\ntitle: Safe Partial\n---\nBody mentions:\n◊Rhizome:\n  "001": Do not index or query.\n---\n```rhizome\nSafe body footer\n```',
			'◊Rhizome/partials/nested-query.md':
				'```rhizome\n{% query inner %}#x{% endquery %}Inner={{ query.inner.size }}\n```',
			'SecretOutside.md': 'Should never be accessible',
		};

		const readTemplateFile = vi.fn(
			async (vaultPath: string) => mockVaultFiles[vaultPath] ?? null,
		);
		const runQueries = vi.fn(async () => ({
			tasks: [{ file: { basename: 'Alpha' } }, { file: { basename: 'Beta' } }],
			inner: [{ file: { basename: 'Gamma' } }],
		}));

		const validTemplate = [
			"{% layout 'frame' %}",
			'{% query tasks %}#task{% endquery %}',
			'{% render "row", label: "Tasks", count: query.tasks.size %}',
		].join('\n');

		const okRes = await renderRhizomeTemplate(validTemplate, {
			runQueries,
			readTemplateFile,
		});
		expect(okRes.ok).toBe(true);
		expect(okRes.markdown).toContain('BEGIN');
		expect(okRes.markdown).toContain('* Tasks: 2');
		expect(okRes.markdown).toContain('END');

		const bodyHrRes = await renderRhizomeTemplate("{% render 'doc-with-hr' %}", {
			runQueries,
			readTemplateFile,
		});
		expect(bodyHrRes.ok).toBe(true);
		expect(bodyHrRes.markdown).toContain('Safe body footer');

		const blockedPaths = [
			"{% render '../SecretOutside' %}",
			"{% render '/SecretOutside' %}",
			"{% render 'https://evil.example/p.md' %}",
			"{% render '.hidden-config/workspace' %}",
			"{% render 'secret-log' %}",
		];

		for (const tpl of blockedPaths) {
			const blockedRes = await renderRhizomeTemplate(tpl, {
				runQueries,
				readTemplateFile,
			});
			expect(blockedRes.ok).toBe(false);
			expect(blockedRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
			expect(blockedRes.markdown).not.toContain('Should never be accessible');
			expect(blockedRes.markdown).not.toContain('Secret log body');
		}

		const nestedQueryInPartial = await renderRhizomeTemplate("{% render 'nested-query' %}", {
			runQueries,
			readTemplateFile,
		});
		expect(nestedQueryInPartial.ok).toBe(true);
		expect(nestedQueryInPartial.queries).toHaveLength(1);
		expect(nestedQueryInPartial.queries[0]?.name).toBe('inner');
		expect(nestedQueryInPartial.queries[0]?.file).toBe('◊Rhizome/partials/nested-query.md');
		expect(nestedQueryInPartial.markdown).toContain('Inner=1');
	});

	it('supports multi-level (3+ deep) partials and layouts with {% query %} blocks, query body masking, flat {{ query.<name> }} namespace, and file-accurate query error provenance', async () => {
		const mockVaultFiles: Record<string, string> = {
			'◊Rhizome/layouts/outer-layout.md': [
				'```rhizome',
				'{%- query layoutQ -%}#layout file.basename contains "{{masked"{%- endquery -%}',
				'LAYOUT[{{ query.layoutQ.first.file.basename }}|{{ query.leafQ.first.file.basename }}]:',
				'{% block %}{% endblock %}',
				'```',
			].join('\n'),
			'◊Rhizome/partials/level1.md': [
				'```rhizome',
				'{%- query p1Q -%}#p1{%- endquery -%}',
				'L1({{ query.p1Q.size }})->{% render "level2", passedFromRoot: rootVal %}',
				'```',
			].join('\n'),
			'◊Rhizome/partials/level2.md': [
				'```rhizome',
				'{%- query p2Q, cutoff: 500 -%}#p2{%- endquery -%}',
				'L2({{ passedFromRoot }},{{ query.p2Q.size }})->{% render "level3" %}',
				'```',
			].join('\n'),
			'◊Rhizome/partials/level3.md': [
				'```rhizome',
				'{%- query leafQ -%}#leaf{%- endquery -%}',
				'L3(root={{ query.rootQ.size }},layout={{ query.layoutQ.size }},p1={{ query.p1Q.size }})',
				'```',
			].join('\n'),
		};

		const readTemplateFile = vi.fn(
			async (vaultPath: string) => mockVaultFiles[vaultPath] ?? null,
		);
		const capturedBatches: Array<Readonly<Record<string, string>>> = [];
		const runQueries = vi.fn(async (queries: Readonly<Record<string, string>>) => {
			capturedBatches.push(queries);
			return {
				rootQ: [{ file: { basename: 'RootDoc' } }],
				layoutQ: [{ file: { basename: 'LayoutDoc' } }],
				p1Q: [{ file: { basename: 'P1DocA' } }, { file: { basename: 'P1DocB' } }],
				p2Q: [{ file: { basename: 'P2Doc' } }],
				leafQ: [{ file: { basename: 'LeafDoc' } }],
			};
		});

		const rootSource = [
			"{% layout 'outer-layout' %}",
			'{%- query rootQ -%}#root{%- endquery -%}',
			'{% render "level1", rootVal: "hello" %}',
		].join('\n');

		const res = await renderRhizomeTemplate(rootSource, {
			runQueries,
			readTemplateFile,
		});

		expect(res.ok).toBe(true);
		expect(runQueries).toHaveBeenCalledTimes(1);
		expect(capturedBatches[0]).toEqual({
			rootQ: '#root',
			p1Q: '#p1',
			p2Q: '#p2',
			leafQ: '#leaf',
			layoutQ: '#layout file.basename contains "{{masked"',
		});
		expect(res.queries.map((q) => ({ name: q.name, file: q.file }))).toEqual([
			{ name: 'rootQ', file: null },
			{ name: 'p1Q', file: '◊Rhizome/partials/level1.md' },
			{ name: 'p2Q', file: '◊Rhizome/partials/level2.md' },
			{ name: 'leafQ', file: '◊Rhizome/partials/level3.md' },
			{ name: 'layoutQ', file: '◊Rhizome/layouts/outer-layout.md' },
		]);
		expect(res.markdown).toContain('LAYOUT[LayoutDoc|LeafDoc]:');
		expect(res.markdown).toContain('L1(2)->');
		expect(res.markdown).toContain('L2(hello,1)->');
		expect(res.markdown).toContain('L3(root=1,layout=1,p1=2)');

		mockVaultFiles['◊Rhizome/partials/level3.md'] =
			'```rhizome\n{%- query leafQ -%}[broken{%- endquery -%}\n```';
		const errRes = await renderRhizomeTemplate(rootSource, {
			runQueries,
			readTemplateFile,
		});
		expect(errRes.ok).toBe(false);
		expect(errRes.diagnostics[0]?.code).toBe('SYNTAX_ERROR');
		expect(errRes.diagnostics[0]?.file).toBe('◊Rhizome/partials/level3.md');
		expect(errRes.markdown).toContain("in '◊Rhizome/partials/level3.md'");
	});

	it('handles diamond partial inclusion and {% render %} inside {% for %} loops without false DUPLICATE_QUERY_NAME errors', async () => {
		const mockVaultFiles: Record<string, string> = {
			'◊Rhizome/partials/branch-a.md': '```rhizome\nA[{% render "shared-leaf" %}]\n```',
			'◊Rhizome/partials/branch-b.md': '```rhizome\nB[{% render "shared-leaf.md" %}]\n```',
			'◊Rhizome/partials/shared-leaf.md':
				'```rhizome\n{%- query sharedQ -%}#shared{%- endquery -%}{{ label | default: "leaf" }}={{ query.sharedQ.size }}\n```',
		};

		const readTemplateFile = vi.fn(
			async (vaultPath: string) => mockVaultFiles[vaultPath] ?? null,
		);
		const runQueries = vi.fn(async () => ({
			sharedQ: [{ file: { basename: 'S1' } }, { file: { basename: 'S2' } }],
		}));

		const template = [
			'{% render "branch-a" %}',
			'{% render "branch-b" %}',
			'{% for idx in (1..3) %}{% render "shared-leaf", label: idx %};{% endfor %}',
		].join('\n');

		const res = await renderRhizomeTemplate(template, {
			runQueries,
			readTemplateFile,
		});

		expect(res.ok).toBe(true);
		expect(res.queries).toHaveLength(1);
		expect(res.queries[0]?.name).toBe('sharedQ');
		expect(runQueries).toHaveBeenCalledTimes(1);
		expect(readTemplateFile).toHaveBeenCalledTimes(3);
		expect(res.markdown).toContain('A[leaf=2]');
		expect(res.markdown).toContain('B[leaf=2]');
		expect(res.markdown).toContain('1=2;2=2;3=2;');
	});

	it('detects DUPLICATE_QUERY_NAME across root and partials or across two partials with file-accurate caret snippets', async () => {
		const mockVaultFiles: Record<string, string> = {
			'◊Rhizome/partials/p-one.md':
				'```rhizome\nLine 1\n{% query dup %}tag:one{% endquery %}\n```',
			'◊Rhizome/partials/p-two.md':
				'```rhizome\nHeader\nSecond line\n{% query dup %}tag:two{% endquery %}\n```',
		};
		const readTemplateFile = vi.fn(
			async (vaultPath: string) => mockVaultFiles[vaultPath] ?? null,
		);
		const runQueries = vi.fn(async () => ({}));

		const rootVsPartial = await renderRhizomeTemplate(
			'{% query dup %}tag:root{% endquery %}\n{% render "p-one" %}',
			{ runQueries, readTemplateFile },
		);
		expect(rootVsPartial.ok).toBe(false);
		expect(rootVsPartial.diagnostics).toHaveLength(1);
		expect(rootVsPartial.diagnostics[0]?.code).toBe('DUPLICATE_QUERY_NAME');
		expect(rootVsPartial.diagnostics[0]?.file).toBe('◊Rhizome/partials/p-one.md');
		expect(rootVsPartial.diagnostics[0]?.span?.startLine).toBe(2);
		expect(rootVsPartial.markdown).toContain('‼️{% query dup %}‼️tag:one{% endquery %}');
		expect(runQueries).not.toHaveBeenCalled();

		const partialVsPartial = await renderRhizomeTemplate(
			'{% render "p-one" %}\n{% render "p-two" %}',
			{ runQueries, readTemplateFile },
		);
		expect(partialVsPartial.ok).toBe(false);
		expect(partialVsPartial.diagnostics).toHaveLength(1);
		expect(partialVsPartial.diagnostics[0]?.code).toBe('DUPLICATE_QUERY_NAME');
		expect(partialVsPartial.diagnostics[0]?.file).toBe('◊Rhizome/partials/p-two.md');
		expect(partialVsPartial.diagnostics[0]?.span?.startLine).toBe(3);
	});

	it('detects circular partial/layout references during Pass 1 and rejects dynamic filenames and retired tags', async () => {
		const mockVaultFiles: Record<string, string> = {
			'◊Rhizome/partials/cycle-a.md': '```rhizome\n{% render "cycle-b" %}\n```',
			'◊Rhizome/partials/cycle-b.md': '```rhizome\n{% render "cycle-a" %}\n```',
			'◊Rhizome/partials/self-cycle.md': '```rhizome\n{% render "self-cycle" %}\n```',
		};
		const readTemplateFile = vi.fn(
			async (vaultPath: string) => mockVaultFiles[vaultPath] ?? null,
		);
		const runQueries = vi.fn(async () => ({}));

		const abCycle = await renderRhizomeTemplate('{% render "cycle-a" %}', {
			runQueries,
			readTemplateFile,
		});
		expect(abCycle.ok).toBe(false);
		expect(abCycle.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		expect(abCycle.diagnostics[0]?.issue).toContain(
			'render:cycle-a -> render:cycle-b -> render:cycle-a',
		);

		const dynamicRender = await renderRhizomeTemplate(
			"{% assign p = 'row' %}\n{% render p %}",
			{ runQueries },
		);
		expect(dynamicRender.ok).toBe(false);
		expect(dynamicRender.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');

		const layoutNoneRes = await renderRhizomeTemplate('{% layout none %}Plain body', {
			runQueries,
		});
		expect(layoutNoneRes.ok).toBe(true);
		expect(layoutNoneRes.markdown).toBe('Plain body');

		for (const [retiredTpl, expectedHint] of [
			["{% include 'row' %}", '{% render'],
			['{% liquid echo 1 %}', '{% rhizome %}'],
			['{% unless flag %}x{% endunless %}', '{% if not (...) %}'],
			['{% comment %}hidden{% endcomment %}', '{% # ... %}'],
			['{% rhizome\n  comment\n  hidden\n  endcomment\n%}', '{% # ... %}'],
			['{% render "card", for: items as note %}', '{% for note in items %}'],
			['{% render "card", x: 1 as alias %}', "Pass named parameters directly as 'x: 1'"],
			['{{ @this.file.basename }}', "Use 'this' instead of '@this'"],
			['{{ @query.tasks }}', "Use 'query.<name>' instead of '@query.<name>'"],
			['{% tablerow x in (1..2) %}{{ x }}{% endtablerow %}', 'retired'],
			['{% cycle "a", "b" %}', 'retired'],
			['{% increment cnt %}', 'retired'],
			['{% decrement cnt %}', 'retired'],
			['{% targetPath "Notes/A" %}', '{% target'],
		] as const) {
			const retiredRes = await renderRhizomeTemplate(retiredTpl, { runQueries });
			expect(retiredRes.ok, `Expected '${retiredTpl}' to fail`).toBe(false);
			expect(retiredRes.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
			expect(retiredRes.diagnostics[0]?.hint ?? '').toContain(expectedHint);
		}
	});

	it('exposes host note metadata via ◊host under this.*, namespaces queries under query.*, exposes @loop in {% for %}, and exposes @vault/@tz/@language/@platform', async () => {
		const runQueries = vi.fn(async () => ({
			'◊host': [
				{
					file: {
						path: 'Projects/Alpha.md',
						name: 'Alpha.md',
						basename: 'Alpha',
						extension: 'md',
						folder: 'Projects',
						parent: 'Projects',
						created: '2023-11-14T22:13',
						modified: '2026-10-31T08:33',
						size: 1024,
					},
					aliases: ['Project Alpha', 'PA'],
					aliasLocations: [],
					tags: ['project', 'active'],
					tagLocations: [],
					headings: [{ text: 'Overview', level: 1 }],
					links: [],
					embeds: [],
					blocks: ['summary-block'],
					properties: { status: 'in-progress', priority: 1 },
					propertyLocations: [],
					backlinks: [
						{ path: 'Notes/Source A.md', count: 2 },
						{ path: 'Notes/Source B.md', count: 1 },
					],
				},
			],
			myFirstQuery: [{ file: { basename: 'Task 1' } }, { file: { basename: 'Task 2' } }],
		}));

		const template = [
			'{%- query myFirstQuery -%}#task{%- endquery -%}',
			'Host: {{ this.file.basename }} ({{ this.file.path }})',
			'Status: {{ this.properties.status }}',
			'Aliases: {% for a in this.aliases %}{{ @loop.index }}.{{ a }}{% if not @loop.last %}, {% endif %}{% endfor %}',
			'Tags: {{ this.tags | join: "+" }}',
			'Heading: {{ this.headings[0].text }}',
			'Block: {{ this.blocks.first }}',
			'Backlinks: {% for b in this.backlinks %}{{ b.path }}={{ b.count }};{% endfor %}',
			'Backlinks table: {{ this.backlinks | table }}',
			'Query items: {% for note in query.myFirstQuery %}{% render "card", note: note, idx: @loop.index, len: @loop.length %}{% endfor %}',
			'Hidden host in query: {{ query["◊host"] | default: "HIDDEN" }}',
			'Env: {{ @vault }} | {{ @tz }} | {{ @language }} | mac={{ @platform.isMacOS }} | mobile={{ @platform.isMobile }}',
		].join('\n');

		const res = await renderRhizomeTemplate(template, {
			runQueries,
			readTemplateFile: async (p) =>
				p === '◊Rhizome/partials/card.md'
					? '```rhizome\n[{{ idx }}/{{ len }}:{{ note.file.basename }}]\n```'
					: null,
			runtimeContext: {
				referenceTimeMs: Date.UTC(2026, 9, 31, 8, 33, 0, 0),
				timeZone: 'UTC',
				vault: 'NarradinVault',
				language: 'en-GB',
				platform: {
					isDesktop: true,
					isMobile: false,
					isDesktopApp: true,
					isMobileApp: false,
					isIosApp: false,
					isAndroidApp: false,
					isPhone: false,
					isTablet: false,
					isMacOS: true,
					isWin: false,
					isLinux: false,
					isSafari: false,
				},
			},
		});

		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('Host: Alpha (Projects/Alpha.md)');
		expect(res.markdown).toContain('Status: in-progress');
		expect(res.markdown).toContain('Aliases: 1.Project Alpha, 2.PA');
		expect(res.markdown).toContain('Tags: project+active');
		expect(res.markdown).toContain('Heading: Overview');
		expect(res.markdown).toContain('Block: summary-block');
		expect(res.markdown).toContain('Backlinks: Notes/Source A.md=2;Notes/Source B.md=1;');
		expect(res.markdown).toContain('Query items: [1/2:Task 1][2/2:Task 2]');
		expect(res.markdown).toContain('Hidden host in query: HIDDEN');
		expect(res.markdown).toContain(
			'Env: NarradinVault | UTC | en-GB | mac=true | mobile=false',
		);
	});

	it('executes {% rhizome %} multi-line script tags with # comments, multi-line statements, echo, and nested query ... endquery blocks', async () => {
		const res = await renderRhizomeTemplate(
			[
				'{% rhizome',
				'  # Query open tasks inside script block (with multi-line header + comment)',
				'  query tasks,',
				'    # explicit limit on continuation line',
				'    cutoff: 2',
				'    #task .status == "open"',
				'  endquery',
				'  assign activeItems = query.tasks',
				'    # comment before leading pipe continuation',
				'    | where: (properties.priority >= 2)',
				'    | sort: file.basename asc',
				'  frontmatter',
				'    "Sprint Plan" as title,',
				'    # comment after trailing comma continuation',
				'    ["#sprint", "#q4"] as tags',
				'  echo activeItems | map: file.basename | join: ", "',
				'%}',
			].join('\n'),
			{
				runQueries: async () => ({
					tasks: [
						{ file: { basename: 'Task Z' }, properties: { priority: 3 } },
						{ file: { basename: 'Task A' }, properties: { priority: 2 } },
						{ file: { basename: 'TruncatedByCutoff' }, properties: { priority: 5 } },
					],
				}),
				runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
			},
		);

		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('Task A, Task Z');
		expect(res.markdown).not.toContain('TruncatedByCutoff');
		expect(res.frontmatter).toEqual({
			title: 'Sprint Plan',
			tags: ['#sprint', '#q4'],
		});
	});

	it('enforces @* and reserved this/query write protection on assign, capture, for, render, and query tags in Pass 1', async () => {
		for (const bad of [
			'{% assign this = "spoof" %}',
			'{% assign query = "spoof" %}',
			'{% assign @custom = 1 %}',
			'{% capture this %}x{% endcapture %}',
			'{% capture query %}x{% endcapture %}',
			'{% capture @buf %}x{% endcapture %}',
			'{% for this in (1..2) %}{{ this }}{% endfor %}',
			'{% for query in (1..2) %}{{ query }}{% endfor %}',
			'{% for @x in (1..2) %}{{ @x }}{% endfor %}',
			'{% render "row", this: 1 %}',
			'{% render "row", query: 1 %}',
			'{% render "row", @x: 1 %}',
			'{% query this %}#work{% endquery %}',
			'{% query query %}#work{% endquery %}',
			'{% query @bad %}#work{% endquery %}',
		]) {
			const res = await renderRhizomeTemplate(bad, { runQueries: async () => ({}) });
			expect(res.ok, `Expected '${bad}' to fail`).toBe(false);
		}
	});

	it('renders grain-guided ISO temporal @* literals, ranges, | date formatting, interval comparisons, and for-loop iteration', async () => {
		const refMs = Date.UTC(2026, 9, 31, 8, 39, 15, 123);
		const runQueries = vi.fn(async () => ({
			'◊host': [
				{
					file: {
						path: 'Daily/2026-10-31.md',
						name: '2026-10-31.md',
						basename: '2026-10-31',
						extension: 'md',
						folder: 'Daily',
						parent: 'Daily',
						created: '2026-10-31T06:15',
						modified: '2026-10-31T08:30',
						size: 256,
					},
					aliases: [],
					tags: [],
					tagLocations: [],
					headings: [],
					links: [],
					embeds: [],
					blocks: [],
					properties: {
						due: '2026-10-31',
						window: '2026-10-01..2026-10-31',
					},
				},
			],
			notes: [
				{ file: { basename: 'TodayNote', created: '2026-10-31T07:00' } },
				{ file: { basename: 'OldNote', created: '2026-10-20T07:00' } },
			],
		}));

		const template = [
			'{%- query notes -%} {%- endquery -%}',
			'year={{ @thisyear }}',
			'lastyear={{ @lastyear }}',
			'nextyear={{ @nextyear }}',
			'quarter={{ @thisquarter }}',
			'month={{ @thismonth }}',
			'week={{ @thisweek }}',
			'today={{ @today }}',
			'yesterday={{ @yesterday }}',
			'tomorrow={{ @tomorrow }}',
			'minus7={{ @today-7d }}',
			'plus3={{ @yesterday+3d }}',
			'now={{ @now }}',
			'r_year_today={{ @thisyear..@today }}',
			'r_month_year={{ @thismonth..@thisyear }}',
			'r_today_now={{ @today..@now }}',
			'r_paren={{ (@yesterday..@tomorrow) }}',
			'fmt_mod={{ this.file.modified | date: "YYYY-MM-DD HH:mm" }}',
			'fmt_today={{ @today | date: "YYYY/MM/DD" }}',
			'fmt_str_now={{ "@now" | date: "YYYY-MM-DD HH:mm" }}',
			'fmt_preset_med={{ @today | date: "medium" }}',
			'where_today={% assign matching = query.notes | where: (file.created == @today) %}{% for m in matching %}{{ m.file.basename }}{% endfor %}',
			'cmp_created_today={% if this.file.created == @today %}YES{% else %}NO{% endif %}',
			'cmp_created_yesterday={% if this.file.created > @yesterday %}YES{% else %}NO{% endif %}',
			'cmp_created_tomorrow={% if this.file.created < @tomorrow %}YES{% else %}NO{% endif %}',
			'cmp_due_today={% if this.properties.due == @today %}YES{% else %}NO{% endif %}',
			'cmp_due_month={% if this.properties.due <= @thismonth %}YES{% else %}NO{% endif %}',
			'cmp_window_month={% if this.properties.window == @thismonth %}YES{% else %}NO{% endif %}',
			'cmp_null_neq={% if this.properties.missing != @today %}YES{% else %}NO{% endif %}',
			'cmp_null_eq={% if this.properties.missing == @today %}YES{% else %}NO{% endif %}',
			'iter_months={% for m in @thismonth..@thisyear %}{{ m }};{% endfor %}',
			'iter_days={% for d in @today-2d..@today %}{{ d }};{% endfor %}',
			'iter_mins={% for min in "2026-10-31T08:38"..@now %}{{ min }};{% endfor %}',
			'iter_num={% for n in (1..3) %}{{ n }}{% endfor %}',
		].join('\n');

		const res = await renderRhizomeTemplate(template, {
			runQueries,
			runtimeContext: {
				referenceTimeMs: refMs,
				timeZone: 'UTC',
				language: 'en-US',
			},
		});

		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('year=2026');
		expect(res.markdown).toContain('lastyear=2025');
		expect(res.markdown).toContain('nextyear=2027');
		expect(res.markdown).toContain('quarter=2026-Q4');
		expect(res.markdown).toContain('month=2026-10');
		expect(res.markdown).toContain('week=2026-W44');
		expect(res.markdown).toContain('today=2026-10-31');
		expect(res.markdown).toContain('yesterday=2026-10-30');
		expect(res.markdown).toContain('tomorrow=2026-11-01');
		expect(res.markdown).toContain('minus7=2026-10-24');
		expect(res.markdown).toContain('plus3=2026-11-02');
		expect(res.markdown).toContain('now=2026-10-31T08:39');
		expect(res.markdown).toContain('r_year_today=2026-01-01..2026-10-31');
		expect(res.markdown).toContain('r_month_year=2026-10..2026-12');
		expect(res.markdown).toContain('r_today_now=2026-10-31T00:00..2026-10-31T08:39');
		expect(res.markdown).toContain('r_paren=2026-10-30..2026-11-01');
		expect(res.markdown).toContain('fmt_mod=2026-10-31 08:30');
		expect(res.markdown).toContain('fmt_today=2026/10/31');
		expect(res.markdown).toContain('fmt_str_now=2026-10-31 08:39');
		expect(res.markdown).toContain('fmt_preset_med=Oct 31, 2026');
		expect(res.markdown).toContain('where_today=TodayNote');
		expect(res.markdown).toContain('cmp_created_today=YES');
		expect(res.markdown).toContain('cmp_created_yesterday=YES');
		expect(res.markdown).toContain('cmp_created_tomorrow=YES');
		expect(res.markdown).toContain('cmp_due_today=YES');
		expect(res.markdown).toContain('cmp_due_month=YES');
		expect(res.markdown).toContain('cmp_window_month=YES');
		expect(res.markdown).toContain('cmp_null_neq=NO');
		expect(res.markdown).toContain('cmp_null_eq=NO');
		expect(res.markdown).toContain('iter_months=2026-10;2026-11;2026-12;');
		expect(res.markdown).toContain('iter_days=2026-10-29;2026-10-30;2026-10-31;');
		expect(res.markdown).toContain('iter_mins=2026-10-31T08:38;2026-10-31T08:39;');
		expect(res.markdown).toContain('iter_num=123');
	});

	it('reports TEMPLATE_RENDER_ERROR with a swap hint when a temporal range is reversed', async () => {
		const refMs = Date.UTC(2026, 9, 31, 8, 39, 0, 0);
		const res = await renderRhizomeTemplate('{{ @today..@yesterday }}', {
			runQueries: async () => ({}),
			runtimeContext: {
				referenceTimeMs: refMs,
				timeZone: 'UTC',
			},
		});

		expect(res.ok).toBe(false);
		expect(res.diagnostics).toHaveLength(1);
		expect(res.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(res.diagnostics[0]?.issue).toContain("Reversed temporal range '@today..@yesterday'");
		expect(res.diagnostics[0]?.hint).toBe('Use @yesterday..@today');
		expect(res.markdown).toContain('‼️@today..@yesterday‼️');
	});

	it('reports TEMPLATE_RENDER_ERROR on invalid temporal range endpoints while keeping parenthesized nil/empty ranges lenient and rejecting spaced .. ranges in Pass 1', async () => {
		const refMs = Date.UTC(2026, 9, 31, 8, 39, 0, 0);
		const invalidCases = [
			{
				source: '{{ "2026-02-30".."2026-02-31" }}',
				expectedBadSide: '"2026-02-30"',
			},
			{
				source: '{{ ("2026-02-30".."2026-02-31") }}',
				expectedBadSide: '"2026-02-30"',
			},
			{
				source: '{{ tday..tmorrow }}',
				expectedBadSide: 'tday',
			},
			{
				source: '{{ properties.missing..false }}',
				expectedBadSide: 'properties.missing',
			},
			{
				source: '{{ "liquidMethodMissing"..@today }}',
				expectedBadSide: '"liquidMethodMissing"',
			},
			{
				source: '{{ @today.."liquidMethodMissing" }}',
				expectedBadSide: '"liquidMethodMissing"',
			},
		];

		for (const tc of invalidCases) {
			const res = await renderRhizomeTemplate(tc.source, {
				runQueries: async () => ({}),
				runtimeContext: {
					referenceTimeMs: refMs,
					timeZone: 'UTC',
				},
			});
			expect(res.ok).toBe(false);
			expect(res.diagnostics).toHaveLength(1);
			expect(res.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
			expect(res.diagnostics[0]?.issue).toContain(
				`'${tc.expectedBadSide}' is not a valid temporal literal`,
			);
		}

		const lenientRes = await renderRhizomeTemplate(
			'{% assign emptyStr = "" %}[{% for x in (missingA..missingB) %}{{ x }}{% endfor %}][{% for x in (emptyStr..2) %}{{ x }}{% endfor %}][{% for x in (false..2) %}{{ x }}{% endfor %}]',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					referenceTimeMs: refMs,
					timeZone: 'UTC',
				},
			},
		);
		expect(lenientRes.ok).toBe(true);
		expect(lenientRes.markdown).toBe('[][][]');

		const unparenthesizedArgRangeRes = await renderRhizomeTemplate(
			'{{ (null | default: properties.missing..false) }}',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					referenceTimeMs: refMs,
					timeZone: 'UTC',
				},
			},
		);
		expect(unparenthesizedArgRangeRes.ok).toBe(false);
		expect(unparenthesizedArgRangeRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');

		const spacedRangeCases = [
			'{{ 1 .. 5 }}',
			'{{ 1.. 5 }}',
			'{{ 1 ..5 }}',
			'{{ (1 .. 5) }}',
			'{{ (1 .. 5 | join: "-") }}',
			'{{ @yesterday .. @tomorrow }}',
			'{{ @yesterday.. @tomorrow }}',
			'{{ @yesterday ..@tomorrow }}',
			'{{ (@yesterday .. @tomorrow) }}',
			'{{ ("2026-01-01" .. "2026-01-31") }}',
		];
		for (const source of spacedRangeCases) {
			const spacedRes = await renderRhizomeTemplate(source, {
				runQueries: async () => ({}),
				runtimeContext: {
					referenceTimeMs: refMs,
					timeZone: 'UTC',
				},
			});
			expect(spacedRes.ok, `Expected '${source}' to fail`).toBe(false);
			expect(spacedRes.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		}
	});

	it('disambiguates bare 4-digit year literals vs epoch-ms numeric variables (including 0) when paired with a temporal endpoint', async () => {
		const refMs = Date.UTC(2026, 9, 31, 8, 39, 0, 0);
		const res = await renderRhizomeTemplate(
			[
				'epoch_zero={{ this.file.created..@today }}',
				'year_lit={{ 2020..@today }}',
				'year_lit_rhs={{ "2018-06"..2020 }}',
				'num_range={{ (2020..2022) | join: "," }}',
			].join('\n'),
			{
				runQueries: async () => ({
					'◊host': [
						{
							file: {
								path: 'EpochNote.md',
								name: 'EpochNote.md',
								basename: 'EpochNote',
								extension: 'md',
								folder: '',
								parent: '',
								created: 0,
								modified: refMs,
								size: 10,
							},
						},
					],
				}),
				runtimeContext: {
					sourcePath: 'EpochNote.md',
					referenceTimeMs: refMs,
					timeZone: 'UTC',
				},
			},
		);

		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('epoch_zero=1970-01-01T00:00..2026-10-31T23:59');
		expect(res.markdown).toContain('year_lit=2020-01-01..2026-10-31');
		expect(res.markdown).toContain('year_lit_rhs=2018-06..2020-12');
		expect(res.markdown).toContain('num_range=2020,2021,2022');
	});

	it('keeps context temporal metadata unshadowable when templates assign plain tz or now, and falls back to UTC on invalid runtimeContext.timeZone', async () => {
		const refMs = Date.UTC(2026, 9, 31, 8, 39, 0, 0);
		const res = await renderRhizomeTemplate(
			[
				'{% assign tz = "Not/AZone" %}',
				'{% assign now = "custom-now" %}',
				'range={{ "@yesterday".."@tomorrow" }}',
				'fmt={{ @today | date: "YYYY-MM-DD" }}',
				'user_tz={{ tz }}',
				'user_now={{ now }}',
			].join('\n'),
			{
				runQueries: async () => ({}),
				runtimeContext: {
					referenceTimeMs: refMs,
					timeZone: 'Invalid/TimeZone_Identifier',
				},
			},
		);

		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('range=2026-10-30..2026-11-01');
		expect(res.markdown).toContain('fmt=2026-10-31');
		expect(res.markdown).toContain('user_tz=Not/AZone');
		expect(res.markdown).toContain('user_now=custom-now');
	});

	it('seeds ◊host in renderRhizomeTemplate when runtimeContext.sourcePath is provided even with zero {% query %} blocks', async () => {
		const capturedBatches: Array<Readonly<Record<string, string>>> = [];
		const res = await renderRhizomeTemplate(
			'Host={{ this.file.basename }} | Prop={{ this.properties.category }}',
			{
				runQueries: async (batch) => {
					capturedBatches.push(batch);
					return {
						'◊host': [
							{
								file: { basename: 'ZeroQueryHost' },
								properties: { category: 'reference' },
							},
						],
					};
				},
				runtimeContext: {
					sourcePath: 'Notes/ZeroQueryHost.md',
				},
			},
		);

		expect(res.ok).toBe(true);
		expect(capturedBatches).toHaveLength(1);
		expect(capturedBatches[0]).toEqual({});
		expect(res.markdown).toBe('Host=ZeroQueryHost | Prop=reference');

		let runQueriesCalls = 0;
		const resolvedHostPaths: string[] = [];
		const directRes = await renderRhizomeTemplate(
			'Host={{ this.file.basename }} | Prop={{ this.properties.category }}',
			{
				runQueries: async () => {
					runQueriesCalls++;
					return {};
				},
				resolveHost: (sp) => {
					resolvedHostPaths.push(sp);
					return {
						file: { basename: 'DirectHost' },
						properties: { category: 'direct' },
					};
				},
				runtimeContext: {
					sourcePath: 'Notes/DirectHost.md',
				},
			},
		);
		expect(directRes.ok).toBe(true);
		expect(runQueriesCalls).toBe(0);
		expect(resolvedHostPaths).toEqual(['Notes/DirectHost.md']);
		expect(directRes.markdown).toBe('Host=DirectHost | Prop=direct');
	});

	it('evaluates recursive parenthesized filtered expressions in filter args, tags, conditionals, and trailing property/index chains', async () => {
		const res = await renderRhizomeTemplate(
			[
				'{%- query notes -%}#note{%- endquery -%}',
				'append={{ "Note: " | append: (this.file.basename | upper) }}',
				'{% assign a = 3 %}{% assign b = 5 %}',
				'nested={{ ((a + 1) * (b - 1)) }}',
				'for_sorted={% for n in (query.notes | sort: file.basename) %}{{ n.file.basename }};{% endfor %}',
				'if_cond={% if (this.file.basename | lower) == "readme" %}matched{% else %}nope{% endif %}',
				'chain={{ (query.notes | sort: file.stat.mtime desc)[0].file.basename }}',
				'lit_str={{ ("hello" | upper) }}',
				'lit_num={{ (42 + 8) }}',
				'lit_nil={{ (null | default: "fallback") }}',
				'range_pipe={{ (1..3 | join: "-") }}',
				'lenient_range_pipe={{ ((missingA..missingB) | default: "empty") }}',
			].join('\n'),
			{
				runQueries: async () => ({
					'◊host': [{ file: { basename: 'ReadMe' } }],
					notes: [
						{ file: { basename: 'Beta', stat: { mtime: 100 } } },
						{ file: { basename: 'Gamma', stat: { mtime: 300 } } },
						{ file: { basename: 'Alpha', stat: { mtime: 200 } } },
					],
				}),
				runtimeContext: {
					sourcePath: 'ReadMe.md',
				},
			},
		);

		expect(res.ok).toBe(true);
		expect(res.diagnostics).toEqual([]);
		expect(res.markdown).toContain('append=Note: README');
		expect(res.markdown).toContain('nested=16');
		expect(res.markdown).toContain('for_sorted=Alpha;Beta;Gamma;');
		expect(res.markdown).toContain('if_cond=matched');
		expect(res.markdown).toContain('chain=Gamma');
		expect(res.markdown).toContain('lit_str=HELLO');
		expect(res.markdown).toContain('lit_num=50');
		expect(res.markdown).toContain('lit_nil=fallback');
		expect(res.markdown).toContain('range_pipe=1-2-3');
		expect(res.markdown).toContain('lenient_range_pipe=empty');
	});

	it('supports Obsidian Moment.js tokens, "iso"|"short"|"medium"|"long"|"full" presets, tz:, and @language localization in | date while rejecting strftime', async () => {
		const refMs = Date.UTC(2026, 9, 31, 14, 5, 9, 123);
		const res = await renderRhizomeTemplate(
			[
				'{%- query notes -%} {%- endquery -%}',
				'm_iso={{ this.file.modified | date: "YYYY-MM-DD HH:mm:ss.SSS" }}',
				'm_preset_iso={{ this.file.modified | date: "iso" }}',
				'm_preset_long={{ @today | date: "long" }}',
				'm_human={{ @today | date: "dddd, MMMM Do YYYY" }}',
				'm_escaped={{ @now | date: "[Today is] ddd, MMM D [at] h:mm A" }}',
				'm_backslash={{ @today | date: "\\\\YYYY YYYY" }}',
				'm_quarters_weeks={{ @today | date: "Q Qo [W]WW Wo w wo DDD DDDD DDDo e E d dd" }}',
				'm_week_years={{ "2026-01-01" | date: "gggg gg GGGG GG" }}',
				'm_hours={{ this.file.modified | date: "H HH h hh k kk a A hmm hmmss Hmm Hmmss eHHmm" }}',
				'm_frac={{ this.file.modified | date: "S SS SSS SSSS SSSSS SSSSSS" }}',
				'm_unix={{ this.file.modified | date: "X | x" }}',
				'm_zone_utc={{ this.file.modified | date: "Z ZZ z zz" }}',
				'm_zone_ny={{ this.file.modified | date: "YYYY-MM-DD HH:mm Z ZZ", tz: "America/New_York" }}',
				'm_zone_offset={{ this.file.modified | date: "YYYY-MM-DD HH:mm Z ZZ", tz: "+05:30" }}',
				'm_zone_num={{ this.file.modified | date: "YYYY-MM-DD HH:mm Z ZZ", tz: -480 }}',
				'm_long={{ this.file.modified | date: "LT | LTS | L | LL | LLL | LLLL" }}',
				'm_short_local={{ this.file.modified | date: "l | ll | lll | llll" }}',
				'm_era={{ @today | date: "y yy yyy yyyy yo N NNNN NNNNN" }}',
				'm_empty={{ @today | date: "" }}',
				'm_default={{ this.file.modified | date }}',
				'invalid_m={{ "not-a-date" | date: "YYYY-MM-DD" }}',
				'nil_m={{ this.properties.missing | date: "YYYY-MM-DD" }}',
				'pick_m={% assign rows = query.notes | pick: file.basename as name, (file.modified | date: "YYYY-MM-DD") as mod %}{% for r in rows %}{{ r.name }}:{{ r.mod }};{% endfor %}',
			].join('\n'),
			{
				runQueries: async () => ({
					'◊host': [
						{
							file: {
								path: 'Daily/2026-10-31.md',
								name: '2026-10-31.md',
								basename: '2026-10-31',
								extension: 'md',
								folder: 'Daily',
								parent: 'Daily',
								created: refMs,
								modified: refMs,
								size: 128,
							},
						},
					],
					notes: [{ file: { basename: 'Alpha', modified: refMs } }],
				}),
				runtimeContext: {
					sourcePath: 'Daily/2026-10-31.md',
					referenceTimeMs: refMs,
					timeZone: 'UTC',
					language: 'en-US',
				},
			},
		);

		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('m_iso=2026-10-31 14:05:09.123');
		expect(res.markdown).toContain('m_preset_iso=2026-10-31T14:05:09Z');
		expect(res.markdown).toContain('m_preset_long=October 31, 2026');
		expect(res.markdown).toContain('m_human=Saturday, October 31st 2026');
		expect(res.markdown).toContain('m_escaped=Today is Sat, Oct 31 at 2:05 PM');
		expect(res.markdown).toContain('m_backslash=YYYY 2026');
		expect(res.markdown).toContain(
			'm_quarters_weeks=4 4th W44 44th 44 44th 304 304 304th 6 6 6 Sa',
		);
		expect(res.markdown).toContain('m_week_years=2026 26 2026 26');
		expect(res.markdown).toContain(
			'm_hours=14 14 2 02 14 14 pm PM 205 20509 1405 140509 61405',
		);
		expect(res.markdown).toContain('m_frac=1 12 123 1230 12300 123000');
		expect(res.markdown).toContain(`m_unix=${Math.floor(refMs / 1000)} | ${refMs}`);
		expect(res.markdown).toContain('m_zone_utc=+00:00 +0000 UTC Coordinated Universal Time');
		expect(res.markdown).toContain('m_zone_ny=2026-10-31 10:05 -04:00 -0400');
		expect(res.markdown).toContain('m_zone_offset=2026-10-31 19:35 +05:30 +0530');
		expect(res.markdown).toContain('m_zone_num=2026-10-31 22:05 +08:00 +0800');
		expect(res.markdown).toContain(
			'm_long=2:05 PM | 2:05:09 PM | 10/31/2026 | October 31, 2026 | October 31, 2026 2:05 PM | Saturday, October 31, 2026 2:05 PM',
		);
		expect(res.markdown).toContain(
			'm_short_local=10/31/2026 | Oct 31, 2026 | Oct 31, 2026 2:05 PM | Sat, Oct 31, 2026 2:05 PM',
		);
		expect(res.markdown).toContain('m_era=2026 2026 2026 2026 2026th AD Anno Domini AD');
		expect(res.markdown).toContain('m_empty=\n');
		expect(res.markdown).toContain('m_default=2026-10-31T14:05:09Z');
		expect(res.markdown).toContain('invalid_m=not-a-date');
		expect(res.markdown).toContain('nil_m=\n');
		expect(res.markdown).toContain('pick_m=Alpha:2026-10-31;');

		// French `@language` localizes month/weekday tokens and `"long"` preset
		const frRes = await renderRhizomeTemplate(
			'{{ @today | date: "dddd D MMMM YYYY" }} | {{ @today | date: "long" }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { referenceTimeMs: refMs, timeZone: 'UTC', language: 'fr' },
			},
		);
		expect(frRes.ok).toBe(true);
		expect(frRes.markdown.toLowerCase()).toContain('samedi 31 octobre 2026');
		expect(frRes.markdown.toLowerCase()).toContain('31 octobre 2026');

		// Retired strftime format fails in Pass 1 with actionable Moment hint
		const strftimeRes = await renderRhizomeTemplate('{{ @today | date: "%Y-%m-%d" }}', {
			runQueries: async () => ({}),
			runtimeContext: { referenceTimeMs: refMs, timeZone: 'UTC' },
		});
		expect(strftimeRes.ok).toBe(false);
		expect(strftimeRes.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		expect(strftimeRes.diagnostics[0]?.issue).toContain('strftime');

		const directPicked = pickFilter(
			{ modified: refMs },
			parseArgListFromString('(modified | date: "YYYY-MM-DD", tz: "UTC") as momentDate'),
		) as Record<string, unknown>;
		expect(directPicked.momentDate).toBe('2026-10-31');
	});

	it('parses valid {% query <name> [, cutoff: <Expr>] %} permutations (including dynamic expressions) and rejects invalid options', async () => {
		const dummySpan = { startOffset: 0, endOffset: 10, startLine: 1, startColumn: 1 };

		expect(DEFAULT_QUERY_CUTOFF).toBe(5_000);

		expect(parseQueryTagArgs('tasks', dummySpan)).toMatchObject({
			ok: true,
			name: 'tasks',
			cutoff: 5_000,
			explicitCutoff: false,
			cutoffExpr: null,
		});
		expect(parseQueryTagArgs('tasks, cutoff: 500', dummySpan)).toMatchObject({
			ok: true,
			name: 'tasks',
			cutoff: 500,
			explicitCutoff: true,
			cutoffExpr: null,
		});
		expect(parseQueryTagArgs('tasks, cutoff:500', dummySpan)).toMatchObject({
			ok: true,
			name: 'tasks',
			cutoff: 500,
			explicitCutoff: true,
			cutoffExpr: null,
		});
		expect(parseQueryTagArgs('tasks, cutoff: 0', dummySpan)).toMatchObject({
			ok: true,
			name: 'tasks',
			cutoff: 0,
			explicitCutoff: true,
		});
		expect(parseQueryTagArgs('tasks, cutoff: 9007199254740991', dummySpan)).toMatchObject({
			ok: true,
			name: 'tasks',
			cutoff: Number.MAX_SAFE_INTEGER,
			explicitCutoff: true,
		});

		const invalidInputs = [
			'this',
			'@this',
			'query',
			'@query',
			'@tasks',
			'explain',
			'tasks explain',
			'tasks, explain',
			'cutoff',
			'cutoff: 10',
			'tasks cutoff: 10',
			'tasks, cutoff: -1',
			'tasks, cutoff: 1.5',
			'tasks, cutoff: "10"',
			'tasks, cutoff: true',
			'tasks, cutoff: 9007199254740992',
			'tasks, cutoff: 10, cutoff: 20',
			'tasks, extra: 10',
		];

		for (const raw of invalidInputs) {
			const res = parseQueryTagArgs(raw, dummySpan);
			expect(res.ok, `expected "${raw}" to fail`).toBe(false);
			if (!res.ok) {
				expect(res.diagnostic.code).toBe('INVALID_QUERY_TAG_ARGS');
				expect(res.diagnostic.hint).toBeTruthy();
			}
		}

		// Dynamic expression cutoff: `(1 + 1)`
		const dynRes = await renderRhizomeTemplate(
			'{% query items, cutoff: (1 + 1) %}#item{% endquery %}Size={{ query.items.size }}',
			{ runQueries: async () => ({ items: [{}, {}, {}] }) },
		);
		expect(dynRes.ok).toBe(true);
		expect(dynRes.markdown).toContain('Size=2');
	});

	it('truncates Pass 2 payloads at default (5,000) and custom cutoffs without mutating input arrays, bypasses cutoff: 0, and stacks alphabetical [!warning]- callouts', async () => {
		const raw5001 = Array.from({ length: 5_001 }, (_, idx) => ({ id: idx + 1 }));
		const payload5001 = { items: raw5001 };

		const defaultSource =
			'\n{% query items %}#item{% endquery %}\nCount={{ query.items.size }} First={{ query.items[0].id }} Last={{ query.items[4999].id }}';
		const defaultParsed = parseRhizomeTemplatePass1(defaultSource);
		const defaultRes = await renderParsedRhizomeTemplate(
			defaultSource,
			defaultParsed,
			payload5001,
			{ sourcePath: 'Dashboards/Overview.md' },
		);
		expect(defaultRes.ok).toBe(true);
		expect(raw5001).toHaveLength(5_001);
		expect(payload5001.items).toBe(raw5001);
		expect(defaultRes.markdown).toBe(
			[
				'> [!warning]- Query `items` 5,001 matches; cut-off at 5,000',
				'> Defined inline in this codeblock in [[Dashboards/Overview.md]] (line 2). Results are truncated in vault scan order before Liquid filters run:',
				'> - Narrow the query filters to match fewer notes.',
				'> - Set `cutoff: 0` and pipe through `| sort: ... | slice: 0, N` to take the top `N` across all matches.',
				'> - Raise `cutoff: <number>` (or `cutoff: 0` for no limit) in `{% query items %}` if the template needs every match.',
				'',
				'\n\nCount=5000 First=1 Last=5000',
			].join('\n'),
		);

		const unlimitedSource =
			'{% query items, cutoff: 0 %}#item{% endquery %}Count={{ query.items.size }}';
		const unlimitedRes = await renderRhizomeTemplate(unlimitedSource, {
			runQueries: async () => ({ items: raw5001 }),
		});
		expect(unlimitedRes.ok).toBe(true);
		expect(unlimitedRes.markdown).toBe('Count=5001');

		const multiEmptyBodySource = [
			'{% query zebra, cutoff: 2 %}#z{% endquery %}',
			'{% query beta, cutoff: 1 %}#b{% endquery %}',
			'{% query Alpha, cutoff: 3 %}#a{% endquery %}',
		].join('\n');
		const multiRes = await renderRhizomeTemplate(multiEmptyBodySource, {
			runQueries: async () => ({
				zebra: [{}, {}, {}],
				beta: Array.from({ length: 1_234 }, () => ({})),
				Alpha: [{}, {}, {}, {}],
			}),
		});
		expect(multiRes.ok).toBe(true);
		const alphaIdx = multiRes.markdown.indexOf('Query `Alpha` 4 matches; cut-off at 3');
		const betaIdx = multiRes.markdown.indexOf('Query `beta` 1,234 matches; cut-off at 1');
		const zebraIdx = multiRes.markdown.indexOf('Query `zebra` 3 matches; cut-off at 2');
		expect(alphaIdx).toBeGreaterThanOrEqual(0);
		expect(betaIdx).toBeGreaterThan(alphaIdx);
		expect(zebraIdx).toBeGreaterThan(betaIdx);

		const partialSource = "{% render 'row-query' %}{{ query.shared.size }}";
		const partialRes = await renderRhizomeTemplate(partialSource, {
			runQueries: async () => ({ shared: [1, 2, 3] }),
			readTemplateFile: async (path) =>
				path === '◊Rhizome/partials/row-query.md'
					? 'Prose doc line\n```rhizome\n{% query shared, cutoff: 2 %}#s{% endquery %}\n```'
					: null,
			runtimeContext: { sourcePath: 'Host.md' },
		});
		expect(partialRes.ok).toBe(true);
		expect(partialRes.markdown).toContain(
			'> Defined in [[◊Rhizome/partials/row-query.md]] (line 3).',
		);

		const nearLimitBody = 'a'.repeat(MAX_TEMPLATE_OUTPUT_CHARS - 50);
		const nearLimitSource = '{% query q, cutoff: 1 %}#x{% endquery %}{{ query.q[0] }}';
		const overCapRes = await renderRhizomeTemplate(nearLimitSource, {
			runQueries: async () => ({ q: [nearLimitBody, 'second'] }),
		});
		expect(overCapRes.ok).toBe(false);
		expect(overCapRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
	});

	it('exposes @trigger, @template vs null, and non-enumerable NormalizedFileInfo aliases (ext, ctime, mtime) without altering | json or digestNormalizedDocument', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		expect(cfgRes.ok).toBe(true);
		if (!cfgRes.ok) return;

		const normDoc = normalizeObsidianMetadata(
			{
				path: 'Notes/Alpha.md',
				name: 'Alpha.md',
				basename: 'Alpha',
				extension: 'md',
				parent: { path: 'Notes' },
				stat: {
					ctime: Date.UTC(2026, 10, 20, 8, 15, 0),
					mtime: Date.UTC(2026, 10, 23, 19, 3, 0),
					size: 128,
				},
			},
			{ frontmatter: {} },
			cfgRes.config,
		);

		expect(Object.keys(normDoc.file)).toEqual([
			'path',
			'parent',
			'name',
			'basename',
			'extension',
			'created',
			'modified',
			'size',
		]);
		expect('ext' in normDoc.file).toBe(false);
		expect('ctime' in normDoc.file).toBe(false);
		expect('mtime' in normDoc.file).toBe(false);
		expect(normDoc.file.name).toBe('Alpha.md');
		expect(normDoc.file.extension).toBe('md');

		const plainDocCopy: NormalizedDocument = {
			...normDoc,
			file: {
				path: normDoc.file.path,
				parent: normDoc.file.parent,
				name: normDoc.file.name,
				basename: normDoc.file.basename,
				extension: normDoc.file.extension,
				created: normDoc.file.created,
				modified: normDoc.file.modified,
				size: normDoc.file.size,
			},
		};
		expect(digestNormalizedDocument(normDoc)).toBe(digestNormalizedDocument(plainDocCopy));

		const tplFileInfo = createNormalizedFileInfo({
			path: '◊Rhizome/templates/Daily.md',
			basename: 'Daily',
			parent: '◊Rhizome/templates',
			created: '2026-11-01T00:00',
			modified: '2026-11-01T00:00',
			size: 64,
		});

		const source = [
			'trigger={{ @trigger }}',
			'tpl={% if @template %}{{ @template.file.basename }}:{{ @template.folders.default }}{% else %}NONE{% endif %}',
			'{% query notes %}#work{% endquery %}',
			'ext={{ query.notes[0].file.extension }}|created={{ query.notes[0].file.created }}|modified={{ query.notes[0].file.modified }}',
			'picked={{ query.notes | pick: file.extension as ext, file.created, file.modified | json }}',
			'json={{ query.notes[0].file | json }}',
		].join('\n');

		const dynRes = await renderRhizomeTemplate(source, {
			runQueries: async () => ({ notes: [normDoc] }),
		});
		expect(dynRes.ok).toBe(true);
		expect(dynRes.markdown).toContain('trigger=dynamicCodeblock');
		expect(dynRes.markdown).toContain('tpl=NONE');
		expect(dynRes.markdown).toContain(
			'ext=md|created=2026-11-20T08:15|modified=2026-11-23T19:03',
		);
		expect(dynRes.markdown).toContain(
			'picked=[{"ext":"md","created":"2026-11-20T08:15","modified":"2026-11-23T19:03"}]',
		);

		const newNoteRes = await renderRhizomeTemplate(
			'{{ @trigger }}|{{ @template.folders.default }}',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					trigger: 'newNote',
					template: {
						file: tplFileInfo,
						aliases: [],
						tags: ['daily'],
						cssclasses: [],
						headings: [],
						links: [],
						embeds: [],
						blocks: [],
						tasks: [],
						properties: {},
						backlinks: [],
						locations: { aliases: [], tags: [], properties: [] },
						folders: {
							notebookNavigator: 'Journal',
							obsidianFiles: 'Inbox',
							activeNote: '',
							fallback: '',
							default: 'Journal',
						},
					},
				},
			},
		);
		expect(newNoteRes.ok).toBe(true);
		expect(newNoteRes.markdown).toBe('newNote|Journal');
	});

	it('evaluates static queries in Pass 1.5 and defers this.* + transitive query.* dependents to Pass 2 after {% target %} and {% frontmatter %} in newNote mode', async () => {
		const calls: Array<{
			queries: Record<string, string>;
			hostPath: string | null;
			hostTags: readonly string[];
			priorQueryPaths: Record<string, readonly string[]> | undefined;
		}> = [];

		const source = [
			'{% query staticProjects, cutoff: 1 %}#project{% endquery %}',
			'{% target "Areas/Work/Q4 Plan" %}',
			'{% frontmatter "q4" as tags %}',
			'{% query byThisTag %}tags == this.tags and file.parent == this.file.parent{% endquery %}',
			'{% query downstream %}links -> query.byThisTag and links -> query.staticProjects{% endquery %}',
			'static={{ query.staticProjects.size }}|host={{ query.byThisTag[0].file.basename }}|down={{ query.downstream[0].file.basename }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async (qMap, lazyOpts) => {
				calls.push({
					queries: { ...qMap },
					hostPath: lazyOpts?.hostDoc?.file.path ?? null,
					hostTags: lazyOpts?.hostDoc?.tags ?? [],
					priorQueryPaths: lazyOpts?.priorQueryPaths
						? { ...lazyOpts.priorQueryPaths }
						: undefined,
				});
				if ('staticProjects' in qMap) {
					return {
						staticProjects: [
							{ file: { path: 'Projects/P1.md', basename: 'P1' } },
							{ file: { path: 'Projects/P2.md', basename: 'P2' } },
						],
					};
				}
				if ('byThisTag' in qMap) {
					return {
						byThisTag: [{ file: { path: 'Areas/Work/Match1.md', basename: 'Match1' } }],
					};
				}
				return {
					downstream: [{ file: { path: 'Areas/Work/Down1.md', basename: 'Down1' } }],
				};
			},
			runtimeContext: {
				trigger: 'newNote',
				timeZone: 'UTC',
			},
		});

		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('static=1|host=Match1|down=Down1');
		expect(calls).toHaveLength(3);
	});

	it('rejects {% query %} nested inside {% for %} with QUERY_IN_LOOP_ERROR in Pass 1 and emits non-fatal LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING under interactive layouts', async () => {
		const forRes = await renderRhizomeTemplate(
			'{% for i in (1..2) %}{% query q %}#work{% endquery %}{% endfor %}',
			{
				runQueries: async () => ({}),
			},
		);
		expect(forRes.ok).toBe(false);
		expect(forRes.diagnostics[0]?.code).toBe('QUERY_IN_LOOP_ERROR');

		const layoutFiles: Record<string, string> = {
			'◊Rhizome/layouts/interactive.md': [
				'```rhizome',
				'{% prompt text: "Untitled" as title %}',
				'# {{ @input.title | default: "FallbackTitle" }}',
				'{% block body %}{% endblock %}',
				'```',
			].join('\n'),
		};

		// Reading `@input.*` outside `{% block %}` under an interactive layout emits non-fatal warning AND still renders ok: true in dynamicCodeblock!
		const outsideBlockSrc = [
			"{% layout 'interactive' %}",
			'{% assign early = @input.title %}',
			'{% block body %}Body:{{ @input.title | default: "EmptyInDynamic" }}{% endblock %}',
		].join('\n');
		const warnRes = await renderRhizomeTemplate(outsideBlockSrc, {
			runQueries: async () => ({}),
			readTemplateFile: async (p) => layoutFiles[p] ?? null,
			runtimeContext: { trigger: 'dynamicCodeblock' },
		});
		expect(warnRes.ok).toBe(true);
		expect(warnRes.markdown).toContain('# FallbackTitle');
		expect(warnRes.markdown).toContain('Body:EmptyInDynamic');
		expect(warnRes.diagnostics).toHaveLength(1);
		expect(warnRes.diagnostics[0]?.code).toBe('LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING');
		expect(warnRes.diagnostics[0]?.severity).toBe('warning');

		const outputOutsideBlockSrc = [
			"{% layout 'interactive' %}",
			'{{ @input.title }}',
			'{% block body %}Body{% endblock %}',
		].join('\n');
		const outputWarnRes = await renderRhizomeTemplate(outputOutsideBlockSrc, {
			runQueries: async () => ({}),
			readTemplateFile: async (p) => layoutFiles[p] ?? null,
			runtimeContext: { trigger: 'dynamicCodeblock' },
		});
		expect(outputWarnRes.ok).toBe(true);
		expect(outputWarnRes.diagnostics).toHaveLength(1);
		expect(outputWarnRes.diagnostics[0]?.code).toBe('LAYOUT_INPUT_OUTSIDE_BLOCK_WARNING');

		// Reading `@input.*` ONLY inside `{% block %}` (even when static Markdown prose or `{% raw %}` mentions `@input` outside `{% block %}`) produces zero warnings!
		const insideBlockSrc = [
			"{% layout 'interactive' %}",
			'Static prose mentioning @input.title and `@input.author` outside block.',
			'{% raw %}{{ @input.title }}{% endraw %}',
			'{% block body %}Body:{{ @input.title | default: "Clean" }}{% endblock %}',
		].join('\n');
		const cleanRes = await renderRhizomeTemplate(insideBlockSrc, {
			runQueries: async () => ({}),
			readTemplateFile: async (p) => layoutFiles[p] ?? null,
			runtimeContext: { trigger: 'dynamicCodeblock' },
		});
		expect(cleanRes.ok).toBe(true);
		expect(cleanRes.diagnostics).toEqual([]);

		// Reaching `{% prompt %}` / `{% suggest %}` in one-time `newNote` / `atCursor` fails deterministically ahead of Stage 4
		const oneTimePrompt = await renderRhizomeTemplate('{% prompt text: "" as title %}', {
			runQueries: async () => ({}),
			runtimeContext: { trigger: 'newNote' },
		});
		expect(oneTimePrompt.ok).toBe(false);
		expect(oneTimePrompt.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
	});

	it('seeds empty [] buckets and priorQueryPaths for lazy Pass-2 queries inside untaken conditionals in newNote mode', async () => {
		let downstreamPriorPaths: Record<string, readonly string[]> | undefined;
		const source = [
			'{%- if false -%}{% query skipped %}tags == this.tags{% endquery %}{%- endif -%}',
			'{%- query downstream -%}links -> query.skipped{%- endquery -%}',
			'skipped={{ query.skipped.size }}|down={{ query.downstream.size }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async (qMap, lazyOpts) => {
				if ('downstream' in qMap) {
					downstreamPriorPaths = lazyOpts?.priorQueryPaths
						? { ...lazyOpts.priorQueryPaths }
						: undefined;
					return { downstream: [] };
				}
				return {};
			},
			runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
		});

		expect(res.ok).toBe(true);
		expect(res.markdown.trim()).toBe('skipped=0|down=0');
		expect(downstreamPriorPaths).toEqual({ skipped: [] });
	});

	it('propagates 4VL VACUOUS and INVALID through arithmetic in where/reject filters and enforces directional temporal ==', async () => {
		const cfgRes = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: {
				done: 'number',
				total: 'number',
				due: 'date',
			},
		});
		if (!cfgRes.ok) throw new Error('Expected valid config');
		const cfg = cfgRes.config;
		const refMs = Date.UTC(2026, 9, 22, 12, 0, 0);

		const makeNote = (basename: string, fm: Record<string, unknown>): NormalizedDocument =>
			normalizeObsidianMetadata(
				{
					path: `${basename}.md`,
					name: `${basename}.md`,
					basename,
					extension: 'md',
					parent: { path: '/' },
					stat: { ctime: refMs, mtime: refMs, size: 100 },
				},
				{ frontmatter: fm },
				cfg,
			);

		const items = [
			makeNote('HighRatio', {
				done: 9,
				total: 10,
				start: '2026-10-01',
				due: '2026-10-22',
				window: '2026-10',
			}),
			makeNote('LowRatio', {
				done: 2,
				total: 10,
				start: '2026-10-01',
				due: '2026-11-15',
				window: '2026-10-22',
			}),
			makeNote('ZeroDiv', { done: 5, total: 0 }),
			makeNote('Mistyped', { done: 5, total: 'TBD', start: 'TBD', due: '2026-10-22' }),
		];

		const tpl = [
			'{%- query all -%}{%- endquery -%}',
			'where_ratio={{ query.all | where: (.done / .total >= 0.8) | map: file.basename | join: "," }}',
			'where_not_ratio={{ query.all | where: (not (.done / .total >= 0.8)) | map: file.basename | join: "," }}',
			'where_div_null={{ query.all | where: ((.done / .total) is null) | map: file.basename | join: "," }}',
			'where_div_inv={{ query.all | where: ((.done / .total) is invalid) | map: file.basename | join: "," }}',
			'where_date_sub_gt30={{ query.all | where: ((.due - .start) > 30d) | map: file.basename | join: "," }}',
			'where_date_sub_null={{ query.all | where: ((.due - .start) is null) | map: file.basename | join: "," }}',
			'where_date_sub_inv={{ query.all | where: ((.due - .start) is invalid) | map: file.basename | join: "," }}',
			'reject_ratio={{ query.all | reject: (.done / .total >= 0.8) | map: file.basename | join: "," }}',
			'dir_fine_in_coarse={{ query.all | where: (@today == .window) | map: file.basename | join: "," }}',
			'dir_coarse_in_fine={{ query.all | where: (.window == @today) | map: file.basename | join: "," }}',
			'now_min={{ @now }}|now_sec={{ @now + 5s }}|now_ms={{ @now + 250ms }}',
		].join('\n');

		const res = await renderRhizomeTemplate(tpl, {
			runQueries: async () => ({ all: items }),
			runtimeContext: {
				referenceTimeMs: refMs,
				timeZone: 'UTC',
				resolvedConfig: cfg,
			},
		});

		expect(res.ok).toBe(true);
		expect(res.markdown).toBe(
			[
				'where_ratio=HighRatio',
				'where_not_ratio=LowRatio',
				'where_div_null=ZeroDiv',
				'where_div_inv=Mistyped',
				'where_date_sub_gt30=LowRatio',
				'where_date_sub_null=ZeroDiv',
				'where_date_sub_inv=Mistyped',
				'reject_ratio=LowRatio,ZeroDiv,Mistyped',
				'dir_fine_in_coarse=HighRatio,LowRatio',
				'dir_coarse_in_fine=LowRatio',
				'now_min=2026-10-22T12:00|now_sec=2026-10-22T12:00:05|now_ms=2026-10-22T12:00:00.250',
			].join('\n'),
		);
	});

	it('freezes ParsedRhizomeTemplate and isolates concurrent Pass-2 renders without serialization cross-talk', async () => {
		const tpl = [
			'{% query base %}#seed{% endquery %}',
			'{% target @target %}',
			'{% query linked, cutoff: 1 %}links -> query.base and .owner == this.file.path{% endquery %}',
			'Target={{ @target }}|Base={{ query.base | map: file.basename | join: "," }}|Linked={{ query.linked | map: file.basename | join: "," }}',
		].join('\n');

		const parsed = await parseRhizomeTemplatePass1Async(tpl);
		expect(Object.isFrozen(parsed)).toBe(true);
		expect(Object.isFrozen(parsed.env)).toBe(true);
		expect(Object.isFrozen(parsed.env.queries)).toBe(true);
		expect(Object.isFrozen(parsed.env.diagnostics)).toBe(true);
		expect(Object.isFrozen(parsed.templates)).toBe(true);

		// Interleave render A (pauses until render B enters lazyRunQueries) to prove parallel execution
		let releaseRenderA!: () => void;
		const renderAGate = new Promise<void>((r) => {
			releaseRenderA = r;
		});
		const executionOrder: string[] = [];

		const renderA = renderParsedRhizomeTemplate(
			tpl,
			parsed,
			{
				base: [{ file: { path: 'Seeds/Alpha.md', basename: 'Alpha' } }],
			},
			{
				trigger: 'newNote',
				isReactive: false,
				initialTargetPath: 'Out/AlphaTarget.md',
				sourcePath: 'Templates/Test.md',
			},
			async (_q, lazyOpts) => {
				executionOrder.push('A:start');
				await renderAGate;
				executionOrder.push('A:resume');
				expect(lazyOpts?.hostDoc?.file.path).toBe('Out/AlphaTarget.md');
				expect(lazyOpts?.priorQueryPaths).toEqual({ base: ['Seeds/Alpha.md'] });
				// Return 2 rows with cutoff: 1 -> triggers lazy cutoff callout ONLY on render A!
				return {
					linked: [
						{ file: { path: 'Out/A1.md', basename: 'A1' } },
						{ file: { path: 'Out/A2.md', basename: 'A2' } },
					],
				};
			},
		);

		const renderB = renderParsedRhizomeTemplate(
			tpl,
			parsed,
			{
				base: [{ file: { path: 'Seeds/Beta.md', basename: 'Beta' } }],
			},
			{
				trigger: 'newNote',
				isReactive: false,
				initialTargetPath: 'Out/BetaTarget.md',
				sourcePath: 'Templates/Test.md',
			},
			async (_q, lazyOpts) => {
				executionOrder.push('B:run');
				expect(lazyOpts?.hostDoc?.file.path).toBe('Out/BetaTarget.md');
				expect(lazyOpts?.priorQueryPaths).toEqual({ base: ['Seeds/Beta.md'] });
				releaseRenderA();
				// Return 1 row with cutoff: 1 -> NO lazy cutoff callout on render B!
				return {
					linked: [{ file: { path: 'Out/B1.md', basename: 'B1' } }],
				};
			},
		);

		// Execute both Pass-2 renders concurrently to verify zero state cross-talk
		const [resA, resB] = await Promise.all([renderA, renderB]);
		expect(executionOrder).toEqual(['A:start', 'B:run', 'A:resume']);
		expect(resA.ok).toBe(true);
		expect(resB.ok).toBe(true);
		expect(resA.markdown).toContain('[!warning]- Query `linked` 2 matches; cut-off at 1');
		expect(resA.markdown).toContain('Base=Alpha|Linked=A1');
		expect(resB.markdown).not.toContain('[!warning]-');
		expect(resB.markdown.trim()).toBe('Target=Out/BetaTarget.md|Base=Beta|Linked=B1');
	});
});
