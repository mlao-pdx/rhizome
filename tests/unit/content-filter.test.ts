import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', async () => await import('../support/mock-obsidian-app'));
import { initEngineConfig } from '../../src/core/search';
import {
	analyzeInlineRhizomeSpan,
	analyzeRhizomeCodeBlock,
	parseInlineRhizomeExpression,
	parseRhizomeTemplatePass1,
	renderRhizomeTemplate,
	type ContentPort,
} from '../../src/core/templates';

function makeTestContentPort(
	files: Readonly<Record<string, string>>,
	readCounts?: Map<string, number>,
): ContentPort {
	return {
		readNoteContent(vaultPath: string): string | null {
			readCounts?.set(vaultPath, (readCounts.get(vaultPath) ?? 0) + 1);
			return Object.prototype.hasOwnProperty.call(files, vaultPath)
				? files[vaultPath]!
				: null;
		},
		resolveMarkdownLink(rawLinkpath: string) {
			const clean = rawLinkpath.trim();
			if (Object.prototype.hasOwnProperty.call(files, clean)) {
				return { path: clean, isNonMarkdownAsset: !clean.endsWith('.md') };
			}
			const withMd = `${clean}.md`;
			if (Object.prototype.hasOwnProperty.call(files, withMd)) {
				return { path: withMd };
			}
			for (const key of Object.keys(files)) {
				const base = key.split('/').pop() ?? '';
				if (base === clean || base.replace(/\.md$/i, '') === clean) {
					return { path: key, isNonMarkdownAsset: !key.endsWith('.md') };
				}
			}
			return null;
		},
	};
}

function makeNoteMatch(path: string, extraProps: Record<string, unknown> = {}) {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	const slashIdx = path.lastIndexOf('/');
	const folder = slashIdx === -1 ? '' : path.slice(0, slashIdx);
	return Object.freeze({
		file: Object.freeze({ path, name, basename, ext: 'md', folder }),
		properties: Object.freeze({ ...extraProps }),
		tags: Object.freeze([]),
		aliases: Object.freeze([]),
		cssclasses: Object.freeze([]),
		headings: Object.freeze([]),
		links: Object.freeze([]),
		embeds: Object.freeze([]),
		blocks: Object.freeze([]),
		tasks: Object.freeze([]),
		backlinks: Object.freeze([]),
		locations: Object.freeze({ tags: {}, aliases: {}, properties: {} }),
	});
}

