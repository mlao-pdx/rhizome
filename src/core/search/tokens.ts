import { createToken, Lexer, type TokenType } from 'chevrotain';
import {
	createContextualRegexMatcher,
	matchAtExport,
	matchAtQuery,
	matchAtThis,
	matchDotSelector,
	matchDottedPath,
	matchImportReference,
	matchQuery,
	matchThis,
	matchUncertainLiteral,
	matchWikiLinkValue,
	unicodeStickyPattern,
} from './token-matchers';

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

export const WikiLinkValue = createToken({
	name: 'WikiLinkValue',
	label: '[[wikilink]]',
	pattern: matchWikiLinkValue,
	line_breaks: false,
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

export const AtExport = createToken({
	name: 'AtExport',
	label: 'invalid @export',
	pattern: matchAtExport,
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

export const ImportReference = createToken({
	name: 'ImportReference',
	label: '@import reference',
	pattern: matchImportReference,
	line_breaks: false,
	start_chars_hint: ['@'],
});

export const DateTimeLiteral = createToken({
	name: 'DateTimeLiteral',
	label: 'date/time literal',
	pattern:
		/(?:@[a-zA-Z]+|\d{4}-(?:Q\d+|W\d+|\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?))(?![a-zA-Z0-9_])/,
});

export const UncertainLiteral = createToken({
	name: 'UncertainLiteral',
	label: '~uncertain~',
	pattern: matchUncertainLiteral,
	line_breaks: false,
});

export const DurationLiteral = createToken({
	name: 'DurationLiteral',
	label: 'duration literal',
	pattern: /\d+(?:ms|min|mo|y|q|w|d|h|m|s)(?![a-zA-Z0-9_])/i,
});

export const PercentLiteral = createToken({
	name: 'PercentLiteral',
	label: 'percent literal',
	pattern: /(?:0|[1-9]\d*)(?:\.(?!\.)\d+)?(?:[eE][+-]?\d+)?%(?![a-zA-Z0-9_%])/,
});

export const NumberLiteral = createToken({
	name: 'NumberLiteral',
	label: 'number',
	pattern: /(?:0|[1-9]\d*)(?:\.(?!\.)\d+)?(?:[eE][+-]?\d+)?(?![a-zA-Z0-9_])/,
});

export const DotDot = createToken({
	name: 'DotDot',
	label: '..',
	pattern: /\.\.(?!\.)/,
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

export const InvalidMatchesNullable = createToken({
	name: 'InvalidMatchesNullable',
	label: 'invalid matches?',
	pattern: unicodeStickyPattern(/\??matches\?(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});

export const CompOp = createToken({
	name: 'CompOp',
	label: 'comparison operator',
	pattern: unicodeStickyPattern(
		/(?:\?(?:==|!=|>=|<=|>|<)\??|(?:==|!=|>=|<=|>|<)\?|\?(?:in|contains|overlaps)\??(?![\p{L}\p{N}_-])|(?:in|contains|overlaps)\?(?![\p{L}\p{N}_-])|\?matches(?![\p{L}\p{N}_-])|==|!=|>=|<=|>|<)/uy,
	),
	line_breaks: false,
});

export const LParen = createToken({ name: 'LParen', label: '(', pattern: /\(/ });
export const RParen = createToken({ name: 'RParen', label: ')', pattern: /\)/ });
export const LBracket = createToken({ name: 'LBracket', label: '[', pattern: /\[/ });
export const RBracket = createToken({ name: 'RBracket', label: ']', pattern: /\]/ });
export const LBrace = createToken({ name: 'LBrace', label: '{', pattern: /\{/ });
export const RBrace = createToken({ name: 'RBrace', label: '}', pattern: /\}/ });
export const Comma = createToken({ name: 'Comma', label: ',', pattern: /,/ });
export const Colon = createToken({ name: 'Colon', label: ':', pattern: /:/ });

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
export const InKw = createToken({
	name: 'InKw',
	label: 'in',
	pattern: unicodeStickyPattern(/in(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const ContainsKw = createToken({
	name: 'ContainsKw',
	label: 'contains',
	pattern: unicodeStickyPattern(/contains(?![\p{L}\p{N}_-])/uy),
	line_breaks: false,
});
export const OverlapsKw = createToken({
	name: 'OverlapsKw',
	label: 'overlaps',
	pattern: unicodeStickyPattern(/overlaps(?![\p{L}\p{N}_-])/uy),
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

const REGEX_ALLOWED_PREV: ReadonlySet<TokenType> = new Set([
	MatchesKw,
	CompOp,
	InKw,
	ContainsKw,
	OverlapsKw,
	LBracket,
	Comma,
	InvalidMatchesNullable,
]);

export const RegexLiteral = createToken({
	name: 'RegexLiteral',
	label: '/regex/flags',
	pattern: createContextualRegexMatcher(REGEX_ALLOWED_PREV),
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
	AtExport,
	ThisReference,
	QueryReference,
	ImportReference,
	DateTimeLiteral,
	UncertainLiteral,
	DurationLiteral,
	PercentLiteral,
	NumberLiteral,
	DotDot,
	DotSelector,
	DottedPath,
	GraphArrow,
	InvalidMatchesNullable,
	CompOp,
	LParen,
	RParen,
	LBracket,
	RBracket,
	LBrace,
	RBrace,
	Comma,
	Colon,
	And,
	Or,
	Not,
	IsKw,
	InKw,
	ContainsKw,
	OverlapsKw,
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
