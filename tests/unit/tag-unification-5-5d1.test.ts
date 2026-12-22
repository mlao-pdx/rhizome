import type { App, TFile as ObsidianTFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { AuthoringCapabilityStore } from '../../src/adapters/codeblock-capability-store';
import { SCANNER_SCHEMA_VERSION } from '../../src/adapters/body-scan-idb';
import { scanRhizomeCodeblockExportsAndImports } from '../../src/core/scanner';
import {
	initEngineConfig,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	type ResolvedEngineConfig,
} from '../../src/core/search';
import {
	analyzeRhizomeCodeBlock,
	parseRhizomeTemplatePass1,
	parseRhizomeTemplatePass1Async,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
	type TemplateFolderConfig,
} from '../../src/core/templates';
import { createFakeTFile } from '../helpers/obsidian-fakes';
import { createMockApp } from '../support/mock-obsidian-app';

const REF_TIME_MS = Date.UTC(2026, 11, 22, 12, 0, 0);
const FOLDERS: TemplateFolderConfig = { rhizomeFolder: 'Rhizome', configDir: '.obsidian' };
const cfgInit = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgInit.ok) throw new Error('Failed test config init');
const CFG: ResolvedEngineConfig = cfgInit.config;

function makeDoc(path: string, frontmatter: Record<string, unknown> = {}): NormalizedDocument {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	const slash = path.lastIndexOf('/');
	const parentPath = slash > 0 ? path.slice(0, slash) : '/';
	return normalizeObsidianMetadata(
		{
			path,
			name,
			basename,
			extension: 'md',
			parent: { path: parentPath },
			stat: { ctime: REF_TIME_MS, mtime: REF_TIME_MS, size: 100 },
		},
		{ frontmatter },
		CFG,
	);
}

function makeFileReader(files: Readonly<Record<string, string>>) {
	return async (relPath: string): Promise<string | null> => files[relPath] ?? null;
}

