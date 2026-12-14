import { EMPTY_FROZEN_ARRAY } from '../search/types';
import { classify, type ClassifiedEntry, type ClassifierErrorReason } from './classifier';
import { maskInlineCodeAndMath } from './line-masker';
import {
	countPrecedingBackslashes,
	isControlCharCode,
	isPlainCommentPrefix,
	normalizeParserValue,
	trimSpacesAndTabs,
} from './unified-scanner-prefixes';
import type {
	ExcludedRange,
	ParsedDataviewProperty,
	ParsedPositionMarker,
	PositionMarkerSigil,
	ScannedInlineComment,
	ScannedLine,
} from './unified-scanner-types';

const DATAVIEW_FORBIDDEN_KEY_CHARS: ReadonlySet<string> = new Set([
	'[',
	']',
	'(',
	')',
	':',
	'\r',
	'\n',
]);

/** Result of scanning a delimited (`.`, `!`, `~`) classifier slice up to unescaped `::` (§5.1). */
export type DelimitedClassifierSliceScanResult =
	| {
			readonly ok: true;
			readonly colonColonOffset: number;
			readonly entries: readonly ClassifiedEntry[];
	  }
	| {
			readonly ok: false;
			readonly reason: 'no-assignment' | 'control-character' | 'invalid-classifier';
			readonly hasSingleColon: boolean;
			readonly classifierErrorReason?: ClassifierErrorReason | undefined;
	  };

/** Result of scanning a classifier slice up to the leftmost unescaped `::` (§5.1, §6). */
export type ClassifierSliceScanResult =
	| DelimitedClassifierSliceScanResult
	| {
			readonly ok: false;
			readonly reason: 'bare-guard';
			readonly hasSingleColon: boolean;
			readonly classifierErrorReason?: undefined;
	  };

/**
 * Scans `text[sliceStart..sliceEnd)` left-to-right for the leftmost unescaped `::` and
 * evaluates the preceding slice with {@link classify} (§5.1, plus §6 guards in `'bare'` mode).
 */
export function scanClassifierSlice(
	text: string,
	sliceStart: number,
	sliceEnd: number,
	mode: 'delimited',
): DelimitedClassifierSliceScanResult;
export function scanClassifierSlice(
	text: string,
	sliceStart: number,
	sliceEnd: number,
	mode: 'bare',
): ClassifierSliceScanResult;
export function scanClassifierSlice(
	text: string,
	sliceStart: number,
	sliceEnd: number,
	mode: 'delimited' | 'bare',
): ClassifierSliceScanResult {
	let hasSingleColon = false;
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

		if (mode === 'bare') {
			if (code === 0x5b /* [ */) {
				return { ok: false, reason: 'bare-guard', hasSingleColon };
			}
			if (code === 0x25 /* % */ && p + 1 < sliceEnd && text.charCodeAt(p + 1) === 0x25) {
				return { ok: false, reason: 'bare-guard', hasSingleColon };
			}
		}

		if (code === 0x3a /* : */) {
			if (p + 1 < sliceEnd && text.charCodeAt(p + 1) === 0x3a) {
				const classified = classify(text.slice(sliceStart, p));
				if (!classified.ok) {
					return {
						ok: false,
						reason: 'invalid-classifier',
						hasSingleColon,
						classifierErrorReason: classified.reason,
					};
				}
				return { ok: true, colonColonOffset: p, entries: classified.entries };
			}
			hasSingleColon = true;
			p++;
			continue;
		}

		p++;
	}

	return { ok: false, reason: 'no-assignment', hasSingleColon };
}

/** Checks whether `comment` forms a valid `%%~classifier::%%` pair header (§5.3 rule 2). */
export function isValidPairHeaderComment(text: string, comment: ScannedInlineComment): boolean {
	if (comment.payloadFrom >= comment.payloadTo || text.charCodeAt(comment.payloadFrom) !== 0x7e) {
		return false;
	}
	const res = scanClassifierSlice(text, comment.payloadFrom + 1, comment.payloadTo, 'delimited');
	return res.ok && res.colonColonOffset + 2 === comment.payloadTo;
}

function hasForbiddenMarkerControlChar(slice: string): boolean {
	for (let i = 0; i < slice.length; i++) {
		const code = slice.charCodeAt(i);
		if (code !== 0x09 && isControlCharCode(code)) {
			return true;
		}
	}
	return false;
}

