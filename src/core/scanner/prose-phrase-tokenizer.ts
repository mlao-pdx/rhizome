import { getCachedProseSegmenter, resolveProseLocale } from './prose-extractor';
import { stemPossessiveForProseIndex } from './prose-inline-normalizer';
import { processProseTerm } from './prose-stopwords';

/** Parsed token within a single quoted `search(...)` phrase or unlinked `mentions` surface. */
export interface ParsedSearchPhraseToken {
	readonly term: string;
	readonly relOffset: number;
	readonly prefix: boolean;
}

/** Diagnostic issue detected while parsing a quoted `search(...)` string. */
export interface SearchPhraseDiagnostic {
	readonly kind:
		| 'EMPTY_PHRASE'
		| 'LEADING_WILDCARD'
		| 'INTERIOR_WILDCARD'
		| 'SHORT_PREFIX_STEM'
		| 'LONG_PREFIX_STEM'
		| 'REDUNDANT_PREFIX_WILDCARD';
	readonly rawFragment: string;
	readonly collapsedStem?: string | undefined;
}

export interface ParsedSearchPhraseResult {
	readonly ok: boolean;
	readonly tokens: readonly ParsedSearchPhraseToken[];
	readonly rawWordCount: number;
	readonly diagnostics: readonly SearchPhraseDiagnostic[];
}

const WILDCARD_FRAGMENT_RE = /[\p{L}\p{N}_*][\p{L}\p{N}\p{M}_'\u2019*]*/gu;
const WORD_ONLY_RE = /^[\p{L}\p{N}\p{M}_'\u2019]+$/u;
const PREFIX_WILDCARD_RE = /^([\p{L}\p{N}\p{M}_'\u2019]+)(\*+)$/u;

/**
 * Tokenizes a decoded `QuotedString` argument of `search(...)` using `Intl.Segmenter`
 * word boundaries + possessive `'s` stemming on all unstarred phrases (all scripts),
 * enforcing wildcard syntax rules when `*` is present while advancing `relOffset` on
 * every word position (matching body stopword gaps).
 */
export function parseSearchQueryPhrase(text: string, locale = 'en'): ParsedSearchPhraseResult {
	const diagnostics: SearchPhraseDiagnostic[] = [];
	const tokens: ParsedSearchPhraseToken[] = [];
	let hasError = false;
	let rawWordCount = 0;

	if (!text.includes('*')) {
		const wordSeg = getCachedProseSegmenter(resolveProseLocale(locale), 'word');
		if (wordSeg) {
			for (const item of wordSeg.segment(text)) {
				if (item.isWordLike !== true) continue;
				const currentOffset = rawWordCount++;
				const stemmed = stemPossessiveForProseIndex(item.segment);
				const processed = processProseTerm(stemmed);
				if (processed !== null) {
					tokens.push({ term: processed, relOffset: currentOffset, prefix: false });
				}
			}
			if (rawWordCount === 0) {
				diagnostics.push({ kind: 'EMPTY_PHRASE', rawFragment: text });
				return { ok: false, tokens, rawWordCount: 0, diagnostics };
			}
			return { ok: true, tokens, rawWordCount, diagnostics };
		}
	}

	WILDCARD_FRAGMENT_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = WILDCARD_FRAGMENT_RE.exec(text)) !== null) {
		const raw = match[0].replace(/^['\u2019]+/, '');
		if (raw.length === 0) continue;
		const currentOffset = rawWordCount++;

		if (!raw.includes('*')) {
			const stemmed = stemPossessiveForProseIndex(raw);
			const processed = processProseTerm(stemmed);
			if (processed !== null) {
				tokens.push({ term: processed, relOffset: currentOffset, prefix: false });
			}
			continue;
		}

		if (/^\*+$/.test(raw)) {
			hasError = true;
			diagnostics.push({ kind: 'SHORT_PREFIX_STEM', rawFragment: raw });
			continue;
		}
		if (raw.startsWith('*')) {
			hasError = true;
			diagnostics.push({ kind: 'LEADING_WILDCARD', rawFragment: raw });
			continue;
		}

		const prefixMatch = PREFIX_WILDCARD_RE.exec(raw);
		if (!prefixMatch) {
			hasError = true;
			diagnostics.push({ kind: 'INTERIOR_WILDCARD', rawFragment: raw });
			continue;
		}

		const stemRaw = stemPossessiveForProseIndex(prefixMatch[1]!);
		const stars = prefixMatch[2]!;
		if (!WORD_ONLY_RE.test(stemRaw) || stemRaw.length < 2) {
			hasError = true;
			diagnostics.push({ kind: 'SHORT_PREFIX_STEM', rawFragment: raw });
			continue;
		}
		if (stemRaw.length > 32) {
			hasError = true;
			diagnostics.push({ kind: 'LONG_PREFIX_STEM', rawFragment: raw });
			continue;
		}
		if (stars.length >= 2) {
			diagnostics.push({
				kind: 'REDUNDANT_PREFIX_WILDCARD',
				rawFragment: raw,
				collapsedStem: `${stemRaw}*`,
			});
		}

		const processedStem = processProseTerm(stemRaw, { isPrefixStem: true });
		if (processedStem !== null) {
			tokens.push({ term: processedStem, relOffset: currentOffset, prefix: true });
		}
	}

	if (rawWordCount === 0) {
		hasError = true;
		diagnostics.push({ kind: 'EMPTY_PHRASE', rawFragment: text });
	}

	return {
		ok: !hasError,
		tokens,
		rawWordCount,
		diagnostics,
	};
}

/**
 * Tokenizes a note surface (`file.basename` or `aliases[i]`) into exact whole-word phrase tokens
 * for unlinked `mentions` resolution (`*` treated strictly as punctuation, never as a wildcard).
 * Returns `null` when all tokens are `< 2` chars, pure numbers, noise, or closed-class stopwords.
 */
export function tokenizeMentionSurface(
	surface: string,
	locale = 'en',
): readonly ParsedSearchPhraseToken[] | null {
	const trimmed = surface.trim();
	if (trimmed.length === 0) return null;
	const tokens: ParsedSearchPhraseToken[] = [];
	let wordOffset = 0;

	const wordSeg = getCachedProseSegmenter(resolveProseLocale(locale), 'word');
	if (wordSeg) {
		for (const item of wordSeg.segment(trimmed)) {
			if (item.isWordLike !== true) continue;
			const curOffset = wordOffset++;
			const stemmed = stemPossessiveForProseIndex(item.segment);
			const processed = processProseTerm(stemmed);
			if (processed !== null) {
				tokens.push({ term: processed, relOffset: curOffset, prefix: false });
			}
		}
	} else {
		const fallbackRe = /[\p{L}\p{N}]+(?:['\u2019][\p{L}\p{N}]+)*/gu;
		let m: RegExpExecArray | null;
		while ((m = fallbackRe.exec(trimmed)) !== null) {
			const curOffset = wordOffset++;
			const stemmed = stemPossessiveForProseIndex(m[0]);
			const processed = processProseTerm(stemmed);
			if (processed !== null) {
				tokens.push({ term: processed, relOffset: curOffset, prefix: false });
			}
		}
	}

	return tokens.length > 0 ? Object.freeze(tokens) : null;
}
