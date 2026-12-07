import {
	FORBIDDEN_KEYS,
	LIQUID_INLINE_COMMENT_PATTERN,
	scanLiquidBlockCommentEnd,
	scanLiquidRawBlockEnd,
	type SourceSpan,
} from '@core/search';
import {
	evalToken,
	type Context,
	type Liquid,
	Tag,
	type TagToken,
	type Template,
	type TopLevelToken,
	toPromise,
	TypeGuards,
	type ValueToken,
} from 'liquidjs';
import { DEFAULT_QUERY_CUTOFF } from './query-cutoff';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	parseArgListFromString,
} from './rhizome-arg-parser';
import { assertWritableUserIdentifier } from './rhizome-context-scope';
import { scanRhizomeScriptQuerySpansInRange } from './rhizome-tag';
import { TaggedTemplateDiagnosticError } from './target-tag';
import { readTemplateTargetState } from './template-target-state';
import { installTemporalTokenizerExtensions, unwrapLiquidValue } from './temporal-drop';
import type { ExtractedQueryBlock, TemplateDiagnostic, TemplateLazyQueryOptions } from './types';

/**
 * Valid `<name>` identifier pattern for `{% query <name> [, cutoff: <Expr>] %}`.
 */
export const VALID_QUERY_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;

const CUTOFF_DIGITS_RE = /^\d+$/;
const ALLOWED_QUERY_NAMED_KEYS: ReadonlySet<string> = new Set(['cutoff']);

/**
 * Computes a 1-based `SourceSpan` from 0-based `[startOffset, endOffset)` character offsets in `source`.
 */
export function offsetRangeToSourceSpan(
	source: string,
	startOffset: number,
	endOffset: number,
): SourceSpan {
	const clampedStart = Math.max(0, Math.min(source.length, startOffset));
	const clampedEnd = Math.max(clampedStart, Math.min(source.length, endOffset));

	let line = 1;
	let lastLineStart = 0;
	for (let i = 0; i < clampedStart; i++) {
		const ch = source.charCodeAt(i);
		if (ch === 13) {
			// \r or \r\n
			if (i + 1 < clampedStart && source.charCodeAt(i + 1) === 10) {
				i++;
			}
			line++;
			lastLineStart = i + 1;
		} else if (ch === 10) {
			// \n
			line++;
			lastLineStart = i + 1;
		}
	}

	const startColumn = clampedStart - lastLineStart + 1;
	return Object.freeze({
		startOffset: clampedStart,
		endOffset: clampedEnd,
		startLine: line,
		startColumn,
	});
}

/**
 * Parses and validates `<name> [, cutoff: <Expr>]` for a `{% query ... %}` opening tag.
 */
