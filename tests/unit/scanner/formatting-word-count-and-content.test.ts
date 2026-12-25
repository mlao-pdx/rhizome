import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../../support/mock-obsidian-app'));

import { SCANNER_SCHEMA_VERSION } from '../../../src/adapters/body-scan-idb';
import { ExportGraph } from '../../../src/adapters/export-graph';
import {
	collectParsedTemplateImportSegments,
	resolveQueryBatchImports,
} from '../../../src/adapters/export-consumer-helpers';
import { collectInlineExpressionsImportSegments } from '../../../src/adapters/inline-import-coordinator';
import { MentionIndex } from '../../../src/adapters/mention-index';
import {
	collectAtImportRefsInSlice,
	extractProseHierarchy,
	type ScannedImportPathRef,
	scanNoteExportedCodeblocks,
	scanRhizomeCodeblockExportsAndImports,
} from '../../../src/core/scanner';
import { initEngineConfig, normalizeObsidianMetadata, ProseIndex } from '../../../src/core/search';
import {
	buildConceptsReferenceCallout,
	buildTemplateExplainPlanCallout,
	parseRhizomeTemplatePass1,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
	type ContentPort,
} from '../../../src/core/templates';

const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Failed config init');
const CFG = cfgRes.config;

function makeDoc(path: string) {
	const name = path.split('/').pop() ?? path;
	const basename = name.replace(/\.md$/i, '');
	return normalizeObsidianMetadata(
		{
			path,
			name,
			basename,
			extension: 'md',
			parent: { path: '' },
			stat: { ctime: 1000, mtime: 2000, size: 128 },
		},
		{},
		CFG,
	);
}

