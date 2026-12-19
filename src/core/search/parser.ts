import { CstParser } from 'chevrotain';
import { lowerQueryCst } from './ast-lowering';
import {
	buildDepthExceededDiagnostic,
	detectTokenStreamMigrationErrors,
	formatLexError,
	formatParseError,
	measureSyntacticDepth,
	offsetToSpan,
} from './parser-diagnostics';
import {
	ALL_TOKENS,
	And,
	BooleanLiteral,
	Colon,
	Comma,
	CompOp,
	ContainsKw,
	DateTimeLiteral,
	DotDot,
	DotSelector,
	DottedPath,
	DurationLiteral,
	GraphArrow,
	Identifier,
	InKw,
	IsKw,
	LBrace,
	LBracket,
	LParen,
	MatchesKw,
	Minus,
	Not,
	NullKw,
	NumberLiteral,
	Or,
	OverlapsKw,
	Percent,
	Plus,
	QueryReference,
	QuotedString,
	RBrace,
	RBracket,
	RegexLiteral,
	RParen,
	SearchKw,
	SearchLexer,
	Slash,
	Star,
	TagLiteral,
	ThisReference,
	WikiLinkValue,
} from './tokens';
import type { PredicateNode, SearchAST, SearchDiagnostic } from './types';

export const MAX_QUERY_LENGTH = 4096;
export const MAX_SYNTACTIC_DEPTH = 16;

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
 * Disambiguated LL(k) Chevrotain parser for the Liquid-harmonized query language.
 */
export class SearchParser extends CstParser {
	constructor() {
		super(ALL_TOKENS, { recoveryEnabled: false });
		this.performSelfAnalysis();
	}

	public query = this.RULE('query', () => {
		this.OPTION(() => this.SUBRULE(this.orExpression));
	});

	public orExpression = this.RULE('orExpression', () => {
		this.SUBRULE(this.andExpression, { LABEL: 'lhs' });
		this.MANY(() => {
			this.CONSUME(Or);
			this.SUBRULE2(this.andExpression, { LABEL: 'rhs' });
		});
	});

	public andExpression = this.RULE('andExpression', () => {
		this.SUBRULE(this.notExpression, { LABEL: 'lhs' });
		this.MANY({
			GATE: () => {
				const la1 = this.LA(1).tokenType;
				return la1 !== Plus && la1 !== Minus;
			},
			DEF: () => {
				this.OPTION(() => {
					this.CONSUME(And);
				});
				this.SUBRULE2(this.notExpression, { LABEL: 'rhs' });
			},
		});
	});

	public notExpression = this.RULE('notExpression', () => {
		this.OR([
			{
				ALT: () => {
					this.CONSUME(Not);
					this.SUBRULE(this.notExpression, { LABEL: 'operand' });
				},
			},
			{ ALT: () => this.SUBRULE(this.primary) },
		]);
	});

	public primary = this.RULE('primary', () => {
		this.OR([
			{ ALT: () => this.SUBRULE(this.tagShorthand) },
			{ ALT: () => this.SUBRULE(this.searchClause) },
			{ ALT: () => this.SUBRULE(this.clauseExpression) },
		]);
	});

	public parenthesized = this.RULE('parenthesized', () => {
		this.CONSUME(LParen);
		this.SUBRULE(this.orExpression);
		this.CONSUME(RParen);
	});

	public tagShorthand = this.RULE('tagShorthand', () => {
		this.CONSUME(TagLiteral);
	});

	public searchClause = this.RULE('searchClause', () => {
		this.CONSUME(SearchKw);
		this.CONSUME(LParen);
		this.OPTION(() => {
			this.SUBRULE(this.searchArg, { LABEL: 'firstArg' });
			this.MANY(() => {
				this.CONSUME(Comma);
				this.SUBRULE2(this.searchArg, { LABEL: 'restArgs' });
			});
		});
		this.CONSUME(RParen);
	});

	public searchArg = this.RULE('searchArg', () => {
		this.OR([
			{
				ALT: () => {
					this.CONSUME(Identifier, { LABEL: 'kwName' });
					this.OPTION(() => {
						this.CONSUME(Colon);
						this.OR2([
							{ ALT: () => this.CONSUME(BooleanLiteral, { LABEL: 'kwBool' }) },
							{
								ALT: () => {
									this.OPTION2(() => this.CONSUME(Minus, { LABEL: 'kwMinus' }));
									this.CONSUME(NumberLiteral, { LABEL: 'kwNumber' });
								},
							},
							{ ALT: () => this.CONSUME(QuotedString, { LABEL: 'kwInvalidVal' }) },
							{ ALT: () => this.CONSUME2(Identifier, { LABEL: 'kwInvalidVal' }) },
							{ ALT: () => this.CONSUME(NullKw, { LABEL: 'kwInvalidVal' }) },
						]);
					});
				},
			},
			{ ALT: () => this.CONSUME2(QuotedString, { LABEL: 'phrase' }) },
			{ ALT: () => this.CONSUME(TagLiteral, { LABEL: 'tag' }) },
		]);
	});

	public clauseExpression = this.RULE('clauseExpression', () => {
		this.SUBRULE(this.additiveExpr, { LABEL: 'lhs' });
		this.OPTION(() => {
			this.OR([
				{
					ALT: () => {
						this.CONSUME(GraphArrow);
						this.SUBRULE(this.graphTarget);
					},
				},
				{ ALT: () => this.SUBRULE(this.subquery, { LABEL: 'collectionBlock' }) },
				{ ALT: () => this.SUBRULE(this.epistemicTail) },
				{ ALT: () => this.SUBRULE(this.comparisonTail) },
			]);
		});
	});

