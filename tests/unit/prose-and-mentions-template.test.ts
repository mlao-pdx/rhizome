import { describe, expect, it } from 'vitest';
import { extractProseHierarchy } from '../../src/core/scanner';
import { initEngineConfig, normalizeObsidianMetadata } from '../../src/core/search';
import {
	buildConceptsReferenceCallout,
	buildQueryExplainCallouts,
	evaluateInlineRhizomeExpression,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
} from '../../src/core/templates';

const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Failed config init');
const resolvedConfig = cfgRes.config;

describe('Chunk 5.5f: Template & Inline ◊ prose.* and mentions Integration', () => {
	it('exposes prose.words, sentences, paragraphs, sentenceWords, paragraphSentences, and mentions | targets / | lookup in templates and inline ◊', async () => {
		const sceneMd =
			'First short sentence. Second slightly longer sentence here.\n\nFinal paragraph.';
		const sceneDoc = normalizeObsidianMetadata(
			{
				path: 'Scenes/Scene1.md',
				basename: 'Scene1',
				stat: { ctime: 1000, mtime: 2000, size: sceneMd.length },
			},
			{},
			resolvedConfig,
		);
		const charDoc = normalizeObsidianMetadata(
			{
				path: 'Characters/Alice.md',
				basename: 'Alice',
				stat: { ctime: 1000, mtime: 2000, size: 32 },
			},
			{},
			resolvedConfig,
		);

		const sceneMatch = projectVaultQueryMatch(
			sceneDoc,
			[],
			1,
			extractProseHierarchy(sceneMd, null, 'en'),
			[],
		);
		const charMatch = projectVaultQueryMatch(
			charDoc,
			[],
			2,
			extractProseHierarchy('', null, 'en'),
			[{ path: 'Scenes/Scene1.md' }],
		);

		// Inline ◊ access on `this.prose.*` and `this.mentions`
		const inlineWords = evaluateInlineRhizomeExpression('this.prose.words', sceneMatch);
		expect(inlineWords).toEqual({ ok: true, markdown: '10' });

		const inlineMentions = evaluateInlineRhizomeExpression(
			'this.mentions | targets | join: ","',
			charMatch,
		);
		expect(inlineMentions).toEqual({ ok: true, markdown: 'Scenes/Scene1.md' });

		// Full template rendering: | sum: prose.words, prose.paragraphSentences, mentions | targets, mentions | lookup
		const tpl = [
			'{% query scenes %}prose.words > 0{% endquery %}',
			'{% query chars %}file.basename == "Alice"{% endquery %}',
			'Total={{ query.scenes | sum: prose.words }}',
			'MaxSent={{ this.prose.sentenceWords | max }}',
			'P1={{ this.prose.paragraphSentences[0].words }}/{{ this.prose.paragraphSentences[0].sentences }}',
			'Targets={{ query.chars[0].mentions | targets | join: "," }}',
			'Lookup={{ query.chars[0].mentions | lookup: query.scenes, path | map: file.basename | join: "," }}',
		].join('\n');

		const res = await renderRhizomeTemplate(tpl, {
			runQueries: async () => ({ scenes: [sceneMatch], chars: [charMatch] }),
			resolveHost: async () => sceneMatch,
			runtimeContext: {
				sourcePath: 'Scenes/Scene1.md',
				referenceTimeMs: 1_700_000_000_000,
				timeZone: 'UTC',
				vault: 'TestVault',
				language: 'en',
				headingLevel: 0,
				trigger: 'dynamicCodeblock',
				isReactive: true,
			},
		});

		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('Total=10');
		expect(res.markdown).toContain('MaxSent=5');
		expect(res.markdown).toContain('P1=8/2');
		expect(res.markdown).toContain('Targets=Scenes/Scene1.md');
		expect(res.markdown).toContain('Lookup=Scene1');
	});

	it('protects built-in prose and mentions note fields from being overwritten in | content / | lookup / | cumulative', async () => {
		for (const bad of [
			'{{ query.items | content: "*" as prose }}',
			'{{ query.items | content: "*" as mentions }}',
			'{{ query.items | lookup: query.other, path as prose }}',
			'{{ query.items | lookup: query.other, path as mentions }}',
			'{{ query.items | cumulative: sum: .hours as prose }}',
			'{{ query.items | cumulative: sum: .hours as mentions }}',
			'{{ this.file.words }}',
		]) {
			const res = await renderRhizomeTemplate(bad, {
				runQueries: async () => ({}),
			});
			expect(res.ok).toBe(false);
			expect(res.diagnostics.some((d) => d.severity === 'error')).toBe(true);
		}
	});

	it('renders plain-language Concepts Reference cards and Things to Check notice on unindexable host mentions <- this', () => {
		const unindexableHost = normalizeObsidianMetadata(
			{
				path: 'Books/1984.md',
				basename: '1984',
				stat: { ctime: 1000, mtime: 2000, size: 10 },
			},
			{ frontmatter: { aliases: ['It'] } },
			resolvedConfig,
		);

		const explain = buildQueryExplainCallouts({
			queries: [
				{
					name: 'unlinked',
					query: 'mentions <- this and prose.words > 10',
					cutoff: 500,
					explicitCutoff: false,
					headerSpan: { startOffset: 0, endOffset: 10, startLine: 1, startColumn: 1 },
					bodySpan: { startOffset: 10, endOffset: 48, startLine: 1, startColumn: 11 },
					fullSpan: { startOffset: 0, endOffset: 60, startLine: 1, startColumn: 1 },
				},
			],
			metricsByName: new Map([
				[
					'unlinked',
					{
						matchedCount: 0,
						sampledCount: 0,
						baseStrideCount: 0,
						referentialTopUpCount: 0,
						downsampled: false,
						effectiveCutoff: 500,
						cutoffBound: false,
						exceedsProductionCutoff: false,
					},
				],
			]),
			resolvedConfig,
			referenceTimeMs: 1_700_000_000_000,
			hostDoc: unindexableHost,
			isNewNoteMode: false,
		});

		expect(explain.callouts.join('\n')).toContain('Host Title Skipped by Unlinked Mentions');
		expect(explain.triggeredConcepts.has('prose-hierarchy')).toBe(true);
		expect(explain.triggeredConcepts.has('unlinked-mentions')).toBe(true);

		const conceptsMd = buildConceptsReferenceCallout(
			explain.triggeredConcepts,
			1_700_000_000_000,
			'UTC',
		);
		expect(conceptsMd).toContain('Note Word, Sentence & Paragraph Counts (`prose.*`)');
		expect(conceptsMd).toContain('Unlinked Note Mentions (`mentions`)');
	});
});
