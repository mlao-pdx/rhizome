import type {
	App,
	MarkdownPostProcessorContext,
	PluginManifest,
	TFile as ObsidianTFile,
} from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { CodeBlockRenderCache } from '../../src/adapters/codeblock-render-cache';
import { computeCodeBlockSentinelHash } from '../../src/adapters/render-sentinel-store';
import { processRhizomeCodeBlock } from '../../src/adapters/rhizome-codeblock';
import RhizomePlugin from '../../src/main';
import { MockElement } from '../support/mock-dom';
import {
	createMockApp,
	createMockManifest,
	MarkdownRenderer,
	TFile,
} from '../support/mock-obsidian-app';

function makeFile(path: string): ObsidianTFile {
	const slash = path.lastIndexOf('/');
	const name = slash === -1 ? path : path.slice(slash + 1);
	const dot = name.lastIndexOf('.');
	const f = new TFile();
	f.path = path;
	f.name = name;
	f.basename = dot === -1 ? name : name.slice(0, dot);
	f.extension = dot === -1 ? '' : name.slice(dot + 1);
	f.parent = { path: slash === -1 ? '' : path.slice(0, slash) };
	f.stat = {
		ctime: Date.UTC(2026, 10, 20, 10, 0, 0),
		mtime: Date.UTC(2026, 10, 21, 12, 0, 0),
		size: 120,
	};
	return f as unknown as ObsidianTFile;
}

async function createWorkbenchHarness(typesJson?: Record<string, string>) {
	const files: ObsidianTFile[] = [];
	const fileCaches = new Map<string, Record<string, unknown>>();
	const contents = new Map<string, string>();

	const rawApp = createMockApp({
		files,
		markdownFiles: files,
		fileCache: fileCaches,
	}) as App & {
		vault: {
			cachedRead: (f: ObsidianTFile) => Promise<string>;
			adapter: {
				exists: (p: string) => Promise<boolean>;
				stat: (p: string) => Promise<{
					type: 'file' | 'folder';
					ctime: number;
					mtime: number;
					size: number;
				} | null>;
				read: (p: string) => Promise<string>;
			};
			trigger: (event: string, ...args: unknown[]) => void;
		};
		metadataCache: {
			trigger: (event: string, ...args: unknown[]) => void;
		};
	};

	rawApp.vault.cachedRead = async (f: ObsidianTFile) => contents.get(f.path) ?? '';
	rawApp.vault.adapter.exists = async (p: string) =>
		p.endsWith('types.json') ? Boolean(typesJson) : contents.has(p);
	rawApp.vault.adapter.stat = async (p: string) => {
		if (p.endsWith('types.json')) {
			if (!typesJson) return null;
			const raw = JSON.stringify({ types: typesJson });
			return { type: 'file', ctime: 0, mtime: 1, size: raw.length };
		}
		const text = contents.get(p);
		return text !== undefined ? { type: 'file', ctime: 0, mtime: 1, size: text.length } : null;
	};
	rawApp.vault.adapter.read = async (p: string) =>
		p.endsWith('types.json') && typesJson
			? JSON.stringify({ types: typesJson })
			: (contents.get(p) ?? '');

	const putNote = (path: string, body: string, cache: Record<string, unknown> = {}) => {
		let file = files.find((f) => f.path === path);
		if (!file) {
			file = makeFile(path);
			files.push(file);
		}
		contents.set(path, body);
		fileCaches.set(path, cache);
		return file;
	};

	const plugin = new RhizomePlugin(rawApp, createMockManifest() as PluginManifest);
	await plugin.onload();
	return { app: rawApp, plugin, files, fileCaches, contents, putNote };
}