	public subject = this.RULE('subject', () => {
		this.OR([
			{ ALT: () => this.CONSUME(DotSelector) },
			{ ALT: () => this.CONSUME(DottedPath) },
			{ ALT: () => this.CONSUME(Identifier) },
		]);
	});

	public epistemicTail = this.RULE('epistemicTail', () => {
		this.CONSUME(IsKw);
		this.OPTION(() => {
			this.CONSUME(Not);
		});
		this.OR([
			{ ALT: () => this.CONSUME(NullKw) },
			{ ALT: () => this.CONSUME(Identifier, { LABEL: 'stateWord' }) },
		]);
	});

	public comparisonTail = this.RULE('comparisonTail', () => {
		this.OR([
			{ ALT: () => this.CONSUME(CompOp) },
			{ ALT: () => this.CONSUME(InKw) },
			{ ALT: () => this.CONSUME(ContainsKw) },
			{ ALT: () => this.CONSUME(OverlapsKw) },
			{ ALT: () => this.CONSUME(MatchesKw) },
		]);
		this.SUBRULE(this.additiveExpr, { LABEL: 'rhs' });
	});

	public additiveExpr = this.RULE('additiveExpr', () => {
		this.SUBRULE(this.multiplicativeExpr, { LABEL: 'first' });
		this.MANY(() => {
			this.OR([
				{ ALT: () => this.CONSUME(Plus, { LABEL: 'ops' }) },
				{ ALT: () => this.CONSUME(Minus, { LABEL: 'ops' }) },
			]);
			this.SUBRULE2(this.multiplicativeExpr, { LABEL: 'rest' });
		});
	});

	public multiplicativeExpr = this.RULE('multiplicativeExpr', () => {
		this.SUBRULE(this.rangeAtom, { LABEL: 'first' });
		this.MANY(() => {
			this.OR([
				{ ALT: () => this.CONSUME(Star, { LABEL: 'ops' }) },
				{ ALT: () => this.CONSUME(Slash, { LABEL: 'ops' }) },
				{ ALT: () => this.CONSUME(Percent, { LABEL: 'ops' }) },
			]);
			this.SUBRULE2(this.rangeAtom, { LABEL: 'rest' });
		});
	});

	public rangeAtom = this.RULE('rangeAtom', () => {
		this.SUBRULE(this.unaryScalarExpr, { LABEL: 'lhs' });
		this.OPTION(() => {
			this.CONSUME(DotDot);
			this.SUBRULE2(this.unaryScalarExpr, { LABEL: 'rhs' });
		});
	});

	public unaryScalarExpr = this.RULE('unaryScalarExpr', () => {
		this.OR([
			{
				ALT: () => {
					this.OR2([
						{ ALT: () => this.CONSUME(Minus, { LABEL: 'sign' }) },
						{ ALT: () => this.CONSUME(Plus, { LABEL: 'sign' }) },
					]);
					this.SUBRULE(this.unaryScalarExpr, { LABEL: 'operand' });
				},
			},
			{ ALT: () => this.SUBRULE(this.scalarAtom, { LABEL: 'atom' }) },
		]);
	});

	public arrayLiteral = this.RULE('arrayLiteral', () => {
		this.CONSUME(LBracket);
		this.OPTION(() => {
			this.SUBRULE(this.additiveExpr, { LABEL: 'firstElem' });
			this.MANY({
				GATE: () => this.LA(2).tokenType !== RBracket,
				DEF: () => {
					this.CONSUME(Comma);
					this.SUBRULE2(this.additiveExpr, { LABEL: 'restElems' });
				},
			});
			this.OPTION2(() => {
				this.CONSUME2(Comma, { LABEL: 'trailingComma' });
			});
		});
		this.CONSUME(RBracket);
	});

	public scalarAtom = this.RULE('scalarAtom', () => {
		this.OR([
			{ ALT: () => this.SUBRULE(this.parenthesized) },
			{ ALT: () => this.SUBRULE(this.arrayLiteral) },
			{ ALT: () => this.SUBRULE(this.subject) },
			{ ALT: () => this.CONSUME(NullKw) },
			{ ALT: () => this.CONSUME(BooleanLiteral) },
			{ ALT: () => this.CONSUME(DurationLiteral) },
			{ ALT: () => this.CONSUME(NumberLiteral) },
			{ ALT: () => this.CONSUME(DateTimeLiteral) },
			{ ALT: () => this.CONSUME(QuotedString) },
			{ ALT: () => this.CONSUME(RegexLiteral) },
			{ ALT: () => this.CONSUME(WikiLinkValue) },
			{ ALT: () => this.CONSUME(ThisReference) },
			{ ALT: () => this.CONSUME(QueryReference) },
		]);
	});

	public graphTarget = this.RULE('graphTarget', () => {
		this.OR([
			{ ALT: () => this.SUBRULE(this.subquery) },
			{ ALT: () => this.CONSUME(QueryReference) },
			{ ALT: () => this.CONSUME(ThisReference) },
		]);
	});

	public subquery = this.RULE('subquery', () => {
		this.CONSUME(LBrace);
		this.OPTION(() => {
			this.SUBRULE(this.orExpression);
		});
		this.CONSUME(RBrace);
	});
}

const sharedParser = new SearchParser();

/**
 * Lexes, parses, checks resource limits, and lowers `input` into a `SearchAST`.
 */
export function parseAndLowerQuery(input: string): InternalParseAndLowerResult {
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

/**
 * Public parser entry point returning `{ ast, diagnostics }`.
 */
export function parseQuery(input: string): ParseQueryResult {
	const res = parseAndLowerQuery(input);
	return { ast: res.ast, diagnostics: res.diagnostics };
}
