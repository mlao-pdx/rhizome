import { XxHash64Accumulator } from '../hash/xxhash64';
import type { InlinePropertyInput } from '../search/metadata-normalizer';
import type { ObsidianPosInput } from '../search/types';
import { extractDataviewInlinePropertiesFromLine } from './dataview-inline-extractor';
import { maskInlineCodeAndMath } from './line-masker';
import { extractTaskFromLine, TASK_LINE_RE, type ExtractedTaskInput } from './task-extractor';
import { parseDataviewSignifier } from './task-signifiers';

export interface ObsidianSectionCacheInput {
	readonly type: string;
	readonly position: ObsidianPosInput;
}

export interface ObsidianListItemCacheInput {
	readonly task?: string | undefined;
	readonly parent: number;
	readonly position: ObsidianPosInput;
}

export interface ObsidianBodyScannerCacheInput {
	readonly sections?: readonly ObsidianSectionCacheInput[] | undefined;
	readonly listItems?: readonly ObsidianListItemCacheInput[] | undefined;
}

export interface BodyScanResult {
	readonly inlineProperties: InlinePropertyInput[];
	readonly tasks: ExtractedTaskInput[];
}

const SKIPPED_SECTION_TYPES: ReadonlySet<string> = new Set([
	'yaml',
	'code',
	'math',
	'thematicBreak',
	'html',
]);

