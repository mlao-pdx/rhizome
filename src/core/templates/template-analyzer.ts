import {
	analyzeQueryDependencyDag,
	And,
	AtQuery,
	AtThis,
	BooleanLiteral,
	Colon,
	Comma,
	compileQuery,
	CompOp,
	ContainsKw,
	DateTimeLiteral,
	type DiagnosticCode,
	DotDot,
	DotSelector,
	DottedPath,
	DurationLiteral,
	GraphArrow,
	Identifier,
	InKw,
	IsKw,
	LBrace,
	LBracket,
	LIQUID_INLINE_COMMENT_PATTERN,
	LParen,
	MatchesKw,
	Minus,
	type NormalizedDocument,
	Not,
	NullKw,
	NumberLiteral,
	Or,
	OverlapsKw,
	Percent,
	Plus,
	QueryReference,
	QuotedString,
	RBrace,
	RBracket,
	RegexLiteral,
	type ResolvedEngineConfig,
	RParen,
	type SearchAST,
	SearchKw,
	SearchLexer,
	Slash,
	type SourceSpan,
	Star,
	TagLiteral,
	ThisReference,
	WikiLinkValue,
} from '@core/search';
import { Tag, type Template } from 'liquidjs';
import { isExpressionStartSlash, matchExpressionStartRegexLength } from './liquid-4vl-tokens';
import { DEFAULT_QUERY_CUTOFF } from './query-cutoff';
import {
	maskQueryBlockBodies,
	offsetRangeToSourceSpan,
	parseQueryTagArgs,
	scanQueryBlockSpans,
	unclosedQueryDiagnostic,
} from './query-tag';
import { scanRhizomeScriptCommentSpansInRange } from './rhizome-tag';
import { parseRhizomeTemplatePass1ForAnalysis } from './template-engine';
import { collectOuterTemplateExpressionLints } from './template-expr-linter';
import type { ExtractedQueryBlock, TemplateDiagnosticCode } from './types';

/**
 * Semantic token categories emitted by `analyzeRhizomeCodeBlock` for CodeMirror 6 highlighting.
 */
export type CodeBlockTokenKind =
	| 'liquid-delimiter'
	| 'liquid-keyword'
	| 'liquid-filter'
	| 'liquid-variable'
	| 'liquid-string'
	| 'liquid-number'
	| 'comment'
	| 'query-scope'
	| 'query-property'
	| 'query-keyword'
	| 'query-operator'
	| 'query-date'
	| 'query-regex'
	| 'query-string'
	| 'query-tag'
	| 'query-wikilink'
	| 'query-identifier'
	| 'query-paren';

/**
 * A single non-overlapping syntax highlight span inside a `rhizome` codeblock.
 */
export interface CodeBlockTokenSpan {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly kind: CodeBlockTokenKind;
}

/**
 * A single template or search query diagnostic span inside a `rhizome` codeblock.
 */
export interface CodeBlockDiagnosticSpan {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly code: TemplateDiagnosticCode | DiagnosticCode;
	readonly severity: 'error' | 'warning' | 'hint';
	readonly issue: string;
	readonly hint: string | null;
	readonly span: SourceSpan;
}

/**
 * Complete static analysis of a `rhizome` codeblock for editor syntax highlighting and hover tooltips.
 */
export interface CodeBlockAnalysis {
	readonly tokens: readonly CodeBlockTokenSpan[];
	readonly diagnostics: readonly CodeBlockDiagnosticSpan[];
	readonly queries: readonly ExtractedQueryBlock[];
}

