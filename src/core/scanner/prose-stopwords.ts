/**
 * Closed-class English stopword set (~180 words: articles, determiners, pronouns,
 * prepositions, conjunctions, and pure auxiliaries).
 *
 * Deliberately retains polysemous content words: `will`, `can`, `may`, `well`, `right`,
 * `back`, and `still`.
 */
export const ENGLISH_PROSE_STOPWORDS: ReadonlySet<string> = new Set([
	// Articles & determiners
	'a',
	'an',
	'the',
	'this',
	'that',
	'these',
	'those',
	'each',
	'every',
	'either',
	'neither',
	'some',
	'any',
	'no',
	'nor',
	'both',
	'all',
	'half',
	'such',
	'what',
	'whatever',
	'which',
	'whichever',
	'whose',
	'another',
	// Pronouns
	'i',
	'me',
	'my',
	'mine',
	'myself',
	'we',
	'us',
	'our',
	'ours',
	'ourselves',
	'you',
	'your',
	'yours',
	'yourself',
	'yourselves',
	'he',
	'him',
	'his',
	'himself',
	'she',
	'her',
	'hers',
	'herself',
	'it',
	'its',
	'itself',
	'they',
	'them',
	'their',
	'theirs',
	'themselves',
	'who',
	'whom',
	'whoever',
	'whomever',
	'anyone',
	'anybody',
	'anything',
	'everyone',
	'everybody',
	'everything',
	'someone',
	'somebody',
	'something',
	'nobody',
	'nothing',
	'one',
	'ones',
	// Prepositions
	'about',
	'above',
	'across',
	'after',
	'against',
	'along',
	'amid',
	'among',
	'around',
	'as',
	'at',
	'before',
	'behind',
	'below',
	'beneath',
	'beside',
	'besides',
	'between',
	'beyond',
	'by',
	'concerning',
	'despite',
	'down',
	'during',
	'except',
	'for',
	'from',
	'in',
	'into',
	'like',
	'near',
	'of',
	'off',
	'on',
	'onto',
	'out',
	'outside',
	'over',
	'past',
	'per',
	'regarding',
	'round',
	'since',
	'than',
	'through',
	'throughout',
	'till',
	'to',
	'toward',
	'towards',
	'under',
	'underneath',
	'until',
	'unto',
	'up',
	'upon',
	'via',
	'with',
	'within',
	'without',
	// Conjunctions & conjunctive adverbs
	'and',
	'or',
	'but',
	'yet',
	'so',
	'if',
	'then',
	'else',
	'when',
	'whenever',
	'where',
	'wherever',
	'while',
	'whilst',
	'although',
	'though',
	'because',
	'unless',
	'whether',
	'whereas',
	'however',
	'therefore',
	'thus',
	'hence',
	'meanwhile',
	'furthermore',
	'moreover',
	'otherwise',
	// Auxiliaries, copulas & closed-class adverbs/particles
	'am',
	'is',
	'are',
	'was',
	'were',
	'be',
	'been',
	'being',
	'have',
	'has',
	'had',
	'having',
	'do',
	'does',
	'did',
	'doing',
	'done',
	'would',
	'should',
	'could',
	'might',
	'must',
	'shall',
	'ought',
	'not',
	'non',
	'very',
	'too',
	'also',
	'just',
	'only',
	'even',
	'ever',
	'never',
	'always',
	'often',
	'already',
	'here',
	'there',
	'now',
	'how',
	'why',
	'again',
	'further',
	'once',
	'quite',
	'rather',
	'almost',
	// Common contraction fragments after word-splitting
	'll',
	've',
	're',
	'don',
	'doesn',
	'didn',
	'won',
	'wouldn',
	'shouldn',
	'couldn',
	'isn',
	'aren',
	'wasn',
	'weren',
	'hasn',
	'haven',
	'hadn',
	'mustn',
]);

const PURE_DECIMAL_RE = /^\p{Nd}+$/u;
const HEX_WITH_DIGIT_RE = /^(?=.*\d)[0-9a-f]{8,}$/;

function isHighEntropyNoise(lower: string): boolean {
	if (PURE_DECIMAL_RE.test(lower)) {
		return true;
	}
	if (lower.length >= 8 && HEX_WITH_DIGIT_RE.test(lower)) {
		return true;
	}
	if (lower.length >= 7) {
		let digits = 0;
		for (let i = 0; i < lower.length; i++) {
			const c = lower.charCodeAt(i);
			if (c >= 48 && c <= 57) digits++;
		}
		if (digits * 2 > lower.length) {
			return true;
		}
	}
	return false;
}

/**
 * Symmetric, context-free term normalization and filtering applied identically to
 * body prose word tokens and unstarred query search tokens.
 *
 * Returns the normalized lowercase token, or `null` when dropped due to length (`< 2` or `> 32`),
 * pure numbers, hex/high-entropy noise, or closed-class stopwords.
 */
export function processProseTerm(
	rawWord: string,
	options?: { readonly isPrefixStem?: boolean },
): string | null {
	const lower =
		rawWord.charCodeAt(0) < 128 && /^[\x20-\x7e]+$/.test(rawWord)
			? rawWord.toLowerCase()
			: rawWord.normalize('NFC').toLowerCase();

	if (lower.length < 2 || lower.length > 32) {
		return null;
	}
	if (isHighEntropyNoise(lower)) {
		return null;
	}
	if (!options?.isPrefixStem && ENGLISH_PROSE_STOPWORDS.has(lower)) {
		return null;
	}
	return lower;
}

/** Parsed token within a single quoted `search(...)` phrase item. */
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

const QUERY_SEGMENT_RE = /[\p{L}\p{N}*]+/gu;
const WORD_ONLY_RE = /^[\p{L}\p{N}]+$/u;
const PREFIX_WILDCARD_RE = /^([\p{L}\p{N}]+)(\*+)$/u;

/**
 * Tokenizes a decoded `QuotedString` argument of `search(...)`, enforcing wildcard syntax
 * rules while advancing `relOffset` on every word position (matching body stopword gaps).
 */
export function parseSearchQueryPhrase(text: string): ParsedSearchPhraseResult {
	const diagnostics: SearchPhraseDiagnostic[] = [];
	const tokens: ParsedSearchPhraseToken[] = [];
	let hasError = false;
	let rawWordCount = 0;

	QUERY_SEGMENT_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = QUERY_SEGMENT_RE.exec(text)) !== null) {
		const raw = match[0];
		const currentOffset = rawWordCount++;

		if (!raw.includes('*')) {
			const processed = processProseTerm(raw);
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

		const stemRaw = prefixMatch[1]!;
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
