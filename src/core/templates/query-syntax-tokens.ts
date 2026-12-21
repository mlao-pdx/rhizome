const QUERY_PAREN_NAMES: ReadonlySet<string> = new Set([
	'LBrace',
	'RBrace',
	'LBracket',
	'RBracket',
	'LParen',
	'RParen',
	'Comma',
]);

const QUERY_KEYWORD_NAMES: ReadonlySet<string> = new Set([
	'Or',
	'And',
	'Not',
	'IsKw',
	'InKw',
	'ContainsKw',
	'OverlapsKw',
	'MatchesKw',
	'SearchKw',
	'NullKw',
	'BooleanLiteral',
]);

const QUERY_OPERATOR_NAMES: ReadonlySet<string> = new Set([
	'CompOp',
	'DotDot',
	'Colon',
	'GraphArrow',
	'Star',
	'Slash',
	'Percent',
	'Plus',
	'Minus',
]);

const QUERY_DATE_NAMES: ReadonlySet<string> = new Set([
	'DateTimeLiteral',
	'DurationLiteral',
	'NumberLiteral',
	'ThisReference',
	'QueryReference',
	'ImportReference',
	'AtThis',
	'AtQuery',
	'AtExport',
]);

export type QuerySyntaxTokenKind =
	| 'query-paren'
	| 'query-keyword'
	| 'query-operator'
	| 'query-property'
	| 'query-scope'
	| 'query-date'
	| 'query-regex'
	| 'query-string'
	| 'query-tag'
	| 'query-wikilink'
	| 'query-identifier';

export function classifyQuerySyntaxTokenKind(
	tokenName: string,
	image: string,
	prevTokenName?: string,
	nextTokenName?: string,
): QuerySyntaxTokenKind | null {
	if (QUERY_PAREN_NAMES.has(tokenName)) return 'query-paren';
	if (QUERY_KEYWORD_NAMES.has(tokenName)) return 'query-keyword';
	if (QUERY_OPERATOR_NAMES.has(tokenName)) return 'query-operator';
	if (tokenName === 'DotSelector') return 'query-property';
	if (tokenName === 'DottedPath') {
		return image.startsWith('properties.') ? 'query-property' : 'query-scope';
	}
	if (QUERY_DATE_NAMES.has(tokenName)) return 'query-date';
	if (tokenName === 'RegexLiteral') return 'query-regex';
	if (tokenName === 'QuotedString') return 'query-string';
	if (tokenName === 'TagLiteral') return 'query-tag';
	if (tokenName === 'WikiLinkValue') return 'query-wikilink';
	if (tokenName === 'Identifier') {
		if (prevTokenName === 'IsKw' || prevTokenName === 'Not') return 'query-keyword';
		if (
			nextTokenName === 'LBrace' ||
			nextTokenName === 'GraphArrow' ||
			nextTokenName === 'Colon'
		) {
			return 'query-scope';
		}
		return 'query-identifier';
	}
	return null;
}
