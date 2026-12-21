import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import type { Liquid } from 'liquidjs';
import { resolveSafeLocale } from './duration-intl';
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

type SegmentGranularity = 'sentence' | 'word';

const MAX_SEGMENTER_CACHE_SIZE = 64;
const segmenterCache = new BoundedLruMap<string, Intl.Segmenter>(MAX_SEGMENTER_CACHE_SIZE);
const PARAGRAPH_BREAK_RE = /\r\n(?:[ \t]*\r\n)+|\r(?:[ \t]*\r)+|\n(?:[ \t]*\n)+/;
const FALLBACK_SENTENCE_RE = /[^.!?\r\n]+(?:[.!?]+|$)/g;
const FALLBACK_WORD_RE = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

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

function getCachedSegmenter(
	language: string,
	granularity: SegmentGranularity,
): Intl.Segmenter | null {
	if (typeof Intl.Segmenter !== 'function') {
		return null;
	}
	const locale = resolveSafeLocale(language);
	const key = `${locale}|${granularity}`;
	const hit = segmenterCache.get(key);
	if (hit !== undefined) {
		return hit;
	}
	let segmenter: Intl.Segmenter;
	try {
		segmenter = new Intl.Segmenter(locale, { granularity });
	} catch {
		segmenter = new Intl.Segmenter('en', { granularity });
	}
	segmenterCache.set(key, segmenter);
	return segmenter;
}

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

const DECORATIVE_RHIZOME_SPAN_RE =
	/\bclass\s*=\s*(?:"[^"]*\b(?:rhizome-icon|rhizome-dist|rhizome-cmp|rhizome-uncertain-inline)\b[^"]*"|'[^']*\b(?:rhizome-icon|rhizome-dist|rhizome-cmp|rhizome-uncertain-inline)\b[^']*')/i;

function isSpanOpenAt(
	text: string,
	idx: number,
): { readonly endOfTag: number; readonly isDecorativeSpan: boolean } | null {
	if (
		text.charCodeAt(idx) !== 60 /* < */ ||
		text.slice(idx + 1, idx + 5).toLowerCase() !== 'span'
	) {
		return null;
	}
	const afterSpan = text[idx + 5];
	if (
		afterSpan !== ' ' &&
		afterSpan !== '\t' &&
		afterSpan !== '\n' &&
		afterSpan !== '\r' &&
		afterSpan !== '>'
	) {
		return null;
	}
	let quote: '"' | "'" | null = null;
	for (let p = idx + 5; p < text.length; p++) {
		const ch = text[p]!;
		if (quote !== null) {
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			continue;
		}
		if (ch === '>') {
			const header = text.slice(idx + 5, p);
			return { endOfTag: p + 1, isDecorativeSpan: DECORATIVE_RHIZOME_SPAN_RE.test(header) };
		}
	}
	return null;
}

/**
 * Strips `<span class="rhizome-icon|rhizome-dist|rhizome-cmp|rhizome-uncertain-inline ...">...</span>`
 * decorative markup to `' '` in O(N) time so rendered icons, sparklines, micro-bars, and inline
 * uncertain split pills contribute `0` words without fusing adjacent words.
 */
export function stripRhizomeDecorativeSpans(text: string): string {
	if (!text.includes('rhizome-')) {
		return text;
	}
	let out = '';
	let cursor = 0;
	let i = 0;
	while (i < text.length) {
		const open = isSpanOpenAt(text, i);
		if (open === null || !open.isDecorativeSpan) {
			i++;
			continue;
		}
		let depth = 1;
		let p = open.endOfTag;
		while (p < text.length && depth > 0) {
			if (text.charCodeAt(p) === 60 /* < */) {
				if (
					text.slice(p + 1, p + 6).toLowerCase() === '/span' &&
					(text[p + 6] === '>' || /\s/.test(text[p + 6] ?? ''))
				) {
					const closeEnd = text.indexOf('>', p + 6);
					if (closeEnd !== -1) {
						depth--;
						p = closeEnd + 1;
						continue;
					}
				}
				const nested = isSpanOpenAt(text, p);
				if (nested !== null) {
					depth++;
					p = nested.endOfTag;
					continue;
				}
			}
			p++;
		}
		if (depth === 0) {
			out += text.slice(cursor, i);
			out += ' ';
			cursor = p;
			i = p;
		} else {
			i = open.endOfTag;
		}
	}
	if (cursor < text.length) {
		out += text.slice(cursor);
	}
	return out;
}

export const stripRhizomeIconSpans = stripRhizomeDecorativeSpans;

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
		const cleaned = stripRhizomeDecorativeSpans(texts[t]!);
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
