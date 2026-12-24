import {
	INLINE_MATH_WORD_SENTINEL,
	tryEvaluateContextFreeInlineSpan,
} from './prose-inline-normalizer';

export interface MaskProseOptions {
	readonly preserveInlineMathAsWord?: boolean | undefined;
	readonly expandContextFreeInline?: boolean | undefined;
}

const DATA_URI_RE = /data:[a-zA-Z0-9/+.-]+(?:;[a-zA-Z0-9=+.-]+)*,\S+/g;
const BARE_URL_RE = /\bhttps?:\/\/[^\s<>[\]()]+/gi;

export function wipeRangePreservingNewlines(buf: string[], start: number, end: number): void {
	const limit = Math.min(buf.length, end);
	for (let i = Math.max(0, start); i < limit; i++) {
		const c = buf[i]!;
		if (c !== '\n' && c !== '\r') buf[i] = ' ';
	}
}

export function splitProseLinesWithOffsets(text: string): {
	readonly lines: readonly string[];
	readonly lineOffsets: readonly number[];
} {
	const lines: string[] = [];
	const lineOffsets: number[] = [];
	let lineStart = 0;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (
			code === 10 ||
			(code === 13 && (i + 1 >= text.length || text.charCodeAt(i + 1) !== 10))
		) {
			const end = code === 10 && i > lineStart && text.charCodeAt(i - 1) === 13 ? i - 1 : i;
			lines.push(text.slice(lineStart, end));
			lineOffsets.push(lineStart);
			lineStart = i + 1;
		}
	}
	if (lineStart <= text.length) {
		lines.push(text.slice(lineStart));
		lineOffsets.push(lineStart);
	}
	return { lines, lineOffsets };
}

function maskWikiLinkOrEmbed(
	buf: string[],
	i: number,
): { readonly nextIdx: number; readonly noDoubleCloseUntil: number } {
	const isEmbed = buf[i] === '!';
	const openBracket = isEmbed ? i + 1 : i;
	let closeIdx = -1;
	let j = openBracket + 2;
	for (; j + 1 < buf.length && buf[j] !== '\n' && buf[j] !== '\r'; j++) {
		if (buf[j] === ']' && buf[j + 1] === ']') {
			closeIdx = j;
			break;
		}
	}
	if (closeIdx === -1) {
		return { nextIdx: i + 1, noDoubleCloseUntil: j + 1 };
	}
	if (isEmbed) {
		wipeRangePreservingNewlines(buf, i, closeIdx + 2);
		return { nextIdx: closeIdx + 2, noDoubleCloseUntil: -1 };
	}
	let pipeIdx = -1;
	for (let k = openBracket + 2; k < closeIdx; k++) {
		if (buf[k] === '|') {
			pipeIdx = k;
			break;
		}
	}
	if (pipeIdx !== -1) {
		wipeRangePreservingNewlines(buf, openBracket, pipeIdx + 1);
	} else {
		wipeRangePreservingNewlines(buf, openBracket, openBracket + 2);
		for (let k = openBracket + 2; k < closeIdx; k++) {
			if (buf[k] === '#' && k + 1 < closeIdx && buf[k + 1] === '^') {
				wipeRangePreservingNewlines(buf, k, closeIdx);
				break;
			}
			if (buf[k] === '#') buf[k] = ' ';
		}
	}
	wipeRangePreservingNewlines(buf, closeIdx, closeIdx + 2);
	return { nextIdx: closeIdx + 2, noDoubleCloseUntil: -1 };
}

function maskMarkdownImageEmbed(
	buf: string[],
	bangIdx: number,
): { readonly nextIdx: number; readonly failedLineEnd: number } {
	const len = buf.length;
	let j = bangIdx + 2;
	let bracketDepth = 1;
	while (j < len && buf[j] !== '\n' && buf[j] !== '\r' && bracketDepth > 0) {
		if (buf[j] === '\\') j += 2;
		else {
			if (buf[j] === '[') bracketDepth++;
			else if (buf[j] === ']') bracketDepth--;
			j++;
		}
	}
	if (bracketDepth !== 0) return { nextIdx: -1, failedLineEnd: j };
	if (j >= len || buf[j] !== '(') return { nextIdx: -1, failedLineEnd: -1 };
	let parenDepth = 1;
	let p = j + 1;
	while (p < len && buf[p] !== '\n' && buf[p] !== '\r' && parenDepth > 0) {
		if (buf[p] === '\\') p += 2;
		else {
			if (buf[p] === '(') parenDepth++;
			else if (buf[p] === ')') parenDepth--;
			p++;
		}
	}
	if (parenDepth !== 0) return { nextIdx: -1, failedLineEnd: p };
	wipeRangePreservingNewlines(buf, bangIdx, p);
	return { nextIdx: p, failedLineEnd: -1 };
}