describe('Chunk 5.5g — Prose/Mention Word-Count Parity, | content Highlights, Implicit Subscriptions, & Explain', () => {
	it('preserves exact | words, prose.words, prose.sentences, and mentions across 6-emoji highlights, banners, and static inline ◊ formatting', async () => {
		const noteMd = [
			' `\u25CA "Chapter One" | smallcaps` opens with ==\u{1F534}Important== and ==\u{1F7E3} Idea==.',
			'',
			'We met `\u25CA "Aragorn" | bold` and `\u25CA "star" | icon` plus `\u25CA this.title` today.',
			'',
			'<div class="rhizome-banner">',
			'',
			'Part One<br>The Beginning',
			'',
			'</div>',
		].join('\n');

		const stats = extractProseHierarchy(noteMd, null, 'en');
		// Para 1: "Chapter One opens with Important and Idea." -> 7 words, 1 sentence
		// Para 2: "We met Aragorn and plus today." -> 6 words, 1 sentence (`star | icon` = 0, `this.title` = 0)
		// Para 3 (banner): "Part One The Beginning" -> 4 words, 1 sentence (`<br>` separates words cleanly!)
		expect(stats.words).toBe(17);
		expect(stats.sentences).toBe(3);

		// Unlinked mentions find "Aragorn" and "Important" without emoji or backtick pollution
		const proseIndex = new ProseIndex();
		proseIndex.upsertNote('Scenes/Ch1.md', noteMd);
		const targetAragorn = makeDoc('Characters/Aragorn.md');
		const targetImportant = makeDoc('Concepts/Important.md');
		const sourceCh1 = makeDoc('Scenes/Ch1.md');
		const docs = new Map([
			[targetAragorn.file.path, targetAragorn],
			[targetImportant.file.path, targetImportant],
			[sourceCh1.file.path, sourceCh1],
		]);
		const mentionIndex = new MentionIndex({
			getProseIndex: () => proseIndex,
			getProseRevision: () => 1,
			getBacklinkSnapshot: () => undefined,
			getBacklinkProjectionRevision: () => 1,
			getLiveDocuments: () => docs.values(),
			getDocumentByPath: (p) => docs.get(p),
			getFileByPath: () => null,
			isEligibleSource: () => true,
		});
		expect(mentionIndex.getMentionsForTarget(targetAragorn).map((m) => m.path)).toEqual([
			'Scenes/Ch1.md',
		]);
		expect(mentionIndex.getMentionsForTarget(targetImportant).map((m) => m.path)).toEqual([
			'Scenes/Ch1.md',
		]);

		// | words parity on reactive smallcaps, 6-emoji highlight, and banner HTML
		const tplRes = await renderRhizomeTemplate(
			[
				'{{ ("Anno Domini" | smallcaps | words | size) }}',
				'{{ ("Important" | highlight: color: "red" | words | json) }}',
				'{{ (["Part One", "The Beginning"] | banner | words | json) }}',
			].join(' / '),
			{
				runQueries: async () => ({}),
				runtimeContext: { isReactive: true, timeZone: 'UTC' },
			},
		);
		expect(tplRes.ok).toBe(true);
		expect(tplRes.markdown).toBe('2 / ["Important"] / ["Part","One","The","Beginning"]');
	});

	it('unwraps ==...==, 6-emoji ==🔴...==, and inline | highlight under | content: exclude: ["highlights"]', async () => {
		const files: Record<string, string> = {
			'Scenes/S1.md': [
				'---',
				'status: draft',
				'---',
				'# Scene One',
				'',
				'Keep ==plain note==, ==\u{1F534}urgent fix==, ==\u{1F7E2} spaced green==, and `\u25CA "inline mark" | highlight: color: "purple"` clean.',
			].join('\n'),
		};
		const contentPort: ContentPort = {
			readNoteContent: (p) => files[p] ?? null,
			resolveMarkdownLink: (p) => (files[p] ? { path: p } : null),
		};
		const res = await renderRhizomeTemplate(
			'{{ "Scenes/S1.md" | content: exclude: ["title", "highlights"] }}',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					isReactive: false,
					timeZone: 'UTC',
					contentPort,
				},
			},
		);
		expect(res.ok).toBe(true);
		expect(res.markdown).toBe(
			'Keep plain note, urgent fix, spaced green, and inline mark clean.',
		);
	});

	it('detects implicit ["rhizome", "typography"] dependency across scanner, template, inline, and ExportGraph cycles', () => {
		const blockSrc = '{{ body | typography }}';
		const scanned = scanRhizomeCodeblockExportsAndImports(blockSrc, 1);
		expect(scanned.imports.map((i) => i.canonicalPath)).toContain('rhizome.typography');

		const parsed = parseRhizomeTemplatePass1(blockSrc);
		expect(collectParsedTemplateImportSegments(blockSrc, parsed)).toContainEqual([
			'rhizome',
			'typography',
		]);

		expect(
			collectInlineExpressionsImportSegments(['this.summary | typography', '"literal"']),
		).toContainEqual(['rhizome', 'typography']);
		// Quoted "| typography" inside a string literal must NOT false-positive!
		expect(collectInlineExpressionsImportSegments(['"a | typography b"'])).toEqual([]);

		// Self-cycle detection in ExportGraph when a producer exports rhizome.typography.quotes while using | typography
		const graph = new ExportGraph();
		const cyclicNote = [
			'```rhizome',
			'{% export ("hello" | typography) as rhizome.typography.quotes %}',
			'```',
		].join('\n');
		graph.upsertNote('Style Sheet.md', scanNoteExportedCodeblocks(cyclicNote));
		const conflict = graph.getConflictForPath('rhizome.typography.quotes');
		expect(conflict?.kind).toBe('cycle');
	});

	it('renders rhizome-sample Things to Check warnings and the manuscript-typography Concepts Reference card', async () => {
		const src = [
			'{% assign "cyan" as badColor %}',
			'{{ "Alert" | highlight: color: badColor }}',
			'{{ "\\"Unclosed quote." | typography }}',
		].join('\n');
		const parsed = parseRhizomeTemplatePass1(src);
		const renderResult = await renderParsedRhizomeTemplate(
			src,
			parsed,
			{},
			{ isReactive: true, timeZone: 'UTC', referenceTimeMs: Date.UTC(2026, 11, 25) },
		);
		const plan = buildTemplateExplainPlanCallout({
			source: src,
			parsed,
			renderResult,
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(plan.hasWarnings).toBe(true);
		expect(plan.calloutMarkdown).toContain('HIGHLIGHT_COLOR_FALLBACK_WARNING');
		expect(plan.calloutMarkdown).toContain('UNCLOSED_DIALOGUE_QUOTE_WARNING');
		expect(plan.triggeredConcepts.has('manuscript-typography')).toBe(true);

		const conceptsMd = buildConceptsReferenceCallout(
			plan.triggeredConcepts,
			Date.UTC(2026, 11, 25),
			'UTC',
		);
		expect(conceptsMd).toContain(
			'CMoS Typography & Formatting (`| typography`, `| highlight`, `| smallcaps`, `| banner`)',
		);
	});

	it('bumps SCANNER_SCHEMA_VERSION >= 10, avoids unclosed == ReDoS, and ignores non-filter | typography in comments, tables, and queries', async () => {
		expect(SCANNER_SCHEMA_VERSION).toBeGreaterThanOrEqual(10);

		// Unclosed `==` + 500 escape pairs must finish in linear time (< 50 ms) without ReDoS backtracking
		const pathological = `Start ==${'\\x'.repeat(500)} tail`;
		const t0 = performance.now();
		const hlRes = await renderRhizomeTemplate(
			'{{ "Patho.md" | content: exclude: ["highlights"] }}',
			{
				runQueries: async () => ({}),
				runtimeContext: {
					isReactive: false,
					timeZone: 'UTC',
					contentPort: {
						readNoteContent: () => pathological,
						resolveMarkdownLink: () => null,
					},
				},
			},
		);
		expect(performance.now() - t0).toBeLessThan(50);
		expect(hlRes.ok).toBe(true);
		expect(hlRes.markdown).toBe(pathological);

		// Comments, raw blocks, and GFM Markdown table cells must NOT trigger phantom rhizome.typography subscriptions
		const nonFilterTpl = [
			'{% # remember | typography later %}',
			'{% raw %}{{ x | typography }}{% endraw %}',
			'| typography | status |',
			'| --- | --- |',
			'| none | ok |',
		].join('\n');
		const parsedTpl = parseRhizomeTemplatePass1(nonFilterTpl);
		expect(collectParsedTemplateImportSegments(nonFilterTpl, parsedTpl)).toEqual([]);

		// Newline after pipe (`| \ntypography`) must not match across lines
		const nlMap = new Map<string, ScannedImportPathRef>();
		collectAtImportRefsInSlice('foo |\ntypography', 1, nlMap);
		expect([...nlMap.keys()]).toEqual([]);

		// Batch query import resolution must ignore "| typography" text inside queries
		const ensuredSegments: Array<readonly string[]> = [];
		const fakeCache = {
			ensureForImportSegments: async (segs: ReadonlyArray<readonly string[]>) => {
				ensuredSegments.push(...segs);
			},
			buildQueryImportsMap: () => ({ cfg: { limit: 5 } }),
		};
		await resolveQueryBatchImports(
			[['q1', '.limit == @import.cfg.limit and /a|typography/']],
			undefined,
			fakeCache as never,
			0,
		);
		expect(ensuredSegments).toEqual([['cfg', 'limit']]);
	});
});
