import { scanUnifiedMarkdown, type TextRange, type UnifiedScanResult } from '@core/scanner';
import type { Context } from 'liquidjs';
import { applyTextEdits, hasUnescapedPipe, type TextEdit } from './content-sections';
import { collectLiquidRawRanges } from './liquid-raw-scanner';
import { TEMPLATE_TARGET_STATE_SYMBOL, type CursorSelectionRange } from './types';

export const RAW_PROTECT_START = '\uFDD0';
export const RAW_PROTECT_END = '\uFDD1';

const SIGNET_INTERIOR_RE = /^ ?\u25CA[\s\u00A0]+\S/;
const BLOCKQUOTE_PREFIX_RE = /^(?: {0,3}>[ \t]?)+/;
const ATX_HEADING_RE = /^[ ]{0,3}#{1,6}(?:[ \t]+|$)/;
const THEMATIC_BREAK_RE = /^[ ]{0,3}(?:-\s*){3,}$|^[ ]{0,3}(?:_\s*){3,}$|^[ ]{0,3}(?:\*\s*){3,}$/;
const LIST_STARTER_RE = /^[ ]{0,3}(?:[-+*][ \t]|\d{1,9}[.)][ \t])/;
const TABLE_DELIMITER_ROW_RE =
	/^[ ]{0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$|^[ ]{0,3}\|[ \t]*:?-+:?[ \t]*\|[ \t]*$/;

export function isNonReactiveTargetContext(ctx: Context): boolean {
	const ctxInternal = ctx as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const rawState =
		ctxInternal.globals?.[TEMPLATE_TARGET_STATE_SYMBOL] ??
		ctxInternal.environments?.[TEMPLATE_TARGET_STATE_SYMBOL];
	return Boolean(
		rawState &&
		typeof rawState === 'object' &&
		(rawState as { isReactive?: unknown }).isReactive === false,
	);
}

/**
 * Strips transient `\uFDD0 ... \uFDD1` raw-tag protection brackets emitted by `RhizomeRawTag`
 * during non-reactive renders, returning the clean Markdown, extracted `rawRanges`, and adjusted
 * `cursorRanges`.
 */
export function stripRawProtectionSentinels(
	rawMarkdown: string,
	cursorRanges: readonly CursorSelectionRange[],
): {
	readonly markdown: string;
	readonly rawRanges: readonly TextRange[];
	readonly cursorRanges: readonly CursorSelectionRange[];
} {
	if (!rawMarkdown.includes(RAW_PROTECT_START) && !rawMarkdown.includes(RAW_PROTECT_END)) {
		return { markdown: rawMarkdown, rawRanges: [], cursorRanges };
	}

	let out = '';
	const rawRanges: TextRange[] = [];
	const removedPositions: number[] = [];
	let openOutFrom: number | null = null;
	let depth = 0;

	for (let i = 0; i < rawMarkdown.length; i++) {
		const code = rawMarkdown.charCodeAt(i);
		if (code === 0xfdd0 /* RAW_PROTECT_START */) {
			removedPositions.push(i);
			if (depth === 0) openOutFrom = out.length;
			depth++;
			continue;
		}
		if (code === 0xfdd1 /* RAW_PROTECT_END */) {
			removedPositions.push(i);
			if (depth > 0) {
				depth--;
				if (depth === 0 && openOutFrom !== null && out.length > openOutFrom) {
					rawRanges.push({ from: openOutFrom, to: out.length });
					openOutFrom = null;
				}
			}
			continue;
		}
		out += rawMarkdown[i]!;
	}
	if (openOutFrom !== null && out.length > openOutFrom) {
		rawRanges.push({ from: openOutFrom, to: out.length });
	}

	const subtractRemoved = (offset: number): number => {
		let lo = 0;
		let hi = removedPositions.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (removedPositions[mid]! < offset) lo = mid + 1;
			else hi = mid;
		}
		return Math.max(0, offset - lo);
	};

	const adjustedCursors =
		cursorRanges.length === 0
			? cursorRanges
			: cursorRanges.map((c) => ({
					anchor: subtractRemoved(c.anchor),
					head: subtractRemoved(c.head),
				}));

	return { markdown: out, rawRanges, cursorRanges: adjustedCursors };
}

function overlapsAny(from: number, to: number, ranges: readonly TextRange[]): boolean {
	for (const r of ranges) {
		if (r.to <= from) continue;
		if (r.from >= to) break;
		return true;
	}
	return false;
}

