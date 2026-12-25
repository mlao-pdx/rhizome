import {
	formatCanonicalExportPath,
	isStrictExportPathPrefix,
	validateExportPath,
} from '../search/export-path-schema';
import {
	collectAtImportRefsInSlice,
	countNewlinesBefore,
	digestExportedCodeblocks,
	EMPTY_EXPORTED_CODEBLOCKS,
	hashExportCodeblockSource,
	parseExportArgsStatic,
	parseImportArgsStatic,
	type ScannedExportedCodeblock,
	type ScannedExportPathDecl,
	type ScannedImportPathRef,
	splitScannerTopLevelItems,
} from './codeblock-export-args';

export {
	collectAtImportRefsInSlice,
	digestExportedCodeblocks,
	EMPTY_EXPORTED_CODEBLOCKS,
	hashExportCodeblockSource,
	type ScannedExportedCodeblock,
	type ScannedExportPathDecl,
	type ScannedImportPathRef,
};

const FENCE_OPEN_RE = /^(?:[ \t>]*?)(`{3,}|~{3,})[ \t]*([^\r\n`]*)$/;
const CONTAINER_OPEN_RE = /^(?:if|unless|for|case|capture|block|callout|heading|layout)$/i;
const CONTAINER_CLOSE_RE = /^end(?:if|unless|for|case|capture|block|callout|heading|layout)$/i;
const IMPURE_TAG_RE = /^(?:target|frontmatter|prompt|suggest|cursor)$/i;
const QUOTED_SLICE_RE = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g;
const QUERY_TREE_ORDER_QUOTED_RE = /\bfile\s*\.\s*['"]nnorder['"]/i;
const QUERY_TREE_ORDER_RE = /\bfile\.nnorder\b/i;
const LIQUID_UNQUOTED_TREE_ORDER_RE =
	/(?:^|[^a-zA-Z0-9_-])nnOrder(?![a-zA-Z0-9_-])|\|\s*(?:json|table)\b/;
const LIQUID_QUOTED_SEGMENT_TREE_ORDER_RE = /(?:\.\s*['"]nnOrder['"]|\[\s*['"]nnOrder['"]\s*\])/;
const QUERY_PROSE_REF_RE = /\b(?:prose\b|mentions\b|search\s*\()/i;
const QUERY_MENTIONS_REF_RE = /\bmentions\b/i;
const LIQUID_UNQUOTED_PROSE_RE =
	/(?:^|[^a-zA-Z0-9_-])(?:prose|mentions)(?![a-zA-Z0-9_-])|\|\s*(?:json|table)\b/;
const LIQUID_QUOTED_PROSE_RE =
	/(?:\.\s*['"](?:prose|mentions)['"]|\[\s*['"](?:prose|mentions)['"]\s*\])/;
const LIQUID_UNQUOTED_MENTIONS_RE =
	/(?:^|[^a-zA-Z0-9_-])mentions(?![a-zA-Z0-9_-])|\|\s*(?:json|table)\b/;
const LIQUID_QUOTED_MENTIONS_RE = /(?:\.\s*['"]mentions['"]|\[\s*['"]mentions['"]\s*\])/;
const PLANE2_KEYWORDS = ['prose', 'mentions', 'search', 'json', 'table'] as const;

function sliceReferencesPlane2(
	slice: string,
	isQuery: boolean,
): { readonly prose: boolean; readonly mentions: boolean } {
	if (!PLANE2_KEYWORDS.some((kw) => slice.includes(kw))) {
		return { prose: false, mentions: false };
	}
	const unquoted = slice.replace(QUOTED_SLICE_RE, ' ');
	if (isQuery) {
		return {
			prose: QUERY_PROSE_REF_RE.test(unquoted),
			mentions: QUERY_MENTIONS_REF_RE.test(unquoted),
		};
	}
	const mentions =
		LIQUID_QUOTED_MENTIONS_RE.test(slice) || LIQUID_UNQUOTED_MENTIONS_RE.test(unquoted);
	const prose =
		mentions || LIQUID_QUOTED_PROSE_RE.test(slice) || LIQUID_UNQUOTED_PROSE_RE.test(unquoted);
	return { prose, mentions };
}

function sliceReferencesTreeOrder(slice: string, isQuery: boolean): boolean {
	if (
		!slice.includes('nnOrder') &&
		!slice.includes('nnorder') &&
		!slice.includes('json') &&
		!slice.includes('table')
	) {
		return false;
	}
	if (isQuery) {
		if (QUERY_TREE_ORDER_QUOTED_RE.test(slice)) return true;
		return QUERY_TREE_ORDER_RE.test(slice.replace(QUOTED_SLICE_RE, ' '));
	}
	if (LIQUID_QUOTED_SEGMENT_TREE_ORDER_RE.test(slice)) return true;
	return LIQUID_UNQUOTED_TREE_ORDER_RE.test(slice.replace(QUOTED_SLICE_RE, ' '));
}

function createMonotonicLineCounter(text: string): (targetOffset: number) => number {
	let cursor = 0;
	let newlines = 0;
	return (targetOffset: number): number => {
		const clamped = Math.max(0, Math.min(text.length, targetOffset));
		if (clamped < cursor) {
			cursor = 0;
			newlines = 0;
		}
		while (cursor < clamped) {
			if (text.charCodeAt(cursor) === 10) newlines++;
			cursor++;
		}
		return newlines;
	};
}

/**
 * Statically scans a single `rhizome` codeblock body for top-level `{% export %}` declarations
 * and all `{% import %}` / `@import.<ExportPath>` consumer dependencies (`Exports and Imports.md` §2.2).
 */
export function scanRhizomeCodeblockExportsAndImports(
	source: string,
	contentStartLine: number,
): {
	readonly exports: readonly ScannedExportPathDecl[];
	readonly imports: readonly ScannedImportPathRef[];
	readonly hasImpureOrInvalidExport: boolean;
	readonly usesTreeOrder: boolean;
	readonly usesProse: boolean;
	readonly usesMentions: boolean;
} {
	const exports: ScannedExportPathDecl[] = [];
	const imports = new Map<string, ScannedImportPathRef>();
	let containerDepth = 0;
	let hasImpure = false;
	let hasIntraClash = false;
	let usesTreeOrder = false;
	let usesProse = false;
	let usesMentions = false;
	const checkSliceFlags = (s: string, isQuery: boolean): void => {
		if (!usesTreeOrder && sliceReferencesTreeOrder(s, isQuery)) usesTreeOrder = true;
		if (!usesProse || !usesMentions) {
			const p2 = sliceReferencesPlane2(s, isQuery);
			if (p2.prose) usesProse = true;
			if (p2.mentions) usesMentions = true;
		}
	};

	const recordExport = (rawArgs: string, line: number, atRoot: boolean): void => {
		if (!atRoot) return;
		for (const item of splitScannerTopLevelItems(rawArgs)) {
			const segs = parseExportArgsStatic(item);
			if (!segs || !validateExportPath(segs, 'export').ok) continue;
			const canonicalPath = formatCanonicalExportPath(segs);
			if (
				exports.some(
					(e) =>
						e.canonicalPath === canonicalPath ||
						isStrictExportPathPrefix(e.segments, segs) ||
						isStrictExportPathPrefix(segs, e.segments),
				)
			) {
				hasIntraClash = true;
				continue;
			}
			exports.push(Object.freeze({ canonicalPath, segments: segs, line }));
		}
	};

	const recordImportTag = (rawArgs: string, line: number): void => {
		for (const item of splitScannerTopLevelItems(rawArgs)) {
			const segs = parseImportArgsStatic(item);
			if (!segs || !validateExportPath(segs, 'import').ok) continue;
			const canonicalPath = formatCanonicalExportPath(segs);
			if (!imports.has(canonicalPath)) {
				imports.set(canonicalPath, Object.freeze({ canonicalPath, segments: segs, line }));
			}
		}
	};

	const masked = source.replace(
		/\{%-?\s*raw\s*-?%\}[\s\S]*?\{%-?\s*endraw\s*-?%\}|\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}|\{#[\s\S]*?#\}/gi,
		(m) => m.replace(/[^\r\n]/g, ' '),
	);
	const maskedLinesAt = createMonotonicLineCounter(masked);

	const withoutQueries = masked.replace(
		/(\{%-?\s*query\b[\s\S]*?-?%\})([\s\S]*?)(\{%-?\s*endquery\s*-?%\})/gi,
		(full, open: string, qBody: string, _close: string, offset: number) => {
			const qClean = qBody.replace(/\{%-?[ \t]*#[\s\S]*?-?%\}/g, (c) =>
				c.replace(/[^\r\n]/g, ' '),
			);
			checkSliceFlags(qClean, true);
			collectAtImportRefsInSlice(
				qClean,
				contentStartLine + maskedLinesAt(offset + open.length),
				imports,
				false,
			);
			return full.replace(/[^\r\n]/g, ' ');
		},
	);

	const withoutQueryLinesAt = createMonotonicLineCounter(withoutQueries);
	const tokenRe = /\{\{-?([\s\S]*?)-?\}\}|\{%-?([\s\S]*?)-?%\}/g;
	let match: RegExpExecArray | null;
	while ((match = tokenRe.exec(withoutQueries)) !== null) {
		const tokenLine = contentStartLine + withoutQueryLinesAt(match.index);
		if (match[1] !== undefined) {
			checkSliceFlags(match[1], false);
			collectAtImportRefsInSlice(match[1], tokenLine, imports);
			continue;
		}
		const tagBody = match[2] ?? '';
		const headMatch = /^\s*([a-zA-Z_#][a-zA-Z0-9_-]*)(?:[ \t\r\n]+([\s\S]*))?$/.exec(tagBody);
		if (!headMatch) continue;
		const tagName = headMatch[1]!;
		const tagArgs = headMatch[2] ?? '';
		if (tagName.startsWith('#')) continue;

		if (tagName.toLowerCase() === 'rhizome') {
			const lines = tagArgs.split(/\r?\n/);
			let scriptLineOffset = countNewlinesBefore(
				tagBody,
				tagBody.indexOf(tagArgs) >= 0 ? tagBody.indexOf(tagArgs) : 0,
			);
			let inScriptQuery = false;
			for (const rawLine of lines) {
				const curLine = tokenLine + scriptLineOffset;
				scriptLineOffset++;
				const trimmedLine = rawLine.trim();
				if (trimmedLine.length === 0 || trimmedLine.startsWith('#')) continue;
				if (inScriptQuery) {
					if (/^endquery(?![a-zA-Z0-9_-])/i.test(trimmedLine)) {
						inScriptQuery = false;
					} else {
						checkSliceFlags(trimmedLine, true);
						collectAtImportRefsInSlice(trimmedLine, curLine, imports, false);
					}
					continue;
				}
				const sMatch = /^([a-zA-Z_][a-zA-Z0-9_-]*)(?:[ \t]+([\s\S]*))?$/.exec(trimmedLine);
				if (!sMatch) {
					checkSliceFlags(trimmedLine, false);
					collectAtImportRefsInSlice(trimmedLine, curLine, imports);
					continue;
				}
				const kw = sMatch[1]!;
				const rest = sMatch[2] ?? '';
				if (kw.toLowerCase() === 'query') {
					inScriptQuery = true;
					continue;
				}
				checkSliceFlags(rest, false);
				if (IMPURE_TAG_RE.test(kw)) hasImpure = true;
				else if (CONTAINER_OPEN_RE.test(kw)) containerDepth++;
				else if (CONTAINER_CLOSE_RE.test(kw))
					containerDepth = Math.max(0, containerDepth - 1);
				else if (kw.toLowerCase() === 'export') {
					recordExport(rest, curLine, containerDepth === 0);
					collectAtImportRefsInSlice(rest, curLine, imports);
				} else if (kw.toLowerCase() === 'import') {
					recordImportTag(rest, curLine);
				} else {
					collectAtImportRefsInSlice(rest, curLine, imports);
				}
			}
			continue;
		}

		checkSliceFlags(tagArgs, false);
		if (IMPURE_TAG_RE.test(tagName)) hasImpure = true;
		else if (CONTAINER_OPEN_RE.test(tagName)) containerDepth++;
		else if (CONTAINER_CLOSE_RE.test(tagName)) containerDepth = Math.max(0, containerDepth - 1);
		else if (tagName.toLowerCase() === 'export') {
			recordExport(tagArgs, tokenLine, containerDepth === 0);
			collectAtImportRefsInSlice(tagArgs, tokenLine, imports);
		} else if (tagName.toLowerCase() === 'import') {
			recordImportTag(tagArgs, tokenLine);
		} else {
			collectAtImportRefsInSlice(tagArgs, tokenLine, imports);
		}
	}

	return {
		exports: hasImpure || hasIntraClash ? Object.freeze([]) : Object.freeze(exports),
		imports: Object.freeze([...imports.values()]),
		hasImpureOrInvalidExport: hasImpure || hasIntraClash,
		usesTreeOrder,
		usesProse,
		usesMentions,
	};
}

export function scanNoteExportedCodeblocks(text: string): readonly ScannedExportedCodeblock[] {
	if (!text.includes('rhizome') || !/\bexport\b/.test(text)) return EMPTY_EXPORTED_CODEBLOCKS;

	const lines = text.split(/\r?\n/);
	let i = 0;
	if (lines[0]?.trimEnd() === '---') {
		i = 1;
		while (i < lines.length && lines[i]!.trimEnd() !== '---' && lines[i]!.trimEnd() !== '...') {
			i++;
		}
		if (i < lines.length) i++;
	}

	const results: ScannedExportedCodeblock[] = [];
	let rhizomeBlockOrdinal = 0;

	while (i < lines.length) {
		const line = lines[i]!;
		const openMatch = FENCE_OPEN_RE.exec(line);
		if (!openMatch) {
			i++;
			continue;
		}
		const fenceMarker = openMatch[1]!;
		const fenceChar = fenceMarker[0]!;
		const fenceLen = fenceMarker.length;
		const infoTokens = (openMatch[2] ?? '').trim().split(/\s+/);
		const lang = (infoTokens[0] ?? '').toLowerCase();
		const openLineOneBased = i + 1;
		i++;

		const bodyLines: string[] = [];
		const closeRe = new RegExp(`^(?:[ \\t>]*?)${fenceChar}{${String(fenceLen)},}[ \\t]*$`);
		while (i < lines.length && !closeRe.test(lines[i]!)) {
			bodyLines.push(lines[i]!);
			i++;
		}
		const closedFence = i < lines.length;
		if (closedFence) i++;

		if (lang !== 'rhizome' || !closedFence) continue;
		const myOrdinal = rhizomeBlockOrdinal++;
		const blockSource = bodyLines.join('\n');
		if (!/\bexport\b/.test(blockSource)) continue;

		const scanned = scanRhizomeCodeblockExportsAndImports(blockSource, openLineOneBased + 1);
		if (scanned.exports.length === 0) continue;
		results.push(
			Object.freeze({
				blockOrdinal: myOrdinal,
				startLine: openLineOneBased,
				source: blockSource,
				sourceHash: hashExportCodeblockSource(blockSource),
				exports: scanned.exports,
				imports: scanned.imports,
				usesTreeOrder: scanned.usesTreeOrder,
				usesProse: scanned.usesProse,
				usesMentions: scanned.usesMentions,
			}),
		);
	}
	return results.length === 0 ? EMPTY_EXPORTED_CODEBLOCKS : Object.freeze(results);
}
