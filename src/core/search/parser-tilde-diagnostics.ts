import type { IToken } from 'chevrotain';
import { tokenToSpan } from './subject-lowering';
import { Comma, RBracket } from './tokens';
import type { SearchDiagnostic, SourceSpan } from './types';

export function formatTrailingArrayCommaDiag(
	tok: IToken,
	tokens: readonly IToken[],
	input: string,
): SearchDiagnostic | null {
	if (tok.tokenType !== RBracket) return null;
	const idx = tokens.indexOf(tok);
	const before = idx > 0 ? tokens[idx - 1] : undefined;
	if (!before || before.tokenType !== Comma) return null;
	return {
		code: 'SYNTAX_ERROR',
		severity: 'error',
		issue: 'Trailing comma is not allowed before "]" in array literal.',
		hint: 'Remove the trailing comma before "]".',
		span: tokenToSpan(before, undefined, input),
	};
}

export function formatTildeLexError(
	input: string,
	offset: number,
	offsetToSpan: (inp: string, off: number, len: number) => SourceSpan,
): SearchDiagnostic {
	if (input[offset + 1] === '~') {
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: 'Consecutive "~~" tildes are not valid in uncertain ranges.',
			hint: "Use single outer tildes '~low, high~' for uncertain ranges.",
			span: offsetToSpan(input, offset, 2),
		};
	}
	let lineEnd = input.length;
	for (let i = offset + 1; i < input.length; i++) {
		const c = input[i]!;
		if (c === '\n' || c === '\r') {
			lineEnd = i;
			break;
		}
		if (c === '}' && input[i - 1] === '%') {
			lineEnd = i - 1;
			break;
		}
	}
	const slice = input.slice(offset, lineEnd);
	const doubleCloseIdx = slice.indexOf('~~', 1);
	if (doubleCloseIdx !== -1) {
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: 'Consecutive "~~" closing tildes are not valid in uncertain ranges.',
			hint: "Use single outer tildes '~low, high~' for uncertain ranges.",
			span: offsetToSpan(input, offset + doubleCloseIdx, 2),
		};
	}
	return {
		code: 'SYNTAX_ERROR',
		severity: 'error',
		issue: `Unclosed uncertain literal "${slice}".`,
		hint: "Close the uncertain range with a single trailing '~', such as '~10, 20~'.",
		span: offsetToSpan(input, offset, Math.max(1, lineEnd - offset)),
	};
}

export function formatAtScopeOrExportDiag(
	image: string,
	kind: 'export' | 'this' | 'query',
	span: SourceSpan,
): SearchDiagnostic {
	if (kind === 'export') {
		return {
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `'${image}' is not allowed inside '{% query %}': queries are read-only.`,
			hint: "Declare exports at the top level of a codeblock with '{% export ... %}' and read them with '@import.<ExportPath>'.",
			span,
		};
	}
	const isThis = kind === 'this';
	const rest = image.slice(isThis ? 5 : 6);
	return {
		code: 'SYNTAX_ERROR',
		severity: 'error',
		issue: `Retired '${image}' syntax; ${isThis ? "host-note references now use bare 'this'" : "prior-query references now use bare 'query'"}.`,
		hint: isThis
			? rest.length > 0
				? `Use 'this' instead of '@this' (e.g. 'this${rest}').`
				: "Use 'this' instead of '@this'."
			: rest.startsWith('.') && rest.length > 1
				? `Use 'query.<name>' instead of '@query.<name>' (e.g. 'query${rest}').`
				: "Use 'query.<name>' instead of '@query.<name>'.",
		span,
	};
}
