import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	compileQuery,
	evaluateVault,
	normalizeAST,
	parseTemporalExpr,
	type QueryComparisonOperator,
	type ResolvedEngineConfig,
	type SearchAST,
} from '../../src/core/search';
import { oracleEvaluateVault } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';
import {
	booleanAlgebraASTs,
	boundedCompositionsArb,
	logicalAST as logical,
	negateAST,
} from '../support/search-algebra';
import {
	normalizedVaultArb,
	printableClosedWorldAstArb,
	printableExecutableAstArb,
	queryCaseArb,
} from '../support/search-arbitraries';
import {
	evaluationCaseArb,
	evaluatorConfig,
	evaluatorQuery,
} from '../support/search-evaluator-documents';
import { printableTemporalLiteralArb } from '../support/search-leaf-arbitraries';
import { printAST } from '../support/search-printer';

const evaluators = [evaluateVault, oracleEvaluateVault] as const;
const PINNED_REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

function prepare(ast: SearchAST, config: ResolvedEngineConfig, referenceTimeMs: number) {
	return evaluatorQuery(printAST(ast), config, referenceTimeMs);
}

const openAndClosedDeMorganArb = evaluationCaseArb.chain((sample) => {
	const config = evaluatorConfig(sample.timeZone);
	const astArb = printableExecutableAstArb(config, sample.referenceTimeMs).filter(
		(ast) => ast.type !== 'MATCH_ALL',
	);
	const compositionsArb = boundedCompositionsArb(
		fc.tuple(astArb, astArb).map(([a, b]) => booleanAlgebraASTs(a, b)),
	);
	return fc.tuple(normalizedVaultArb(config), compositionsArb).map(([docs, asts]) => ({
		config,
		docs,
		asts,
		referenceTimeMs: sample.referenceTimeMs,
	}));
});

const closedWorldComplementarityArb = evaluationCaseArb.chain((sample) => {
	const config = evaluatorConfig(sample.timeZone);
	const astArb = printableClosedWorldAstArb(config, sample.referenceTimeMs).filter(
		(ast) => ast.type !== 'MATCH_ALL',
	);
	const compositionsArb = boundedCompositionsArb(
		fc.tuple(astArb, astArb).map(([a, b]) => booleanAlgebraASTs(a, b)),
	);
	return fc.tuple(normalizedVaultArb(config), compositionsArb).map(([docs, asts]) => ({
		config,
		docs,
		asts,
		referenceTimeMs: sample.referenceTimeMs,
	}));
});

const timestampCaseArb = fc
	.record({
		timeZone: fc.constantFrom('UTC', 'America/New_York', 'Asia/Tokyo', 'Pacific/Apia'),
		referenceTimeMs: fc.integer({
			min: Date.parse('2024-01-01T00:00:00Z'),
			max: Date.parse('2028-12-31T23:59:59.999Z'),
		}),
	})
	.chain((sample) => {
		const config = evaluatorConfig(sample.timeZone);
		return fc
			.tuple(
				normalizedVaultArb(config),
				printableTemporalLiteralArb(config, sample.referenceTimeMs),
				fc.constantFrom<'created' | 'modified'>('modified', 'created'),
			)
			.map(([docs, literal, field]) => ({ ...sample, config, docs, literal, field }));
	});

