import type { ObsidianBodyScannerCacheInput, ObsidianListItemCacheInput } from './body-scanner';
import {
	PROSE_HEADING_LINE_RE,
	PROSE_LIST_MARKER_RE,
	PROSE_SKIPPED_SECTION_TYPES,
	PROSE_THEMATIC_BREAK_RE,
	splitProseLinesWithOffsets,
} from './prose-masker';
import { TASK_LINE_RE } from './task-extractor';

/** Bit flags per logical block in `PartitionedProseBlocks.blockFlags`. */
export const BLOCK_FLAG_COUNT_AS_PROSE = 1;
export const BLOCK_FLAG_TABLE_ROW = 2;

export interface PartitionedProseBlocks {
	/** Packed `[rawStartOffset, rawEndOffset)` UTF-16 ranges in raw `text` (`blockCount * 2`). */
	readonly rawBlockSpans: Uint32Array;
	/** Packed `[maskedStartOffset, maskedEndOffset)` UTF-16 ranges in `maskedText` (`blockCount * 2`). */
	readonly maskedBlockSpans: Uint32Array;
	/** Bitmask per block (`BLOCK_FLAG_COUNT_AS_PROSE | BLOCK_FLAG_TABLE_ROW`). */
	readonly blockFlags: Uint8Array;
}

const GFM_TABLE_ROW_RE = /^[ \t]*\|.*\|[ \t]*$/;
const GFM_TABLE_DELIMITER_RE = /^[ \t]*\|?(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*:?-+:?[ \t]*\|?[ \t]*$/;
const CALLOUT_FIRST_LINE_RE = /^[\s\t]*>[ \t]*\[![^\r\n\]]+\][+-]?/;
const QUOTE_BLANK_SEP_RE = /^[\s\t]*>(?:[\s\t>])*$/;

function measureLeadingIndent(line: string): number {
	let cols = 0;
	for (let i = 0; i < line.length; i++) {
		const c = line.charCodeAt(i);
		if (c === 32) cols += 1;
		else if (c === 9) cols += 4;
		else break;
	}
	return cols;
}

function isLineTableRowCandidate(
	rawLines: readonly string[],
	lineIdx: number,
	skippedLines: Uint8Array,
): boolean {
	if (lineIdx < 0 || lineIdx >= rawLines.length || skippedLines[lineIdx]) return false;
	const line = rawLines[lineIdx]!;
	if (!line.includes('|')) return false;
	return GFM_TABLE_ROW_RE.test(line) || GFM_TABLE_DELIMITER_RE.test(rawLines[lineIdx + 1] ?? '');
}

function buildTaskAncestorLookup(
	listItems: readonly ObsidianListItemCacheInput[],
): ReadonlySet<ObsidianListItemCacheInput> {
	const taskItems = new Set<ObsidianListItemCacheInput>();
	if (listItems.length === 0) return taskItems;
	const byStartLine = new Map<number, ObsidianListItemCacheInput>();
	for (const it of listItems) byStartLine.set(it.position.start.line, it);
	for (const it of listItems) {
		let cur: ObsidianListItemCacheInput | undefined = it;
		for (let guard = 0; cur && guard < 64; guard++) {
			if (cur.task !== undefined) {
				taskItems.add(it);
				break;
			}
			cur = cur.parent >= 0 ? byStartLine.get(cur.parent) : undefined;
		}
	}
	return taskItems;
}