export function parseQueryTagArgs(
	rawArgs: string,
	headerSpan: SourceSpan,
	file: string | null = null,
):
	| {
			readonly ok: true;
			readonly name: string;
			readonly cutoff: number;
			readonly explicitCutoff: boolean;
			readonly cutoffExpr: ValueToken | null;
	  }
	| { readonly ok: false; readonly diagnostic: TemplateDiagnostic } {
	const fail = (
		issue: string,
		hint: string,
	): { readonly ok: false; readonly diagnostic: TemplateDiagnostic } => ({
		ok: false,
		diagnostic: Object.freeze({
			code: 'INVALID_QUERY_TAG_ARGS',
			severity: 'error',
			issue,
			hint,
			span: headerSpan,
			file,
		}),
	});

	const trimmed = rawArgs.trim();
	if (trimmed.length === 0) {
		return fail(
			"Missing query variable name in '{% query %}' tag.",
			"Provide a variable name after 'query', e.g., '{% query tasks %}' or '{% query tasks, cutoff: 500 %}'.",
		);
	}

	if (/\bexplain\b/.test(trimmed)) {
		return fail(
			`The inline 'explain' option in '{% query ${trimmed} %}' is not supported.`,
			"Remove 'explain' and change the codeblock fence from '```rhizome' to '```rhizome-sample' to inspect query and template explain plans.",
		);
	}

	installTemporalTokenizerExtensions();
	let parsed;
	try {
		parsed = parseArgListFromString(trimmed, file ?? undefined);
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		const missingCommaMatch = /^([a-zA-Z_][a-zA-Z0-9_-]*)\s+cutoff\s*[:=]/i.exec(trimmed);
		if (missingCommaMatch) {
			const qName = missingCommaMatch[1]!;
			return fail(
				`Missing ',' before 'cutoff:' in '{% query ${trimmed} %}' tag.`,
				`Separate arguments with a comma: '{% query ${qName}, cutoff: 500 %}'.`,
			);
		}
		return fail(
			msg.endsWith('.') ? msg : `${msg}.`,
			"Use '{% query <name> %}' or '{% query <name>, cutoff: <Expr> %}'.",
		);
	}

	try {
		assertNoDirectionModifiers(parsed, "'{% query %}' tag", (m) => new Error(m));
		assertNoAsClauses(parsed, "'{% query %}' tag", (m) => new Error(m));
		assertAllowedNamedKeys(
			parsed,
			ALLOWED_QUERY_NAMED_KEYS,
			"'{% query %}' tag",
			(m) => new Error(m),
		);
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		return fail(
			msg.endsWith('.') ? msg : `${msg}.`,
			"Supported syntax is '{% query <name> [, cutoff: <Expr>] %}'; put query filters inside the tag body before '{% endquery %}'.",
		);
	}

	if (parsed.positional.length === 0) {
		return fail(
			`Missing query variable name in '{% query ${trimmed} %}' tag.`,
			"Place a query variable name before 'cutoff:', e.g., '{% query tasks, cutoff: 500 %}'.",
		);
	}
	if (parsed.positional.length > 1) {
		return fail(
			`Unexpected extra positional argument '${parsed.positional[1]!.rawExpr}' in '{% query ${trimmed} %}' tag.`,
			"Specify a single query name (and optional ', cutoff: <Expr>'), e.g., '{% query tasks, cutoff: 500 %}'.",
		);
	}

	const nameArg = parsed.positional[0]!;
	const rawName = nameArg.rawExpr;
	if (
		!TypeGuards.isPropertyAccessToken(nameArg.expr) ||
		nameArg.expr.variable !== undefined ||
		nameArg.expr.props.length !== 1
	) {
		return fail(
			`Invalid query variable name '${rawName}'.`,
			"Query variable names must be bare identifiers starting with a letter or '_', e.g., '{% query tasks %}'.",
		);
	}

	if (rawName === 'this' || rawName === '@this') {
		return fail(
			`Reserved host reference '${rawName}' cannot be used as a query variable name.`,
			"Choose a different variable name (for example '{% query current %}'); '@this' is reserved for the hosting note.",
		);
	}
	if (rawName === 'cutoff') {
		return fail(
			"Reserved keyword 'cutoff' cannot be used as a query variable name.",
			"Place a variable name before ', cutoff:', e.g., '{% query tasks, cutoff: 500 %}'.",
		);
	}

	try {
		assertWritableUserIdentifier(rawName, "'{% query %}' tag");
	} catch (err: unknown) {
		const msg = err instanceof Error ? err.message : String(err);
		return fail(
			msg.endsWith('.') ? msg : `${msg}.`,
			"Query variable names must start with a letter or '_' (never '@') and contain only letters, digits, '_', or '-'.",
		);
	}

	if (FORBIDDEN_KEYS.has(rawName) || !VALID_QUERY_NAME_RE.test(rawName)) {
		return fail(
			`Invalid query variable name '${rawName}'.`,
			"Query variable names must start with a letter or '_' and contain only letters, digits, '_', or '-'.",
		);
	}

	let cutoff = DEFAULT_QUERY_CUTOFF;
	let explicitCutoff = false;
	let cutoffExpr: ValueToken | null = null;

	const cutoffNamed = parsed.named.find((n) => n.key === 'cutoff');
	if (cutoffNamed) {
		explicitCutoff = true;
		const expr = cutoffNamed.expr;
		if (TypeGuards.isNumberToken(expr)) {
			const rawVal = expr.getText().trim();
			if (!CUTOFF_DIGITS_RE.test(rawVal)) {
				return fail(
					`Invalid cutoff value '${rawVal}' in '{% query ${trimmed} %}' tag.`,
					`'cutoff:' requires a non-negative integer (0 for unlimited), e.g., '{% query ${rawName}, cutoff: 500 %}'.`,
				);
			}
			const parsedCutoff = Number(rawVal);
			if (!Number.isSafeInteger(parsedCutoff)) {
				return fail(
					`Cutoff value '${rawVal}' exceeds the maximum safe integer (${String(Number.MAX_SAFE_INTEGER)}) in '{% query ${trimmed} %}' tag.`,
					`Choose a cutoff between 0 and ${String(Number.MAX_SAFE_INTEGER)} (use 'cutoff: 0' for no limit).`,
				);
			}
			cutoff = parsedCutoff;
		} else if (TypeGuards.isQuotedToken(expr) || TypeGuards.isLiteralToken(expr)) {
			return fail(
				`Invalid cutoff value '${expr.getText()}' in '{% query ${trimmed} %}' tag.`,
				`'cutoff:' requires an unquoted non-negative integer or numeric expression, e.g., '{% query ${rawName}, cutoff: 500 %}'.`,
			);
		} else {
			cutoffExpr = expr;
		}
	}

	return { ok: true, name: rawName, cutoff, explicitCutoff, cutoffExpr };
}

