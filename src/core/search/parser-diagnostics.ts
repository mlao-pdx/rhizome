import type { CstNode, ILexingError, IRecognitionException, IToken } from 'chevrotain';
import { endOfInputSpan, mergeSpans, tokenToSpan } from './ast-lowering';
import { LEGACY_SCOPE_MIGRATION_HINTS } from './collection-schema';
import { formatTildeLexError } from './parser-tilde-diagnostics';
import {
	AtQuery,
	AtThis,
	Colon,
	CompOp,
	ContainsKw,
	DottedPath,
	Identifier,
	InKw,
	InvalidMatchesNullable,
	IsKw,
	LBrace,
	LParen,
	MatchesKw,
	Minus,
	OverlapsKw,
	Percent,
	QueryReference,
	RParen,
	SearchKw,
	Slash,
	TagLiteral,
	ThisReference,
} from './tokens';
import type { SearchDiagnostic, SourceSpan } from './types';

export function offsetToSpan(input: string, offset: number, length: number): SourceSpan {
	const clampedStart = Math.max(0, Math.min(input.length, offset));
	const clampedEnd = Math.max(clampedStart, Math.min(input.length, clampedStart + length));
	let line = 1;
	let col = 1;
	for (let i = 0; i < clampedStart; i++) {
		if (input[i] === '\n') {
			line++;
			col = 1;
		} else col++;
	}
	return { startOffset: clampedStart, endOffset: clampedEnd, startLine: line, startColumn: col };
}

export function formatLexError(input: string, err: ILexingError): SearchDiagnostic {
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
	if (ch === '?') {
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: 'Unexpected "?" in query expression.',
			hint: 'Attach "?" directly to a comparison operator (e.g. "?==", "==?", "?<=", "?in", "?matches").',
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
	if (ch === '~') {
		return formatTildeLexError(input, err.offset, offsetToSpan);
	}
	return {
		code: 'SYNTAX_ERROR',
		severity: 'error',
		issue: `Unexpected character "${ch || err.message}".`,
		hint: null,
		span,
	};
}

export function detectTokenStreamMigrationErrors(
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

		if (tok.tokenType === InvalidMatchesNullable) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Right-side nullable '${tok.image}' is not supported because regular expression patterns cannot be null.`,
				hint: "Use '?matches /pattern/' to allow missing or null left-hand values.",
				span: tokenToSpan(tok, undefined, input),
			});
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
			tokens[i - 1]?.tokenType !== InKw &&
			tokens[i - 1]?.tokenType !== ContainsKw &&
			tokens[i - 1]?.tokenType !== OverlapsKw &&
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

		if (tok.tokenType === AtThis || tok.tokenType === AtQuery) {
			const isThis = tok.tokenType === AtThis;
			const rest = tok.image.slice(isThis ? 5 : 6);
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Retired '${tok.image}' syntax; ${isThis ? "host-note references now use bare 'this'" : "prior-query references now use bare 'query'"}.`,
				hint: isThis
					? rest.length > 0
						? `Use 'this' instead of '@this' (e.g. 'this${rest}').`
						: "Use 'this' instead of '@this'."
					: rest.startsWith('.') && rest.length > 1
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
			const bracketWrapped =
				i > 0 &&
				tokens[i - 1]?.image === '[' &&
				tokens.slice(i + 2).some((t) => t.image === ']');
			diagnostics.push({
				code: bracketWrapped || migrationHint ? 'SYNTAX_ERROR' : 'ERROR_UNKNOWN_SCOPE',
				severity: 'error',
				issue: bracketWrapped
					? `Bracketed "[${tok.image}: ...]" property filter syntax is retired.`
					: `Colon scope syntax "${tok.image}:" is not supported.`,
				hint: bracketWrapped
					? `Use ".prop == value" instead of "[prop: value]" (e.g. '.${tok.image} == "..."').`
					: (migrationHint ??
						`Use '.${tok.image} == "..."' or '.${tok.image} contains "..."' to filter by property "${tok.image}".`),
				span,
			});
		}
	}

	return diagnostics;
}

export function measureSyntacticDepth(cst: CstNode): number {
	const visit = (node: CstNode, depth: number): number => {
		const isDepthStep =
			node.name === 'parenthesized' ||
			node.name === 'arrayLiteral' ||
			node.name === 'subquery' ||
			(node.name === 'notExpression' && (node.children.Not?.length ?? 0) > 0);
		const nextDepth = isDepthStep ? depth + 1 : depth;
		let max = nextDepth;
		for (const elems of Object.values(node.children)) {
			for (const elem of elems) {
				if ('children' in elem) max = Math.max(max, visit(elem, nextDepth));
			}
		}
		return max;
	};
	return visit(cst, 0);
}

export function formatParseError(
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
				before.tokenType === InKw ||
				before.tokenType === ContainsKw ||
				before.tokenType === OverlapsKw)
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
		tok.tokenType === InKw ||
		tok.tokenType === ContainsKw ||
		tok.tokenType === OverlapsKw ||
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

export function buildDepthExceededDiagnostic(
	depth: number,
	maxDepth: number,
	input: string,
): SearchDiagnostic {
	return {
		code: 'SYNTAX_ERROR',
		severity: 'error',
		issue: `Query syntactic nesting depth (${depth}) exceeds the maximum allowed limit of ${maxDepth}.`,
		hint: 'Flatten deeply nested parentheses, "[...]" lists, "not" operators, or "{ ... }" subqueries.',
		span: endOfInputSpan(input),
	};
}
