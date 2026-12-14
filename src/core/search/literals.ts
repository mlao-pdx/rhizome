import { compileClassifierSelector } from '../scanner/classifier-selector';

const DISALLOWED_REGEX_FLAGS: ReadonlySet<string> = new Set(['g', 'y', 'v', 'd']);
const ALLOWED_REGEX_FLAGS: ReadonlySet<string> = new Set(['i', 'm', 's', 'u']);

/** Internal prefix tagging a `.(<Classifier>)` segment inside `this` / `query` path arrays. */
export const CLASSIFIER_SEGMENT_PREFIX = '\0cls:';

export function isClassifierSegment(segment: string): boolean {
	return segment.startsWith(CLASSIFIER_SEGMENT_PREFIX);
}

export function unwrapClassifierSegment(segment: string): string {
	return segment.slice(CLASSIFIER_SEGMENT_PREFIX.length);
}

/**
 * Decodes a single- or double-quoted string token, interpreting `\"`, `\'`, `\\`, `\n`, `\r`, `\t`,
 * and stripping the backslash from any other `\x` escape.
 */
export function decodeQuotedString(raw: string): string {
	const inner = raw.slice(1, -1);
	let out = '';
	for (let i = 0; i < inner.length; i++) {
		const ch = inner[i]!;
		if (ch === '\\' && i + 1 < inner.length) {
			const next = inner[++i]!;
			switch (next) {
				case '"':
					out += '"';
					break;
				case "'":
					out += "'";
					break;
				case '\\':
					out += '\\';
					break;
				case 'n':
					out += '\n';
					break;
				case 'r':
					out += '\r';
					break;
				case 't':
					out += '\t';
					break;
				default:
					out += next;
					break;
			}
		} else {
			out += ch;
		}
	}
	return out;
}

/**
 * Decodes a `WikiLinkValue` token (`[[Target]]`, `[[Target|Alias]]`, `[[Target#Heading]]`, `[[Target#^block]]`),
 * stripping outer brackets, alias, and heading/block subpath, then trimming whitespace.
 */
export function decodeWikiLinkValue(raw: string): string {
	let inner = raw.slice(2, -2);
	const pipeIdx = inner.indexOf('|');
	if (pipeIdx !== -1) inner = inner.slice(0, pipeIdx);
	const hashIdx = inner.indexOf('#');
	if (hashIdx !== -1) inner = inner.slice(0, hashIdx);
	return inner.trim();
}

/**
 * Splits a `RegexLiteral` token (`/pattern/flags`) into its raw pattern and trailing flags string.
 */
export function decodeRegexLiteral(raw: string): { pattern: string; flags: string } {
	const lastSlash = raw.lastIndexOf('/');
	const pattern = raw.slice(1, lastSlash);
	const flags = raw.slice(lastSlash + 1);
	return { pattern, flags };
}

export type DecodedThisReference =
	| { readonly ok: true; readonly segments: readonly string[] }
	| { readonly ok: false; readonly issue: string; readonly hint: string | null };

export type DecodedQueryReference =
	| {
			readonly ok: true;
			readonly queryName: string;
			readonly segments: readonly string[];
	  }
	| { readonly ok: false; readonly issue: string; readonly hint: string | null };

const QUERY_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;

/**
 * Scans a balanced `(...)` classifier group starting at `startIdx` (`rest[startIdx] === '('`).
 * Returns `{ inner, nextPos }` or `null` if unmatched.
 */
export function scanBalancedParenSegment(
	rest: string,
	startIdx: number,
): { readonly inner: string; readonly nextPos: number } | null {
	if (rest[startIdx] !== '(') return null;
	let depth = 1;
	let i = startIdx + 1;
	while (i < rest.length && depth > 0) {
		const ch = rest[i]!;
		if (ch === '\\') {
			if (i + 1 >= rest.length) return null;
			i += 2;
			continue;
		}
		if (ch === '(') depth++;
		else if (ch === ')') depth--;
		i++;
	}
	if (depth !== 0) return null;
	return { inner: rest.slice(startIdx + 1, i - 1), nextPos: i };
}

/**
 * Shared parser for dot-separated `.segment`, `."quoted"`, `.'quoted'`, and `.(Classifier)`
 * chains after a prefix (`@this`, `@query.<name>`, `properties`, `file`, etc.).
 */
