import type { App, CachedMetadata, TFile } from 'obsidian';
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { BodyScanCache } from '../../src/adapters/body-scan-cache';
import { BodyScanIdbStore } from '../../src/adapters/body-scan-idb';
import { NormalizedDocumentCache } from '../../src/adapters/normalized-document-cache';
import {
	compileQuery,
	evaluateVault,
	initEngineConfig,
	joinInferredPropertyTypes,
	normalizeObsidianMetadata,
	type InlinePropertyInput,
	type NormalizedDocument,
	type ObsidianPropertyType,
} from '../../src/core/search';
import { projectVaultQueryMatch, renderRhizomeTemplate } from '../../src/core/templates';
import { oracleEvaluateVault } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';
import { createMockApp } from '../support/mock-obsidian-app';

const REF_MS = Date.UTC(2026, 4, 20, 12, 0, 0);
const PROP_TYPES: ReadonlyArray<ObsidianPropertyType | undefined> = [
	undefined,
	'text',
	'multitext',
	'number',
	'checkbox',
	'date',
	'datetime',
];

function makeFile(path: string, mtime: number): TFile {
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

describe('Chunk 1.5 — Property Type Assessment fast-check Invariants', () => {
	const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!cfgRes.ok) throw new Error('Expected valid empty config');
	const emptyConfig = cfgRes.config;

	it('joinInferredPropertyTypes forms a commutative, associative, idempotent semilattice with undefined identity', async () => {
		const typeArb = fc.constantFrom(...PROP_TYPES);
		await assertProperty(
			'search/property-assessment__semilattice-laws',
			fc.property(typeArb, typeArb, typeArb, (a, b, c) => {
				expect(joinInferredPropertyTypes(undefined, a)).toBe(a);
				expect(joinInferredPropertyTypes(a, undefined)).toBe(a);
				expect(joinInferredPropertyTypes(a, a)).toBe(a);
				expect(joinInferredPropertyTypes(a, b)).toBe(joinInferredPropertyTypes(b, a));
				expect(joinInferredPropertyTypes(joinInferredPropertyTypes(a, b), c)).toBe(
					joinInferredPropertyTypes(a, joinInferredPropertyTypes(b, c)),
				);
			}),
			{ numRuns: 250 },
		);
	});

	it('NormalizedDocumentCache.digest() is order-independent across permutations and incremental frontmatter mutations', async () => {
		const fmValArb = fc.oneof(
			fc.constant(undefined),
			fc.constant(null),
			fc.constant(''),
			fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true }),
			fc.boolean(),
			fc.constantFrom('4.8', '007', 'TBD', '2026-05-12', '2026-05-12T10:30:00Z', '4000-12'),
			fc.array(fc.oneof(fc.integer({ min: 0, max: 50 }), fc.constantFrom('a', 'b', '')), {
				maxLength: 3,
			}),
		);
		const inlineValArb = fc.constantFrom(
			'',
			'4.8',
			'007',
			'true',
			'false',
			'2026-05-12',
			'TBD',
		);
		const noteSpecArb = fc.record({
			fmRating: fmValArb,
			inlineRating: fc.option(inlineValArb, { nil: undefined }),
		});

		await assertProperty(
			'search/property-assessment__cache-order-and-mutation-determinism',
			fc.property(
				fc.array(noteSpecArb, { minLength: 2, maxLength: 6 }),
				fc.array(noteSpecArb, { minLength: 1, maxLength: 6 }),
				(initialSpecs, mutatedSpecs) => {
					const buildVaultState = (specs: typeof initialSpecs, mtime: number) => {
						const files: TFile[] = [];
						const caches = new Map<string, CachedMetadata | null>();
						const bodyByPath = new Map<string, string>();
						specs.forEach((spec, idx) => {
							const p = `Notes/N${idx}.md`;
							files.push(makeFile(p, mtime));
							const fm: Record<string, unknown> = {};
							if (spec.fmRating !== undefined) fm['rating'] = spec.fmRating;
							caches.set(p, { frontmatter: fm });
							bodyByPath.set(
								p,
								spec.inlineRating !== undefined
									? `%%.rating:: ${spec.inlineRating}%%`
									: '',
							);
						});
						return { files, caches, bodyByPath };
					};

					const init = buildVaultState(initialSpecs, 100);
					const appFwd = createMockApp({
						files: init.files,
						markdownFiles: init.files,
						fileCache: init.caches,
					}) as App;
					const scanFwd = new BodyScanCache(
						appFwd,
						undefined,
						new BodyScanIdbStore('p1', null),
					);
					for (const f of init.files)
						scanFwd.ingestFromText(
							f,
							init.bodyByPath.get(f.path) ?? '',
							init.caches.get(f.path),
						);
					const cacheFwd = new NormalizedDocumentCache(appFwd, undefined, scanFwd);
					cacheFwd.reconcile(init.files, emptyConfig, () => null);

					const reversedFiles = [...init.files].reverse();
					const appRev = createMockApp({
						files: reversedFiles,
						markdownFiles: reversedFiles,
						fileCache: init.caches,
					}) as App;
					const scanRev = new BodyScanCache(
						appRev,
						undefined,
						new BodyScanIdbStore('p2', null),
					);
					for (const f of reversedFiles)
						scanRev.ingestFromText(
							f,
							init.bodyByPath.get(f.path) ?? '',
							init.caches.get(f.path),
						);
					const cacheRev = new NormalizedDocumentCache(appRev, undefined, scanRev);
					cacheRev.reconcile(reversedFiles, emptyConfig, () => null);

					expect(cacheFwd.digest()).toBe(cacheRev.digest());

					// Mutate vault incrementally on cacheFwd and compare against a fresh cold cache
					const next = buildVaultState(mutatedSpecs, 200);
					init.caches.clear();
					for (const [p, c] of next.caches) init.caches.set(p, c);
					for (const f of next.files)
						scanFwd.ingestFromText(
							f,
							next.bodyByPath.get(f.path) ?? '',
							next.caches.get(f.path),
						);
					cacheFwd.reconcile(next.files, emptyConfig, () => null);

					const appFresh = createMockApp({
						files: next.files,
						markdownFiles: next.files,
						fileCache: next.caches,
					}) as App;
					const scanFresh = new BodyScanCache(
						appFresh,
						undefined,
						new BodyScanIdbStore('p3', null),
					);
					for (const f of next.files)
						scanFresh.ingestFromText(
							f,
							next.bodyByPath.get(f.path) ?? '',
							next.caches.get(f.path),
						);
					const cacheFresh = new NormalizedDocumentCache(appFresh, undefined, scanFresh);
					cacheFresh.reconcile(next.files, emptyConfig, () => null);

					expect(cacheFwd.digest()).toBe(cacheFresh.digest());
				},
			),
			{ numRuns: 60 },
		);
	});

	it('maintains 100% evaluator, oracle, and Liquid 4VL where/reject parity on unassigned mixed-type vaults', async () => {
		const mixedValArb = fc.oneof(
			fc.constant(undefined),
			fc.constant(null),
			fc.constant(''),
			fc.constantFrom(0, 7, 34, 4.3, 4.8, 2026),
			fc.boolean(),
			fc.constantFrom('4.8', '34', '007', 'true', 'false', '2026-05-12', '4000-12', 'TBD'),
		);
		const queryExprArb = fc.constantFrom(
			'.val == 7',
			'.val != 7',
			'.val > 4.3',
			'.val <= 4.8',
			'.val == "007"',
			'.val != "007"',
			'.val == "34"',
			'.val == true',
			'.val != true',
			'.val == 2026',
			'.val <= @today',
			'.val >= 2026-05-01',
			'.val contains "3"',
			'.val matches /^0+7$/',
			'.val == ""',
			'.val != ""',
			'.val is valid',
			'.val is invalid',
			'not (.val == 4.3)',
		);

		await assertProperty(
			'search/property-assessment__evaluator-oracle-liquid-4vl-parity',
			fc.asyncProperty(
				fc.array(
					fc.record({
						source: fc.constantFrom<'fm' | 'inline'>('fm', 'inline'),
						val: mixedValArb,
					}),
					{ minLength: 1, maxLength: 6 },
				),
				queryExprArb,
				async (specs, queryExpr) => {
					const docs: NormalizedDocument[] = specs.map((sp, idx) => {
						const f = makeFile(`Vault/D${idx}.md`, 100);
						if (sp.val === undefined) {
							return normalizeObsidianMetadata(f, { frontmatter: {} }, emptyConfig);
						}
						if (sp.source === 'fm') {
							return normalizeObsidianMetadata(
								f,
								{ frontmatter: { val: sp.val } },
								emptyConfig,
							);
						}
						const inline: InlinePropertyInput[] = [
							{
								key: 'val',
								value: String(sp.val),
								contexts: [],
								tags: [],
								source: 'rhizome',
								position: null,
							},
						];
						return normalizeObsidianMetadata(
							f,
							{ frontmatter: {} },
							emptyConfig,
							inline,
						);
					});

					const compiled = compileQuery(queryExpr, emptyConfig, REF_MS);
					expect(compiled.executable).toBe(true);
					const evalRep = evaluateVault(docs, compiled.prepared!);
					const oracleRep = oracleEvaluateVault(docs, compiled.prepared!);

					expect(evalRep.matches.map((d) => d.file.path)).toEqual(
						oracleRep.matches.map((d) => d.file.path),
					);
					expect(evalRep.propertyDiagnostics).toEqual(oracleRep.propertyDiagnostics);

					// When no cross-note Rung-2 overlay re-coerces standalone docs, verify Liquid 4VL partition parity too
					const hasCrossSource =
						specs.some(
							(s) =>
								s.source === 'fm' &&
								s.val !== undefined &&
								s.val !== null &&
								s.val !== '',
						) && specs.some((s) => s.source === 'inline' && s.val !== undefined);
					if (!hasCrossSource) {
						const matches = docs.map((d) => projectVaultQueryMatch(d));
						const tpl = [
							'{%- query all -%}{%- endquery -%}',
							`W:{{ query.all | where: (${queryExpr}) | map: file.path | join: "|" }};R:{{ query.all | reject: (${queryExpr}) | map: file.path | join: "|" }}`,
						].join('\n');
						const rendered = await renderRhizomeTemplate(tpl, {
							runQueries: async () => ({ all: matches }),
							runtimeContext: {
								resolvedConfig: emptyConfig,
								referenceTimeMs: REF_MS,
								timeZone: 'UTC',
							},
						});
						expect(rendered.ok).toBe(true);
						if (rendered.ok) {
							const [wPart, rPart] = rendered.markdown.trim().split(';');
							const wPaths = wPart!.slice(2) ? wPart!.slice(2).split('|') : [];
							const rPaths = rPart!.slice(2) ? rPart!.slice(2).split('|') : [];
							expect(wPaths).toEqual(evalRep.matches.map((d) => d.file.path));
							expect(wPaths.length + rPaths.length).toBe(docs.length);
						}
					}
				},
			),
			{ numRuns: 80 },
		);
	});
});
