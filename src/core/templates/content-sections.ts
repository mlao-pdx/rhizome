import {
	isBlankLine,
	peelBlockquoteMarkers,
	type ScannedLine,
	scanUnifiedMarkdown,
	type TextRange,
	type UnifiedScanResult,
} from '@core/scanner';
import type { ParsedExcludeSet, ParsedSectionSelector } from './content-rules';
import { findYamlFrontmatterEndLine, parseOpeningFenceLine } from './template-blocks';

/**
 * Fence-aware ATX (`H1`–`H6`) or Setext (`H1`–`H2`) heading span with computed subtree end offset.
 */
export interface DetectedHeading {
	readonly kind: 'atx' | 'setext';
	readonly level: 1 | 2 | 3 | 4 | 5 | 6;
	readonly cleanTitle: string;
	readonly rawTitleText: string;
	readonly startLineIndex: number;
	readonly endLineIndex: number;
	readonly from: number;
	readonly headingEnd: number;
	readonly subtreeTo: number;
}

export interface TextEdit {
	readonly from: number;
	readonly to: number;
	readonly replacement: string;
}

const ATX_LINE_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+[ \t]*)?$/;
const SETEXT_UNDERLINE_RE = /^ {0,3}(=+|-+)[ \t]*$/;
const SETEXT_DISQUALIFIER_RE =
	/^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|[-*+][ \t]|\d+[.)][ \t]|`{3,}|~{3,}|%%|(?:-[ \t]*){3,}$|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$)/;
const TRAILING_BLOCK_ID_RE = /[ \t]+\^([A-Za-z0-9-]+)[ \t]*$/;
const STANDALONE_BLOCK_ID_RE = /^ {0,3}\^([A-Za-z0-9-]+)[ \t]*$/;
const CALLOUT_OPEN_RE = /^( {0,3}(?:>[ \t]*)+)\[!([A-Za-z0-9_-]+)\]/;
const TASK_ITEM_RE = /^( {0,3}(?:>[ \t]*)*)([ \t]*)(?:[-*+]|\d+[.)])[ \t]+\[[^\]\r\n]\](?:[ \t]|$)/;
const TABLE_DELIM_RE =
	/^(?: {0,3}>[ \t]*)*[ \t]*(?:\|(?:[ \t]*:?-+:?[ \t]*\|)+|(?:\|[ \t]*)?:?-+:?[ \t]*\|[ \t]*:?-+:?(?:[ \t]*\|[ \t]*:?-+:?)*\|?)[ \t]*$/;
const FOOTNOTE_DEF_RE = /^ {0,3}\[\^[^\]\s]+\]:/;

/**
 * Returns `true` when `text` contains at least one unescaped `'|'` character (older iOS safe, no regex lookbehind).
 */
export function hasUnescapedPipe(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== '|') continue;
		let backslashes = 0;
		let k = i - 1;
		while (k >= 0 && text[k] === '\\') {
			backslashes++;
			k--;
		}
		if (backslashes % 2 === 0) return true;
	}
	return false;
}

/**
 * Builds a fast line-index lookup set for lines covered by fenced/indented code or block comments.
 */
export function buildExcludedLineSet(scan: UnifiedScanResult): ReadonlySet<number> {
	const set = new Set<number>();
	for (const r of scan.excludedRanges) {
		if (r.kind === 'inline-code') continue;
		for (let i = r.startLineIndex; i <= r.endLineIndex; i++) {
			set.add(i);
		}
	}
	return set;
}

/**
 * Applies non-overlapping or overlapping {@link TextEdit}s to `text` (removed spans win over rewrites).
 */
export function applyTextEdits(text: string, edits: readonly TextEdit[]): string {
	if (edits.length === 0) return text;
	const sorted = [...edits].sort(
		(a, b) => a.from - b.from || a.replacement.length - b.replacement.length || b.to - a.to,
	);
	let out = '';
	let cursor = 0;
	for (const ed of sorted) {
		if (ed.to < cursor || ed.from < cursor) {
			if (ed.replacement === '' && ed.to > cursor) {
				cursor = ed.to;
			}
			continue;
		}
		if (ed.from > cursor) {
			out += text.slice(cursor, ed.from);
		}
		out += ed.replacement;
		cursor = ed.to;
	}
	if (cursor < text.length) {
		out += text.slice(cursor);
	}
	return out;
}

/**
 * Normalizes line endings to `\n` and unconditionally strips leading YAML frontmatter (`--- ... ---`).
 */
export function stripLeadingFrontmatter(rawContent: string): string {
	if (rawContent.length === 0) return '';
	const normalized = rawContent.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
	const lines = normalized.split('\n');
	const fmEndLine = findYamlFrontmatterEndLine((i) => lines[i] ?? '', lines.length);
	if (fmEndLine === -1) {
		return normalized;
	}
	return lines.slice(fmEndLine + 1).join('\n');
}

/**
 * Detects ATX (`H1`–`H6`) and Setext (`H1`–`H2`) headings outside code/comment blocks and computes subtrees.
 */
export function detectMarkdownHeadings(
	text: string,
	scan: UnifiedScanResult,
): readonly DetectedHeading[] {
	const excludedLines = buildExcludedLineSet(scan);
	const lines = scan.lines;
	const rawHeadings: Omit<DetectedHeading, 'subtreeTo'>[] = [];

	for (let i = 0; i < lines.length; i++) {
		if (excludedLines.has(i)) continue;
		const line = lines[i]!;
		const lineStr = text.slice(line.from, line.to);
		const atx = ATX_LINE_RE.exec(lineStr);
		if (atx) {
			const level = atx[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
			const rawTitleText = (atx[2] ?? '').trim();
			const cleanTitle = rawTitleText.replace(TRAILING_BLOCK_ID_RE, '').trim();
			rawHeadings.push({
				kind: 'atx',
				level,
				cleanTitle,
				rawTitleText,
				startLineIndex: i,
				endLineIndex: i,
				from: line.from,
				headingEnd: line.lineBreakEnd,
			});
			continue;
		}
		if (
			i + 1 < lines.length &&
			!excludedLines.has(i + 1) &&
			!isBlankLine(text, line) &&
			!SETEXT_DISQUALIFIER_RE.test(lineStr)
		) {
			const nextLine = lines[i + 1]!;
			const nextStr = text.slice(nextLine.from, nextLine.to);
			const setext = SETEXT_UNDERLINE_RE.exec(nextStr);
			if (setext) {
				const level: 1 | 2 = setext[1]![0] === '=' ? 1 : 2;
				const rawTitleText = lineStr.trim();
				const cleanTitle = rawTitleText.replace(TRAILING_BLOCK_ID_RE, '').trim();
				rawHeadings.push({
					kind: 'setext',
					level,
					cleanTitle,
					rawTitleText,
					startLineIndex: i,
					endLineIndex: i + 1,
					from: line.from,
					headingEnd: nextLine.lineBreakEnd,
				});
				i++;
			}
		}
	}

	const out = new Array<DetectedHeading>(rawHeadings.length);
	const stack: Array<{ readonly level: number; readonly from: number }> = [];
	for (let idx = rawHeadings.length - 1; idx >= 0; idx--) {
		const h = rawHeadings[idx]!;
		while (stack.length > 0 && stack[stack.length - 1]!.level > h.level) {
			stack.pop();
		}
		const subtreeTo = stack.length > 0 ? stack[stack.length - 1]!.from : text.length;
		stack.push({ level: h.level, from: h.from });
		out[idx] = Object.freeze({ ...h, subtreeTo });
	}
	return out;
}

function findMatchingHeadings(
	headings: readonly DetectedHeading[],
	path: readonly string[],
	onlyFirst: boolean,
): readonly DetectedHeading[] {
	if (path.length === 0) return [];
	const results: DetectedHeading[] = [];
	const matchRecursive = (segIdx: number, rangeFrom: number, rangeTo: number): boolean => {
		const targetLower = path[segIdx]!.toLowerCase();
		for (const h of headings) {
			if (h.from < rangeFrom) continue;
			if (h.from >= rangeTo) break;
			if (h.cleanTitle.toLowerCase() !== targetLower) continue;
			if (segIdx === path.length - 1) {
				results.push(h);
				if (onlyFirst) return true;
			} else if (matchRecursive(segIdx + 1, h.headingEnd, h.subtreeTo) && onlyFirst) {
				return true;
			}
		}
		return false;
	};
	matchRecursive(0, 0, Number.MAX_SAFE_INTEGER);
	return results;
}

interface MatchedBlockSpan {
	readonly blockRange: TextRange;
	readonly anchorRange: TextRange;
}

function findBlocksById(
	text: string,
	scan: UnifiedScanResult,
	targetIdLower: string,
): readonly MatchedBlockSpan[] {
	const excludedLines = buildExcludedLineSet(scan);
	const lines = scan.lines;
	const matches: MatchedBlockSpan[] = [];

	for (let i = 0; i < lines.length; i++) {
		if (excludedLines.has(i)) continue;
		const line = lines[i]!;
		const lineStr = text.slice(line.from, line.to);

		const standalone = STANDALONE_BLOCK_ID_RE.exec(lineStr);
		if (standalone && standalone[1]!.toLowerCase() === targetIdLower) {
			let prevIdx = i - 1;
			if (prevIdx >= 0 && isBlankLine(text, lines[prevIdx]!)) {
				prevIdx--;
			}
			if (prevIdx >= 0) {
				const codeBlock = scan.excludedRanges.find(
					(r) =>
						(r.kind === 'fenced-code' || r.kind === 'indented-code') &&
						r.endLineIndex === prevIdx,
				);
				const blockStartIdx = codeBlock
					? codeBlock.startLineIndex
					: findContiguousBlockStart(text, lines, excludedLines, prevIdx);
				matches.push({
					blockRange: {
						from: lines[blockStartIdx]!.from,
						to: lines[prevIdx]!.lineBreakEnd,
					},
					anchorRange: { from: lines[prevIdx]!.to, to: line.lineBreakEnd },
				});
			}
			continue;
		}

		const trailing = TRAILING_BLOCK_ID_RE.exec(lineStr);
		if (trailing && trailing[1]!.toLowerCase() === targetIdLower) {
			const anchorFrom = line.from + trailing.index;
			if (ATX_LINE_RE.test(lineStr)) {
				matches.push({
					blockRange: { from: line.from, to: line.lineBreakEnd },
					anchorRange: { from: anchorFrom, to: line.to },
				});
				continue;
			}
			const listMatch = /^( {0,3}(?:>[ \t]*)*)([ \t]*)(?:[-*+]|\d+[.)])[ \t]+/.exec(lineStr);
			if (listMatch) {
				const baseQuote = peelBlockquoteMarkers(text, line).quoteDepth;
				const baseIndent = listMatch[2]!.length;
				let endIdx = i;
				while (endIdx + 1 < lines.length && !excludedLines.has(endIdx + 1)) {
					const nl = lines[endIdx + 1]!;
					if (isBlankLine(text, nl)) break;
					if (peelBlockquoteMarkers(text, nl).quoteDepth !== baseQuote) break;
					const nlStr = text.slice(nl.from, nl.to);
					const leadWs = /^(?: {0,3}>[ \t]*)*([ \t]*)/.exec(nlStr)?.[1]?.length ?? 0;
					if (leadWs <= baseIndent) break;
					endIdx++;
				}
				matches.push({
					blockRange: { from: line.from, to: lines[endIdx]!.lineBreakEnd },
					anchorRange: { from: anchorFrom, to: line.to },
				});
				continue;
			}
			const startIdx = findContiguousBlockStart(text, lines, excludedLines, i);
			let endIdx = i;
			while (
				endIdx + 1 < lines.length &&
				!excludedLines.has(endIdx + 1) &&
				!isBlankLine(text, lines[endIdx + 1]!) &&
				!ATX_LINE_RE.test(text.slice(lines[endIdx + 1]!.from, lines[endIdx + 1]!.to))
			) {
				endIdx++;
			}
			matches.push({
				blockRange: { from: lines[startIdx]!.from, to: lines[endIdx]!.lineBreakEnd },
				anchorRange: { from: anchorFrom, to: line.to },
			});
		}
	}
	return matches;
}

function findContiguousBlockStart(
	text: string,
	lines: readonly ScannedLine[],
	excludedLines: ReadonlySet<number>,
	endIdx: number,
): number {
	let idx = endIdx;
	while (idx > 0 && !excludedLines.has(idx - 1) && !isBlankLine(text, lines[idx - 1]!)) {
		const prevStr = text.slice(lines[idx - 1]!.from, lines[idx - 1]!.to);
		if (ATX_LINE_RE.test(prevStr) || STANDALONE_BLOCK_ID_RE.test(prevStr)) break;
		idx--;
	}
	return idx;
}

/**
 * Stage 1 positive `<SectionExpr>` slicer (`whole`, `#Heading` subtree, or `^block-id` with matched anchor stripped).
 */
