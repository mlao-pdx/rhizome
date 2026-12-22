import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => ({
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
});
