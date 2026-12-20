import {
	And,
	BooleanLiteral,
	BUILT_IN_SCOPES,
	Colon,
	Comma,
	CompOp,
	ContainsKw,
	DateTimeLiteral,
	DotDot,
	DotSelector,
	DottedPath,
	DurationLiteral,
	EPISTEMIC_STATE_KEYWORDS,
	GraphArrow,
	Identifier,
	InKw,
	IsKw,
	isObjectCollectionName,
	isStringCollectionName,
	isVirtualFileKey,
	LBrace,
	LBracket,
	LParen,
	MatchesKw,
	Minus,
	Not,
	NullKw,
	NumberLiteral,
	Or,
	OverlapsKw,
	parseQuery,
	Percent,
	PercentLiteral,
	Plus,
	QueryReference,
	QuotedString,
	RBrace,
	RBracket,
	RegexLiteral,
	RParen,
	SearchKw,
	SearchLexer,
	Slash,
	Star,
	TagLiteral,
	ThisReference,
	UncertainLiteral,
	WikiLinkValue,
} from '@core/search';

const BUILT_IN_SCOPE_NAMES: ReadonlySet<string> = (() => {
	const set = new Set<string>();
	for (const def of BUILT_IN_SCOPES) {
		set.add(def.canonicalName.trim().toLowerCase());
		for (const alias of def.aliases) {
			set.add(alias.trim().toLowerCase());
		}
	}
	return set;
})();

const BUILT_IN_PROP_KEYS: ReadonlySet<string> = new Set([
	'tag',
	'tags',
	'alias',
	'aliases',
	'cssclass',
	'cssclasses',
]);

const RELATIVE_DATE_ANCHOR_RE =
	/^@(?:now|today|yesterday|tomorrow|(?:last|this|next)(?:day|week|month|quarter|year))$/i;

const DURATION_TOKEN_REDACT_RE = /^(\d+)(ms|min|mo|y|q|w|d|h|m|s)$/i;

function isReservedPropertyKey(rawKey: string): boolean {
	const lower = rawKey.trim().toLowerCase();
	return isVirtualFileKey(lower) || BUILT_IN_PROP_KEYS.has(lower);
}

function redactDateTimeAtom(atom: string, redactSensitiveText: (s: string) => string): string {
	if (RELATIVE_DATE_ANCHOR_RE.test(atom)) {
		return atom;
	}
	return redactSensitiveText(atom);
}

function redactDateTimeTokenImage(
	image: string,
	redactSensitiveText: (s: string) => string,
): string {
	const rangeIdx = image.indexOf('..');
	if (rangeIdx !== -1) {
		const left = image.slice(0, rangeIdx);
		const right = image.slice(rangeIdx + 2);
		return `${redactDateTimeAtom(left, redactSensitiveText)}..${redactDateTimeAtom(right, redactSensitiveText)}`;
	}
	return redactDateTimeAtom(image, redactSensitiveText);
}

function redactQuotedTokenImage(image: string, redactSensitiveText: (s: string) => string): string {
	if (image.length < 2) {
		return redactSensitiveText(image);
	}
	const quote = image[0]!;
	const inner = image.slice(1, -1);
	let redactedInner = '';
	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i]!;
		if (ch === '\\' && i + 1 < inner.length) {
			const next = inner[i + 1]!;
			if (next === 'n' || next === 'r' || next === 't' || next === '\\' || next === quote) {
				redactedInner += `\\${next}`;
				i++;
				continue;
			}
		}
		redactedInner += redactSensitiveText(ch);
	}
	return `${quote}${redactedInner}${quote}`;
}

function redactRegexTokenImage(image: string, redactSensitiveText: (s: string) => string): string {
	const lastSlash = image.lastIndexOf('/');
	if (!image.startsWith('/') || lastSlash <= 0) {
		return redactSensitiveText(image);
	}
	const pattern = image.slice(1, lastSlash);
	const flags = image.slice(lastSlash + 1);
	let redactedPattern = '';
	for (let i = 0; i < pattern.length; i++) {
		const ch = pattern[i]!;
		if (ch === '\\' && i + 1 < pattern.length) {
			const next = pattern[i + 1]!;
			if ('dDsSwWbBfnrtv0/.+*?^$()[]{}|\\'.includes(next)) {
				redactedPattern += `\\${next}`;
				i++;
				continue;
			}
		}
		redactedPattern += redactSensitiveText(ch);
	}
	return `/${redactedPattern}/${flags}`;
}

function redactDocumentFieldTail(tail: string, redactSensitiveText: (s: string) => string): string {
	const lower = tail.toLowerCase();
	if (isVirtualFileKey(lower) || isStringCollectionName(lower) || isObjectCollectionName(lower)) {
		return tail;
	}
	if (lower === 'locations') {
		return tail;
	}
	if (lower.startsWith('locations.')) {
		const locSub = lower.slice(10);
		if (locSub === 'tags' || locSub === 'aliases' || locSub === 'properties') {
			return tail;
		}
	}
	if (lower.startsWith('properties.')) {
		return `${tail.slice(0, 11)}${redactSensitiveText(tail.slice(11))}`;
	}
	const dotIdx = tail.indexOf('.');
	if (dotIdx !== -1) {
		const head = tail.slice(0, dotIdx).toLowerCase();
		if (isObjectCollectionName(head)) {
			return tail;
		}
	}
	return redactSensitiveText(tail);
}

