import type { TypographyQuotesSpec } from './typography-config';
import { applyNbspGlue } from './typography-nbsp';

export { applyNbspGlue };

const LETTER_RE = /\p{L}/u;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const DIGIT_RE = /^[0-9]$/;
const S_WORD_BOUNDARY_STICKY_RE = /s\b/iy;
const DECADE_OR_ELISION_STICKY_RE =
	/(?:[0-9]{2}s?\b|(?:tis|twas|twere|cause|em|til|neath|round|scuse|bout|gainst)\b)/iy;
const ROCK_N_ROLL_STICKY_RE = /[nN]'[\s.,!?;:)\]]/y;

function isWordLikeChar(ch: string | undefined): boolean {
	return ch !== undefined && WORD_CHAR_RE.test(ch);
}

function isLetterChar(ch: string | undefined): boolean {
	return ch !== undefined && LETTER_RE.test(ch);
}

function isWhitespaceOrEmpty(ch: string | undefined): boolean {
	return (
		ch === undefined ||
		ch === ' ' ||
		ch === '\t' ||
		ch === '\n' ||
		ch === '\r' ||
		ch === '\u00A0' ||
		ch === '\u202F'
	);
}

function matchesStickyAt(re: RegExp, text: string, pos: number): boolean {
	re.lastIndex = pos;
	return re.test(text);
}

function isPrimeAfterDigit(
	s: string,
	idx: number,
	sentinelMap: ReadonlyMap<number, boolean>,
): boolean {
	if (idx === 0 || sentinelMap.has(idx - 1)) return false;
	if (!DIGIT_RE.test(s[idx - 1]!)) return false;
	if (matchesStickyAt(S_WORD_BOUNDARY_STICKY_RE, s, idx + 1)) return false;
	if (sentinelMap.has(idx + 1)) return sentinelMap.get(idx + 1) === false;
	const next = s[idx + 1];
	return (
		next === undefined ||
		DIGIT_RE.test(next) ||
		isWhitespaceOrEmpty(next) ||
		next === '"' ||
		next === '\u2033' ||
		/^[.,;:!?)}\]—–-]/.test(next)
	);
}

