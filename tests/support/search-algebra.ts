import * as fc from 'fast-check';
import { MAX_QUERY_LENGTH, MAX_SYNTACTIC_DEPTH, type SearchAST } from '../../src/core/search';
import { computeSyntacticDepth, printAST } from './search-printer';

export function logicalAST(operator: 'AND' | 'OR', children: SearchAST[]): SearchAST {
	return { type: 'LOGICAL', operator, children };
}

export function negateAST(child: SearchAST): SearchAST {
	return { type: 'NOT', child };
}

export function booleanAlgebraASTs(a: SearchAST, b: SearchAST) {
	return {
		tautology: logicalAST('OR', [a, negateAST(a)]),
		contradiction: logicalAST('AND', [a, negateAST(a)]),
		notAnd: negateAST(logicalAST('AND', [a, b])),
		orNot: logicalAST('OR', [negateAST(a), negateAST(b)]),
		notOr: negateAST(logicalAST('OR', [a, b])),
		andNot: logicalAST('AND', [negateAST(a), negateAST(b)]),
	};
}

export function boundedCompositionsArb<T extends Record<string, SearchAST>>(
	arbitrary: fc.Arbitrary<T>,
): fc.Arbitrary<T> {
	return arbitrary.filter((asts) =>
		Object.values(asts).every(
			(ast) =>
				printAST(ast).length <= MAX_QUERY_LENGTH &&
				computeSyntacticDepth(ast) <= MAX_SYNTACTIC_DEPTH,
		),
	);
}