function stripLineBlockquoteAndCode(
	lineText: string,
	codeCols: readonly TextRange[] | undefined,
): { readonly quoteDepth: number; readonly restRaw: string; readonly restOutsideCode: string } {
	const bq = BLOCKQUOTE_PREFIX_RE.exec(lineText);
	const prefixLen = bq ? bq[0].length : 0;
	let quoteDepth = 0;
	for (let i = 0; i < prefixLen; i++) {
		if (lineText[i] === '>') quoteDepth++;
	}
	const restRaw = lineText.slice(prefixLen);
	if (!codeCols || codeCols.length === 0) {
		return { quoteDepth, restRaw, restOutsideCode: restRaw };
	}
	let stripped = '';
	let cursor = prefixLen;
	for (const c of codeCols) {
		if (c.to <= prefixLen) continue;
		const segFrom = Math.max(prefixLen, c.from);
		if (segFrom > cursor) stripped += lineText.slice(cursor, segFrom);
		cursor = Math.max(cursor, c.to);
	}
	if (cursor < lineText.length) stripped += lineText.slice(cursor);
	return { quoteDepth, restRaw, restOutsideCode: stripped };
}

function detectGfmTableRowIndices(
	markdown: string,
	scan: UnifiedScanResult,
	blockSkipRanges: readonly TextRange[],
	lineCodeRanges: ReadonlyMap<number, readonly TextRange[]>,
): ReadonlySet<number> {
	const count = scan.lines.length;
	const lineMeta = scan.lines.map((line, idx) => {
		const skipLine = overlapsAny(line.from, Math.max(line.from + 1, line.to), blockSkipRanges);
		const lineText = markdown.slice(line.from, line.to);
		const { quoteDepth, restRaw, restOutsideCode } = stripLineBlockquoteAndCode(
			lineText,
			lineCodeRanges.get(idx),
		);
		return {
			skipLine,
			quoteDepth,
			isBlankRest: restRaw.trim().length === 0,
			hasTablePipe: hasUnescapedPipe(restOutsideCode),
			isDelimiterRow: TABLE_DELIMITER_ROW_RE.test(restOutsideCode),
			isHeadingOrBreakOrList:
				ATX_HEADING_RE.test(restRaw) ||
				THEMATIC_BREAK_RE.test(restRaw) ||
				LIST_STARTER_RE.test(restRaw),
		};
	});

	const tableRows = new Set<number>();
	for (let i = 1; i < count; i++) {
		const delim = lineMeta[i]!;
		const header = lineMeta[i - 1]!;
		if (
			delim.skipLine ||
			header.skipLine ||
			header.isBlankRest ||
			tableRows.has(i - 1) ||
			delim.quoteDepth !== header.quoteDepth ||
			!header.hasTablePipe ||
			header.isHeadingOrBreakOrList ||
			!delim.isDelimiterRow
		) {
			continue;
		}
		tableRows.add(i - 1);
		tableRows.add(i);
		let r = i + 1;
		while (r < count) {
			const row = lineMeta[r]!;
			if (
				row.skipLine ||
				row.isBlankRest ||
				row.quoteDepth !== header.quoteDepth ||
				row.isHeadingOrBreakOrList ||
				!row.hasTablePipe
			) {
				break;
			}
			tableRows.add(r);
			r++;
		}
		i = r - 1;
	}
	return tableRows;
}

function escapeUnescapedPipes(text: string): string {
	let out = '';
	for (let i = 0; i < text.length; i++) {
		if (text[i] === '|') {
			let bs = 0;
			let k = i - 1;
			while (k >= 0 && text[k] === '\\') {
				bs++;
				k--;
			}
			if (bs % 2 === 0) {
				out += '\\|';
				continue;
			}
		}
		out += text[i]!;
	}
	return out;
}

function shiftOffset(offset: number, insertPositions: readonly number[]): number {
	if (insertPositions.length === 0) return offset;
	let lo = 0;
	let hi = insertPositions.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (insertPositions[mid]! < offset) lo = mid + 1;
		else hi = mid;
	}
	return offset + lo;
}

