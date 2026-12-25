import { scanHtmlAndMathRanges, scanUnifiedMarkdown } from '@core/scanner';
import {
	isStandaloneLineSpan,
	normalizeTypographyMarkdownStructure,
} from './typography-markdown-structure';

export { normalizeTypographyMarkdownStructure };

export type TypographyChunk =
	| { readonly kind: 'block-protected'; readonly text: string }
	| { readonly kind: 'inline-protected'; readonly text: string; readonly wordAdjacent: boolean }
	| { readonly kind: 'unaliased-wikilink'; readonly rawTarget: string; readonly fullRaw: string }
	| { readonly kind: 'prose'; readonly text: string };

const OPAQUE_HTML_BLOCK_RE = /<(svg|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
const BARE_URL_STICKY_RE = /https?:\/\/[^\s<>)\]]+(?:\([^\s<>)\]]*\)[^\s<>)\]]*)*/y;

function scanQuoteAwareHtmlTagEnd(slice: string, openIdx: number): number {
	const next = slice[openIdx + 1];
	if (next === undefined || !/[a-zA-Z/]/.test(next)) return -1;
	if (next === '/' && !/[a-zA-Z]/.test(slice[openIdx + 2] ?? '')) return -1;
	let j = openIdx + 2;
	let quote: '"' | "'" | null = null;
	while (j < slice.length) {
		const ch = slice[j]!;
		if (ch === '\n' || ch === '\r') return -1;
		if (quote !== null) {
			if (ch === quote) quote = null;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '>') {
			return j + 1;
		}
		j++;
	}
	return -1;
}

function scanBalancedBracketLink(
	slice: string,
	openBracketIdx: number,
): { readonly label: string; readonly dest: string; readonly end: number } | null {
	let depth = 1;
	let j = openBracketIdx + 1;
	while (j < slice.length && depth > 0) {
		const ch = slice[j]!;
		if (ch === '\n' || ch === '\r') return null;
		if (ch === '\\' && j + 1 < slice.length) {
			j += 2;
			continue;
		}
		if (ch === '[') depth++;
		else if (ch === ']') depth--;
		j++;
	}
	if (depth !== 0 || slice[j] !== '(') return null;
	const closeBracketIdx = j - 1;
	let parenDepth = 1;
	let k = j + 1;
	while (k < slice.length && parenDepth > 0) {
		const ch = slice[k]!;
		if (ch === '\n' || ch === '\r') return null;
		if (ch === '\\' && k + 1 < slice.length) {
			k += 2;
			continue;
		}
		if (ch === '(') parenDepth++;
		else if (ch === ')') parenDepth--;
		k++;
	}
	if (parenDepth !== 0) return null;
	return {
		label: slice.slice(openBracketIdx + 1, closeBracketIdx),
		dest: slice.slice(j + 1, k - 1),
		end: k,
	};
}

function scanWikilinkEnd(slice: string, startAfterDoubleOpen: number): number {
	let j = startAfterDoubleOpen;
	while (j + 1 < slice.length) {
		const ch = slice[j]!;
		if (ch === '\n' || ch === '\r') return -1;
		if (ch === ']' && slice[j + 1] === ']') return j;
		j++;
	}
	return -1;
}

