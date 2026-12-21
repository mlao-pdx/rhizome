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
} {
	const exports: ScannedExportPathDecl[] = [];
	const imports = new Map<string, ScannedImportPathRef>();
	let containerDepth = 0;
	let hasImpure = false;
	let hasIntraClash = false;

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
			collectAtImportRefsInSlice(
				qClean,
				contentStartLine + maskedLinesAt(offset + open.length),
				imports,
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
				const sMatch = /^([a-zA-Z_][a-zA-Z0-9_-]*)(?:[ \t]+([\s\S]*))?$/.exec(trimmedLine);
				if (!sMatch) continue;
				const kw = sMatch[1]!;
				const rest = sMatch[2] ?? '';
				if (inScriptQuery) {
					if (kw.toLowerCase() === 'endquery') inScriptQuery = false;
					else collectAtImportRefsInSlice(trimmedLine, curLine, imports);
					continue;
				}
				if (kw.toLowerCase() === 'query') {
					inScriptQuery = true;
					continue;
				}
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
	};
}

/**
 * Fast Markdown scanner extracting all fenced `rhizome` `ProducerCodeblock` descriptors in `text`
 * (excluding `rhizome-sample`). Bails out in $O(1)$ when `text` lacks `'rhizome'` or `'export'`.
 */
export function scanNoteExportedCodeblocks(text: string): readonly ScannedExportedCodeblock[] {
	if (!text.includes('rhizome') || !/\bexport\b/.test(text)) {
		return EMPTY_EXPORTED_CODEBLOCKS;
	}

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
			}),
		);
	}

	return results.length === 0 ? EMPTY_EXPORTED_CODEBLOCKS : Object.freeze(results);
}
