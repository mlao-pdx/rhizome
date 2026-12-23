import { describe, expect, it } from 'vitest';
import {
	astUsesTreeOrder,
	compileQuery,
	createGraphEvaluationContext,
	evaluateDoc,
	evaluateVault,
	initEngineConfig,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	parseQuery,
	rawQueryUsesTreeOrder,
	type ResolvedEngineConfig,
	VaultGraphSnapshot,
} from '../../../src/core/search';
import { oracleEvaluateDoc, oracleEvaluateVault } from '../../helpers/oracle';

const REF_TIME_MS = Date.UTC(2026, 11, 22, 12, 0, 0);

function makeConfig(): ResolvedEngineConfig {
	const res = initEngineConfig({
		timeZone: 'UTC',
		propertyTypes: {
			chapter: 'number',
			code: 'text',
		},
	});
	if (!res.ok) throw new Error('Failed to init test engine config');
	return res.config;
}

const CFG = makeConfig();

function makeDoc(
	path: string,
	frontmatter: Record<string, unknown> = {},
	tags: string[] = [],
): NormalizedDocument {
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
			stat: { ctime: REF_TIME_MS, mtime: REF_TIME_MS, size: 128 },
		},
		{
			frontmatter: tags.length > 0 ? { ...frontmatter, tags } : frontmatter,
		},
		CFG,
	);
}