export function redactQuerySyntaxWith(
	query: string,
	redactSensitiveText: (s: string) => string,
): string {
	if (query.length === 0) {
		return '';
	}
	const parsed = parseQuery(query);
	if (parsed.ast === null) {
		return redactSensitiveText(query);
	}
	const lexResult = SearchLexer.tokenize(query);
	const tokens = lexResult.tokens;
	if (tokens.length === 0) {
		return redactSensitiveText(query);
	}

	let out = '';
	let cursor = 0;

	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i]!;
		const start = tok.startOffset;
		const end = start + tok.image.length;

		if (start > cursor) {
			out += redactSensitiveText(query.slice(cursor, start));
		}

		const nextTok = i + 1 < tokens.length ? tokens[i + 1] : undefined;
		const type = tok.tokenType;

		if (
			type === LParen ||
			type === RParen ||
			type === LBracket ||
			type === RBracket ||
			type === LBrace ||
			type === RBrace ||
			type === Comma ||
			type === Colon ||
			type === DotDot ||
			type === CompOp ||
			type === GraphArrow ||
			type === Star ||
			type === Slash ||
			type === Percent ||
			type === Plus ||
			type === Minus ||
			type === Or ||
			type === And ||
			type === Not ||
			type === IsKw ||
			type === InKw ||
			type === ContainsKw ||
			type === OverlapsKw ||
			type === MatchesKw ||
			type === SearchKw ||
			type === NullKw ||
			type === BooleanLiteral
		) {
			out += tok.image;
		} else if (type === DateTimeLiteral) {
			out += redactDateTimeTokenImage(tok.image, redactSensitiveText);
		} else if (type === DurationLiteral) {
			const dm = DURATION_TOKEN_REDACT_RE.exec(tok.image);
			out += dm ? `${'9'.repeat(dm[1]!.length)}${dm[2]!}` : redactSensitiveText(tok.image);
		} else if (type === PercentLiteral) {
			out += `${redactSensitiveText(tok.image.slice(0, -1))}%`;
		} else if (type === UncertainLiteral) {
			out += `~${redactSensitiveText(tok.image.slice(1, -1))}~`;
		} else if (type === NumberLiteral) {
			out += redactSensitiveText(tok.image);
		} else if (type === DotSelector) {
			out += `.${redactSensitiveText(tok.image.slice(1))}`;
		} else if (type === DottedPath) {
			const lower = tok.image.toLowerCase();
			if (isVirtualFileKey(lower)) {
				out += tok.image;
			} else if (tok.image.startsWith('properties.')) {
				out += `properties.${redactSensitiveText(tok.image.slice(11))}`;
			} else {
				const dotIdx = tok.image.indexOf('.');
				const head = tok.image.slice(0, dotIdx);
				if (isObjectCollectionName(head)) {
					out += tok.image;
				} else {
					out += redactSensitiveText(tok.image);
				}
			}
		} else if (type === ThisReference) {
			if (tok.image === 'this') {
				out += 'this';
			} else if (tok.image.startsWith('this.')) {
				out += `this.${redactDocumentFieldTail(tok.image.slice(5), redactSensitiveText)}`;
			} else {
				out += redactSensitiveText(tok.image);
			}
		} else if (type === QueryReference) {
			if (tok.image === 'query') {
				out += 'query';
			} else if (tok.image.startsWith('query.')) {
				const rest = tok.image.slice(6);
				const dotIdx = rest.indexOf('.');
				if (dotIdx === -1) {
					out += `query.${redactSensitiveText(rest)}`;
				} else {
					const qName = rest.slice(0, dotIdx);
					const tail = rest.slice(dotIdx + 1);
					out += `query.${redactSensitiveText(qName)}.${redactDocumentFieldTail(tail, redactSensitiveText)}`;
				}
			} else {
				out += redactSensitiveText(tok.image);
			}
		} else if (type === QuotedString) {
			out += redactQuotedTokenImage(tok.image, redactSensitiveText);
		} else if (type === RegexLiteral) {
			out += redactRegexTokenImage(tok.image, redactSensitiveText);
		} else if (type === WikiLinkValue) {
			out += `[[${redactSensitiveText(tok.image.slice(2, -2))}]]`;
		} else if (type === TagLiteral) {
			out += `#${redactSensitiveText(tok.image.slice(1))}`;
		} else if (type === Identifier) {
			const lower = tok.image.trim().toLowerCase();
			if (
				isStringCollectionName(lower) ||
				isObjectCollectionName(lower) ||
				(EPISTEMIC_STATE_KEYWORDS as ReadonlySet<string>).has(lower) ||
				(nextTok?.tokenType === Colon && (lower === 'near' || lower === 'fuzzy')) ||
				BUILT_IN_SCOPE_NAMES.has(lower) ||
				isReservedPropertyKey(lower)
			) {
				out += tok.image;
			} else {
				out += redactSensitiveText(tok.image);
			}
		} else {
			out += redactSensitiveText(tok.image);
		}

		cursor = end;
	}

	if (cursor < query.length) {
		out += redactSensitiveText(query.slice(cursor));
	}

	return out;
}
