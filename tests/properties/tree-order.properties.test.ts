import * as fc from 'fast-check';
import type { App, TFile as ObsidianTFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { NotebookNavigatorOrderAdapter } from '../../src/adapters/notebook-navigator-order-adapter';
import { VaultTreeOrderIndex } from '../../src/adapters/vault-tree-order-index';
import {
	compileQuery,
	createGraphEvaluationContext,
	evaluateDoc,
	evaluateVault,
	initEngineConfig,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	type ResolvedEngineConfig,
	VaultGraphSnapshot,
} from '../../src/core/search';
import { oracleEvaluateDoc, oracleEvaluateVault } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';
import { createMockApp, TFile } from '../support/mock-obsidian-app';

vi.mock('obsidian', async () => await import('../support/mock-obsidian-app'));

const REF_TIME_MS = Date.UTC(2026, 11, 22, 12, 0, 0);

function makeEngineConfig(): ResolvedEngineConfig {
	const res = initEngineConfig({
		timeZone: 'UTC',
		propertyTypes: { chapter: 'number' },
	});
	if (!res.ok) throw new Error('Failed property test engine config');
	return res.config;
}

const CFG = makeEngineConfig();

interface GeneratedNoteSpec {
	readonly folderPath: string;
	readonly basename: string;
	readonly ext: 'md' | 'canvas';
	readonly ignored: boolean;
	readonly sortIndex: number | string | null;
	readonly rating: number | null;
	readonly title: string | null;
	readonly ctime: number;
	readonly mtime: number;
}

interface GeneratedTreeScenario {
	readonly notes: readonly GeneratedNoteSpec[];
	readonly active: boolean;
	readonly enableFolderNotes: boolean;
	readonly useFrontmatterMetadata: boolean;
	readonly folderSortOrder: 'alpha-asc' | 'alpha-desc';
	readonly defaultFolderSort:
		| 'modified-desc'
		| 'modified-asc'
		| 'created-desc'
		| 'created-asc'
		| 'title-asc'
		| 'title-desc'
		| 'filename-asc'
		| 'filename-desc'
		| 'property-asc'
		| 'property-desc';
	readonly propertySortSecondary: 'title' | 'filename' | 'created' | 'modified';
	readonly rootPinnedOrder: readonly string[];
	readonly act1PinnedOrder: readonly string[];
	readonly folderOverrides: Readonly<Record<string, unknown>>;
}

const FOLDER_POOL = [
	'',
	'Act1',
	'Act1/Ch1',
	'Act1/Ch2',
	'Act1/Ch10',
	'Act2',
	'Act2/Ch1',
	'Appendix',
] as const;

const BASENAME_POOL = [
	'Act1',
	'Ch1',
	'Ch2',
	'Ch10',
	'Act2',
	'Appendix',
	'Scene1',
	'Scene2',
	'Scene10',
	'Prologue',
	'Epilogue',
] as const;

const sortOptionArb = fc.constantFrom(
	'modified-desc',
	'modified-asc',
	'created-desc',
	'created-asc',
	'title-asc',
	'title-desc',
	'filename-asc',
	'filename-desc',
	'property-asc',
	'property-desc',
);

const noteSpecArb: fc.Arbitrary<GeneratedNoteSpec> = fc.record({
	folderPath: fc.constantFrom(...FOLDER_POOL),
	basename: fc.constantFrom(...BASENAME_POOL),
	ext: fc.constantFrom('md', 'md', 'md', 'canvas'),
	ignored: fc.boolean(),
	sortIndex: fc.oneof(
		fc.constant(null),
		fc.integer({ min: -2, max: 6 }),
		fc.constantFrom('1', '2', '0', '-1', '1.5', '1,000', 'abc'),
	),
	rating: fc.option(fc.integer({ min: 1, max: 10 }), { nil: null }),
	title: fc.option(fc.constantFrom('Alpha', 'Beta', 'Chapter 2', 'Chapter 10', '   '), {
		nil: null,
	}),
	ctime: fc.integer({ min: 1_000, max: 9_000 }),
	mtime: fc.integer({ min: 1_000, max: 9_000 }),
});

const treeScenarioArb: fc.Arbitrary<GeneratedTreeScenario> = fc.record({
	notes: fc.array(noteSpecArb, { minLength: 1, maxLength: 18 }),
	active: fc.boolean(),
	enableFolderNotes: fc.boolean(),
	useFrontmatterMetadata: fc.boolean(),
	folderSortOrder: fc.constantFrom('alpha-asc', 'alpha-desc'),
	defaultFolderSort: sortOptionArb,
	propertySortSecondary: fc.constantFrom('title', 'filename', 'created', 'modified'),
	rootPinnedOrder: fc.subarray(['Act2', 'Act1', 'Appendix', 'StaleFolder']),
	act1PinnedOrder: fc.subarray(['Ch10', 'Ch2', 'Ch1', 'Act1/Ch2']),
	folderOverrides: fc.dictionary(
		fc.constantFrom('Act1', 'Act1/Ch1', 'Act2', 'Appendix'),
		fc.oneof(
			sortOptionArb,
			fc.record({
				option: fc.constantFrom('property-asc', 'property-desc', 'title-asc'),
				propertyKey: fc.constantFrom('sort_index', 'rating'),
			}),
		),
	),
});

function buildVaultFromScenario(
	scenario: GeneratedTreeScenario,
	permutationSeed?: readonly number[],
): {
	readonly app: App;
	readonly isIgnored: (f: ObsidianTFile) => boolean;
	readonly eligibleMdPaths: ReadonlySet<string>;
} {
	const dedupByPath = new Map<string, GeneratedNoteSpec>();
	for (const n of scenario.notes) {
		const path = n.folderPath
			? `${n.folderPath}/${n.basename}.${n.ext}`
			: `${n.basename}.${n.ext}`;
		if (!dedupByPath.has(path)) dedupByPath.set(path, n);
	}

	let entries = [...dedupByPath.entries()];
	if (permutationSeed && permutationSeed.length > 0 && entries.length > 1) {
		entries = entries
			.map((entry, idx) => ({
				entry,
				key: permutationSeed[idx % permutationSeed.length]! * 1000 + idx,
			}))
			.sort((a, b) => a.key - b.key)
			.map((x) => x.entry);
	}

	const files: TFile[] = [];
	const fileCache = new Map<string, unknown>();
	const ignoredPaths = new Set<string>();
	const eligibleMdPaths = new Set<string>();

	for (const [path, spec] of entries) {
		const slash = path.lastIndexOf('/');
		const f = new TFile();
		f.path = path;
		f.name = slash === -1 ? path : path.slice(slash + 1);
		f.basename = spec.basename;
		f.extension = spec.ext;
		f.parent = { path: slash === -1 ? '' : path.slice(0, slash) };
		f.stat = { ctime: spec.ctime, mtime: spec.mtime, size: 64 };
		files.push(f);

		const fm: Record<string, unknown> = {};
		if (spec.sortIndex !== null) fm['sort_index'] = spec.sortIndex;
		if (spec.rating !== null) fm['rating'] = spec.rating;
		if (spec.title !== null) fm['title'] = spec.title;
		fileCache.set(path, { frontmatter: fm });

		if (spec.ignored) {
			ignoredPaths.add(path);
		} else if (spec.ext === 'md') {
			eligibleMdPaths.add(path);
		}
	}

	const app = createMockApp({
		files,
		markdownFiles: files.filter((f) => f.extension === 'md'),
		fileCache,
	}) as App & { plugins?: unknown };

	app.plugins = {
		enabledPlugins: new Set(scenario.active ? ['notebook-navigator'] : []),
		plugins: {
			'notebook-navigator': {
				hasStartedWithSettings: true,
				settings: {
					folderChildOrder: {
						'/': [...scenario.rootPinnedOrder],
						Act1: [...scenario.act1PinnedOrder],
					},
					folderSortOrder: scenario.folderSortOrder,
					defaultFolderSort: scenario.defaultFolderSort,
					defaultFolderSortPropertyKey: 'sort_index',
					manualSortPropertyKey: 'sort_index',
					propertySortSecondary: scenario.propertySortSecondary,
					folderSortOverrides: scenario.folderOverrides,
					enableFolderNotes: scenario.enableFolderNotes,
					folderNoteNamePattern: '{{folder}}',
					useFrontmatterMetadata: scenario.useFrontmatterMetadata,
					frontmatterNameField: 'title',
				},
			},
		},
	};

	return {
		app,
		isIgnored: (f) => ignoredPaths.has(f.path),
		eligibleMdPaths,
	};
}

describe('Tree Order Property Invariants (Chunk 5.5e)', () => {
	it('maintains strict 1..K bijection when active and universal null when inactive', async () => {
		await assertProperty(
			'tree-order__bijection-and-inactive-null',
			fc.property(treeScenarioArb, (scenario) => {
				const { app, isIgnored, eligibleMdPaths } = buildVaultFromScenario(scenario);
				const adapter = new NotebookNavigatorOrderAdapter(app, isIgnored);
				const index = new VaultTreeOrderIndex(adapter);
				index.reconcileNow();

				if (!scenario.active) {
					expect(index.isActive).toBe(false);
					expect(index.ranks.size).toBe(0);
					for (const p of eligibleMdPaths) {
						expect(index.getRank(p)).toBeNull();
					}
				} else {
					expect(index.isActive).toBe(true);
					const K = eligibleMdPaths.size;
					expect(index.ranks.size).toBe(K);
					const seenRanks = new Set<number>();
					for (const [path, rank] of index.ranks.entries()) {
						expect(eligibleMdPaths.has(path)).toBe(true);
						expect(Number.isSafeInteger(rank)).toBe(true);
						expect(rank).toBeGreaterThanOrEqual(1);
						expect(rank).toBeLessThanOrEqual(K);
						seenRanks.add(rank);
					}
					expect(seenRanks.size).toBe(K);
				}

				index.dispose();
			}),
			{ numRuns: 150 },
		);
	});

	it('preserves contiguous folder subtree intervals [a, b] and hoists Folder Notes to rank a', async () => {
		await assertProperty(
			'tree-order__subtree-interval-contiguity-and-folder-note-hoist',
			fc.property(
				treeScenarioArb.map((s) => ({ ...s, active: true })),
				(scenario) => {
					const { app, isIgnored, eligibleMdPaths } = buildVaultFromScenario(scenario);
					const adapter = new NotebookNavigatorOrderAdapter(app, isIgnored);
					const snap = adapter.computeOrder();

					for (const folder of FOLDER_POOL) {
						if (folder === '') continue;
						const prefix = `${folder}/`;
						const descendantRanks: number[] = [];
						for (const [path, rank] of snap.ranks.entries()) {
							if (path.startsWith(prefix)) descendantRanks.push(rank);
						}
						if (descendantRanks.length === 0) continue;

						const minRank = Math.min(...descendantRanks);
						const maxRank = Math.max(...descendantRanks);
						expect(maxRank - minRank + 1).toBe(descendantRanks.length);

						if (scenario.enableFolderNotes) {
							const slash = folder.lastIndexOf('/');
							const folderName = slash === -1 ? folder : folder.slice(slash + 1);
							const folderNotePath = `${folder}/${folderName}.md`;
							if (eligibleMdPaths.has(folderNotePath)) {
								expect(snap.ranks.get(folderNotePath)).toBe(minRank);
							}
						}
					}
					adapter.dispose();
				},
			),
			{ numRuns: 150 },
		);
	});

	it('is deterministic and invariant under arbitrary file arrival permutations', async () => {
		await assertProperty(
			'tree-order__arrival-permutation-determinism',
			fc.property(
				treeScenarioArb,
				fc.array(fc.integer({ min: -50, max: 50 }), { minLength: 2, maxLength: 20 }),
				(scenario, permSeed) => {
					const v1 = buildVaultFromScenario(scenario);
					const v2 = buildVaultFromScenario(scenario, permSeed);

					const idx1 = new VaultTreeOrderIndex(
						new NotebookNavigatorOrderAdapter(v1.app, v1.isIgnored),
					);
					const idx2 = new VaultTreeOrderIndex(
						new NotebookNavigatorOrderAdapter(v2.app, v2.isIgnored),
					);
					idx1.reconcileNow();
					idx2.reconcileNow();

					expect(idx1.orderDigest).toBe(idx2.orderDigest);
					expect([...idx1.ranks.entries()]).toEqual([...idx2.ranks.entries()]);

					idx1.dispose();
					idx2.dispose();
				},
			),
			{ numRuns: 120 },
		);
	});

	it('matches Reference Oracle across generated file.nnOrder, this.file.nnOrder, query.prev.file.nnOrder, and 4VL queries', async () => {
		const queryArb = fc.constantFrom(
			'file.nnOrder < 3',
			'file.nnOrder <= 4',
			'file.nnOrder == 2',
			'file.nnOrder != 2',
			'file.nnOrder ?<= 3',
			'not (file.nnOrder < 3)',
			'file.nnOrder in [1, 3, 5]',
			'file.nnOrder + 1 <= .chapter',
			'file.nnOrder',
			'not file.nnOrder',
			'file.nnOrder is null',
			'file.nnOrder is missing',
			'file.nnOrder is present',
			'file.nnOrder is valid',
			'file.nnOrder is invalid',
			'file.nnOrder == null',
			'file.nnOrder != null',
			'file.nnOrder < this.file.nnOrder',
			'file.nnOrder ?<= this.file.nnOrder',
			'file.nnOrder > query.prev.file.nnOrder',
			'query.prev.file.nnOrder == file.nnOrder',
			'query.prev.file.nnOrder != file.nnOrder',
		);

		await assertProperty(
			'tree-order__query-engine-oracle-equivalence',
			fc.property(
				fc.array(
					fc.record({
						name: fc.constantFrom('A', 'B', 'C', 'D', 'E', 'F'),
						chapter: fc.integer({ min: 1, max: 6 }),
					}),
					{ minLength: 1, maxLength: 6 },
				),
				fc.boolean(),
				fc.integer({ min: 0, max: 6 }),
				fc.subarray([0, 1, 2]),
				queryArb,
				(rawDocs, active, hostChoice, prevIndices, queryStr) => {
					const byPath = new Map<string, NormalizedDocument>();
					for (const item of rawDocs) {
						const path = `Book/${item.name}.md`;
						if (byPath.has(path)) continue;
						byPath.set(
							path,
							normalizeObsidianMetadata(
								{
									path,
									name: `${item.name}.md`,
									basename: item.name,
									extension: 'md',
									parent: { path: 'Book' },
									stat: { ctime: REF_TIME_MS, mtime: REF_TIME_MS, size: 64 },
								},
								{ frontmatter: { chapter: item.chapter } },
								CFG,
							),
						);
					}
					const docs = [...byPath.values()];
					const ranks = new Map<string, number>();
					if (active) {
						docs.forEach((d, idx) => ranks.set(d.file.path, idx + 1));
					}
					const getRank = (p: string): number | null =>
						active ? (ranks.get(p) ?? null) : null;

					const unindexedHost = normalizeObsidianMetadata(
						{
							path: 'Rhizome/templates/Preview.md',
							name: 'Preview.md',
							basename: 'Preview',
							extension: 'md',
							parent: { path: 'Rhizome/templates' },
							stat: { ctime: REF_TIME_MS, mtime: REF_TIME_MS, size: 32 },
						},
						{ frontmatter: {} },
						CFG,
					);
					const hostDoc = hostChoice < docs.length ? docs[hostChoice]! : unindexedHost;
					const prevDocs = prevIndices
						.filter((i) => i < docs.length)
						.map((i) => docs[i]!);
					const priorMap = new Map<string, readonly NormalizedDocument[]>([
						['prev', prevDocs],
					]);

					const compiled = compileQuery(
						queryStr,
						CFG,
						REF_TIME_MS,
						hostDoc,
						new Set(['prev']),
					);
					expect(compiled.executable).toBe(true);

					const engineMatches = evaluateVault(docs, compiled.prepared!, priorMap, {
						getTreeOrderRank: getRank,
					}).matches.map((d) => d.file.path);

					const oracleMatches = oracleEvaluateVault(
						docs,
						compiled.prepared!,
						priorMap,
						undefined,
						undefined,
						undefined,
						active ? ranks : undefined,
					).matches.map((d) => d.file.path);

					expect(engineMatches).toEqual(oracleMatches);

					// Also verify single-doc evaluateDoc === oracleEvaluateDoc when not using query.prev
					if (!queryStr.includes('query.prev')) {
						for (const d of docs) {
							const graphCtx = createGraphEvaluationContext(
								new VaultGraphSnapshot(docs),
							);
							const eng = evaluateDoc(d, compiled.prepared!, {
								backlinks: () => [],
								graphContext: graphCtx,
								getTreeOrderRank: getRank,
							});
							const ora = oracleEvaluateDoc(
								d,
								compiled.prepared!,
								undefined,
								undefined,
								undefined,
								active ? ranks : undefined,
							);
							expect(eng).toBe(ora);
						}
					}
				},
			),
			{ numRuns: 200 },
		);
	});
});
