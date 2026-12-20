import { lowerQueryCst } from './ast-lowering';
import {
	buildDepthExceededDiagnostic,
	detectTokenStreamMigrationErrors,
	formatLexError,
	formatParseError,
	measureSyntacticDepth,
	offsetToSpan,
} from './parser-diagnostics';
import { MAX_QUERY_LENGTH, MAX_SYNTACTIC_DEPTH, type SearchParser } from './parser';
import { SearchLexer } from './tokens';
import type { PredicateNode, SearchAST, SearchDiagnostic } from './types';

export interface ParseQueryResult {
	readonly ast: SearchAST | null;
	readonly diagnostics: SearchDiagnostic[];
}

export interface InternalParseAndLowerResult {
	readonly ast: SearchAST | null;
	readonly diagnostics: SearchDiagnostic[];
	readonly invalidPredicateNodes: ReadonlySet<PredicateNode>;
}

/**
 * Lexes, parses, checks resource limits, and lowers `input` into a `SearchAST`.
 */
export function runParseAndLowerQuery(
	sharedParser: SearchParser,
	input: string,
): InternalParseAndLowerResult {
	if (input.length > MAX_QUERY_LENGTH) {
		return {
			ast: null,
			diagnostics: [
				{
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Query length (${input.length} characters) exceeds the maximum allowed limit of ${MAX_QUERY_LENGTH} characters.`,
					hint: 'Split or simplify the query expression.',
					span: offsetToSpan(input, MAX_QUERY_LENGTH, input.length - MAX_QUERY_LENGTH),
				},
			],
			invalidPredicateNodes: new Set(),
		};
	}

	const lexResult = SearchLexer.tokenize(input);
	if (lexResult.errors.length > 0) {
		return {
			ast: null,
			diagnostics: lexResult.errors.map((e) => formatLexError(input, e)),
			invalidPredicateNodes: new Set(),
		};
	}

	if (lexResult.tokens.length === 0) {
		return {
			ast: { type: 'MATCH_ALL' },
			diagnostics: [],
			invalidPredicateNodes: new Set(),
		};
	}

	const migrationErrors = detectTokenStreamMigrationErrors(lexResult.tokens, input);
	if (migrationErrors.length > 0) {
		return {
			ast: null,
			diagnostics: migrationErrors,
			invalidPredicateNodes: new Set(),
		};
	}

	sharedParser.input = lexResult.tokens;
	const cst = sharedParser.query();
	if (sharedParser.errors.length > 0) {
		return {
			ast: null,
			diagnostics: sharedParser.errors.map((e) =>
				formatParseError(e, lexResult.tokens, input),
			),
			invalidPredicateNodes: new Set(),
		};
	}

	const depth = measureSyntacticDepth(cst);
	if (depth > MAX_SYNTACTIC_DEPTH) {
		return {
			ast: null,
			diagnostics: [buildDepthExceededDiagnostic(depth, MAX_SYNTACTIC_DEPTH, input)],
			invalidPredicateNodes: new Set(),
		};
	}

	const lowered = lowerQueryCst(cst, input);
	const hasErrors = lowered.diagnostics.some((d) => d.severity === 'error');
	return {
		ast: hasErrors ? null : lowered.ast,
		diagnostics: lowered.diagnostics,
		invalidPredicateNodes: lowered.invalidPredicateNodes,
	};
}
