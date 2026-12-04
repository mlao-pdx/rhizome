import { consumeListMarkerAt, trimSpacesAndTabs } from './unified-scanner-prefixes';
import type { ScannedLine } from './unified-scanner-types';

/** Parsed fenced-code opener metadata (§3.3, §3.5). */
export interface FenceOpenerMatch {
	readonly fenceChar: '`' | '~';
	readonly fenceLength: number;
	readonly infoString: string;
	readonly quoteDepth: number;
	readonly maxCloserIndentCols: number;
}

/** Result of peeling CommonMark `>` blockquote markers with exact physical tab-stop columns. */
export interface BlockquotePeelResult {
	readonly quoteDepth: number;
	readonly contentOffset: number;
	/** Physical 0-based column at `contentOffset` after tab expansion. */
	readonly col: number;
	/** Physical 0-based base column of the inner block content (accounting for partial tab consumption after `>`). */
	readonly contentBaseCol: number;
}

/** Matches a §3.3 + §3.5 fenced-code opener on `line`, or returns `null`. */
export function matchFenceOpener(
	text: string,
	line: ScannedLine,
	activeListIndentCols = 0,
): FenceOpenerMatch | null {
	const slice = text.slice(line.from, line.to);
	const len = slice.length;
	let pos = 0;
	let col = 0;
	let contentBaseCol = 0;
	let quoteContentBaseCol = 0;
	let quoteDepth = 0;
	let sawContainer = false;

	while (pos < len) {
		let p = pos;
		let c = col;
		while (p < len && (slice.charCodeAt(p) === 0x20 || slice.charCodeAt(p) === 0x09)) {
			c = slice.charCodeAt(p) === 0x09 ? c + (4 - (c % 4)) : c + 1;
			p++;
		}
		const indentCols = c - contentBaseCol;
		const allowedIndent = (!sawContainer && quoteDepth === 0 ? activeListIndentCols : 0) + 3;

		if (
			p < len &&
			slice.charCodeAt(p) === 0x3e /* > */ &&
			(sawContainer || indentCols <= allowedIndent)
		) {
			sawContainer = true;
			quoteDepth++;
			pos = p + 1;
			col = c + 1;
			if (pos < len && slice.charCodeAt(pos) === 0x20) {
				pos++;
				col++;
				contentBaseCol = col;
			} else if (pos < len && slice.charCodeAt(pos) === 0x09) {
				contentBaseCol = col + 1;
				col = col + (4 - (col % 4));
				pos++;
			} else {
				contentBaseCol = col;
			}
			quoteContentBaseCol = contentBaseCol;
			continue;
		}

		const listEnd =
			sawContainer || indentCols <= allowedIndent ? consumeListMarkerAt(slice, p) : -1;
		if (listEnd !== -1) {
			let lc = c;
			for (let k = p; k < listEnd; k++) {
				lc = slice.charCodeAt(k) === 0x09 ? lc + (4 - (lc % 4)) : lc + 1;
			}
			sawContainer = true;
			pos = listEnd;
			col = lc;
			contentBaseCol = lc;
			continue;
		}

		break;
	}

	let fencePos = pos;
	let fenceCol = col;
	while (
		fencePos < len &&
		(slice.charCodeAt(fencePos) === 0x20 || slice.charCodeAt(fencePos) === 0x09)
	) {
		fenceCol =
			slice.charCodeAt(fencePos) === 0x09 ? fenceCol + (4 - (fenceCol % 4)) : fenceCol + 1;
		fencePos++;
	}

	const trailingCols = fenceCol - contentBaseCol;
	const maxAllowedTrailing = sawContainer ? 3 : activeListIndentCols + 3;
	if (trailingCols > maxAllowedTrailing || fencePos >= len) {
		return null;
	}

	const ch = slice[fencePos]!;
	if (ch !== '`' && ch !== '~') {
		return null;
	}

	let fenceLength = 1;
	while (fencePos + fenceLength < len && slice[fencePos + fenceLength] === ch) {
		fenceLength++;
	}
	if (fenceLength < 3) {
		return null;
	}

	const rest = slice.slice(fencePos + fenceLength);
	if (ch === '`' && rest.includes('`')) {
		return null;
	}

	const listColsAfterQuotes = contentBaseCol - quoteContentBaseCol;
	const closerBaseIndent =
		quoteDepth > 0 ? listColsAfterQuotes : Math.max(activeListIndentCols, listColsAfterQuotes);

	return {
		fenceChar: ch,
		fenceLength,
		infoString: trimSpacesAndTabs(rest),
		quoteDepth,
		maxCloserIndentCols: closerBaseIndent + 3,
	};
}

/**
 * Peels leading CommonMark `>` blockquote markers (`0..3` columns before each `>`),
 * consuming 1 optional space column after each `>` (including from a following `\t`).
 */
