import type { ScannedLine } from './unified-scanner-types';

/** Checks whether a UTF-16 code unit belongs to Unicode category `Cc` (`<= 0x1F` or `0x7F..0x9F`). */
export function isControlCharCode(code: number): boolean {
	return code <= 0x1f || (code >= 0x7f && code <= 0x9f);
}

/** Strips strictly ASCII space (`U+0020`) and horizontal tab (`U+0009`) from both ends of `input`. */
export function trimSpacesAndTabs(input: string): string {
	let start = 0;
	let end = input.length;
	while (start < end) {
		const code = input.charCodeAt(start);
		if (code !== 0x20 && code !== 0x09) break;
		start++;
	}
	while (end > start) {
		const code = input.charCodeAt(end - 1);
		if (code !== 0x20 && code !== 0x09) break;
		end--;
	}
	return start === 0 && end === input.length ? input : input.slice(start, end);
}

/**
 * Computes the §7 parser value from an untrimmed property content slice.
 *
 * @remarks
 * Trims only `U+0020` and `U+0009`. Maps `""`, `"null"`, `"Null"`, and `"NULL"`
 * case-sensitively to `null`; `"~"`, `"nil"`, `"nuLL"`, and `'""'` remain strings.
 */
export function normalizeParserValue(rawContent: string): string | null {
	const trimmed = trimSpacesAndTabs(rawContent);
	if (trimmed === '' || trimmed === 'null' || trimmed === 'Null' || trimmed === 'NULL') {
		return null;
	}
	return trimmed;
}

/** Splits `text` in a single pass recognizing `\n`, `\r\n` (single 2-unit break), and lone `\r`. */
export function splitLinesWithOffsets(text: string): readonly ScannedLine[] {
	const len = text.length;
	if (len === 0) {
		return [];
	}

	const lines: ScannedLine[] = [];
	let lineStart = 0;
	let lineIndex = 0;

	for (let i = 0; i < len; i++) {
		const code = text.charCodeAt(i);
		if (code === 0x0a /* \n */) {
			lines.push({
				lineIndex,
				lineNumber: lineIndex + 1,
				from: lineStart,
				to: i,
				lineBreakEnd: i + 1,
			});
			lineIndex++;
			lineStart = i + 1;
		} else if (code === 0x0d /* \r */) {
			if (i + 1 < len && text.charCodeAt(i + 1) === 0x0a /* \n */) {
				lines.push({
					lineIndex,
					lineNumber: lineIndex + 1,
					from: lineStart,
					to: i,
					lineBreakEnd: i + 2,
				});
				lineIndex++;
				i++;
				lineStart = i + 1;
			} else {
				lines.push({
					lineIndex,
					lineNumber: lineIndex + 1,
					from: lineStart,
					to: i,
					lineBreakEnd: i + 1,
				});
				lineIndex++;
				lineStart = i + 1;
			}
		}
	}

	lines.push({
		lineIndex,
		lineNumber: lineIndex + 1,
		from: lineStart,
		to: len,
		lineBreakEnd: len,
	});

	return lines;
}

/** Returns `true` when `[line.from, line.to)` contains only spaces (`U+0020`) and tabs (`U+0009`). */
export function isBlankLine(text: string, line: ScannedLine): boolean {
	for (let i = line.from; i < line.to; i++) {
		const code = text.charCodeAt(i);
		if (code !== 0x20 && code !== 0x09) return false;
	}
	return true;
}

/** Counts contiguous `\` characters immediately preceding `index`, bounded below by `floorOffset`. */
export function countPrecedingBackslashes(
	text: string,
	index: number,
	floorOffset: number,
): number {
	let count = 0;
	for (let i = index - 1; i >= floorOffset; i--) {
		if (text.charCodeAt(i) !== 0x5c /* \\ */) break;
		count++;
	}
	return count;
}

/** §3.3 Plain comment prefix: `0` to `3` `U+0020` spaces only (no tabs, no container markers). */
export function isPlainCommentPrefix(prefix: string): boolean {
	if (prefix.length > 3) return false;
	for (let i = 0; i < prefix.length; i++) {
		if (prefix.charCodeAt(i) !== 0x20) return false;
	}
	return true;
}

/**
 * Consumes a single unordered (`-`, `*`, `+`) or ordered (`1.`, `1)`) list marker
 * plus required trailing space/tab (and optional task box `[x] `) at `str[pos]`,
 * returning the end offset or `-1` when no list marker starts at `pos`.
 */