const LIQUID_KEYWORDS: ReadonlySet<string> = new Set([
	'rhizome',
	'query',
	'endquery',
	'cutoff',
	'heading',
	'endheading',
	'callout',
	'endcallout',
	'cursor',
	'target',
	'frontmatter',
	'prompt',
	'suggest',
	'render',
	'layout',
	'block',
	'endblock',
	'for',
	'endfor',
	'if',
	'elsif',
	'else',
	'endif',
	'case',
	'when',
	'endcase',
	'assign',
	'capture',
	'endcapture',
	'raw',
	'endraw',
	'echo',
	'in',
	'as',
	'asc',
	'desc',
	'and',
	'or',
	'not',
	'contains',
	'overlaps',
	'matches',
	'is',
	'present',
	'missing',
	'valid',
	'invalid',
	'break',
	'continue',
	'true',
	'false',
	'null',
	'empty',
	'blank',
]);

const LIQUID_INLINE_COMMENT_GLOBAL_RE = new RegExp(LIQUID_INLINE_COMMENT_PATTERN.source, 'g');
const LIQUID_INLINE_COMMENT_AT_START_RE = new RegExp(
	`^(?:${LIQUID_INLINE_COMMENT_PATTERN.source})`,
);
const RHIZOME_INNER_HEADER_RE = /^(\s*)(rhizome)(?![a-zA-Z0-9_?\-\u0080-\uFFFF])/;

function scanRhizomeScriptSlice(
	inner: string,
	scriptStart: number,
	scriptEnd: number,
	baseOffset: number,
	out: CodeBlockTokenSpan[],
): void {
	const commentSpans = scanRhizomeScriptCommentSpansInRange(inner, scriptStart, scriptEnd);
	let pos = scriptStart;
	for (const [cStart, cEnd] of commentSpans) {
		if (cStart > pos) {
			scanLiquidTagInner(inner.slice(pos, cStart), baseOffset + pos, out);
		}
		out.push({
			startOffset: baseOffset + cStart,
			endOffset: baseOffset + cEnd,
			kind: 'comment',
		});
		pos = cEnd;
	}
	if (pos < scriptEnd) {
		scanLiquidTagInner(inner.slice(pos, scriptEnd), baseOffset + pos, out);
	}
}

function scanHeaderAndFooterTokens(
	source: string,
	block: ExtractedQueryBlock,
	out: CodeBlockTokenSpan[],
): void {
	scanSingleLiquidTag(source, block.headerSpan.startOffset, block.headerSpan.endOffset, out);
	if (block.fullSpan.endOffset > block.bodySpan.endOffset) {
		scanSingleLiquidTag(source, block.bodySpan.endOffset, block.fullSpan.endOffset, out);
	}
}

/**
 * Emits token spans for a single Liquid tag or output expression.
 *
 * @param hasRightDelimiter - Force whether `end` includes a closing delimiter. Pass `false` for
 * partial spans whose text may end with a quoted `%}`/`}}`; omit to auto-detect.
 */
function scanSingleLiquidTag(
	source: string,
	start: number,
	end: number,
	out: CodeBlockTokenSpan[],
	hasRightDelimiter?: boolean,
): void {
	const raw = source.slice(start, end);
	if (raw.startsWith('{%') || raw.startsWith('{{')) {
		const leftLen = raw[2] === '-' ? 3 : 2;
		out.push({ startOffset: start, endOffset: start + leftLen, kind: 'liquid-delimiter' });
		const detectedRightDelim = raw.endsWith('%}') || raw.endsWith('}}');
		const hasRightDelim = (hasRightDelimiter ?? detectedRightDelim) && detectedRightDelim;
		const rightLen = hasRightDelim ? (raw[raw.length - 3] === '-' ? 3 : 2) : 0;
		const innerStart = start + leftLen;
		const innerEnd = end - rightLen;
		if (innerEnd > innerStart) {
			const innerSlice = source.slice(innerStart, innerEnd);
			const rhHeader = raw.startsWith('{%') ? RHIZOME_INNER_HEADER_RE.exec(innerSlice) : null;
			if (rhHeader) {
				const kwStart = rhHeader[1]!.length;
				const kwEnd = kwStart + rhHeader[2]!.length;
				out.push({
					startOffset: innerStart + kwStart,
					endOffset: innerStart + kwEnd,
					kind: 'liquid-keyword',
				});
				scanRhizomeScriptSlice(innerSlice, kwEnd, innerSlice.length, innerStart, out);
			} else {
				scanLiquidTagInner(innerSlice, innerStart, out);
			}
		}
		if (rightLen > 0 && end - rightLen >= start + leftLen) {
			out.push({ startOffset: end - rightLen, endOffset: end, kind: 'liquid-delimiter' });
		}
	} else if (raw.trim().length > 0) {
		scanLiquidTagInner(raw, start, out);
	}
}