describe('Chunk 5.5d1 — Root-Only {% query %}, <Expr> [as <VarPath>] Unification, {% mock %}, & Call-Site Lints', () => {
	describe('1. Root-only {% query %} boundary', () => {
		it('rejects {% query %} and {% rhizome %} script query inside partials/ and layouts/ when opened standalone (with or without fromPath)', async () => {
			const partialQuerySrc = '{% query tasks %}#todo{% endquery %}{{ query.tasks | size }}';
			const scriptQuerySrc =
				'{% rhizome\n  query tasks\n    #todo\n  endquery\n%}{{ query.tasks | size }}';

			for (const src of [partialQuerySrc, scriptQuerySrc]) {
				for (const sourcePath of ['Rhizome/partials/card.md', 'Rhizome/layouts/shell.md']) {
					const standalone = await parseRhizomeTemplatePass1Async(
						src,
						FOLDERS,
						undefined,
						{ sourcePath },
					);
					expect(
						standalone.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
					).toBe(true);
					expect(standalone.env.queries).toHaveLength(0);

					const withFrom = await parseRhizomeTemplatePass1Async(src, FOLDERS, undefined, {
						sourcePath,
						fromPath: 'Notes/Host.md',
					});
					expect(
						withFrom.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
					).toBe(true);

					const analyzed = analyzeRhizomeCodeBlock(src, CFG, REF_TIME_MS, null, {
						sourcePath,
						folderConfig: FOLDERS,
					});
					expect(
						analyzed.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
					).toBe(true);
				}
			}
		});

		it('rejects {% query %} inside partials and layouts loaded via {% render %} or {% layout %} while allowing root query.<name> reads', async () => {
			const files: Record<string, string> = {
				'Rhizome/partials/bad-card.md':
					'```rhizome\n{% query inner %}#x{% endquery %}{{ query.inner | size }}\n```',
				'Rhizome/layouts/bad-shell.md':
					'```rhizome\n{% query inner %}#x{% endquery %}{% block %}{% endblock %}\n```',
				'Rhizome/partials/good-card.md': '```rhizome\nCount={{ query.items | size }}\n```',
				'Rhizome/layouts/good-shell.md':
					'```rhizome\n[{{ query.items | size }}]{% block %}{% endblock %}\n```',
			};

			const badRender = await parseRhizomeTemplatePass1Async(
				'{% render "bad-card" %}',
				FOLDERS,
				makeFileReader(files),
				{ sourcePath: 'Notes/Dashboard.md' },
			);
			expect(
				badRender.env.diagnostics.some(
					(d) =>
						d.code === 'TEMPLATE_SYNTAX_ERROR' &&
						d.file === 'Rhizome/partials/bad-card.md',
				),
			).toBe(true);

			const badLayout = await parseRhizomeTemplatePass1Async(
				'{% layout "bad-shell" %}Body{% endquery %}'.replace('{% endquery %}', ''),
				FOLDERS,
				makeFileReader(files),
				{ sourcePath: 'Notes/Dashboard.md' },
			);
			expect(
				badLayout.env.diagnostics.some(
					(d) =>
						d.code === 'TEMPLATE_SYNTAX_ERROR' &&
						d.file === 'Rhizome/layouts/bad-shell.md',
				),
			).toBe(true);

			const itemA = projectVaultQueryMatch(makeDoc('Notes/A.md', { title: 'Alpha' }));
			const itemB = projectVaultQueryMatch(makeDoc('Notes/B.md', { title: 'Beta' }));
			const goodRes = await renderRhizomeTemplate(
				'{% layout "good-shell" %}{% query items %}#ok{% endquery %}{% render "good-card" %}',
				{
					folders: FOLDERS,
					readTemplateFile: makeFileReader(files),
					runQueries: async () => ({ items: [itemA, itemB] }),
					runtimeContext: { sourcePath: 'Notes/Dashboard.md' },
				},
			);
			expect(goodRes.ok).toBe(true);
			expect(goodRes.markdown.trim()).toBe('[2]Count=2');

			// Unknown query ref is NOT suppressed by {% render %} anymore
			const analyzed = analyzeRhizomeCodeBlock(
				'{% query a %}file.path in query.nonexistent.file.path{% endquery %}{% render "good-card" %}',
				CFG,
				REF_TIME_MS,
				null,
				{ sourcePath: 'Notes/Dashboard.md', folderConfig: FOLDERS },
			);
			expect(analyzed.diagnostics.some((d) => d.code === 'ERROR_UNKNOWN_QUERY_REF')).toBe(
				true,
			);
		});
	});

	describe('2. <Expr> [as <VarPath>] tag unification & <ArgList> parenthesization', () => {
		it('evaluates multi-binding {% assign <Expr> [as <VarPath>], ... %}, sequential overwrites, and rejects legacy = and intra-tag collisions', async () => {
			const hostMatch = projectVaultQueryMatch(
				makeDoc('Notes/Book.md', { author: 'Ursula', status: 'Seed' }),
			);
			const res = await renderRhizomeTemplate(
				[
					'{% assign 42 as count, this.properties.author, "Draft" as meta.status %}',
					'{% assign (["b", "a"] | sort) as sorted, "Final" as meta.status %}',
					'{{ count }}|{{ author }}|{{ meta.status }}|{{ sorted | join: "," }}',
				].join(''),
				{
					folders: FOLDERS,
					resolveHost: () => hostMatch,
					runQueries: async () => ({}),
					runtimeContext: { sourcePath: 'Notes/Book.md' },
				},
			);
			expect(res.ok).toBe(true);
			expect(res.markdown).toBe('42|Ursula|Final|a,b');

			// Legacy `=` fails Pass 1 with migration hint
			const legacyEq = parseRhizomeTemplatePass1('{% assign x = 1 %}', FOLDERS);
			expect(legacyEq.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR')).toBe(
				true,
			);
			expect(
				legacyEq.env.diagnostics.some(
					(d) =>
						(d.issue + ' ' + (d.hint ?? '')).includes('as x') ||
						(d.issue + ' ' + (d.hint ?? '')).includes('as <VarPath>'),
				),
			).toBe(true);

			// Unparenthesized pipeline fails Pass 1 with parenthesization hint
			const unparen = parseRhizomeTemplatePass1(
				'{% assign items | sort as sorted %}',
				FOLDERS,
			);
			expect(unparen.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR')).toBe(
				true,
			);
			expect(
				unparen.env.diagnostics.some((d) =>
					(d.issue + ' ' + (d.hint ?? '')).includes('(...)'),
				),
			).toBe(true);

			// Intra-tag duplicate or prefix-colliding <VarPath> fails Pass 1
			for (const badAssign of [
				'{% assign 1 as x, 2 as x %}',
				'{% assign 1 as a, 2 as a.b %}',
				'{% assign 1 as a.b, 2 as a %}',
				'{% assign 42 %}',
				'{% assign 1 as this %}',
				'{% assign 1 as query %}',
				'{% assign 1 as @today %}',
			]) {
				const p = parseRhizomeTemplatePass1(badAssign, FOLDERS);
				expect(
					p.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
					`Expected ${badAssign} to fail Pass 1`,
				).toBe(true);
			}
		});

		it('enforces (...) parenthesization on {% export %} pipelines/operators in Pass 1 and scanner', async () => {
			const unparenExport = parseRhizomeTemplatePass1(
				'{% export query.items | size as metrics.count %}',
				FOLDERS,
			);
			expect(
				unparenExport.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
			).toBe(true);
			expect(
				unparenExport.env.diagnostics.some((d) =>
					(d.issue + ' ' + (d.hint ?? '')).includes('(...)'),
				),
			).toBe(true);

			const parenSrc = '{% export (query.items | size) as metrics.count %}';
			const parenExport = await renderRhizomeTemplate(parenSrc, {
				folders: FOLDERS,
				runQueries: async () => ({ items: [{}, {}, {}] }),
				runtimeContext: { sourcePath: 'Notes/Metrics.md' },
			});
			expect(parenExport.ok).toBe(true);
			expect(parenExport.exportedValues?.['metrics.count']).toBe(3);

			const scannedGood = scanRhizomeCodeblockExportsAndImports(parenSrc, 2);
			expect(scannedGood.exports.map((e) => e.canonicalPath)).toEqual(['metrics.count']);

			const scannedBad = scanRhizomeCodeblockExportsAndImports(
				'{% export query.items | size as metrics.count %}',
				2,
			);
			expect(scannedBad.exports).toHaveLength(0);
		});

		it('evaluates positional <Expr> [as <VarPath>] on {% render %} and {% layout %} / {% layout none %} and rejects legacy kwargs/dynamic filenames', async () => {
			const files: Record<string, string> = {
				'Rhizome/partials/card.md':
					'```rhizome\n{{ item.title }}:{{ showBadge }}:{{ opts.mode }}\n```',
				'Rhizome/layouts/shell.md':
					'```rhizome\n<{{ header.title }}>{% block %}{% endblock %}</{{ header.title }}>\n```',
			};
			const okRes = await renderRhizomeTemplate(
				[
					'{% layout "shell", "Report" as header.title %}',
					'{% assign true as showBadge %}',
					'{% assign "Alpha" as row.title %}',
					'{% render "card", row as item, showBadge, "compact" as opts.mode %}',
				].join(''),
				{
					folders: FOLDERS,
					readTemplateFile: makeFileReader(files),
					runQueries: async () => ({}),
					runtimeContext: { sourcePath: 'Notes/Page.md' },
				},
			);
			expect(okRes.ok).toBe(true);
			expect(okRes.markdown).toBe('<Report>Alpha:true:compact</Report>');

			const noneRes = await renderRhizomeTemplate('{% layout none %}Plain body', {
				folders: FOLDERS,
				readTemplateFile: makeFileReader(files),
				runQueries: async () => ({}),
				runtimeContext: { sourcePath: 'Notes/Page.md' },
			});
			expect(noneRes.ok).toBe(true);
			expect(noneRes.markdown).toBe('Plain body');

			for (const bad of [
				'{% render cardVar %}',
				'{% layout shellVar %}',
				'{% render "card" with row %}',
				'{% render "card" for rows as item %}',
				'{% render "card", item: row %}',
				'{% render "card", item=row %}',
				'{% render "card", a as item, b as item %}',
				'{% render "card", a as opts, b as opts.mode %}',
				'{% layout "shell", title: "Report" %}',
				'{% layout "shell", title="Report" %}',
				'{% layout "shell", "A" as header, "B" as header.title %}',
			]) {
				const parsed = await parseRhizomeTemplatePass1Async(
					bad,
					FOLDERS,
					makeFileReader(files),
					{ sourcePath: 'Notes/Page.md' },
				);
				expect(
					parsed.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
					`Expected ${bad} to fail Pass 1`,
				).toBe(true);
			}
		});
	});

	describe('3. {% mock %} boundary, runtime scoping, & | drivers / uncertain {% if %} parity', () => {
		it('rejects {% mock %} outside partials/ and layouts/ in Pass 1', async () => {
			const src = '{% mock "Sample" as title %}{{ title }}';
			for (const sourcePath of ['Notes/Foo.md', 'Rhizome/templates/Daily.md', null]) {
				const parsed = await parseRhizomeTemplatePass1Async(src, FOLDERS, undefined, {
					sourcePath,
				});
				expect(
					parsed.env.diagnostics.some(
						(d) =>
							d.code === 'TEMPLATE_SYNTAX_ERROR' &&
							(d.issue + ' ' + (d.hint ?? '')).includes('partials'),
					),
					`Expected {% mock %} with sourcePath=${String(sourcePath)} to fail Pass 1 with folder guard`,
				).toBe(true);
			}
		});

		it('executes {% mock %} in standalone partial/layout preview (bare, with from "<path>", and CollectTemplateInputs previewMode) and acts as a 0-op for callers', async () => {
			const partialBody = [
				'{% mock "Mocked Title" as item.title, "FallbackSub" as subtitle %}',
				'{{ item.title }}|{{ subtitle | default: "NO_SUB" }}|{{ this.file.basename | default: "NO_HOST" }}',
			].join('');
			const files: Record<string, string> = {
				'Rhizome/partials/card.md': `\`\`\`rhizome\n${partialBody}\n\`\`\``,
				'Rhizome/layouts/shell.md':
					'```rhizome\n{% mock "MockBanner" as banner %}[{{ banner | default: "NO_BANNER" }}]{% block %}{% endblock %}\n```',
			};

			// 1) Standalone reactive preview without fromPath
			const standaloneBare = await renderRhizomeTemplate(partialBody, {
				folders: FOLDERS,
				runtimeContext: {
					sourcePath: 'Rhizome/partials/card.md',
					isReactive: true,
				},
				runQueries: async () => ({}),
			});
			expect(standaloneBare.ok).toBe(true);
			expect(standaloneBare.markdown).toBe('Mocked Title|FallbackSub|NO_HOST');

			// 2) Standalone reactive preview WITH from "Projects/Atlas"
			const atlasHost = projectVaultQueryMatch(makeDoc('Projects/Atlas.md'));
			const standaloneWithFrom = await renderRhizomeTemplate(partialBody, {
				folders: FOLDERS,
				fromPath: 'Projects/Atlas.md',
				resolveHost: () => atlasHost,
				runtimeContext: {
					sourcePath: 'Rhizome/partials/card.md',
					isReactive: true,
				},
				runQueries: async () => ({}),
			});
			expect(standaloneWithFrom.ok).toBe(true);
			expect(standaloneWithFrom.markdown).toBe('Mocked Title|FallbackSub|Atlas');

			// 3) CollectTemplateInputs (isReactive: false, previewMode: true) on partial file
			const collectPreview = await renderRhizomeTemplate(partialBody, {
				folders: FOLDERS,
				runtimeContext: {
					sourcePath: 'Rhizome/partials/card.md',
					trigger: 'newNote',
					isReactive: false,
					previewMode: true,
				},
				runQueries: async () => ({}),
			});
			expect(collectPreview.ok).toBe(true);
			expect(collectPreview.markdown).toContain('Mocked Title|FallbackSub|');

			// 4) Invoked via {% render %} and {% layout %} from a caller -> {% mock %} is a pure 0-op!
			const callerRes = await renderRhizomeTemplate(
				'{% layout "shell" %}{% assign "Real Item" as real.title %}{% render "card", real as item %}',
				{
					folders: FOLDERS,
					readTemplateFile: makeFileReader(files),
					runtimeContext: { sourcePath: 'Notes/Caller.md', isReactive: true },
					runQueries: async () => ({}),
				},
			);
			expect(callerRes.ok).toBe(true);
			// Both `banner` in shell and `subtitle` in card were omitted by caller -> evaluate to defaults, NEVER MockBanner / FallbackSub!
			expect(callerRes.markdown).toBe('[NO_BANNER]Real Item|NO_SUB|NO_HOST');
		});

		it('stamps deep <VarPath> provenance on uncertain {% assign %} / {% mock %} and muxes nested <VarPath>s across split uncertain {% if %} branches', async () => {
			const assignDrivers = await renderRhizomeTemplate(
				'{% assign ~2d, 5d~ as opts.effort, ~1d, 2d~ as other %}{{ (opts.effort + other) | drivers }}',
				{
					folders: FOLDERS,
					runtimeContext: { sourcePath: 'Notes/Est.md', isReactive: true },
					runQueries: async () => ({}),
				},
			);
			expect(assignDrivers.ok).toBe(true);
			expect(assignDrivers.markdown).toContain('opts.effort');

			const mockDrivers = await renderRhizomeTemplate(
				'{% mock ~2d, 5d~ as opts.effort, ~1d, 2d~ as other %}{{ (opts.effort + other) | drivers }}',
				{
					folders: FOLDERS,
					runtimeContext: { sourcePath: 'Rhizome/partials/est.md', isReactive: true },
					runQueries: async () => ({}),
				},
			);
			expect(mockDrivers.ok).toBe(true);
			expect(mockDrivers.markdown).toContain('opts.effort');

			const splitIfMux = await renderRhizomeTemplate(
				[
					'{% assign "FixedLabel" as opts.label %}',
					'{% if ~60%~ %}{% assign 10 as opts.cost %}{% else %}{% assign 30 as opts.cost %}{% endif %}',
					'label={{ opts.label }}|{{ opts.cost | drivers }}',
				].join(''),
				{
					folders: FOLDERS,
					runtimeContext: { sourcePath: 'Notes/Mux.md', isReactive: true },
					runQueries: async () => ({}),
				},
			);
			expect(splitIfMux.ok).toBe(true);
			expect(splitIfMux.markdown).toContain('label=FixedLabel|');
			expect(splitIfMux.markdown).toContain('opts.cost');
		});
	});

	describe('4. Call-site diagnostics (AuthoringCapabilityStore + Pass 1)', () => {
		async function buildHydratedStore(files: Record<string, string>): Promise<{
			app: App;
			store: AuthoringCapabilityStore;
			onUpdateSpy: ReturnType<typeof vi.fn>;
		}> {
			const mockFiles: ObsidianTFile[] = Object.keys(files).map((p) => createFakeTFile(p));
			const app = createMockApp({
				files: mockFiles,
				markdownFiles: mockFiles,
			}) as App;
			app.vault.cachedRead = async (f: ObsidianTFile) => files[f.path] ?? '';
			const onUpdateSpy = vi.fn();
			const store = new AuthoringCapabilityStore(app, () => FOLDERS, onUpdateSpy);
			await store.hydrateAll();
			return { app, store, onUpdateSpy };
		}

		it('reports TEMPLATE_SYNTAX_ERROR at the "<path>" span when a target partial or layout is missing', async () => {
			const { store } = await buildHydratedStore({});
			const src = 'Prefix {% render "missing-card" %} suffix';
			const quoteStart = src.indexOf('"missing-card"');
			const quoteEnd = quoteStart + '"missing-card"'.length;

			const cmAnalysis = analyzeRhizomeCodeBlock(src, CFG, REF_TIME_MS, null, {
				sourcePath: 'Notes/Host.md',
				folderConfig: FOLDERS,
				resolveTargetContract: (k, p) => store.resolveTargetContract(k, p),
			});
			const missingDiag = cmAnalysis.diagnostics.find(
				(d) => d.code === 'TEMPLATE_SYNTAX_ERROR',
			);
			expect(missingDiag).toBeDefined();
			expect(missingDiag?.startOffset).toBe(quoteStart);
			expect(missingDiag?.endOffset).toBe(quoteEnd);

			const pass1 = await parseRhizomeTemplatePass1Async(src, FOLDERS, makeFileReader({}), {
				sourcePath: 'Notes/Host.md',
			});
			const pass1Diag = pass1.env.diagnostics.find((d) => d.code === 'TEMPLATE_SYNTAX_ERROR');
			expect(pass1Diag).toBeDefined();
			expect(pass1Diag?.span?.startOffset).toBe(quoteStart);
			expect(pass1Diag?.span?.endOffset).toBe(quoteEnd);
		});

		it('enforces required used parameters on {% render %}, treats unused {% mock %} and guarded reads as optional, and emits UNEXPECTED_RENDER_PARAM_WARNING on extra params', async () => {
			const files: Record<string, string> = {
				'Rhizome/partials/card.md': [
					'```rhizome',
					'{% mock fakeItem as item, true as unusedFlag %}',
					'{{ item.title }} ({{ subtitle | default: "None" }}){% if opts %}[{{ opts.limit }}]{% endif %}',
					'```',
				].join('\n'),
				'Rhizome/partials/leaf.md': '```rhizome\n{{ entry.name }}\n```',
				'Rhizome/partials/parent.md':
					'```rhizome\n{% render "leaf", cardItem as entry %}\n```',
				'Rhizome/layouts/shell.md':
					'```rhizome\n<h1>{{ reportTitle }}</h1>{% block %}{% endblock %}\n```',
			};
			const { app, store, onUpdateSpy } = await buildHydratedStore(files);
			const analyzeCaller = (callerSrc: string) =>
				analyzeRhizomeCodeBlock(callerSrc, CFG, REF_TIME_MS, null, {
					sourcePath: 'Notes/Caller.md',
					folderConfig: FOLDERS,
					resolveTargetContract: (k, p) => store.resolveTargetContract(k, p),
				});

			// 1) Missing required `item` (`unusedFlag`, `subtitle`, `opts.limit` NOT flagged as missing!)
			const c1 = '{% render "card" %}';
			const a1 = analyzeCaller(c1);
			const p1 = await parseRhizomeTemplatePass1Async(c1, FOLDERS, makeFileReader(files), {
				sourcePath: 'Notes/Caller.md',
			});
			for (const diags of [a1.diagnostics, p1.env.diagnostics]) {
				expect(diags.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR')).toBe(true);
				expect(diags.some((d) => d.issue.includes('item'))).toBe(true);
				expect(diags.some((d) => d.issue.includes('unusedFlag'))).toBe(false);
				expect(diags.some((d) => d.issue.includes('subtitle'))).toBe(false);
				expect(diags.some((d) => d.issue.includes('opts'))).toBe(false);
			}

			// 2) Providing required `item` while omitting `unusedFlag`, `subtitle`, `opts` -> 0 errors, 0 warnings
			const c2 = '{% render "card", row as item %}';
			expect(analyzeCaller(c2).diagnostics).toHaveLength(0);
			const p2 = await parseRhizomeTemplatePass1Async(c2, FOLDERS, makeFileReader(files), {
				sourcePath: 'Notes/Caller.md',
			});
			expect(p2.env.diagnostics).toHaveLength(0);

			// 3) Providing `unusedFlag` (declared in {% mock %}) -> 0 errors, 0 warnings
			const c3 = '{% render "card", row as item, true as unusedFlag %}';
			expect(analyzeCaller(c3).diagnostics).toHaveLength(0);

			// 4) Passing undeclared/unused `123 as typoParam` -> UNEXPECTED_RENDER_PARAM_WARNING on that arg span
			const c4 = '{% render "card", row as item, 123 as typoParam %}';
			const argStart = c4.indexOf('123 as typoParam');
			const argEnd = argStart + '123 as typoParam'.length;
			const a4 = analyzeCaller(c4);
			const warn4 = a4.diagnostics.find((d) => d.code === 'UNEXPECTED_RENDER_PARAM_WARNING');
			expect(warn4).toBeDefined();
			expect(warn4?.severity).toBe('warning');
			expect(warn4?.startOffset).toBe(argStart);
			expect(warn4?.endOffset).toBe(argEnd);

			const p4 = await parseRhizomeTemplatePass1Async(c4, FOLDERS, makeFileReader(files), {
				sourcePath: 'Notes/Caller.md',
			});
			expect(
				p4.env.diagnostics.some((d) => d.code === 'UNEXPECTED_RENDER_PARAM_WARNING'),
			).toBe(true);

			// 5) Transitive nested partial: `parent` calls `{% render "leaf", cardItem as entry %}` -> `parent` requires `cardItem`
			const c5Missing = '{% render "parent" %}';
			const a5Missing = analyzeCaller(c5Missing);
			expect(
				a5Missing.diagnostics.some(
					(d) => d.code === 'TEMPLATE_SYNTAX_ERROR' && d.issue.includes('cardItem'),
				),
			).toBe(true);
			expect(
				analyzeCaller('{% render "parent", row as cardItem %}').diagnostics,
			).toHaveLength(0);

			// 6) Layout inherits outer caller scope -> 0 missing-param errors when `reportTitle` is in caller scope,
			//    and emits UNEXPECTED_RENDER_PARAM_WARNING on unknown explicit layout param
			const layoutCallerOk =
				'{% assign "Q4 Summary" as reportTitle %}{% layout "shell" %}Body';
			expect(analyzeCaller(layoutCallerOk).diagnostics).toHaveLength(0);
			const layoutRendered = await renderRhizomeTemplate(layoutCallerOk, {
				folders: FOLDERS,
				readTemplateFile: makeFileReader(files),
				runtimeContext: { sourcePath: 'Notes/Caller.md' },
				runQueries: async () => ({}),
			});
			expect(layoutRendered.ok).toBe(true);
			expect(layoutRendered.markdown).toBe('<h1>Q4 Summary</h1>Body');

			const layoutCallerTypo = '{% layout "shell", "X" as typoParam %}Body';
			expect(
				analyzeCaller(layoutCallerTypo).diagnostics.some(
					(d) => d.code === 'UNEXPECTED_RENDER_PARAM_WARNING',
				),
			).toBe(true);

			// 7) Live AuthoringCapabilityStore invalidation when partial edits add `typoParam` to {% mock %}
			const prevRev = store.revision;
			onUpdateSpy.mockClear();
			const cardFile = app.vault.getFileByPath('Rhizome/partials/card.md')!;
			store.ingestChangedFile(
				cardFile,
				'```rhizome\n{% mock fakeItem as item, 0 as typoParam %}\n{{ item.title }}\n```',
			);
			expect(store.revision).toBeGreaterThan(prevRev);
			expect(onUpdateSpy).toHaveBeenCalled();
			expect(analyzeCaller(c4).diagnostics).toHaveLength(0);
		});
	});

	describe('5. Retired {% case %} & review-finding regressions', () => {
		it('rejects retired {% case %} / {% when %} / {% endcase %} in Pass 1 with an {% if %} / {% elsif %} migration hint', () => {
			for (const src of [
				'{% case status %}{% when "open" %}Open{% endcase %}',
				'{% rhizome\n  case status\n    when "open"\n      echo "Open"\n  endcase\n%}',
			]) {
				const parsed = parseRhizomeTemplatePass1(src, FOLDERS);
				expect(
					parsed.env.diagnostics.some(
						(d) =>
							d.code === 'TEMPLATE_SYNTAX_ERROR' &&
							(d.issue + ' ' + (d.hint ?? '')).includes('elsif'),
					),
					`Expected ${src} to fail Pass 1 with elsif migration hint`,
				).toBe(true);
			}
		});

		it('handles deep local assign/import roots, capture assignments, and layout-wrapped partial required reads in contract extraction', async () => {
			const files: Record<string, string> = {
				'Rhizome/partials/local-deep.md': [
					'```rhizome',
					'{% assign "X" as opts.foo %}',
					'{% import shared.bar as imp.bar %}',
					'{% capture _ %}{% assign "Y" as capLocal %}{% endcapture %}',
					'{{ opts.foo }}|{{ imp.bar }}|{{ capLocal }}',
					'```',
				].join('\n'),
				'Rhizome/layouts/req-shell.md':
					'```rhizome\n[{{ banner }}]{% block %}{% endblock %}\n```',
				'Rhizome/partials/wrapped.md': '```rhizome\n{% layout "req-shell" %}Inner\n```',
			};

			// `local-deep` creates `opts`, `imp`, and `capLocal` locally -> 0 required params!
			const okLocal = await parseRhizomeTemplatePass1Async(
				'{% render "local-deep" %}',
				FOLDERS,
				makeFileReader(files),
				{ sourcePath: 'Notes/Host.md' },
			);
			expect(okLocal.env.diagnostics).toHaveLength(0);

			// `wrapped` is an isolated partial wrapping `req-shell` which reads `banner` unguarded -> `banner` required on `render`!
			const missingWrapped = await parseRhizomeTemplatePass1Async(
				'{% render "wrapped" %}',
				FOLDERS,
				makeFileReader(files),
				{ sourcePath: 'Notes/Host.md' },
			);
			expect(
				missingWrapped.env.diagnostics.some(
					(d) => d.code === 'TEMPLATE_SYNTAX_ERROR' && d.issue.includes('banner'),
				),
			).toBe(true);
		});

		it('handles negated presence guards, kebab-case guards, outer lazy-filter args, and computed bracket reads accurately', async () => {
			const files: Record<string, string> = {
				'Rhizome/partials/neg-if.md':
					'```rhizome\n{% if not (x is present) %}{{ x }}{% endif %}\n```',
				'Rhizome/partials/neg-else.md':
					'```rhizome\n{% if not (x is present) %}none{% else %}{{ x }}{% endif %}\n```',
				'Rhizome/partials/kebab-and-outer.md': [
					'```rhizome',
					'{% if opts.due-date %}{{ opts.due-date }}{% endif %}',
					'{{ ["Sec"] | heading: level: hdrLevel }}',
					'{{ rows[(cfg.key | default: "id")] }}',
					'```',
				].join('\n'),
			};

			// `if not (x is present)` does NOT guard `x` in the `if` branch -> `x` is required!
			const pNegIf = await parseRhizomeTemplatePass1Async(
				'{% render "neg-if" %}',
				FOLDERS,
				makeFileReader(files),
				{ sourcePath: 'Notes/Host.md' },
			);
			expect(
				pNegIf.env.diagnostics.some(
					(d) => d.code === 'TEMPLATE_SYNTAX_ERROR' && d.issue.includes('x'),
				),
			).toBe(true);

			// `if not (x is present) ... else {{ x }}` DOES guard `x` in `else` -> 0 errors!
			const pNegElse = await parseRhizomeTemplatePass1Async(
				'{% render "neg-else" %}',
				FOLDERS,
				makeFileReader(files),
				{ sourcePath: 'Notes/Host.md' },
			);
			expect(pNegElse.env.diagnostics).toHaveLength(0);

			// `opts.due-date` and `cfg.key` are guarded; `rows` and outer `hdrLevel` are required, and passing `cfg` / `hdrLevel` emits 0 warnings!
			const pKebabOk = await parseRhizomeTemplatePass1Async(
				'{% render "kebab-and-outer", myRows as rows, 2 as hdrLevel, myCfg as cfg %}',
				FOLDERS,
				makeFileReader(files),
				{ sourcePath: 'Notes/Host.md' },
			);
			expect(pKebabOk.env.diagnostics).toHaveLength(0);

			const pKebabMissingHdr = await parseRhizomeTemplatePass1Async(
				'{% render "kebab-and-outer", myRows as rows %}',
				FOLDERS,
				makeFileReader(files),
				{ sourcePath: 'Notes/Host.md' },
			);
			expect(
				pKebabMissingHdr.env.diagnostics.some(
					(d) => d.code === 'TEMPLATE_SYNTAX_ERROR' && d.issue.includes('hdrLevel'),
				),
			).toBe(true);
		});

		it('rejects numeric/range bracket leaves without explicit as <VarPath>, preserves Object.prototype names across {% layout %}, and keeps export scanner + IDB schema in parity', async () => {
			for (const bad of ['{% assign items[0] %}', '{% assign items[0..2] %}']) {
				const p = parseRhizomeTemplatePass1(bad, FOLDERS);
				expect(
					p.env.diagnostics.some((d) => d.code === 'TEMPLATE_SYNTAX_ERROR'),
					`Expected ${bad} to fail Pass 1`,
				).toBe(true);
			}

			const protoLayoutRes = await renderRhizomeTemplate(
				'{% assign "CustomStr" as toString %}{% layout "proto-shell" %}Body',
				{
					folders: FOLDERS,
					readTemplateFile: makeFileReader({
						'Rhizome/layouts/proto-shell.md':
							'```rhizome\n{{ toString }}:{% block %}{% endblock %}\n```',
					}),
					runtimeContext: { sourcePath: 'Notes/Host.md' },
					runQueries: async () => ({}),
				},
			);
			expect(protoLayoutRes.ok).toBe(true);
			expect(protoLayoutRes.markdown).toBe('CustomStr:Body');

			expect(
				scanRhizomeCodeblockExportsAndImports('{% export a + b as metrics.sum %}', 2)
					.exports,
			).toHaveLength(0);
			expect(
				scanRhizomeCodeblockExportsAndImports(
					'{% export properties["due date"] %}',
					2,
				).exports.map((e) => e.canonicalPath),
			).toEqual(['"due date"']);
			expect(
				parseRhizomeTemplatePass1('{% export properties["due date"] %}', FOLDERS).env
					.diagnostics,
			).toHaveLength(0);
			expect(SCANNER_SCHEMA_VERSION).toBeGreaterThanOrEqual(7);
		});
	});
});