function isDoublePrimePosition(
	s: string,
	idx: number,
	outerOpen: boolean,
	sentinelMap: ReadonlyMap<number, boolean>,
): boolean {
	if (idx === 0 || sentinelMap.has(idx - 1)) return false;
	if (!DIGIT_RE.test(s[idx - 1]!)) return false;
	if (!outerOpen) return true;
	const before = s.slice(Math.max(0, idx - 8), idx);
	return /\d[\u2032']\d+$/.test(before);
}

function isPrevSpaceOrOpenAt(
	clean: string,
	pos: number,
	sentinelMap: ReadonlyMap<number, boolean>,
	outerOpenGlyph?: string,
): boolean {
	if (pos === 0) return true;
	const sent = sentinelMap.get(pos - 1);
	if (sent !== undefined) return !sent;
	const prev = clean[pos - 1];
	return (
		isWhitespaceOrEmpty(prev) ||
		prev === '(' ||
		prev === '[' ||
		prev === '"' ||
		prev === outerOpenGlyph ||
		prev === '\u2014' ||
		prev === '\u2013'
	);
}

function isPrevLetterOrWordSentinel(
	clean: string,
	pos: number,
	sentinelMap: ReadonlyMap<number, boolean>,
): boolean {
	if (pos === 0) return false;
	const sent = sentinelMap.get(pos - 1);
	if (sent !== undefined) return sent;
	return isLetterChar(clean[pos - 1]);
}

function buildSingleQuoteLookahead(
	clean: string,
	sentinelMap: ReadonlyMap<number, boolean>,
	outerCloseChar: string,
): {
	readonly nextCandidateKind: Uint8Array;
	readonly nextCandidateIdx: Int32Array;
	readonly nextOuterCloseIdx: Int32Array;
} {
	const len = clean.length;
	const nextCandidateKind = new Uint8Array(len);
	const nextCandidateIdx = new Int32Array(len).fill(-1);
	const nextOuterCloseIdx = new Int32Array(len).fill(len);

	const skipApostrophe = new Uint8Array(len);
	for (let j = 0; j < len; j++) {
		if (clean[j] !== "'" || sentinelMap.has(j)) continue;
		const prevSpace = j === 0 || (!sentinelMap.has(j - 1) && isWhitespaceOrEmpty(clean[j - 1]));
		if (prevSpace && matchesStickyAt(ROCK_N_ROLL_STICKY_RE, clean, j + 1)) {
			skipApostrophe[j] = 1;
			skipApostrophe[j + 2] = 1;
			j += 2;
		}
	}

	let curKind = 0;
	let curIdx = -1;
	let curOuterClose = len;

	for (let j = len - 1; j >= 0; j--) {
		nextCandidateKind[j] = curKind;
		nextCandidateIdx[j] = curIdx;
		nextOuterCloseIdx[j] = curOuterClose;

		if (sentinelMap.has(j)) continue;
		const ch = clean[j]!;
		if (ch === '"' || ch === outerCloseChar) {
			curOuterClose = j;
			continue;
		}
		if (ch !== "'" || skipApostrophe[j] === 1) continue;
		if (isPrimeAfterDigit(clean, j, sentinelMap)) continue;
		const nextIsLetter = !sentinelMap.has(j + 1) && isLetterChar(clean[j + 1]);
		if (isPrevLetterOrWordSentinel(clean, j, sentinelMap) && nextIsLetter) continue;
		const prevSpaceOrOpen = isPrevSpaceOrOpenAt(clean, j, sentinelMap);
		if (prevSpaceOrOpen && matchesStickyAt(DECADE_OR_ELISION_STICKY_RE, clean, j + 1)) {
			continue;
		}
		curKind = prevSpaceOrOpen ? 2 : 1;
		curIdx = j;
	}

	return { nextCandidateKind, nextCandidateIdx, nextOuterCloseIdx };
}

export interface ParagraphSegmentToken {
	readonly kind: 'prose' | 'sentinel';
	readonly text: string;
	readonly wordAdjacent: boolean;
}

export function applyParagraphQuotesAndPrimes(
	tokens: readonly ParagraphSegmentToken[],
	quotes: TypographyQuotesSpec,
): { readonly proseOutputs: readonly string[]; readonly endedWithOpenOuterQuote: boolean } {
	const proseIndices: number[] = [];
	for (let i = 0; i < tokens.length; i++) {
		if (tokens[i]!.kind === 'prose') proseIndices.push(i);
	}
	if (proseIndices.length === 0) {
		return { proseOutputs: [], endedWithOpenOuterQuote: false };
	}
	if (quotes.mode === 'none') {
		return {
			proseOutputs: proseIndices.map((idx) => tokens[idx]!.text),
			endedWithOpenOuterQuote: false,
		};
	}

	const cleanParts: string[] = [];
	const sentinelMap = new Map<number, boolean>();
	const tokenEndOffsets = new Int32Array(tokens.length);
	let cleanLen = 0;
	for (let t = 0; t < tokens.length; t++) {
		const tok = tokens[t]!;
		if (tok.kind === 'prose') {
			cleanParts.push(tok.text);
			cleanLen += tok.text.length;
		} else {
			sentinelMap.set(cleanLen, tok.wordAdjacent);
			cleanParts.push('\u0000');
			cleanLen += 1;
		}
		tokenEndOffsets[t] = cleanLen;
	}
	const clean = cleanParts.join('');
	const lookahead = buildSingleQuoteLookahead(clean, sentinelMap, quotes.outerClose);

	const proseOutputs: string[] = [];
	let outerOpen = false;
	let innerOpen = false;
	let tokenCursor = 0;
	let outChars: string[] = [];

	const advanceTokensUpTo = (offset: number): void => {
		while (tokenCursor < tokens.length && tokenEndOffsets[tokenCursor]! <= offset) {
			if (tokens[tokenCursor]!.kind === 'prose') proseOutputs.push(outChars.join(''));
			outChars = [];
			tokenCursor++;
		}
	};

	for (let i = 0; i < clean.length; i++) {
		advanceTokensUpTo(i);
		if (sentinelMap.has(i)) continue;

		const ch = clean[i]!;
		if (quotes.mode === 'curly') {
			if (ch === quotes.outerOpen && quotes.outerOpen !== quotes.outerClose && !outerOpen) {
				outerOpen = true;
				outChars.push(ch);
				continue;
			}
			if (ch === quotes.outerClose && outerOpen) {
				outerOpen = false;
				innerOpen = false;
				outChars.push(ch);
				continue;
			}
			if (ch === quotes.innerOpen && quotes.innerOpen !== quotes.innerClose && !innerOpen) {
				innerOpen = true;
				outChars.push(ch);
				continue;
			}
			if (ch === quotes.innerClose && innerOpen) {
				innerOpen = false;
				outChars.push(ch);
				continue;
			}
		}

		if (ch === '"') {
			if (isDoublePrimePosition(clean, i, outerOpen, sentinelMap)) {
				outChars.push('\u2033');
				continue;
			}
			if (quotes.mode === 'straight') {
				outChars.push('"');
				continue;
			}
			if (!outerOpen) {
				outerOpen = true;
				outChars.push(quotes.outerOpen);
				if (
					quotes.outerInnerPad.length > 0 &&
					(sentinelMap.has(i + 1) || clean[i + 1] !== quotes.outerInnerPad)
				) {
					outChars.push(quotes.outerInnerPad);
				}
			} else {
				outerOpen = false;
				innerOpen = false;
				if (
					quotes.outerInnerPad.length > 0 &&
					outChars[outChars.length - 1] !== quotes.outerInnerPad
				) {
					outChars.push(quotes.outerInnerPad);
				}
				outChars.push(quotes.outerClose);
			}
			continue;
		}

		if (ch === "'") {
			if (isPrimeAfterDigit(clean, i, sentinelMap)) {
				outChars.push('\u2032');
				continue;
			}
			if (quotes.mode === 'straight') {
				outChars.push("'");
				continue;
			}
			const prevSpace =
				i === 0 || (!sentinelMap.has(i - 1) && isWhitespaceOrEmpty(clean[i - 1]));
			if (prevSpace && matchesStickyAt(ROCK_N_ROLL_STICKY_RE, clean, i + 1)) {
				outChars.push('\u2019', clean[i + 1]!, '\u2019');
				i += 2;
				continue;
			}
			const nextIsLetter = !sentinelMap.has(i + 1) && isLetterChar(clean[i + 1]);
			if (isPrevLetterOrWordSentinel(clean, i, sentinelMap) && nextIsLetter) {
				outChars.push('\u2019');
				continue;
			}
			if (
				isPrevSpaceOrOpenAt(clean, i, sentinelMap, quotes.outerOpen) &&
				matchesStickyAt(DECADE_OR_ELISION_STICKY_RE, clean, i + 1)
			) {
				outChars.push('\u2019');
				continue;
			}
			const prevNotSpace =
				i > 0 &&
				(sentinelMap.get(i - 1) === true ||
					(!sentinelMap.has(i - 1) && !isWhitespaceOrEmpty(clean[i - 1])));
			if (innerOpen && prevNotSpace) {
				innerOpen = false;
				outChars.push(quotes.innerClose);
				continue;
			}
			const prevIsWordLike =
				i > 0 &&
				(sentinelMap.get(i - 1) === true ||
					(!sentinelMap.has(i - 1) && isWordLikeChar(clean[i - 1])));
			if (!innerOpen && prevIsWordLike && !nextIsLetter) {
				outChars.push('\u2019');
				continue;
			}
			const candKind = lookahead.nextCandidateKind[i]!;
			const candIdx = lookahead.nextCandidateIdx[i]!;
			const hasClosingAhead =
				candKind === 1 &&
				candIdx !== -1 &&
				(!outerOpen || candIdx < lookahead.nextOuterCloseIdx[i]!);
			if (!innerOpen && nextIsLetter && hasClosingAhead) {
				innerOpen = true;
				outChars.push(quotes.innerOpen);
				continue;
			}
			outChars.push('\u2019');
			continue;
		}

		outChars.push(ch);
	}
	advanceTokensUpTo(clean.length);

	return { proseOutputs, endedWithOpenOuterQuote: outerOpen };
}
