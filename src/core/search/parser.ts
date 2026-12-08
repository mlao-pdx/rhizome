import {
	CstParser,
	type CstNode,
	type ILexingError,
	type IRecognitionException,
	type IToken,
} from 'chevrotain';
import { endOfInputSpan, lowerQueryCst, mergeSpans, tokenToSpan } from './ast-lowering';
import { LEGACY_SCOPE_MIGRATION_HINTS } from './collection-schema';
import {
	ALL_TOKENS,
	And,
	AtQuery,
	AtThis,
	BooleanLiteral,
	Colon,
	Comma,
	CompOp,
	ContainsKw,
	DateTimeLiteral,
	DotSelector,
	DottedPath,
	DurationLiteral,
	GraphArrow,
	Identifier,
	IsKw,
	LBrace,
	LParen,
	MatchesKw,
	Minus,
	Not,
	NullKw,
	NumberLiteral,
	Or,
	Percent,
	Plus,
	QueryReference,
	QuotedString,
	RBrace,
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
import type { PredicateNode, SearchAST, SearchDiagnostic, SourceSpan } from './types';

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
 * Disambiguated LL(k) Chevrotain parser for the 6-level Liquid-harmonized query language.
 */
export class SearchParser extends CstParser {
	constructor() {
		super(ALL_TOKENS, { recoveryEnabled: false });
		this.performSelfAnalysis();
	}

	public query = this.RULE('query', () => {
		this.OPTION(() => {
			this.SUBRULE(this.orExpression);
		});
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
					this.CONSUME(Colon);
					this.OR2([
						{
							ALT: () => {
								this.OPTION(() => {
									this.CONSUME(Minus, { LABEL: 'kwMinus' });
								});
								this.CONSUME(NumberLiteral, { LABEL: 'kwNumber' });
							},
						},
						{ ALT: () => this.CONSUME(QuotedString, { LABEL: 'kwInvalidVal' }) },
						{ ALT: () => this.CONSUME2(Identifier, { LABEL: 'kwInvalidVal' }) },
						{ ALT: () => this.CONSUME(BooleanLiteral, { LABEL: 'kwInvalidVal' }) },
					]);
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
			{ ALT: () => this.CONSUME(ContainsKw) },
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
		this.SUBRULE(this.unaryScalarExpr, { LABEL: 'first' });
		this.MANY(() => {
			this.OR([
				{ ALT: () => this.CONSUME(Star, { LABEL: 'ops' }) },
				{ ALT: () => this.CONSUME(Slash, { LABEL: 'ops' }) },
				{ ALT: () => this.CONSUME(Percent, { LABEL: 'ops' }) },
			]);
			this.SUBRULE2(this.unaryScalarExpr, { LABEL: 'rest' });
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

	public scalarAtom = this.RULE('scalarAtom', () => {
		this.OR([
			{ ALT: () => this.SUBRULE(this.parenthesized) },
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

function offsetToSpan(input: string, offset: number, length: number): SourceSpan {
	const clampedStart = Math.max(0, Math.min(input.length, offset));
	const clampedEnd = Math.max(clampedStart, Math.min(input.length, clampedStart + length));
	let line = 1;
	let col = 1;
	for (let i = 0; i < clampedStart; i++) {
		if (input[i] === '\n') {
			line++;
			col = 1;
		} else {
			col++;
		}
	}
	return { startOffset: clampedStart, endOffset: clampedEnd, startLine: line, startColumn: col };
}

function formatLexError(input: string, err: ILexingError): SearchDiagnostic {
	const ch = input[err.offset] ?? '';
	const span = offsetToSpan(input, err.offset, Math.max(1, err.length));

	const commentMatch = /\{%-?\s*(?:comment|endcomment)(?![a-zA-Z0-9_-])/.exec(input);
	if (commentMatch && commentMatch.index <= err.offset) {
		const closePct = input.indexOf('%}', commentMatch.index + 2);
		const tagLen = closePct !== -1 ? closePct + 2 - commentMatch.index : commentMatch[0].length;
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: "Block '{% comment %}...{% endcomment %}' comments are retired in queries.",
			hint: "Use inline '{% # ... %}' comments instead.",
			span: offsetToSpan(input, commentMatch.index, tagLen),
		};
	}

	if (ch === '[' || ch === ']') {
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: 'Bracket property syntax "[...]" has been retired.',
			hint: 'Use ".prop == value", ".prop is not null", or ".(Classifier)" instead.',
			span,
		};
	}
	if (ch === '!') {
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: 'Prefix "!" negation is not supported.',
			hint: 'Use lowercase "not ..." instead of "!".',
			span,
		};
	}
	if (ch === '=') {
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: 'Single "=" is not supported in query comparisons.',
			hint: 'Use "==" for equality comparison (e.g. \'.status == "done"\').',
			span,
		};
	}
	if (ch === '"' || ch === "'") {
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Unclosed ${ch === '"' ? 'double' : 'single'}-quoted string literal.`,
			hint: `Add a matching closing ${ch} before the end of the line.`,
			span,
		};
	}
	return {
		code: 'SYNTAX_ERROR',
		severity: 'error',
		issue: `Unexpected character "${ch || err.message}".`,
		hint: null,
		span,
	};
}

function detectTokenStreamMigrationErrors(
	tokens: readonly IToken[],
	input: string,
): SearchDiagnostic[] {
	const diagnostics: SearchDiagnostic[] = [];
	let searchParenDepth = 0;

	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i]!;
		if (tok.tokenType === SearchKw && tokens[i + 1]?.tokenType === LParen) {
			searchParenDepth = 1;
			i++;
			continue;
		}
		if (searchParenDepth > 0) {
			if (tok.tokenType === LParen) searchParenDepth++;
			else if (tok.tokenType === RParen) searchParenDepth--;
			continue;
		}

		if (
			tok.tokenType === Minus &&
			tokens[i + 1]?.tokenType === TagLiteral &&
			(tok.endOffset ?? tok.startOffset) + 1 === tokens[i + 1]!.startOffset
		) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: 'Prefix "-" negation is not supported.',
				hint: `Use lowercase "not ..." instead of "-" (e.g. "not ${tokens[i + 1]!.image}").`,
				span: mergeSpans(
					tokenToSpan(tok, undefined, input),
					tokenToSpan(tokens[i + 1], undefined, input),
				),
			});
			continue;
		}

		if (
			tok.tokenType === Identifier &&
			(tok.image === 'AND' || tok.image === 'OR' || tok.image === 'NOT') &&
			tokens[i - 1]?.tokenType !== CompOp &&
			tokens[i - 1]?.tokenType !== ContainsKw &&
			tokens[i - 1]?.tokenType !== IsKw
		) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Uppercase "${tok.image}" is not supported.`,
				hint: `Use lowercase "${tok.image.toLowerCase()}" instead.`,
				span: tokenToSpan(tok, undefined, input),
			});
			continue;
		}

		if (tok.tokenType === AtThis) {
			const rest = tok.image.slice(5);
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Retired '${tok.image}' syntax; host-note references now use bare 'this'.`,
				hint:
					rest.length > 0
						? `Use 'this' instead of '@this' (e.g. 'this${rest}').`
						: "Use 'this' instead of '@this'.",
				span: tokenToSpan(tok, undefined, input),
			});
			continue;
		}

		if (tok.tokenType === AtQuery) {
			const rest = tok.image.slice(6);
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Retired '${tok.image}' syntax; prior-query references now use bare 'query'.`,
				hint:
					rest.startsWith('.') && rest.length > 1
						? `Use 'query.<name>' instead of '@query.<name>' (e.g. 'query${rest}').`
						: "Use 'query.<name>' instead of '@query.<name>'.",
				span: tokenToSpan(tok, undefined, input),
			});
			continue;
		}

		if (
			tok.tokenType === LBrace &&
			tokens[i + 1]?.tokenType === Percent &&
			(tok.endOffset ?? tok.startOffset) + 1 === tokens[i + 1]!.startOffset
		) {
			const pctTok = tokens[i + 1]!;
			const tailAfterPct = input.slice((pctTok.endOffset ?? pctTok.startOffset) + 1);
			if (/^-?\s*(?:comment|endcomment)(?![a-zA-Z0-9_-])/.test(tailAfterPct)) {
				const closePct = input.indexOf('%}', tok.startOffset + 2);
				const tagLen = closePct !== -1 ? closePct + 2 - tok.startOffset : 2;
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: "Block '{% comment %}...{% endcomment %}' comments are retired in queries.",
					hint: "Use inline '{% # ... %}' comments instead.",
					span: offsetToSpan(input, tok.startOffset, tagLen),
				});
				if (closePct !== -1) {
					while (i + 1 < tokens.length && tokens[i + 1]!.startOffset < closePct + 2) {
						i++;
					}
				}
				continue;
			}
		}

		if (
			(tok.tokenType === Identifier ||
				tok.tokenType === DottedPath ||
				tok.tokenType === ThisReference ||
				tok.tokenType === QueryReference) &&
			tokens[i + 1]?.tokenType === Colon
		) {
			const colonTok = tokens[i + 1]!;
			const span = mergeSpans(
				tokenToSpan(tok, undefined, input),
				tokenToSpan(colonTok, undefined, input),
			);
			const lower = tok.image.toLowerCase();
			const migrationHint = LEGACY_SCOPE_MIGRATION_HINTS[lower];
			diagnostics.push({
				code: migrationHint ? 'SYNTAX_ERROR' : 'ERROR_UNKNOWN_SCOPE',
				severity: 'error',
				issue: `Colon scope syntax "${tok.image}:" is not supported.`,
				hint:
					migrationHint ??
					`Use '.${tok.image} == "..."' or '.${tok.image} contains "..."' to filter by property "${tok.image}".`,
				span,
			});
		}
	}

	return diagnostics;
}

