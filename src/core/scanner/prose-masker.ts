import type { ObsidianBodyScannerCacheInput } from './body-scanner';
import { extractDataviewWrappedSpans } from './dataview-inline-extractor';
import {
	maskInlineConstructsAndLinks,
	splitProseLinesWithOffsets,
	wipeRangePreservingNewlines,
	type MaskProseOptions,
} from './prose-masker-inline';

export { splitProseLinesWithOffsets, type MaskProseOptions };

const CALLOUT_HEADER_TOKEN_RE = /^([\s\t]*>[ \t]*)(\[![^\r\n\]]+\][+-]?)/;
const TASK_CHECKBOX_PREFIX_RE = /^([\s\t>]*(?:[-*+]|[0-9]+[.)])[ \t]+)(\[.\])/;
const BLOCK_ID_LINE_END_RE = /[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/;
const INLINE_TAG_MASK_RE = /(^|[\s\t([>])(#(?![0-9]+(?:$|[^a-zA-Z0-9_/-]))[a-zA-Z0-9_/\p{L}-]+)/gu;
const TASK_KEY_META_RE = /\(([a-zA-Z][a-zA-Z0-9_-]*):[ \t]*[^)\r\n]*\)/g;

function maskLineLevelMetadataTokens(skippedLines: Uint8Array, maskedText: string): string {
	const split = splitProseLinesWithOffsets(maskedText);
	const mLines = [...split.lines];
	let mutated = false;
	const count = Math.min(mLines.length, skippedLines.length);
	for (let l = 0; l < count; l++) {
		if (skippedLines[l]) continue;
		let line = mLines[l]!;
		if (line.trim().length === 0) continue;
		const cm = CALLOUT_HEADER_TOKEN_RE.exec(line);
		if (cm) {
			line = cm[1]! + ' '.repeat(cm[2]!.length) + line.slice(cm[1]!.length + cm[2]!.length);
			mutated = true;
		}
		const tm = TASK_CHECKBOX_PREFIX_RE.exec(line);
		if (tm) {
			line = tm[1]! + ' '.repeat(tm[2]!.length) + line.slice(tm[1]!.length + tm[2]!.length);
			if (line.includes('(') && line.includes(':')) {
				line = line.replace(TASK_KEY_META_RE, (m) => ' '.repeat(m.length));
			}
			mutated = true;
		}
		if (line.includes('::') && line.includes('(')) {
			const spans = extractDataviewWrappedSpans(line, line);
			if (spans.length > 0) {
				const chars = line.split('');
				for (const sp of spans) {
					if (line[sp.startCol] === '(') {
						const sepIdx = line.indexOf('::', sp.startCol);
						if (sepIdx !== -1 && sepIdx < sp.endCol) {
							for (let k = sp.startCol; k < sepIdx + 2; k++) chars[k] = ' ';
							if (sp.endCol > 0 && chars[sp.endCol - 1] === ')') {
								chars[sp.endCol - 1] = ' ';
							}
							mutated = true;
						}
					}
				}
				line = chars.join('');
			}
		}
		if (line.includes('^')) {
			line = line.replace(
				BLOCK_ID_LINE_END_RE,
				(m) => ((mutated = true), ' '.repeat(m.length)),
			);
		}
		if (line.includes('#')) {
			line = line.replace(
				INLINE_TAG_MASK_RE,
				(_full, lead: string, tag: string) => (
					(mutated = true),
					lead + ' '.repeat(tag.length)
				),
			);
		}
		mLines[l] = line;
	}
	if (!mutated) return maskedText;
	let out = '';
	for (let l = 0; l < mLines.length; l++) {
		out += mLines[l]!;
		const nextOffset = split.lineOffsets[l + 1];
		if (nextOffset !== undefined) {
			out += maskedText.slice(split.lineOffsets[l]! + split.lines[l]!.length, nextOffset);
		}
	}
	return out;
}

export const PROSE_SKIPPED_SECTION_TYPES: ReadonlySet<string> = new Set([
	'yaml',
	'code',
	'math',
	'thematicBreak',
	'html',
]);

const FENCE_OPEN_RE = /^[\s\t>]*(`{3,}|~{3,})/;
const MATH_BLOCK_DELIM_RE = /^[\s\t>]*\$\$(?!.*?\$\$)/;
export const PROSE_HEADING_LINE_RE = /^ {0,3}#{1,6}(?:[ \t]|$)/;
export const PROSE_THEMATIC_BREAK_RE =
	/^ {0,3}(?:-\s*-\s*-[-\s]*|\*\s*\*\s*\*[*\s]*|_\s*_\s*_[_\s]*)$/;
export const PROSE_LIST_MARKER_RE = /^([\s\t>]*)([-*+]|[0-9]+[.)])[ \t]+/;
const INDENTED_CODE_RE = /^(?: {4,}|\t+)/;

/**
 * Masks frontmatter, fences (including `rhizome` and `rhizome-sample`), indented code,
 * math, inline code (optionally expanding context-free `◊` expressions), comments,
 * hidden Dataview `(key::` keys, `#tags`, task checkboxes, `^block-id`s, piped WikiLink targets,
 * and embeds.
 */
export function maskMarkdownNoteForProse(
	text: string,
	cache?: ObsidianBodyScannerCacheInput | null,
	options?: MaskProseOptions,
): {
	readonly maskedText: string;
	readonly lines: readonly string[];
	readonly lineOffsets: readonly number[];
	readonly skippedLines: Uint8Array;
} {
	const { lines, lineOffsets } = splitProseLinesWithOffsets(text);
	const lineCount = lines.length;
	const skippedLines = new Uint8Array(lineCount);
	const buf = text.split('');

	if (cache?.sections) {
		for (const sec of cache.sections) {
			if (!PROSE_SKIPPED_SECTION_TYPES.has(sec.type)) continue;
			wipeRangePreservingNewlines(buf, sec.position.start.offset, sec.position.end.offset);
			const sLine = Math.max(0, sec.position.start.line);
			const eLine = Math.min(lineCount - 1, sec.position.end.line);
			for (let l = sLine; l <= eLine; l++) skippedLines[l] = 1;
		}
	}

	if (!cache?.sections && lineCount > 1 && lines[0]!.trim() === '---') {
		for (let l = 1; l < lineCount; l++) {
			const tr = lines[l]!.trim();
			if (tr === '---' || tr === '...') {
				for (let k = 0; k <= l; k++) {
					skippedLines[k] = 1;
					wipeRangePreservingNewlines(
						buf,
						lineOffsets[k]!,
						lineOffsets[k]! + lines[k]!.length,
					);
				}
				break;
			}
		}
	}

	let fenceChar: string | null = null;
	let fenceLen = 0;
	let inMathBlock = false;
	let prevLineBlank = true;
	let inIndentedCode = false;

	for (let l = 0; l < lineCount; l++) {
		const line = lines[l]!;
		const lStart = lineOffsets[l]!;
		const lEnd = lStart + line.length;

		if (skippedLines[l]) {
			prevLineBlank = true;
			inIndentedCode = false;
			continue;
		}

		const fm = FENCE_OPEN_RE.exec(line);
		if (fm && fm[1]) {
			const marker = fm[1];
			if (fenceChar === null) {
				fenceChar = marker[0]!;
				fenceLen = marker.length;
				skippedLines[l] = 1;
				wipeRangePreservingNewlines(buf, lStart, lEnd);
				continue;
			} else if (
				fenceChar === marker[0] &&
				marker.length >= fenceLen &&
				line.slice(fm[0].length).trim().length === 0
			) {
				fenceChar = null;
				fenceLen = 0;
				skippedLines[l] = 1;
				wipeRangePreservingNewlines(buf, lStart, lEnd);
				prevLineBlank = true;
				continue;
			}
		}
		if (fenceChar !== null) {
			skippedLines[l] = 1;
			wipeRangePreservingNewlines(buf, lStart, lEnd);
			continue;
		}

		if (MATH_BLOCK_DELIM_RE.test(line)) {
			inMathBlock = !inMathBlock;
			skippedLines[l] = 1;
			wipeRangePreservingNewlines(buf, lStart, lEnd);
			prevLineBlank = true;
			continue;
		}
		if (inMathBlock) {
			skippedLines[l] = 1;
			wipeRangePreservingNewlines(buf, lStart, lEnd);
			continue;
		}

		if (line.trim().length === 0) {
			prevLineBlank = true;
			continue;
		}

		if (
			!cache?.sections &&
			(prevLineBlank || inIndentedCode) &&
			INDENTED_CODE_RE.test(line) &&
			!PROSE_LIST_MARKER_RE.test(line)
		) {
			inIndentedCode = true;
			skippedLines[l] = 1;
			wipeRangePreservingNewlines(buf, lStart, lEnd);
			continue;
		}
		inIndentedCode = false;
		prevLineBlank = false;
	}

	const inlineMasked = maskInlineConstructsAndLinks(buf, options);
	const maskedText = maskLineLevelMetadataTokens(skippedLines, inlineMasked);

	return {
		maskedText,
		lines,
		lineOffsets,
		skippedLines,
	};
}