function isSpacesAndTabsOnly(text: string, from: number, to: number): boolean {
	for (let i = from; i < to; i++) {
		const code = text.charCodeAt(i);
		if (code !== 0x20 && code !== 0x09) return false;
	}
	return true;
}

export type DiamondCheckOutcome =
	| { readonly matched: false }
	| { readonly matched: true; readonly kind: 'decorative' }
	| { readonly matched: true; readonly kind: 'marker'; readonly marker: ParsedPositionMarker }
	| {
			readonly matched: true;
			readonly kind: 'failure';
			readonly reason: 'invalid-position-marker' | 'mid-line-position-marker';
			readonly sigil: PositionMarkerSigil;
	  };

/** Evaluates a single-line comment for leading-`◊` `PositionMarker` recognition (§4.2). */
export function checkLeadingDiamond(
	text: string,
	line: ScannedLine,
	comment: ScannedInlineComment,
): DiamondCheckOutcome {
	const payload = text.slice(comment.payloadFrom, comment.payloadTo);
	const sigil: PositionMarkerSigil = payload.startsWith('.')
		? '.'
		: payload.startsWith('!')
			? '!'
			: null;
	let pos = sigil !== null ? 1 : 0;

	while (
		pos < payload.length &&
		(payload.charCodeAt(pos) === 0x20 || payload.charCodeAt(pos) === 0x09)
	) {
		pos++;
	}
	if (pos >= payload.length || payload.charCodeAt(pos) !== 0x25ca /* ◊ */) {
		return { matched: false };
	}

	const afterDiamond = pos + 1;
	if (
		sigil === null &&
		(afterDiamond === payload.length ||
			payload.charCodeAt(afterDiamond) === 0x20 ||
			payload.charCodeAt(afterDiamond) === 0x09)
	) {
		return { matched: true, kind: 'decorative' };
	}

	let markerKind: 'prepend' | 'append' | null = null;
	let afterKeyword = -1;
	if (payload.startsWith('prepend', afterDiamond)) {
		markerKind = 'prepend';
		afterKeyword = afterDiamond + 7;
	} else if (payload.startsWith('append', afterDiamond)) {
		markerKind = 'append';
		afterKeyword = afterDiamond + 6;
	}

	if (
		markerKind !== null &&
		(afterKeyword === payload.length ||
			payload.charCodeAt(afterKeyword) === 0x20 ||
			payload.charCodeAt(afterKeyword) === 0x09)
	) {
		const rest = payload.slice(afterKeyword);
		if (!hasForbiddenMarkerControlChar(rest)) {
			const beforeSlice = text.slice(line.from, comment.from);
			if (
				isPlainCommentPrefix(beforeSlice) &&
				isSpacesAndTabsOnly(text, comment.to, line.to)
			) {
				return {
					matched: true,
					kind: 'marker',
					marker: {
						kind: markerKind,
						sigil,
						label: trimSpacesAndTabs(rest),
						range: { from: comment.from, to: comment.to },
						lineRange: {
							from: line.from,
							to: line.to,
							lineBreakEnd: line.lineBreakEnd,
						},
						lineIndex: line.lineIndex,
						lineNumber: line.lineNumber,
					},
				};
			}
			return { matched: true, kind: 'failure', reason: 'mid-line-position-marker', sigil };
		}
	}

	return { matched: true, kind: 'failure', reason: 'invalid-position-marker', sigil };
}

function computeMatchingClosers(masked: string): Int32Array {
	const len = masked.length;
	const matching = new Int32Array(len).fill(-1);
	const squareStack: number[] = [];
	const parenStack: number[] = [];

	for (let i = 0; i < len; i++) {
		const code = masked.charCodeAt(i);
		if (code === 0x5c /* \\ */) {
			i++;
			continue;
		}
		if (code === 0x5b /* [ */) {
			squareStack.push(i);
		} else if (code === 0x5d /* ] */) {
			if (squareStack.length > 0) {
				matching[squareStack.pop()!] = i;
			}
		} else if (code === 0x28 /* ( */) {
			parenStack.push(i);
		} else if (code === 0x29 /* ) */) {
			if (parenStack.length > 0) {
				matching[parenStack.pop()!] = i;
			}
		}
	}

	return matching;
}

/**
 * Extracts §7 legacy Dataview `[key:: value]` and `(key:: value)` spans on `[sliceFrom, sliceTo)`
 * in `O(sliceLength)` time, returning the updated `inlineCodes` cursor index.
 */