/** Partitions a Markdown note into unified raw + masked logical blocks for `search()`, `mentions`, and `prose.*`. */
export function buildUnifiedProseBlocks(
	rawLines: readonly string[],
	rawLineOffsets: readonly number[],
	maskedText: string,
	skippedLines: Uint8Array,
	cache?: ObsidianBodyScannerCacheInput | null,
): PartitionedProseBlocks {
	const maskedSplit = splitProseLinesWithOffsets(maskedText);
	const maskedLines = maskedSplit.lines;
	const maskedOffsets = maskedSplit.lineOffsets;
	const lineCount = Math.min(rawLines.length, maskedLines.length);

	const rawPairs: number[] = [];
	const maskedPairs: number[] = [];
	const flags: number[] = [];

	const pushLineRange = (startLine: number, endLineInclusive: number, flagBits: number): void => {
		if (startLine > endLineInclusive || startLine < 0 || endLineInclusive >= lineCount) return;
		const rStart = rawLineOffsets[startLine]!;
		const rEnd = rawLineOffsets[endLineInclusive]! + rawLines[endLineInclusive]!.length;
		const mStart = maskedOffsets[startLine]!;
		const mEnd = maskedOffsets[endLineInclusive]! + maskedLines[endLineInclusive]!.length;
		if (rEnd > rStart || mEnd > mStart) {
			rawPairs.push(rStart, rEnd);
			maskedPairs.push(mStart, mEnd);
			flags.push(flagBits);
		}
	};

	const emitQuoteSectionLines = (sLine: number, eLine: number): void => {
		let curStart = -1;
		for (let l = sLine; l <= eLine && l < lineCount; l++) {
			if (skippedLines[l]) continue;
			const rLine = rawLines[l]!;
			if (rLine.trim().length === 0 || QUOTE_BLANK_SEP_RE.test(rLine)) {
				if (curStart !== -1) {
					pushLineRange(curStart, l - 1, BLOCK_FLAG_COUNT_AS_PROSE);
					curStart = -1;
				}
				continue;
			}
			if (l === sLine && CALLOUT_FIRST_LINE_RE.test(rLine)) {
				pushLineRange(l, l, BLOCK_FLAG_COUNT_AS_PROSE);
				continue;
			}
			if (curStart === -1) curStart = l;
		}
		if (curStart !== -1) {
			pushLineRange(curStart, Math.min(eLine, lineCount - 1), BLOCK_FLAG_COUNT_AS_PROSE);
		}
	};

	const emitTableSectionLines = (sLine: number, eLine: number): void => {
		for (let l = sLine; l <= eLine && l < lineCount; l++) {
			if (skippedLines[l]) continue;
			const rLine = rawLines[l]!;
			if (rLine.trim().length === 0 || GFM_TABLE_DELIMITER_RE.test(rLine)) continue;
			pushLineRange(l, l, BLOCK_FLAG_COUNT_AS_PROSE | BLOCK_FLAG_TABLE_ROW);
		}
	};

	const emitListItemLines = (sLine: number, eLine: number, isTask: boolean): void => {
		const flagBits = isTask ? 0 : BLOCK_FLAG_COUNT_AS_PROSE;
		let curStart = -1;
		for (let l = sLine; l <= eLine && l < lineCount; l++) {
			if (skippedLines[l]) continue;
			if (rawLines[l]!.trim().length === 0) {
				if (curStart !== -1) {
					pushLineRange(curStart, l - 1, flagBits);
					curStart = -1;
				}
				continue;
			}
			if (curStart === -1) curStart = l;
		}
		if (curStart !== -1) {
			pushLineRange(curStart, Math.min(eLine, lineCount - 1), flagBits);
		}
	};

	if (cache?.sections && cache.sections.length > 0) {
		const sortedSecs = [...cache.sections].sort(
			(a, b) => a.position.start.offset - b.position.start.offset,
		);
		const sortedItems = cache.listItems
			? [...cache.listItems].sort((a, b) => a.position.start.offset - b.position.start.offset)
			: [];
		const taskItemSet = buildTaskAncestorLookup(sortedItems);

		let itemCursor = 0;
		for (const sec of sortedSecs) {
			if (PROSE_SKIPPED_SECTION_TYPES.has(sec.type)) continue;
			const sLine = Math.max(0, sec.position.start.line);
			const eLine = Math.min(lineCount - 1, sec.position.end.line);
			if (eLine < sLine) continue;

			if (sec.type === 'blockquote' || sec.type === 'callout') {
				emitQuoteSectionLines(sLine, eLine);
				continue;
			}
			if (sec.type === 'table') {
				emitTableSectionLines(sLine, eLine);
				continue;
			}
			if (sec.type === 'list' && sortedItems.length > 0) {
				while (
					itemCursor < sortedItems.length &&
					sortedItems[itemCursor]!.position.start.line < sLine
				) {
					itemCursor++;
				}
				const sliceStart = itemCursor;
				while (
					itemCursor < sortedItems.length &&
					sortedItems[itemCursor]!.position.start.line <= eLine
				) {
					itemCursor++;
				}
				if (itemCursor > sliceStart) {
					for (let k = sliceStart; k < itemCursor; k++) {
						const it = sortedItems[k]!;
						const nextItemStartLine =
							k + 1 < itemCursor
								? sortedItems[k + 1]!.position.start.line - 1
								: eLine;
						const itemEndLine = Math.min(
							it.position.end.line,
							nextItemStartLine,
							eLine,
						);
						emitListItemLines(
							it.position.start.line,
							Math.max(it.position.start.line, itemEndLine),
							taskItemSet.has(it),
						);
					}
					continue;
				}
			}
			pushLineRange(sLine, eLine, BLOCK_FLAG_COUNT_AS_PROSE);
		}

		return {
			rawBlockSpans: new Uint32Array(rawPairs),
			maskedBlockSpans: new Uint32Array(maskedPairs),
			blockFlags: new Uint8Array(flags),
		};
	}

	// Raw-Markdown line-by-line fallback (aligned with CachedMetadata behavior)
	let curStart = -1;
	let curKind: 'none' | 'para' | 'list' | 'quote' = 'none';
	let curIsTask = false;
	let activeTaskIndent = -1;
	let inTable = false;

	const flush = (endLineInclusive: number): void => {
		if (curStart !== -1 && endLineInclusive >= curStart) {
			pushLineRange(curStart, endLineInclusive, curIsTask ? 0 : BLOCK_FLAG_COUNT_AS_PROSE);
		}
		curStart = -1;
		curKind = 'none';
		curIsTask = false;
	};

	for (let l = 0; l < lineCount; l++) {
		if (skippedLines[l]) {
			flush(l - 1);
			activeTaskIndent = -1;
			inTable = false;
			continue;
		}
		const line = rawLines[l]!;
		const trimmed = line.trim();
		if (trimmed.length === 0 || PROSE_THEMATIC_BREAK_RE.test(line)) {
			flush(l - 1);
			if (PROSE_THEMATIC_BREAK_RE.test(line)) activeTaskIndent = -1;
			inTable = false;
			continue;
		}

		// Table header / delimiter / body rows
		if (inTable && line.includes('|')) {
			if (!GFM_TABLE_DELIMITER_RE.test(line)) {
				pushLineRange(l, l, BLOCK_FLAG_COUNT_AS_PROSE | BLOCK_FLAG_TABLE_ROW);
			}
			continue;
		}
		if (!inTable && isLineTableRowCandidate(rawLines, l, skippedLines)) {
			const nextLine = l + 1 < lineCount ? rawLines[l + 1]! : '';
			if (GFM_TABLE_DELIMITER_RE.test(nextLine) || GFM_TABLE_ROW_RE.test(line)) {
				flush(l - 1);
				activeTaskIndent = -1;
				inTable = true;
				if (!GFM_TABLE_DELIMITER_RE.test(line)) {
					pushLineRange(l, l, BLOCK_FLAG_COUNT_AS_PROSE | BLOCK_FLAG_TABLE_ROW);
				}
				continue;
			}
		}
		inTable = false;

		if (PROSE_HEADING_LINE_RE.test(line)) {
			flush(l - 1);
			activeTaskIndent = -1;
			pushLineRange(l, l, BLOCK_FLAG_COUNT_AS_PROSE);
			continue;
		}

		if (/^[\s\t]*>/.test(line)) {
			activeTaskIndent = -1;
			if (QUOTE_BLANK_SEP_RE.test(line)) {
				flush(l - 1);
				continue;
			}
			if (CALLOUT_FIRST_LINE_RE.test(line) && curKind !== 'quote') {
				flush(l - 1);
				pushLineRange(l, l, BLOCK_FLAG_COUNT_AS_PROSE);
				continue;
			}
			if (curKind !== 'quote') {
				flush(l - 1);
				curKind = 'quote';
				curStart = l;
				curIsTask = false;
			}
			continue;
		}

		if (PROSE_LIST_MARKER_RE.test(line)) {
			flush(l - 1);
			const indent = measureLeadingIndent(line);
			const directTask = TASK_LINE_RE.test(line);
			let inheritedTask = false;
			if (directTask) {
				if (activeTaskIndent === -1 || indent < activeTaskIndent) {
					activeTaskIndent = indent;
				}
				inheritedTask = true;
			} else if (activeTaskIndent !== -1 && indent > activeTaskIndent) {
				inheritedTask = true;
			} else {
				activeTaskIndent = -1;
			}
			curKind = 'list';
			curStart = l;
			curIsTask = inheritedTask;
			continue;
		}

		if (curKind === 'quote') {
			flush(l - 1);
		}
		if (curKind === 'none') {
			activeTaskIndent = -1;
			curKind = 'para';
			curStart = l;
			curIsTask = false;
		}
	}
	flush(lineCount - 1);

	return {
		rawBlockSpans: new Uint32Array(rawPairs),
		maskedBlockSpans: new Uint32Array(maskedPairs),
		blockFlags: new Uint8Array(flags),
	};
}
