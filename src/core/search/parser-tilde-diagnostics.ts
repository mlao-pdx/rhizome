import type { SearchDiagnostic, SourceSpan } from './types';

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