function scanLiquidTagInner(inner: string, baseOffset: number, out: CodeBlockTokenSpan[]): void {
	const trimmedSlice = inner.trimStart();
	const trimmedLeft = inner.length - trimmedSlice.length;
	if (
		trimmedSlice.startsWith('#') &&
		!trimmedSlice.includes('\n') &&
		!trimmedSlice.includes('\r')
	) {
		out.push({
			startOffset: baseOffset + trimmedLeft,
			endOffset: baseOffset + inner.length,
			kind: 'comment',
		});
		return;
	}

	const tokenRe =
		/(^[ \t]*#[^\r\n]*)|((?:@[a-zA-Z_][a-zA-Z0-9_.-]*|[a-zA-Z_][a-zA-Z0-9_.-]*)?\.\((?:\\.|[^()\\]|\((?:\\.|[^()\\])*\))*\))|(\/(?:\\.|[^/\\\r\n])+\/[a-zA-Z]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(~[^~\r\n]+~(?![~]))|(\|\s*[a-zA-Z_][a-zA-Z0-9_-]*)|(\d{4}-(?:Q[1-4]|W\d{2}|\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?)?)(?![a-zA-Z0-9_:])|[+-]?\d+(?:ms|min|mo|y|q|w|d|h|m|s)\b|[+-]?\d+(?:\.\d+)?%?(?![a-zA-Z0-9_%}]))|(@[a-zA-Z_][a-zA-Z0-9_.-]*|\.(?!\.)[a-zA-Z_][a-zA-Z0-9_-]*)|(\?(?:in|contains|overlaps)\??(?![a-zA-Z0-9_-])|\?matches(?![a-zA-Z0-9_-])|(?:in|contains|overlaps)\?(?![a-zA-Z0-9_-])|[a-zA-Z_][a-zA-Z0-9_.-]*)/gim;
	let match: RegExpExecArray | null;
	while ((match = tokenRe.exec(inner)) !== null) {
		if (match[1] !== undefined) {
			const commentLead = match[1].length - match[1].trimStart().length;
			out.push({
				startOffset: baseOffset + match.index + commentLead,
				endOffset: baseOffset + match.index + match[1].length,
				kind: 'comment',
			});
			continue;
		}
		const tokStart = baseOffset + match.index;
		const tokEnd = tokStart + match[0].length;
		if (match[2] !== undefined) {
			out.push({ startOffset: tokStart, endOffset: tokEnd, kind: 'liquid-variable' });
		} else if (match[3] !== undefined) {
			if (!isExpressionStartSlash(inner, match.index)) {
				tokenRe.lastIndex = match.index + 1;
				continue;
			}
			out.push({ startOffset: tokStart, endOffset: tokEnd, kind: 'liquid-string' });
		} else if (match[4] !== undefined) {
			out.push({ startOffset: tokStart, endOffset: tokEnd, kind: 'liquid-string' });
		} else if (match[5] !== undefined) {
			if (match.index > 0 && inner[match.index - 1] === '~') continue;
			out.push({ startOffset: tokStart, endOffset: tokEnd, kind: 'liquid-number' });
		} else if (match[7] !== undefined) {
			out.push({ startOffset: tokStart, endOffset: tokEnd, kind: 'liquid-number' });
		} else if (match[6] !== undefined) {
			out.push({ startOffset: tokStart, endOffset: tokEnd, kind: 'liquid-filter' });
		} else if (match[8] !== undefined) {
			out.push({ startOffset: tokStart, endOffset: tokEnd, kind: 'liquid-variable' });
		} else if (match[9] !== undefined) {
			const word = match[9];
			const stripped = word.replace(/^\?|\?$/g, '');
			const kind: CodeBlockTokenKind =
				LIQUID_KEYWORDS.has(word) ||
				(word !== stripped &&
					(stripped === 'in' ||
						stripped === 'contains' ||
						stripped === 'overlaps' ||
						stripped === 'matches'))
					? 'liquid-keyword'
					: 'liquid-variable';
			out.push({ startOffset: tokStart, endOffset: tokEnd, kind });
		}
	}
}

interface TagDelimiterScan {
	readonly closeIdx: number;
	readonly nextOpenIdx: number;
}

/**
 * Scans from `from` for the closing delimiter of a Liquid tag/output. Outputs respect quoted
 * strings (matching LiquidJS `readOutputToken`), while tags close at the first `%}` regardless
 * of quotes (matching `readTagToken`, which does not set `respectQuoted`). Returns the first
 * nested opening delimiter so an unclosed tag is not lazily extended into a later tag's closer.
 */
function scanTagDelimiters(region: string, from: number, isTag: boolean): TagDelimiterScan {
	const respectQuoted = !isTag;
	let quote: '"' | "'" | null = null;
	for (let i = from; i < region.length; i++) {
		const ch = region[i]!;
		if (respectQuoted && quote !== null) {
			if (ch === '\\') {
				i++;
				continue;
			}
			if (ch === quote) {
				quote = null;
			}
			continue;
		}
		if (respectQuoted && (ch === '"' || ch === "'")) {
			quote = ch;
			continue;
		}
		if (respectQuoted && ch === '/') {
			const rxLen = matchExpressionStartRegexLength(region, i);
			if (rxLen > 0) {
				i += rxLen - 1;
				continue;
			}
		}
		if (isTag) {
			if (ch === '%' && region[i + 1] === '}') {
				return { closeIdx: i, nextOpenIdx: -1 };
			}
		} else if (ch === '}' && region[i + 1] === '}') {
			return { closeIdx: i, nextOpenIdx: -1 };
		}
		if (ch === '{' && (region[i + 1] === '%' || region[i + 1] === '{')) {
			return { closeIdx: -1, nextOpenIdx: i };
		}
	}
	return { closeIdx: -1, nextOpenIdx: -1 };
}

const RHIZOME_SCRIPT_OPEN_PREFIX_RE = /^\{%-?\s*rhizome(?:\s|$)/;

function scanOuterLiquidRegion(
	source: string,
	regionStart: number,
	regionEnd: number,
	out: CodeBlockTokenSpan[],
	inOpenScript: { value: boolean } = { value: false },
): void {
	if (regionEnd <= regionStart) {
		return;
	}
	const region = source.slice(regionStart, regionEnd);
	let cursor = 0;

	if (inOpenScript.value) {
		const closeIdx = region.indexOf('%}');
		const firstTagOpen = region.indexOf('{%');
		const firstOutOpen = region.indexOf('{{');
		const nextOpen =
			firstTagOpen !== -1 && firstOutOpen !== -1
				? Math.min(firstTagOpen, firstOutOpen)
				: firstTagOpen !== -1
					? firstTagOpen
					: firstOutOpen;

		if (closeIdx !== -1 && (nextOpen === -1 || closeIdx < nextOpen)) {
			const end = closeIdx + 2;
			const rightLen = closeIdx > 0 && region[closeIdx - 1] === '-' ? 3 : 2;
			const innerEnd = Math.max(0, end - rightLen);
			if (innerEnd > 0) {
				scanRhizomeScriptSlice(region, 0, innerEnd, regionStart, out);
			}
			out.push({
				startOffset: regionStart + innerEnd,
				endOffset: regionStart + end,
				kind: 'liquid-delimiter',
			});
			inOpenScript.value = false;
			cursor = end;
		} else {
			const partialEnd = nextOpen !== -1 ? nextOpen : region.length;
			if (partialEnd > 0) {
				scanRhizomeScriptSlice(region, 0, partialEnd, regionStart, out);
			}
			if (nextOpen === -1) {
				return;
			}
			inOpenScript.value = false;
			cursor = nextOpen;
		}
	}

	let nextTagIdx = region.indexOf('{%', cursor);
	let nextOutputIdx = region.indexOf('{{', cursor);

	while (cursor < region.length) {
		if (nextTagIdx !== -1 && nextTagIdx < cursor) {
			nextTagIdx = region.indexOf('{%', cursor);
		}
		if (nextOutputIdx !== -1 && nextOutputIdx < cursor) {
			nextOutputIdx = region.indexOf('{{', cursor);
		}

		let openIdx = -1;
		let isTag = false;
		if (nextTagIdx !== -1 && (nextOutputIdx === -1 || nextTagIdx <= nextOutputIdx)) {
			openIdx = nextTagIdx;
			isTag = true;
		} else if (nextOutputIdx !== -1) {
			openIdx = nextOutputIdx;
			isTag = false;
		}
		if (openIdx === -1) {
			break;
		}

		if (isTag) {
			const rest = region.slice(openIdx);
			const inlineComment = LIQUID_INLINE_COMMENT_AT_START_RE.exec(rest);
			if (inlineComment) {
				const end = openIdx + inlineComment[0].length;
				out.push({
					startOffset: regionStart + openIdx,
					endOffset: regionStart + end,
					kind: 'comment',
				});
				cursor = end;
				continue;
			}
		}

		const { closeIdx, nextOpenIdx } = scanTagDelimiters(region, openIdx + 2, isTag);
		if (closeIdx !== -1) {
			const end = closeIdx + 2;
			scanSingleLiquidTag(source, regionStart + openIdx, regionStart + end, out);
			cursor = end;
		} else {
			// A half-typed tag (or an open `{% rhizome` split across an embedded `query ... endquery`):
			// highlight its opening delimiter and inner tokens up to the end of the region or the next
			// opening delimiter, whichever comes first.
			const partialEnd = nextOpenIdx !== -1 ? nextOpenIdx : region.length;
			if (
				isTag &&
				nextOpenIdx === -1 &&
				RHIZOME_SCRIPT_OPEN_PREFIX_RE.test(region.slice(openIdx, partialEnd))
			) {
				inOpenScript.value = true;
			}
			scanSingleLiquidTag(
				source,
				regionStart + openIdx,
				regionStart + partialEnd,
				out,
				false,
			);
			cursor = partialEnd;
		}
	}
}

function analyzeQueryBody(
	fullSource: string,
	block: ExtractedQueryBlock,
	config: ResolvedEngineConfig,
	referenceTimeMs: number,
	tokensOut: CodeBlockTokenSpan[],
	diagsOut: CodeBlockDiagnosticSpan[],
	hostDoc?: NormalizedDocument | null,
): SearchAST | null {
	const body = block.query;
	const baseOffset = block.bodySpan.startOffset;

	LIQUID_INLINE_COMMENT_GLOBAL_RE.lastIndex = 0;
	let m: RegExpExecArray | null;
	while ((m = LIQUID_INLINE_COMMENT_GLOBAL_RE.exec(body)) !== null) {
		tokensOut.push({
			startOffset: baseOffset + m.index,
			endOffset: baseOffset + m.index + m[0].length,
			kind: 'comment',
		});
	}

	const lexResult = SearchLexer.tokenize(body);
	const lexTokens = lexResult.tokens;

	for (let i = 0; i < lexTokens.length; i++) {
		const tok = lexTokens[i]!;
		const prevTok = i > 0 ? lexTokens[i - 1] : undefined;
		const nextTok = i + 1 < lexTokens.length ? lexTokens[i + 1] : undefined;
		const startOffset = baseOffset + tok.startOffset;
		const endOffset = startOffset + tok.image.length;
		const type = tok.tokenType;

		if (
			type === LBrace ||
			type === RBrace ||
			type === LBracket ||
			type === RBracket ||
			type === LParen ||
			type === RParen ||
			type === Comma
		) {
			tokensOut.push({ startOffset, endOffset, kind: 'query-paren' });
		} else if (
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
			tokensOut.push({ startOffset, endOffset, kind: 'query-keyword' });
		} else if (
			type === CompOp ||
			type === DotDot ||
			type === Colon ||
			type === GraphArrow ||
			type === Star ||
			type === Slash ||
			type === Percent ||
			type === Plus ||
			type === Minus
		) {
			tokensOut.push({ startOffset, endOffset, kind: 'query-operator' });
		} else if (type === DotSelector) {
			tokensOut.push({ startOffset, endOffset, kind: 'query-property' });
		} else if (type === DottedPath) {
			tokensOut.push({
				startOffset,
				endOffset,
				kind: tok.image.startsWith('properties.') ? 'query-property' : 'query-scope',
			});
		} else if (
			type === DateTimeLiteral ||
			type === DurationLiteral ||
			type === NumberLiteral ||
			type === ThisReference ||
			type === QueryReference ||
			type === AtThis ||
			type === AtQuery
		) {
			tokensOut.push({ startOffset, endOffset, kind: 'query-date' });
		} else if (type === RegexLiteral) {
			tokensOut.push({ startOffset, endOffset, kind: 'query-regex' });
		} else if (type === QuotedString) {
			tokensOut.push({ startOffset, endOffset, kind: 'query-string' });
		} else if (type === TagLiteral) {
			tokensOut.push({ startOffset, endOffset, kind: 'query-tag' });
		} else if (type === WikiLinkValue) {
			tokensOut.push({ startOffset, endOffset, kind: 'query-wikilink' });
		} else if (type === Identifier) {
			if (prevTok?.tokenType === IsKw || prevTok?.tokenType === Not) {
				tokensOut.push({ startOffset, endOffset, kind: 'query-keyword' });
			} else if (
				nextTok?.tokenType === LBrace ||
				nextTok?.tokenType === GraphArrow ||
				nextTok?.tokenType === Colon
			) {
				tokensOut.push({ startOffset, endOffset, kind: 'query-scope' });
			} else {
				tokensOut.push({ startOffset, endOffset, kind: 'query-identifier' });
			}
		}
	}

	const compileRes = compileQuery(body, config, referenceTimeMs, hostDoc);
	for (const d of compileRes.diagnostics) {
		const startOffset = d.span ? baseOffset + d.span.startOffset : block.headerSpan.startOffset;
		const endOffset = d.span
			? baseOffset + Math.max(d.span.startOffset + 1, d.span.endOffset)
			: block.headerSpan.endOffset;
		const span = offsetRangeToSourceSpan(fullSource, startOffset, endOffset);
		diagsOut.push(
			Object.freeze({
				startOffset: span.startOffset,
				endOffset: span.endOffset,
				code: d.code,
				severity: d.severity,
				issue: d.issue,
				hint: d.hint,
				span,
			}),
		);
	}
	return compileRes.ast;
}

const EXTERNAL_TEMPLATE_TAG_RE = /\{%-?\s*(?:render\b|layout\s+(?!none\s*-?%\}))/;

function templatesContainExternalInclude(templates: readonly Template[]): boolean {
	for (const tpl of templates) {
		if (!(tpl instanceof Tag)) continue;
		const tag = tpl as unknown as {
			readonly name: string;
			readonly file?: unknown;
			readonly templates?: Template[];
			readonly branches?: Array<{ templates?: Template[] }>;
			readonly elseTemplates?: Template[];
		};
		if (tag.name === 'render' || (tag.name === 'layout' && tag.file !== undefined)) return true;
		if (Array.isArray(tag.templates) && templatesContainExternalInclude(tag.templates)) {
			return true;
		}
		if (
			Array.isArray(tag.branches) &&
			tag.branches.some(
				(b) => Array.isArray(b?.templates) && templatesContainExternalInclude(b.templates),
			)
		) {
			return true;
		}
		if (
			Array.isArray(tag.elseTemplates) &&
			templatesContainExternalInclude(tag.elseTemplates)
		) {
			return true;
		}
	}
	return false;
}

export interface AnalyzeRhizomeCodeBlockOptions {
	readonly fromPath?: string | null | undefined;
}

/**
 * Analyzes a `rhizome` codeblock's outer LiquidJS syntax and inner `{% query %}` DSL blocks,
 * returning sorted, non-overlapping highlight token spans and sorted diagnostic spans.
 */
export function analyzeRhizomeCodeBlock(
	source: string,
	config: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc?: NormalizedDocument | null,
	options?: AnalyzeRhizomeCodeBlockOptions,
): CodeBlockAnalysis {
	const { env, templates } = parseRhizomeTemplatePass1ForAnalysis(
		source,
		options?.fromPath !== undefined ? { fromPath: options.fromPath } : undefined,
	);
	const queries: ExtractedQueryBlock[] = [...env.queries];
	const diagnostics = [...env.diagnostics];
	const rawTokens: CodeBlockTokenSpan[] = [];
	const rawDiags: CodeBlockDiagnosticSpan[] = [];

	const recordedHeaderOffsets = new Set<number>(queries.map((q) => q.headerSpan.startOffset));
	for (const scanned of scanQueryBlockSpans(source)) {
		if (recordedHeaderOffsets.has(scanned.headerStart)) continue;
		const headerSpan = offsetRangeToSourceSpan(source, scanned.headerStart, scanned.headerEnd);
		const bodySpan = offsetRangeToSourceSpan(source, scanned.bodyStart, scanned.bodyEnd);
		const blockEnd = scanned.closeEnd ?? scanned.bodyEnd;
		const fullSpan = offsetRangeToSourceSpan(source, scanned.headerStart, blockEnd);
		const rawQuery = source.slice(scanned.bodyStart, scanned.bodyEnd);

		const parsedArgs = parseQueryTagArgs(scanned.rawArgs, headerSpan);
		const name = parsedArgs.ok ? parsedArgs.name : '__invalid__';
		const cutoff = parsedArgs.ok ? parsedArgs.cutoff : DEFAULT_QUERY_CUTOFF;
		const explicitCutoff = parsedArgs.ok ? parsedArgs.explicitCutoff : false;

		const hasExistingAtHeader = diagnostics.some(
			(d) => d.span?.startOffset === scanned.headerStart,
		);
		if (scanned.closeEnd === null && !hasExistingAtHeader) {
			diagnostics.push(
				unclosedQueryDiagnostic(
					source.slice(scanned.headerStart, scanned.headerEnd),
					headerSpan,
					null,
				),
			);
		} else if (!parsedArgs.ok && !hasExistingAtHeader) {
			diagnostics.push(parsedArgs.diagnostic);
		}

		recordedHeaderOffsets.add(scanned.headerStart);
		queries.push(
			Object.freeze({
				name,
				query: rawQuery,
				cutoff,
				explicitCutoff,
				headerSpan,
				bodySpan,
				fullSpan,
				file: null,
			}),
		);
	}

	queries.sort((a, b) => a.fullSpan.startOffset - b.fullSpan.startOffset);

	for (const d of diagnostics) {
		const start = d.span ? d.span.startOffset : 0;
		const end = d.span ? Math.max(start + 1, d.span.endOffset) : Math.min(source.length, 1);
		const clampedSpan = offsetRangeToSourceSpan(source, start, end);
		rawDiags.push(
			Object.freeze({
				startOffset: clampedSpan.startOffset,
				endOffset: clampedSpan.endOffset,
				code: d.code,
				severity: d.severity,
				issue: d.issue,
				hint: d.hint,
				span: clampedSpan,
			}),
		);
	}

	let outerCursor = 0;
	const inOpenScript = { value: false };
	const dagInputs: Array<{
		readonly name: string;
		readonly ast: SearchAST | null;
		readonly block: ExtractedQueryBlock;
	}> = [];

	for (const q of queries) {
		if (q.fullSpan.startOffset > outerCursor) {
			scanOuterLiquidRegion(
				source,
				outerCursor,
				q.fullSpan.startOffset,
				rawTokens,
				inOpenScript,
			);
		}
		scanHeaderAndFooterTokens(source, q, rawTokens);
		const ast = analyzeQueryBody(
			source,
			q,
			config,
			referenceTimeMs,
			rawTokens,
			rawDiags,
			hostDoc,
		);
		if (q.name !== '__invalid__') {
			dagInputs.push({ name: q.name, ast, block: q });
		}
		outerCursor = Math.max(outerCursor, q.fullSpan.endOffset);
	}
	if (outerCursor < source.length) {
		scanOuterLiquidRegion(source, outerCursor, source.length, rawTokens, inOpenScript);
	}

	collectOuterTemplateExpressionLints(templates, source, config, rawDiags);

	if (dagInputs.length > 0) {
		const hasExternalTemplates =
			templates !== null
				? templatesContainExternalInclude(templates)
				: EXTERNAL_TEMPLATE_TAG_RE.test(maskQueryBlockBodies(source));
		const dagAnalysis = analyzeQueryDependencyDag(dagInputs, {
			checkUnknownRefs: !hasExternalTemplates,
		});
		const blocksByName = new Map<string, ExtractedQueryBlock>();
		for (const item of dagInputs) {
			if (!blocksByName.has(item.name)) {
				blocksByName.set(item.name, item.block);
			}
		}
		const pushShiftedDiags = (
			map: ReadonlyMap<
				string,
				ReadonlyArray<{
					readonly code: DiagnosticCode;
					readonly severity: 'error' | 'warning' | 'hint';
					readonly issue: string;
					readonly hint: string | null;
					readonly span: SourceSpan | null;
				}>
			>,
		): void => {
			for (const [qName, diags] of map) {
				const block = blocksByName.get(qName);
				if (!block) continue;
				const baseOffset = block.bodySpan.startOffset;
				for (const d of diags) {
					const startOffset = d.span
						? baseOffset + d.span.startOffset
						: block.headerSpan.startOffset;
					const endOffset = d.span
						? baseOffset + Math.max(d.span.startOffset + 1, d.span.endOffset)
						: block.headerSpan.endOffset;
					const span = offsetRangeToSourceSpan(source, startOffset, endOffset);
					rawDiags.push(
						Object.freeze({
							startOffset: span.startOffset,
							endOffset: span.endOffset,
							code: d.code,
							severity: d.severity,
							issue: d.issue,
							hint: d.hint,
							span,
						}),
					);
				}
			}
		};
		pushShiftedDiags(dagAnalysis.unknownRefDiagnosticsByQuery);
		pushShiftedDiags(dagAnalysis.cycleDiagnosticsByQuery);
	}

	rawTokens.sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);
	const normalizedTokens: CodeBlockTokenSpan[] = [];
	let tokenCursor = 0;
	for (const tok of rawTokens) {
		const start = Math.max(tokenCursor, Math.max(0, Math.min(source.length, tok.startOffset)));
		const end = Math.max(start, Math.min(source.length, tok.endOffset));
		if (end > start) {
			normalizedTokens.push(
				Object.freeze({
					startOffset: start,
					endOffset: end,
					kind: tok.kind,
				}),
			);
			tokenCursor = end;
		}
	}

	rawDiags.sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);

	return Object.freeze({
		tokens: Object.freeze(normalizedTokens),
		diagnostics: Object.freeze(rawDiags),
		queries: Object.freeze(queries),
	});
}