export function peelBlockquoteMarkers(text: string, line: ScannedLine): BlockquotePeelResult {
	let pos = line.from;
	let col = 0;
	let contentBaseCol = 0;
	let quoteDepth = 0;

	while (pos < line.to) {
		let p = pos;
		let c = col;
		while (p < line.to && c - contentBaseCol < 4) {
			const code = text.charCodeAt(p);
			if (code === 0x20) {
				c++;
				p++;
			} else if (code === 0x09) {
				const nextTab = c + (4 - (c % 4));
				if (nextTab - contentBaseCol >= 4) break;
				c = nextTab;
				p++;
			} else {
				break;
			}
		}

		if (c - contentBaseCol <= 3 && p < line.to && text.charCodeAt(p) === 0x3e /* > */) {
			quoteDepth++;
			pos = p + 1;
			col = c + 1;
			if (pos < line.to && text.charCodeAt(pos) === 0x20) {
				pos++;
				col++;
				contentBaseCol = col;
			} else if (pos < line.to && text.charCodeAt(pos) === 0x09) {
				contentBaseCol = col + 1;
				col = col + (4 - (col % 4));
				pos++;
			} else {
				contentBaseCol = col;
			}
			continue;
		}
		break;
	}

	return { quoteDepth, contentOffset: pos, col, contentBaseCol };
}

/** Measures tab-expanded column indentation (`4`-column tab stops) from `startOffset` to `lineEnd`. */
export function measureIndentAfterOffset(
	text: string,
	startOffset: number,
	lineEnd: number,
	initialCol = 0,
	contentBaseCol = 0,
): { readonly indentCols: number; readonly firstNonWs: number } {
	let col = initialCol;
	let pos = startOffset;
	while (pos < lineEnd) {
		const code = text.charCodeAt(pos);
		if (code === 0x20) {
			col++;
			pos++;
		} else if (code === 0x09) {
			col += 4 - (col % 4);
			pos++;
		} else {
			break;
		}
	}
	return { indentCols: col - contentBaseCol, firstNonWs: pos };
}

/** Checks whether `line` closes an open fenced code block (§3.5). */
export function matchesFenceCloser(
	text: string,
	line: ScannedLine,
	fenceChar: '`' | '~',
	minFenceLength: number,
	fenceQuoteDepth: number,
	maxCloserIndentCols = 3,
): boolean {
	const { quoteDepth, contentOffset, col, contentBaseCol } = peelBlockquoteMarkers(text, line);
	if (quoteDepth !== fenceQuoteDepth) {
		return false;
	}

	const { indentCols, firstNonWs } = measureIndentAfterOffset(
		text,
		contentOffset,
		line.to,
		col,
		contentBaseCol,
	);
	if (
		indentCols > maxCloserIndentCols ||
		firstNonWs >= line.to ||
		text[firstNonWs] !== fenceChar
	) {
		return false;
	}

	let run = 1;
	while (firstNonWs + run < line.to && text[firstNonWs + run] === fenceChar) {
		run++;
	}
	if (run < minFenceLength) {
		return false;
	}

	for (let i = firstNonWs + run; i < line.to; i++) {
		const code = text.charCodeAt(i);
		if (code !== 0x20 && code !== 0x09) return false;
	}
	return true;
}

/** Computes CommonMark list-item content column indent if `firstNonWs` starts a list item. */
export function matchListItemAfterIndent(
	text: string,
	firstNonWs: number,
	lineEnd: number,
	indentCols: number,
	contentBaseCol = 0,
): { readonly contentIndent: number; readonly hasContent: boolean } | null {
	if (firstNonWs >= lineEnd) return null;
	const ch = text.charCodeAt(firstNonWs);
	let markerEnd = -1;

	if (ch === 0x2d /* - */ || ch === 0x2a /* * */ || ch === 0x2b /* + */) {
		markerEnd = firstNonWs + 1;
	} else if (ch >= 0x30 && ch <= 0x39) {
		let d = firstNonWs + 1;
		while (
			d < lineEnd &&
			d - firstNonWs < 9 &&
			text.charCodeAt(d) >= 0x30 &&
			text.charCodeAt(d) <= 0x39
		) {
			d++;
		}
		if (
			d < lineEnd &&
			(text.charCodeAt(d) === 0x2e /* . */ || text.charCodeAt(d) === 0x29) /* ) */
		) {
			markerEnd = d + 1;
		}
	}

	if (markerEnd === -1) return null;
	const markerWidth = markerEnd - firstNonWs;
	if (markerEnd === lineEnd) {
		return { contentIndent: indentCols + markerWidth + 1, hasContent: false };
	}

	const nextCode = text.charCodeAt(markerEnd);
	if (nextCode !== 0x20 && nextCode !== 0x09) {
		return null;
	}

	const markerEndPhysCol = contentBaseCol + indentCols + markerWidth;
	let physCol = markerEndPhysCol;
	let p = markerEnd;
	while (p < lineEnd) {
		const c = text.charCodeAt(p);
		if (c === 0x20) {
			physCol++;
			p++;
		} else if (c === 0x09) {
			physCol += 4 - (physCol % 4);
			p++;
		} else {
			break;
		}
	}

	if (p === lineEnd) {
		return { contentIndent: indentCols + markerWidth + 1, hasContent: false };
	}
	const spacesCols = physCol - markerEndPhysCol;
	const contentIndent =
		spacesCols >= 5 ? indentCols + markerWidth + 1 : indentCols + markerWidth + spacesCols;
	return { contentIndent, hasContent: true };
}
