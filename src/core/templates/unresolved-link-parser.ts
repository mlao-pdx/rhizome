import { scanUnifiedMarkdown } from '../scanner/unified-scanner';
import type { TextRange } from '../scanner/unified-scanner-types';
import {
	type ClassifiedInternalLinkTarget,
	classifyInternalLinkTarget,
	classifyUnresolvedLinkTemplateBlocks,
	type InternalLinkSyntax,
	type UnresolvedLinkTemplateEligibility,
} from './unresolved-link-target';

export {
	type ClassifiedInternalLinkTarget,
	classifyInternalLinkTarget,
	classifyUnresolvedLinkTemplateBlocks,
	type InternalLinkSyntax,
	type UnresolvedLinkTemplateEligibility,
};

/** Enclosing non-embed internal `.md` link extracted at a UTF-16 document offset. */
export interface ExtractedInternalLink {
	readonly syntax: InternalLinkSyntax;
	readonly from: number;
	readonly to: number;
	readonly rawText: string;
	readonly target: Extract<ClassifiedInternalLinkTarget, { readonly kind: 'note' }>;
}

function isBackslashEscaped(text: string, index: number, boundFrom: number): boolean {
	let count = 0;
	for (let p = index - 1; p >= boundFrom && text.charCodeAt(p) === 0x5c /* \ */; p--) {
		count++;
	}
	return (count & 1) === 1;
}

function collectExcludedRanges(text: string): readonly TextRange[] {
	const scan = scanUnifiedMarkdown(text);
	const ranges: TextRange[] = [
		...scan.excludedRanges.map((r) => ({ from: r.from, to: r.to })),
		...scan.inlineComments.map((c) => ({ from: c.from, to: c.to })),
	];
	ranges.sort((a, b) => a.from - b.from || a.to - b.to);

	const htmlRanges: TextRange[] = [];
	let rIdx = 0;
	let pos = 0;
	while (pos + 3 < text.length) {
		while (rIdx < ranges.length && ranges[rIdx]!.to <= pos) rIdx++;
		if (rIdx < ranges.length && pos >= ranges[rIdx]!.from) {
			pos = ranges[rIdx]!.to;
			continue;
		}
		if (text.startsWith('<!--', pos)) {
			const closeIdx = text.indexOf('-->', pos + 4);
			const end = closeIdx === -1 ? text.length : closeIdx + 3;
			htmlRanges.push({ from: pos, to: end });
			pos = end;
			continue;
		}
		pos++;
	}
	if (htmlRanges.length > 0) {
		ranges.push(...htmlRanges);
		ranges.sort((a, b) => a.from - b.from || a.to - b.to);
	}
	return ranges;
}

function isOffsetInsideRanges(pos: number, ranges: readonly TextRange[]): boolean {
	for (const r of ranges) {
		if (r.from > pos) return false;
		if (pos >= r.from && pos < r.to) return true;
	}
	return false;
}

function parseMarkdownDestination(
	text: string,
	openParenIdx: number,
	lineTo: number,
): { readonly destination: string; readonly closeParenEnd: number } | null {
	let p = openParenIdx + 1;
	while (p < lineTo && (text[p] === ' ' || text[p] === '\t')) p++;
	if (p >= lineTo) return null;

	let destination = '';
	if (text[p] === '<') {
		p++;
		const destStart = p;
		while (p < lineTo && text[p] !== '>') {
			if (text[p] === '\\') p += 2;
			else p++;
		}
		if (p >= lineTo || text[p] !== '>') return null;
		destination = text.slice(destStart, p);
		p++;
	} else {
		const destStart = p;
		let parenDepth = 0;
		while (p < lineTo) {
			const ch = text[p]!;
			if (ch === '\\') {
				p += 2;
				continue;
			}
			if (ch === ' ' || ch === '\t') break;
			if (ch === '(') parenDepth++;
			else if (ch === ')') {
				if (parenDepth === 0) break;
				parenDepth--;
			}
			p++;
		}
		destination = text.slice(destStart, p).replace(/\\([()])/g, '$1');
	}

	while (p < lineTo && (text[p] === ' ' || text[p] === '\t')) p++;
	if (p < lineTo && (text[p] === '"' || text[p] === "'")) {
		const quote = text[p]!;
		p++;
		while (p < lineTo && text[p] !== quote) {
			if (text[p] === '\\') p += 2;
			else p++;
		}
		if (p >= lineTo || text[p] !== quote) return null;
		p++;
		while (p < lineTo && (text[p] === ' ' || text[p] === '\t')) p++;
	}
	if (p >= lineTo || text[p] !== ')') return null;
	return { destination, closeParenEnd: p + 1 };
}

