import {
	FALLBACK_PROSE_SENTENCE_RE,
	FALLBACK_PROSE_WORD_RE,
	getCachedProseSegmenter,
	stripInlineHtmlAndOpaqueSubtreesLinear,
	stripRhizomeDecorativeSpansLinear,
	unwrapInlineSignetAndHighlightForProse,
} from '@core/scanner';
import type { Liquid } from 'liquidjs';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import {
	checkFilterOutputSize,
	checkFilterRenderLimit,
	FILTER_LIMIT_CHECK_STRIDE,
} from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	markStructuredEagerFilter,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { readContextLanguage } from './sort-group-filters';
import { unwrapLiquidValue } from './temporal-drop';

const PARAGRAPH_BREAK_RE = /\r\n(?:[ \t]*\r\n)+|\r(?:[ \t]*\r)+|\n(?:[ \t]*\n)+/;
const FALLBACK_SENTENCE_RE = FALLBACK_PROSE_SENTENCE_RE;
const FALLBACK_WORD_RE = FALLBACK_PROSE_WORD_RE;

for (const segFilter of ['paragraphs', 'sentences', 'words'] as const) {
	registerFilterPass1Validator(segFilter, (args, _name, err) => {
		const syntax = `| ${segFilter}`;
		assertNoDirectionModifiers(args, `'${syntax}'`, err);
		assertNoAsClauses(args, `'${syntax}'`, err);
		assertAllowedNamedKeys(args, new Set(), `'${syntax}'`, err);
		if (args.positional.length > 0) {
			throw err(`'${syntax}' takes no arguments.`);
		}
	});
}

const getCachedSegmenter = getCachedProseSegmenter;

function extractTextInputs(input: unknown): readonly string[] {
	const u = unwrapLiquidValue(input);
	if (u === null || u === undefined) return [];
	if (typeof u === 'string') return u.length > 0 ? [u] : [];
	if (Array.isArray(u)) {
		const out: string[] = [];
		for (let i = 0; i < u.length; i++) {
			const el = unwrapLiquidValue(u[i]);
			if (typeof el === 'string' && el.length > 0) {
				out.push(el);
			}
		}
		return out;
	}
	return [];
}

export const stripRhizomeDecorativeSpans = stripRhizomeDecorativeSpansLinear;
export const stripRhizomeIconSpans = stripRhizomeDecorativeSpansLinear;

/**
 * Splits Markdown text (`string` or `string[]`) on blank-line paragraph boundaries into trimmed `string[]`.
 */
export const paragraphsFilter = markStructuredEagerFilter(function paragraphsFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
): string[] {
	const texts = extractTextInputs(input);
	if (texts.length === 0) return [];
	const out: string[] = [];
	let steps = 0;
	let totalChars = 0;

	for (let t = 0; t < texts.length; t++) {
		const parts = texts[t]!.split(PARAGRAPH_BREAK_RE);
		for (let i = 0; i < parts.length; i++) {
			if ((++steps & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			const trimmed = parts[i]!.trim();
			if (trimmed.length > 0) {
				totalChars += trimmed.length;
				checkFilterOutputSize(totalChars, this);
				out.push(trimmed);
			}
		}
	}
	return out;
});

/**
 * Splits text (`string` or `string[]`) into trimmed sentence strings via `Intl.Segmenter(@language, { granularity: 'sentence' })`.
 */
export const sentencesFilter = markStructuredEagerFilter(function sentencesFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
): string[] {
	const texts = extractTextInputs(input);
	if (texts.length === 0) return [];
	const segmenter = getCachedSegmenter(readContextLanguage(getFilterContext(this)), 'sentence');
	const out: string[] = [];
	let steps = 0;
	let totalChars = 0;

	for (let t = 0; t < texts.length; t++) {
		const rawSegments: Iterable<{ readonly segment: string }> =
			segmenter !== null
				? segmenter.segment(texts[t]!)
				: (texts[t]!.match(FALLBACK_SENTENCE_RE) ?? []).map((segment) => ({ segment }));
		for (const seg of rawSegments) {
			if ((++steps & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			const trimmed = seg.segment.trim();
			if (trimmed.length > 0) {
				totalChars += trimmed.length;
				checkFilterOutputSize(totalChars, this);
				out.push(trimmed);
			}
		}
	}
	return out;
});

/**
 * Splits text (`string` or `string[]`) into word-like tokens via `Intl.Segmenter(@language, { granularity: 'word' })`,
 * stripping `.rhizome-icon` HTML spans first so rendered icons contribute `0` words.
 */
export const wordsFilter = markStructuredEagerFilter(function wordsFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
): string[] {
	const texts = extractTextInputs(input);
	if (texts.length === 0) return [];
	const segmenter = getCachedSegmenter(readContextLanguage(getFilterContext(this)), 'word');
	const out: string[] = [];
	let steps = 0;
	let totalChars = 0;

	for (let t = 0; t < texts.length; t++) {
		const raw = texts[t]!;
		const unwrapped =
			raw.includes('`') || raw.includes('==')
				? unwrapInlineSignetAndHighlightForProse(raw)
				: raw;
		const cleaned = unwrapped.includes('<')
			? stripInlineHtmlAndOpaqueSubtreesLinear(unwrapped)
			: unwrapped;
		const rawSegments: Iterable<{ readonly segment: string; readonly isWordLike?: boolean }> =
			segmenter !== null
				? segmenter.segment(cleaned)
				: (cleaned.match(FALLBACK_WORD_RE) ?? []).map((segment) => ({
						segment,
						isWordLike: true,
					}));
		for (const seg of rawSegments) {
			if ((++steps & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			if (seg.isWordLike === true) {
				totalChars += seg.segment.length;
				checkFilterOutputSize(totalChars, this);
				out.push(seg.segment);
			}
		}
	}
	return out;
});

/**
 * Registers `paragraphs`, `sentences`, and `words` on `liquid`.
 */
export function registerSegmenterFilters(liquid: Liquid): void {
	liquid.registerFilter('paragraphs', paragraphsFilter);
	liquid.registerFilter('sentences', sentencesFilter);
	liquid.registerFilter('words', wordsFilter);
}
