import type { ObsidianBodyScannerCacheInput } from './body-scanner';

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
const DATA_URI_RE = /data:[a-zA-Z0-9/+.-]+(?:;[a-zA-Z0-9=+.-]+)*,\S+/g;

function wipeRangePreservingNewlines(buf: string[], start: number, end: number): void {
	const limit = Math.min(buf.length, end);
	for (let i = Math.max(0, start); i < limit; i++) {
		const c = buf[i]!;
		if (c !== '\n' && c !== '\r') {
			buf[i] = ' ';
		}
	}
}

export function splitProseLinesWithOffsets(text: string): {
	readonly lines: readonly string[];
	readonly lineOffsets: readonly number[];
} {
	const lines: string[] = [];
	const lineOffsets: number[] = [];
	let lineStart = 0;
	const len = text.length;
	for (let i = 0; i < len; i++) {
		const code = text.charCodeAt(i);
		if (code === 10) {
			const end = i > lineStart && text.charCodeAt(i - 1) === 13 ? i - 1 : i;
			lines.push(text.slice(lineStart, end));
			lineOffsets.push(lineStart);
			lineStart = i + 1;
		} else if (code === 13 && (i + 1 >= len || text.charCodeAt(i + 1) !== 10)) {
			lines.push(text.slice(lineStart, i));
			lineOffsets.push(lineStart);
			lineStart = i + 1;
		}
	}
	if (lineStart <= len) {
		lines.push(text.slice(lineStart));
		lineOffsets.push(lineStart);
	}
	return { lines, lineOffsets };
}

function maskInlineConstructsAndLinks(buf: string[]): string {
	const len = buf.length;
	let i = 0;
	while (i < len) {
		const ch = buf[i]!;

		if (ch === '`') {
			let run = 1;
			while (i + run < len && buf[i + run] === '`') run++;
			let close = -1;
			let j = i + run;
			while (j < len) {
				if (buf[j] === '\n') {
					let k = j + 1;
					while (k < len && (buf[k] === ' ' || buf[k] === '\t' || buf[k] === '\r')) k++;
					if (k < len && buf[k] === '\n') break;
				}
				if (buf[j] === '`') {
					let cr = 1;
					while (j + cr < len && buf[j + cr] === '`') cr++;
					if (cr === run) {
						close = j;
						break;
					}
					j += cr;
				} else {
					j++;
				}
			}
			if (close !== -1) {
				wipeRangePreservingNewlines(buf, i, close + run);
				i = close + run;
				continue;
			}
			i += run;
			continue;
		}

		if (ch === '\\') {
			i += 2;
			continue;
		}

		if (ch === '%' && i + 1 < len && buf[i + 1] === '%') {
			let j = i + 2;
			let closeEnd = len;
			while (j + 1 < len) {
				if (buf[j] === '%' && buf[j + 1] === '%') {
					closeEnd = j + 2;
					break;
				}
				j++;
			}
			wipeRangePreservingNewlines(buf, i, closeEnd);
			i = closeEnd;
			continue;
		}

		if (
			ch === '<' &&
			i + 3 < len &&
			buf[i + 1] === '!' &&
			buf[i + 2] === '-' &&
			buf[i + 3] === '-'
		) {
			let j = i + 4;
			let closeEnd = -1;
			while (j + 2 < len) {
				if (buf[j] === '-' && buf[j + 1] === '-' && buf[j + 2] === '>') {
					closeEnd = j + 3;
					break;
				}
				j++;
			}
			const maskEnd = closeEnd !== -1 ? closeEnd : len;
			wipeRangePreservingNewlines(buf, i, maskEnd);
			i = maskEnd;
			continue;
		}

		if (ch === '$') {
			if (i + 1 < len && buf[i + 1] === '$') {
				let j = i + 2;
				let close = -1;
				while (j + 1 < len) {
					if (buf[j] === '\\') {
						j += 2;
						continue;
					}
					if (buf[j] === '$' && buf[j + 1] === '$') {
						close = j;
						break;
					}
					j++;
				}
				if (close !== -1) {
					wipeRangePreservingNewlines(buf, i, close + 2);
					i = close + 2;
					continue;
				}
				i += 2;
				continue;
			}
			const nextCh = i + 1 < len ? buf[i + 1]! : '';
			if (
				nextCh !== '' &&
				nextCh !== ' ' &&
				nextCh !== '\t' &&
				nextCh !== '\n' &&
				nextCh !== '\r'
			) {
				let j = i + 1;
				let close = -1;
				while (j < len && buf[j] !== '\n' && buf[j] !== '\r' && buf[j] !== '`') {
					if (buf[j] === '\\') {
						j += 2;
						continue;
					}
					if (buf[j] === '$') {
						const prev = buf[j - 1]!;
						const after = j + 1 < len ? buf[j + 1]! : '';
						if (prev !== ' ' && prev !== '\t' && !(after >= '0' && after <= '9')) {
							close = j;
							break;
						}
					}
					j++;
				}
				if (close !== -1) {
					wipeRangePreservingNewlines(buf, i, close + 1);
					i = close + 1;
					continue;
				}
			}
		}

		if (ch === ']' && i + 1 < len && buf[i + 1] === '(') {
			let depth = 1;
			let j = i + 2;
			while (j < len && buf[j] !== '\n' && buf[j] !== '\r' && depth > 0) {
				if (buf[j] === '\\') {
					j += 2;
					continue;
				}
				if (buf[j] === '(') depth++;
				else if (buf[j] === ')') depth--;
				j++;
			}
			if (depth === 0) {
				wipeRangePreservingNewlines(buf, i + 1, j);
				i = j;
				continue;
			}
		}

		i++;
	}

	let joined = buf.join('');
	if (joined.includes('data:')) {
		joined = joined.replace(DATA_URI_RE, (m) => ' '.repeat(m.length));
	}
	return joined;
}

/**
 * Masks frontmatter, fences (including `rhizome` and `rhizome-sample`), indented code,
 * math, inline code, `%%...%%` / `<!--...-->` comments, `data:` URIs, and `[label](url)` URLs
 * while preserving exact UTF-16 offsets.
 */
export function maskMarkdownNoteForProse(
	text: string,
	cache?: ObsidianBodyScannerCacheInput | null,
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

	return {
		maskedText: maskInlineConstructsAndLinks(buf),
		lines,
		lineOffsets,
		skippedLines,
	};
}
