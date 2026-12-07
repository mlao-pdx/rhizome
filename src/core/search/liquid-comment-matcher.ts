import type { CustomPatternMatcherFunc } from 'chevrotain';

export interface LiquidCommentSpan {
	readonly startOffset: number;
	readonly endOffset: number;
}

function isLiquidBlankCode(code: number): boolean {
	if (code < 128) return code === 32 || (code >= 9 && code <= 13);
	return (
		code === 160 ||
		code === 5760 ||
		code === 6158 ||
		(code >= 8192 && code <= 8202) ||
		code === 8232 ||
		code === 8233 ||
		code === 8239 ||
		code === 8287 ||
		code === 12288
	);
}

function isLiquidTagWordCode(code: number): boolean {
	if (code < 128) {
		return (
			(code >= 97 && code <= 122) ||
			(code >= 65 && code <= 90) ||
			(code >= 48 && code <= 57) ||
			code === 95 ||
			code === 45 ||
			code === 63
		);
	}
	return !isLiquidBlankCode(code) && code !== 8220 && code !== 8221;
}

/** Extracts a LiquidJS `10.31.0` tag name from `[begin, end)` matching `DelimitedToken` + `readTagName()`. */
export function readUndelimitedLiquidTagName(text: string, begin: number, end: number): string {
	let l = begin;
	let r = end;
	if (l < r && text.charCodeAt(l) === 45) l++;
	if (r > l && text.charCodeAt(r - 1) === 45) r--;
	while (l < r && isLiquidBlankCode(text.charCodeAt(l))) l++;
	while (r > l && isLiquidBlankCode(text.charCodeAt(r - 1))) r--;
	if (l >= r) return '';
	if (text.charCodeAt(l) === 35) return '#';
	let p = l;
	while (p < r && isLiquidTagWordCode(text.charCodeAt(p))) p++;
	return text.slice(l, p);
}

let cachedCommentText: string | null = null;
let cachedCommentEnds: Map<number, number | null> | null = null;

/**
 * Scans a depth-balanced `{% comment %}...{% endcomment %}` starting at `startOffset`, or returns
 * `null` if unclosed. Memoizes all nested/unclosed `{% comment %}` results visited during the scan
 * so repeated lookups across unclosed comment sequences remain strictly $O(N)$.
 */
export function scanLiquidBlockCommentEnd(text: string, startOffset: number): number | null {
	if (!text.startsWith('{%', startOffset)) return null;
	if (
		cachedCommentText === text &&
		cachedCommentEnds !== null &&
		cachedCommentEnds.has(startOffset)
	) {
		return cachedCommentEnds.get(startOffset)!;
	}
	const firstClose = text.indexOf('%}', startOffset + 2);
	if (
		firstClose === -1 ||
		readUndelimitedLiquidTagName(text, startOffset + 2, firstClose) !== 'comment'
	) {
		return null;
	}
	if (cachedCommentText !== text || cachedCommentEnds === null) {
		cachedCommentText = text;
		cachedCommentEnds = new Map<number, number | null>();
	}
	const memo = cachedCommentEnds;
	const stack: number[] = [startOffset];
	let cursor = firstClose + 2;
	while (cursor < text.length) {
		const open = text.indexOf('{%', cursor);
		if (open === -1) break;
		const close = text.indexOf('%}', open + 2);
		if (close === -1) break;
		const name = readUndelimitedLiquidTagName(text, open + 2, close);
		if (name === 'comment') {
			stack.push(open);
		} else if (name === 'endcomment') {
			const matchedOpen = stack.pop()!;
			memo.set(matchedOpen, close + 2);
			if (stack.length === 0) return close + 2;
		}
		cursor = close + 2;
	}
	for (const unclosedOpen of stack) {
		memo.set(unclosedOpen, null);
	}
	return null;
}

/**
 * Scans a `{% raw %}...{% endraw %}` block starting at `startOffset`, mirroring LiquidJS `10.31.0`'s
 * `Tokenizer.readEndrawOrRawContent` (re-anchoring at the next `{%` when an inner `{%` is not `endraw`
 * or when another `{%` precedes `%}`).
 */
export function scanLiquidRawBlockEnd(text: string, startOffset: number): number | null {
	if (!text.startsWith('{%', startOffset)) return null;
	const firstClose = text.indexOf('%}', startOffset + 2);
	if (
		firstClose === -1 ||
		readUndelimitedLiquidTagName(text, startOffset + 2, firstClose) !== 'raw'
	) {
		return null;
	}
	let cursor = firstClose + 2;
	while (cursor < text.length) {
		const open = text.indexOf('{%', cursor);
		if (open === -1) return null;
		let p = open + 2;
		if (p < text.length && text.charCodeAt(p) === 45) p++;
		while (p < text.length && isLiquidBlankCode(text.charCodeAt(p))) p++;
		const idStart = p;
		while (p < text.length && isLiquidTagWordCode(text.charCodeAt(p))) p++;
		const id = text.slice(idStart, p);
		if (id !== 'endraw' && id !== 'endraw-') {
			cursor = p;
			continue;
		}
		const nextClose = text.indexOf('%}', p);
		if (nextClose === -1) return null;
		const nextOpen = text.indexOf('{%', p);
		if (nextOpen !== -1 && nextOpen < nextClose) {
			cursor = nextOpen;
			continue;
		}
		return readUndelimitedLiquidTagName(text, open + 2, nextClose) === 'endraw'
			? nextClose + 2
			: null;
	}
	return null;
}

export const matchLiquidBlockComment: CustomPatternMatcherFunc = (text, startOffset) => {
	const closeEnd = scanLiquidBlockCommentEnd(text, startOffset);
	return closeEnd !== null ? ([text.slice(startOffset, closeEnd)] as RegExpExecArray) : null;
};

export function scanLiquidBlockCommentSpans(text: string): LiquidCommentSpan[] {
	const spans: LiquidCommentSpan[] = [];
	let cursor = 0;
	while (cursor < text.length) {
		const open = text.indexOf('{%', cursor);
		if (open === -1) break;
		const closeEnd = scanLiquidBlockCommentEnd(text, open);
		if (closeEnd !== null) {
			spans.push({ startOffset: open, endOffset: closeEnd });
			cursor = closeEnd;
		} else {
			const tagClose = text.indexOf('%}', open + 2);
			if (tagClose === -1) break;
			cursor = tagClose + 2;
		}
	}
	return spans;
}