function measureSyntacticDepth(cst: CstNode): number {
	const visit = (node: CstNode, depth: number): number => {
		let nextDepth = depth;
		if (
			node.name === 'parenthesized' ||
			node.name === 'subquery' ||
			(node.name === 'notExpression' && (node.children.Not?.length ?? 0) > 0)
		) {
			nextDepth = depth + 1;
		}
		let max = nextDepth;
		for (const elems of Object.values(node.children)) {
			for (const elem of elems) {
				if ('children' in elem) {
					const d = visit(elem, nextDepth);
					if (d > max) max = d;
				}
			}
		}
		return max;
	};
	return visit(cst, 0);
}

function formatParseError(
	err: IRecognitionException,
	tokens: readonly IToken[],
	input: string,
): SearchDiagnostic {
	const tok = err.token;
	const prevTok = tokens[tokens.length - 1];
	const span = tokenToSpan(tok, prevTok, input);

	if (tok.tokenType === Slash) {
		const idx = tokens.indexOf(tok);
		const before = idx > 0 ? tokens[idx - 1] : undefined;
		if (
			before &&
			(before.tokenType === MatchesKw ||
				before.tokenType === CompOp ||
				before.tokenType === ContainsKw)
		) {
			return {
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: 'Unclosed or empty regular expression literal.',
				hint: 'Close a non-empty pattern with "/" (e.g. \'matches /pattern/i\') or wrap literal text in quotes.',
				span,
			};
		}
	}

	if (
		tok.tokenType === CompOp ||
		tok.tokenType === ContainsKw ||
		tok.tokenType === MatchesKw ||
		tok.tokenType === IsKw
	) {
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Unexpected comparison operator "${tok.image}" (comparisons cannot be chained).`,
			hint: 'Join separate comparisons with "and" (e.g. ".x >= 1 and .x <= 10").',
			span,
		};
	}

	const found = tok.image ? `"${tok.image}"` : 'end of query';
	return {
		code: 'SYNTAX_ERROR',
		severity: 'error',
		issue: `Unexpected ${found} in query expression.`,
		hint: err.message || null,
		span,
	};
}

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
			diagnostics: [
				{
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Query syntactic nesting depth (${depth}) exceeds the maximum allowed limit of ${MAX_SYNTACTIC_DEPTH}.`,
					hint: 'Flatten deeply nested parentheses, "not" operators, or "{ ... }" subqueries.',
					span: endOfInputSpan(input),
				},
			],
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