/**
 * Evaluates a dynamic `cutoff: <Expr>` token at Pass 2 into a validated non-negative safe integer.
 */
export async function resolveDynamicQueryCutoff(
	expr: ValueToken,
	ctx: Context,
	queryName: string,
	headerSpan: SourceSpan,
	file: string | null,
): Promise<number> {
	const raw = unwrapLiquidValue(await toPromise(evalToken(expr, ctx)));
	if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
		throw new TaggedTemplateDiagnosticError(
			Object.freeze({
				code: 'INVALID_QUERY_TAG_ARGS',
				severity: 'error',
				issue: `Dynamic 'cutoff:' expression '${expr.getText()}' in '{% query ${queryName} %}' evaluated to '${String(raw)}'; expected a non-negative integer.`,
				hint: "Ensure 'cutoff:' evaluates to a non-negative integer (0 for unlimited).",
				span: headerSpan,
				file,
			}),
		);
	}
	return raw;
}

/**
 * Generic two-phase lookahead checking whether a `comment` tag at `fromIndex - 1` has a
 * matching `endcomment` followed by an `endquery` before the next `query`.
 */
function hasMatchingCommentBeforeEndQuery<T>(
	items: readonly T[],
	fromIndex: number,
	getTagName: (item: T) => string | null,
): boolean {
	let depth = 1;
	let endCommentIdx = -1;
	for (let i = fromIndex; i < items.length; i++) {
		const name = getTagName(items[i]!);
		if (name === 'comment') {
			depth++;
		} else if (name === 'endcomment') {
			depth--;
			if (depth === 0) {
				endCommentIdx = i;
				break;
			}
		}
	}
	if (endCommentIdx === -1) {
		return false;
	}
	for (let j = endCommentIdx + 1; j < items.length; j++) {
		const name = getTagName(items[j]!);
		if (name === 'endquery') {
			return true;
		}
		if (name === 'query') {
			return false;
		}
	}
	return false;
}

/**
 * Checks whether a `{% comment %}` token at the current front of `remainTokens` has a matching
 * `{% endcomment %}` that is still followed by a closing `{% endquery %}` before the next
 * `{% query %}` block.
 */
function hasMatchingEndComment(remainTokens: readonly TopLevelToken[]): boolean {
	return hasMatchingCommentBeforeEndQuery(remainTokens, 0, (tok) =>
		TypeGuards.isTagToken(tok) ? tok.name : null,
	);
}

/**
 * Raw character offsets and argument strings for a `{% query %} ... {% endquery %}` region
 * discovered by `scanQueryBlockSpans`.
 */
export interface ScannedQueryBlockSpan {
	readonly headerStart: number;
	readonly headerEnd: number;
	readonly rawArgs: string;
	readonly bodyStart: number;
	readonly bodyEnd: number;
	readonly closeStart: number | null;
	readonly closeEnd: number | null;
}

const RAW_OPEN_TAG_RE = /^\{%-?\s*raw(?:\s+[\s\S]*?-?%\}|-?%\})$/;
const QUERY_OPEN_TAG_RE = /^\{%-?\s*query(?:\s+([\s\S]*?)-?%\}|-?%\})$/;
const ENDQUERY_TAG_RE = /^\{%-?\s*endquery(?:\s+[\s\S]*?-?%\}|-?%\})$/;
const COMMENT_OPEN_TAG_RE = /^\{%-?\s*comment(?:\s+[\s\S]*?-?%\}|-?%\})$/;
const ENDCOMMENT_TAG_RE = /^\{%-?\s*endcomment(?:\s+[\s\S]*?-?%\}|-?%\})$/;

