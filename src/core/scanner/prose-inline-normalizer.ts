import {
	stripInlineHtmlAndOpaqueSubtreesLinear,
	stripRhizomeDecorativeSpansLinear,
} from './prose-html-stripper';

export { stripRhizomeDecorativeSpansLinear };

/** Internal Private-Use-Area sentinel representing one inline `$...$` formula word in `prose.*`. */
export const INLINE_MATH_WORD_SENTINEL = '\uE000rhizomemath\uE000';

const SIGNET_EXPR_RE = /^\u25CA([\s\u00A0]+)([\s\S]+)$/;
const CONTEXT_DEPENDENT_INLINE_RE =
	/(?:^|[^\w.])(?:this|query|template)\b|@(?:import|input|today|now|yesterday|tomorrow|(?:last|this|next)(?:day|week|month|quarter|year)|active|created|selection|selections|clipboard|trigger|target|frontmatter|vault|language|platform)\b/i;

const LITERAL_STRING_RE = /^(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')$/;
const LITERAL_NUMBER_BOOL_RE = /^(?:[+-]?\d+(?:\.\d+)?|true|false)$/i;

function unescapeLiteralString(raw: string): string {
	return raw.replace(/\\(.)/g, '$1');
}

function splitTopLevelPipeSegments(expr: string): string[] {
	const parts: string[] = [];
	let cur = '';
	let quote: '"' | "'" | null = null;
	let paren = 0;
	let bracket = 0;
	for (let i = 0; i < expr.length; i++) {
		const ch = expr[i]!;
		if (ch === '\\' && i + 1 < expr.length) {
			cur += ch + expr[i + 1]!;
			i++;
			continue;
		}
		if (quote !== null) {
			cur += ch;
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			cur += ch;
		} else if (ch === '(') {
			paren++;
			cur += ch;
		} else if (ch === ')' && paren > 0) {
			paren--;
			cur += ch;
		} else if (ch === '[') {
			bracket++;
			cur += ch;
		} else if (ch === ']' && bracket > 0) {
			bracket--;
			cur += ch;
		} else if (ch === '|' && paren === 0 && bracket === 0) {
			if (expr[i + 1] === '|') {
				cur += '||';
				i++;
				continue;
			}
			parts.push(cur.trim());
			cur = '';
		} else {
			cur += ch;
		}
	}
	parts.push(cur.trim());
	return parts;
}

/**
 * Evaluates a context-free `◊ ...` inline expression synchronously in pure `@core/scanner`
 * when it consists of a literal value (`"..."`, `'...'`, number, boolean) optionally piped
 * through pure text/decorative filters (`lower`/`downcase`, `upper`/`upcase`, `capitalize`,
 * `trim`/`strip`, `smallcaps`, `highlight`, `emphasis`, `strong`, `strike`, `underline`,
 * `nowrap`, `banner`, `typography`, `icon`, `dist`, `cmp`). Returns `null` otherwise.
 */
export function tryEvaluateContextFreeInlineSpan(
	rawInterior: string,
	unescapeTablePipes: boolean,
): string | null {
	if (!rawInterior.includes('\u25CA')) return null;
	let normalized = unescapeTablePipes ? rawInterior.replace(/\\\|/g, '|') : rawInterior;
	normalized = normalized.replace(/\r\n?|\n/g, ' ');
	if (
		normalized.length >= 2 &&
		normalized.startsWith(' ') &&
		normalized.endsWith(' ') &&
		normalized.trim().length > 0
	) {
		normalized = normalized.slice(1, -1);
	}
	const m = SIGNET_EXPR_RE.exec(normalized);
	if (!m) return null;
	const expr = m[2]!.trim();
	if (expr.length === 0) return null;

	const stages = splitTopLevelPipeSegments(expr);
	if (stages.length === 0) return null;
	const head = stages[0]!;

	let textVal: string;
	const strMatch = LITERAL_STRING_RE.exec(head);
	if (strMatch) {
		textVal = unescapeLiteralString(strMatch[1] ?? strMatch[2] ?? '');
	} else if (LITERAL_NUMBER_BOOL_RE.test(head)) {
		textVal = head;
	} else {
		return null;
	}

	for (let i = 1; i < stages.length; i++) {
		const rawStage = stages[i]!;
		const colonIdx = rawStage.indexOf(':');
		const filterName = (colonIdx === -1 ? rawStage : rawStage.slice(0, colonIdx)).trim();
		if (colonIdx !== -1) {
			const argsNoQuotes = rawStage
				.slice(colonIdx + 1)
				.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
			if (CONTEXT_DEPENDENT_INLINE_RE.test(argsNoQuotes)) return null;
		}
		switch (filterName) {
			case 'icon':
			case 'dist':
			case 'cmp':
				return '';
			case 'lower':
			case 'downcase':
				textVal = textVal.toLowerCase();
				break;
			case 'upper':
			case 'upcase':
				textVal = textVal.toUpperCase();
				break;
			case 'capitalize':
				textVal =
					textVal.length > 0
						? textVal[0]!.toUpperCase() + textVal.slice(1).toLowerCase()
						: '';
				break;
			case 'trim':
			case 'strip':
				textVal = textVal.trim();
				break;
			case 'smallcaps':
			case 'highlight':
			case 'emphasis':
			case 'italic':
			case 'strong':
			case 'bold':
			case 'strike':
			case 'nowrap':
			case 'banner':
			case 'typography':
				break;
			default:
				return null;
		}
	}
	return textVal;
}

export const HIGHLIGHT_CIRCLE_EMOJIS = Object.freeze([
	'\u{1F534}',
	'\u{1F7E0}',
	'\u{1F7E1}',
	'\u{1F7E2}',
	'\u{1F535}',
	'\u{1F7E3}',
] as const);

export const HIGHLIGHT_CIRCLE_EMOJI_ALT = HIGHLIGHT_CIRCLE_EMOJIS.join('|');

const HIGHLIGHT_OPEN_EMOJI_RE = new RegExp(`==(?:(?:${HIGHLIGHT_CIRCLE_EMOJI_ALT})[ \\t]?)?`, 'gu');

/**
 * Unwraps context-free inline `◊ "..." | smallcaps|highlight|...` code spans and
 * `==...==` / `==🔴...==` highlight delimiters inside an arbitrary template string for `| words`.
 */
export function unwrapInlineSignetAndHighlightForProse(text: string): string {
	const withCodeUnwrapped = text.replace(
		/(`+)([\s\S]*?)\1/g,
		(full, _ticks: string, interior: string) => {
			if (!interior.includes('\u25CA')) return full;
			return tryEvaluateContextFreeInlineSpan(interior, interior.includes('\\|')) ?? ' ';
		},
	);
	if (!withCodeUnwrapped.includes('==')) return withCodeUnwrapped;
	return withCodeUnwrapped.replace(HIGHLIGHT_OPEN_EMOJI_RE, '');
}
const STRIKETHROUGH_DELIM_RE = /~~/g;
const BOLD_STAR_OR_AST_RE = /\*+/g;
const ESCAPED_PUNCT_RE = /\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g;
const UNDERSCORE_RUN_RE = /_+/g;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function stripFlankingUnderscores(input: string): string {
	if (!input.includes('_')) return input;
	return input.replace(UNDERSCORE_RUN_RE, (run, offset: number, full: string) => {
		if (run.length >= 2) return '';
		const prev = offset > 0 ? full[offset - 1]! : '';
		const next = offset + run.length < full.length ? full[offset + run.length]! : '';
		return WORD_CHAR_RE.test(prev) && WORD_CHAR_RE.test(next) ? run : '';
	});
}

/**
 * Normalizes a pre-masked Markdown block slice prior to `Intl.Segmenter` sentence & word
 * segmentation in strictly linear `O(N)` time.
 */
export function normalizeBlockSliceForSegmentation(slice: string, isTableRow: boolean): string {
	let s = slice.includes('<') ? stripInlineHtmlAndOpaqueSubtreesLinear(slice) : slice;
	if (isTableRow && s.includes('|')) {
		let cellReplaced = '';
		for (let i = 0; i < s.length; i++) {
			if (s[i] === '|' && (i === 0 || s[i - 1] !== '\\')) cellReplaced += '. ';
			else cellReplaced += s[i]!;
		}
		s = cellReplaced;
	}
	if (s.includes('\\')) s = s.replace(ESCAPED_PUNCT_RE, '$1');
	if (s.includes('==')) s = s.replace(HIGHLIGHT_OPEN_EMOJI_RE, '');
	if (s.includes('~~')) s = s.replace(STRIKETHROUGH_DELIM_RE, '');
	if (s.includes('*')) s = s.replace(BOLD_STAR_OR_AST_RE, '');
	if (s.includes('_')) s = stripFlankingUnderscores(s);
	return s;
}

export function stemPossessiveForProseIndex(wordSegment: string): string {
	const len = wordSegment.length;
	if (len >= 3) {
		const last = wordSegment.charCodeAt(len - 1);
		const prev = wordSegment.charCodeAt(len - 2);
		if ((last === 115 || last === 83) && (prev === 39 || prev === 0x2019)) {
			return wordSegment.slice(0, len - 2);
		}
		if ((prev === 115 || prev === 83) && (last === 39 || last === 0x2019)) {
			return wordSegment.slice(0, len - 1);
		}
	}
	return wordSegment;
}
