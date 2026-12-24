import { deepFreeze } from '@core/cache/deep-freeze';
import { parseInlineDocument, scanNoteBody, type ScannedLine } from '@core/scanner';
import {
	EMPTY_FROZEN_ARRAY,
	getInternalFileEpochMs,
	normalizeObsidianMetadata,
	type NormalizedDocument,
	type ObsidianFileInput,
	type ObsidianMetadataCacheInput,
	type ObsidianPosInput,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';

const ATX_HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+[ \t]*)?[ \t]*$/;
const BLOCK_ID_RE = /(?:^|\s)\^([A-Za-z0-9-]+)[ \t]*$/;
const WIKILINK_OR_EMBED_RE = /(!)?\[\[([^[\]\r\n]+)\]\]/g;
const INLINE_TAG_RE = /(?:^|[\s([{"'])#([A-Za-z0-9_/-]*[A-Za-z_/-][A-Za-z0-9_/-]*)/g;

function makeLinePos(line: ScannedLine, fromOffset: number, toOffset: number): ObsidianPosInput {
	return {
		start: {
			line: line.lineIndex,
			col: fromOffset - line.from,
			offset: fromOffset,
		},
		end: {
			line: line.lineIndex,
			col: toOffset - line.from,
			offset: toOffset,
		},
	};
}

function maskUtf16Ranges(
	lineText: string,
	relSpans: readonly (readonly [number, number])[],
): string {
	if (relSpans.length === 0) {
		return lineText;
	}
	const sorted = relSpans.length > 1 ? [...relSpans].sort((a, b) => a[0] - b[0]) : relSpans;
	let out = '';
	let cursor = 0;
	for (const [rawStart, rawEnd] of sorted) {
		const start = Math.max(cursor, Math.min(lineText.length, rawStart));
		const end = Math.max(start, Math.min(lineText.length, rawEnd));
		out += lineText.slice(cursor, start) + ' '.repeat(end - start);
		cursor = end;
	}
	return out + lineText.slice(cursor);
}

function buildFileInputForStagedNote(
	targetPath: string,
	markdownLength: number,
	referenceTimeMs: number,
	existingDoc?: NormalizedDocument | null,
): ObsidianFileInput {
	if (existingDoc) {
		const epochs = getInternalFileEpochMs(existingDoc.file) ?? {
			ctime: referenceTimeMs,
			mtime: referenceTimeMs,
		};
		return {
			path: existingDoc.file.path,
			name: existingDoc.file.name,
			basename: existingDoc.file.basename,
			extension: existingDoc.file.extension,
			parent: existingDoc.file.parent.length > 0 ? { path: existingDoc.file.parent } : null,
			stat: {
				ctime: epochs.ctime,
				mtime: epochs.mtime,
				size: markdownLength,
			},
		};
	}
	const slashIdx = targetPath.lastIndexOf('/');
	const parentPath = slashIdx === -1 ? '' : targetPath.slice(0, slashIdx);
	const name = slashIdx === -1 ? targetPath : targetPath.slice(slashIdx + 1);
	const dotIdx = name.lastIndexOf('.');
	const basename = dotIdx > 0 ? name.slice(0, dotIdx) : name;
	const extension = dotIdx > 0 ? name.slice(dotIdx + 1) : 'md';
	return {
		path: targetPath,
		name,
		basename,
		extension,
		parent: parentPath.length > 0 ? { path: parentPath } : null,
		stat: {
			ctime: referenceTimeMs,
			mtime: referenceTimeMs,
			size: markdownLength,
		},
	};
}

/**
 * Normalizes an in-memory staged `TargetNote` (from its staged `markdown` body and merged
 * `frontmatter` record) into a frozen `NormalizedDocument` so subsequent sibling `CreateBlocks`
 * in the same preflight pass observe newly inserted inline properties, tags, headings, links,
 * embeds, blocks, tasks, and frontmatter without touching disk or `NormalizedDocumentCache`.
 */
export function buildStagedNormalizedDocument(options: {
	readonly targetPath: string;
	readonly markdown: string;
	readonly frontmatter: Readonly<Record<string, unknown>>;
	readonly referenceTimeMs: number;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly existingDoc?: NormalizedDocument | null | undefined;
	readonly resolveLinkPath?: ResolveLinkPathFn | undefined;
}): NormalizedDocument {
	const {
		targetPath,
		markdown,
		frontmatter,
		referenceTimeMs,
		resolvedConfig,
		existingDoc,
		resolveLinkPath,
	} = options;

	const parseRes = parseInlineDocument(markdown);
	const bodyScan = scanNoteBody(markdown);
	const { lines, excludedRanges, inlineComments } = parseRes.scan;

	const headings: NonNullable<ObsidianMetadataCacheInput['headings']>[number][] = [];
	const tags: NonNullable<ObsidianMetadataCacheInput['tags']>[number][] = [];
	const links: NonNullable<ObsidianMetadataCacheInput['links']>[number][] = [];
	const embeds: NonNullable<ObsidianMetadataCacheInput['embeds']>[number][] = [];
	const blocks: Record<string, { readonly id: string; readonly position: ObsidianPosInput }> = {};

	let exclIdx = 0;
	let commentIdx = 0;

	for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
		const line = lines[lineIdx]!;
		while (exclIdx < excludedRanges.length && excludedRanges[exclIdx]!.to <= line.from) {
			exclIdx++;
		}
		let blockExcluded = false;
		const maskedSpans: Array<readonly [number, number]> = [];
		for (let e = exclIdx; e < excludedRanges.length && excludedRanges[e]!.from < line.to; e++) {
			const ex = excludedRanges[e]!;
			if (ex.to <= line.from) continue;
			if (ex.kind !== 'inline-code') {
				blockExcluded = true;
				break;
			}
			maskedSpans.push([Math.max(line.from, ex.from), Math.min(line.to, ex.to)]);
		}
		while (
			commentIdx < inlineComments.length &&
			inlineComments[commentIdx]!.lineIndex < lineIdx
		) {
			commentIdx++;
		}
		while (
			commentIdx < inlineComments.length &&
			inlineComments[commentIdx]!.lineIndex === lineIdx
		) {
			const c = inlineComments[commentIdx]!;
			maskedSpans.push([c.from, c.to]);
			commentIdx++;
		}
		if (blockExcluded || line.from === line.to) {
			continue;
		}

		const rawLine = markdown.slice(line.from, line.to);
		const headingMatch = ATX_HEADING_RE.exec(rawLine);
		if (headingMatch) {
			headings.push({
				heading: (headingMatch[2] ?? '').trim(),
				level: headingMatch[1]!.length,
				position: makeLinePos(line, line.from, line.to),
			});
		}

		const maskedLine = maskUtf16Ranges(
			rawLine,
			maskedSpans.map(([mFrom, mTo]) => [mFrom - line.from, mTo - line.from] as const),
		);

		WIKILINK_OR_EMBED_RE.lastIndex = 0;
		const linkSpansOnLine: Array<readonly [number, number]> = [];
		let wlMatch: RegExpExecArray | null;
		while ((wlMatch = WIKILINK_OR_EMBED_RE.exec(maskedLine)) !== null) {
			const isEmbed = wlMatch[1] === '!';
			const inner = wlMatch[2]!;
			const pipeIdx = inner.indexOf('|');
			const linkTarget = (pipeIdx === -1 ? inner : inner.slice(0, pipeIdx)).trim();
			const displayText = pipeIdx === -1 ? undefined : inner.slice(pipeIdx + 1).trim();
			const absStart = line.from + wlMatch.index;
			const absEnd = absStart + wlMatch[0].length;
			linkSpansOnLine.push([wlMatch.index, wlMatch.index + wlMatch[0].length]);
			if (linkTarget.length > 0) {
				const item = {
					link: linkTarget,
					...(displayText !== undefined ? { displayText } : {}),
					position: makeLinePos(line, absStart, absEnd),
				};
				if (isEmbed) embeds.push(item);
				else links.push(item);
			}
		}

		const tagScanLine = maskUtf16Ranges(maskedLine, linkSpansOnLine);

		INLINE_TAG_RE.lastIndex = 0;
		let tagMatch: RegExpExecArray | null;
		while ((tagMatch = INLINE_TAG_RE.exec(tagScanLine)) !== null) {
			const tagName = tagMatch[1]!;
			const hashRelIdx = tagMatch.index + tagMatch[0].length - tagName.length - 1;
			const absStart = line.from + hashRelIdx;
			const absEnd = absStart + 1 + tagName.length;
			tags.push({
				tag: `#${tagName}`,
				position: makeLinePos(line, absStart, absEnd),
			});
		}

		const blkMatch = BLOCK_ID_RE.exec(maskedLine);
		if (blkMatch && !headingMatch) {
			const id = blkMatch[1]!;
			blocks[id] = {
				id,
				position: makeLinePos(line, line.from, line.to),
			};
		}
	}

	const fileInput = buildFileInputForStagedNote(
		targetPath,
		markdown.length,
		referenceTimeMs,
		existingDoc,
	);
	const doc = normalizeObsidianMetadata(
		fileInput,
		{
			frontmatter,
			...(headings.length > 0 ? { headings } : {}),
			...(tags.length > 0 ? { tags } : {}),
			...(links.length > 0 ? { links } : {}),
			...(embeds.length > 0 ? { embeds } : {}),
			...(Object.keys(blocks).length > 0 ? { blocks } : {}),
		},
		resolvedConfig,
		bodyScan.inlineProperties,
		resolveLinkPath,
		bodyScan.tasks,
	);
	doc.backlinks = existingDoc?.backlinks ?? EMPTY_FROZEN_ARRAY;
	doc.mentions = existingDoc?.mentions ?? EMPTY_FROZEN_ARRAY;
	return deepFreeze(doc);
}
