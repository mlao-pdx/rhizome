import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { ExportGraph } from '../../src/adapters/export-graph';
import { scanNoteExportedCodeblocks } from '../../src/core/scanner';
import {
	compileQuery,
	evaluateVault,
	formatCanonicalExportPath,
	initEngineConfig,
	isStrictExportPathPrefix,
	type NormalizedDocument,
	normalizeObsidianMetadata,
	parseExportPathString,
	type QueryImportBinding,
	type QueryImportsMap,
	type ResolvedEngineConfig,
	RHIZOME_CALENDAR_SCALAR_KEYS,
	RHIZOME_DOCX_KEYS,
	RHIZOME_SYSTEM_DOMAINS,
	RHIZOME_TYPOGRAPHY_KEYS,
	validateExportPath,
} from '../../src/core/search';
import {
	addUncertainNumbers,
	inflateUncertainSpec,
	multiplyUncertainNumbers,
	rekeyExportedValueNotePath,
	type UncertainNumber,
	UncertainSpec,
} from '../../src/core/uncertain';
import { oracleEvaluateVault } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';

const REF_TIME_MS = Date.UTC(2026, 11, 21, 12, 0, 0);

function makePropDoc(
	path: string,
	frontmatter: Record<string, unknown>,
	cfg: ResolvedEngineConfig,
): NormalizedDocument {
	const name = path.split('/').pop() ?? path;
	return normalizeObsidianMetadata(
		{
			path,
			name,
			basename: name.replace(/\.md$/i, ''),
			extension: 'md',
			parent: { path: '/' },
			stat: { ctime: REF_TIME_MS, mtime: REF_TIME_MS, size: 100 },
		},
		{ frontmatter },
		cfg,
	);
}

const arbSafeSegment = fc.oneof(
	fc
		.stringMatching(/^[a-zA-Z_][a-zA-Z0-9_-]{0,10}$/)
		.filter(
			(s) =>
				![
					'this',
					'query',
					'rhizome',
					'true',
					'false',
					'null',
					'nil',
					'empty',
					'blank',
					'as',
					'asc',
					'desc',
					'__proto__',
					'constructor',
					'prototype',
				].includes(s),
		),
	fc
		.stringMatching(/^[a-zA-Z0-9 _.-]{1,12}$/)
		.filter((s) => !['__proto__', 'constructor', 'prototype'].includes(s)),
);

function empiricalVariance(samples: Float64Array): number {
	let sum = 0;
	for (let i = 0; i < samples.length; i++) sum += samples[i]!;
	const mean = sum / samples.length;
	let sq = 0;
	for (let i = 0; i < samples.length; i++) {
		const d = samples[i]! - mean;
		sq += d * d;
	}
	return sq / samples.length;
}