export function maskInlineConstructsAndLinks(buf: string[], options?: MaskProseOptions): string {
	const len = buf.length;
	const expandInline = options?.expandContextFreeInline === true;
	const keepMathSentinel = options?.preserveInlineMathAsWord === true;
	let noWikiCloseUntil = -1;
	let noImageCloseUntil = -1;

	let i = 0;
	while (i < len) {
		const ch = buf[i]!;
		if (ch === '`') {
			let run = 1;
			while (i + run < len && buf[i + run] === '`') run++;
			let close = -1;
			let j = i + run;
			while (j < len) {
				if (buf[j] === '\n') {
					let k = j + 1;
					while (k < len && (buf[k] === ' ' || buf[k] === '\t' || buf[k] === '\r')) k++;
					if (k < len && buf[k] === '\n') break;
				}
				if (buf[j] === '`') {
					let cr = 1;
					while (j + cr < len && buf[j + cr] === '`') cr++;
					if (cr === run) {
						close = j;
						break;
					}
					j += cr;
				} else j++;
			}
			if (close !== -1) {
				if (expandInline) {
					const rawInterior = buf.slice(i + run, close).join('');
					let lineStart = i;
					while (
						lineStart > 0 &&
						buf[lineStart - 1] !== '\n' &&
						buf[lineStart - 1] !== '\r'
					) {
						lineStart--;
					}
					const inTable = buf[lineStart] === '|' || rawInterior.includes('\\|');
					const evaluated = tryEvaluateContextFreeInlineSpan(rawInterior, inTable);
					if (evaluated !== null) {
						wipeRangePreservingNewlines(buf, i, close + run);
						buf[i] = evaluated.replace(/[\r\n]+/g, ' ');
						i = close + run;
						continue;
					}
				}
				wipeRangePreservingNewlines(buf, i, close + run);
				i = close + run;
				continue;
			}
			i += run;
			continue;
		}
		if (ch === '\\') {
			i += 2;
			continue;
		}
		if (ch === '%' && i + 1 < len && buf[i + 1] === '%') {
			let j = i + 2;
			let closeEnd = len;
			while (j + 1 < len) {
				if (buf[j] === '%' && buf[j + 1] === '%') {
					closeEnd = j + 2;
					break;
				}
				j++;
			}
			wipeRangePreservingNewlines(buf, i, closeEnd);
			i = closeEnd;
			continue;
		}
		if (
			ch === '<' &&
			i + 3 < len &&
			buf[i + 1] === '!' &&
			buf[i + 2] === '-' &&
			buf[i + 3] === '-'
		) {
			let j = i + 4;
			let closeEnd = len;
			while (j + 2 < len) {
				if (buf[j] === '-' && buf[j + 1] === '-' && buf[j + 2] === '>') {
					closeEnd = j + 3;
					break;
				}
				j++;
			}
			wipeRangePreservingNewlines(buf, i, closeEnd);
			i = closeEnd;
			continue;
		}
		if (
			ch === '!' &&
			i + 2 < len &&
			buf[i + 1] === '[' &&
			buf[i + 2] === '[' &&
			i >= noWikiCloseUntil
		) {
			const res = maskWikiLinkOrEmbed(buf, i);
			if (res.noDoubleCloseUntil > noWikiCloseUntil) {
				noWikiCloseUntil = res.noDoubleCloseUntil;
			}
			i = res.nextIdx;
			continue;
		}
		if (ch === '!' && i + 1 < len && buf[i + 1] === '[' && i >= noImageCloseUntil) {
			const imgRes = maskMarkdownImageEmbed(buf, i);
			if (imgRes.nextIdx !== -1) {
				i = imgRes.nextIdx;
				continue;
			}
			if (imgRes.failedLineEnd > noImageCloseUntil) {
				noImageCloseUntil = imgRes.failedLineEnd;
			}
		}
		if (ch === '[' && i + 1 < len && buf[i + 1] === '[' && i >= noWikiCloseUntil) {
			const res = maskWikiLinkOrEmbed(buf, i);
			if (res.noDoubleCloseUntil > noWikiCloseUntil) {
				noWikiCloseUntil = res.noDoubleCloseUntil;
			}
			i = res.nextIdx;
			continue;
		}
		if (ch === '$') {
			if (i + 1 < len && buf[i + 1] === '$') {
				let j = i + 2;
				let close = -1;
				while (j + 1 < len) {
					if (buf[j] === '\\') j += 2;
					else if (buf[j] === '$' && buf[j + 1] === '$') {
						close = j;
						break;
					} else j++;
				}
				if (close !== -1) {
					wipeRangePreservingNewlines(buf, i, close + 2);
					i = close + 2;
					continue;
				}
				i += 2;
				continue;
			}
			const nextCh = i + 1 < len ? buf[i + 1]! : '';
			if (
				nextCh !== '' &&
				nextCh !== ' ' &&
				nextCh !== '\t' &&
				nextCh !== '\n' &&
				nextCh !== '\r'
			) {
				let j = i + 1;
				let close = -1;
				while (j < len && buf[j] !== '\n' && buf[j] !== '\r' && buf[j] !== '`') {
					if (buf[j] === '\\') j += 2;
					else if (buf[j] === '$') {
						const prev = buf[j - 1]!;
						const after = j + 1 < len ? buf[j + 1]! : '';
						if (prev !== ' ' && prev !== '\t' && !(after >= '0' && after <= '9')) {
							close = j;
							break;
						}
						j++;
					} else j++;
				}
				if (close !== -1) {
					wipeRangePreservingNewlines(buf, i, close + 1);
					if (keepMathSentinel) buf[i] = ` ${INLINE_MATH_WORD_SENTINEL} `;
					i = close + 1;
					continue;
				}
			}
		}
		if (ch === ']' && i + 1 < len && buf[i + 1] === '(') {
			let depth = 1;
			let j = i + 2;
			while (j < len && buf[j] !== '\n' && buf[j] !== '\r' && depth > 0) {
				if (buf[j] === '\\') j += 2;
				else {
					if (buf[j] === '(') depth++;
					else if (buf[j] === ')') depth--;
					j++;
				}
			}
			if (depth === 0) {
				wipeRangePreservingNewlines(buf, i + 1, j);
				i = j;
				continue;
			}
		}
		i++;
	}

	let joined = buf.join('');
	if (joined.includes('data:')) joined = joined.replace(DATA_URI_RE, (m) => ' '.repeat(m.length));
	if (joined.includes('http')) joined = joined.replace(BARE_URL_RE, (m) => ' '.repeat(m.length));
	return joined;
}
