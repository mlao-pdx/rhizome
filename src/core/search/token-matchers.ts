import type { CustomPatternMatcherFunc, IToken, TokenType } from 'chevrotain';

const UNICODE_IDENT_START_RE = /[\p{L}_]/uy;
const UNICODE_IDENT_CONT_RE = /[\p{L}\p{N}_-]/uy;
const UNICODE_SEGMENT_RE = /[\p{L}\p{N}_]+(?:-+[\p{L}\p{N}_]+)*/uy;
const STICKY_REGEX_LITERAL_RE = /\/(?:\\.|[^/\\\r\n])+\/[a-zA-Z]*/y;

function matchStickyAt(re: RegExp, text: string, pos: number): number {
	re.lastIndex = pos;
	const m = re.exec(text);
	return m ? pos + m[0].length : pos;
}

/**
 * Consumes `.segment`, `."quoted"`, `.'quoted'`, or `.(Classifier)` segments starting at `startPos`,
 * stopping cleanly before a range `..` token (`..` is never consumed as part of a dotted path).
 */
export function consumeDotPathTail(text: string, startPos: number): number {
	let i = startPos;
	const len = text.length;

	while (i < len && text.charCodeAt(i) === 46 /* '.' */) {
		if (i + 1 < len && text.charCodeAt(i + 1) === 46 /* '.' */) {
			break;
		}
		i++;
		if (i >= len) break;

		const ch = text[i]!;
		if (ch === '(') {
			let depth = 1;
			i++;
			while (i < len && depth > 0) {
				const c = text[i]!;
				if (c === '\\') {
					i = Math.min(len, i + 2);
					continue;
				}
				if (c === '(') depth++;
				else if (c === ')') depth--;
				i++;
			}
		} else if (ch === '"' || ch === "'") {
			const quote = ch;
			i++;
			while (i < len) {
				const c = text[i]!;
				if (c === '\r' || c === '\n') break;
				if (c === '\\') {
					i = Math.min(len, i + 2);
					continue;
				}
				i++;
				if (c === quote) break;
			}
		} else {
			const segEnd = matchStickyAt(UNICODE_SEGMENT_RE, text, i);
			if (segEnd === i) {
				i--;
				break;
			}
			i = segEnd;
		}
	}

	return i;
}

export const matchThis: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('this', startOffset)) return null;
	const after = startOffset + 4;
	if (after < text.length && matchStickyAt(UNICODE_IDENT_CONT_RE, text, after) !== after) {
		return null;
	}
	const end =
		after < text.length && text[after] === '.' && text[after + 1] !== '.'
			? consumeDotPathTail(text, after)
			: after;
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

export const matchQuery: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('query', startOffset)) return null;
	const after = startOffset + 5;
	if (after < text.length && matchStickyAt(UNICODE_IDENT_CONT_RE, text, after) !== after) {
		return null;
	}
	const end =
		after < text.length && text[after] === '.' && text[after + 1] !== '.'
			? consumeDotPathTail(text, after)
			: after;
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

export const matchAtThis: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('@this', startOffset)) return null;
	const after = startOffset + 5;
	if (after < text.length && /[a-zA-Z0-9_-]/.test(text[after]!)) {
		return null;
	}
	const end =
		after < text.length && text[after] === '.' && text[after + 1] !== '.'
			? consumeDotPathTail(text, after)
			: after;
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

export const matchAtQuery: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('@query', startOffset)) return null;
	const after = startOffset + 6;
	if (after < text.length && /[a-zA-Z0-9_-]/.test(text[after]!)) {
		return null;
	}
	const end =
		after < text.length && text[after] === '.' && text[after + 1] !== '.'
			? consumeDotPathTail(text, after)
			: after;
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

export const matchAtExport: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('@export', startOffset)) return null;
	const after = startOffset + 7;
	if (after < text.length && matchStickyAt(UNICODE_IDENT_CONT_RE, text, after) !== after) {
		return null;
	}
	const end =
		after < text.length && text[after] === '.' && text[after + 1] !== '.'
			? consumeDotPathTail(text, after)
			: after;
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

