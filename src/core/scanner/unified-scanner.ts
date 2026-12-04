import { EMPTY_FROZEN_ARRAY } from '../search/types';
import {
	matchesFenceCloser,
	matchFenceOpener,
	matchListItemAfterIndent,
	measureIndentAfterOffset,
	peelBlockquoteMarkers,
} from './unified-scanner-fences';
import {
	countPrecedingBackslashes,
	isBlankLine,
	isContainerCommentPrefix,
	isPlainCommentPrefix,
	splitLinesWithOffsets,
} from './unified-scanner-prefixes';
import type {
	BlockCommentKind,
	BlockCommentObservation,
	ExcludedRange,
	PercentRunObservation,
	ScannedInlineComment,
	ScannedLine,
	StrayPercentObservation,
	TextRange,
	UnifiedScanResult,
} from './unified-scanner-types';

const FRONTMATTER_OPEN_RE = /^---[ \t]*$/;
const FRONTMATTER_CLOSE_RE = /^(?:---|\.\.\.)[ \t]*$/;
const ATX_HEADING_RE = /^#{1,6}(?:[ \t]|$)/;
const THEMATIC_BREAK_RE =
	/^(?:-[ \t]*-[ \t]*-[-\t ]*|\*[ \t]*\*[ \t]*\*[*\t ]*|_[ \t]*_[ \t]*_[_\t ]*)$/;

interface ActiveListEntry {
	readonly quoteDepth: number;
	readonly contentIndent: number;
}

function findFirstDoublePercent(text: string, from: number, to: number): number {
	for (let i = from; i + 1 < to; i++) {
		if (text.charCodeAt(i) === 0x25 && text.charCodeAt(i + 1) === 0x25) {
			return i;
		}
	}
	return -1;
}

function isLikelyPipeTableRow(text: string, line: ScannedLine): boolean {
	for (let i = line.from; i < line.to; i++) {
		if (
			text.charCodeAt(i) === 0x7c /* | */ &&
			(i === line.from || text.charCodeAt(i - 1) !== 0x5c)
		) {
			return true;
		}
	}
	return false;
}

function containerSignature(text: string, line: ScannedLine): string {
	const { quoteDepth, contentOffset, col, contentBaseCol } = peelBlockquoteMarkers(text, line);
	const { indentCols, firstNonWs } = measureIndentAfterOffset(
		text,
		contentOffset,
		line.to,
		col,
		contentBaseCol,
	);
	const listMatch = matchListItemAfterIndent(
		text,
		firstNonWs,
		line.to,
		indentCols,
		contentBaseCol,
	);
	return `${quoteDepth}:${listMatch !== null ? 1 : 0}`;
}

function collectPercentRunsOnSlice(
	text: string,
	line: ScannedLine,
	from: number,
	to: number,
	inlineCodeRanges: readonly TextRange[],
	out: PercentRunObservation[],
): void {
	let codeIdx = 0;
	let p = from;
	while (p < to) {
		while (codeIdx < inlineCodeRanges.length && inlineCodeRanges[codeIdx]!.to <= p) {
			codeIdx++;
		}
		if (codeIdx < inlineCodeRanges.length && p >= inlineCodeRanges[codeIdx]!.from) {
			p = inlineCodeRanges[codeIdx]!.to;
			continue;
		}
		if (text.charCodeAt(p) === 0x25 /* % */) {
			const limit =
				codeIdx < inlineCodeRanges.length
					? Math.min(to, inlineCodeRanges[codeIdx]!.from)
					: to;
			let end = p + 1;
			while (end < limit && text.charCodeAt(end) === 0x25) {
				end++;
			}
			if (end - p >= 3) {
				out.push({
					from: p,
					to: end,
					length: end - p,
					lineIndex: line.lineIndex,
					lineNumber: line.lineNumber,
				});
			}
			p = end;
			continue;
		}
		p++;
	}
}

/**
 * Executes the single-pass left-to-right Unified Scanner over `text` (UTF-16 offsets)
 * per `docs/spec/Inline Property, Scanner, and Index Specification.md` (§3).
 */