const FENCE_OPEN_RE = /^[\s\t>]*(`{3,}|~{3,})/;
const MATH_BLOCK_DELIM_RE = /^[\s\t>]*\$\$(?!.*?\$\$)/;
const LIST_ITEM_INDENT_RE = /^([\s\t>]*)([-*+]|[0-9]+[.)]) +/;
const HEADING_LINE_RE = /^ {0,3}#{1,6}(?:[ \t]|$)/;

function measureQuoteAndIndent(line: string): { quoteDepth: number; indent: number } {
	let quoteDepth = 0;
	let indent = 0;
	for (let i = 0; i < line.length; i++) {
		const code = line.charCodeAt(i);
		if (code === 32 /* ' ' */) {
			indent += 1;
		} else if (code === 9 /* '\t' */) {
			indent += 4;
		} else if (code === 62 /* '>' */) {
			quoteDepth += 1;
			indent = 0;
		} else {
			break;
		}
	}
	return { quoteDepth, indent };
}

function buildSkippedLinesMask(
	lineCount: number,
	sections: readonly ObsidianSectionCacheInput[] | undefined,
): Uint8Array | null {
	if (!sections || sections.length === 0) {
		return null;
	}
	const skipped = new Uint8Array(lineCount);
	for (const sec of sections) {
		if (!SKIPPED_SECTION_TYPES.has(sec.type)) {
			continue;
		}
		const startLine = Math.max(0, sec.position.start.line);
		const endLine = Math.min(lineCount - 1, sec.position.end.line);
		for (let l = startLine; l <= endLine; l++) {
			skipped[l] = 1;
		}
	}
	return skipped;
}

type MutableTaskEntry = ExtractedTaskInput & { subtreeEndOffset: number };

/**
 * Scans a Markdown note body in a single pass for note-level Dataview inline
 * properties (`[key:: value]` and `(key:: value)`) and `obsidian-tasks` / Dataview tasks,
 * tracking full indented child/subtask `subtreeEndOffset` spans on tasks.
 */
export function scanNoteBody(
	text: string,
	cache?: ObsidianBodyScannerCacheInput | null,
): BodyScanResult {
	if (text.length === 0) {
		return { inlineProperties: [], tasks: [] };
	}

	const lines: string[] = [];
	const lineOffsets: number[] = [];
	let lineStart = 0;
	const textLen = text.length;

	for (let i = 0; i < textLen; i++) {
		const code = text.charCodeAt(i);
		if (code === 10 /* \n */) {
			const end = i > lineStart && text.charCodeAt(i - 1) === 13 /* \r */ ? i - 1 : i;
			lines.push(text.slice(lineStart, end));
			lineOffsets.push(lineStart);
			lineStart = i + 1;
		} else if (code === 13 /* \r */ && (i + 1 >= textLen || text.charCodeAt(i + 1) !== 10)) {
			lines.push(text.slice(lineStart, i));
			lineOffsets.push(lineStart);
			lineStart = i + 1;
		}
	}
	if (lineStart <= textLen) {
		lines.push(text.slice(lineStart));
		lineOffsets.push(lineStart);
	}

	const lineCount = lines.length;
	const skippedLines = buildSkippedLinesMask(lineCount, cache?.sections);

	const listItemsByLine = new Map<number, ObsidianListItemCacheInput>();
	if (cache?.listItems) {
		for (const item of cache.listItems) {
			listItemsByLine.set(item.position.start.line, item);
		}
	}

	// Fallback frontmatter range detection when cache?.sections is absent
	let yamlEndLine = -1;
	if (!skippedLines && lineCount > 1 && lines[0]!.trim() === '---') {
		for (let l = 1; l < lineCount; l++) {
			const trimmed = lines[l]!.trim();
			if (trimmed === '---' || trimmed === '...') {
				yamlEndLine = l;
				break;
			}
		}
	}

	const inlineProperties: InlinePropertyInput[] = [];
	const tasks: MutableTaskEntry[] = [];
	const openTasks: Array<{ taskIndex: number; quoteDepth: number; indent: number }> = [];

	let activeFenceChar: string | null = null;
	let activeFenceLen = 0;
	let inMathBlock = false;

	const popOpenTasksForIndent = (quoteDepth: number, indent: number): void => {
		while (openTasks.length > 0) {
			const top = openTasks[openTasks.length - 1]!;
			if (
				quoteDepth < top.quoteDepth ||
				(quoteDepth === top.quoteDepth && indent <= top.indent)
			) {
				openTasks.pop();
			} else {
				break;
			}
		}
	};

	const extendOpenTaskSubtrees = (lineEndOffset: number): void => {
		for (let i = 0; i < openTasks.length; i++) {
			const entry = tasks[openTasks[i]!.taskIndex]!;
			if (lineEndOffset > entry.subtreeEndOffset) {
				entry.subtreeEndOffset = lineEndOffset;
			}
		}
	};

	for (let lineIdx = 0; lineIdx < lineCount; lineIdx++) {
		if (lineIdx <= yamlEndLine || (skippedLines && skippedLines[lineIdx] === 1)) {
			const line = lines[lineIdx]!;
			if (lineIdx <= yamlEndLine) {
				openTasks.length = 0;
			} else if (line.trim().length > 0) {
				const { quoteDepth, indent } = measureQuoteAndIndent(line);
				popOpenTasksForIndent(quoteDepth, indent);
				extendOpenTaskSubtrees(lineOffsets[lineIdx]! + line.length);
			}
			continue;
		}

		const line = lines[lineIdx]!;

		// Track fenced code blocks (including inside callouts/blockquotes)
		const fenceMatch = FENCE_OPEN_RE.exec(line);
		if (fenceMatch && fenceMatch[1]) {
			const marker = fenceMatch[1];
			const ch = marker[0]!;
			const { quoteDepth, indent } = measureQuoteAndIndent(line);
			popOpenTasksForIndent(quoteDepth, indent);
			extendOpenTaskSubtrees(lineOffsets[lineIdx]! + line.length);
			if (activeFenceChar === null) {
				activeFenceChar = ch;
				activeFenceLen = marker.length;
				continue;
			} else if (activeFenceChar === ch && marker.length >= activeFenceLen) {
				const rest = line.slice(fenceMatch[0].length).trim();
				if (rest.length === 0) {
					activeFenceChar = null;
					activeFenceLen = 0;
					continue;
				}
			}
		}
		if (activeFenceChar !== null) {
			if (openTasks.length > 0) {
				extendOpenTaskSubtrees(lineOffsets[lineIdx]! + line.length);
			}
			continue;
		}

		// Track multi-line $$ math blocks
		if (MATH_BLOCK_DELIM_RE.test(line)) {
			const { quoteDepth, indent } = measureQuoteAndIndent(line);
			popOpenTasksForIndent(quoteDepth, indent);
			extendOpenTaskSubtrees(lineOffsets[lineIdx]! + line.length);
			inMathBlock = !inMathBlock;
			continue;
		}
		if (inMathBlock) {
			if (openTasks.length > 0) {
				extendOpenTaskSubtrees(lineOffsets[lineIdx]! + line.length);
			}
			continue;
		}

		if (line.trim().length === 0) {
			continue;
		}

		if (HEADING_LINE_RE.test(line)) {
			openTasks.length = 0;
		}

		const lineNumberOneBased = lineIdx + 1;
		const lineStartOffset = lineOffsets[lineIdx]!;
		const lineEndOffset = lineStartOffset + line.length;
		const { quoteDepth, indent } = measureQuoteAndIndent(line);

		if (openTasks.length > 0) {
			popOpenTasksForIndent(quoteDepth, indent);
			extendOpenTaskSubtrees(lineEndOffset);
		}

		const listMatch = LIST_ITEM_INDENT_RE.exec(line);
		const cachedListItem = listItemsByLine.get(lineIdx);
		const isCandidateTask =
			(cachedListItem !== undefined && cachedListItem.task !== undefined) ||
			(listMatch !== null && TASK_LINE_RE.test(line));
		const hasDataviewSep = line.includes('::');

		if (!isCandidateTask && !hasDataviewSep) {
			continue;
		}

		const maskedLine = maskInlineCodeAndMath(line);
		let isTaskLine = false;

		if (isCandidateTask) {
			const task = extractTaskFromLine(line, maskedLine, lineNumberOneBased, lineStartOffset);
			if (task !== null) {
				isTaskLine = true;
				const mutableTask: MutableTaskEntry = {
					...task,
					subtreeEndOffset: lineEndOffset,
				};
				tasks.push(mutableTask);
				openTasks.push({ taskIndex: tasks.length - 1, quoteDepth, indent });
			}
		}

		if (hasDataviewSep) {
			const props = extractDataviewInlinePropertiesFromLine(
				line,
				maskedLine,
				lineNumberOneBased,
				lineStartOffset,
			);
			for (const p of props) {
				if (isTaskLine) {
					const lowerKey = p.key.trim().toLowerCase();
					const strVal = typeof p.value === 'string' ? p.value : null;
					if (parseDataviewSignifier(lowerKey, strVal).matched) {
						continue;
					}
				}
				inlineProperties.push(p);
			}
		}
	}

	return { inlineProperties, tasks };
}

/**
 * Computes a deterministic 64-bit xxHash hex digest over a `BodyScanResult`.
 */
export function digestBodyScanResult(result: BodyScanResult): string {
	const acc = new XxHash64Accumulator();
	acc.updateTag(0x51, 0);
	acc.updateValue([result.inlineProperties, result.tasks]);
	return acc.digest().hex;
}