export function extractDataviewFromPlainSlice(
	text: string,
	line: ScannedLine,
	sliceFrom: number,
	sliceTo: number,
	inlineCodes: readonly ExcludedRange[],
	inlineCodeCursor: number,
	out: ParsedDataviewProperty[],
): number {
	let icIdx = inlineCodeCursor;
	while (icIdx < inlineCodes.length && inlineCodes[icIdx]!.to <= sliceFrom) {
		icIdx++;
	}

	if (sliceTo - sliceFrom < 5) {
		return icIdx;
	}
	const sliceText = text.slice(sliceFrom, sliceTo);
	if (!sliceText.includes('::')) {
		return icIdx;
	}

	let preMasked = sliceText;
	if (icIdx < inlineCodes.length && inlineCodes[icIdx]!.from < sliceTo) {
		const chars = sliceText.split('');
		let cIdx = icIdx;
		while (cIdx < inlineCodes.length && inlineCodes[cIdx]!.from < sliceTo) {
			const ic = inlineCodes[cIdx]!;
			const start = Math.max(0, ic.from - sliceFrom);
			const end = Math.min(sliceText.length, ic.to - sliceFrom);
			for (let k = start; k < end; k++) {
				chars[k] = ' ';
			}
			cIdx++;
		}
		preMasked = chars.join('');
		icIdx =
			cIdx > icIdx && inlineCodes[cIdx - 1]!.to <= sliceTo ? cIdx : Math.max(icIdx, cIdx - 1);
	}
	const masked = maskInlineCodeAndMath(preMasked);
	if (!masked.includes('::')) {
		return icIdx;
	}

	const matchingClosers = computeMatchingClosers(masked);
	let searchFrom = 0;
	let minOpenCol = 0;

	while (searchFrom < masked.length) {
		const sepIdx = masked.indexOf('::', searchFrom);
		if (sepIdx === -1) break;

		let openIdx = -1;
		for (let i = sepIdx - 1; i >= minOpenCol; i--) {
			const ch = masked[i]!;
			if (ch === '[' || ch === '(') {
				openIdx = i;
				break;
			}
			if (DATAVIEW_FORBIDDEN_KEY_CHARS.has(ch)) {
				break;
			}
		}
		if (openIdx === -1) {
			searchFrom = sepIdx + 2;
			continue;
		}

		const closeIdx = matchingClosers[openIdx]!;
		if (closeIdx === -1) {
			searchFrom = sepIdx + 2;
			continue;
		}

		const openChar = masked[openIdx] as '[' | '(';
		const closeChar = openChar === '[' ? ']' : ')';

		if (
			openChar === '[' &&
			openIdx > 0 &&
			masked[openIdx - 1] === '[' &&
			countPrecedingBackslashes(masked, openIdx - 1, 0) % 2 === 0 &&
			closeIdx + 1 < masked.length &&
			masked[closeIdx + 1] === ']'
		) {
			searchFrom = closeIdx + 2;
			minOpenCol = closeIdx + 2;
			continue;
		}

		const trimmedKey = trimSpacesAndTabs(sliceText.slice(openIdx + 1, sepIdx));
		const maskedKey = trimSpacesAndTabs(masked.slice(openIdx + 1, sepIdx));
		if (trimmedKey.length === 0 || maskedKey.length === 0) {
			searchFrom = sepIdx + 2;
			minOpenCol = sepIdx + 2;
			continue;
		}

		const absOpen = sliceFrom + openIdx;
		const absAfterSep = sliceFrom + sepIdx + 2;
		const absClose = sliceFrom + closeIdx;
		const absEnd = absClose + 1;
		const rawContent = sliceText.slice(sepIdx + 2, closeIdx);
		out.push({
			source: 'dataview',
			key: trimmedKey,
			contexts: EMPTY_FROZEN_ARRAY,
			rawContent,
			value: normalizeParserValue(rawContent),
			openDelimiter: openChar,
			closeDelimiter: closeChar,
			range: { from: absOpen, to: absEnd },
			headerRange: { from: absOpen, to: absAfterSep },
			contentRange: { from: absAfterSep, to: absClose },
			trailerRange: { from: absClose, to: absEnd },
			lineIndex: line.lineIndex,
			lineNumber: line.lineNumber,
		});

		searchFrom = closeIdx + 1;
		minOpenCol = closeIdx + 1;
	}

	return icIdx;
}
