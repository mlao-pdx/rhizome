import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
	Platform: { isMobile: false },
	getLanguage: () => 'en',
	normalizePath: (p: string) => p.replace(/\\/g, '/').replace(/^\/+/, ''),
}));

import { ExportGraph } from '../../src/adapters/export-graph';
import { ExportValueCache } from '../../src/adapters/export-value-cache';
import { scanNoteExportedCodeblocks } from '../../src/core/scanner';
import { parseRhizomeTemplatePass1, renderParsedRhizomeTemplate } from '../../src/core/templates';
import type { UncertainNumber } from '../../src/core/uncertain';
import type RhizomePlugin from '../../src/main';

const REF_TIME_MS = Date.UTC(2026, 11, 21, 12, 0, 0);

function createFakePlugin(): RhizomePlugin {
	return {
		app: {
			vault: {
				configDir: '.obsidian',
				getFileByPath: () => null,
				getAbstractFileByPath: () => null,
				getMarkdownFiles: () => [],
			},
			metadataCache: {
				getFileCache: () => null,
			},
		},
		settings: { rhizomeFolder: '_rhizome' },
		documentCache: { mutationRevision: 0 },
		backlinkIndex: { projectionRevision: 0 },
		bodyScanCache: { getBodyRevision: () => 0, proseRevision: 0 },
	} as unknown as RhizomePlugin;
}