export function consumeListMarkerAt(str: string, pos: number): number {
	const len = str.length;
	if (pos >= len) return -1;
	const ch = str.charCodeAt(pos);
	let afterMarker = -1;

	if (ch === 0x2d /* - */ || ch === 0x2a /* * */ || ch === 0x2b /* + */) {
		afterMarker = pos + 1;
	} else if (ch >= 0x30 && ch <= 0x39) {
		let d = pos + 1;
		while (d < len && d - pos < 9 && str.charCodeAt(d) >= 0x30 && str.charCodeAt(d) <= 0x39) {
			d++;
		}
		if (d < len && (str.charCodeAt(d) === 0x2e /* . */ || str.charCodeAt(d) === 0x29) /* ) */) {
			afterMarker = d + 1;
		}
	}

	if (afterMarker === -1 || afterMarker >= len) return -1;
	const ws = str.charCodeAt(afterMarker);
	if (ws !== 0x20 && ws !== 0x09) return -1;

	let p = afterMarker + 1;
	while (p < len && (str.charCodeAt(p) === 0x20 || str.charCodeAt(p) === 0x09)) {
		p++;
	}

	// Optional task box `[x] ` followed by at least one space/tab
	if (p + 2 < len && str.charCodeAt(p) === 0x5b /* [ */) {
		const cp = str.codePointAt(p + 1);
		const charLen = cp !== undefined && cp > 0xffff ? 2 : 1;
		if (
			p + 1 + charLen + 1 < len &&
			str.charCodeAt(p + 1) !== 0x0a &&
			str.charCodeAt(p + 1) !== 0x0d &&
			str.charCodeAt(p + 1) !== 0x5d /* ] */ &&
			str.charCodeAt(p + 1 + charLen) === 0x5d /* ] */ &&
			(str.charCodeAt(p + 2 + charLen) === 0x20 || str.charCodeAt(p + 2 + charLen) === 0x09)
		) {
			p += 3 + charLen;
			while (p < len && (str.charCodeAt(p) === 0x20 || str.charCodeAt(p) === 0x09)) {
				p++;
			}
		}
	}

	return p;
}

/**
 * §3.3 Container comment prefix: spaces/tabs combined with at least one `>` or list marker
 * (`-`, `*`, `+`, `1.`, `1)` + space/tab, plus optional task box `[x]` + space/tab).
 */
export function isContainerCommentPrefix(prefix: string): boolean {
	const len = prefix.length;
	let pos = 0;
	let sawContainer = false;

	while (pos < len) {
		while (pos < len && (prefix.charCodeAt(pos) === 0x20 || prefix.charCodeAt(pos) === 0x09)) {
			pos++;
		}
		if (pos >= len) break;

		if (prefix.charCodeAt(pos) === 0x3e /* > */) {
			sawContainer = true;
			pos++;
			continue;
		}

		const nextPos = consumeListMarkerAt(prefix, pos);
		if (nextPos !== -1) {
			sawContainer = true;
			pos = nextPos;
			continue;
		}

		return false;
	}

	return sawContainer;
}

/**
 * Matches a §3.3 Bare-line prefix (`[ \t>]*` + one `[-*+]` + one `[ \t]`, not followed
 * by a task box `[?] `) and returns the absolute UTF-16 `classifierStart` offset.
 */
export function matchBareLinePrefix(text: string, line: ScannedLine): number | null {
	let pos = line.from;
	const end = line.to;

	while (pos < end) {
		const code = text.charCodeAt(pos);
		if (code === 0x20 || code === 0x09 || code === 0x3e /* > */) {
			pos++;
		} else {
			break;
		}
	}

	if (pos + 1 >= end) return null;
	const marker = text.charCodeAt(pos);
	if (marker !== 0x2d /* - */ && marker !== 0x2a /* * */ && marker !== 0x2b /* + */) {
		return null;
	}

	const sep = text.charCodeAt(pos + 1);
	if (sep !== 0x20 && sep !== 0x09) {
		return null;
	}

	const classifierStart = pos + 2;
	let p = classifierStart;
	while (p < end && (text.charCodeAt(p) === 0x20 || text.charCodeAt(p) === 0x09)) {
		p++;
	}

	// Exclude task list items (`- [ ] `, `- [x] `, `- [✅] `)
	if (p + 2 < end && text.charCodeAt(p) === 0x5b /* [ */) {
		const cp = text.codePointAt(p + 1);
		const charLen = cp !== undefined && cp > 0xffff ? 2 : 1;
		if (
			p + 1 + charLen < end &&
			text.charCodeAt(p + 1) !== 0x5d /* ] */ &&
			text.charCodeAt(p + 1 + charLen) === 0x5d /* ] */ &&
			(p + 2 + charLen === end ||
				text.charCodeAt(p + 2 + charLen) === 0x20 ||
				text.charCodeAt(p + 2 + charLen) === 0x09)
		) {
			return null;
		}
	}

	return classifierStart;
}
