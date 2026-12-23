import { describe, expect, it } from 'vitest';
import { scanRhizomeCodeblockExportsAndImports } from '../../../src/core/scanner';
import {
	EXPLAIN_CONCEPT_ORDER,
	initEngineConfig,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	type ResolvedEngineConfig,
} from '../../../src/core/search';
import {
	analyzeInlineRhizomeSpan,
	buildConceptsReferenceCallout,
	buildQueryExplainCallouts,
	buildTemplateExplainPlanCallout,
	evaluateInlineRhizomeExpression,
	HOST_QUERY_KEY,
	parsedTemplateReferencesTreeOrder,
	parseRhizomeTemplatePass1,
	projectVaultQueryMatch,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
} from '../../../src/core/templates';

const REF_TIME_MS = Date.UTC(2026, 11, 22, 12, 0, 0);
const FORBIDDEN_JARGON_RE =
	/4VL|2VL|Open-World|Closed-World|\bVACUOUS\b|\bINVALID\b|TreeOrderPort|VaultTreeOrderIndex|ProjectedFileInfo/;

function makeConfig(): ResolvedEngineConfig {
	const res = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!res.ok) throw new Error('Failed test config');
	return res.config;
}

const CFG = makeConfig();

function makeDoc(path: string, frontmatter: Record<string, unknown> = {}): NormalizedDocument {
	const slash = path.lastIndexOf('/');
	const name = slash === -1 ? path : path.slice(slash + 1);
	const basename = name.replace(/\.md$/i, '');
	const parentPath = slash === -1 ? '' : path.slice(0, slash);
	return normalizeObsidianMetadata(
		{
			path,
			name,
			basename,
			extension: 'md',
			parent: { path: parentPath },
			stat: { ctime: REF_TIME_MS, mtime: REF_TIME_MS, size: 64 },
		},
		{ frontmatter },
		CFG,
	);
}

