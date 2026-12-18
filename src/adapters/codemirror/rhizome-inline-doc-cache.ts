import type { Text } from '@codemirror/state';
import {
	type ExcludedRange,
	type InlineParseResult,
	parseInlineDocument,
	type ScannedInlineComment,
	type TextRange,
} from '@core/scanner';

/**
 * Returns `true` when every `%` in `comment`'s closing `%`-run beyond `comment.to` is accounted
 * for by immediately contiguous paired inline comments in `commentByFrom` (rather than a stray `%`).
 */
export function isCloserPercentRunBalancedByAdjacentComments(
	comment: ScannedInlineComment,
	commentByFrom: ReadonlyMap<number, ScannedInlineComment>,
): boolean {
	const runEnd = comment.to - 2 + comment.closerPercentRunLength;
	let pos = comment.to;
	while (pos < runEnd) {
		const next = commentByFrom.get(pos);
		if (!next) return false;
		pos = next.payloadFrom === next.payloadTo ? next.to : next.payloadFrom;
	}
	return pos === runEnd;
}

/**
 * Returns `true` when `comment` has an escaped `%%` closer (`\%%`) or an unbalanced `>= 3` `%`
 * closer run (`50%%%`).
 */
export function hasTwoPercentCloserHazard(
	comment: ScannedInlineComment | undefined,
	commentByFrom: ReadonlyMap<number, ScannedInlineComment>,
): boolean {
	if (!comment) return false;
	if (comment.closerEscaped) return true;
	return (
		comment.closerPercentRunLength >= 3 &&
		!isCloserPercentRunBalancedByAdjacentComments(comment, commentByFrom)
	);
}

/**
 * Returns `true` when a `pair` (`~`) closer comment has an unbalanced closer hazard (`%%%%%` on an
 * empty `%%%%` closer, or `\%%` / `%%%` on a `%%~note%%` closer).
 */
export function hasPairCloserHazard(
	comment: ScannedInlineComment | undefined,
	commentByFrom: ReadonlyMap<number, ScannedInlineComment>,
): boolean {
	if (!comment) return false;
	if (comment.payloadFrom === comment.payloadTo) {
		return (
			comment.closerPercentRunLength >= 3 &&
			!isCloserPercentRunBalancedByAdjacentComments(comment, commentByFrom)
		);
	}
	return hasTwoPercentCloserHazard(comment, commentByFrom);
}

/**
 * Cached Unified Scanner + inline property parse snapshot for an immutable CodeMirror `Text`
 * document, plus HTML-comment and LaTeX-math exclusion spans.
 */
export interface CachedInlineEditorDoc {
	readonly rawText: string;
	readonly inlineDoc: InlineParseResult;
	readonly htmlAndMathRanges: readonly TextRange[];
}

const inlineEditorDocCache = new WeakMap<Text, CachedInlineEditorDoc>();

function scanHtmlAndMathRanges(
	rawText: string,
	excludedRanges: readonly ExcludedRange[],
): readonly TextRange[] {
	const codeOrFrontmatterRanges = excludedRanges.filter((ex) => ex.kind !== 'block-comment');
	const out: TextRange[] = [];
	const len = rawText.length;
	let exIdx = 0;
	let i = 0;

	while (i < len) {
		while (exIdx < codeOrFrontmatterRanges.length && codeOrFrontmatterRanges[exIdx]!.to <= i) {
			exIdx++;
		}
		if (exIdx < codeOrFrontmatterRanges.length) {
			const ex = codeOrFrontmatterRanges[exIdx]!;
			if (i >= ex.from && i < ex.to) {
				i = ex.to;
				continue;
			}
		}

		if (
			rawText[i] === '<' &&
			rawText[i + 1] === '!' &&
			rawText[i + 2] === '-' &&
			rawText[i + 3] === '-'
		) {
			const closeIdx = rawText.indexOf('-->', i + 4);
			const end = closeIdx === -1 ? len : closeIdx + 3;
			out.push({ from: i, to: end });
			i = end;
			continue;
		}

		if (rawText[i] === '\\') {
			i += 2;
			continue;
		}

		if (rawText[i] === '$') {
			if (rawText[i + 1] === '$') {
				let j = i + 2;
				let end = len;
				while (j + 1 < len) {
					if (rawText[j] === '\\') {
						j += 2;
						continue;
					}
					if (rawText[j] === '$' && rawText[j + 1] === '$') {
						end = j + 2;
						break;
					}
					j++;
				}
				out.push({ from: i, to: end });
				i = end;
				continue;
			}

			const afterOpen = rawText[i + 1];
			if (
				afterOpen !== undefined &&
				afterOpen !== ' ' &&
				afterOpen !== '\t' &&
				afterOpen !== '\n' &&
				afterOpen !== '\r'
			) {
				let j = i + 1;
				let closedAt = -1;
				while (j < len) {
					const ch = rawText[j]!;
					if (ch === '\n' || ch === '\r' || ch === '`') break;
					if (ch === '\\') {
						j += 2;
						continue;
					}
					if (ch === '$' && j > i + 1) {
						const prev = rawText[j - 1]!;
						const next = rawText[j + 1];
						const nextIsDigit = next !== undefined && next >= '0' && next <= '9';
						if (prev !== ' ' && prev !== '\t' && !nextIsDigit) {
							closedAt = j + 1;
							break;
						}
					}
					j++;
				}
				if (closedAt !== -1) {
					out.push({ from: i, to: closedAt });
					i = closedAt;
					continue;
				}
			}
		}

		i++;
	}

	return out;
}

/**
 * Returns the memoized {@link CachedInlineEditorDoc} for `doc`, parsing at most once per
 * immutable CodeMirror `Text` state.
 */
export function getCachedInlineEditorDoc(doc: Text): CachedInlineEditorDoc {
	const cached = inlineEditorDocCache.get(doc);
	if (cached !== undefined) {
		return cached;
	}
	const rawText = doc.toString();
	const inlineDoc = parseInlineDocument(rawText);
	const htmlAndMathRanges = scanHtmlAndMathRanges(rawText, inlineDoc.scan.excludedRanges);
	const built: CachedInlineEditorDoc = { rawText, inlineDoc, htmlAndMathRanges };
	inlineEditorDocCache.set(doc, built);
	return built;
}

/**
 * Checks whether a `[from, to]` span overlaps any excluded scanner range, HTML comment, or math
 * span. When `allowBlockCommentOpeningAt` is set (e.g., while typing line-start `%%.`), a
 * `block-comment` whose own `from === allowBlockCommentOpeningAt` is permitted.
 */
export function isRangeExcludedForProseInline(
	cached: CachedInlineEditorDoc,
	from: number,
	to: number,
	allowBlockCommentOpeningAt?: number,
): boolean {
	for (const ex of cached.inlineDoc.scan.excludedRanges) {
		if (ex.kind === 'block-comment' && ex.from === allowBlockCommentOpeningAt) {
			continue;
		}
		if (from < ex.to && to > ex.from) {
			return true;
		}
		if (from === to && from > ex.from && from < ex.to) {
			return true;
		}
	}
	for (const hm of cached.htmlAndMathRanges) {
		if (from < hm.to && to > hm.from) {
			return true;
		}
		if (from === to && from > hm.from && from < hm.to) {
			return true;
		}
	}
	return false;
}
