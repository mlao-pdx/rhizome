import type { Text } from '@codemirror/state';
import {
	findYamlFrontmatterEndLine,
	parseOpeningFenceLine,
	type RhizomeCodeBlockFlavor,
	scanLiquidRawBlockEnd,
	scanQueryBlockSpans,
} from '@core/templates';
import { type FencedRhizomeBlock, findRhizomeCodeBlocks } from './rhizome-code-blocks';
import type { ResolvedEditorZone } from './rhizome-editor-zone';
import {
	buildDelimiterSpan,
	isRestOfBlockLineBlank,
	makeInertZone,
	PAIRED_OUTER_BLOCK_TAGS,
	resolveOuterQueryCursor,
	resolveScriptTagCursor,
} from './rhizome-editor-zone-delims';
import { getOrComputeZone1FenceTable } from './rhizome-inline-doc-cache';

const FENCE_OPEN_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const LIST_ITEM_MARKER_RE = /^( {0,3})(?:[-*+]|\d{1,9}[.)])( +|\t)/;
const PARTIAL_RHIZOME_PREFIX_RE = /^[ \t]*([a-zA-Z-]+)[ \t]*$/;
const RHIZOME_SCRIPT_PREFIX_RE = /^\{%-?\s*rhizome(?![a-zA-Z0-9_-])/;

interface Zone1FenceSpan {
	readonly openLineNo: number;
	readonly closeLineNo: number | null;
	readonly nestedInList: boolean;
	readonly marker: string;
	readonly flavor: RhizomeCodeBlockFlavor | null;
	readonly infoText: string;
	readonly isRhizomeFenceInfo: boolean;
	readonly block: FencedRhizomeBlock | null;
}

interface CachedZone1FenceTable {
	readonly fmEndLine0: number;
	readonly spans: readonly Zone1FenceSpan[];
}

function isIncompleteRhizomeInfo(infoText: string): boolean {
	const m = PARTIAL_RHIZOME_PREFIX_RE.exec(infoText);
	if (!m) return false;
	const lower = m[1]!.toLowerCase();
	return (
		lower.length > 0 &&
		lower !== 'rhizome' &&
		lower !== 'rhizome-sample' &&
		('rhizome'.startsWith(lower) || 'rhizome-sample'.startsWith(lower))
	);
}

function isClosingFenceLine(text: string, fenceChar: '`' | '~', fenceLen: number): boolean {
	let i = 0;
	while (i < 3 && text[i] === ' ') i++;
	if (text[i] === ' ') return false;
	let run = 0;
	while (text[i] === fenceChar) {
		run++;
		i++;
	}
	if (run < fenceLen) return false;
	while (i < text.length) {
		if (text[i] !== ' ' && text[i] !== '\t') return false;
		i++;
	}
	return true;
}

function buildZone1FenceTable(doc: Text, configDir?: string | null): CachedZone1FenceTable {
	const fmEndLine0 = findYamlFrontmatterEndLine((i) => doc.line(i + 1).text, doc.lines);
	const rhizomeBlocks = findRhizomeCodeBlocks(doc, 0, doc.length, configDir);
	const rhizomeByFenceLine = new Map<number, FencedRhizomeBlock>();
	for (const b of rhizomeBlocks) rhizomeByFenceLine.set(b.fenceStartLine, b);

	const spans: Zone1FenceSpan[] = [];
	let activeListIndent: number | null = null;
	let openIdx: number | null = null;
	let openChar: '`' | '~' = '`';
	let openLen = 3;

	const startLineNo = fmEndLine0 >= 0 ? fmEndLine0 + 2 : 1;
	for (let lineNo = startLineNo; lineNo <= doc.lines; lineNo++) {
		const line = doc.line(lineNo);
		const text = line.text.endsWith('\r') ? line.text.slice(0, -1) : line.text;

		if (openIdx !== null) {
			if (isClosingFenceLine(text, openChar, openLen)) {
				const prev = spans[openIdx]!;
				spans[openIdx] = { ...prev, closeLineNo: lineNo };
				openIdx = null;
			}
			continue;
		}

		if (text.trim().length === 0) continue;
		let leadingSpaces = 0;
		while (text[leadingSpaces] === ' ') leadingSpaces++;
		const listMatch = LIST_ITEM_MARKER_RE.exec(text);
		if (listMatch) {
			activeListIndent = listMatch[0].length;
		} else if (activeListIndent !== null && leadingSpaces < activeListIndent) {
			activeListIndent = null;
		}

		const fenceMatch = FENCE_OPEN_RE.exec(text);
		if (fenceMatch && !(fenceMatch[2]![0] === '`' && fenceMatch[3]!.includes('`'))) {
			const nestedInList = activeListIndent !== null && leadingSpaces >= activeListIndent;
			const block = nestedInList ? null : (rhizomeByFenceLine.get(lineNo) ?? null);
			const parsed = parseOpeningFenceLine(text, line.from, { configDir });
			const flavor = parsed?.flavor ?? null;
			spans.push({
				openLineNo: lineNo,
				closeLineNo: null,
				nestedInList,
				marker: fenceMatch[2]!,
				flavor,
				infoText: fenceMatch[3]!,
				isRhizomeFenceInfo: flavor !== null || isIncompleteRhizomeInfo(fenceMatch[3]!),
				block,
			});
			openIdx = spans.length - 1;
			openChar = fenceMatch[2]![0] as '`' | '~';
			openLen = fenceMatch[2]!.length;
		}
	}

	return { fmEndLine0, spans };
}

function resolveInsideRhizomeBlockBody(block: FencedRhizomeBlock, rel: number): ResolvedEditorZone {
	const src = block.source;
	const outerQuerySpans = scanQueryBlockSpans(src);

	let pos = 0;
	while (pos < src.length) {
		const nextTag = src.indexOf('{%', pos);
		const nextOut = src.indexOf('{{', pos);
		const open = nextTag !== -1 && (nextOut === -1 || nextTag < nextOut) ? nextTag : nextOut;
		if (open === -1 || open > rel) break;

		const isTag = open === nextTag;
		if (isTag) {
			const delim = buildDelimiterSpan(src, block.bodyFrom, open, true, false);
			if (delim.tagName === 'raw') {
				const rawEnd = scanLiquidRawBlockEnd(src, open);
				const relOuterEnd = delim.to - block.bodyFrom;
				const relInnerEnd = delim.innerTo - block.bodyFrom;
				if (rawEnd === null && rel >= open + 2 && rel <= relInnerEnd) {
					return {
						zone: 'template-outer',
						enclosingBlock: block,
						delimiter: delim,
						touchingDelimiter: delim,
					};
				}
				if (rawEnd === null && rel === relOuterEnd && isRestOfBlockLineBlank(src, rel)) {
					return {
						zone: 'template-outer',
						enclosingBlock: block,
						delimiter: null,
						touchingDelimiter: delim,
					};
				}
				const endRel = rawEnd ?? src.length;
				if (rel <= endRel) {
					if (rawEnd !== null && rel === rawEnd) {
						pos = rawEnd;
						continue;
					}
					return makeInertZone({ enclosingBlock: block, inRawBlock: true });
				}
				pos = endRel;
				continue;
			}

			const matchedOuterQuery = outerQuerySpans.find((q) => q.headerStart === open);
			if (matchedOuterQuery) {
				const qEnd = matchedOuterQuery.closeEnd ?? matchedOuterQuery.bodyEnd;
				if (rel <= qEnd) {
					const hit = resolveOuterQueryCursor(block, src, open, matchedOuterQuery, rel);
					if (hit !== 'advance') return hit;
				}
				pos = Math.max(open + 2, qEnd);
				continue;
			}

			const scriptPrefix = RHIZOME_SCRIPT_PREFIX_RE.exec(
				src.slice(open, Math.min(src.length, open + 32)),
			);
			if (scriptPrefix) {
				const relOuterEnd = delim.to - block.bodyFrom;
				if (rel <= relOuterEnd) {
					const hit = resolveScriptTagCursor(
						block,
						src,
						open,
						scriptPrefix[0].length,
						rel,
					);
					if (hit !== 'advance') return hit;
				}
				pos = Math.max(open + 2, relOuterEnd);
				continue;
			}
		}

		const localDelim = buildDelimiterSpan(src, block.bodyFrom, open, isTag, true);
		const relOuterEnd = localDelim.to - block.bodyFrom;
		const relInnerEnd = localDelim.innerTo - block.bodyFrom;
		if (rel <= relOuterEnd) {
			if (localDelim.tagName === '#') {
				if (localDelim.closed && rel === relOuterEnd) {
					pos = relOuterEnd;
					continue;
				}
				return makeInertZone({
					enclosingBlock: block,
					touchingDelimiter: localDelim,
					inComment: rel > open,
				});
			}
			if (rel >= open + 2 && rel <= relInnerEnd) {
				return {
					zone: 'template-outer',
					enclosingBlock: block,
					delimiter: localDelim,
					touchingDelimiter: localDelim,
				};
			}
			if (
				isTag &&
				localDelim.closed &&
				rel === relOuterEnd &&
				localDelim.tagName !== null &&
				PAIRED_OUTER_BLOCK_TAGS.has(localDelim.tagName) &&
				isRestOfBlockLineBlank(src, rel)
			) {
				return {
					zone: 'template-outer',
					enclosingBlock: block,
					delimiter: null,
					touchingDelimiter: localDelim,
				};
			}
			if (localDelim.closed && rel === relOuterEnd) {
				pos = relOuterEnd;
				continue;
			}
			return makeInertZone({ enclosingBlock: block, touchingDelimiter: localDelim });
		}
		pos = Math.max(open + 2, relOuterEnd);
	}

	return makeInertZone({ enclosingBlock: block });
}

/**
 * Resolves YAML frontmatter, top-level non-Rhizome fences, nested list fences, and Zone 1
 * `rhizome` / `rhizome-sample` codeblocks via a `WeakMap<Text, ...>`-memoized fence table.
 */
export function resolveZone1OrExcludedFence(
	doc: Text,
	cursorOffset: number,
	configDir?: string | null,
): ResolvedEditorZone | null {
	const clamped = Math.max(0, Math.min(doc.length, cursorOffset));
	const cursorLine = doc.lineAt(clamped);
	const table = getOrComputeZone1FenceTable(doc, configDir ?? '', () =>
		buildZone1FenceTable(doc, configDir),
	);
	if (table.fmEndLine0 >= 0 && cursorLine.number <= table.fmEndLine0 + 1) {
		return makeInertZone();
	}

	for (const span of table.spans) {
		if (cursorLine.number < span.openLineNo) break;
		const endLine = span.closeLineNo ?? doc.lines;
		if (cursorLine.number > endLine) continue;

		if (cursorLine.number === span.openLineNo) {
			if (span.nestedInList || !span.isRhizomeFenceInfo) return makeInertZone();
			return {
				zone: 'fence-info',
				fenceLineNumber: span.openLineNo,
				fenceFrom: cursorLine.from,
				fenceTo: cursorLine.to,
				marker: span.marker,
				flavor: span.flavor,
				infoText: span.infoText,
				enclosingBlock: span.block,
			};
		}
		if (span.closeLineNo !== null && cursorLine.number === span.closeLineNo) {
			return makeInertZone({
				enclosingBlock: span.nestedInList ? null : span.block,
				onClosingFence: !span.nestedInList && span.block !== null,
			});
		}
		if (span.nestedInList || span.block === null) return makeInertZone();
		return resolveInsideRhizomeBlockBody(span.block, clamped - span.block.bodyFrom);
	}

	return null;
}