describe('Exports and Imports property invariants (Chunk 5.5c)', () => {
	it('exports/path-canonical__roundtrip-and-prefix', () => {
		return assertProperty(
			'exports/path-canonical__roundtrip-and-prefix',
			fc.property(
				fc.array(arbSafeSegment, { minLength: 1, maxLength: 4 }),
				fc.array(arbSafeSegment, { minLength: 1, maxLength: 2 }),
				(baseSegs, extraSegs) => {
					const canonical = formatCanonicalExportPath(baseSegs);
					const roundtripped = parseExportPathString(canonical);
					expect(roundtripped).toEqual(baseSegs);

					const extended = [...baseSegs, ...extraSegs];
					expect(isStrictExportPathPrefix(baseSegs, baseSegs)).toBe(false);
					expect(isStrictExportPathPrefix(baseSegs, extended)).toBe(true);
					expect(isStrictExportPathPrefix(extended, baseSegs)).toBe(false);
				},
			),
		);
	});

	it('exports/rhizome-schema__single-edit-typo-fix', () => {
		const validReservedPaths: ReadonlyArray<readonly [string, string]> = [
			...RHIZOME_CALENDAR_SCALAR_KEYS.map((k) => ['calendar', k] as const),
			...RHIZOME_TYPOGRAPHY_KEYS.map((k) => ['typography', k] as const),
			...RHIZOME_DOCX_KEYS.map((k) => ['docx', k] as const),
			['tasks', 'briefing'] as const,
		];

		return assertProperty(
			'exports/rhizome-schema__single-edit-typo-fix',
			fc.property(
				fc.constantFrom(...validReservedPaths),
				fc.boolean(),
				fc.integer({ min: 0, max: 20 }),
				([domain, leaf], mutateDomain, idxSeed) => {
					const target = mutateDomain ? domain : leaf;
					const pos = idxSeed % target.length;
					const mutated = `${target.slice(0, pos)}z${target.slice(pos + 1)}`;
					if (mutated === target) return;
					if (
						mutateDomain &&
						(RHIZOME_SYSTEM_DOMAINS as readonly string[]).includes(mutated)
					) {
						return;
					}

					const segs = mutateDomain
						? ['rhizome', mutated, leaf]
						: ['rhizome', domain, mutated];
					const res = validateExportPath(segs, 'export');
					expect(res.ok).toBe(false);
					if (res.suggestedCanonicalPath !== null) {
						const parsedFixed = parseExportPathString(res.suggestedCanonicalPath);
						expect(parsedFixed).not.toBeNull();
						expect(validateExportPath(parsedFixed!, 'export').ok).toBe(true);
					}
				},
			),
		);
	});

	it('exports/graph__incremental-reconcile-and-scc-equivalence', () => {
		const noteNames = ['A.md', 'B.md', 'C.md', 'D.md'] as const;
		const exportKeys = ['k1', 'k2', 'k3', 'sub.a'] as const;

		const arbNoteContent = fc
			.option(
				fc.record({
					exp: fc.constantFrom(...exportKeys),
					imp: fc.option(fc.constantFrom(...exportKeys), { nil: null }),
					salt: fc.integer({ min: 1, max: 5 }),
				}),
				{ nil: null },
			)
			.map((spec) => {
				if (!spec) return '# Plain note\n';
				const expr = spec.imp
					? `(@import.${spec.imp} + ${String(spec.salt)})`
					: String(spec.salt);
				return `\`\`\`rhizome\n{% export ${expr} as ${spec.exp} %}\n\`\`\`\n`;
			});

		return assertProperty(
			'exports/graph__incremental-reconcile-and-scc-equivalence',
			fc.property(
				fc.array(
					fc.record({
						note: fc.constantFrom(...noteNames),
						content: arbNoteContent,
					}),
					{ minLength: 1, maxLength: 16 },
				),
				(ops) => {
					const incremental = new ExportGraph();
					const latestByNote = new Map<string, string>();
					for (const op of ops) {
						latestByNote.set(op.note, op.content);
						incremental.upsertNote(op.note, scanNoteExportedCodeblocks(op.content));
					}

					const fresh = new ExportGraph();
					for (const [note, content] of latestByNote) {
						fresh.upsertNote(note, scanNoteExportedCodeblocks(content));
					}

					expect([...incremental.getAllHealthyOwners().entries()]).toEqual([
						...fresh.getAllHealthyOwners().entries(),
					]);
					expect([...incremental.getAllConflicts().keys()].sort()).toEqual(
						[...fresh.getAllConflicts().keys()].sort(),
					);
					for (const note of noteNames) {
						expect(incremental.isProducerCyclic(`${note}#0`)).toBe(
							fresh.isProducerCyclic(`${note}#0`),
						);
					}
				},
			),
		);
	});

	it('exports/crn__rename-and-correlation-invariance', () => {
		return assertProperty(
			'exports/crn__rename-and-correlation-invariance',
			fc.property(
				fc.double({ min: 5, max: 50, noNaN: true, noDefaultInfinity: true }),
				fc.double({ min: 5, max: 50, noNaN: true, noDefaultInfinity: true }),
				fc.double({ min: 0.5, max: 3, noNaN: true, noDefaultInfinity: true }),
				fc.double({ min: 0.5, max: 3, noNaN: true, noDefaultInfinity: true }),
				(low, span, w1, w2) => {
					const spec = new UncertainSpec({
						domain: 'number',
						arity: 2,
						min: null,
						low,
						likely: null,
						high: low + span,
						max: null,
					});
					const sharedTuple = {
						kind: 'export' as const,
						canonicalSortedExportPaths: 'team.pace',
						ownerName: 'assign:team.pace',
						exprOrdinal: 0,
						hitCount: 0,
					};
					const sharedDrop = inflateUncertainSpec(spec, sharedTuple, {
						timeZone: 'UTC',
						label: 'team.pace',
						docPath: 'OldAssumptions.md',
						propOrVar: 'team.pace',
					}) as UncertainNumber;

					const rekeyed = rekeyExportedValueNotePath(
						sharedDrop,
						'OldAssumptions.md',
						'RenamedAssumptions.md',
					);
					expect(Array.from(rekeyed.samples)).toEqual(Array.from(sharedDrop.samples));
					expect(rekeyed.sources[0]?.docPath).toBe('RenamedAssumptions.md');

					// Shared CRN sum vs independent draws with positive weights `w1`, `w2`
					const branchA = multiplyUncertainNumbers(rekeyed, w1);
					const branchB = multiplyUncertainNumbers(rekeyed, w2);
					const correlatedSum = addUncertainNumbers(branchA, branchB, 1);

					const indepDrop2 = inflateUncertainSpec(
						spec,
						{
							...sharedTuple,
							canonicalSortedExportPaths: 'other.pace',
						},
						{ timeZone: 'UTC' },
					) as UncertainNumber;
					const indepSum = addUncertainNumbers(
						branchA,
						multiplyUncertainNumbers(indepDrop2, w2),
						1,
					);

					expect(empiricalVariance(correlatedSum.samples)).toBeGreaterThan(
						empiricalVariance(indepSum.samples),
					);
				},
			),
		);
	});

	it('exports/query-4vl__differential-oracle-parity', () => {
		const cfgRes = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: { score: 'number', tagList: 'multitext' },
		});
		if (!cfgRes.ok) throw new Error('Failed prop test config init');
		const cfg = cfgRes.config;
		const docs = [
			makePropDoc('N1.md', { score: 10 }, cfg),
			makePropDoc('N2.md', { score: 25 }, cfg),
			makePropDoc('N3.md', {}, cfg),
			makePropDoc('N4.md', { score: 'bad' }, cfg),
		];

		const ops = ['==', '!=', '<=', '>=', '?<=', '<=?', '?<=?'] as const;
		const arbImportState = fc.oneof(
			fc.record({ kind: fc.constant('number' as const), n: fc.integer({ min: 0, max: 40 }) }),
			fc.constant({ kind: 'unowned' as const }),
			fc.constant({ kind: 'conflict' as const }),
		);

		return assertProperty(
			'exports/query-4vl__differential-oracle-parity',
			fc.property(
				fc.constantFrom(...ops),
				arbImportState,
				fc.boolean(),
				(op, impState, negate) => {
					const importsMut = new Map<string, QueryImportBinding>();
					if (impState.kind === 'number') {
						importsMut.set('bench.target', { status: 'value', value: impState.n });
					} else if (impState.kind === 'conflict') {
						importsMut.set('bench.target', {
							status: 'conflict',
							kind: 'clash',
							issue: 'Clash on bench.target',
						});
					}
					const imports: QueryImportsMap = importsMut;

					const baseClause = `.score ${op} @import.bench.target`;
					const queryStr = negate ? `not (${baseClause})` : baseClause;
					const compiled = compileQuery(
						queryStr,
						cfg,
						REF_TIME_MS,
						null,
						undefined,
						imports,
					);
					expect(compiled.prepared).not.toBeNull();
					if (!compiled.prepared) return;

					const prodPaths = evaluateVault(docs, compiled.prepared).matches.map(
						(d) => d.file.path,
					);
					const oraclePaths = oracleEvaluateVault(docs, compiled.prepared).matches.map(
						(d) => d.file.path,
					);
					expect(prodPaths).toEqual(oraclePaths);
				},
			),
		);
	});
});
