import type { App, CachedMetadata, TFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { BodyScanCache } from '../../src/adapters/body-scan-cache';
import { BodyScanIdbStore } from '../../src/adapters/body-scan-idb';
import { FrontmatterTypeTracker } from '../../src/adapters/frontmatter-type-tracker';
import { InlineHostResolver } from '../../src/adapters/inline-host-resolver';
import { NormalizedDocumentCache } from '../../src/adapters/normalized-document-cache';
import { scanNoteBody } from '../../src/core/scanner';
import {
	accumulateFrontmatterKeyTypesFromOccurrences,
	assessFrontmatterValueType,
	assessInlineStringType,
	buildVaultFrontmatterEvalOverlay,
	compileQuery,
	evaluateVault,
	getOrBuildFrozenLocations,
	getOrBuildFrozenProperties,
	initEngineConfig,
	joinInferredPropertyTypes,
	normalizeObsidianMetadata,
	parseFlatInlineArrayLiteral,
	type InlinePropertyInput,
	type NormalizedDocument,
} from '../../src/core/search';
import {
	buildQueryExplainCallouts,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import { oracleEvaluateVault } from '../helpers/oracle';
import { createMockApp } from '../support/mock-obsidian-app';

const REF_MS = Date.UTC(2026, 4, 20, 12, 0, 0);

function makeFile(path: string, mtime = 1_700_000_000_000): TFile {
	const slash = path.lastIndexOf('/');
	const name = slash === -1 ? path : path.slice(slash + 1);
	const dot = name.lastIndexOf('.');
	return {
		path,
		name,
		basename: dot === -1 ? name : name.slice(0, dot),
		extension: dot === -1 ? '' : name.slice(dot + 1),
		parent: { path: slash === -1 ? '' : path.slice(0, slash) },
		stat: { ctime: mtime, mtime, size: 100 },
	} as unknown as TFile;
}

describe('Chunk 1.5 — Three-Rung Property Type Assessment & Harmonized Coercion', () => {
	const emptyCfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!emptyCfgRes.ok) throw new Error('Expected valid empty config');
	const emptyConfig = emptyCfgRes.config;

	it('assesses Rung-3 frontmatter and standalone inline values with JSON_NUMBER_RE and day-precision ISO guards', () => {
		expect(assessFrontmatterValueType(4.8, 'UTC')).toBe('number');
		expect(assessFrontmatterValueType('4.8', 'UTC')).toBe('text');
		expect(assessFrontmatterValueType(true, 'UTC')).toBe('checkbox');
		expect(assessFrontmatterValueType('true', 'UTC')).toBe('text');
		expect(assessFrontmatterValueType('2026-05-12', 'UTC')).toBe('date');
		expect(assessFrontmatterValueType('2026-05-12T10:30:00Z', 'UTC')).toBe('datetime');
		expect(assessFrontmatterValueType('4000-12', 'UTC')).toBe('text');
		expect(assessFrontmatterValueType('1234-56-78', 'UTC')).toBe('text');
		expect(assessFrontmatterValueType([1, 2], 'UTC')).toBe('number');
		expect(assessFrontmatterValueType([1, 'two'], 'UTC')).toBe('multitext');
		expect(assessFrontmatterValueType([], 'UTC')).toBeUndefined();
		expect(assessFrontmatterValueType(null, 'UTC')).toBeUndefined();

		expect(assessInlineStringType('4.8', 'UTC')).toBe('number');
		expect(assessInlineStringType('-0.25', 'UTC')).toBe('number');
		expect(assessInlineStringType('007', 'UTC')).toBe('text');
		expect(assessInlineStringType('.5', 'UTC')).toBe('text');
		expect(assessInlineStringType('TRUE', 'UTC')).toBe('checkbox');
		expect(assessInlineStringType('2026-05-12..2026-05-20', 'UTC')).toBe('date');
		expect(assessInlineStringType('4000-12', 'UTC')).toBe('text');
		expect(assessInlineStringType('', 'UTC')).toBeUndefined();

		expect(joinInferredPropertyTypes('date', 'datetime')).toBe('datetime');
		expect(joinInferredPropertyTypes('number', 'text')).toBe('text');
		expect(joinInferredPropertyTypes('number', 'multitext')).toBe('multitext');
	});

	it('projects coerced JS scalars symmetrically onto note.properties and note.locations.properties', () => {
		const inlines: InlinePropertyInput[] = [
			{
				key: 'rating',
				value: '4.8',
				contexts: ['book'],
				tags: ['fav'],
				source: 'rhizome',
				position: null,
			},
			{
				key: 'done',
				value: 'true',
				contexts: [],
				tags: [],
				source: 'rhizome',
				position: null,
			},
			{
				key: 'code',
				value: '007',
				contexts: [],
				tags: [],
				source: 'rhizome',
				position: null,
			},
		];
		const doc = normalizeObsidianMetadata(
			makeFile('Notes/Item.md'),
			{ frontmatter: { quoted: '4.8', arr: [null, 'a', ''] } },
			emptyConfig,
			inlines,
		);
		const props = getOrBuildFrozenProperties(doc);
		const locs = getOrBuildFrozenLocations(doc).properties;

		expect(props['rating']).toBe(4.8);
		expect(props['done']).toBe(true);
		expect(props['code']).toBe('007');
		expect(props['quoted']).toBe('4.8');
		expect(props['arr']).toEqual([null, 'a', '']);
		expect(locs.find((l) => l.property === 'rating')?.value).toBe(4.8);
		expect(locs.find((l) => l.property === 'done')?.value).toBe(true);
		expect(locs.find((l) => l.property === 'code')?.value).toBe('007');
	});

	it('propagates Rung-2 frontmatter types order-independently in NormalizedDocumentCache and reverts on deletion', () => {
		const fileA = makeFile('Notes/A.md', 100);
		const fileB = makeFile('Notes/B.md', 100);
		const caches = new Map<string, CachedMetadata | null>([
			['Notes/A.md', { frontmatter: { code: 42, rating: 4.8 } }],
			['Notes/B.md', {}],
		]);
		const app = createMockApp({
			files: [fileA, fileB],
			markdownFiles: [fileA, fileB],
			fileCache: caches,
		}) as App;
		const bodyScan = new BodyScanCache(app, undefined, new BodyScanIdbStore('test-db', null));
		bodyScan.ingestFromText(
			fileB,
			'%%.code:: 007%%\n%%.rating:: TBD%%',
			caches.get('Notes/B.md'),
		);

		const cacheAB = new NormalizedDocumentCache(app, undefined, bodyScan);
		cacheAB.reconcile([fileB, fileA], emptyConfig, () => null);

		const cacheBA = new NormalizedDocumentCache(app, undefined, bodyScan);
		cacheBA.reconcile([fileA, fileB], emptyConfig, () => null);
		expect(cacheAB.digest()).toBe(cacheBA.digest());

		const docB1 = cacheAB.get('Notes/B.md')!;
		expect(getOrBuildFrozenProperties(docB1)['code']).toBe(7);
		expect(docB1.diagnostics.map((d) => d.propertyKey)).toEqual(['rating']);

		// Quote `code` in Note A -> Note B's inline `007` re-normalizes to `'007'`
		fileA.stat.mtime = 200;
		caches.set('Notes/A.md', { frontmatter: { code: '42', rating: 4.8 } });
		expect(cacheAB.reconcile([fileA, fileB], emptyConfig, () => null).changed).toBe(true);
		expect(getOrBuildFrozenProperties(cacheAB.get('Notes/B.md')!)['code']).toBe('007');

		// Delete Note A -> Note B reverts to standalone Rung 3 (`007` stays `'007'`, `TBD` clears invalid diagnostic)
		caches.delete('Notes/A.md');
		expect(cacheAB.reconcile([fileB], emptyConfig, () => null).changed).toBe(true);
		const docB3 = cacheAB.get('Notes/B.md')!;
		expect(getOrBuildFrozenProperties(docB3)['code']).toBe('007');
		expect(docB3.diagnostics).toEqual([]);
	});

	it('notifies open InlineHostResolver subscribers when another note changes frontmatter-propagated inline types', () => {
		const fileA = makeFile('Notes/Source.md', 100);
		const fileB = makeFile('Notes/Host.md', 100);
		const caches = new Map<string, CachedMetadata | null>([
			['Notes/Source.md', { frontmatter: { code: 42 } }],
			['Notes/Host.md', {}],
		]);
		const app = createMockApp({
			files: [fileA, fileB],
			markdownFiles: [fileA, fileB],
			fileCache: caches,
		}) as App;
		const bodyScan = new BodyScanCache(app, undefined, new BodyScanIdbStore('test-db', null));
		bodyScan.ingestFromText(fileB, '%%.code:: 007%%', caches.get('Notes/Host.md'));
		const docCache = new NormalizedDocumentCache(app, undefined, bodyScan);
		docCache.reconcile([fileA, fileB], emptyConfig, () => null);

		const resolver = new InlineHostResolver(app, undefined, undefined, docCache);
		const onChange = vi.fn();
		const unsub = resolver.subscribe('Notes/Host.md', { onChange });
		expect(resolver.resolveSync('Notes/Host.md').hostMatch?.properties['code']).toBe(7);

		fileA.stat.mtime = 200;
		caches.set('Notes/Source.md', { frontmatter: { code: '42' } });
		resolver.notifyMetadataChanged('Notes/Source.md');
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(resolver.resolveSync('Notes/Host.md').hostMatch?.properties['code']).toBe('007');
		unsub();
	});

	it('preserves Rung-1 strictness while evaluating unassigned mixed-type comparisons identically across Query,Oracle, and Liquid 4VL', async () => {
		const strictCfgRes = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: { strict_num: 'number' },
		});
		if (!strictCfgRes.ok) throw new Error('Expected valid config');
		const strictCfg = strictCfgRes.config;

		const badStrict = compileQuery('.strict_num == "4.3"', strictCfg, REF_MS);
		expect(badStrict.executable).toBe(false);
		expect(badStrict.diagnostics[0]?.code).toBe('ERROR_TYPE_MISMATCH');

		const badBoolOrder = compileQuery('.unassigned > true', strictCfg, REF_MS);
		expect(badBoolOrder.executable).toBe(false);
		expect(badBoolOrder.diagnostics[0]?.code).toBe('ERROR_INVALID_OPERATOR_FOR_TYPE');

		const mkDoc = (
			name: string,
			fm: Record<string, unknown>,
			inline?: InlinePropertyInput[],
		): NormalizedDocument =>
			normalizeObsidianMetadata(
				makeFile(`Notes/${name}.md`),
				{ frontmatter: fm },
				strictCfg,
				inline,
			);

		const docs = [
			mkDoc('High', { rating: 4.8, due: '2026-05-12', code: '007', age: 34 }),
			mkDoc('QuotedHigh', { rating: '4.6', due: '2026-05-25', code: 7 }),
			mkDoc('InlineHigh', {}, [
				{
					key: 'rating',
					value: '4.9',
					contexts: [],
					tags: [],
					source: 'rhizome',
					position: null,
				},
			]),
			mkDoc('Low', { rating: 3.9, due: '2026-06-01' }),
			mkDoc('Outlier', { rating: 'TBD', due: 'TBD' }),
			mkDoc('Absent', { other: 'x' }),
		];

		const checkParity = async (
			queryExpr: string,
			expectedMatches: string[],
			expectedRejects?: string[],
		) => {
			const compiled = compileQuery(queryExpr, strictCfg, REF_MS);
			expect(compiled.executable, JSON.stringify(compiled.diagnostics)).toBe(true);
			const evalRep = evaluateVault(docs, compiled.prepared!);
			const oracleRep = oracleEvaluateVault(docs, compiled.prepared!);
			expect(evalRep.matches.map((d) => d.file.basename)).toEqual(expectedMatches);
			expect(oracleRep.matches.map((d) => d.file.basename)).toEqual(expectedMatches);
			expect(evalRep.propertyDiagnostics).toEqual(oracleRep.propertyDiagnostics);

			if (expectedRejects) {
				const matches = docs.map((d) => projectVaultQueryMatch(d));
				const tpl = [
					'{%- query all -%}{%- endquery -%}',
					`W:{{ query.all | where: (${queryExpr}) | map: file.basename | join: "," }}|R:{{ query.all | reject: (${queryExpr}) | map: file.basename | join: "," }}`,
				].join('\n');
				const rendered = await renderRhizomeTemplate(tpl, {
					runQueries: async () => ({ all: matches }),
					runtimeContext: {
						resolvedConfig: strictCfg,
						referenceTimeMs: REF_MS,
						timeZone: 'UTC',
					},
				});
				expect(rendered.ok && rendered.markdown.trim()).toBe(
					`W:${expectedMatches.join(',')}|R:${expectedRejects.join(',')}`,
				);
			}
		};

		await checkParity(
			'.rating > 4.3',
			['High', 'QuotedHigh', 'InlineHigh'],
			['Low', 'Outlier', 'Absent'],
		);
		await checkParity(
			'.rating != 4.3',
			['High', 'QuotedHigh', 'InlineHigh', 'Low'],
			['Outlier', 'Absent'],
		);
		await checkParity(
			'.code == 7',
			['QuotedHigh'],
			['High', 'InlineHigh', 'Low', 'Outlier', 'Absent'],
		);
		await checkParity(
			'.code == "007"',
			['High'],
			['QuotedHigh', 'InlineHigh', 'Low', 'Outlier', 'Absent'],
		);
		await checkParity('.age == "34"', ['High']);
		await checkParity('.age contains "3"', ['High']);
		await checkParity('.age matches /^34$/', ['High']);
		await checkParity('.due <= @today', ['High']);
		await checkParity('.due in 2026', ['High', 'QuotedHigh', 'Low']);
		await checkParity('.due == 2026', []);
		await checkParity(
			'.neverDefined > 10',
			[],
			['High', 'QuotedHigh', 'InlineHigh', 'Low', 'Outlier', 'Absent'],
		);

		// Inline/if scalar 4VL check: `"TBD" != 4.3` is INVALID -> falsey in `{% if %}`
		const outlierMatch = projectVaultQueryMatch(docs[4]!);
		const ifRes = await renderRhizomeTemplate(
			'{% if this.properties.rating != 4.3 %}YES{% else %}NO{% endif %}',
			{
				runQueries: async () => ({}),
				resolveHost: () => outlierMatch,
				runtimeContext: {
					sourcePath: 'Notes/Outlier.md',
					resolvedConfig: strictCfg,
					referenceTimeMs: REF_MS,
					timeZone: 'UTC',
				},
			},
		);
		expect(ifRes.ok && ifRes.markdown).toBe('NO');

		// Explain Plan callout surfaces query-scoped coercion warning on `"TBD"`
		const dummySpan = {
			startLine: 1,
			startColumn: 1,
			startOffset: 0,
			endLine: 1,
			endColumn: 10,
			endOffset: 9,
		};
		const explain = buildQueryExplainCallouts({
			queries: [
				{
					name: 'q',
					query: '.rating > 4.3',
					cutoff: 500,
					explicitCutoff: false,
					headerSpan: dummySpan,
					bodySpan: dummySpan,
					fullSpan: dummySpan,
				},
			],
			resolvedConfig: strictCfg,
			referenceTimeMs: REF_MS,
			isNewNoteMode: false,
			metricsByName: new Map([
				[
					'q',
					{
						matchedCount: 3,
						sampledCount: 3,
						baseStrideCount: 3,
						referentialTopUpCount: 0,
						effectiveCutoff: 500,
						downsampled: false,
						cutoffBound: false,
						exceedsProductionCutoff: false,
					},
				],
			]),
			coercionDocuments: docs,
		});
		expect(explain.callouts[0]).toContain('1 unusable property value');
		expect(explain.callouts[0]).toContain('**Unusable Property Values**');
		expect(explain.callouts[0]).toContain('TBD');

		// Standalone eval overlay preserves original pre-projection text ('4.80') when frontmatter widens to text
		const fmTextDoc = mkDoc('FmText', { ver: 'alpha' });
		const inlineVerDoc = mkDoc('InlineVer', {}, [
			{
				key: 'ver',
				value: '4.80',
				contexts: [],
				tags: [],
				source: 'rhizome',
				position: null,
			},
		]);
		const verCompiled = compileQuery('.ver == "4.80"', strictCfg, REF_MS);
		expect(
			evaluateVault([fmTextDoc, inlineVerDoc], verCompiled.prepared!).matches.map(
				(d) => d.file.basename,
			),
		).toEqual(['InlineVer']);

		// Multi-target this coercion diagnostic attributes expectedType to the failing target operand
		const hostMixed = mkDoc('HostMixed', { thresholds: ['', 4.3] });
		const dynCompiled = compileQuery(
			'.rating == this.properties.thresholds',
			strictCfg,
			REF_MS,
			hostMixed,
		);
		const dynRep = evaluateVault([docs[4]!], dynCompiled.prepared!);
		expect(dynRep.propertyDiagnostics[0]?.expectedType).toBe('number');
	});

	it('short-circuits buildVaultFrontmatterEvalOverlay with null when no inline re-coercion is needed and re-coerces mixed vaults', () => {
		const strictCfgRes = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: { strict_num: 'number' },
		});
		if (!strictCfgRes.ok) throw new Error('Expected valid config');
		const strictCfg = strictCfgRes.config;

		const fmDocA = normalizeObsidianMetadata(
			makeFile('Notes/FmA.md'),
			{ frontmatter: { score: 10, due: '2026-05-12', strict_num: 5 } },
			strictCfg,
		);
		const fmDocB = normalizeObsidianMetadata(
			makeFile('Notes/FmB.md'),
			{ frontmatter: { score: 20, nullOnly: null } },
			strictCfg,
		);

		// 1. Pure-frontmatter docs -> null
		expect(buildVaultFrontmatterEvalOverlay([fmDocA, fmDocB], strictCfg)).toBeNull();

		// 2. Only Rung-1 explicitly typed inline occurrences -> null
		const rung1InlineDoc = normalizeObsidianMetadata(
			makeFile('Notes/Rung1Inline.md'),
			{ frontmatter: {} },
			strictCfg,
			[
				{
					key: 'strict_num',
					value: '42',
					contexts: [],
					tags: [],
					source: 'rhizome',
					position: null,
				},
			],
		);
		expect(buildVaultFrontmatterEvalOverlay([fmDocA, rung1InlineDoc], strictCfg)).toBeNull();

		// 3. Disjoint / all-null frontmatter keys -> null (and accumulate returns false)
		const disjointInlineDoc = normalizeObsidianMetadata(
			makeFile('Notes/DisjointInline.md'),
			{ frontmatter: {} },
			strictCfg,
			[
				{
					key: 'owner',
					value: 'team-1',
					contexts: [],
					tags: [],
					source: 'dataview',
					position: null,
				},
				{
					key: 'nullOnly',
					value: 'still-text',
					contexts: [],
					tags: [],
					source: 'dataview',
					position: null,
				},
			],
		);
		expect(
			buildVaultFrontmatterEvalOverlay([fmDocA, fmDocB, disjointInlineDoc], strictCfg),
		).toBeNull();

		const targetMap = Object.create(null) as Record<string, string>;
		expect(
			accumulateFrontmatterKeyTypesFromOccurrences(
				fmDocA.propertyOccurrences,
				targetMap as never,
				strictCfg.propertyTypes,
				new Set(['owner']),
			),
		).toBe(false);
		expect(
			accumulateFrontmatterKeyTypesFromOccurrences(
				fmDocA.propertyOccurrences,
				targetMap as never,
				strictCfg.propertyTypes,
				new Set(['score']),
			),
		).toBe(true);
		expect(targetMap['score']).toBe('number');

		// 4. Already-propagated inline docs (as produced by NormalizedDocumentCache) -> null
		const propagatedInlineDoc = normalizeObsidianMetadata(
			makeFile('Notes/Propagated.md'),
			{ frontmatter: {} },
			strictCfg,
			[
				{
					key: 'score',
					value: '007',
					contexts: [],
					tags: [],
					source: 'rhizome',
					position: null,
				},
			],
			undefined,
			undefined,
			{ score: 'number', due: 'date' },
		);
		expect(
			buildVaultFrontmatterEvalOverlay([fmDocA, propagatedInlineDoc], strictCfg),
		).toBeNull();

		// 5. Standalone mixed vault re-coerces scalar + array inline occurrences and preserves/updates diagnostics
		const standaloneMixedInlineDoc = normalizeObsidianMetadata(
			makeFile('Notes/StandaloneMixed.md'),
			{ frontmatter: {} },
			strictCfg,
			[
				{
					key: 'score',
					value: ['007', 'TBD'],
					contexts: [],
					tags: [],
					source: 'rhizome',
					position: null,
				},
				{
					key: 'due',
					value: '2026-05-20..2026-05-10',
					contexts: [],
					tags: [],
					source: 'rhizome',
					position: null,
				},
				{
					key: 'strict_num',
					value: 'bad-rung1',
					contexts: [],
					tags: [],
					source: 'rhizome',
					position: null,
				},
			],
		);
		const overlay = buildVaultFrontmatterEvalOverlay(
			[fmDocA, standaloneMixedInlineDoc],
			strictCfg,
		);
		expect(overlay).not.toBeNull();
		expect(overlay!.size).toBe(1);
		expect(overlay!.has(fmDocA)).toBe(false);

		const recoerced = overlay!.get(standaloneMixedInlineDoc)!;
		expect(recoerced.propertyOccurrences[0]?.propertyType).toBe('number');
		expect(recoerced.propertyOccurrences[0]?.rawValue).toEqual([7, 'TBD']);
		expect(recoerced.diagnostics.map((d) => [d.propertyKey, d.code, d.valueIndex])).toEqual([
			['score', 'DOC_INVALID_PROPERTY_VALUE', 1],
			['due', 'DOC_REVERSED_DATE_RANGE', 0],
			['strict_num', 'DOC_INVALID_PROPERTY_VALUE', 0],
		]);
		const directlyNormalized = normalizeObsidianMetadata(
			makeFile('Notes/StandaloneMixed.md'),
			{ frontmatter: {} },
			strictCfg,
			[
				{
					key: 'score',
					value: ['007', 'TBD'],
					contexts: [],
					tags: [],
					source: 'rhizome',
					position: null,
				},
				{
					key: 'due',
					value: '2026-05-20..2026-05-10',
					contexts: [],
					tags: [],
					source: 'rhizome',
					position: null,
				},
				{
					key: 'strict_num',
					value: 'bad-rung1',
					contexts: [],
					tags: [],
					source: 'rhizome',
					position: null,
				},
			],
			undefined,
			undefined,
			{ score: 'number', due: 'date' },
		);
		expect(recoerced.diagnostics).toEqual(directlyNormalized.diagnostics);
	});

	it('parses flat inline [...] scalar arrays on Rhizome carriers, preserves quoted vs unquoted scalar types under Rung-2 multitext, and wraps Rung-1 multitext scalars', () => {
		expect(parseFlatInlineArrayLiteral('[]')).toEqual([]);
		expect(parseFlatInlineArrayLiteral('[ 1 , 2 ]')).toEqual([1, 2]);
		expect(parseFlatInlineArrayLiteral('[ 1 , 2 , ]')).toBeNull();
		expect(
			parseFlatInlineArrayLiteral(
				'["42", 42, \'true\', true, false, null, Null, NULL, "", 2026-03-01..2026-03-10]',
			),
		).toEqual(['42', 42, 'true', true, false, null, null, null, '', '2026-03-01..2026-03-10']);

		// Non-matching bracketed prose falls back to null (kept as scalar text)
		for (const nonArray of [
			'[[Ada Lovelace]]',
			'[label](https://example.com)',
			'[a] and [b]',
			'["a"] and ["b"]',
			'[007]',
			'[Smith 2024]',
			'[{a: 1}]',
			'[[1, 2]]',
			'[, 1]',
			'[1, , 2]',
			'["unclosed]',
		]) {
			expect(parseFlatInlineArrayLiteral(nonArray), nonArray).toBeNull();
		}
		expect(parseFlatInlineArrayLiteral('[1, 2]', true)).toBeNull();

		// Legacy Dataview `[items:: [1, 2]]` / `(items:: [1, 2])` stays scalar text
		const dvScan = scanNoteBody('Legacy (dv_arr:: [1, 2]) and %%.rz_arr:: ["42", 42]%%');
		const dvDoc = normalizeObsidianMetadata(
			makeFile('Notes/DvVsRhizome.md'),
			{},
			emptyConfig,
			dvScan.inlineProperties,
		);
		expect(getOrBuildFrozenProperties(dvDoc)['dv_arr']).toBe('[1, 2]');
		expect(getOrBuildFrozenProperties(dvDoc)['rz_arr']).toEqual(['42', 42]);
		expect(
			dvDoc.propertyOccurrences
				.find((o) => o.key === 'rz_arr')
				?.typedValues.map((tv) => tv.kind),
		).toEqual(['text', 'number']);

		// FrontmatterTypeTracker does NOT falsely report quoted string arrays ["42", "99"] as stale
		const tracker = new FrontmatterTypeTracker();
		const quotedNumArrScan = scanNoteBody('%%.codes:: ["42", "99"]%%');
		const quotedNumArrDoc = normalizeObsidianMetadata(
			makeFile('Notes/QuotedCodes.md'),
			{},
			emptyConfig,
			quotedNumArrScan.inlineProperties,
		);
		expect(quotedNumArrDoc.propertyOccurrences[0]?.propertyType).toBe('multitext');
		expect(tracker.hasStalePropagatedInlineTypes(quotedNumArrDoc, emptyConfig)).toBe(false);

		// Rung-2 multitext widening preserves per-element scalar types on inline scalars and [...] arrays
		const fmListDoc = normalizeObsidianMetadata(
			makeFile('Notes/FmList.md'),
			{ frontmatter: { mixed: ['alpha', 'beta'] } },
			emptyConfig,
		);
		const inlineUnderMultitextScan = scanNoteBody(
			'%%.mixed:: 42%%\n%%.mixed_arr:: [7, "007", 2026-05-01]%%',
		);
		const standaloneInlineDoc = normalizeObsidianMetadata(
			makeFile('Notes/InlineScalar.md'),
			{},
			emptyConfig,
			inlineUnderMultitextScan.inlineProperties,
		);
		const cachedInlineDoc = normalizeObsidianMetadata(
			makeFile('Notes/InlineScalar.md'),
			{},
			emptyConfig,
			inlineUnderMultitextScan.inlineProperties,
			undefined,
			undefined,
			{ mixed: 'multitext', mixed_arr: 'multitext' },
		);
		expect(cachedInlineDoc.propertyOccurrences[0]?.propertyType).toBe('multitext');
		expect(cachedInlineDoc.propertyOccurrences[0]?.rawValue).toBe(42);
		expect(cachedInlineDoc.propertyOccurrences[0]?.typedValues).toEqual([
			{ kind: 'number', value: 42, raw: '42' },
		]);
		expect(cachedInlineDoc.propertyOccurrences[1]?.rawValue).toEqual([7, '007', '2026-05-01']);

		const overlay = buildVaultFrontmatterEvalOverlay(
			[fmListDoc, standaloneInlineDoc],
			emptyConfig,
		);
		expect(overlay?.get(standaloneInlineDoc)?.propertyOccurrences[0]?.rawValue).toBe(42);
		expect(overlay?.get(standaloneInlineDoc)?.propertyOccurrences[0]?.propertyType).toBe(
			'multitext',
		);

		// Overlay re-coerces local datetime / local text inline [...] arrays identically to NormalizedDocumentCache when widened to multitext
		const localDatetimeArrScan = scanNoteBody('%%.mixed:: [2026-05-01]%%');
		const localDatetimeArrDoc = normalizeObsidianMetadata(
			makeFile('Notes/LocalDatetimeArr.md'),
			{ frontmatter: { mixed: '2026-05-01T10:00:00Z' } },
			emptyConfig,
			localDatetimeArrScan.inlineProperties,
		);
		const localTextArrScan = scanNoteBody('%%.mixed:: [42, "notes"]%%');
		const localTextArrDoc = normalizeObsidianMetadata(
			makeFile('Notes/LocalTextArr.md'),
			{ frontmatter: { mixed: 'hello' } },
			emptyConfig,
			localTextArrScan.inlineProperties,
		);
		const widenedOverlay = buildVaultFrontmatterEvalOverlay(
			[fmListDoc, localDatetimeArrDoc, localTextArrDoc],
			emptyConfig,
		);
		expect(
			widenedOverlay?.get(localDatetimeArrDoc)?.propertyOccurrences[1]?.typedValues[0]?.kind,
		).toBe('date');
		expect(widenedOverlay?.get(localTextArrDoc)?.propertyOccurrences[1]?.rawValue).toEqual([
			42,
			'notes',
		]);

		// Rung-1 explicit types.json "multitext" (List) wraps non-null scalar occurrences in [val]
		const rung1ListCfgRes = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: { authors: 'multitext' },
		});
		expect(rung1ListCfgRes.ok).toBe(true);
		if (!rung1ListCfgRes.ok) return;
		const rung1Doc = normalizeObsidianMetadata(
			makeFile('Notes/Rung1List.md'),
			{ frontmatter: { authors: null } },
			rung1ListCfgRes.config,
			[{ key: 'authors', value: 'Ada Lovelace', source: 'rhizome', line: 3 }],
		);
		expect(rung1Doc.propertyOccurrences.map((o) => o.rawValue)).toEqual([
			null,
			['Ada Lovelace'],
		]);
		expect(getOrBuildFrozenProperties(rung1Doc)['authors']).toEqual(['Ada Lovelace']);
	});
});