function scanImportQuotedEnd(text: string, quotePos: number): number {
	const quote = text[quotePos]!;
	let i = quotePos + 1;
	while (i < text.length) {
		const c = text[i]!;
		if (c === '\r' || c === '\n') return -1;
		if (c === '\\') {
			i += 2;
			continue;
		}
		if (c === quote) return i + 1;
		i++;
	}
	return -1;
}

export const matchImportReference: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('@import', startOffset)) return null;
	const prev = startOffset > 0 ? text[startOffset - 1]! : '';
	if (
		prev === '.' ||
		matchStickyAt(UNICODE_IDENT_CONT_RE, text, startOffset - 1) > startOffset - 1
	) {
		return null;
	}
	const after = startOffset + 7;
	if (after < text.length && matchStickyAt(UNICODE_IDENT_CONT_RE, text, after) !== after) {
		return null;
	}
	let cursor = after;
	while (cursor < text.length) {
		const ch = text[cursor]!;
		if (ch === '.' && text[cursor + 1] !== '.') {
			const dotAfter = cursor + 1;
			if (dotAfter >= text.length) {
				cursor = dotAfter;
				break;
			}
			const q = text[dotAfter]!;
			if (q === '"' || q === "'") {
				const qEnd = scanImportQuotedEnd(text, dotAfter);
				if (qEnd === -1) break;
				cursor = qEnd;
				continue;
			}
			const segEnd = matchStickyAt(UNICODE_SEGMENT_RE, text, dotAfter);
			if (segEnd === dotAfter) {
				if (cursor === after) cursor = dotAfter;
				break;
			}
			cursor = segEnd;
			continue;
		}
		if (ch === '[') {
			let p = cursor + 1;
			while (p < text.length && (text[p] === ' ' || text[p] === '\t')) p++;
			if (p >= text.length || (text[p] !== '"' && text[p] !== "'")) break;
			const qEnd = scanImportQuotedEnd(text, p);
			if (qEnd === -1) break;
			let close = qEnd;
			while (close < text.length && (text[close] === ' ' || text[close] === '\t')) close++;
			if (text[close] !== ']') break;
			cursor = close + 1;
			continue;
		}
		break;
	}
	return [text.slice(startOffset, cursor)] as RegExpExecArray;
};

export const matchDotSelector: CustomPatternMatcherFunc = (text, startOffset) => {
	if (text.charCodeAt(startOffset) !== 46 /* '.' */) return null;
	if (startOffset + 1 >= text.length) return null;
	const next = text[startOffset + 1]!;
	if (next === '.') return null;
	if (next !== '(' && next !== '"' && next !== "'") {
		const segEnd = matchStickyAt(UNICODE_SEGMENT_RE, text, startOffset + 1);
		if (segEnd === startOffset + 1) return null;
	}
	const end = consumeDotPathTail(text, startOffset);
	return end > startOffset + 1 ? ([text.slice(startOffset, end)] as RegExpExecArray) : null;
};

export const matchDottedPath: CustomPatternMatcherFunc = (text, startOffset) => {
	const firstEnd = matchStickyAt(UNICODE_IDENT_START_RE, text, startOffset);
	if (firstEnd === startOffset) return null;
	const headEnd = matchStickyAt(UNICODE_SEGMENT_RE, text, startOffset);
	if (
		headEnd >= text.length ||
		text.charCodeAt(headEnd) !== 46 /* '.' */ ||
		text.charCodeAt(headEnd + 1) === 46 /* '..' */
	) {
		return null;
	}
	const end = consumeDotPathTail(text, headEnd);
	return end > headEnd ? ([text.slice(startOffset, end)] as RegExpExecArray) : null;
};