describe('rhizome-sample Authoring & Diagnostics Workbench', () => {
	it('namespaces sentinel hashes and CodeBlockRenderCache entries by fence flavor and pinned fromPath', () => {
		const hProd = computeCodeBlockSentinelHash('Dash.md', '{{ "hi" }}', new Map(), 'rhizome');
		const hProdPinned = computeCodeBlockSentinelHash(
			'Dash.md',
			'{{ "hi" }}',
			new Map(),
			'rhizome',
			'Projects/Alpha.md',
		);
		const hSample = computeCodeBlockSentinelHash(
			'Dash.md',
			'{{ "hi" }}',
			new Map(),
			'rhizome-sample',
		);
		expect(hProd).not.toBe(hSample);
		expect(hProd).not.toBe(hProdPinned);

		const cache = new CodeBlockRenderCache();
		const fakeResult = Object.freeze({
			ok: true,
			markdown: 'PROD',
			queries: Object.freeze([]),
			diagnostics: Object.freeze([]),
		});
		const fakePinnedResult = Object.freeze({
			ok: true,
			markdown: 'PROD_PINNED',
			queries: Object.freeze([]),
			diagnostics: Object.freeze([]),
		});
		const fakeSampleResult = Object.freeze({
			ok: true,
			markdown: 'SAMPLE',
			queries: Object.freeze([]),
			diagnostics: Object.freeze([]),
		});
		cache.setRender('Dash.md', 'src', 0, {}, 0, 1, 'hash1', {}, fakeResult, 'rhizome');
		cache.setRender(
			'Dash.md',
			'src',
			0,
			{},
			0,
			1,
			'hash1',
			{},
			fakePinnedResult,
			'rhizome',
			undefined,
			'Projects/Alpha.md',
		);
		cache.setRender(
			'Dash.md',
			'src',
			0,
			{},
			0,
			1,
			'hash1',
			{},
			fakeSampleResult,
			'rhizome-sample',
			{ explainMarkdown: 'EXPLAIN' },
		);

		expect(cache.getRemountHit('Dash.md', 'src', 0, {}, 0, 1, 'rhizome')?.result.markdown).toBe(
			'PROD',
		);
		expect(
			cache.getRemountHit('Dash.md', 'src', 0, {}, 0, 1, 'rhizome', 'Projects/Alpha.md')
				?.result.markdown,
		).toBe('PROD_PINNED');
		expect(
			cache.getRemountHit('Dash.md', 'src', 0, {}, 0, 1, 'rhizome-sample')?.result.markdown,
		).toBe('SAMPLE');

		cache.deleteForSourcePath('Dash.md');
		expect(cache.getRemountHit('Dash.md', 'src', 0, {}, 0, 1, 'rhizome')).toBeUndefined();
		expect(
			cache.getRemountHit('Dash.md', 'src', 0, {}, 0, 1, 'rhizome', 'Projects/Alpha.md'),
		).toBeUndefined();
		expect(
			cache.getRemountHit('Dash.md', 'src', 0, {}, 0, 1, 'rhizome-sample'),
		).toBeUndefined();
	});

	it('renders Sample Preview + Explain Stack, stops Live Preview propagation on non-link interactions inside Explain Stack while allowing link clicks, and updates coercion warnings live on onUnchangedPayload', async () => {
		const h = await createWorkbenchHarness({ priority: 'number' });
		h.putNote('Notes/GoodTask.md', 'body', {
			tags: [{ tag: '#task', position: {} }],
			frontmatter: { priority: 5 },
		});
		const unmatchedNote = h.putNote('Notes/Unmatched.md', 'body', {
			frontmatter: { priority: 2 },
		});

		const renderedCalls: Array<{ markdown: string; el: HTMLElement }> = [];
		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, md, targetEl) => {
				renderedCalls.push({ markdown: md, el: targetEl as HTMLElement });
				(targetEl as MockElement).textContent = md;
			});

		try {
			const container = new MockElement('div');
			const postCtx = {
				sourcePath: 'Dashboards/Overview.md',
				addChild: () => {},
				getSectionInfo: () => null,
			} as unknown as MarkdownPostProcessorContext;

			const source = [
				'{% query tasks %}#task .priority >= 3{% endquery %}',
				'{% for t in query.tasks %}- {{ t.file.basename }}{% endfor %}',
			].join('\n');

			await processRhizomeCodeBlock(
				source,
				container as unknown as HTMLElement,
				postCtx,
				h.plugin,
				'rhizome-sample',
			);

			const previewEl = container.querySelector('.rhizome-sample-preview-body');
			const explainEl = container.querySelector('.rhizome-sample-explain-stack');
			const summaryEl = container.querySelector('.rhizome-sample-summary');
			expect(previewEl).not.toBeNull();
			expect(explainEl).not.toBeNull();
			expect(summaryEl?.textContent).toBe('1 query · all 1 note');
			expect(previewEl?.textContent).toContain('- GoodTask');
			const explainMd = explainEl?.textContent ?? '';
			expect(explainMd).toContain('> [!check]- Template Walkthrough');
			expect(explainMd).toContain('> [!check]- Query `tasks` — all 1 note');
			// Teaching-first order on healthy run: Template Walkthrough -> Query `tasks` -> Concepts Reference
			expect(explainMd.indexOf('> [!check]- Template Walkthrough')).toBeLessThan(
				explainMd.indexOf('> [!check]- Query `tasks`'),
			);
			expect(explainMd.indexOf('> [!check]- Query `tasks`')).toBeLessThan(
				explainMd.indexOf('> [!abstract]- Concepts Reference'),
			);
			expect(explainMd).not.toContain('**Unusable Property Values**:');

			// Verify Live Preview event guard on .rhizome-sample-explain-stack vs internal-link navigation
			const calloutTitle = explainEl!.createDiv({ cls: 'callout-title' });
			expect(
				explainEl!.dispatchEvent('mousedown', { target: calloutTitle }).propagationStopped,
			).toBe(true);
			expect(
				explainEl!.dispatchEvent('pointerdown', { target: calloutTitle })
					.propagationStopped,
			).toBe(true);
			expect(
				explainEl!.dispatchEvent('click', { target: calloutTitle }).propagationStopped,
			).toBe(true);

			const internalLink = explainEl!.createEl('a', { cls: 'internal-link' });
			// mousedown is stopped so Live Preview never collapses widget; click is NOT stopped so Obsidian navigates!
			expect(
				explainEl!.dispatchEvent('mousedown', { target: internalLink }).propagationStopped,
			).toBe(true);
			expect(
				explainEl!.dispatchEvent('click', { target: internalLink }).propagationStopped,
			).toBe(false);

			// Introduce a property coercion error on `Notes/Unmatched.md` (still does NOT match `#task`,
			// so ActiveQueryRoster payloadHash is unchanged and fires `onUnchangedPayload`!)
			h.fileCaches.set('Notes/Unmatched.md', {
				frontmatter: { priority: 'not-a-number' },
			});
			h.app.metadataCache.trigger('changed', unmatchedNote, '', {
				frontmatter: { priority: 'not-a-number' },
			});
			await h.plugin.activeQueryRoster.nudge(Date.now());

			await vi.waitFor(() => {
				expect(explainEl?.textContent).toContain('**Unusable Property Values**:');
			});
			expect(explainEl?.textContent).toContain('[[Notes/Unmatched.md]]');
		} finally {
			renderSpy.mockRestore();
		}
	});

	it('renders simulated newNote preview inside templatesFolder with targetPath pills, Simulated Frontmatter (YAML), and zero disk mutations', async () => {
		const h = await createWorkbenchHarness();
		h.putNote('Notes/Seed.md', 'body', {
			tags: [{ tag: '#roadmap', position: {} }],
		});

		const blockSource = [
			'{% target "Areas/Plans/Q4 Review" %}',
			'{% frontmatter "roadmap" as tags %}',
			'{% query related %}tags == this.tags{% endquery %}',
			'{{ "Top Title" | heading }}',
			'Found: {{ query.related[0].file.basename }}',
		].join('\n');
		const fullDocText = `## Enclosing Template Doc Heading\n\`\`\`rhizome-sample active\n${blockSource}\n\`\`\``;
		h.putNote('◊Rhizome/templates/ReviewTpl.md', fullDocText, {
			headings: [
				{
					heading: 'Enclosing Template Doc Heading',
					level: 2,
					position: { start: { line: 0 } },
				},
			],
		});

		const renderSpy = vi
			.spyOn(MarkdownRenderer, 'render')
			.mockImplementation(async (_app, md, targetEl) => {
				(targetEl as MockElement).textContent = md;
			});

		try {
			const container = new MockElement('div');
			const postCtx = {
				sourcePath: '◊Rhizome/templates/ReviewTpl.md',
				addChild: () => {},
				getSectionInfo: () => ({ lineStart: 1, lineEnd: 8, text: fullDocText }),
			} as unknown as MarkdownPostProcessorContext;

			await processRhizomeCodeBlock(
				blockSource,
				container as unknown as HTMLElement,
				postCtx,
				h.plugin,
				'rhizome-sample',
			);

			const targetBar = container.querySelector('.rhizome-sample-target-bar');
			expect(targetBar?.textContent).toContain('Target: Areas/Plans/Q4 Review.md');
			expect(targetBar?.textContent).toContain('Tab: active');

			const previewBody = container.querySelector('.rhizome-sample-preview-body');
			expect(previewBody?.textContent).toContain('> [!info]- Simulated Frontmatter (YAML)');
			expect(previewBody?.textContent).toContain('roadmap');
			// Chunk 2.2: reactive TemplateDirectory previews inherit surrounding note heading level (`H2` -> `## Top Title`)
			expect(previewBody?.textContent).toContain('## Top Title');
			expect(previewBody?.textContent).not.toContain('\n# Top Title');
			expect(previewBody?.textContent).toContain('Found: Seed');

			const explainStack = container.querySelector('.rhizome-sample-explain-stack');
			expect(explainStack?.textContent).toContain('starting under an `H2` heading');
			expect(explainStack?.textContent).toContain('Staged `this` Note');
			expect(explainStack?.textContent).toContain('Areas/Plans/Q4 Review.md');
			expect(h.contents.has('Areas/Plans/Q4 Review.md')).toBe(false);

			// Unheaded TemplateDirectory preview starts at H0 (`# Top Title`)
			const unheadedDoc = `\`\`\`rhizome-sample\n${blockSource}\n\`\`\``;
			h.putNote('◊Rhizome/templates/UnheadedTpl.md', unheadedDoc, {});
			const unheadedContainer = new MockElement('div');
			const unheadedCtx = {
				sourcePath: '◊Rhizome/templates/UnheadedTpl.md',
				addChild: () => {},
				getSectionInfo: () => ({ lineStart: 0, lineEnd: 7, text: unheadedDoc }),
			} as unknown as MarkdownPostProcessorContext;
			await processRhizomeCodeBlock(
				blockSource,
				unheadedContainer as unknown as HTMLElement,
				unheadedCtx,
				h.plugin,
				'rhizome-sample',
			);
			expect(
				unheadedContainer.querySelector('.rhizome-sample-preview-body')?.textContent,
			).toContain('# Top Title');
			expect(
				unheadedContainer.querySelector('.rhizome-sample-explain-stack')?.textContent,
			).toContain('at the document root (`H0`)');

			// 0-char output, whitespace-only output, and staged frontmatter + empty body (including embedded ``` fence widening) each render [!danger]+ callouts in .rhizome-sample-preview-body
			const emptyTplSrc =
				'{%- target "Areas/Empty.md" -%}{%- frontmatter "draft\\n```\\n![x](https://evil.example)" as status -%}';
			const emptyTplEl = new MockElement('div');
			const emptyTplCtx = {
				sourcePath: '◊Rhizome/templates/EmptyBodyTpl.md',
				addChild: () => {},
				getSectionInfo: () => ({ lineStart: 0, lineEnd: 1, text: emptyTplSrc }),
			} as unknown as MarkdownPostProcessorContext;
			await processRhizomeCodeBlock(
				emptyTplSrc,
				emptyTplEl as unknown as HTMLElement,
				emptyTplCtx,
				h.plugin,
				'rhizome-sample',
			);
			const emptyPreviewText =
				emptyTplEl.querySelector('.rhizome-sample-preview-body')?.textContent ?? '';
			expect(emptyPreviewText).toContain('> [!info]- Simulated Frontmatter (YAML)');
			expect(emptyPreviewText).toContain('> ````yaml');
			expect(emptyPreviewText).toContain('> [!danger]+ Empty sample output');

			const wsOnlySrc = '{% assign x = 1 %}\n   \n';
			const wsOnlyEl = new MockElement('div');
			const wsOnlyCtx = {
				sourcePath: 'Dashboards/Blank.md',
				addChild: () => {},
				getSectionInfo: () => ({ lineStart: 0, lineEnd: 3, text: wsOnlySrc }),
			} as unknown as MarkdownPostProcessorContext;
			await processRhizomeCodeBlock(
				wsOnlySrc,
				wsOnlyEl as unknown as HTMLElement,
				wsOnlyCtx,
				h.plugin,
				'rhizome-sample',
			);
			const wsPreviewText =
				wsOnlyEl.querySelector('.rhizome-sample-preview-body')?.textContent ?? '';
			expect(wsPreviewText).toContain('> [!danger]+ Blank sample output (whitespace only)');
			expect(wsPreviewText).toContain('`5` characters across `3` lines');

			// Pass-1 failure (invalid opening fence / syntax error) emits [!danger]+ Sample preview unavailable in .rhizome-sample-preview-body with zero .rhizome-sample-empty
			const badFenceDoc = '```rhizome-sample bogus\nHello\n```';
			const badContainer = new MockElement('div');
			const badCtx = {
				sourcePath: '◊Rhizome/templates/ReviewTpl.md',
				addChild: () => {},
				getSectionInfo: () => ({ lineStart: 0, lineEnd: 2, text: badFenceDoc }),
			} as unknown as MarkdownPostProcessorContext;
			await processRhizomeCodeBlock(
				'Hello',
				badContainer as unknown as HTMLElement,
				badCtx,
				h.plugin,
				'rhizome-sample',
			);
			expect(badContainer.querySelector('.rhizome-sample-empty')).toBeNull();
			expect(badContainer.querySelector('.rhizome-sample-summary')?.textContent).toContain(
				'1 template syntax error',
			);
			expect(
				badContainer.querySelector('.rhizome-sample-preview-body')?.textContent,
			).toContain('> [!danger]+ Sample preview unavailable');
			const badExplain = badContainer.querySelector('.rhizome-sample-explain-stack');
			expect(badExplain?.textContent).toContain("Unrecognized fence option 'bogus'");

			// Pass-2 runtime failure emits [!danger]+ Sample preview unavailable in .rhizome-sample-preview-body, updates headerSummary, and floats [!danger]+ callouts first
			const runtimeFailSrc =
				'{% query ok %}#roadmap{% endquery %}\n{% query bad %}.x =={% endquery %}\n{{ @today..@yesterday }}';
			const runtimeFailEl = new MockElement('div');
			const runtimeFailCtx = {
				sourcePath: 'Dashboards/RuntimeFail.md',
				addChild: () => {},
				getSectionInfo: () => ({ lineStart: 0, lineEnd: 5, text: runtimeFailSrc }),
			} as unknown as MarkdownPostProcessorContext;
			await processRhizomeCodeBlock(
				runtimeFailSrc,
				runtimeFailEl as unknown as HTMLElement,
				runtimeFailCtx,
				h.plugin,
				'rhizome-sample',
			);
			expect(runtimeFailEl.querySelector('.rhizome-sample-empty')).toBeNull();
			expect(runtimeFailEl.querySelector('.rhizome-sample-summary')?.textContent).toBe(
				'1 template runtime error',
			);
			expect(
				runtimeFailEl.querySelector('.rhizome-sample-preview-body')?.textContent,
			).toContain('> [!danger]+ Sample preview unavailable');
			const rfExplain =
				runtimeFailEl.querySelector('.rhizome-sample-explain-stack')?.textContent ?? '';
			expect(rfExplain.indexOf('> [!danger]+ Template Walkthrough')).toBeLessThan(
				rfExplain.indexOf('> [!danger]+ Query `bad`'),
			);
			expect(rfExplain.indexOf('> [!danger]+ Query `bad`')).toBeLessThan(
				rfExplain.indexOf('> [!check]- Query `ok`'),
			);

			// Opening fence `from "<path>"` pins `this` even inside `templatesFolder`, renders `From:` pill, and warns when missing
			h.putNote('Projects/Alpha.md', 'body', {
				frontmatter: { owner: 'Ada' },
			});
			const pinnedSrc = 'Pinned={{ this.file.basename }} ({{ this.properties.owner }})';
			const pinnedDoc = `\`\`\`rhizome-sample from "Projects/Alpha"\n${pinnedSrc}\n\`\`\``;
			const pinnedEl = new MockElement('div');
			const pinnedCtx = {
				sourcePath: '◊Rhizome/templates/PinnedInsert.md',
				addChild: () => {},
				getSectionInfo: () => ({ lineStart: 0, lineEnd: 2, text: pinnedDoc }),
			} as unknown as MarkdownPostProcessorContext;
			await processRhizomeCodeBlock(
				pinnedSrc,
				pinnedEl as unknown as HTMLElement,
				pinnedCtx,
				h.plugin,
				'rhizome-sample',
			);
			expect(pinnedEl.querySelector('.rhizome-sample-from-pill')?.textContent).toBe(
				'From: Projects/Alpha.md',
			);
			expect(pinnedEl.querySelector('.rhizome-sample-preview-body')?.textContent).toContain(
				'Pinned=Alpha (Ada)',
			);
			expect(pinnedEl.querySelector('.rhizome-sample-explain-stack')?.textContent).toContain(
				'pinning `this` to [[Projects/Alpha.md]]',
			);

			const missingDoc = `\`\`\`rhizome-sample from "Projects/Missing"\n{{ this.file | default: "NULL_FILE" }}\n\`\`\``;
			const missingEl = new MockElement('div');
			const missingCtx = {
				sourcePath: 'Dashboards/Overview.md',
				addChild: () => {},
				getSectionInfo: () => ({ lineStart: 0, lineEnd: 2, text: missingDoc }),
			} as unknown as MarkdownPostProcessorContext;
			await processRhizomeCodeBlock(
				'{{ this.file | default: "NULL_FILE" }}',
				missingEl as unknown as HTMLElement,
				missingCtx,
				h.plugin,
				'rhizome-sample',
			);
			expect(missingEl.querySelector('.rhizome-sample-from-pill')?.textContent).toBe(
				'From: Projects/Missing.md',
			);
			expect(missingEl.querySelector('.rhizome-sample-preview-body')?.textContent).toContain(
				'NULL_FILE',
			);
			expect(missingEl.querySelector('.rhizome-sample-explain-stack')?.textContent).toContain(
				'Missing Pinned Host',
			);
		} finally {
			renderSpy.mockRestore();
		}
	});
});