describe('Liquid-harmonized AST-driven search invariants', () => {
	it('compiles, round-trips, and normalizes shared printable ASTs idempotently', async () => {
		const config = evaluatorConfig('America/New_York');
		await assertProperty(
			'search/phase7__printable-executable-ast-roundtrip',
			fc.property(printableExecutableAstArb(config, PINNED_REF_MS), (ast) => {
				const compiled = compileQuery(printAST(ast), config, PINNED_REF_MS);
				expect(compiled.executable).toBe(true);
				expect(compiled.ast).not.toBeNull();
				expect(normalizeAST(compiled.ast!)).toEqual(normalizeAST(ast));
				expect(normalizeAST(normalizeAST(ast))).toEqual(normalizeAST(ast));
			}),
		);
	});

	it('partitions Closed-World file timestamps across <, in, > and conjunctive >= / <= bounds', async () => {
		await assertProperty(
			'search/phase7__virtual-timestamp-partitioning',
			fc.property(timestampCaseArb, ({ config, docs, literal, field, referenceTimeMs }) => {
				const rhs = /^\d{4}$/.test(literal)
					? ({ kind: 'number' as const, value: Number(literal), raw: literal } as const)
					: ({ kind: 'temporal' as const, raw: literal } as const);
				const filter = (operator: QueryComparisonOperator): SearchAST => ({
					type: 'PREDICATE',
					predicate: {
						kind: 'compare',
						lhs: {
							kind: 'subject',
							subject: { kind: 'file_field', field, rawPath: `file.${field}` },
						},
						operator,
						rhs,
					},
				});
				const less = prepare(filter('<'), config, referenceTimeMs);
				const inside = prepare(filter('in'), config, referenceTimeMs);
				const greater = prepare(filter('>'), config, referenceTimeMs);
				const greaterEqual = prepare(filter('>='), config, referenceTimeMs);
				const lessEqual = prepare(filter('<='), config, referenceTimeMs);
				const insideViaBounds = prepare(
					logical('AND', [filter('>='), filter('<=')]),
					config,
					referenceTimeMs,
				);
				const parsedLit = parseTemporalExpr(literal, {
					allowYearOnly: true,
					allowRelative: true,
					timeZone: config.timeZone,
					referenceTimeMs,
				});
				for (const evaluate of evaluators) {
					const lessMatches = new Set(evaluate(docs, less).matches);
					const inMatches = evaluate(docs, inside).matches;
					const inSet = new Set(inMatches);
					const greaterMatches = new Set(evaluate(docs, greater).matches);
					if (
						parsedLit.ok &&
						parsedLit.interval.end - parsedLit.interval.start >= 60_000
					) {
						expect(lessMatches.size + inSet.size + greaterMatches.size).toBe(
							docs.length,
						);
						for (const doc of docs) {
							expect(
								Number(lessMatches.has(doc)) +
									Number(inSet.has(doc)) +
									Number(greaterMatches.has(doc)),
							).toBe(1);
						}
					}
					expect(inMatches).toEqual(evaluate(docs, insideViaBounds).matches);
					const greaterEqualMatches = new Set(evaluate(docs, greaterEqual).matches);
					const lessEqualMatches = new Set(evaluate(docs, lessEqual).matches);
					expect(inMatches).toEqual(
						docs.filter(
							(doc) => greaterEqualMatches.has(doc) && lessEqualMatches.has(doc),
						),
					);
				}
			}),
		);
	});

	it('satisfies universal 4VL De Morgan laws and contradiction emptiness across all queries', async () => {
		await assertProperty(
			'search/phase7__4vl-demorgan-and-contradiction',
			fc.property(openAndClosedDeMorganArb, ({ config, docs, asts, referenceTimeMs }) => {
				const contradiction = prepare(asts.contradiction, config, referenceTimeMs);
				const notAnd = prepare(asts.notAnd, config, referenceTimeMs);
				const orNot = prepare(asts.orNot, config, referenceTimeMs);
				const notOr = prepare(asts.notOr, config, referenceTimeMs);
				const andNot = prepare(asts.andNot, config, referenceTimeMs);
				for (const evaluate of evaluators) {
					expect(evaluate(docs, contradiction).matches).toEqual([]);
					expect(evaluate(docs, notAnd).matches).toEqual(evaluate(docs, orNot).matches);
					expect(evaluate(docs, notOr).matches).toEqual(evaluate(docs, andNot).matches);
				}
			}),
		);
	});

	it('satisfies 2VL Law of Excluded Middle on Closed-World ASTs and 4VL epistemic tri-partition on Open-World properties', async () => {
		await assertProperty(
			'search/phase7__closed-world-tautology-and-open-world-tripartition',
			fc.property(
				closedWorldComplementarityArb,
				({ config, docs, asts, referenceTimeMs }) => {
					const tautology = prepare(asts.tautology, config, referenceTimeMs);
					const contradiction = prepare(asts.contradiction, config, referenceTimeMs);
					for (const evaluate of evaluators) {
						expect(evaluate(docs, tautology).matches).toEqual(docs);
						expect(evaluate(docs, contradiction).matches).toEqual([]);
					}

					// Exact 4VL 4-way completeness: P or (not P) or (is null) or (is invalid) === U!
					const scoreSubj = {
						kind: 'property' as const,
						key: 'score',
						rawKey: 'score',
						explicitNamespace: false,
					};
					const eq10: SearchAST = {
						type: 'PREDICATE',
						predicate: {
							kind: 'compare',
							lhs: { kind: 'subject', subject: scoreSubj },
							operator: '==',
							rhs: { kind: 'number', value: 10, raw: '10' },
						},
					};
					const neq10 = negateAST(eq10);
					const isNull: SearchAST = {
						type: 'PREDICATE',
						predicate: {
							kind: 'epistemic',
							subject: scoreSubj,
							state: 'null',
							negated: false,
						},
					};
					const isInvalid: SearchAST = {
						type: 'PREDICATE',
						predicate: {
							kind: 'epistemic',
							subject: scoreSubj,
							state: 'invalid',
							negated: false,
						},
					};
					const fourWayComplete = prepare(
						logical('OR', [eq10, neq10, isNull, isInvalid]),
						config,
						referenceTimeMs,
					);
					expect(evaluateVault(docs, fourWayComplete).matches).toEqual(docs);
					expect(oracleEvaluateVault(docs, fourWayComplete).matches).toEqual(docs);
				},
			),
		);
	});

	it('maintains differential equivalence between evaluateVault and oracleEvaluateVault across all ASTs', async () => {
		await assertProperty(
			'search/phase7__oracle-differential-equivalence',
			fc.property(queryCaseArb, ({ docs, prepared }) => {
				const actual = evaluateVault(docs, prepared);
				const expected = oracleEvaluateVault(docs, prepared);
				expect(actual.matches.map((doc) => doc.file.path)).toEqual(
					expected.matches.map((doc) => doc.file.path),
				);
				expect(actual.propertyDiagnostics).toEqual(expected.propertyDiagnostics);
				const matched = new Set(actual.matches);
				expect(actual.matches).toEqual(docs.filter((doc) => matched.has(doc)));
				expect(JSON.parse(JSON.stringify(actual))).toEqual(actual);
				expect(evaluateVault(docs, prepared)).toEqual(actual);
			}),
		);
	});
});
