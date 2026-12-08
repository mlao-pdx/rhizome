import { createToken, Lexer, type CustomPatternMatcherFunc } from 'chevrotain';

export const WhiteSpace = createToken({
	name: 'WhiteSpace',
	pattern: /\s+/,
	group: Lexer.SKIPPED,
});

/**
 * Matches a Liquid inline comment tag (`{% # ... %}`, `{%- # ... -%}`), including multi-line
 * forms where every non-empty continuation line starts with `#`.
 */
export const LIQUID_INLINE_COMMENT_PATTERN =
	/\{%-?[ \t]*#[^\r\n]*?(?:-?%\}|(?:\r?\n[ \t]*(?:#[^\r\n]*?)?)*?-?%\})/;

export const LiquidInlineComment = createToken({
	name: 'LiquidInlineComment',
	pattern: LIQUID_INLINE_COMMENT_PATTERN,
	line_breaks: true,
	group: Lexer.SKIPPED,
});

const UNICODE_IDENT_START_RE = /[\p{L}_]/uy;
const UNICODE_IDENT_CONT_RE = /[\p{L}\p{N}_-]/uy;
const UNICODE_SEGMENT_RE = /[\p{L}\p{N}_]+(?:-+[\p{L}\p{N}_]+)*/uy;

function matchStickyAt(re: RegExp, text: string, pos: number): number {
	re.lastIndex = pos;
	const m = re.exec(text);
	return m ? pos + m[0].length : pos;
}

function consumeDotPathTail(text: string, startPos: number): number {
	let i = startPos;
	const len = text.length;

	while (i < len && text.charCodeAt(i) === 46 /* '.' */) {
		if (i + 1 < len && text.charCodeAt(i + 1) === 46 /* '.' */) {
			while (i < len && text.charCodeAt(i) === 46) i++;
			if (i >= len) break;
		} else {
			i++;
			if (i >= len) break;
		}

		const ch = text[i]!;
		if (ch === '(') {
			let depth = 1;
			i++;
			while (i < len && depth > 0) {
				const c = text[i]!;
				if (c === '\\') {
					i = Math.min(len, i + 2);
					continue;
				}
				if (c === '(') depth++;
				else if (c === ')') depth--;
				i++;
			}
		} else if (ch === '"' || ch === "'") {
			const quote = ch;
			i++;
			while (i < len) {
				const c = text[i]!;
				if (c === '\r' || c === '\n') break;
				if (c === '\\') {
					i = Math.min(len, i + 2);
					continue;
				}
				i++;
				if (c === quote) break;
			}
		} else {
			const segEnd = matchStickyAt(UNICODE_SEGMENT_RE, text, i);
			if (segEnd === i) break;
			i = segEnd;
		}
	}

	return i;
}

const matchThis: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('this', startOffset)) return null;
	const after = startOffset + 4;
	if (after < text.length && matchStickyAt(UNICODE_IDENT_CONT_RE, text, after) !== after) {
		return null;
	}
	const end =
		after < text.length && text[after] === '.' ? consumeDotPathTail(text, after) : after;
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

const matchQuery: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('query', startOffset)) return null;
	const after = startOffset + 5;
	if (after < text.length && matchStickyAt(UNICODE_IDENT_CONT_RE, text, after) !== after) {
		return null;
	}
	const end =
		after < text.length && text[after] === '.' ? consumeDotPathTail(text, after) : after;
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

const matchAtThis: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('@this', startOffset)) return null;
	const after = startOffset + 5;
	if (after < text.length && /[a-zA-Z0-9_-]/.test(text[after]!)) {
		return null;
	}
	const end =
		after < text.length && text[after] === '.' ? consumeDotPathTail(text, after) : after;
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

