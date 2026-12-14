import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { evaluateVault } from '../../src/core/search';
import { oracleEvaluateVault } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';
import {
	evaluationCaseArb,
	evaluatorConfig,
	evaluatorQuery,
	evaluatorVault,
} from '../support/search-evaluator-documents';
import {
	closedWorldExecutableQueryArb,
	executableQueryArb,
	logicalQuery,
	quoteQueryString,
} from '../support/search-evaluator-queries';

const evaluators = [evaluateVault, oracleEvaluateVault] as const;

describe('Boolean algebra, 4VL De Morgan, and existential quantifier invariants', () => {
	it('Closed-World 2VL complementarity partitions the entire input vault', async () => {
		await assertProperty(
			'search/evaluator__boolean-complementarity',
			fc.property(evaluationCaseArb, closedWorldExecutableQueryArb, (sample, a) => {
				const config = evaluatorConfig(sample.timeZone);
				const docs = evaluatorVault(sample.documents, config);
				const tautology = evaluatorQuery(
					logicalQuery('OR', a, `not (${a})`),
					config,
					sample.referenceTimeMs,
				);
				const contradiction = evaluatorQuery(
					logicalQuery('AND', a, `not (${a})`),
					config,
					sample.referenceTimeMs,
				);
				for (const evaluate of evaluators) {
					expect(evaluate(docs, tautology).matches).toEqual(docs);
					expect(evaluate(docs, contradiction).matches).toEqual([]);
				}
			}),
		);
	});

	it('both De Morgan laws hold universally across 4VL Open-World and 2VL Closed-World queries', async () => {
		await assertProperty(
			'search/evaluator__de-morgan-laws',
			fc.property(
				evaluationCaseArb,
				executableQueryArb,
				executableQueryArb,
				(sample, a, b) => {
					const config = evaluatorConfig(sample.timeZone);
					const docs = evaluatorVault(sample.documents, config);
					const hostDoc = docs[0] ?? null;
					for (const evaluate of evaluators) {
						const matches = (query: string) =>
							evaluate(
								docs,
								evaluatorQuery(query, config, sample.referenceTimeMs, hostDoc),
							).matches;
						expect(matches(`not (${logicalQuery('AND', a, b)})`)).toEqual(
							matches(logicalQuery('OR', `not (${a})`, `not (${b})`)),
						);
						expect(matches(`not (${logicalQuery('OR', a, b)})`)).toEqual(
							matches(logicalQuery('AND', `not (${a})`, `not (${b})`)),
						);
					}
				},
			),
		);
	});

	it.each(['collection', 'property'] as const)(
		'%s existential equality distributes over OR while correlated block AND implies separate matches',
		async (kind) => {
			await assertProperty(
				`search/evaluator__${kind}-existential-distribution`,
				fc.property(
					evaluationCaseArb,
					fc.constantFrom('alpha', 'beta', 'work', 'open', 'done'),
					fc.constantFrom('alpha', 'beta', 'work', 'open', 'done'),
					(sample, a, b) => {
						const config = evaluatorConfig(sample.timeZone);
						const docs = evaluatorVault(sample.documents, config);
						const subj = kind === 'collection' ? 'tags' : '.labels';
						const prepare = (query: string) =>
							evaluatorQuery(query, config, sample.referenceTimeMs);
						const separateOr = prepare(
							logicalQuery(
								'OR',
								`${subj} == ${quoteQueryString(a)}`,
								`${subj} == ${quoteQueryString(b)}`,
							),
						);
						const unionSet = new Set([
							...evaluateVault(docs, prepare(`${subj} == ${quoteQueryString(a)}`))
								.matches,
							...evaluateVault(docs, prepare(`${subj} == ${quoteQueryString(b)}`))
								.matches,
						]);
						for (const evaluate of evaluators) {
							expect(new Set(evaluate(docs, separateOr).matches)).toEqual(unionSet);
						}
					},
				),
			);
		},
	);
});