const RHIZOME_SCRIPT_TAG_RE = /^\{%-?\s*rhizome(?:\s+([\s\S]*?)-?%\}|-?%\})$/;

const UNIFIED_OUTER_SCAN_RE = new RegExp(
	[
		LIQUID_INLINE_COMMENT_PATTERN.source,
		RHIZOME_SCRIPT_TAG_RE.source.slice(1, -1),
		/\{%-?\s*(?:raw|query|endquery|comment|endcomment)(?:\s+[\s\S]*?-?%\}|-?%\})/.source,
	].join('|'),
	'g',
);

const UNIFIED_INNER_TAG_RE =
	/\{%-?\s*(?:query|endquery|comment|endcomment)(?:\s+[\s\S]*?-?%\}|-?%\})/g;

interface InnerControlTag {
	readonly kind: 'query' | 'endquery' | 'comment' | 'endcomment';
	readonly start: number;
	readonly end: number;
}

function collectInnerControlTags(source: string): InnerControlTag[] {
	const tags: InnerControlTag[] = [];
	UNIFIED_INNER_TAG_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = UNIFIED_INNER_TAG_RE.exec(source)) !== null) {
		const text = m[0];
		const start = m.index;
		const end = start + text.length;
		if (QUERY_OPEN_TAG_RE.test(text)) {
			tags.push({ kind: 'query', start, end });
		} else if (ENDQUERY_TAG_RE.test(text)) {
			tags.push({ kind: 'endquery', start, end });
		} else if (COMMENT_OPEN_TAG_RE.test(text)) {
			tags.push({ kind: 'comment', start, end });
		} else if (ENDCOMMENT_TAG_RE.test(text)) {
			tags.push({ kind: 'endcomment', start, end });
		}
	}
	return tags;
}

function hasClosingCommentAndEndQuery(
	tags: readonly InnerControlTag[],
	fromIndex: number,
): boolean {
	return hasMatchingCommentBeforeEndQuery(tags, fromIndex, (tag) => tag.kind);
}

/**
 * Scans `source` in linear time for `{% query ... %} ... {% endquery %}` regions (and nested
 * `query ... endquery` blocks inside `{% rhizome %}`) outside outer `{% raw %}` and `{% comment %}` blocks.
 */