describe('ExportValueCache.renameNote transitive provenance & signature invalidation', () => {
	it('re-keys transitive Uncertain* docPath on downstream cached producers and advances consumer signature', async () => {
		const plugin = createFakePlugin();
		const graph = new ExportGraph();
		const cache = new ExportValueCache(plugin, graph);

		const assumptionsSrc = '{% export ~10, 20, 40~ as shared.pace %}';
		const backendSrc = '{% export (@import.shared.pace + ~2, 5~) as backend.effort %}';

		graph.upsertNote(
			'Assumptions.md',
			scanNoteExportedCodeblocks(`\`\`\`rhizome\n${assumptionsSrc}\n\`\`\``),
		);
		graph.upsertNote(
			'Backend.md',
			scanNoteExportedCodeblocks(`\`\`\`rhizome\n${backendSrc}\n\`\`\``),
		);

		const parsedAssumptions = parseRhizomeTemplatePass1(assumptionsSrc);
		const resAssumptions = await renderParsedRhizomeTemplate(
			assumptionsSrc,
			parsedAssumptions,
			{},
			{ sourcePath: 'Assumptions.md', referenceTimeMs: REF_TIME_MS, timeZone: 'UTC' },
		);
		cache.ingestVisualProducerResult(
			'Assumptions.md',
			assumptionsSrc,
			1,
			parsedAssumptions,
			resAssumptions,
		);

		const parsedBackend = parseRhizomeTemplatePass1(backendSrc);
		const resBackend = await renderParsedRhizomeTemplate(
			backendSrc,
			parsedBackend,
			{},
			{
				sourcePath: 'Backend.md',
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
				importSnapshot: cache.buildTemplateImportSnapshot(),
			},
		);
		cache.ingestVisualProducerResult('Backend.md', backendSrc, 1, parsedBackend, resBackend);

		const sigBefore = cache.computeConsumerImportSignature([['backend', 'effort']]);
		const dropBefore = cache.buildTemplateImportSnapshot().leaves.get('backend.effort')
			?.value as UncertainNumber;
		expect(dropBefore.sources.some((s) => s.docPath === 'Assumptions.md')).toBe(true);

		// Rename upstream Assumptions.md -> CoreAssumptions.md without re-running Backend.md
		const moved = graph.renameNote('Assumptions.md', 'CoreAssumptions.md');
		cache.renameNote(
			'Assumptions.md',
			'CoreAssumptions.md',
			moved.movedProducers,
			moved.overwrittenEvictedIds,
		);

		const sigAfter = cache.computeConsumerImportSignature([['backend', 'effort']]);
		expect(sigAfter).not.toBe(sigBefore);

		const dropAfter = cache.buildTemplateImportSnapshot().leaves.get('backend.effort')
			?.value as UncertainNumber;
		expect(Array.from(dropAfter.samples)).toEqual(Array.from(dropBefore.samples));
		expect(dropAfter.sources.some((s) => s.docPath === 'Assumptions.md')).toBe(false);
		expect(dropAfter.sources.some((s) => s.docPath === 'CoreAssumptions.md')).toBe(true);
	});

	it('evicts host-referencing moved producers (and their downstream dependents) on renameNote instead of retaining stale this.file values', async () => {
		const plugin = createFakePlugin();
		const graph = new ExportGraph();
		const cache = new ExportValueCache(plugin, graph);

		const hostSrc = '{% export this.file.path as host.currentPath %}';
		const downstreamSrc =
			'{% export (@import.host.currentPath | append: "!") as host.banner %}';

		graph.upsertNote(
			'OldNote.md',
			scanNoteExportedCodeblocks(`\`\`\`rhizome\n${hostSrc}\n\`\`\``),
		);
		graph.upsertNote(
			'Consumer.md',
			scanNoteExportedCodeblocks(`\`\`\`rhizome\n${downstreamSrc}\n\`\`\``),
		);

		const parsedHost = parseRhizomeTemplatePass1(hostSrc);
		const resHost = await renderParsedRhizomeTemplate(
			hostSrc,
			parsedHost,
			{
				'◊host': [
					{
						file: {
							path: 'OldNote.md',
							name: 'OldNote.md',
							basename: 'OldNote',
							extension: 'md',
							folder: '',
							created: '2026-12-21T00:00:00Z',
							modified: '2026-12-21T00:00:00Z',
							size: 32,
							tags: [],
							aliases: [],
						},
						properties: {},
						tags: [],
						aliases: [],
						links: [],
						backlinks: [],
						tasks: [],
						headings: [],
						locations: { tags: [], properties: {} },
						prose: {
							words: 0,
							sentences: 0,
							paragraphs: 0,
							sentenceWords: [],
							paragraphSentences: [],
						},
						mentions: [],
					},
				],
			},
			{ sourcePath: 'OldNote.md', referenceTimeMs: REF_TIME_MS, timeZone: 'UTC' },
		);
		cache.ingestVisualProducerResult('OldNote.md', hostSrc, 1, parsedHost, resHost);

		const parsedDownstream = parseRhizomeTemplatePass1(downstreamSrc);
		const resDownstream = await renderParsedRhizomeTemplate(
			downstreamSrc,
			parsedDownstream,
			{},
			{
				sourcePath: 'Consumer.md',
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
				importSnapshot: cache.buildTemplateImportSnapshot(),
			},
		);
		cache.ingestVisualProducerResult(
			'Consumer.md',
			downstreamSrc,
			1,
			parsedDownstream,
			resDownstream,
		);
		expect(cache.buildTemplateImportSnapshot().leaves.get('host.currentPath')?.value).toBe(
			'OldNote.md',
		);
		expect(cache.buildTemplateImportSnapshot().leaves.get('host.banner')?.value).toBe(
			'OldNote.md!',
		);

		const moved = graph.renameNote('OldNote.md', 'RenamedNote.md');
		cache.renameNote(
			'OldNote.md',
			'RenamedNote.md',
			moved.movedProducers,
			moved.overwrittenEvictedIds,
		);

		// Both the moved `referencesHost` producer and its downstream `Consumer.md` entry must be evicted
		// so subsequent evaluation computes `RenamedNote.md` instead of serving stale `OldNote.md`.
		expect(cache.buildTemplateImportSnapshot().leaves.has('host.currentPath')).toBe(false);
		expect(cache.buildTemplateImportSnapshot().leaves.has('host.banner')).toBe(false);

		// Also verify an already in-flight headless evaluation of downstream `Consumer.md` started BEFORE renameNote
		// cannot commit stale pre-rename values once its promise resolves after renameNote!
		const graph2 = new ExportGraph();
		let releaseSlowEval!: () => void;
		const slowGate = new Promise<void>((resolve) => {
			releaseSlowEval = resolve;
		});
		const pluginWithAsyncConfig = {
			...plugin,
			query: async () => ({}),
			propertyTypeStore: {
				ensureFresh: () => slowGate,
				getEngineConfig: () => ({
					resolveScopeName: () => null,
					getAllScopeNames: () => [],
					getPropertyType: () => undefined,
					getPropertyTypesSnapshot: () => ({}),
				}),
			},
			getTemplateFolderConfig: () => ({ rhizomeFolder: '_rhizome', configDir: '.obsidian' }),
		} as unknown as RhizomePlugin;
		const cache2 = new ExportValueCache(pluginWithAsyncConfig, graph2);
		graph2.upsertNote(
			'OldNote.md',
			scanNoteExportedCodeblocks(`\`\`\`rhizome\n${hostSrc}\n\`\`\``),
		);
		graph2.upsertNote(
			'Consumer.md',
			scanNoteExportedCodeblocks(`\`\`\`rhizome\n${downstreamSrc}\n\`\`\``),
		);
		cache2.ingestVisualProducerResult('OldNote.md', hostSrc, 1, parsedHost, resHost);

		// Start evaluating downstream `Consumer.md` (which snapshots OldNote.md before blocking on slowGate)
		const evalFlight = cache2.ensureForImportSegments([['host', 'banner']], REF_TIME_MS);
		await Promise.resolve();
		const moved2 = graph2.renameNote('OldNote.md', 'RenamedNote.md');
		cache2.renameNote(
			'OldNote.md',
			'RenamedNote.md',
			moved2.movedProducers,
			moved2.overwrittenEvictedIds,
		);

		releaseSlowEval();
		await evalFlight;
		// Stale in-flight evaluation of Consumer.md must NOT populate `host.banner` with `OldNote.md!`
		expect(cache2.buildTemplateImportSnapshot().leaves.has('host.banner')).toBe(false);
	});
});