export function slicePositiveSection(bodyText: string, selector: ParsedSectionSelector): string {
	if (selector.kind === 'whole' || bodyText.length === 0) {
		return bodyText;
	}
	const scan = scanUnifiedMarkdown(bodyText);
	if (selector.kind === 'heading') {
		const headings = detectMarkdownHeadings(bodyText, scan);
		const found = findMatchingHeadings(headings, selector.path, true)[0];
		return found ? bodyText.slice(found.from, found.subtreeTo) : '';
	}
	const blockMatch = findBlocksById(bodyText, scan, selector.id.toLowerCase())[0];
	if (!blockMatch) return '';
	const { blockRange, anchorRange } = blockMatch;
	if (anchorRange.from >= blockRange.from && anchorRange.to <= blockRange.to) {
		return (
			bodyText.slice(blockRange.from, anchorRange.from) +
			bodyText.slice(anchorRange.to, blockRange.to)
		);
	}
	return bodyText.slice(blockRange.from, blockRange.to);
}

/**
 * Stage 2 structural block transformer: handles embedded `rhizome` / `rhizome-sample` fences
 * (`isReactive` stripping vs. one-time `from "<sourcePath>"` rewriting) and structural `exclude:` rules.
 */
export function applyStage2BlockTransforms(
	unitText: string,
	options: {
		readonly exclude: ParsedExcludeSet;
		readonly isReactive: boolean;
		readonly sourcePath: string;
		readonly configDir: string | null;
	},
): string {
	if (unitText.length === 0) return '';
	const scan = scanUnifiedMarkdown(unitText);
	const lines = scan.lines;
	const excludedLines = buildExcludedLineSet(scan);
	const { exclude, isReactive, sourcePath, configDir } = options;
	const edits: TextEdit[] = [];

	for (const r of scan.excludedRanges) {
		const blockEnd = lines[r.endLineIndex]?.lineBreakEnd ?? r.to;
		if (r.kind === 'indented-code') {
			if (exclude.codeblocks) {
				edits.push({ from: r.from, to: blockEnd, replacement: '' });
			}
			continue;
		}
		if (r.kind !== 'fenced-code') continue;
		const lang = (r.infoString ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
		const isRhizomeFence = lang === 'rhizome' || lang === 'rhizome-sample';
		if (isRhizomeFence && isReactive) {
			edits.push({ from: r.from, to: blockEnd, replacement: '' });
			continue;
		}
		if (exclude.codeblocks || (lang.length > 0 && exclude.codeLanguages.has(lang))) {
			edits.push({ from: r.from, to: blockEnd, replacement: '' });
			continue;
		}
		if (isRhizomeFence && !isReactive && sourcePath.length > 0) {
			const openLine = lines[r.startLineIndex]!;
			const openStr = unitText.slice(openLine.from, openLine.to);
			const parsed = parseOpeningFenceLine(
				openStr,
				0,
				configDir !== null ? { configDir } : undefined,
			);
			if (
				parsed !== null &&
				parsed.flavor !== null &&
				parsed.fenceInfoError === null &&
				parsed.fromPath === null
			) {
				const leadIndent = /^ {0,3}/.exec(openStr)?.[0] ?? '';
				const marker = parsed.markerChar.repeat(parsed.markerLen);
				const escapedPath = sourcePath.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
				const tabSuffix = parsed.tabMode !== 'background' ? ` ${parsed.tabMode}` : '';
				edits.push({
					from: openLine.from,
					to: openLine.to,
					replacement: `${leadIndent}${marker}${parsed.flavor} from "${escapedPath}"${tabSuffix}`,
				});
			}
		}
	}

	if (exclude.headings.length > 0) {
		const headings = detectMarkdownHeadings(unitText, scan);
		for (const hPath of exclude.headings) {
			for (const h of findMatchingHeadings(headings, hPath, false)) {
				edits.push({ from: h.from, to: h.subtreeTo, replacement: '' });
			}
		}
	}

	if (exclude.blocks.size > 0) {
		for (const blockId of exclude.blocks) {
			for (const m of findBlocksById(unitText, scan, blockId)) {
				edits.push({
					from: Math.min(m.blockRange.from, m.anchorRange.from),
					to: Math.max(m.blockRange.to, m.anchorRange.to),
					replacement: '',
				});
			}
		}
	}

	for (let i = 0; i < lines.length; i++) {
		if (excludedLines.has(i)) continue;
		const line = lines[i]!;
		const lineStr = unitText.slice(line.from, line.to);

		if (exclude.callouts || exclude.calloutTypes.size > 0) {
			const cm = CALLOUT_OPEN_RE.exec(lineStr);
			if (cm) {
				const cType = cm[2]!.toLowerCase();
				if (exclude.callouts || exclude.calloutTypes.has(cType)) {
					const baseDepth = peelBlockquoteMarkers(unitText, line).quoteDepth;
					let endIdx = i;
					while (
						endIdx + 1 < lines.length &&
						!excludedLines.has(endIdx + 1) &&
						peelBlockquoteMarkers(unitText, lines[endIdx + 1]!).quoteDepth >= baseDepth
					) {
						endIdx++;
					}
					edits.push({
						from: line.from,
						to: lines[endIdx]!.lineBreakEnd,
						replacement: '',
					});
					i = endIdx;
					continue;
				}
			}
		}

		if (exclude.tasks) {
			const tm = TASK_ITEM_RE.exec(lineStr);
			if (tm) {
				const baseDepth = peelBlockquoteMarkers(unitText, line).quoteDepth;
				const baseIndent = tm[2]!.length;
				let endIdx = i;
				while (endIdx + 1 < lines.length && !excludedLines.has(endIdx + 1)) {
					const nl = lines[endIdx + 1]!;
					if (isBlankLine(unitText, nl)) break;
					if (peelBlockquoteMarkers(unitText, nl).quoteDepth !== baseDepth) break;
					const nlStr = unitText.slice(nl.from, nl.to);
					const leadWs = /^(?: {0,3}>[ \t]*)*([ \t]*)/.exec(nlStr)?.[1]?.length ?? 0;
					if (leadWs <= baseIndent) break;
					endIdx++;
				}
				edits.push({ from: line.from, to: lines[endIdx]!.lineBreakEnd, replacement: '' });
				i = endIdx;
				continue;
			}
		}

		if (
			exclude.tables &&
			i + 1 < lines.length &&
			!excludedLines.has(i + 1) &&
			hasUnescapedPipe(lineStr) &&
			!ATX_LINE_RE.test(lineStr)
		) {
			const delimLine = lines[i + 1]!;
			const delimStr = unitText.slice(delimLine.from, delimLine.to);
			const baseDepth = peelBlockquoteMarkers(unitText, line).quoteDepth;
			if (
				TABLE_DELIM_RE.test(delimStr) &&
				peelBlockquoteMarkers(unitText, delimLine).quoteDepth === baseDepth
			) {
				let endIdx = i + 1;
				while (endIdx + 1 < lines.length && !excludedLines.has(endIdx + 1)) {
					const rowLine = lines[endIdx + 1]!;
					if (isBlankLine(unitText, rowLine)) break;
					if (peelBlockquoteMarkers(unitText, rowLine).quoteDepth !== baseDepth) break;
					const rowStr = unitText.slice(rowLine.from, rowLine.to);
					if (!hasUnescapedPipe(rowStr) || ATX_LINE_RE.test(rowStr)) break;
					endIdx++;
				}
				edits.push({ from: line.from, to: lines[endIdx]!.lineBreakEnd, replacement: '' });
				i = endIdx;
				continue;
			}
		}

		if (exclude.footnotes && FOOTNOTE_DEF_RE.test(lineStr)) {
			let endIdx = i;
			while (endIdx + 1 < lines.length && !excludedLines.has(endIdx + 1)) {
				const nl = lines[endIdx + 1]!;
				const nlStr = unitText.slice(nl.from, nl.to);
				if (/^(?: {4}|\t)/.test(nlStr)) {
					endIdx++;
					continue;
				}
				if (
					isBlankLine(unitText, nl) &&
					endIdx + 2 < lines.length &&
					/^(?: {4}|\t)/.test(
						unitText.slice(lines[endIdx + 2]!.from, lines[endIdx + 2]!.to),
					)
				) {
					endIdx += 2;
					continue;
				}
				break;
			}
			edits.push({ from: line.from, to: lines[endIdx]!.lineBreakEnd, replacement: '' });
			i = endIdx;
		}
	}

	return applyTextEdits(unitText, edits);
}
