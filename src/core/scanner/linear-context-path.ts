import { EMPTY_FROZEN_ARRAY } from '../search/types';
import type { ClassifyResult } from './classifier';
import { isControlCharCode } from './unified-scanner-prefixes';
import type { ExcludedRange } from './unified-scanner-types';

/**
 * Returns `true` when `input` contains any Unicode `Cc` control character
 * (`U+0000..U+001F` or `U+007F..U+009F`).
 */
export function containsControlChar(input: string): boolean {
	for (let i = 0; i < input.length; i++) {
		if (isControlCharCode(input.charCodeAt(i))) {
			return true;
		}
	}
	return false;
}
/**
 * Returns the `[start, end)` index bounds of `chars` after stripping unescaped leading and
 * trailing `U+0020` spaces (`escaped[i] === false`).
 */
export function trimUnescapedBoundarySpaces(
	chars: readonly string[],
	escaped: readonly boolean[],
): readonly [number, number] {
	let start = 0;
	while (start < chars.length && chars[start] === ' ' && !escaped[start]) {
		start++;
	}
	let end = chars.length;
	while (end > start && chars[end - 1] === ' ' && !escaped[end - 1]) {
		end--;
	}
	return [start, end];
}

function finalizeLinearSegment(chars: readonly string[], escaped: readonly boolean[]): string {
	const [start, end] = trimUnescapedBoundarySpaces(chars, escaped);
	return start === 0 && end === chars.length ? chars.join('') : chars.slice(start, end).join('');
}
/**
 * Evaluates a linear context path (`>` separator and `\<ch>` escapes only; `(`, `)`, and `|`
 * stay ordinary characters) into a single normalized `(key, contexts[])` entry per
 * `docs/spec/Classifier Algebra.md` (§1.1).
 */
export function splitLinearContextPath(input: string): ClassifyResult {
	if (containsControlChar(input)) {
		return {
			ok: false,
			reason: 'control-character',
			message: 'Classifier cannot contain Unicode control characters.',
		};
	}

	const len = input.length;
	let key: string | null = null;
	let seenContexts: Set<string> | null = null;
	let contextsBuf: string[] | null = null;

	let chars: string[] = [];
	let escaped: boolean[] = [];

	const pushSegment = (): void => {
		if (chars.length === 0) return;
		const trimmed = finalizeLinearSegment(chars, escaped);
		chars = [];
		escaped = [];
		if (trimmed.length === 0) return;
		if (key === null) {
			key = trimmed;
		} else if (seenContexts === null) {
			seenContexts = new Set<string>([trimmed]);
			contextsBuf = [trimmed];
		} else if (!seenContexts.has(trimmed)) {
			seenContexts.add(trimmed);
			contextsBuf!.push(trimmed);
		}
	};

	let i = 0;
	while (i < len) {
		const ch = input[i]!;
		if (ch === '\\') {
			if (i + 1 >= len) {
				return {
					ok: false,
					reason: 'trailing-escape',
					message: 'Classifier cannot end with a trailing backslash.',
				};
			}
			chars.push(input[i + 1]!);
			escaped.push(true);
			i += 2;
			continue;
		}
		if (ch === '>') {
			pushSegment();
			i++;
			continue;
		}
		chars.push(ch);
		escaped.push(false);
		i++;
	}
	pushSegment();

	if (key === null) {
		return {
			ok: false,
			reason: 'empty-entries',
			message: 'Classifier produced zero non-empty entries.',
		};
	}

	const resolvedKey: string = key;
	return {
		ok: true,
		entries: Object.freeze([
			Object.freeze({
				key: resolvedKey,
				contexts: contextsBuf === null ? EMPTY_FROZEN_ARRAY : Object.freeze(contextsBuf),
			}),
		]),
	};
}

export type HeaderAssignmentScanResult =
	| { readonly ok: true; readonly colonColonOffset: number; readonly hasSingleColon: boolean }
	| {
			readonly ok: false;
			readonly reason: 'no-assignment' | 'control-character' | 'bare-guard';
			readonly hasSingleColon: boolean;
	  };

/**
 * Scans `text[sliceStart..sliceEnd)` left-to-right for the leftmost unescaped `::` (§5.1),
 * enforcing §6 `bare` guards (`[`, `%%`, and balanced `(...)` before `::`) when `isBare` is `true`.
 */
export function scanHeaderAssignmentOffset(
	text: string,
	sliceStart: number,
	sliceEnd: number,
	isBare: boolean,
): HeaderAssignmentScanResult {
	let hasSingleColon = false;
	let parenDepth = 0;
	let p = sliceStart;

	while (p < sliceEnd) {
		const code = text.charCodeAt(p);
		if (isControlCharCode(code)) {
			return { ok: false, reason: 'control-character', hasSingleColon };
		}
		if (code === 0x5c /* \\ */) {
			if (p + 1 < sliceEnd) {
				if (isControlCharCode(text.charCodeAt(p + 1))) {
					return { ok: false, reason: 'control-character', hasSingleColon };
				}
				p += 2;
				continue;
			}
			p++;
			continue;
		}
		if (isBare) {
			if (
				code === 0x5b /* [ */ ||
				(code === 0x25 /* % */ && p + 1 < sliceEnd && text.charCodeAt(p + 1) === 0x25)
			) {
				return { ok: false, reason: 'bare-guard', hasSingleColon };
			}
			if (code === 0x28 /* ( */) {
				parenDepth++;
			} else if (code === 0x29 /* ) */ && --parenDepth < 0) {
				return { ok: false, reason: 'bare-guard', hasSingleColon };
			}
		}
		if (code === 0x3a /* : */) {
			if (p + 1 < sliceEnd && text.charCodeAt(p + 1) === 0x3a) {
				if (isBare && parenDepth !== 0) {
					return { ok: false, reason: 'bare-guard', hasSingleColon };
				}
				return { ok: true, colonColonOffset: p, hasSingleColon };
			}
			hasSingleColon = true;
		}
		p++;
	}

	return { ok: false, reason: 'no-assignment', hasSingleColon };
}

/**
 * Binary-searches sorted `excludedRanges` to check whether any `'inline-code'` span overlaps
 * `[from, to)` (`ex.from < to && ex.to > from`).
 */
export function hasInlineCodeInRange(
	excludedRanges: readonly ExcludedRange[],
	from: number,
	to: number,
): boolean {
	if (from >= to || excludedRanges.length === 0) return false;
	let lo = 0;
	let hi = excludedRanges.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (excludedRanges[mid]!.to <= from) lo = mid + 1;
		else hi = mid;
	}
	for (let i = lo; i < excludedRanges.length && excludedRanges[i]!.from < to; i++) {
		if (excludedRanges[i]!.kind === 'inline-code' && excludedRanges[i]!.to > from) {
			return true;
		}
	}
	return false;
}