export function scanUnifiedMarkdown(text: string): UnifiedScanResult {
	if (text.length === 0) {
		return {
			lines: EMPTY_FROZEN_ARRAY,
			excludedRanges: EMPTY_FROZEN_ARRAY,
			inlineComments: EMPTY_FROZEN_ARRAY,
			blockComments: EMPTY_FROZEN_ARRAY,
			strays: EMPTY_FROZEN_ARRAY,
			percentRuns: EMPTY_FROZEN_ARRAY,
		};
	}

	const lines = splitLinesWithOffsets(text);
	const excludedRanges: ExcludedRange[] = [];
	const inlineComments: ScannedInlineComment[] = [];
	const blockComments: BlockCommentObservation[] = [];
	const strays: StrayPercentObservation[] = [];
	const percentRuns: PercentRunObservation[] = [];

	let lineIdx = 0;
	if (FRONTMATTER_OPEN_RE.test(text.slice(lines[0]!.from, lines[0]!.to))) {
		for (let l = 1; l < lines.length; l++) {
			if (FRONTMATTER_CLOSE_RE.test(text.slice(lines[l]!.from, lines[l]!.to))) {
				excludedRanges.push({
					kind: 'frontmatter',
					from: lines[0]!.from,
					to: lines[l]!.to,
					startLineIndex: 0,
					endLineIndex: l,
				});
				lineIdx = l + 1;
				break;
			}
		}
	}

	const activeLists: ActiveListEntry[] = [];
	let prevQuoteDepth = 0;
	let inParagraph = false;
	let resumeOffset: number | null = null;
	let resumePercentScanOffset: number | null = null;

	while (lineIdx < lines.length) {
		const line = lines[lineIdx]!;

		if (resumeOffset === null) {
			const { quoteDepth, contentOffset, col, contentBaseCol } = peelBlockquoteMarkers(
				text,
				line,
			);
			const { indentCols, firstNonWs } = measureIndentAfterOffset(
				text,
				contentOffset,
				line.to,
				col,
				contentBaseCol,
			);

			if (quoteDepth < prevQuoteDepth) {
				inParagraph = false;
				while (
					activeLists.length > 0 &&
					activeLists[activeLists.length - 1]!.quoteDepth > quoteDepth
				) {
					activeLists.pop();
				}
			} else if (quoteDepth > prevQuoteDepth) {
				inParagraph = false;
			}
			prevQuoteDepth = quoteDepth;

			if (firstNonWs === line.to) {
				inParagraph = false;
				lineIdx++;
				continue;
			}

			if (!inParagraph) {
				while (
					activeLists.length > 0 &&
					activeLists[activeLists.length - 1]!.quoteDepth === quoteDepth &&
					indentCols < activeLists[activeLists.length - 1]!.contentIndent
				) {
					activeLists.pop();
				}
			}

			const topList =
				activeLists.length > 0 &&
				activeLists[activeLists.length - 1]!.quoteDepth === quoteDepth
					? activeLists[activeLists.length - 1]!.contentIndent
					: 0;

			const fenceOpen = matchFenceOpener(text, line, topList);
			if (fenceOpen !== null) {
				let closedAtLine = -1;
				let closedBeforeQuoteDrop = -1;
				for (let m = lineIdx + 1; m < lines.length; m++) {
					const mQuote = peelBlockquoteMarkers(text, lines[m]!).quoteDepth;
					if (fenceOpen.quoteDepth > 0 && mQuote < fenceOpen.quoteDepth) {
						closedBeforeQuoteDrop = m;
						break;
					}
					if (
						matchesFenceCloser(
							text,
							lines[m]!,
							fenceOpen.fenceChar,
							fenceOpen.fenceLength,
							fenceOpen.quoteDepth,
							fenceOpen.maxCloserIndentCols,
						)
					) {
						closedAtLine = m;
						break;
					}
				}

				const endLine =
					closedBeforeQuoteDrop !== -1
						? closedBeforeQuoteDrop - 1
						: closedAtLine !== -1
							? closedAtLine
							: lines.length - 1;
				const endTo =
					closedBeforeQuoteDrop !== -1 || closedAtLine !== -1
						? lines[endLine]!.to
						: text.length;
				excludedRanges.push({
					kind: 'fenced-code',
					from: line.from,
					to: endTo,
					startLineIndex: lineIdx,
					endLineIndex: endLine,
					fenceChar: fenceOpen.fenceChar,
					fenceLength: fenceOpen.fenceLength,
					infoString: fenceOpen.infoString,
				});
				inParagraph = false;
				lineIdx = endLine + 1;
				continue;
			}

			const requiredCodeIndent = topList + 4;
			if (!inParagraph && indentCols >= requiredCodeIndent) {
				let lastCodeLine = lineIdx;
				for (let m = lineIdx + 1; m < lines.length; m++) {
					const mQuotes = peelBlockquoteMarkers(text, lines[m]!);
					if (mQuotes.quoteDepth !== quoteDepth) break;
					const mIndent = measureIndentAfterOffset(
						text,
						mQuotes.contentOffset,
						lines[m]!.to,
						mQuotes.col,
						mQuotes.contentBaseCol,
					);
					if (mIndent.firstNonWs === lines[m]!.to) continue;
					if (mIndent.indentCols >= requiredCodeIndent) {
						lastCodeLine = m;
					} else {
						break;
					}
				}

				excludedRanges.push({
					kind: 'indented-code',
					from: line.from,
					to: lines[lastCodeLine]!.to,
					startLineIndex: lineIdx,
					endLineIndex: lastCodeLine,
				});
				inParagraph = false;
				lineIdx = lastCodeLine + 1;
				continue;
			}

			const restSlice = text.slice(firstNonWs, line.to);
			if (
				indentCols <= topList + 3 &&
				(ATX_HEADING_RE.test(restSlice) || THEMATIC_BREAK_RE.test(restSlice))
			) {
				inParagraph = false;
			} else {
				const listItem =
					indentCols <= topList + 3
						? matchListItemAfterIndent(
								text,
								firstNonWs,
								line.to,
								indentCols,
								contentBaseCol,
							)
						: null;
				if (listItem !== null) {
					while (
						activeLists.length > 0 &&
						activeLists[activeLists.length - 1]!.quoteDepth === quoteDepth &&
						activeLists[activeLists.length - 1]!.contentIndent >= listItem.contentIndent
					) {
						activeLists.pop();
					}
					activeLists.push({ quoteDepth, contentIndent: listItem.contentIndent });
					inParagraph = listItem.hasContent;
				} else {
					inParagraph = true;
				}
			}
		}

		const scanStart = resumeOffset ?? line.from;
		const percentStart = resumePercentScanOffset ?? scanStart;
		resumeOffset = null;
		resumePercentScanOffset = null;

		const lineInlineCodes: TextRange[] = [];
		let openedBlockComment = false;
		let i = scanStart;

		while (i < line.to) {
			const code = text.charCodeAt(i);

			if (code === 0x60 /* ` */) {
				if (countPrecedingBackslashes(text, i, scanStart) % 2 === 1) {
					i++;
					continue;
				}
				let openTicks = 1;
				while (i + openTicks < line.to && text.charCodeAt(i + openTicks) === 0x60) {
					openTicks++;
				}
				let closeStart = -1;
				let j = i + openTicks;
				while (j < line.to) {
					if (text.charCodeAt(j) === 0x60) {
						let closeTicks = 1;
						while (
							j + closeTicks < line.to &&
							text.charCodeAt(j + closeTicks) === 0x60
						) {
							closeTicks++;
						}
						if (closeTicks === openTicks) {
							closeStart = j;
							break;
						}
						j += closeTicks;
					} else {
						j++;
					}
				}
				if (closeStart !== -1) {
					const endCode = closeStart + openTicks;
					excludedRanges.push({
						kind: 'inline-code',
						from: i,
						to: endCode,
						startLineIndex: line.lineIndex,
						endLineIndex: line.lineIndex,
					});
					lineInlineCodes.push({ from: i, to: endCode });
					i = endCode;
					continue;
				}
				i += openTicks;
				continue;
			}

			if (code === 0x25 /* % */) {
				if (countPrecedingBackslashes(text, i, scanStart) % 2 === 1) {
					i++;
					continue;
				}
				if (i + 1 >= line.to || text.charCodeAt(i + 1) !== 0x25) {
					i++;
					continue;
				}

				const openOffset = i;
				const closeIdx = findFirstDoublePercent(text, openOffset + 2, line.to);
				if (closeIdx !== -1) {
					const closerEscaped =
						countPrecedingBackslashes(text, closeIdx, openOffset + 2) % 2 === 1;
					let k = closeIdx;
					while (k < line.to && text.charCodeAt(k) === 0x25) {
						k++;
					}
					inlineComments.push({
						from: openOffset,
						to: closeIdx + 2,
						payloadFrom: openOffset + 2,
						payloadTo: closeIdx,
						lineIndex: line.lineIndex,
						lineNumber: line.lineNumber,
						closerEscaped,
						closerPercentRunLength: k - closeIdx,
					});
					i = closeIdx + 2;
					continue;
				}

				const prefix = text.slice(line.from, openOffset);
				const blockKind: BlockCommentKind | null = isPlainCommentPrefix(prefix)
					? 'plain'
					: isContainerCommentPrefix(prefix)
						? 'container'
						: null;

				if (blockKind !== null) {
					collectPercentRunsOnSlice(
						text,
						line,
						percentStart,
						line.to,
						lineInlineCodes,
						percentRuns,
					);
					openedBlockComment = true;
					const openerTable = isLikelyPipeTableRow(text, line);
					const openerSig = containerSignature(text, line);
					let resolved = false;

					for (let m = line.lineIndex + 1; m < lines.length; m++) {
						const cand = lines[m]!;
						if (blockKind === 'container' && isBlankLine(text, cand)) {
							const endOffset = lines[m - 1]!.lineBreakEnd;
							excludedRanges.push({
								kind: 'block-comment',
								from: openOffset,
								to: endOffset,
								startLineIndex: line.lineIndex,
								endLineIndex: m - 1,
								blockCommentKind: 'container',
							});
							blockComments.push({
								from: openOffset,
								to: endOffset,
								kind: 'container',
								terminator: 'blank-line',
								startLineNumber: line.lineNumber,
								endLineNumber: lines[m - 1]!.lineNumber,
								lineCount: m - line.lineIndex,
								closedInTable: false,
								mismatchedContainer: false,
							});
							inParagraph = false;
							lineIdx = m;
							resolved = true;
							break;
						}

						const blockClose = findFirstDoublePercent(text, cand.from, cand.to);
						if (blockClose !== -1) {
							const endOffset = blockClose + 2;
							excludedRanges.push({
								kind: 'block-comment',
								from: openOffset,
								to: endOffset,
								startLineIndex: line.lineIndex,
								endLineIndex: m,
								blockCommentKind: blockKind,
							});
							blockComments.push({
								from: openOffset,
								to: endOffset,
								kind: blockKind,
								terminator: 'closed',
								startLineNumber: line.lineNumber,
								endLineNumber: cand.lineNumber,
								lineCount: m - line.lineIndex + 1,
								closedInTable: !openerTable && isLikelyPipeTableRow(text, cand),
								mismatchedContainer: openerSig !== containerSignature(text, cand),
							});
							inParagraph =
								measureIndentAfterOffset(text, endOffset, cand.to).firstNonWs <
								cand.to;
							lineIdx = m;
							resumeOffset = endOffset;
							resumePercentScanOffset = blockClose;
							resolved = true;
							break;
						}
					}

					if (!resolved) {
						const lastIdx = lines.length - 1;
						excludedRanges.push({
							kind: 'block-comment',
							from: openOffset,
							to: text.length,
							startLineIndex: line.lineIndex,
							endLineIndex: lastIdx,
							blockCommentKind: blockKind,
						});
						blockComments.push({
							from: openOffset,
							to: text.length,
							kind: blockKind,
							terminator: 'eof',
							startLineNumber: line.lineNumber,
							endLineNumber: lines[lastIdx]!.lineNumber,
							lineCount: lines.length - line.lineIndex,
							closedInTable: false,
							mismatchedContainer: false,
						});
						lineIdx = lines.length;
					}
					break;
				}

				strays.push({
					from: openOffset,
					to: openOffset + 2,
					lineIndex: line.lineIndex,
					lineNumber: line.lineNumber,
					nextChar: openOffset + 2 < line.to ? text[openOffset + 2]! : null,
				});
				i = openOffset + 2;
				continue;
			}

			i++;
		}

		if (!openedBlockComment) {
			collectPercentRunsOnSlice(
				text,
				line,
				percentStart,
				line.to,
				lineInlineCodes,
				percentRuns,
			);
			lineIdx++;
		}
	}

	return {
		lines: Object.freeze(lines),
		excludedRanges: Object.freeze(excludedRanges),
		inlineComments: Object.freeze(inlineComments),
		blockComments: Object.freeze(blockComments),
		strays: Object.freeze(strays),
		percentRuns: Object.freeze(percentRuns),
	};
}