function findMatchingLabelEnd(text: string, openBracket: number, lineTo: number): number {
	let depth = 1;
	let p = openBracket + 1;
	while (p < lineTo) {
		const ch = text[p]!;
		if (ch === '\\') {
			p += 2;
			continue;
		}
		if (ch === '`') {
			let ticks = 1;
			while (p + ticks < lineTo && text[p + ticks] === '`') ticks++;
			p += ticks;
			while (p < lineTo) {
				if (text[p] === '`') {
					let closeTicks = 1;
					while (p + closeTicks < lineTo && text[p + closeTicks] === '`') closeTicks++;
					p += closeTicks;
					if (closeTicks === ticks) break;
				} else {
					p++;
				}
			}
			continue;
		}
		if (ch === '[') depth++;
		else if (ch === ']') {
			depth--;
			if (depth === 0) return p;
		}
		p++;
	}
	return -1;
}

/**
 * Extracts the non-embed internal `.md` wiki-link or Markdown link enclosing `offset` (`0..text.length`),
 * ignoring YAML frontmatter, fenced/indented code, `%%...%%` / `<!--...-->` comments, and inline code.
 */
export function extractInternalLinkAtOffset(
	text: string,
	offset: number,
	sourcePath = '',
): ExtractedInternalLink | null {
	if (text.length === 0 || offset < 0 || offset > text.length) return null;
	const excluded = collectExcludedRanges(text);

	let lineFrom = offset;
	while (lineFrom > 0 && text[lineFrom - 1] !== '\n' && text[lineFrom - 1] !== '\r') lineFrom--;
	let lineTo = offset;
	while (lineTo < text.length && text[lineTo] !== '\n' && text[lineTo] !== '\r') lineTo++;

	const candidates: Array<{
		readonly syntax: InternalLinkSyntax;
		readonly from: number;
		readonly to: number;
		readonly rawDest: string;
	}> = [];

	let i = lineFrom;
	while (i < lineTo) {
		if (isOffsetInsideRanges(i, excluded)) {
			i++;
			continue;
		}
		if (text[i] === '[' && !isBackslashEscaped(text, i, lineFrom)) {
			const isEmbed =
				i > lineFrom && text[i - 1] === '!' && !isBackslashEscaped(text, i - 1, lineFrom);
			if (i + 1 < lineTo && text[i + 1] === '[') {
				let close = -1;
				for (let j = i + 2; j + 1 < lineTo; j++) {
					if (
						text[j] === '[' &&
						text[j + 1] === '[' &&
						!isBackslashEscaped(text, j, lineFrom)
					) {
						break;
					}
					if (
						text[j] === ']' &&
						text[j + 1] === ']' &&
						!isBackslashEscaped(text, j, lineFrom)
					) {
						close = j;
						break;
					}
				}
				if (close !== -1 && !isOffsetInsideRanges(close + 1, excluded)) {
					if (!isEmbed) {
						const inner = text.slice(i + 2, close);
						const pipeIdx = inner.indexOf('|');
						const aliasCut =
							pipeIdx > 0 && inner[pipeIdx - 1] === '\\' ? pipeIdx - 1 : pipeIdx;
						const beforeAlias = pipeIdx === -1 ? inner : inner.slice(0, aliasCut);
						candidates.push({
							syntax: 'wikilink',
							from: i,
							to: close + 2,
							rawDest: beforeAlias,
						});
					}
					i = close + 2;
					continue;
				}
			} else {
				const closeBracket = findMatchingLabelEnd(text, i, lineTo);
				if (
					closeBracket !== -1 &&
					closeBracket + 1 < lineTo &&
					text[closeBracket + 1] === '(' &&
					!isOffsetInsideRanges(closeBracket + 1, excluded)
				) {
					const parsedDest = parseMarkdownDestination(text, closeBracket + 1, lineTo);
					if (
						parsedDest &&
						!isOffsetInsideRanges(parsedDest.closeParenEnd - 1, excluded)
					) {
						if (!isEmbed) {
							candidates.push({
								syntax: 'markdown',
								from: i,
								to: parsedDest.closeParenEnd,
								rawDest: parsedDest.destination,
							});
						}
						i = parsedDest.closeParenEnd;
						continue;
					}
				}
			}
		}
		i++;
	}

	const matched =
		candidates.find((c) => offset >= c.from && offset < c.to) ??
		candidates.find((c) => offset === c.to);
	if (!matched) return null;

	const classified = classifyInternalLinkTarget(matched.rawDest, {
		sourcePath,
		decodePercentEncoding: matched.syntax === 'markdown',
	});
	if (classified.kind !== 'note') return null;

	return {
		syntax: matched.syntax,
		from: matched.from,
		to: matched.to,
		rawText: text.slice(matched.from, matched.to),
		target: classified,
	};
}