export function scanQueryBlockSpans(source: string): readonly ScannedQueryBlockSpan[] {
	const innerTags = collectInnerControlTags(source);
	const spans: ScannedQueryBlockSpan[] = [];

	UNIFIED_OUTER_SCAN_RE.lastIndex = 0;
	let outerMatch: RegExpExecArray | null;
	while ((outerMatch = UNIFIED_OUTER_SCAN_RE.exec(source)) !== null) {
		const matchedText = outerMatch[0];
		const rhMatch = RHIZOME_SCRIPT_TAG_RE.exec(matchedText);
		if (rhMatch) {
			const tagStart = outerMatch.index;
			const closeLen = matchedText.endsWith('-%}') ? 3 : 2;
			const openPrefixMatch = /^\{%-?\s*rhizome\b/.exec(matchedText);
			if (openPrefixMatch) {
				const bodyStart = tagStart + openPrefixMatch[0].length;
				const bodyEnd = tagStart + matchedText.length - closeLen;
				spans.push(...scanRhizomeScriptQuerySpansInRange(source, bodyStart, bodyEnd));
			}
			continue;
		}
		if (RAW_OPEN_TAG_RE.test(matchedText)) {
			const rawEnd = scanLiquidRawBlockEnd(source, outerMatch.index);
			if (rawEnd !== null) {
				UNIFIED_OUTER_SCAN_RE.lastIndex = rawEnd;
			}
			continue;
		}
		if (COMMENT_OPEN_TAG_RE.test(matchedText)) {
			const closeEnd = scanLiquidBlockCommentEnd(source, outerMatch.index);
			if (closeEnd !== null) {
				UNIFIED_OUTER_SCAN_RE.lastIndex = closeEnd;
			}
			continue;
		}
		const qMatch = QUERY_OPEN_TAG_RE.exec(matchedText);
		if (!qMatch) {
			continue;
		}

		const headerStart = outerMatch.index;
		const headerEnd = headerStart + matchedText.length;
		const rawArgs = qMatch[1] ?? '';

		let startTagIdx = 0;
		while (startTagIdx < innerTags.length && innerTags[startTagIdx]!.start < headerEnd) {
			startTagIdx++;
		}

		let commentDepth = 0;
		let closeTag: InnerControlTag | null = null;
		for (let i = startTagIdx; i < innerTags.length; i++) {
			const tag = innerTags[i]!;
			if (tag.kind === 'comment') {
				if (commentDepth > 0 || hasClosingCommentAndEndQuery(innerTags, i + 1)) {
					commentDepth++;
				}
			} else if (tag.kind === 'endcomment') {
				if (commentDepth > 0) {
					commentDepth--;
				}
			} else if (commentDepth === 0 && tag.kind === 'endquery') {
				closeTag = tag;
				break;
			}
		}

		if (closeTag) {
			spans.push(
				Object.freeze({
					headerStart,
					headerEnd,
					rawArgs,
					bodyStart: headerEnd,
					bodyEnd: closeTag.start,
					closeStart: closeTag.start,
					closeEnd: closeTag.end,
				}),
			);
			UNIFIED_OUTER_SCAN_RE.lastIndex = closeTag.end;
		} else {
			spans.push(
				Object.freeze({
					headerStart,
					headerEnd,
					rawArgs,
					bodyStart: headerEnd,
					bodyEnd: source.length,
					closeStart: null,
					closeEnd: null,
				}),
			);
			break;
		}
	}

	return Object.freeze(spans);
}

/**
 * Source location and optional vault-relative file path where a query variable name was first defined.
 */
export interface SeenQueryDefinition {
	readonly span: SourceSpan;
	readonly file: string | null;
}

const QUERY_REF_IN_TEXT_RE = /@query\.([a-zA-Z_][a-zA-Z0-9_-]*)/g;

/**
 * Parsed external partial or layout AST retained during Pass 1 for synchronous explain analysis.
 */
export interface VisitedTemplateFileEntry {
	readonly templates: Template[];
	readonly resolvedFile: string;
}

/**
 * Mutable parse/render state shared across `{% query %}` tags within a single
 * `renderRhizomeTemplate` or `analyzeRhizomeCodeBlock` invocation.
 */
export interface QueryTagEnvironment {
	readonly seenNames: Map<string, SeenQueryDefinition>;
	readonly fileSources: Map<string, string>;
	readonly visitedFiles: Map<string, VisitedTemplateFileEntry>;
	readonly queries: ExtractedQueryBlock[];
	readonly dynamicCutoffExprs: Map<string, ValueToken>;
	readonly diagnostics: TemplateDiagnostic[];
	readonly uncutQueryPaths: Map<string, readonly string[]>;
	readonly lazyCutoffCallouts: string[];
	lazyQueryNames: ReadonlySet<string> | null;
	runLazyQuery:
		| ((
				name: string,
				queryText: string,
				lazyOptions: TemplateLazyQueryOptions,
		  ) => Promise<{
				readonly matched: boolean;
				readonly rawRows: unknown[];
				readonly effectiveRows: unknown[];
				readonly calloutMarkdown: string;
		  }>)
		| null;
	pass1Complete: boolean;
	payload: Readonly<Record<string, unknown[]>>;
}

/**
 * Creates a fresh `QueryTagEnvironment` for one template parse/render cycle.
 */
export function createQueryTagEnvironment(): QueryTagEnvironment {
	return {
		seenNames: new Map<string, SeenQueryDefinition>(),
		fileSources: new Map<string, string>(),
		visitedFiles: new Map<string, VisitedTemplateFileEntry>(),
		queries: [],
		dynamicCutoffExprs: new Map<string, ValueToken>(),
		diagnostics: [],
		uncutQueryPaths: new Map<string, readonly string[]>(),
		lazyCutoffCallouts: [],
		lazyQueryNames: null,
		runLazyQuery: null,
		pass1Complete: false,
		payload: Object.freeze({}),
	};
}

/**
 * Replaces the interior characters of `{% query ... %} ... {% endquery %}` blocks with spaces
 * (preserving `\r` and `\n` so character offsets and line/column coordinates remain 1-to-1) before
 * LiquidJS tokenizes the outer template.
 */
export function maskQueryBlockBodies(source: string): string {
	const spans = scanQueryBlockSpans(source);
	if (spans.length === 0) {
		return source;
	}
	const chars = source.split('');
	for (const span of spans) {
		for (let i = span.bodyStart; i < span.bodyEnd; i++) {
			const c = chars[i];
			if (c !== '\n' && c !== '\r') {
				chars[i] = ' ';
			}
		}
	}
	return chars.join('');
}

/**
 * Builds the error diagnostic for a `{% query %}` header whose `{% endquery %}` is missing.
 */
export function unclosedQueryDiagnostic(
	headerText: string,
	headerSpan: SourceSpan,
	file: string | null = null,
): TemplateDiagnostic {
	return Object.freeze({
		code: 'TEMPLATE_SYNTAX_ERROR',
		severity: 'error',
		issue: `Unclosed '${headerText}' block; missing '{% endquery %}'.`,
		hint: "Close the query block with '{% endquery %}'.",
		span: headerSpan,
		file,
	});
}

/**
 * Per-parse environment and root source bound to the `{% query %}` and `{% heading %}` tags.
 * Tags read the binding through a provider so a single `Liquid` instance can be reused across
 * parses while each tag instance keeps the environment that was active when it was constructed.
 */
export interface QueryTagBinding {
	readonly env: QueryTagEnvironment;
	readonly originalSource: string | undefined;
}

/**
 * Registers the `{% query <name> [cutoff: <int>] %} ... {% endquery %}` block tag and disables
 * the deprecated `{% include %}` tag on `liquid`. The binding provider is invoked once per
 * tag construction, allowing `liquid` to be reused across parse cycles.
 */
export function registerQueryTag(liquid: Liquid, getBinding: () => QueryTagBinding): void {
	class QueryBlockTag extends Tag {
		private readonly env: QueryTagEnvironment;
		public readonly queryName: string | null;
		public readonly queryText: string;
		public readonly cutoffExpr: ValueToken | null;
		private readonly headerSpan: SourceSpan;
		private readonly externalFile: string | null;

		public constructor(
			tagToken: TagToken,
			remainTokens: TopLevelToken[],
			liquidInstance: Liquid,
		) {
			super(tagToken, remainTokens, liquidInstance);

			const { env, originalSource } = getBinding();
			this.env = env;

			if (env.pass1Complete) {
				throw new Error(
					"'{% query %}' blocks cannot be parsed dynamically during render Pass 2; use static quoted filenames in '{% render %}' and '{% layout %}'.",
				);
			}

			const externalFile =
				typeof tagToken.file === 'string' && tagToken.file.trim().length > 0
					? tagToken.file.trim()
					: null;
			const source =
				(externalFile !== null ? env.fileSources.get(externalFile) : originalSource) ??
				tagToken.input;
			const headerSpan = offsetRangeToSourceSpan(source, tagToken.begin, tagToken.end);
			this.headerSpan = headerSpan;
			this.externalFile = externalFile;
			this.cutoffExpr = null;
			const parsedArgs = parseQueryTagArgs(tagToken.args, headerSpan, externalFile);

			let endTagToken: TagToken | null = null;
			let commentDepth = 0;

			while (remainTokens.length > 0) {
				const tok = remainTokens.shift()!;
				if (TypeGuards.isTagToken(tok)) {
					if (tok.name === 'comment') {
						if (commentDepth > 0 || hasMatchingEndComment(remainTokens)) {
							commentDepth++;
						}
						continue;
					}
					if (tok.name === 'endcomment') {
						if (commentDepth > 0) {
							commentDepth--;
						}
						continue;
					}
					if (commentDepth === 0 && tok.name === 'endquery') {
						endTagToken = tok;
						break;
					}
				}
			}

			if (!endTagToken) {
				this.queryName = null;
				this.queryText = '';
				env.diagnostics.push(
					unclosedQueryDiagnostic(tagToken.getText(), headerSpan, externalFile),
				);
				return;
			}

			if (endTagToken.args.trim().length > 0) {
				const endSpan = offsetRangeToSourceSpan(source, endTagToken.begin, endTagToken.end);
				env.diagnostics.push(
					Object.freeze({
						code: 'INVALID_QUERY_TAG_ARGS',
						severity: 'error',
						issue: `Unexpected arguments '${endTagToken.args.trim()}' in '{% endquery %}' tag.`,
						hint: "Use '{% endquery %}' with no arguments.",
						span: endSpan,
						file: externalFile,
					}),
				);
			}

			const rawQuery = source.slice(tagToken.end, endTagToken.begin);
			const bodySpan = offsetRangeToSourceSpan(source, tagToken.end, endTagToken.begin);
			const fullSpan = offsetRangeToSourceSpan(source, tagToken.begin, endTagToken.end);

			if (!parsedArgs.ok) {
				this.queryName = null;
				this.queryText = rawQuery;
				env.diagnostics.push(parsedArgs.diagnostic);
				return;
			}

			const { name, cutoff, explicitCutoff, cutoffExpr } = parsedArgs;
			this.queryName = name;
			this.queryText = rawQuery;
			this.cutoffExpr = cutoffExpr;
			if (cutoffExpr !== null) {
				env.dynamicCutoffExprs.set(name, cutoffExpr);
			}

			const previousDef = env.seenNames.get(name);
			if (previousDef) {
				const prevFileNote =
					previousDef.file !== null
						? `in '${previousDef.file}', `
						: externalFile !== null
							? 'in the root codeblock, '
							: '';
				env.diagnostics.push(
					Object.freeze({
						code: 'DUPLICATE_QUERY_NAME',
						severity: 'error',
						issue: `Duplicate query variable name '${name}' (already defined ${prevFileNote}on line ${previousDef.span.startLine}, column ${previousDef.span.startColumn}).`,
						hint: `Rename one of the '{% query ${name} %}' blocks so every query in the codeblock and its partials/layouts binds a unique variable name.`,
						span: headerSpan,
						file: externalFile,
					}),
				);
				return;
			}

			env.seenNames.set(name, Object.freeze({ span: headerSpan, file: externalFile }));
			env.queries.push(
				Object.freeze({
					name,
					query: rawQuery,
					cutoff,
					explicitCutoff,
					headerSpan,
					bodySpan,
					fullSpan,
					file: externalFile,
				}),
			);
		}

		public async render(ctx: Context): Promise<void> {
			const env = this.env;
			if (this.queryName === null) {
				return;
			}

			if (env.lazyQueryNames?.has(this.queryName) && env.runLazyQuery) {
				const state = readTemplateTargetState(ctx);
				const priorQueryPaths: Record<string, readonly string[]> = {};
				for (const [k, v] of env.uncutQueryPaths) {
					if (k !== this.queryName) {
						priorQueryPaths[k] = v;
					}
				}
				QUERY_REF_IN_TEXT_RE.lastIndex = 0;
				let refMatch: RegExpExecArray | null;
				while ((refMatch = QUERY_REF_IN_TEXT_RE.exec(this.queryText)) !== null) {
					const refName = refMatch[1];
					if (
						refName &&
						refName !== this.queryName &&
						env.seenNames.has(refName) &&
						!(refName in priorQueryPaths)
					) {
						priorQueryPaths[refName] = Object.freeze([]);
					}
				}
				const dynamicCutoffOverride =
					this.cutoffExpr !== null
						? await resolveDynamicQueryCutoff(
								this.cutoffExpr,
								ctx,
								this.queryName,
								this.headerSpan,
								this.externalFile,
							)
						: undefined;
				const lazyOptions: TemplateLazyQueryOptions = {
					hostDoc: state?.virtualDoc ?? null,
					priorQueryPaths,
					...(dynamicCutoffOverride !== undefined
						? { cutoffOverride: dynamicCutoffOverride }
						: {}),
				};
				const lazyRes = await env.runLazyQuery(this.queryName, this.queryText, lazyOptions);
				if (lazyRes.matched) {
					const nextPayload = Object.assign(
						Object.create(null) as Record<string, unknown[]>,
						env.payload,
					);
					nextPayload[this.queryName] = lazyRes.effectiveRows;
					const frozenPayload = Object.freeze(nextPayload);
					env.payload = frozenPayload;
					if (state !== null) {
						state.rootRecord['@query'] = frozenPayload;
					}
					if (lazyRes.calloutMarkdown.length > 0) {
						env.lazyCutoffCallouts.push(lazyRes.calloutMarkdown);
					}
				} else {
					const nextPayload = Object.assign(
						Object.create(null) as Record<string, unknown[]>,
						env.payload,
					);
					const emptyFrozenRows: unknown[] = Object.freeze([]) as unknown as unknown[];
					nextPayload[this.queryName] = emptyFrozenRows;
					const frozenPayload = Object.freeze(nextPayload);
					env.payload = frozenPayload;
					if (state !== null) {
						state.rootRecord['@query'] = frozenPayload;
					}
				}
			}
		}

		public *arguments(): IterableIterator<ValueToken> {
			if (this.cutoffExpr !== null) {
				yield this.cutoffExpr;
			}
		}
	}

	liquid.registerTag('query', QueryBlockTag);
}