const matchAtQuery: CustomPatternMatcherFunc = (text, startOffset) => {
	if (!text.startsWith('@query', startOffset)) return null;
	const after = startOffset + 6;
	if (after < text.length && /[a-zA-Z0-9_-]/.test(text[after]!)) {
		return null;
	}
	const end =
		after < text.length && text[after] === '.' ? consumeDotPathTail(text, after) : after;
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

const matchDotSelector: CustomPatternMatcherFunc = (text, startOffset) => {
	if (text.charCodeAt(startOffset) !== 46 /* '.' */) return null;
	if (startOffset + 1 >= text.length) return null;
	const next = text[startOffset + 1]!;
	if (next === '.') return null;
	if (next !== '(' && next !== '"' && next !== "'") {
		const segEnd = matchStickyAt(UNICODE_SEGMENT_RE, text, startOffset + 1);
		if (segEnd === startOffset + 1) return null;
	}
	const end = consumeDotPathTail(text, startOffset);
	return end > startOffset + 1 ? ([text.slice(startOffset, end)] as RegExpExecArray) : null;
};

const matchDottedPath: CustomPatternMatcherFunc = (text, startOffset) => {
	const firstEnd = matchStickyAt(UNICODE_IDENT_START_RE, text, startOffset);
	if (firstEnd === startOffset) return null;
	const headEnd = matchStickyAt(UNICODE_SEGMENT_RE, text, startOffset);
	if (headEnd >= text.length || text.charCodeAt(headEnd) !== 46 /* '.' */) return null;
	const end = consumeDotPathTail(text, headEnd);
	return [text.slice(startOffset, end)] as RegExpExecArray;
};

export const WikiLinkValue = createToken({
	name: 'WikiLinkValue',
	label: '[[wikilink]]',
	pattern: /\[\[[^\]\r\n]+\]\]/,
});

export const AtThis = createToken({
	name: 'AtThis',
	label: 'retired @this',
	pattern: matchAtThis,
	line_breaks: true,
});

export const AtQuery = createToken({
	name: 'AtQuery',
	label: 'retired @query',
	pattern: matchAtQuery,
	line_breaks: true,
});

export const ThisReference = createToken({
	name: 'ThisReference',
	label: 'this reference',
	pattern: matchThis,
	line_breaks: true,
});

export const QueryReference = createToken({
	name: 'QueryReference',
	label: 'query reference',
	pattern: matchQuery,
	line_breaks: true,
});

const COMPACT_OFFSET_UNIT = String.raw`(?:[mM][sS]|[mM][iI][nN]|[mM][oO]|[yYqQwWdDhHmMsS])`;
const TEMPORAL_ATOM = String.raw`(?:@[a-zA-Z]+(?:[+-]\d+[a-zA-Z]*)?|\d{4}-(?:Q\d+|W\d+|\d{2}(?:-\d{2}(?:[+-]\d+${COMPACT_OFFSET_UNIT}(?![a-zA-Z0-9_])|T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?))`;

export const DateTimeLiteral = createToken({
	name: 'DateTimeLiteral',
	label: 'date/time literal',
	pattern: new RegExp(
		`(?:(?:${TEMPORAL_ATOM}|\\d{4})\\.\\.(?:${TEMPORAL_ATOM}|\\d{4})|${TEMPORAL_ATOM})(?![a-zA-Z0-9_])`,
	),
});

export const DurationLiteral = createToken({
	name: 'DurationLiteral',
	label: 'duration literal',
	pattern: /\d+(?:ms|min|mo|y|q|w|d|h|m|s)(?![a-zA-Z0-9_])/i,
});

