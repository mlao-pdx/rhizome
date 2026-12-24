import type { CstElement, CstNode, IToken } from 'chevrotain';
import type { SourceSpan } from './types';

export function asCstNodes(elems: CstElement[] | undefined): CstNode[] {
	return (elems ?? []) as CstNode[];
}

export function asCstTokens(elems: CstElement[] | undefined): IToken[] {
	return (elems ?? []) as IToken[];
}

export function endOfInputSpan(input: string): SourceSpan {
	let line = 1;
	let col = 1;
	for (let i = 0; i < input.length; i++) {
		if (input[i] === '\n') {
			line++;
			col = 1;
		} else {
			col++;
		}
	}
	return {
		startOffset: input.length,
		endOffset: input.length,
		startLine: line,
		startColumn: col,
	};
}

export function tokenToSpan(
	token: IToken | undefined,
	fallbackToken?: IToken,
	input = '',
): SourceSpan {
	const isValid = (t: IToken | undefined): t is IToken =>
		Boolean(t && Number.isSafeInteger(t.startOffset) && t.startOffset >= 0);
	const tok = isValid(token) ? token : isValid(fallbackToken) ? fallbackToken : undefined;
	if (!tok) return endOfInputSpan(input);
	const startOffset = tok.startOffset;
	const rawEnd =
		tok.endOffset !== undefined && Number.isSafeInteger(tok.endOffset) && tok.endOffset >= 0
			? tok.endOffset + 1
			: startOffset + tok.image.length;
	return {
		startOffset,
		endOffset: Math.max(startOffset, rawEnd),
		startLine:
			tok.startLine !== undefined && Number.isSafeInteger(tok.startLine) && tok.startLine >= 1
				? tok.startLine
				: 1,
		startColumn:
			tok.startColumn !== undefined &&
			Number.isSafeInteger(tok.startColumn) &&
			tok.startColumn >= 1
				? tok.startColumn
				: 1,
	};
}

export function mergeSpans(start: SourceSpan, end: SourceSpan): SourceSpan {
	return {
		startOffset: start.startOffset,
		endOffset: end.endOffset,
		startLine: start.startLine,
		startColumn: start.startColumn,
	};
}
