import { XxHash64Accumulator } from '../hash/xxhash64';
import type { InlinePropertyInput } from '../search/metadata-normalizer';
import { EMPTY_FROZEN_ARRAY, type ObsidianPosInput } from '../search/types';
import { parseInlineDocument } from './inline-property-parser';
import { hasInlineCodeInRange } from './linear-context-path';
import { maskInlineCodeAndMath } from './line-masker';
import { extractTaskFromLine, TASK_LINE_RE, type ExtractedTaskInput } from './task-extractor';
import { parseDataviewSignifier } from './task-signifiers';
import type { ScannedLine } from './unified-scanner-types';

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
	if (!sections || sections.length === 0) return null;
	const skipped = new Uint8Array(lineCount);
	for (const sec of sections) {
		if (!SKIPPED_SECTION_TYPES.has(sec.type)) continue;
		const startLine = Math.max(0, sec.position.start.line);
		const endLine = Math.min(lineCount - 1, sec.position.end.line);
		for (let l = startLine; l <= endLine; l++) skipped[l] = 1;
	}
	return skipped;
}

type MutableTaskEntry = ExtractedTaskInput & { subtreeEndOffset: number };

function toLinePosInput(
	scannedLine: ScannedLine,
	rangeFrom: number,
	rangeTo: number,
): ObsidianPosInput {
	return {
		start: {
			line: scannedLine.lineIndex,
			col: rangeFrom - scannedLine.from,
			offset: rangeFrom,
		},
		end: {
			line: scannedLine.lineIndex,
			col: rangeTo - scannedLine.from,
			offset: rangeTo,
		},
	};
}

/**
 * Scans a Markdown note body via the Stage-1 Unified Scanner (`parseInlineDocument`)
 * for Rhizome inline properties (`single`, `pair`, `bare`), legacy Dataview inline
 * properties (`[key:: value]` and `(key:: value)`), and `obsidian-tasks` / Dataview tasks,
 * tracking full indented child/subtask `subtreeEndOffset` spans on tasks.
 */