/**
 * Matches `[[Target]]` / `[[Target|Alias]]` while yielding to `LBracket` on array literals:
 * - At `[[[...`, yields `null` so the outer `[` lexes as `LBracket` and the inner `[[...]]` lexes as `WikiLinkValue` (e.g. `[[[Ada]], [[Grace]]]`).
 * - Rejects empty `[[]]`.
 * - Rejects `[[` when any char before `|` is `[`, `"`, `'`, or `,` (`[[1, 2]]`, `[["a"]]`, `[[ [[Page]] ]]`).
 * - Preserves `[[Ada]]`, `[[2026-01-01]]`, and `[[Note|1, 2]]` (commas/quotes allowed inside pipe display alias).
 */
export const matchWikiLinkValue: CustomPatternMatcherFunc = (text, startOffset) => {
	if (
		startOffset + 3 >= text.length ||
		text.charCodeAt(startOffset) !== 91 /* '[' */ ||
		text.charCodeAt(startOffset + 1) !== 91 /* '[' */
	) {
		return null;
	}
	if (text.charCodeAt(startOffset + 2) === 91 /* '[[[' -> outer LBracket */) {
		return null;
	}
	let k = startOffset + 2;
	while (k < text.length && (text[k] === ' ' || text[k] === '\t')) {
		k++;
	}
	if (
		k >= text.length ||
		text[k] === ']' ||
		text[k] === '[' ||
		text[k] === '"' ||
		text[k] === "'"
	) {
		return null;
	}
	let closeIdx = -1;
	let sawPipe = false;
	for (let i = startOffset + 2; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code === 10 /* '\n' */ || code === 13 /* '\r' */ || code === 91 /* '[' */) {
			return null;
		}
		if (code === 124 /* '|' */) {
			sawPipe = true;
			continue;
		}
		if (!sawPipe && (code === 34 /* '"' */ || code === 39 /* "'" */ || code === 44) /* ',' */) {
			return null;
		}
		if (code === 93 /* ']' */) {
			if (i + 1 < text.length && text.charCodeAt(i + 1) === 93 /* ']' */) {
				closeIdx = i;
				break;
			}
			return null;
		}
	}
	if (closeIdx === -1) {
		return null;
	}
	return [text.slice(startOffset, closeIdx + 2)] as RegExpExecArray;
};

export function unicodeStickyPattern(stickyRe: RegExp): CustomPatternMatcherFunc {
	return (text, startOffset) => {
		stickyRe.lastIndex = startOffset;
		const m = stickyRe.exec(text);
		return m ? ([m[0]] as RegExpExecArray) : null;
	};
}

export function createContextualRegexMatcher(
	allowedPrevTokenTypes: ReadonlySet<TokenType>,
): CustomPatternMatcherFunc {
	return (text, startOffset, matchedTokens: readonly IToken[]) => {
		if (text.charCodeAt(startOffset) !== 47 /* '/' */) return null;
		const prev = matchedTokens[matchedTokens.length - 1];
		if (!prev || !allowedPrevTokenTypes.has(prev.tokenType)) {
			return null;
		}
		STICKY_REGEX_LITERAL_RE.lastIndex = startOffset;
		return STICKY_REGEX_LITERAL_RE.exec(text);
	};
}

/**
 * Matches a single-line `~...~` uncertain literal (`length >= 4`, never starting or ending
 * with `~~`, zero inner `~`, `\r`, `\n`, `}}`, or `%}`).
 */
export const matchUncertainLiteral: CustomPatternMatcherFunc = (text, startOffset) => {
	if (
		startOffset + 2 >= text.length ||
		text.charCodeAt(startOffset) !== 126 /* '~' */ ||
		text.charCodeAt(startOffset + 1) === 126 /* '~~' */
	) {
		return null;
	}
	let closeIdx = -1;
	for (let i = startOffset + 1; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c === 10 || c === 13) return null;
		if (c === 125 && i > startOffset + 1) {
			const prev = text.charCodeAt(i - 1);
			if (prev === 125 || prev === 37) return null;
		}
		if (c === 126 /* '~' */) {
			closeIdx = i;
			break;
		}
	}
	if (closeIdx === -1) return null;
	if (closeIdx + 1 < text.length && text.charCodeAt(closeIdx + 1) === 126 /* '~~' */) {
		return null;
	}
	return [text.slice(startOffset, closeIdx + 1)] as RegExpExecArray;
};
