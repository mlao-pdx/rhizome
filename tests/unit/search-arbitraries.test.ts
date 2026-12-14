import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	compileQuery,
	evaluateVault,
	MAX_QUERY_LENGTH,
	MAX_SYNTACTIC_DEPTH,
	normalizeAST,
	parseQuery,
	type SearchAST,
} from '../../src/core/search';
import { oracleEvaluateVault } from '../helpers/oracle';
import { booleanAlgebraASTs, boundedCompositionsArb, logicalAST } from '../support/search-algebra';
import { printableExecutableAstArb } from '../support/search-arbitraries';
import {
	documentInputArb,
	evaluatorConfig,
	evaluatorQuery,
	evaluatorVault,
} from '../support/search-evaluator-documents';
import { computeSyntacticDepth, printAST } from '../support/search-printer';

const REFERENCE_TIME_MS = Date.parse('2026-10-22T15:30:00.000Z');

describe('printable executable AST generator', () => {
	it('samples only bounded executable Liquid-harmonized queries', () => {
		const config = evaluatorConfig('America/New_York');
		const samples = fc.sample(printableExecutableAstArb(config, REFERENCE_TIME_MS), {
			numRuns: 200,
			seed: 7,
		});
		for (const ast of samples) {
			const query = printAST(ast);
			expect(query.length).toBeLessThanOrEqual(MAX_QUERY_LENGTH);
			expect(computeSyntacticDepth(ast)).toBeLessThanOrEqual(MAX_SYNTACTIC_DEPTH);
			expect(compileQuery(query, config, REFERENCE_TIME_MS).executable).toBe(true);
		}
	});

	it('round-trips string collection comparison ASTs through the printer and parser', () => {
		for (const operator of ['==', '!=', '<', '>', '<=', '>=', 'contains'] as const) {
			const ast: SearchAST = {
				type: 'PREDICATE',
				predicate: {
					kind: 'compare',
					lhs: {
						kind: 'subject',
						subject: { kind: 'string_collection', collection: 'tags' },
					},
					operator,
					rhs: { kind: 'string', value: 'work', quoted: true, raw: '"work"' },
				},
			};
			const printed = printAST(ast);
			expect(printed).toBe(`tags ${operator} "work"`);
			const parsed = parseQuery(printed);
			expect(parsed.diagnostics).toEqual([]);
			expect(normalizeAST(parsed.ast!)).toEqual(normalizeAST(ast));
			expect(
				compileQuery(printed, evaluatorConfig('UTC'), REFERENCE_TIME_MS).executable,
			).toBe(true);
		}
	});

	it('preserves multi-entry property existential OR and separate AND semantics', () => {
		const config = evaluatorConfig('UTC');
		const input = fc.sample(documentInputArb, { numRuns: 1, seed: 7 })[0]!;
		const docs = evaluatorVault(
			[
				{
					...input,
					cacheMissing: false,
					frontmatter: [['labels', ['alpha', 'beta']]],
					inline: [],
				},
			],
			config,
		);
		const pred = (val: string): SearchAST => ({
			type: 'PREDICATE',
			predicate: {
				kind: 'compare',
				lhs: {
					kind: 'subject',
					subject: {
						kind: 'property',
						key: 'labels',
						rawKey: 'labels',
						explicitNamespace: false,
					},
				},
				operator: '==',
				rhs: { kind: 'string', value: val, quoted: true, raw: `"${val}"` },
			},
		});
		const separateOr = logicalAST('OR', [pred('alpha'), pred('gamma')]);
		const separateAnd = logicalAST('AND', [pred('alpha'), pred('beta')]);
		const prepare = (ast: SearchAST) =>
			evaluatorQuery(printAST(ast), config, REFERENCE_TIME_MS);
		for (const evaluate of [evaluateVault, oracleEvaluateVault]) {
			expect(evaluate(docs, prepare(separateOr)).matches).toEqual(docs);
			expect(evaluate(docs, prepare(separateAnd)).matches).toEqual(docs);
		}
	});

	it.each(['length', 'depth'] as const)(
		'rejects algebra compositions exceeding the %s limit despite valid operands',
		(limit) => {
			const config = evaluatorConfig('UTC');
			const leaf = (value: string): SearchAST => ({
				type: 'PREDICATE',
				predicate: {
					kind: 'compare',
					lhs: {
						kind: 'subject',
						subject: {
							kind: 'file_field',
							field: 'basename',
							rawPath: 'file.basename',
						},
					},
					operator: 'contains',
					rhs: { kind: 'string', value, quoted: true, raw: JSON.stringify(value) },
				},
			});
			const safe = leaf('work');
			let oversized = leaf('x'.repeat(MAX_QUERY_LENGTH / 2));
			if (limit === 'depth') {
				oversized = safe;
				for (let depth = 0; depth < MAX_SYNTACTIC_DEPTH; depth++) {
					oversized = { type: 'NOT', child: oversized };
				}
			}
			expect(compileQuery(printAST(oversized), config, REFERENCE_TIME_MS).executable).toBe(
				true,
			);
			const invalid = booleanAlgebraASTs(oversized, safe);
			expect(
				Object.values(invalid).some(
					(ast) => !compileQuery(printAST(ast), config, REFERENCE_TIME_MS).executable,
				),
			).toBe(true);
			const valid = booleanAlgebraASTs(safe, safe);
			const samples = fc.sample(boundedCompositionsArb(fc.constantFrom(invalid, valid)), {
				numRuns: 20,
				seed: 7,
			});
			for (const asts of samples) {
				expect(asts).toBe(valid);
				for (const ast of Object.values(asts)) {
					expect(printAST(ast).length).toBeLessThanOrEqual(MAX_QUERY_LENGTH);
					expect(computeSyntacticDepth(ast)).toBeLessThanOrEqual(MAX_SYNTACTIC_DEPTH);
					expect(compileQuery(printAST(ast), config, REFERENCE_TIME_MS).executable).toBe(
						true,
					);
				}
			}
		},
	);
});