export function scanNoteBody(
	text: string,
	cache?: ObsidianBodyScannerCacheInput | null,
): BodyScanResult {
	if (text.length === 0) return { inlineProperties: [], tasks: [] };

	const parseRes = parseInlineDocument(text);
	const { lines, excludedRanges } = parseRes.scan;
	const lineCount = lines.length;
	const skippedLines = buildSkippedLinesMask(lineCount, cache?.sections);

	let listItemsByLine: Map<number, ObsidianListItemCacheInput> | null = null;
	if (cache?.listItems && cache.listItems.length > 0) {
		listItemsByLine = new Map<number, ObsidianListItemCacheInput>();
		for (const item of cache.listItems) {
			listItemsByLine.set(item.position.start.line, item);
		}
	}

	const tasks: MutableTaskEntry[] = [];
	const openTasks: Array<{ taskIndex: number; quoteDepth: number; indent: number }> = [];
	const nonDataviewLines = new Uint8Array(lineCount);
	let taskLinesMask: Uint8Array | null = null;
	let inMathBlock = false;
	let exclCursor = 0;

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
		const lineObj = lines[lineIdx]!;

		while (
			exclCursor < excludedRanges.length &&
			excludedRanges[exclCursor]!.to <= lineObj.from
		) {
			exclCursor++;
		}

		let blockExclKind:
			'frontmatter' | 'fenced-code' | 'indented-code' | 'block-comment' | null = null;
		let blockExclStartLine = -1;
		let blockExclFrom = -1;
		for (
			let e = exclCursor;
			e < excludedRanges.length && excludedRanges[e]!.from < lineObj.to;
			e++
		) {
			const ex = excludedRanges[e]!;
			if (ex.to > lineObj.from && ex.kind !== 'inline-code') {
				blockExclKind = ex.kind;
				blockExclStartLine = ex.startLineIndex;
				blockExclFrom = ex.from;
				break;
			}
		}

		if (blockExclKind === 'frontmatter') {
			openTasks.length = 0;
			nonDataviewLines[lineIdx] = 1;
			continue;
		}

		if (blockExclKind === 'fenced-code') {
			nonDataviewLines[lineIdx] = 1;
			if (lineIdx === blockExclStartLine) {
				const lineStr = text.slice(lineObj.from, lineObj.to);
				const { quoteDepth, indent } = measureQuoteAndIndent(lineStr);
				popOpenTasksForIndent(quoteDepth, indent);
				extendOpenTaskSubtrees(lineObj.to);
			} else if (openTasks.length > 0) {
				extendOpenTaskSubtrees(lineObj.to);
			}
			continue;
		}

		if (blockExclKind === 'indented-code') {
			nonDataviewLines[lineIdx] = 1;
			if (openTasks.length > 0) {
				const lineStr = text.slice(lineObj.from, lineObj.to);
				if (lineStr.trim().length > 0) {
					const { quoteDepth, indent } = measureQuoteAndIndent(lineStr);
					popOpenTasksForIndent(quoteDepth, indent);
					extendOpenTaskSubtrees(lineObj.to);
				}
			}
			continue;
		}

		if (blockExclKind === 'block-comment') {
			if (lineIdx === blockExclStartLine) {
				const prefixStr =
					blockExclFrom > lineObj.from ? text.slice(lineObj.from, blockExclFrom) : '';
				const { quoteDepth, indent } = measureQuoteAndIndent(prefixStr);
				if (openTasks.length > 0) {
					popOpenTasksForIndent(quoteDepth, indent);
					extendOpenTaskSubtrees(lineObj.to);
				}
				if (prefixStr.length > 0) {
					const listMatch = LIST_ITEM_INDENT_RE.exec(prefixStr);
					const cachedListItem = listItemsByLine?.get(lineIdx);
					const isCandidateTask =
						(cachedListItem !== undefined && cachedListItem.task !== undefined) ||
						(listMatch !== null && TASK_LINE_RE.test(prefixStr));
					if (isCandidateTask) {
						const maskedPrefix = maskInlineCodeAndMath(prefixStr);
						const task = extractTaskFromLine(
							prefixStr,
							maskedPrefix,
							lineObj.lineNumber,
							lineObj.from,
						);
						if (task !== null) {
							taskLinesMask ??= new Uint8Array(lineCount);
							taskLinesMask[lineIdx] = 1;
							tasks.push({
								...task,
								position: toLinePosInput(lineObj, lineObj.from, lineObj.to),
								subtreeEndOffset: lineObj.to,
							});
							openTasks.push({ taskIndex: tasks.length - 1, quoteDepth, indent });
						}
					}
				}
			} else if (openTasks.length > 0) {
				extendOpenTaskSubtrees(lineObj.to);
			}
			continue;
		}

		if (skippedLines && skippedLines[lineIdx] === 1) {
			nonDataviewLines[lineIdx] = 1;
			if (openTasks.length > 0) {
				const lineStr = text.slice(lineObj.from, lineObj.to);
				if (lineStr.trim().length > 0) {
					const { quoteDepth, indent } = measureQuoteAndIndent(lineStr);
					popOpenTasksForIndent(quoteDepth, indent);
					extendOpenTaskSubtrees(lineObj.to);
				}
			}
			continue;
		}

		const lineStr = text.slice(lineObj.from, lineObj.to);

		if (MATH_BLOCK_DELIM_RE.test(lineStr)) {
			nonDataviewLines[lineIdx] = 1;
			const { quoteDepth, indent } = measureQuoteAndIndent(lineStr);
			popOpenTasksForIndent(quoteDepth, indent);
			extendOpenTaskSubtrees(lineObj.to);
			inMathBlock = !inMathBlock;
			continue;
		}
		if (inMathBlock) {
			nonDataviewLines[lineIdx] = 1;
			if (openTasks.length > 0) {
				extendOpenTaskSubtrees(lineObj.to);
			}
			continue;
		}

		if (lineStr.trim().length === 0) {
			continue;
		}

		if (HEADING_LINE_RE.test(lineStr)) {
			openTasks.length = 0;
		}

		const { quoteDepth, indent } = measureQuoteAndIndent(lineStr);
		if (openTasks.length > 0) {
			popOpenTasksForIndent(quoteDepth, indent);
			extendOpenTaskSubtrees(lineObj.to);
		}

		const listMatch = LIST_ITEM_INDENT_RE.exec(lineStr);
		const cachedListItem = listItemsByLine?.get(lineIdx);
		const isCandidateTask =
			(cachedListItem !== undefined && cachedListItem.task !== undefined) ||
			(listMatch !== null && TASK_LINE_RE.test(lineStr));

		if (isCandidateTask) {
			const maskedLine = maskInlineCodeAndMath(lineStr);
			const task = extractTaskFromLine(lineStr, maskedLine, lineObj.lineNumber, lineObj.from);
			if (task !== null) {
				taskLinesMask ??= new Uint8Array(lineCount);
				taskLinesMask[lineIdx] = 1;
				tasks.push({
					...task,
					subtreeEndOffset: lineObj.to,
				});
				openTasks.push({ taskIndex: tasks.length - 1, quoteDepth, indent });
			}
		}
	}

	const inlineProperties: InlinePropertyInput[] = [];
	const rhizomeProps = parseRes.properties;
	const dvProps = parseRes.dataviewProperties;
	let rIdx = 0;
	let dIdx = 0;

	while (rIdx < rhizomeProps.length || dIdx < dvProps.length) {
		while (dIdx < dvProps.length) {
			const candidateDv = dvProps[dIdx]!;
			if (nonDataviewLines[candidateDv.lineIndex] === 1) {
				dIdx++;
				continue;
			}
			if (taskLinesMask !== null && taskLinesMask[candidateDv.lineIndex] === 1) {
				const lowerKey = candidateDv.key.trim().toLowerCase();
				if (parseDataviewSignifier(lowerKey, candidateDv.value).matched) {
					dIdx++;
					continue;
				}
			}
			break;
		}

		const takeRhizome =
			rIdx < rhizomeProps.length &&
			(dIdx >= dvProps.length || rhizomeProps[rIdx]!.range.from <= dvProps[dIdx]!.range.from);

		if (takeRhizome) {
			const prop = rhizomeProps[rIdx++]!;
			const scannedLine = lines[prop.lineIndex]!;
			const position = toLinePosInput(scannedLine, prop.range.from, prop.range.to);
			const hasInlineCode = hasInlineCodeInRange(
				excludedRanges,
				prop.contentRange.from,
				prop.contentRange.to,
			);
			for (let eIdx = 0; eIdx < prop.entries.length; eIdx++) {
				const entry = prop.entries[eIdx]!;
				inlineProperties.push({
					key: entry.key,
					value: prop.value,
					contexts: entry.contexts.length === 0 ? EMPTY_FROZEN_ARRAY : entry.contexts,
					rawContent: prop.rawContent,
					contentRange: prop.contentRange,
					...(hasInlineCode ? { hasInlineCode: true } : undefined),
					source: 'rhizome',
					line: prop.lineNumber,
					position,
				});
			}
		} else if (dIdx < dvProps.length) {
			const dv = dvProps[dIdx++]!;
			const scannedLine = lines[dv.lineIndex]!;
			const position = toLinePosInput(scannedLine, dv.range.from, dv.range.to);
			inlineProperties.push({
				key: dv.key,
				value: dv.value,
				contexts: EMPTY_FROZEN_ARRAY,
				rawContent: dv.rawContent,
				contentRange: dv.contentRange,
				source: 'dataview',
				line: dv.lineNumber,
				position,
			});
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
