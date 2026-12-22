import type { App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { computeCodeBlockSentinelHash } from '../../src/adapters/render-sentinel-store';
import {
	buildSamplePreviewFailureCallout,
	composeSamplePreviewMarkdown,
} from '../../src/adapters/sample-preview-callouts';
import { initEngineConfig } from '../../src/core/search';
import {
	buildQueryExplainCallouts,
	buildTemplateExplainPlanCallout,
	createVaultLiquidFs,
	extractSinglePartialOrLayoutBlock,
	hasDoNotIndexFrontmatterText,
	isPathInPartialsOrLayoutsFolder,
	parseRhizomeTemplatePass1Async,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
	resolvePartialOrLayoutKind,
	resolveTemplateFolders,
	sampleStaticQueryBatch,
} from '../../src/core/templates';
import { TemplateErrorModal } from '../../src/ui/template-error-modal';
import { discoverExecutableTemplates } from '../../src/ui/template-picker-modal';
import { createMockApp, TFile } from '../support/mock-obsidian-app';

const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Expected valid config');
const resolvedEngineConfig = cfgRes.config;

describe('Chunk 4.1r4 — Single-Codeblock Partials & Layouts Contract', () => {
	it('classifies partial and layout paths while respecting traversal, dot-dirs, configDir, and logsFolder', () => {
		expect(resolvePartialOrLayoutKind('Rhizome/partials/card.md')).toBe('partial');
		expect(resolvePartialOrLayoutKind('Rhizome/layouts/frame.md')).toBe('layout');
		expect(resolvePartialOrLayoutKind('Rhizome/templates/daily.md')).toBeNull();
		expect(resolvePartialOrLayoutKind('Rhizome/logs/debug.md')).toBeNull();
		expect(resolvePartialOrLayoutKind('Rhizome/partials/../logs/debug.md')).toBeNull();
		expect(resolvePartialOrLayoutKind('Rhizome/partials/.hidden/card.md')).toBeNull();
		expect(
			isPathInPartialsOrLayoutsFolder('Test/_rhizome/partials/sub/row.md', {
				rhizomeFolder: 'Test/_rhizome',
				configDir: '.obsidian',
			}),
		).toBe(true);
		expect(hasDoNotIndexFrontmatterText('---\n◊Rhizome: {"001": "skip"}\n---\nbody')).toBe(
			true,
		);
		expect(
			hasDoNotIndexFrontmatterText('\uFEFF---  \n◊Rhizome:\n  "001": skip\n...  \nbody'),
		).toBe(true);
		expect(hasDoNotIndexFrontmatterText('---\r◊Rhizome: {"001": "skip"}\r---\rbody')).toBe(
			true,
		);
		expect(hasDoNotIndexFrontmatterText('---\ntitle: Normal\n---\nbody')).toBe(false);
	});

	it('ignores surrounding YAML frontmatter, prose, comments, and non-Rhizome fences while stripping opening-fence options on caller loads', async () => {
		const layoutMdV1 = [
			'---',
			'title: Report Shell Layout',
			'tags: [docs, layout-doc]',
			'---',
			'',
			'# Report Shell',
			'%% Author note about how to use this layout %%',
			'',
			'```liquid',
			'{% layout "shell" %}',
			'```',
			'',
			'```rhizome-sample from "Notes/IgnoredByCaller.md" closed',
			'SHELL(host={{ this.file.basename }}):{% block main %}{% endblock %}',
			'```',
			'',
			'Trailing documentation footer that must never render in callers.',
		].join('\n');

		const partialMdV1 = [
			'---',
			'description: Renders one project card',
			'---',
			'',
			'## Usage example',
			'```markdown',
			'Example output preview',
			'```',
			'',
			'~~~rhizome from "Notes/AlsoIgnored.md" active',
			'[{{ label }}@{{ this.file.basename }}]',
			'~~~',
			'',
			'More trailing documentation prose.',
		].join('\n');

		const files: Record<string, string> = {
			'Rhizome/layouts/shell.md': layoutMdV1,
			'Rhizome/partials/card.md': partialMdV1,
		};

		const callerSource = [
			'{% layout "shell" %}',
			'{% target "Projects/GeneratedReport" %}',
			'{% block main %}{% render "card", "Alpha" as label %}{% endblock %}',
		].join('\n');

		const parsed1 = await parseRhizomeTemplatePass1Async(
			callerSource,
			undefined,
			async (p) => files[p] ?? null,
		);
		expect(parsed1.env.diagnostics).toEqual([]);

		const res = await renderRhizomeTemplate(callerSource, {
			runQueries: async () => ({
				'◊host': [{ file: { basename: 'CallerHost', path: 'Projects/CallerHost.md' } }],
			}),
			readTemplateFile: async (p) => files[p] ?? null,
			runtimeContext: { trigger: 'newNote', timeZone: 'UTC' },
		});

		expect(res.ok).toBe(true);
		expect(res.targetPath).toBe('Projects/GeneratedReport.md');
		expect(res.markdown).toBe('SHELL(host=GeneratedReport):[Alpha@GeneratedReport]');
		expect(res.markdown).not.toContain('Report Shell');
		expect(res.markdown).not.toContain('Trailing documentation');
		expect(res.markdown).not.toContain('Usage example');

		// Editing YAML frontmatter or surrounding documentation prose does NOT alter sentinel hash
		const partialMdV2 = [
			'---',
			'description: Completely rewritten documentation header!',
			'updated: 2026-12-15',
			'---',
			'',
			'# Brand new docs and extra examples',
			'```liquid',
			'{{ something_else }}',
			'```',
			'',
			'~~~rhizome from "Notes/DifferentSimulatedHost.md" closed',
			'[{{ label }}@{{ this.file.basename }}]',
			'~~~',
			'',
			'Rewritten footer paragraph.',
		].join('\n');
		files['Rhizome/partials/card.md'] = partialMdV2;

		const parsed2 = await parseRhizomeTemplatePass1Async(
			callerSource,
			undefined,
			async (p) => files[p] ?? null,
		);
		const h1 = computeCodeBlockSentinelHash(
			'Host.md',
			callerSource,
			parsed1.env.fileSources,
			'rhizome',
		);
		const h2 = computeCodeBlockSentinelHash(
			'Host.md',
			callerSource,
			parsed2.env.fileSources,
			'rhizome',
		);
		expect(h2).toBe(h1);
	});

	it('keeps VaultLiquidFs.exists() true while failing readFile() / Pass 1 with anti-jargon TEMPLATE_SYNTAX_ERROR on 0 blocks, 2+ blocks, unclosed fences, and fenceInfoError', async () => {
		const badFiles: Record<string, string> = {
			'Rhizome/partials/empty.md': '',
			'Rhizome/partials/prose-only.md':
				'---\ntitle: Card\n---\n\n# Only Prose Here\nNo fence.',
			'Rhizome/partials/two-blocks.md': [
				'# Two Blocks',
				'```rhizome',
				'First={{ 1 }}',
				'```',
				'Middle prose',
				'```rhizome-sample',
				'Second={{ 2 }}',
				'```',
			].join('\n'),
			'Rhizome/layouts/unclosed.md': [
				'# Layout',
				'```rhizome',
				'{% block %}{% endblock %}',
			].join('\n'),
			'Rhizome/partials/bad-fence-opt.md': [
				'# Partial',
				'```rhizome bogus-flag',
				'Hello',
				'```',
			].join('\n'),
		};

		const folders = resolveTemplateFolders();
		const fs = createVaultLiquidFs(folders, async (p) => badFiles[p] ?? null);
		for (const filepath of Object.keys(badFiles)) {
			expect(await fs.exists(filepath)).toBe(true);
		}
		expect(await fs.exists('Rhizome/partials/does-not-exist.md')).toBe(false);

		const bannedJargon = [
			'VaultLiquidFs',
			'TopLevelRhizomeBlock',
			'fenceInfoError',
			'ENOENT',
			'bodyTo',
			'TaggedTemplateDiagnosticError',
		];

		// 1. Empty 0-block partial: span is null and NEVER leaks the caller's {% render %} span; duplicate renders deduplicate
		const emptyRes = await renderRhizomeTemplate(
			'Caller prefix\n{% render "empty" %}\n{% render "empty" %}',
			{
				runQueries: async () => ({}),
				readTemplateFile: async (p) => badFiles[p] ?? null,
			},
		);
		expect(emptyRes.ok).toBe(false);
		expect(emptyRes.diagnostics).toHaveLength(1);
		expect(emptyRes.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
		expect(emptyRes.diagnostics[0]?.file).toBe('Rhizome/partials/empty.md');
		expect(emptyRes.diagnostics[0]?.span).toBeNull();
		expect(emptyRes.markdown).toContain("(in 'Rhizome/partials/empty.md')");
		expect(emptyRes.markdown).not.toContain('Caller prefix');

		// 2. Non-empty 0-block partial after YAML frontmatter -> points to line 5 (# Only Prose Here)
		const proseRes = await renderRhizomeTemplate('{% render "prose-only" %}', {
			runQueries: async () => ({}),
			readTemplateFile: async (p) => badFiles[p] ?? null,
		});
		expect(proseRes.ok).toBe(false);
		expect(proseRes.diagnostics[0]?.span?.startLine).toBe(5);
		expect(proseRes.markdown).toContain(
			"(in 'Rhizome/partials/prose-only.md', line 5, column 1)",
		);
		expect(proseRes.markdown).toContain('5 | ‼️# Only Prose Here‼️');

		// 3. 2+ blocks -> points to second opening fence at line 6
		const twoRes = await renderRhizomeTemplate('{% render "two-blocks" %}', {
			runQueries: async () => ({}),
			readTemplateFile: async (p) => badFiles[p] ?? null,
		});
		expect(twoRes.ok).toBe(false);
		expect(twoRes.diagnostics[0]?.span?.startLine).toBe(6);
		expect(twoRes.markdown).toContain(
			"(in 'Rhizome/partials/two-blocks.md', line 6, column 1)",
		);
		expect(twoRes.markdown).toContain('6 | ‼️```rhizome-sample‼️');

		// 4. Unclosed fence -> points to opening fence at line 2
		const unclosedRes = await renderRhizomeTemplate('{% layout "unclosed" %}Body', {
			runQueries: async () => ({}),
			readTemplateFile: async (p) => badFiles[p] ?? null,
		});
		expect(unclosedRes.ok).toBe(false);
		expect(unclosedRes.diagnostics[0]?.file).toBe('Rhizome/layouts/unclosed.md');
		expect(unclosedRes.diagnostics[0]?.span?.startLine).toBe(2);
		expect(unclosedRes.markdown).toContain(
			"(in 'Rhizome/layouts/unclosed.md', line 2, column 1)",
		);

		// 5. Invalid fence option -> points to 'bogus-flag' on line 2
		const badOptRes = await renderRhizomeTemplate('{% render "bad-fence-opt" %}', {
			runQueries: async () => ({}),
			readTemplateFile: async (p) => badFiles[p] ?? null,
		});
		expect(badOptRes.ok).toBe(false);
		expect(badOptRes.diagnostics[0]?.span?.startLine).toBe(2);
		expect(badOptRes.markdown).toContain('2 | ```rhizome ‼️bogus-flag‼️');

		for (const r of [emptyRes, proseRes, twoRes, unclosedRes, badOptRes]) {
			const text = `${r.diagnostics[0]?.issue ?? ''} ${r.diagnostics[0]?.hint ?? ''}`;
			for (const word of bannedJargon) {
				expect(text).not.toContain(word);
			}
		}

		// Direct unit edge case: frontmatter-only partial with trailing newline falls back to line 1 ('---')
		const fmOnly = extractSinglePartialOrLayoutBlock('---\ntitle: Only FM\n---\n', {
			filepath: 'Rhizome/partials/fm-only.md',
			kind: 'partial',
		});
		expect(fmOnly.ok).toBe(false);
		if (!fmOnly.ok) {
			expect(fmOnly.reason).toBe('zero-blocks');
			expect(fmOnly.diagnostic.span?.startLine).toBe(1);
		}
	});

	it('reports exact 1-based vault .md line numbers across [!danger] callouts, Template Walkthrough, Sample preview unavailable, Query Defined provenance, cutoffs, root-only {% query %}, DUPLICATE_QUERY_NAME, and TemplateErrorModal', async () => {
		// Partial opens fence on line 10 -> bodyStartLine = 11 -> lineOffset = 10.
		// Inside the block:
		//   block line 1 (.md line 11): comment
		//   block line 2 (.md line 12): comment (the root caller owns the {% query %})
		//   block line 3 (.md line 13): {{ start_d..end_d }} (runtime error!)
		const partialMd = [
			'---', // 1
			'title: Documented Partial', // 2
			'---', // 3
			'', // 4
			'# Overview', // 5
			'This partial has 8 lines of frontmatter + prose before the fence.', // 6
			'```liquid', // 7
			'{{ example }}', // 8
			'```', // 9
			'```rhizome', // 10 -> bodyStartLine = 11 -> lineOffset = 10!
			'{% # block line 1 (.md line 11) %}', // 11
			'{% # block line 2 (.md line 12) %}', // 12
			'{{ start_d..end_d }}', // 13
			'```', // 14
		].join('\n');

		const files: Record<string, string> = {
			'Rhizome/partials/documented.md': partialMd,
		};

		// A. Valid render with root query cutoff triggered -> root query provenance reports line 1!
		const okCaller = [
			'{% query items, cutoff: 1 %}#item{% endquery %}',
			'{% render "documented", "2026-10-01" as start_d, "2026-10-05" as end_d %}',
		].join('\n');
		const parsedOk = await parseRhizomeTemplatePass1Async(
			okCaller,
			undefined,
			async (p) => files[p] ?? null,
		);
		expect(parsedOk.env.fileLineOffsets.get('Rhizome/partials/documented.md')).toBe(10);

		const okRes = await renderRhizomeTemplate(okCaller, {
			runQueries: async () => ({ items: [{}, {}] }),
			readTemplateFile: async (p) => files[p] ?? null,
			runtimeContext: { sourcePath: 'Notes/Host.md', timeZone: 'UTC' },
		});
		expect(okRes.ok).toBe(true);
		expect(okRes.markdown).toContain(
			'> Defined inline in this codeblock in [[Notes/Host.md]] (line 1).',
		);

		const sampled = sampleStaticQueryBatch(
			parsedOk.env.queries,
			{ items: Array.from({ length: 6_000 }, () => ({})) },
			{ sourcePath: 'Notes/Host.md', timeZone: 'UTC' },
			parsedOk.env.fileLineOffsets,
		);
		expect(sampled.calloutsMarkdown).toContain(
			'> Defined inline in this codeblock in [[Notes/Host.md]] (line 1).',
		);

		// Query Explain callout Defined provenance also reports line 1 of the root codeblock!
		const queryExplain = buildQueryExplainCallouts({
			queries: parsedOk.env.queries,
			resolvedConfig: resolvedEngineConfig,
			referenceTimeMs: Date.UTC(2026, 11, 15),
			isNewNoteMode: false,
			metricsByName: sampled.metricsByName,
		});
		expect(queryExplain.callouts.join('\n\n')).toContain(
			'- **Defined**: Line 1 of this codeblock',
		);

		// B. Runtime error on block line 3 -> reports .md line 13 across every surface!
		const failCaller = [
			'{% query items, cutoff: 1 %}#item{% endquery %}',
			'{% render "documented", "2026-10-05" as start_d, "2026-10-01" as end_d %}',
		].join('\n');
		const parsedFail = await parseRhizomeTemplatePass1Async(
			failCaller,
			undefined,
			async (p) => files[p] ?? null,
		);
		const failRes = await renderParsedRhizomeTemplate(
			failCaller,
			parsedFail,
			{ items: [{}] },
			{ timeZone: 'UTC' },
		);
		expect(failRes.ok).toBe(false);
		expect(failRes.markdown).toContain(
			"(in 'Rhizome/partials/documented.md', line 13, column 4)",
		);
		expect(failRes.markdown).toContain('13 | {{ ‼️start_d..end_d‼️ }}');

		const walkthrough = buildTemplateExplainPlanCallout({
			source: failCaller,
			parsed: parsedFail,
			renderResult: failRes,
			metricsByName: new Map(),
			waveByQueryName: new Map([['items', 1]]),
			lazyQueryNames: new Set(),
		});
		expect(walkthrough.calloutMarkdown).toContain(
			'in [[Rhizome/partials/documented.md]] (line 13, column 4)',
		);
		expect(walkthrough.calloutMarkdown).toContain('13 | {{ ‼️start_d..end_d‼️ }}');

		const sampleFailCallout = buildSamplePreviewFailureCallout(
			failRes.diagnostics,
			parsedFail.env.fileLineOffsets,
		);
		expect(sampleFailCallout).toContain(
			'in [[Rhizome/partials/documented.md]] (line 13, column 4)',
		);
		expect(composeSamplePreviewMarkdown(failRes, '', parsedFail.env.fileLineOffsets)).toContain(
			'in [[Rhizome/partials/documented.md]] (line 13, column 4)',
		);

		// TemplateErrorModal also displays (line 13)
		const app = createMockApp() as App;
		const tplFile = Object.assign(new TFile(), {
			path: 'Rhizome/templates/Report.md',
			basename: 'Report',
		});
		const modal = new TemplateErrorModal(app, {
			title: 'Template preflight failed',
			templateFile: tplFile as never,
			errorGroups: [
				{
					blockIndex: 0,
					blockCount: 1,
					fenceStartLine: 1,
					bodyStartLine: 2,
					source: failCaller,
					diagnostics: failRes.diagnostics,
					fileLineOffsets: parsedFail.env.fileLineOffsets,
				},
			],
		});
		modal.onOpen();
		expect(modal.contentEl.textContent).toContain(
			'in Rhizome/partials/documented.md (line 13)',
		);

		// C. Root-only {% query %} boundary: a query inside a partial reports TEMPLATE_SYNTAX_ERROR at its true vault .md line 12!
		files['Rhizome/partials/query-not-allowed.md'] = [
			'---', // 1
			'title: Query Partial', // 2
			'---', // 3
			'', // 4
			'# Overview', // 5
			'Partial query is no longer allowed.', // 6
			'```liquid', // 7
			'{{ example }}', // 8
			'```', // 9
			'```rhizome', // 10
			'{% # block line 1 (.md line 11) %}', // 11
			'{% query items %}#x{% endquery %}', // 12
			'```', // 13
		].join('\n');
		const partialQueryRes = await renderRhizomeTemplate('{% render "query-not-allowed" %}', {
			runQueries: async () => ({}),
			readTemplateFile: async (p) => files[p] ?? null,
		});
		expect(partialQueryRes.ok).toBe(false);
		expect(
			partialQueryRes.diagnostics.some(
				(d) =>
					d.code === 'TEMPLATE_SYNTAX_ERROR' &&
					d.file === 'Rhizome/partials/query-not-allowed.md',
			),
		).toBe(true);
		expect(partialQueryRes.markdown).toContain(
			"(in 'Rhizome/partials/query-not-allowed.md', line 12, column 1)",
		);
		expect(partialQueryRes.markdown).toContain(
			"'{% query %}' is not allowed inside partials or layouts",
		);

		// D. DUPLICATE_QUERY_NAME within a root codeblock still reports the previous definition's true 1-based line!
		const dupRes = await renderRhizomeTemplate(
			'{% query items %}#a{% endquery %}\n{% query items %}#b{% endquery %}',
			{ runQueries: async () => ({}) },
		);
		expect(dupRes.ok).toBe(false);
		expect(dupRes.diagnostics[0]?.code).toBe('DUPLICATE_QUERY_NAME');
		expect(dupRes.diagnostics[0]?.issue).toContain('already defined on line 1, column 1');
	});

	it('keeps discoverExecutableTemplates strictly scoped to templates/ (never partials/ or layouts/)', async () => {
		const mkFile = (path: string) => {
			const slash = path.lastIndexOf('/');
			const name = path.slice(slash + 1);
			return Object.assign(new TFile(), {
				path,
				name,
				basename: name.replace(/\.md$/, ''),
				extension: 'md',
			});
		};
		const app = createMockApp({
			markdownFiles: [
				mkFile('Rhizome/templates/Daily.md'),
				mkFile('Rhizome/partials/Card.md'),
				mkFile('Rhizome/layouts/Base.md'),
			],
		}) as App;
		Object.assign(app.vault, {
			cachedRead: async () => '```rhizome\nHello\n```',
		});
		const items = await discoverExecutableTemplates(app, { rhizomeFolder: 'Rhizome' });
		expect(items.map((i) => i.file.path)).toEqual(['Rhizome/templates/Daily.md']);
	});
});