describe('file.nnOrder in Query Engine (@core/search)', () => {
	const docA = makeDoc('Book/Act 2/Opening.md', { chapter: 1, code: '2' }, ['scene']);
	const docB = makeDoc('Book/Act 1/Setup.md', { chapter: 2, code: '1' }, ['scene']);
	const docC = makeDoc('Book/Act 1/Climax.md', { chapter: 3, code: '3' }, ['scene']);
	const docs = [docA, docB, docC];

	// Custom Notebook Navigator order: Setup (1) -> Climax (2) -> Opening (3)
	const activeRanks = new Map<string, number>([
		[docB.file.path, 1],
		[docC.file.path, 2],
		[docA.file.path, 3],
	]);
	const getActiveRank = (p: string): number | null => activeRanks.get(p) ?? null;

	it('evaluates comparisons (<, <=, ==, !=, ?<=, in [...]) and arithmetic when active and matches Oracle', () => {
		const queries = [
			'file.nnOrder < 3',
			'file.nnOrder <= 2',
			'file.nnOrder == 2',
			'file.nnOrder != 2',
			'file.nnOrder ?<= 2',
			'file.nnOrder in [1, 3]',
			'file.nnOrder + 1 == 3',
			'file.nnOrder * 2 <= 4',
			'file.nnOrder == .chapter',
		];

		for (const q of queries) {
			const compiled = compileQuery(q, CFG, REF_TIME_MS);
			expect(compiled.executable, `Query failed to compile: ${q}`).toBe(true);
			expect(
				compiled.diagnostics.filter((d) => d.severity !== 'hint'),
				`Unexpected diagnostics for: ${q}`,
			).toEqual([]);

			const engineReport = evaluateVault(docs, compiled.prepared!, undefined, {
				getTreeOrderRank: getActiveRank,
			});
			const oracleReport = oracleEvaluateVault(
				docs,
				compiled.prepared!,
				undefined,
				undefined,
				undefined,
				undefined,
				activeRanks,
			);
			expect(
				engineReport.matches.map((d) => d.file.path),
				`Mismatch for query: ${q}`,
			).toEqual(oracleReport.matches.map((d) => d.file.path));
		}

		const lt3 = compileQuery('file.nnOrder < 3', CFG, REF_TIME_MS);
		const lt3Matches = evaluateVault(docs, lt3.prepared!, undefined, {
			getTreeOrderRank: getActiveRank,
		}).matches.map((d) => d.file.path);
		expect(lt3Matches).toEqual([docB.file.path, docC.file.path]);
	});

	it('evaluates inactive Notebook Navigator to null (VACUOUS on unmarked ops, TRUE on ?<=, crisp 2VL on epistemic checks)', () => {
		const cases: ReadonlyArray<{ readonly query: string; readonly expectedPaths: string[] }> = [
			{ query: 'file.nnOrder < 10', expectedPaths: [] },
			{ query: 'file.nnOrder != 1', expectedPaths: [] },
			{ query: 'not (file.nnOrder < 10)', expectedPaths: [] },
			{ query: 'file.nnOrder ?<= 10', expectedPaths: docs.map((d) => d.file.path) },
			{ query: 'file.nnOrder', expectedPaths: [] },
			{ query: 'not file.nnOrder', expectedPaths: [] },
			{ query: 'file.nnOrder is null', expectedPaths: docs.map((d) => d.file.path) },
			{ query: 'file.nnOrder is missing', expectedPaths: docs.map((d) => d.file.path) },
			{ query: 'file.nnOrder == null', expectedPaths: docs.map((d) => d.file.path) },
			{ query: 'file.nnOrder != null', expectedPaths: [] },
			{ query: 'file.nnOrder is present', expectedPaths: [] },
			{ query: 'file.nnOrder is valid', expectedPaths: [] },
			{ query: 'file.nnOrder is invalid', expectedPaths: [] },
		];

		for (const { query, expectedPaths } of cases) {
			const compiled = compileQuery(query, CFG, REF_TIME_MS);
			expect(compiled.executable, `Query failed: ${query}`).toBe(true);
			const enginePaths = evaluateVault(docs, compiled.prepared!, undefined, {
				getTreeOrderRank: () => null,
			}).matches.map((d) => d.file.path);
			expect(enginePaths, `Engine mismatch on inactive query: ${query}`).toEqual(
				expectedPaths,
			);

			const oraclePaths = oracleEvaluateVault(docs, compiled.prepared!).matches.map(
				(d) => d.file.path,
			);
			expect(enginePaths, `Oracle mismatch on inactive query: ${query}`).toEqual(oraclePaths);
		}

		// Active epistemic checks
		const activeCases: ReadonlyArray<{
			readonly query: string;
			readonly expectedPaths: string[];
		}> = [
			{ query: 'file.nnOrder', expectedPaths: docs.map((d) => d.file.path) },
			{ query: 'file.nnOrder is present', expectedPaths: docs.map((d) => d.file.path) },
			{ query: 'file.nnOrder is valid', expectedPaths: docs.map((d) => d.file.path) },
			{ query: 'file.nnOrder is null', expectedPaths: [] },
			{ query: 'file.nnOrder is missing', expectedPaths: [] },
			{ query: 'file.nnOrder is invalid', expectedPaths: [] },
		];
		for (const { query, expectedPaths } of activeCases) {
			const compiled = compileQuery(query, CFG, REF_TIME_MS);
			const enginePaths = evaluateVault(docs, compiled.prepared!, undefined, {
				getTreeOrderRank: getActiveRank,
			}).matches.map((d) => d.file.path);
			expect(enginePaths, `Active epistemic mismatch: ${query}`).toEqual(expectedPaths);
		}
	});

	it('resolves this.file.nnOrder and query.prev.file.nnOrder when active and VACUOUS when host/provider is null', () => {
		// Host is Climax (rank 2): file.nnOrder < this.file.nnOrder matches Setup (rank 1)
		const hostCompiled = compileQuery(
			'file.nnOrder < this.file.nnOrder',
			CFG,
			REF_TIME_MS,
			docC,
		);
		expect(hostCompiled.executable).toBe(true);
		const activeHostMatches = evaluateVault(docs, hostCompiled.prepared!, undefined, {
			getTreeOrderRank: getActiveRank,
		}).matches.map((d) => d.file.path);
		expect(activeHostMatches).toEqual([docB.file.path]);
		expect(
			oracleEvaluateDoc(
				docB,
				hostCompiled.prepared!,
				undefined,
				undefined,
				undefined,
				activeRanks,
			),
		).toBe(true);

		// When host is an unstaged/excluded note (rank null), file.nnOrder < this.file.nnOrder -> 0 matches
		const unstagedHost = makeDoc('Rhizome/templates/Scene.md');
		const previewCompiled = compileQuery(
			'file.nnOrder < this.file.nnOrder',
			CFG,
			REF_TIME_MS,
			unstagedHost,
		);
		expect(
			evaluateVault(docs, previewCompiled.prepared!, undefined, {
				getTreeOrderRank: getActiveRank,
			}).matches,
		).toEqual([]);

		// query.prev.file.nnOrder chaining
		const chainCompiled = compileQuery(
			'file.nnOrder > query.prev.file.nnOrder',
			CFG,
			REF_TIME_MS,
			null,
			new Set(['prev']),
		);
		expect(chainCompiled.executable).toBe(true);
		const priorDocs = new Map<string, readonly NormalizedDocument[]>([['prev', [docC]]]);
		const graphCtx = createGraphEvaluationContext(new VaultGraphSnapshot(docs), priorDocs);
		const afterClimax = docs.filter((d) =>
			evaluateDoc(d, chainCompiled.prepared!, {
				backlinks: () => [],
				graphContext: graphCtx,
				getTreeOrderRank: getActiveRank,
			}),
		);
		expect(afterClimax.map((d) => d.file.path)).toEqual([docA.file.path]);
	});

	it('rejects legacy file.order, this.file.order, and query.prev.file.order with actionable migration hints', () => {
		const bare = compileQuery('file.order < 5', CFG, REF_TIME_MS);
		expect(bare.executable).toBe(false);
		expect(bare.diagnostics[0]?.hint).toContain('file.nnOrder');

		const host = compileQuery('file.nnOrder < this.file.order', CFG, REF_TIME_MS, docA);
		expect(host.executable).toBe(false);
		expect(host.diagnostics[0]?.hint).toContain('file.nnOrder');

		const qref = compileQuery(
			'file.nnOrder < query.prev.file.order',
			CFG,
			REF_TIME_MS,
			null,
			new Set(['prev']),
		);
		expect(qref.executable).toBe(false);
		expect(qref.diagnostics[0]?.hint).toContain('file.nnOrder');
	});

	it('detects tree-order AST usage accurately via astUsesTreeOrder and rawQueryUsesTreeOrder', () => {
		for (const positive of [
			'file.nnOrder <= 5',
			'file.nnOrder is present',
			'.chapter == this.file.nnOrder',
			'file.nnOrder > query.prev.file.nnOrder',
			'links -> { file.nnOrder == 1 }',
		]) {
			const parsed = parseQuery(positive);
			expect(parsed.ast).not.toBeNull();
			expect(astUsesTreeOrder(parsed.ast!), `Expected true for: ${positive}`).toBe(true);
			expect(rawQueryUsesTreeOrder(positive), `Expected raw true for: ${positive}`).toBe(
				true,
			);
		}

		for (const negative of [
			'#scene and .chapter <= 5',
			'file.basename contains "nnOrder"',
			'search("nnOrder")',
		]) {
			const parsed = parseQuery(negative);
			expect(parsed.ast).not.toBeNull();
			expect(astUsesTreeOrder(parsed.ast!), `Expected false for: ${negative}`).toBe(false);
			expect(rawQueryUsesTreeOrder(negative), `Expected raw false for: ${negative}`).toBe(
				false,
			);
		}
	});

	it('emits DOC_INVALID_PROPERTY_VALUE coercion diagnostics when comparing unassigned properties against this.file.nnOrder or query.prev.file.nnOrder', () => {
		const badDoc = makeDoc('Book/Bad.md', { untypedNum: 'not-a-number' });
		const hostCompiled = compileQuery(
			'.untypedNum == this.file.nnOrder',
			CFG,
			REF_TIME_MS,
			docC,
		);
		const hostReport = evaluateVault([badDoc, docC], hostCompiled.prepared!, undefined, {
			getTreeOrderRank: getActiveRank,
		});
		expect(
			hostReport.propertyDiagnostics.some((d) => d.code === 'DOC_INVALID_PROPERTY_VALUE'),
		).toBe(true);

		const queryCompiled = compileQuery(
			'.untypedNum == query.prev.file.nnOrder',
			CFG,
			REF_TIME_MS,
			null,
			new Set(['prev']),
		);
		const priorDocs = new Map<string, readonly NormalizedDocument[]>([['prev', [docC]]]);
		const queryReport = evaluateVault([badDoc, docC], queryCompiled.prepared!, priorDocs, {
			getTreeOrderRank: getActiveRank,
		});
		expect(
			queryReport.propertyDiagnostics.some((d) => d.code === 'DOC_INVALID_PROPERTY_VALUE'),
		).toBe(true);
	});
});