describe('file.nnOrder in Template Engine & Explain (@core/templates)', () => {
	const docAct2 = makeDoc('Book/Act 2/Finale.md', { tags: ['scene'] });
	const docAct1A = makeDoc('Book/Act 1/Setup.md', { tags: ['scene'] });
	const docAct1B = makeDoc('Book/Act 1/Midpoint.md', { tags: ['scene'] });
	const unindexedDoc = makeDoc('Archive/Cut.md', { tags: ['scene'] });

	const ranks = new Map<string, number>([
		[docAct1A.file.path, 1],
		[docAct1B.file.path, 2],
		[docAct2.file.path, 3],
	]);
	const resolveRank = (p: string): number | null => ranks.get(p) ?? null;

	it('projects 9-field ProjectedFileInfo onto VaultQueryMatch.file without mutating 8-field NormalizedDocument.file', () => {
		const projected = projectVaultQueryMatch(docAct1B, [], 2);
		expect(projected.file.nnOrder).toBe(2);
		expect(Object.keys(projected.file)).toContain('nnOrder');
		expect('nnOrder' in docAct1B.file).toBe(false);

		const projectedNull = projectVaultQueryMatch(unindexedDoc, [], null);
		expect(projectedNull.file.nnOrder).toBeNull();
	});

	it('supports | sort: file.nnOrder (asc/desc, NULLS LAST), | pick, | where, and | reject with 4VL null parity', async () => {
		const matches = [
			projectVaultQueryMatch(docAct2, [], 3),
			projectVaultQueryMatch(unindexedDoc, [], null),
			projectVaultQueryMatch(docAct1A, [], 1),
			projectVaultQueryMatch(docAct1B, [], 2),
		];
		const payload = { scenes: matches };

		const ascSrc =
			'{{ query.scenes | sort: file.nnOrder | pick: file.basename, file.nnOrder | json }}';
		const ascRes = await renderParsedRhizomeTemplate(
			ascSrc,
			parseRhizomeTemplatePass1(ascSrc),
			payload,
			{ referenceTimeMs: REF_TIME_MS, timeZone: 'UTC', resolvedConfig: CFG },
		);
		expect(ascRes.ok).toBe(true);
		expect(JSON.parse(ascRes.markdown)).toEqual([
			{ basename: 'Setup', nnOrder: 1 },
			{ basename: 'Midpoint', nnOrder: 2 },
			{ basename: 'Finale', nnOrder: 3 },
			{ basename: 'Cut', nnOrder: null },
		]);

		const descSrc = '{{ query.scenes | sort: file.nnOrder desc | pick: file.basename | json }}';
		const descRes = await renderParsedRhizomeTemplate(
			descSrc,
			parseRhizomeTemplatePass1(descSrc),
			payload,
			{ referenceTimeMs: REF_TIME_MS, timeZone: 'UTC', resolvedConfig: CFG },
		);
		expect(descRes.ok).toBe(true);
		expect(JSON.parse(descRes.markdown)).toEqual([
			{ basename: 'Finale' },
			{ basename: 'Midpoint' },
			{ basename: 'Setup' },
			{ basename: 'Cut' },
		]);

		// 4VL parity: null nnOrder is VACUOUS -> skipped by `where`, retained by `reject`
		const filterSrc = [
			'where:{{ query.scenes | where: (file.nnOrder < 3) | pick: file.basename | json }}',
			'reject:{{ query.scenes | reject: (file.nnOrder < 3) | pick: file.basename | json }}',
			'missing:{{ query.scenes | where: (file.nnOrder is missing) | pick: file.basename | json }}',
			'present:{{ query.scenes | where: (file.nnOrder is present) | pick: file.basename | json }}',
		].join('\n');
		const filterRes = await renderParsedRhizomeTemplate(
			filterSrc,
			parseRhizomeTemplatePass1(filterSrc),
			payload,
			{ referenceTimeMs: REF_TIME_MS, timeZone: 'UTC', resolvedConfig: CFG },
		);
		expect(filterRes.ok).toBe(true);
		const lines = filterRes.markdown.trim().split('\n');
		expect(JSON.parse(lines[0]!.slice('where:'.length))).toEqual([
			{ basename: 'Setup' },
			{ basename: 'Midpoint' },
		]);
		expect(JSON.parse(lines[1]!.slice('reject:'.length))).toEqual([
			{ basename: 'Finale' },
			{ basename: 'Cut' },
		]);
		expect(JSON.parse(lines[2]!.slice('missing:'.length))).toEqual([{ basename: 'Cut' }]);
		expect(JSON.parse(lines[3]!.slice('present:'.length))).toEqual([
			{ basename: 'Finale' },
			{ basename: 'Setup' },
			{ basename: 'Midpoint' },
		]);
	});

	it('resolves this.file.nnOrder across inline ◊, | content, existing {% target %}, @active, and null for unstaged newNote / @created', async () => {
		// Inline expression on indexed note
		const inlineRes = evaluateInlineRhizomeExpression(
			'this.file.nnOrder',
			projectVaultQueryMatch(docAct1B, [], 2),
			{ referenceTimeMs: REF_TIME_MS, timeZone: 'UTC', resolvedConfig: CFG },
		);
		expect(inlineRes.ok).toBe(true);
		if (inlineRes.ok) expect(inlineRes.markdown).toBe('2');

		// | content transclusion evaluates embedded `◊ this.file.nnOrder` against each source note's rank
		const contentSrc = '{{ query.scenes | sort: file.nnOrder | content }}';
		const contentRes = await renderParsedRhizomeTemplate(
			contentSrc,
			parseRhizomeTemplatePass1(contentSrc),
			{
				scenes: [
					projectVaultQueryMatch(docAct2, [], 3),
					projectVaultQueryMatch(docAct1A, [], 1),
				],
			},
			{
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				resolveTreeOrderRank: resolveRank,
				contentPort: {
					readNoteContent: (p) =>
						p === docAct1A.file.path
							? 'Scene #`◊ this.file.nnOrder`: Setup'
							: p === docAct2.file.path
								? 'Scene #`◊ this.file.nnOrder`: Finale'
								: null,
					resolveNoteHostMatch: (p) => {
						const d = [docAct1A, docAct2].find((x) => x.file.path === p);
						return d ? projectVaultQueryMatch(d, [], resolveRank(p)) : null;
					},
					resolveMarkdownLink: () => null,
				},
			},
		);
		expect(contentRes.ok).toBe(true);
		expect(contentRes.markdown).toContain('Scene #1: Setup');
		expect(contentRes.markdown).toContain('Scene #3: Finale');
		expect(contentRes.markdown.indexOf('Scene #1')).toBeLessThan(
			contentRes.markdown.indexOf('Scene #3'),
		);

		// Unstaged newNote preview -> this.file.nnOrder is null, while @active gets rank & @created gets null
		const newNoteSrc =
			'{% target "Drafts/BrandNew.md" %}this={{ this.file.nnOrder | json }} active={{ @active.file.nnOrder | json }} created={{ @created[0].file.nnOrder | json }}';
		const newNoteRes = await renderRhizomeTemplate(newNoteSrc, {
			runQueries: async () => ({ [HOST_QUERY_KEY]: [] }),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				activeNote: docAct2,
				createdNotes: [makeDoc('Drafts/EarlierCreated.md')],
				resolveTreeOrderRank: resolveRank,
			},
		});
		expect(newNoteRes.ok).toBe(true);
		expect(newNoteRes.markdown.trim()).toBe('this=null active=3 created=null');

		// Existing note {% target ..., mode: "append" %} -> this.file.nnOrder resolves existing note's live rank
		const appendSrc =
			'{% target "Book/Act 1/Midpoint.md", mode: "append" %}existing={{ this.file.nnOrder | json }}';
		const appendRes = await renderRhizomeTemplate(appendSrc, {
			runQueries: async () => ({ [HOST_QUERY_KEY]: [] }),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				resolveTargetDocument: (p) => (p === docAct1B.file.path ? docAct1B : null),
				resolveTreeOrderRank: resolveRank,
			},
		});
		expect(appendRes.ok).toBe(true);
		expect(appendRes.markdown.trim()).toBe('existing=2');
	});

	it('rejects file.order (including quoted file."order") while allowing bracketed @import.metrics["q1"].file.order', () => {
		for (const bad of [
			'{{ this.file.order }}',
			'{{ this.file."order" }}',
			"{{ this.file['order'] }}",
		]) {
			const p1 = parseRhizomeTemplatePass1(bad);
			expect(
				p1.env.diagnostics.some((d) => d.severity === 'error'),
				`Expected error for: ${bad}`,
			).toBe(true);
			expect(p1.env.diagnostics[0]?.hint).toContain('file.nnOrder');
		}

		const validImport = parseRhizomeTemplatePass1('{{ @import.metrics["q1"].file.order }}');
		expect(validImport.env.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);

		const inlineAnalysis = analyzeInlineRhizomeSpan('◊ this.file.order');
		expect(inlineAnalysis.diagnostics.some((d) => d.severity === 'error')).toBe(true);
		expect(inlineAnalysis.diagnostics[0]?.hint).toContain('file.nnOrder');
	});

	it('detects tree-order usage across quoted file."nnOrder", whole-match | json / | table, and multiline {% rhizome %} continuations', () => {
		for (const tpl of [
			'{{ this.file."nnOrder" }}',
			'{{ query.scenes | json }}',
			'{{ query.scenes | table }}',
		]) {
			const p = parseRhizomeTemplatePass1(tpl);
			expect(parsedTemplateReferencesTreeOrder(tpl, p), `Expected true for: ${tpl}`).toBe(
				true,
			);
		}

		const multilineScript = [
			'{% query q %} #scene {% endquery %}',
			'{% rhizome',
			'  assign (query.q',
			'    | sort: file.nnOrder',
			'    | first) as firstScene',
			'  export firstScene.file.basename as leader',
			'%}',
		].join('\n');
		expect(scanRhizomeCodeblockExportsAndImports(multilineScript, 1).usesTreeOrder).toBe(true);
		expect(
			scanRhizomeCodeblockExportsAndImports(
				'{% query q %} file."nnOrder" == 1 {% endquery %}\n{% export query.q.length as n %}',
				1,
			).usesTreeOrder,
		).toBe(true);
	});

	it('renders How Notes Match, inactive Things to Check notices, and Custom Note Order Concepts Reference card with zero jargon', async () => {
		const sampleSrc = [
			'{% query scenes %} #scene and file.nnOrder <= 5 {% endquery %}',
			'{{ query.scenes | sort: file.nnOrder | pick: file.basename, file.nnOrder | table }}',
		].join('\n');
		const parsed = parseRhizomeTemplatePass1(sampleSrc);
		const renderRes = await renderParsedRhizomeTemplate(
			sampleSrc,
			parsed,
			{ scenes: [] },
			{
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				isTreeOrderActive: false,
			},
		);

		const qExplain = buildQueryExplainCallouts({
			queries: parsed.env.queries,
			resolvedConfig: CFG,
			referenceTimeMs: REF_TIME_MS,
			isNewNoteMode: false,
			metricsByName: new Map([
				[
					'scenes',
					{
						matchedCount: 0,
						sampledCount: 0,
						downsampled: false,
						cutoffBound: false,
						exceedsProductionCutoff: false,
						effectiveCutoff: 500,
						baseStrideCount: 0,
						referentialTopUpCount: 0,
					},
				],
			]),
			isTreeOrderActive: false,
		});
		expect(qExplain.triggeredConcepts.has('tree-order')).toBe(true);
		const qCallout = qExplain.callouts[0]!;
		expect(qCallout).toContain('custom note order from Notebook Navigator');
		expect(qCallout).toContain('Custom Note Order Inactive (`file.nnOrder`)');
		expect(qCallout).toContain(
			'Enable **Notebook Navigator** in **Settings → Community plugins**',
		);
		expect(qCallout).not.toMatch(FORBIDDEN_JARGON_RE);

		const tplExplain = buildTemplateExplainPlanCallout({
			source: sampleSrc,
			parsed,
			renderResult: renderRes,
			runtimeContext: {
				referenceTimeMs: REF_TIME_MS,
				timeZone: 'UTC',
				resolvedConfig: CFG,
				isTreeOrderActive: false,
			},
			metricsByName: new Map(),
			waveByQueryName: qExplain.waveByQueryName,
			lazyQueryNames: qExplain.lazyQueryNames,
		});
		expect(tplExplain.triggeredConcepts.has('tree-order')).toBe(true);
		expect(tplExplain.calloutMarkdown).toContain('Custom Note Order Inactive (`file.nnOrder`)');
		expect(tplExplain.calloutMarkdown).not.toMatch(FORBIDDEN_JARGON_RE);

		expect(EXPLAIN_CONCEPT_ORDER).toContain('tree-order');
		const conceptsMd = buildConceptsReferenceCallout(
			new Set(['tree-order']),
			REF_TIME_MS,
			'UTC',
		);
		expect(conceptsMd).toContain('> > [!info]- Custom Note Order (`file.nnOrder`)');
		expect(conceptsMd).not.toMatch(FORBIDDEN_JARGON_RE);

		// RHS `this.file.nnOrder` on active host resolves concrete rank and triggers 'tree-order'
		const rhsParsed = parseRhizomeTemplatePass1(
			'{% query eqHost %} .chapter == this.file.nnOrder {% endquery %}',
		);
		const rhsExplain = buildQueryExplainCallouts({
			queries: rhsParsed.env.queries,
			resolvedConfig: CFG,
			referenceTimeMs: REF_TIME_MS,
			isNewNoteMode: false,
			hostDoc: docAct1B,
			metricsByName: new Map(),
			isTreeOrderActive: true,
			getTreeOrderRank: resolveRank,
		});
		expect(rhsExplain.triggeredConcepts.has('tree-order')).toBe(true);
		expect(rhsExplain.callouts[0]).toContain('`2` (from `this.file.nnOrder`)');
		expect(rhsExplain.callouts[0]).not.toContain('missing or empty on `this`');
	});
});