export function parseDotSegments(
	rest: string,
	fullRaw: string,
	options: {
		readonly requireNonEmpty: boolean;
		readonly bareErrorIssue: string;
		readonly bareErrorHint: string;
		readonly trailingDotHint: string;
	},
): DecodedThisReference {
	if (rest.length === 0) {
		if (options.requireNonEmpty) {
			return {
				ok: false,
				issue: options.bareErrorIssue,
				hint: options.bareErrorHint,
			};
		}
		return { ok: true, segments: [] };
	}

	if (!rest.startsWith('.')) {
		return {
			ok: false,
			issue: `Invalid reference "${fullRaw}".`,
			hint: options.bareErrorHint,
		};
	}

	const segments: string[] = [];
	let i = 0;

	while (i < rest.length) {
		if (rest[i] !== '.') {
			return {
				ok: false,
				issue: `Invalid segment syntax in "${fullRaw}".`,
				hint: null,
			};
		}
		i++; // consume '.'

		if (i >= rest.length) {
			return {
				ok: false,
				issue: `Reference "${fullRaw}" cannot end with a trailing ".".`,
				hint: options.trailingDotHint,
			};
		}

		const ch = rest[i]!;
		if (ch === '.') {
			return {
				ok: false,
				issue: `Reference "${fullRaw}" contains an empty path segment ("..").`,
				hint: 'Remove the extra "." between path segments.',
			};
		}

		if (ch === '(') {
			const group = scanBalancedParenSegment(rest, i);
			if (!group) {
				return {
					ok: false,
					issue: `Unclosed ".(" classifier selector in "${fullRaw}".`,
					hint: 'Add a matching ")" to close the classifier selector.',
				};
			}
			const compiled = compileClassifierSelector(group.inner);
			if (!compiled.ok) {
				return {
					ok: false,
					issue: compiled.message,
					hint: null,
				};
			}
			segments.push(`${CLASSIFIER_SEGMENT_PREFIX}${group.inner}`);
			i = group.nextPos;
		} else if (ch === '"' || ch === "'") {
			const quote = ch;
			let j = i + 1;
			while (j < rest.length) {
				const c = rest[j]!;
				if (c === '\\') {
					j += 2;
					continue;
				}
				if (c === quote) break;
				j++;
			}
			if (j >= rest.length || rest[j] !== quote) {
				return {
					ok: false,
					issue: `Unclosed quoted segment in "${fullRaw}".`,
					hint: null,
				};
			}
			const seg = decodeQuotedString(rest.slice(i, j + 1)).trim();
			if (seg.length === 0) {
				return {
					ok: false,
					issue: `Quoted path segment in "${fullRaw}" cannot be empty.`,
					hint: null,
				};
			}
			segments.push(seg);
			i = j + 1;
		} else {
			let j = i;
			while (j < rest.length && rest[j] !== '.') {
				j++;
			}
			const seg = rest.slice(i, j).trim();
			if (seg.length === 0) {
				return {
					ok: false,
					issue: `Reference "${fullRaw}" contains an empty path segment.`,
					hint: null,
				};
			}
			segments.push(seg);
			i = j;
		}
	}

	return { ok: true, segments };
}

/**
 * Decodes a `ThisReference` token (`this.<seg1>.<seg2>`, `this."Quoted Key"`, `this.(Classifier)`)
 * into validated path segments.
 */
export function decodeThisReference(raw: string): DecodedThisReference {
	if (!raw.startsWith('this')) {
		return {
			ok: false,
			issue: `Invalid host-note reference "${raw}".`,
			hint: 'Use "this.file.basename" or "this.properties.<key>" to reference the hosting note.',
		};
	}

	return parseDotSegments(raw.slice(4), raw, {
		requireNonEmpty: true,
		bareErrorIssue:
			'Bare "this" requires a field path (e.g. "this.file.basename") in value comparisons.',
		bareErrorHint:
			'Specify a field on the hosting note, such as "this.file.basename" or "this.properties.project", or use "links -> this" for graph traversal.',
		trailingDotHint: 'Specify a field name after "." (e.g. "this.file.basename").',
	});
}

/**
 * Decodes a `QueryReference` token (`query.<name>` or `query.<name>.<seg1>.<seg2>`).
 */
export function decodeQueryReference(raw: string): DecodedQueryReference {
	if (!raw.startsWith('query')) {
		return {
			ok: false,
			issue: `Invalid query reference "${raw}".`,
			hint: 'Use "query.<name>" for graph targets or "query.<name>.<field>" for scalar projections.',
		};
	}

	const afterPrefix = raw.slice(5);
	if (afterPrefix.length === 0 || !afterPrefix.startsWith('.')) {
		return {
			ok: false,
			issue: 'Bare "query" requires a query name (e.g. "query.sources").',
			hint: 'Specify the name of a "{% query <name> %}" block, such as "query.sources".',
		};
	}

	const afterDot = afterPrefix.slice(1);
	if (afterDot.length === 0) {
		return {
			ok: false,
			issue: `Query reference "${raw}" cannot end with a trailing ".".`,
			hint: 'Specify a query name after "query." (e.g. "query.sources").',
		};
	}

	const nextDotIdx = afterDot.indexOf('.');
	const queryName = nextDotIdx === -1 ? afterDot : afterDot.slice(0, nextDotIdx);
	if (queryName.length === 0) {
		return {
			ok: false,
			issue: `Query reference "${raw}" contains an empty path segment ("..").`,
			hint: 'Remove the extra "." after "query".',
		};
	}

	if (!QUERY_NAME_RE.test(queryName)) {
		return {
			ok: false,
			issue: `Invalid query name "${queryName}" in "${raw}". Query names must match [a-zA-Z_][a-zA-Z0-9_-]*.`,
			hint: 'Use an unquoted query identifier such as "query.sources".',
		};
	}

	if (nextDotIdx === -1) {
		return { ok: true, queryName, segments: [] };
	}

	const rest = afterDot.slice(nextDotIdx);
	const parsedSegments = parseDotSegments(rest, raw, {
		requireNonEmpty: false,
		bareErrorIssue: '',
		bareErrorHint: `Use "query.${queryName}" or "query.${queryName}.file.basename".`,
		trailingDotHint: `Specify a field name after "." (e.g. "query.${queryName}.file.basename").`,
	});
	if (!parsedSegments.ok) {
		return parsedSegments;
	}

	return {
		ok: true,
		queryName,
		segments: parsedSegments.segments,
	};
}

/**
 * Validates a regular expression pattern and flags (`i`, `m`, `s`, `u` only, no duplicates).
 */
export function validateRegexLiteral(pattern: string, flags: string): RegExp | null {
	const seen = new Set<string>();
	for (const f of flags) {
		if (DISALLOWED_REGEX_FLAGS.has(f) || !ALLOWED_REGEX_FLAGS.has(f) || seen.has(f)) {
			return null;
		}
		seen.add(f);
	}
	const effectiveFlags = seen.has('u') ? flags : `${flags}u`;
	try {
		return new RegExp(pattern, effectiveFlags);
	} catch {
		return null;
	}
}