function segmentInlineSlice(slice: string, out: TypographyChunk[]): void {
	if (slice.length === 0) return;
	let proseStart = 0;
	let i = 0;
	const flushProse = (end: number): void => {
		if (end > proseStart) out.push({ kind: 'prose', text: slice.slice(proseStart, end) });
	};

	while (i < slice.length) {
		const ch = slice[i]!;
		if (ch === '!' && slice[i + 1] === '[') {
			if (slice[i + 2] === '[') {
				const closeIdx = scanWikilinkEnd(slice, i + 3);
				if (closeIdx > i + 3) {
					flushProse(i);
					out.push({
						kind: 'inline-protected',
						text: slice.slice(i, closeIdx + 2),
						wordAdjacent: true,
					});
					i = closeIdx + 2;
					proseStart = i;
					continue;
				}
			} else {
				const img = scanBalancedBracketLink(slice, i + 1);
				if (img !== null) {
					flushProse(i);
					out.push({
						kind: 'inline-protected',
						text: slice.slice(i, img.end),
						wordAdjacent: true,
					});
					i = img.end;
					proseStart = i;
					continue;
				}
			}
		} else if (ch === '[') {
			if (slice[i + 1] === '[') {
				const closeIdx = scanWikilinkEnd(slice, i + 2);
				if (closeIdx > i + 2) {
					flushProse(i);
					const inner = slice.slice(i + 2, closeIdx);
					const pipeIdx = inner.indexOf('|');
					if (pipeIdx !== -1) {
						out.push({
							kind: 'inline-protected',
							text: `[[${inner.slice(0, pipeIdx)}|`,
							wordAdjacent: true,
						});
						const alias = inner.slice(pipeIdx + 1);
						if (alias.length > 0) out.push({ kind: 'prose', text: alias });
						out.push({ kind: 'inline-protected', text: ']]', wordAdjacent: true });
					} else {
						out.push({
							kind: 'unaliased-wikilink',
							rawTarget: inner,
							fullRaw: slice.slice(i, closeIdx + 2),
						});
					}
					i = closeIdx + 2;
					proseStart = i;
					continue;
				}
			} else {
				const lnk = scanBalancedBracketLink(slice, i);
				if (lnk !== null && lnk.label.length > 0) {
					flushProse(i);
					out.push({ kind: 'inline-protected', text: '[', wordAdjacent: true });
					segmentInlineSlice(lnk.label, out);
					out.push({
						kind: 'inline-protected',
						text: `](${lnk.dest})`,
						wordAdjacent: true,
					});
					i = lnk.end;
					proseStart = i;
					continue;
				}
			}
		} else if (ch === '<') {
			if (/^https?:\/\//.test(slice.slice(i + 1, i + 10))) {
				const gt = slice.indexOf('>', i + 8);
				if (gt !== -1 && !/[\s<]/.test(slice.slice(i + 1, gt))) {
					flushProse(i);
					out.push({
						kind: 'inline-protected',
						text: slice.slice(i, gt + 1),
						wordAdjacent: true,
					});
					i = gt + 1;
					proseStart = i;
					continue;
				}
			}
			const tagEnd = scanQuoteAwareHtmlTagEnd(slice, i);
			if (tagEnd !== -1) {
				flushProse(i);
				const tagText = slice.slice(i, tagEnd);
				out.push({
					kind: 'inline-protected',
					text: tagText,
					wordAdjacent: !/^<br\b/i.test(tagText),
				});
				i = tagEnd;
				proseStart = i;
				continue;
			}
		} else if (
			ch === 'h' &&
			(slice.startsWith('https://', i) || slice.startsWith('http://', i))
		) {
			BARE_URL_STICKY_RE.lastIndex = i;
			const um = BARE_URL_STICKY_RE.exec(slice);
			if (um) {
				flushProse(i);
				out.push({ kind: 'inline-protected', text: um[0], wordAdjacent: true });
				i += um[0].length;
				proseStart = i;
				continue;
			}
		}
		i++;
	}
	flushProse(slice.length);
}

function segmentNonScannerRegion(region: string, out: TypographyChunk[]): void {
	if (region.length === 0) return;
	let cursor = 0;
	const opaqueRe = new RegExp(OPAQUE_HTML_BLOCK_RE.source, 'gi');
	let m: RegExpExecArray | null;
	while ((m = opaqueRe.exec(region)) !== null) {
		if (m.index > cursor) {
			segmentInlineSlice(region.slice(cursor, m.index), out);
		}
		out.push({ kind: 'inline-protected', text: m[0], wordAdjacent: true });
		cursor = m.index + m[0].length;
	}
	if (cursor < region.length) {
		segmentInlineSlice(region.slice(cursor), out);
	}
}

export function buildTypographyMaskChunks(text: string): readonly TypographyChunk[] {
	if (text.length === 0) return [];
	const scan = scanUnifiedMarkdown(text);
	const htmlMath = scanHtmlAndMathRanges(text, scan.excludedRanges);
	const hardSpans: Array<{
		readonly start: number;
		readonly end: number;
		readonly block: boolean;
		readonly wordAdjacent: boolean;
	}> = [];
	for (const ex of scan.excludedRanges) {
		const isInlineCode = ex.kind === 'inline-code';
		const isBlockComment =
			ex.kind === 'block-comment' && isStandaloneLineSpan(text, ex.from, ex.to);
		hardSpans.push({
			start: ex.from,
			end: ex.to,
			block: !isInlineCode && (ex.kind !== 'block-comment' || isBlockComment),
			wordAdjacent: isInlineCode,
		});
	}
	for (const ic of scan.inlineComments) {
		hardSpans.push({ start: ic.from, end: ic.to, block: false, wordAdjacent: false });
	}
	for (const hm of htmlMath) {
		const raw = text.slice(hm.from, hm.to);
		const isHtmlComment = raw.startsWith('<!--');
		const isDisplayMath = raw.startsWith('$$');
		const isBlockHtmlComment =
			isHtmlComment && raw.includes('\n') && isStandaloneLineSpan(text, hm.from, hm.to);
		hardSpans.push({
			start: hm.from,
			end: hm.to,
			block: isDisplayMath || isBlockHtmlComment,
			wordAdjacent: !isHtmlComment && !isDisplayMath,
		});
	}
	hardSpans.sort((a, b) => a.start - b.start);

	const out: TypographyChunk[] = [];
	let cursor = 0;
	for (const sp of hardSpans) {
		if (sp.start < cursor) continue;
		if (sp.start > cursor) {
			segmentNonScannerRegion(text.slice(cursor, sp.start), out);
		}
		const raw = text.slice(sp.start, sp.end);
		if (sp.block) {
			out.push({ kind: 'block-protected', text: raw });
		} else {
			out.push({ kind: 'inline-protected', text: raw, wordAdjacent: sp.wordAdjacent });
		}
		cursor = sp.end;
	}
	if (cursor < text.length) {
		segmentNonScannerRegion(text.slice(cursor), out);
	}
	return out;
}
