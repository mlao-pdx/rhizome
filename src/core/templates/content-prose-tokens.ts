import { HIGHLIGHT_CIRCLE_EMOJI_ALT } from '@core/scanner';
import type { ParsedExcludeSet } from './content-rules';

const STANDALONE_BLOCK_ID_LINE_RE = /^ {0,3}\^[A-Za-z0-9-]+[ \t]*$/gm;
const TRAILING_BLOCK_ID_INLINE_RE = /(^|[^\r\n \t])[ \t]+\^[A-Za-z0-9-]+(?=[ \t]*(?:\r?\n|$))/gm;
const WHITESPACE_CHAR_RE = /\s/;
const TAG_BOUNDARY_PREV_RE = /[\s([{>"']/;
const TAG_BODY_STICKY_RE = /[\p{L}\p{N}_/-]+/uy;
const TAG_NON_NUMERIC_RE = /[\p{L}_/-]/u;

interface LineDelimiterIndex {
	readonly lineEnd: number;
	readonly closeBracketForOpen: ReadonlyMap<number, number>;
	readonly closeParenForOpen: ReadonlyMap<number, number>;
}

/**
 * Unwraps an Obsidian `[[...]]` interior to its Reading-view display text (`Alias`, `Note`,
 * `Note > Section`, or `Section`).
 */
export function unwrapWikilinkDisplayText(rawInner: string): string {
	const pipeIdx = rawInner.indexOf('|');
	if (pipeIdx !== -1) {
		return rawInner.slice(pipeIdx + 1).trim();
	}
	const parts = rawInner.split('#').map((s) => s.trim());
	const rawNote = parts[0] ?? '';
	const slashIdx = rawNote.lastIndexOf('/');
	const filePart = slashIdx === -1 ? rawNote : rawNote.slice(slashIdx + 1);
	const basename = filePart.replace(/\.md$/i, '').trim();
	const headingParts = parts.slice(1).filter((p) => p.length > 0 && !p.startsWith('^'));
	const displaySegs = [...(basename.length > 0 ? [basename] : []), ...headingParts];
	return displaySegs.join(' > ');
}

function findLineEnd(text: string, from: number): number {
	for (let i = from; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code === 10 || code === 13) return i;
	}
	return text.length;
}

function buildLineDelimiterIndex(
	text: string,
	lineStart: number,
	lineEnd: number,
): LineDelimiterIndex {
	const closeParenForOpen = new Map<number, number>();
	const openParenStack: number[] = [];
	for (let p = lineStart; p < lineEnd; p++) {
		const ch = text[p]!;
		if (ch === '\\') {
			p++;
			continue;
		}
		if (ch === '(') {
			openParenStack.push(p);
		} else if (ch === ')' && openParenStack.length > 0) {
			closeParenForOpen.set(openParenStack.pop()!, p);
		}
	}

	const closeBracketForOpen = new Map<number, number>();
	const openBracketStack: number[] = [];
	let prevWasUnescapedBang = false;
	for (let p = lineStart; p < lineEnd; p++) {
		const ch = text[p]!;
		if (ch === '\\') {
			prevWasUnescapedBang = false;
			p++;
			continue;
		}
		if (ch === '[') {
			openBracketStack.push(prevWasUnescapedBang ? ~p : p);
			prevWasUnescapedBang = false;
			continue;
		}
		if (ch === ']' && openBracketStack.length > 0) {
			const encoded = openBracketStack.pop()!;
			const isImage = encoded < 0;
			const openIdx = isImage ? ~encoded : encoded;
			closeBracketForOpen.set(openIdx, p);
			if (p + 1 < lineEnd && text[p + 1] === '(') {
				const closeParen = closeParenForOpen.get(p + 1);
				if (closeParen !== undefined) {
					if (!isImage) {
						// CommonMark §6.4 deactivates prior link openers while keeping `![` image openers active.
						let keep = 0;
						for (let s = 0; s < openBracketStack.length; s++) {
							if (openBracketStack[s]! < 0)
								openBracketStack[keep++] = openBracketStack[s]!;
						}
						openBracketStack.length = keep;
					}
					prevWasUnescapedBang = false;
					p = closeParen;
					continue;
				}
			}
		}
		prevWasUnescapedBang = ch === '!';
	}

	return { lineEnd, closeBracketForOpen, closeParenForOpen };
}

function matchMarkdownDestination(
	text: string,
	idx: LineDelimiterIndex,
	openBracket: number,
): { readonly closeBracket: number; readonly tokenEnd: number } | null {
	const closeBracket = idx.closeBracketForOpen.get(openBracket);
	if (closeBracket === undefined || closeBracket + 1 >= idx.lineEnd) return null;
	if (text[closeBracket + 1] !== '(') return null;
	const closeParen = idx.closeParenForOpen.get(closeBracket + 1);
	return closeParen !== undefined ? { closeBracket, tokenEnd: closeParen + 1 } : null;
}

function scanWikiInnerEnd(text: string, innerStart: number, lineEnd: number): number {
	for (let j = innerStart; j < lineEnd; j++) {
		const ch = text[j]!;
		if (ch === '[') return -1;
		if (ch === ']') return j > innerStart && j + 1 < lineEnd && text[j + 1] === ']' ? j : -1;
	}
	return -1;
}

function stripInlineFootnoteRefs(text: string): string {
	const len = text.length;
	let out = '';
	let chunkStart = 0;
	let noRefCloseBeforeStop = -1;
	let noInlineCloseRemaining = false;

	for (let i = 0; i < len; i++) {
		const ch = text[i]!;
		if (ch === '\\' && i + 1 < len) {
			i++;
			continue;
		}
		if (ch === '[' && i + 1 < len && text[i + 1] === '^') {
			if (i >= noRefCloseBeforeStop) {
				let j = i + 2;
				while (j < len && text[j] !== ']' && !WHITESPACE_CHAR_RE.test(text[j]!)) j++;
				if (j > i + 2 && j < len && text[j] === ']') {
					out += text.slice(chunkStart, i);
					chunkStart = j + 1;
					i = j;
					continue;
				}
				if (j > i + 2) noRefCloseBeforeStop = j;
			}
			i++;
			continue;
		}
		if (ch === '^' && i + 1 < len && text[i + 1] === '[') {
			if (!noInlineCloseRemaining) {
				let closeIdx = -1;
				for (let j = i + 2; j < len; j++) {
					if (text[j] === '\\') {
						if (++j >= len) break;
						continue;
					}
					if (text[j] === ']') {
						closeIdx = j;
						break;
					}
				}
				if (closeIdx !== -1) {
					out += text.slice(chunkStart, i);
					chunkStart = closeIdx + 1;
					i = closeIdx;
					continue;
				}
				noInlineCloseRemaining = true;
			}
			i++;
		}
	}

	return chunkStart === 0 ? text : out + text.slice(chunkStart);
}

function transformLinksEmbedsAndTags(text: string, exclude: ParsedExcludeSet): string {
	const len = text.length;
	const parts: string[] = [];
	let chunkStart = 0;
	let currentLineEnd = -1;
	let lineIndex: LineDelimiterIndex | null = null;
	let i = 0;

	const pushPart = (seg: string): void => {
		if (seg.length > 0) parts.push(seg);
	};

	const ensureLineEnd = (pos: number): number => {
		if (pos > currentLineEnd) {
			currentLineEnd = findLineEnd(text, pos);
			lineIndex = null;
		}
		return currentLineEnd;
	};

	const ensureLineIndex = (pos: number): LineDelimiterIndex => {
		const le = ensureLineEnd(pos);
		if (lineIndex === null) {
			lineIndex = buildLineDelimiterIndex(text, pos, le);
		}
		return lineIndex;
	};

	while (i < len) {
		const ch = text[i]!;

		if (ch === '\\' && i + 1 < len && text[i + 1] !== '\r' && text[i + 1] !== '\n') {
			i += 2;
			continue;
		}

		if (ch === '!' && i + 1 < len && text[i + 1] === '[') {
			const le = ensureLineEnd(i);
			const wikiEnd =
				i + 2 < le && text[i + 2] === '[' ? scanWikiInnerEnd(text, i + 3, le) : -1;
			const tokenEnd =
				wikiEnd !== -1
					? wikiEnd + 2
					: matchMarkdownDestination(text, ensureLineIndex(i), i + 1)?.tokenEnd;
			if (tokenEnd !== undefined) {
				if (exclude.embeds) {
					pushPart(text.slice(chunkStart, i));
					chunkStart = tokenEnd;
				}
				i = tokenEnd;
				continue;
			}
			i++;
			continue;
		}

		if (ch === '[') {
			const le = ensureLineEnd(i);
			const wikiEnd =
				i + 1 < le && text[i + 1] === '[' ? scanWikiInnerEnd(text, i + 2, le) : -1;
			if (wikiEnd !== -1) {
				const tokenEnd = wikiEnd + 2;
				if (exclude.links) {
					pushPart(text.slice(chunkStart, i));
					pushPart(unwrapWikilinkDisplayText(text.slice(i + 2, wikiEnd)));
					chunkStart = tokenEnd;
				}
				i = tokenEnd;
				continue;
			}
			const mdMatch = matchMarkdownDestination(text, ensureLineIndex(i), i);
			if (mdMatch !== null) {
				const { closeBracket, tokenEnd } = mdMatch;
				const rawLabel = text.slice(i + 1, closeBracket);
				if (exclude.links) {
					pushPart(text.slice(chunkStart, i));
					const needsInner =
						(exclude.embeds && rawLabel.includes('![')) ||
						(exclude.tags && rawLabel.includes('#'));
					pushPart(
						needsInner
							? transformLinksEmbedsAndTags(rawLabel, { ...exclude, links: false })
							: rawLabel,
					);
					chunkStart = tokenEnd;
				} else if (exclude.embeds && rawLabel.includes('![')) {
					pushPart(text.slice(chunkStart, i + 1));
					pushPart(
						transformLinksEmbedsAndTags(rawLabel, {
							...exclude,
							links: false,
							tags: false,
						}),
					);
					chunkStart = closeBracket;
				}
				i = tokenEnd;
				continue;
			}
			i++;
			continue;
		}

		if (ch === '#' && (i === 0 || TAG_BOUNDARY_PREV_RE.test(text[i - 1]!))) {
			TAG_BODY_STICKY_RE.lastIndex = i + 1;
			const tagMatch = TAG_BODY_STICKY_RE.exec(text);
			if (tagMatch !== null) {
				const tagBody = tagMatch[0];
				const tagEnd = i + 1 + tagBody.length;
				if (TAG_NON_NUMERIC_RE.test(tagBody) && exclude.tags) {
					if (i > chunkStart) pushPart(text.slice(chunkStart, i));
					const hasTrailSpace =
						tagEnd < len && (text[tagEnd] === ' ' || text[tagEnd] === '\t');
					const tail = parts.length > 0 ? parts[parts.length - 1]! : '';
					const lastOut = tail.length > 0 ? tail[tail.length - 1]! : '';
					if (lastOut === ' ' || lastOut === '\t') {
						if (hasTrailSpace) {
							i = tagEnd + 1;
						} else {
							if (tail.length === 1) parts.pop();
							else parts[parts.length - 1] = tail.slice(0, -1);
							i = tagEnd;
						}
					} else {
						i = hasTrailSpace ? tagEnd + 1 : tagEnd;
					}
					chunkStart = i;
					continue;
				}
				i = tagEnd;
				continue;
			}
		}

		i++;
	}

	if (chunkStart === 0) return text;
	pushPart(text.slice(chunkStart));
	return parts.join('');
}

const HIGHLIGHT_UNWRAP_RE = new RegExp(
	`==(?:(?:${HIGHLIGHT_CIRCLE_EMOJI_ALT})[ \\t]?)?((?:\\\\[^\\r\\n]|(?!==)[^\\\\\\r\\n])+)==`,
	'gu',
);

export function unwrapHighlightMarksInProse(text: string): string {
	if (!text.includes('==')) return text;
	return text.replace(HIGHLIGHT_UNWRAP_RE, (_m, inner: string) => inner.replace(/\\==/g, '=='));
}
export function transformProseSliceInlineTokens(slice: string, exclude: ParsedExcludeSet): string {
	let out = slice;
	if (exclude.blockids) {
		out = out
			.replace(STANDALONE_BLOCK_ID_LINE_RE, '')
			.replace(TRAILING_BLOCK_ID_INLINE_RE, '$1');
	}
	if (exclude.footnotes) out = stripInlineFootnoteRefs(out);
	if (exclude.highlights) out = unwrapHighlightMarksInProse(out);
	return !exclude.embeds && !exclude.links && !exclude.tags
		? out
		: transformLinksEmbedsAndTags(out, exclude);
}