describe('| content filter — extraction, exclusions, re-leveling, enrichment, and Pass-1 guards', () => {
	it('strips YAML frontmatter unconditionally and supports whole-body, #Heading, and ^block-id selectors', async () => {
		const files = {
			'Scenes/Ch1.md': [
				'---',
				'secretKey: TOP_SECRET_YAML',
				'status: draft',
				'---',
				'',
				'# Chapter One',
				'',
				'Opening hook paragraph. ^hook-1',
				'',
				'## Scene Prose',
				'',
				'The rain fell softly. ^rain-id',
				'',
				'### Beat A',
				'',
				'Sub-beat details.',
				'',
				'## Author Notes',
				'',
				'| Col | Val |',
				'| --- | --- |',
				'| A   | 1   |',
				'^notes-table',
			].join('\n'),
		};
		const port = makeTestContentPort(files);
		const ch1 = makeNoteMatch('Scenes/Ch1.md');
		const run = (tpl: string) =>
			renderRhizomeTemplate(tpl, {
				runQueries: async () => ({ scenes: [ch1] }),
				runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: port },
			});

		const whole = await run('{{ query.scenes | first | content }}');
		expect(whole.ok).toBe(true);
		expect(whole.markdown).not.toContain('TOP_SECRET_YAML');
		expect(whole.markdown).toContain('# Chapter One');
		expect(whole.markdown).toContain('### Beat A');

		const star = await run('{{ "Scenes/Ch1.md" | content: "*" }}');
		expect(star.markdown).toBe(whole.markdown);

		const section = await run('{{ query.scenes | first | content: "Scene Prose" }}');
		expect(section.markdown).toBe(
			'## Scene Prose\n\nThe rain fell softly. ^rain-id\n\n### Beat A\n\nSub-beat details.',
		);

		const nested = await run('{{ query.scenes | first | content: "#Scene Prose#Beat A" }}');
		expect(nested.markdown).toBe('### Beat A\n\nSub-beat details.');

		// Positive ^block-id strips matched ^hook-1 anchor while multi-arg joins with \n\n
		const multi = await run('{{ query.scenes | first | content: "^hook-1", "^notes-table" }}');
		expect(multi.markdown).toBe(
			'Opening hook paragraph.\n\n| Col | Val |\n| --- | --- |\n| A   | 1   |',
		);

		// Missing note / missing section / null input degrade to ""
		expect((await run('{{ "Missing/Nope.md" | content }}')).markdown).toBe('');
		expect(
			(await run('{{ query.scenes | first | content: "No Such Heading" }}')).markdown,
		).toBe('');
		expect((await run('{{ null | content }}')).markdown).toBe('');
	});

	it('applies all 17 exclude rules accurately while preserving ~ inner prose and code spans', async () => {
		const richNote = [
			'---',
			'fm: hidden',
			'---',
			'',
			'%% standalone leading comment %%',
			'- stage:: outline',
			'',
			'# Opening Title',
			'',
			'Lead with [mood:: tense] and (pace:: fast) plus %%.secret:: nope%% and %%~beat::%%kept pair prose%%~%%.',
			'Inline <!-- html note --> comment and #scene/opening tag at #end',
			'Links: [External](https://example.com/#frag), [[World/Castle|The Keep]], [[World/Tower]], [[World/Tower#Roof]], [[#Local]], [[World/Tower#^b1]].',
			'Embeds: ![[Map.png]] and ![alt](chart.png).',
			'Block keep and drop-target. ^keep-me',
			'',
			'Paragraph to exclude ^drop-para',
			'',
			'Footnotes ref[^1] and inline^[inline note].',
			'',
			'[^1]: Footnote definition line 1',
			'    indented line 2',
			'',
			'- Regular bullet stays',
			'- [x] Completed task goes',
			'  indented task note goes',
			'',
			'> Plain blockquote stays.',
			'',
			'> [!warning] Danger Callout',
			'> Warning body',
			'',
			'> [!note] Note Callout',
			'> Note body',
			'> - [ ] Task inside kept callout goes',
			'> | K1 | K2 |',
			'> | -- | -- |',
			'> | V1 | V2 |',
			'>> [!warning] Nested warning inside kept callout goes',
			'>> Nested warning text',
			'',
			'| H1 | H2 |',
			'| -- | -- |',
			'| C1 | C2 |',
			'',
			'## Keep Heading',
			'',
			'Draft marker [TODO: rewrite] vs inline `[TODO: keep-in-code]`.',
			'',
			'```dataview',
			'TABLE file.name',
			'```',
			'',
			'```ts',
			'const tag = "#not-a-tag [TODO: keep-in-fenced]";',
			'```',
			'',
			'## Scratchpad',
			'',
			'Scratch content under excluded heading.',
		].join('\n');

		const port = makeTestContentPort({ 'Rich.md': richNote });
		const run = (excludeExpr: string) =>
			renderRhizomeTemplate(`{{ "Rich.md" | content: exclude: ${excludeExpr} }}`, {
				runQueries: async () => ({}),
				runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: port },
			});

		// Verify targeted exclusions first: ```dataview & [!warning] leave ```ts, [!note], and > plain quote intact
		const targeted = await run(
			'["title", "#Scratchpad", "^drop-para", "blockids", "comments", "properties", "```dataview", "[!warning]", "embeds", "links", "tags", "tasks", "footnotes", "tables", /\\[TODO:[^\\]]*\\]/i]',
		);
		expect(targeted.ok).toBe(true);
		const md = targeted.markdown;
		expect(md).not.toContain('# Opening Title');
		expect(md).toContain('## Keep Heading');
		expect(md).not.toContain('Scratchpad');
		expect(md).not.toContain('Paragraph to exclude');
		expect(md).not.toContain('^keep-me');
		expect(md).not.toContain('standalone leading comment');
		expect(md).not.toContain('html note');
		expect(md).not.toContain('stage::');
		expect(md).not.toContain('mood::');
		expect(md).not.toContain('pace::');
		expect(md).not.toContain('secret::');
		expect(md).toContain('kept pair prose');
		expect(md).not.toContain('%%~');
		expect(md).not.toContain('#scene/opening');
		expect(md).not.toContain('#end');
		expect(md).toContain('Links: External, The Keep, Tower, Tower > Roof, Local, Tower.');
		expect(md).not.toContain('![[Map.png]]');
		expect(md).not.toContain('chart.png');
		expect(md).not.toContain('[^1]');
		expect(md).not.toContain('inline note');
		expect(md).not.toContain('Footnote definition');
		expect(md).toContain('- Regular bullet stays');
		expect(md).not.toContain('Completed task goes');
		expect(md).not.toContain('indented task note goes');
		expect(md).toContain('> Plain blockquote stays.');
		expect(md).not.toContain('Warning body');
		expect(md).toContain('> [!note] Note Callout');
		expect(md).toContain('> Note body');
		expect(md).not.toContain('Task inside kept callout goes');
		expect(md).not.toContain('| K1 | K2 |');
		expect(md).not.toContain('Nested warning text');
		expect(md).not.toContain('| H1 | H2 |');
		expect(md).not.toContain('TABLE file.name');
		expect(md).not.toContain('[TODO: rewrite]');
		expect(md).toContain('`[TODO: keep-in-code]`');
		expect(md).toContain('const tag = "#not-a-tag [TODO: keep-in-fenced]";');
		expect(md).not.toMatch(/\n{3,}/);

		// Also verify "callouts" and "codeblocks" strip all callouts and all codeblocks
		const allBlocks = await run('["callouts", "codeblocks"]');
		expect(allBlocks.markdown).not.toContain('[!note]');
		expect(allBlocks.markdown).toContain('> Plain blockquote stays.');
		expect(allBlocks.markdown).not.toContain('const tag =');
	});

	it('re-levels surviving headings under {% heading %} before ordered-last /regex/ execution', async () => {
		const port = makeTestContentPort({
			'Sub.md': '## Overview\n\nAlpha.\n\n### Deep Detail\n\n#### Deeper\n\nBeta.',
		});
		const res = await renderRhizomeTemplate(
			'{% heading 4 %}{{ "Sub.md" | content: exclude: [/^#### Overview\\n+/m] }}{% endheading %}',
			{
				runQueries: async () => ({}),
				runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: port },
			},
		);
		expect(res.ok).toBe(true);
		// H2 -> H4 (+2), H3 -> H5 (+2), H4 -> H6 (+2 clamped), and regex matched the re-leveled "#### Overview"!
		expect(res.markdown).toBe('Alpha.\n\n##### Deep Detail\n\n###### Deeper\n\nBeta.');
	});

	it('vectorizes and enriches cloned records via as <TargetPath> with single-read memoization', async () => {
		const readCounts = new Map<string, number>();
		const port = makeTestContentPort(
			{
				'Scenes/S1.md': '# S1\n\n## Prose\n\nOne two three.\n\n## Notes\n\nPlot beat.',
				'Scenes/S2.md': '# S2\n\n## Prose\n\nFour five.\n\n## Notes\n\nSecond beat.',
			},
			readCounts,
		);
		const s1 = makeNoteMatch('Scenes/S1.md');
		const s2 = makeNoteMatch('Scenes/S2.md');

		const res = await renderRhizomeTemplate(
			[
				'{% query scenes %}#scene{% endquery %}',
				'{% assign (query.scenes | content: "Prose" as extracted.prose, "Notes" as notes, exclude: ["title"]) as enriched %}',
				'{{ enriched | pick: file.basename as Scene, (extracted.prose | words | size) as Words, notes as Notes | table }}',
			].join('\n'),
			{
				runQueries: async () => ({ scenes: [s1, s2] }),
				runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: port },
			},
		);
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('| S1 | 3 | Plot beat. |');
		expect(res.markdown).toContain('| S2 | 2 | Second beat. |');
		// Each file read once despite two sections extracted per note!
		expect(readCounts.get('Scenes/S1.md')).toBe(1);
		expect(readCounts.get('Scenes/S2.md')).toBe(1);
		expect(res.contentReadPaths).toEqual(['Scenes/S1.md', 'Scenes/S2.md']);
		// Original VaultQueryMatch stayed untouched
		expect('extracted' in s1).toBe(false);

		// Null input in enrichment mode returns null
		const nullEnrich = await renderRhizomeTemplate(
			'{{ (null | content: "*" as bodyText) is null }}',
			{
				runQueries: async () => ({}),
				runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: port },
			},
		);
		expect(nullEnrich.markdown).toBe('true');
	});

	it('enforces Pass-1 diagnostics, sync-boundary guards, retired hints, and /regex/ highlighting', () => {
		const checkPass1Err = (tpl: string, expectedSubstr: string, expectedHint?: string) => {
			const p = parseRhizomeTemplatePass1(tpl);
			const errs = p.env.diagnostics.filter((d) => d.severity === 'error');
			expect(errs.length, tpl).toBeGreaterThan(0);
			expect(errs[0]!.issue).toContain(expectedSubstr);
			if (expectedHint) {
				expect(errs[0]!.hint ?? '').toContain(expectedHint);
			}
		};

		// Retired | body and retired heading:/language: options
		checkPass1Err('{{ this | body }}', 'body', '| content');
		checkPass1Err(
			'{{ this | content: heading: "A" }}',
			"Option 'heading:' is retired",
			'positionally',
		);
		checkPass1Err(
			'{{ this | content: language: "js" }}',
			"Option 'language:' is retired",
			'```<lang>',
		);

		// "##+" selector & exclusion errors
		checkPass1Err('{{ this | content: "##Scene" }}', 'level-agnostic', '#Scene');
		checkPass1Err('{{ this | content: exclude: ["##Scene"] }}', 'level-agnostic', '#Scene');

		// Mixed as / non-as, reserved root keys, colliding paths
		checkPass1Err('{{ this | content: "A" as a, "B" }}', "Cannot mix 'as <TargetPath>'");
		checkPass1Err(
			'{{ this | content: "*" as properties.x }}',
			"reserved note field 'properties'",
		);
		checkPass1Err('{{ this | content: "*" as file }}', "reserved note field 'file'");
		checkPass1Err(
			'{{ this | content: "A" as a, "B" as a.b }}',
			"Conflicting target path 'a.b'",
		);

		// Sync filter <ArgList> Pass-1 guards (even on empty arrays!)
		checkPass1Err(
			'{{ [] | map: (@item | content) }}',
			"cannot be evaluated inside synchronous '| map' arguments",
			'| content: "*" as prose',
		);
		checkPass1Err(
			'{{ query.notes | where: ((@item | content) contains "x") }}',
			"cannot be evaluated inside synchronous '| where' arguments",
		);

		// Sync inline `◊ ...` Pass-1 guard
		const inlineRes = parseInlineRhizomeExpression('this | content');
		expect(inlineRes.ok).toBe(false);
		if (!inlineRes.ok) {
			expect(inlineRes.diagnostic.issue).toContain(
				"cannot be used inside an inline '◊' expression",
			);
		}

		// Highlighting expression-start /regex/ without breaking a / b / c division
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		expect(cfgRes.ok).toBe(true);
		if (!cfgRes.ok) return;
		const sampleSrc = '{{ note | content: exclude: ["title", /\\[TODO\\]/i] }}{{ a / b / c }}';
		const analysis = analyzeRhizomeCodeBlock(sampleSrc, cfgRes.config, 1_700_000_000_000);
		expect(analysis.diagnostics).toEqual([]);
		const stringSlices = analysis.tokens
			.filter((t) => t.kind === 'liquid-string')
			.map((t) => sampleSrc.slice(t.startOffset, t.endOffset));
		expect(stringSlices).toContain('"/\\[TODO\\]/i"'.slice(1, -1));
		expect(stringSlices).not.toContain('/ b /');

		const inlineAnalysis = analyzeInlineRhizomeSpan('◊ "abc" matches /"quoted"/i');
		expect(inlineAnalysis.diagnostics).toEqual([]);
	});

	it('handles unclosed escape-heavy delimiters in O(n) without ReDoS and supports balanced URL parens and nested brackets', async () => {
		const latexIntervalLine = `Let $I = [0, 1)$ and $${'\\alpha + '.repeat(80)}0$.`;
		const redosPayloads = [
			`!${'['}${'\\\\'.repeat(80)}`,
			`![](${'\\('.repeat(80)}`,
			`[${'\\\\'.repeat(80)}`,
			`[](${'\\('.repeat(80)}`,
			latexIntervalLine,
			'[a '.repeat(1500),
			'[a](u '.repeat(1500),
			'[^a'.repeat(1500),
			'^['.repeat(1500),
		].join('\n\n');

		const edgeNote = [
			'Wiki: [Markdown](https://en.wikipedia.org/wiki/Markdown_(markup_language)) and ![Diagram](assets/fig_(1).png).',
			'Nested: [Section [1]](https://example.com) and [unclosed before [Real Link](https://example.com/a(b)c).',
			'Badge: [![Build](https://img.example.com/badge_(v1).svg)](https://example.com/ci).',
			'Captioned: ![Photo with [credit](https://example.com/credit)](assets/photo.png) done.',
			'Tags: Lead #first #second tail and (#grouped #pair) end.',
			'Escaped: \\[not a link](https://example.com) and \\#not-a-tag stay.',
			'Protected hash: [Click #here](https://example.com/#frag) and ![[Doc#Section]].',
		].join('\n');

		const port = makeTestContentPort({
			'Adversarial.md': redosPayloads,
			'Edges.md': edgeNote,
		});
		const run = (note: string, excludeExpr: string) =>
			renderRhizomeTemplate(`{{ "${note}" | content: exclude: ${excludeExpr} }}`, {
				runQueries: async () => ({}),
				runtimeContext: { sourcePath: 'Host.md', isReactive: true, contentPort: port },
			});

		const t0 = performance.now();
		const advRes = await run(
			'Adversarial.md',
			'["embeds", "links", "tags", "footnotes", "blockids"]',
		);
		const elapsedMs = performance.now() - t0;
		expect(advRes.ok).toBe(true);
		expect(advRes.markdown).toContain(latexIntervalLine);
		expect(elapsedMs).toBeLessThan(250);

		const allInline = await run('Edges.md', '["embeds", "links", "tags"]');
		expect(allInline.ok).toBe(true);
		expect(allInline.markdown).toContain('Wiki: Markdown and .');
		expect(allInline.markdown).toContain('Nested: Section [1] and [unclosed before Real Link.');
		expect(allInline.markdown).toContain('Badge: .');
		expect(allInline.markdown).toContain('Captioned:  done.');
		expect(allInline.markdown).toContain('Tags: Lead tail and () end.');
		expect(allInline.markdown).toContain(
			'Escaped: \\[not a link](https://example.com) and \\#not-a-tag stay.',
		);
		expect(allInline.markdown).toContain('Protected hash: Click and .');

		const linksOnly = await run('Edges.md', '["links"]');
		expect(linksOnly.markdown).toContain(
			'Badge: ![Build](https://img.example.com/badge_(v1).svg).',
		);

		const embedsOnly = await run('Edges.md', '["embeds"]');
		expect(embedsOnly.markdown).toContain('Badge: [](https://example.com/ci).');

		const tagsOnly = await run('Edges.md', '["tags"]');
		expect(tagsOnly.markdown).toContain(
			'Protected hash: [Click #here](https://example.com/#frag) and ![[Doc#Section]].',
		);
	});

	it('threads VaultPropertyTypeStore config into createObsidianContentPort and buildBaseRuntimeContext fast paths', async () => {
		const { buildBaseRuntimeContext } = await import('../../src/adapters/codeblock-lifecycle');
		const { createObsidianContentPort } =
			await import('../../src/adapters/obsidian-content-adapter');
		const { VaultPropertyTypeStore } =
			await import('../../src/adapters/vault-property-type-store');
		const { createFakeVaultAdapter } = await import('../helpers/obsidian-fakes');
		const { createMockApp, TFile } = await import('../support/mock-obsidian-app');

		const noteFile = new TFile();
		noteFile.path = 'Notes/TypedInline.md';
		noteFile.name = 'TypedInline.md';
		noteFile.basename = 'TypedInline';
		noteFile.extension = 'md';
		noteFile.stat = { ctime: 1_700_000_000_000, mtime: 1_700_000_000_000, size: 64 };
		const noteMarkdown = '---\nbddTypedNum: "007"\n---\nValue=`◊ this.properties.bddTypedNum`';

		const fakeAdapter = createFakeVaultAdapter({
			'mock-config/types.json': JSON.stringify({ types: { bddTypedNum: 'number' } }),
		});
		const fileCache = new Map<string, unknown>([
			['Notes/TypedInline.md', { frontmatter: { bddTypedNum: '007' } }],
		]);
		const app = createMockApp({
			files: [noteFile],
			markdownFiles: [noteFile],
			fileCache,
		}) as {
			vault: { adapter: unknown; cachedRead: (f: unknown) => Promise<string> };
		};
		app.vault.adapter = fakeAdapter.adapter;
		app.vault.cachedRead = async () => noteMarkdown;

		const store = new VaultPropertyTypeStore(app as never);
		const stubPlugin = {
			app: app as never,
			propertyTypeStore: store,
			settings: { rhizomeFolder: '◊Rhizome' },
		} as never;

		// 1. Pre-hydration fast-path: buildBaseRuntimeContext called BEFORE store.ensureFresh() settles
		expect(store.isHydrated).toBe(false);
		const preHydratedCtx = buildBaseRuntimeContext(
			stubPlugin,
			1_700_000_000_000,
			'Host.md',
			{ getSectionInfo: () => null } as never,
			{} as never,
		);
		expect(preHydratedCtx.resolvedConfig).toBeUndefined();
		const resPreHydrated = await renderRhizomeTemplate(
			'{{ "Notes/TypedInline.md" | content }}',
			{
				runQueries: async () => ({}),
				runtimeContext: preHydratedCtx,
			},
		);
		expect(store.isHydrated).toBe(true);
		expect(resPreHydrated.ok).toBe(true);
		expect(resPreHydrated.markdown.trim()).toBe('Value=7');

		// 2. Direct createObsidianContentPort(plugin) with resolvedConfig omitted after hydration
		const directPort = createObsidianContentPort(stubPlugin);
		const resDirect = await renderRhizomeTemplate('{{ "Notes/TypedInline.md" | content }}', {
			runQueries: async () => ({}),
			runtimeContext: {
				sourcePath: 'Host.md',
				timeZone: 'UTC',
				isReactive: true,
				contentPort: directPort,
			},
		});
		expect(resDirect.ok).toBe(true);
		expect(resDirect.markdown.trim()).toBe('Value=7');

		// 3. Hydrated buildBaseRuntimeContext fast-path with resolvedConfig omitted
		const fastRuntimeCtx = buildBaseRuntimeContext(
			stubPlugin,
			1_700_000_000_000,
			'Host.md',
			{ getSectionInfo: () => null } as never,
			{} as never,
		);
		expect(fastRuntimeCtx.resolvedConfig?.propertyTypes.bddtypednum).toBe('number');
		const resFast = await renderRhizomeTemplate('{{ "Notes/TypedInline.md" | content }}', {
			runQueries: async () => ({}),
			runtimeContext: fastRuntimeCtx,
		});
		expect(resFast.ok).toBe(true);
		expect(resFast.markdown.trim()).toBe('Value=7');
	});
});