export const NumberLiteral = createToken({
	name: 'NumberLiteral',
	label: 'number',
	pattern: /(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?(?![a-zA-Z0-9_])/,
});

export const DotSelector = createToken({
	name: 'DotSelector',
	label: '.property / .(classifier)',
	pattern: matchDotSelector,
	line_breaks: true,
});

export const DottedPath = createToken({
	name: 'DottedPath',
	label: 'dotted field path',
	pattern: matchDottedPath,
	line_breaks: true,
});

export const GraphArrow = createToken({
	name: 'GraphArrow',
	label: 'graph arrow (-> / <-)',
	pattern: /(?:->[^\s{@\]()]*|<-+(?:\*|\d*\.\.(?:\d+|\*))?(?![^\s{@\]()]))/,
});

export const CompOp = createToken({
	name: 'CompOp',
	label: 'comparison operator',
	pattern: /==|!=|>=|<=|>|</,
});

export const LParen = createToken({ name: 'LParen', label: '(', pattern: /\(/ });
export const RParen = createToken({ name: 'RParen', label: ')', pattern: /\)/ });
export const LBrace = createToken({ name: 'LBrace', label: '{', pattern: /\{/ });
export const RBrace = createToken({ name: 'RBrace', label: '}', pattern: /\}/ });
export const Comma = createToken({ name: 'Comma', label: ',', pattern: /,/ });
export const Colon = createToken({ name: 'Colon', label: ':', pattern: /:/ });

function unicodeStickyPattern(stickyRe: RegExp): CustomPatternMatcherFunc {
	return (text, startOffset) => {
		stickyRe.lastIndex = startOffset;
		const m = stickyRe.exec(text);
		return m ? ([m[0]] as RegExpExecArray) : null;
	};
}

export const And = createToken({
	name: 'And',
	label: 'and',
	pattern: unicodeStickyPattern(/and(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const Or = createToken({
	name: 'Or',
	label: 'or',
	pattern: unicodeStickyPattern(/or(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const Not = createToken({
	name: 'Not',
	label: 'not',
	pattern: unicodeStickyPattern(/not(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const IsKw = createToken({
	name: 'IsKw',
	label: 'is',
	pattern: unicodeStickyPattern(/is(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const ContainsKw = createToken({
	name: 'ContainsKw',
	label: 'contains',
	pattern: unicodeStickyPattern(/contains(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const MatchesKw = createToken({
	name: 'MatchesKw',
	label: 'matches',
	pattern: unicodeStickyPattern(/matches(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const SearchKw = createToken({
	name: 'SearchKw',
	label: 'search',
	pattern: unicodeStickyPattern(/search(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const NullKw = createToken({
	name: 'NullKw',
	label: 'null',
	pattern: unicodeStickyPattern(/null(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const BooleanLiteral = createToken({
	name: 'BooleanLiteral',
	label: 'boolean (true / false)',
	pattern: unicodeStickyPattern(/(?:true|false)(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});

const STICKY_REGEX_LITERAL_RE = /\/(?:\\.|[^/\\\r\n])+\/[a-zA-Z]*/y;

const matchContextualRegexLiteral: CustomPatternMatcherFunc = (
	text,
	startOffset,
	matchedTokens,
) => {
	if (text.charCodeAt(startOffset) !== 47 /* '/' */) return null;
	const prev = matchedTokens[matchedTokens.length - 1];
	if (
		!prev ||
		(prev.tokenType !== MatchesKw && prev.tokenType !== CompOp && prev.tokenType !== ContainsKw)
	) {
		return null;
	}
	STICKY_REGEX_LITERAL_RE.lastIndex = startOffset;
	return STICKY_REGEX_LITERAL_RE.exec(text);
};

export const RegexLiteral = createToken({
	name: 'RegexLiteral',
	label: '/regex/flags',
	pattern: matchContextualRegexLiteral,
	line_breaks: false,
});

export const Star = createToken({ name: 'Star', label: '*', pattern: /\*/ });
export const Slash = createToken({ name: 'Slash', label: '/', pattern: /\// });
export const Percent = createToken({ name: 'Percent', label: '%', pattern: /%/ });
export const Plus = createToken({ name: 'Plus', label: '+', pattern: /\+/ });
export const Minus = createToken({ name: 'Minus', label: '-', pattern: /-/ });

export const QuotedString = createToken({
	name: 'QuotedString',
	label: 'quoted string',
	pattern: /"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'/,
});

export const TagLiteral = createToken({
	name: 'TagLiteral',
	label: '#tag',
	pattern: unicodeStickyPattern(/#[\p{L}\p{N}_\-/]+/uy),
	line_breaks: false,
});

export const Identifier = createToken({
	name: 'Identifier',
	label: 'identifier',
	pattern: unicodeStickyPattern(/[\p{L}_][\p{L}\p{N}_]*(?:-+[\p{L}\p{N}_]+)*/uy),
	line_breaks: false,
});

export const ALL_TOKENS = [
	WhiteSpace,
	LiquidInlineComment,
	WikiLinkValue,
	AtThis,
	AtQuery,
	ThisReference,
	QueryReference,
	DateTimeLiteral,
	DurationLiteral,
	NumberLiteral,
	DotSelector,
	DottedPath,
	GraphArrow,
	CompOp,
	LParen,
	RParen,
	LBrace,
	RBrace,
	Comma,
	Colon,
	And,
	Or,
	Not,
	IsKw,
	ContainsKw,
	MatchesKw,
	SearchKw,
	NullKw,
	BooleanLiteral,
	RegexLiteral,
	Star,
	Slash,
	Percent,
	Plus,
	Minus,
	QuotedString,
	TagLiteral,
	Identifier,
];

export const SearchLexer = new Lexer(ALL_TOKENS, { ensureOptimizations: false });