/**
 * Finalizes Pass-2 one-time rendered Markdown (`isReactive === false`):
 * 1. Strips any transient `\uFDD0 ... \uFDD1` raw-tag protection brackets (including across
 *    `{% layout %}` / `{% block %}` / `{% callout %}` boundaries).
 * 2. Escapes unescaped `|` (`\|`) inside single-line `◊ ...` inline Rhizome spans on true GFM
 *    table rows while shifting `cursorRanges` for every inserted `\`.
 */
export function finalizeOneTimeRootMarkdownAndCursors(
	ctx: Context,
	rawMarkdown: string,
	rawCursorRanges: readonly CursorSelectionRange[],
	emittedRawRanges: readonly TextRange[] = [],
): {
	readonly markdown: string;
	readonly cursorRanges: readonly CursorSelectionRange[];
} {
	if (!isNonReactiveTargetContext(ctx) || rawMarkdown.length === 0) {
		return { markdown: rawMarkdown, cursorRanges: rawCursorRanges };
	}

	const stripped = stripRawProtectionSentinels(rawMarkdown, rawCursorRanges);
	const markdown = stripped.markdown;
	const cursorRanges = stripped.cursorRanges;
	if (!markdown.includes('|')) {
		return { markdown, cursorRanges };
	}

	const scan = scanUnifiedMarkdown(markdown);
	const blockSkipRanges: TextRange[] = [];
	for (const r of scan.excludedRanges) {
		if (r.kind === 'fenced-code' || r.kind === 'indented-code' || r.kind === 'block-comment') {
			blockSkipRanges.push({ from: r.from, to: r.to });
		}
	}
	const literalRawRanges = collectLiquidRawRanges(markdown, blockSkipRanges);
	const allProtected: TextRange[] = [
		...blockSkipRanges,
		...literalRawRanges,
		...stripped.rawRanges,
		...emittedRawRanges,
	].sort((a, b) => a.from - b.from || a.to - b.to);

	const lineCodeRanges = new Map<number, TextRange[]>();
	for (const r of scan.excludedRanges) {
		if (r.kind !== 'inline-code' || r.startLineIndex !== r.endLineIndex) continue;
		const line = scan.lines[r.startLineIndex];
		if (!line) continue;
		let list = lineCodeRanges.get(r.startLineIndex);
		if (!list) {
			list = [];
			lineCodeRanges.set(r.startLineIndex, list);
		}
		list.push({ from: r.from - line.from, to: r.to - line.from });
	}

	const gfmTableRows = detectGfmTableRowIndices(markdown, scan, blockSkipRanges, lineCodeRanges);
	if (gfmTableRows.size === 0) {
		return { markdown, cursorRanges };
	}

	const edits: TextEdit[] = [];
	const backslashInsertOffsets: number[] = [];

	for (const r of scan.excludedRanges) {
		if (r.kind !== 'inline-code' || r.startLineIndex !== r.endLineIndex) continue;
		if (!gfmTableRows.has(r.startLineIndex)) continue;
		if (overlapsAny(r.from, r.to, allProtected)) continue;

		let ticks = 0;
		while (r.from + ticks < r.to && markdown[r.from + ticks] === '`') ticks++;
		const intFrom = r.from + ticks;
		const intTo = r.to - ticks;
		if (intTo <= intFrom) continue;

		const rawInterior = markdown.slice(intFrom, intTo);
		if (
			rawInterior.length < 3 ||
			!rawInterior.includes('|') ||
			!SIGNET_INTERIOR_RE.test(rawInterior)
		) {
			continue;
		}

		const escapedInterior = escapeUnescapedPipes(rawInterior);
		if (escapedInterior === rawInterior) continue;

		for (let i = 0; i < rawInterior.length; i++) {
			if (rawInterior[i] === '|') {
				let bs = 0;
				let k = i - 1;
				while (k >= 0 && rawInterior[k] === '\\') {
					bs++;
					k--;
				}
				if (bs % 2 === 0) backslashInsertOffsets.push(intFrom + i);
			}
		}

		edits.push({ from: intFrom, to: intTo, replacement: escapedInterior });
	}

	if (edits.length === 0) {
		return { markdown, cursorRanges };
	}

	const nextMarkdown = applyTextEdits(markdown, edits);
	const nextCursors =
		cursorRanges.length === 0
			? cursorRanges
			: cursorRanges.map((c) => ({
					anchor: shiftOffset(c.anchor, backslashInsertOffsets),
					head: shiftOffset(c.head, backslashInsertOffsets),
				}));

	return { markdown: nextMarkdown, cursorRanges: nextCursors };
}
