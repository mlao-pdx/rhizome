import { computeTaskHalfOpenDurationDays } from '../scanner/task-date-duration';
import type { ExtractedTaskInput } from '../scanner/task-extractor';
import {
	createNormalizedFileInfo,
	getInternalFileEpochMs,
	type InlinePropertyInput,
	type NormalizedFileInfoFields,
	type ObsidianFileInput,
	type ObsidianLinkCacheInput,
	type ObsidianLocInput,
	type ObsidianMetadataCacheInput,
	type ObsidianPosInput,
	resolveObsidianFileExtension,
	resolveObsidianFileName,
	type ResolveLinkPathFn,
	setInternalFileEpochMs,
	validateFileStat,
} from './metadata-normalizer-file';
import { normalizeLinksAndEmbeds } from './metadata-normalizer-links';
import { normalizeOccurrencesAndScopes } from './metadata-normalizer-occurrences';
import { createOriginTargetResolver, resolveOriginTarget } from './origin-resolver';
import {
	computeTopologyDigest,
	extractValidSpan,
	packSpanPairs,
	setDocumentSpanTable,
} from './span-table';
import { computeCoreDigest, computeLocationsDigest } from './stage0-digests';
import { formatEpochMsToMinuteIso } from './temporal';
import {
	EMPTY_FROZEN_ARRAY,
	type NormalizedBlock,
	type NormalizedDocument,
	type NormalizedFileInfo,
	type NormalizedHeading,
	type NormalizedTask,
	type PropertyTypeRegistry,
	type ResolvedEngineConfig,
} from './types';

export type {
	ExtractedTaskInput,
	InlinePropertyInput,
	NormalizedFileInfoFields,
	ObsidianFileInput,
	ObsidianLinkCacheInput,
	ObsidianLocInput,
	ObsidianMetadataCacheInput,
	ObsidianPosInput,
	ResolveLinkPathFn,
};
export {
	createNormalizedFileInfo,
	createOriginTargetResolver,
	getInternalFileEpochMs,
	resolveObsidianFileExtension,
	resolveObsidianFileName,
	resolveOriginTarget,
	setInternalFileEpochMs,
	validateFileStat,
};

function clampHeadingLevel(rawLevel: number): 1 | 2 | 3 | 4 | 5 | 6 {
	return (Number.isFinite(rawLevel) ? Math.min(6, Math.max(1, Math.trunc(rawLevel))) : 1) as
		1 | 2 | 3 | 4 | 5 | 6;
}

/**
 * Normalizes an Obsidian `TFile`, `CachedMetadata`, inline properties, and extracted tasks
 * into a lean Stage-0 `NormalizedDocument` with precomputed `(coreDigest, locationsDigest, topologyDigest)`
 * and packed UTF-16 `spanTable`.
 */
export function normalizeObsidianMetadata(
	tfile: ObsidianFileInput,
	cache: ObsidianMetadataCacheInput | null,
	resolvedConfig: ResolvedEngineConfig,
	inlineProperties: readonly InlinePropertyInput[] = [],
	resolveLinkPath?: ResolveLinkPathFn,
	extractedTasks: readonly ExtractedTaskInput[] = [],
	inferredFrontmatterTypes?: Readonly<PropertyTypeRegistry>,
): NormalizedDocument {
	const { ctime, mtime, size } = validateFileStat(tfile);
	const { timeZone, propertyTypes, normalizationFingerprint } = resolvedConfig;

	const originResolver = createOriginTargetResolver(tfile.path, cache?.blocks, cache?.headings);

	let maxObservedOffset = size;
	const observeSpan = (pair: readonly [number, number] | null): void => {
		if (pair !== null && pair[1] > maxObservedOffset) {
			maxObservedOffset = pair[1];
		}
	};

	const occAndScopes = normalizeOccurrencesAndScopes(
		tfile.path,
		tfile.basename,
		cache,
		resolvedConfig,
		inlineProperties,
		inferredFrontmatterTypes,
		originResolver,
		observeSpan,
	);

	const { links, linkSpanPairs, embeds, embedSpanPairs } = normalizeLinksAndEmbeds(
		tfile.path,
		cache,
		propertyTypes,
		originResolver,
		resolveLinkPath,
		occAndScopes.inlineAttributions,
		occAndScopes.positionedInlineAttributions,
		observeSpan,
	);

	const blocksBuf: NormalizedBlock[] = [];
	const blockSpanPairs: Array<readonly [number, number] | null> = [];
	for (const b of Object.values(cache?.blocks ?? {})) {
		const cleanedId = b.id.replace(/^\^+/, '');
		if (cleanedId.length > 0) {
			blocksBuf.push({
				id: cleanedId,
				origin: originResolver.forBlock(cleanedId),
			});
			const blkSpan = extractValidSpan(b.position);
			observeSpan(blkSpan);
			blockSpanPairs.push(blkSpan);
		}
	}

	const tasksBuf: NormalizedTask[] = [];
	const taskSpanPairs: Array<readonly [number, number] | null> = [];
	for (let i = 0; i < extractedTasks.length; i++) {
		const t = extractedTasks[i]!;
		const cleanedTaskBlockId = t.blockId ? t.blockId.replace(/^\^+/, '') : '';
		const taskOrigin =
			cleanedTaskBlockId.length > 0
				? originResolver.forBlock(cleanedTaskBlockId)
				: originResolver.resolve(t.position);

		tasksBuf.push({
			text: t.text,
			status: t.status,
			symbol: t.symbol,
			done: t.done,
			cancelled: t.cancelled,
			priority: t.priority,
			planned: t.planned,
			started: t.started,
			due: t.due,
			ended: t.ended,
			duration:
				t.duration ?? computeTaskHalfOpenDurationDays(t.planned, t.started, t.due, t.ended),
			effort: t.effort,
			recurrence: t.recurrence,
			created: t.created,
			modified: t.modified,
			id: t.id,
			dependsOn: t.dependsOn.length === 0 ? EMPTY_FROZEN_ARRAY : [...t.dependsOn],
			blocked: false,
			tags: t.tags.length === 0 ? EMPTY_FROZEN_ARRAY : [...t.tags],
			origin: taskOrigin,
		});
		const taskSpan = extractValidSpan(t.position, t.subtreeEndOffset);
		observeSpan(taskSpan);
		taskSpanPairs.push(taskSpan);
	}

	const rawHeadings = cache?.headings ?? [];
	const headingsBuf: NormalizedHeading[] = [];
	const rawHeadingLineSpans: Array<readonly [number, number] | null> = [];
	for (let i = 0; i < rawHeadings.length; i++) {
		const h = rawHeadings[i]!;
		const level = clampHeadingLevel(h.level);
		headingsBuf.push({
			text: h.heading,
			level,
			origin: originResolver.forHeading(h.heading),
		});
		const hSpan = extractValidSpan(h.position);
		observeSpan(hSpan);
		rawHeadingLineSpans.push(hSpan);
	}

	const headingSectionSpanPairs: Array<readonly [number, number] | null> = [];
	for (let i = 0; i < headingsBuf.length; i++) {
		const hLineSpan = rawHeadingLineSpans[i]!;
		if (hLineSpan === null) {
			headingSectionSpanPairs.push(null);
			continue;
		}
		const hLevel = headingsBuf[i]!.level;
		const startOffset = hLineSpan[0];
		let sectionEnd = Math.max(hLineSpan[1], maxObservedOffset);
		for (let j = i + 1; j < headingsBuf.length; j++) {
			const nextSpan = rawHeadingLineSpans[j]!;
			if (
				nextSpan !== null &&
				nextSpan[0] >= startOffset &&
				headingsBuf[j]!.level <= hLevel
			) {
				sectionEnd = Math.max(hLineSpan[1], nextSpan[0]);
				break;
			}
		}
		headingSectionSpanPairs.push(
			extractValidSpan(
				{
					start: { line: 0, col: 0, offset: startOffset },
					end: { line: 0, col: 0, offset: sectionEnd },
				},
				sectionEnd,
			),
		);
	}

	const headings: readonly NormalizedHeading[] =
		headingsBuf.length === 0 ? EMPTY_FROZEN_ARRAY : headingsBuf;
	const blocks: readonly NormalizedBlock[] =
		blocksBuf.length === 0 ? EMPTY_FROZEN_ARRAY : blocksBuf;
	const tasks: readonly NormalizedTask[] = tasksBuf.length === 0 ? EMPTY_FROZEN_ARRAY : tasksBuf;

	const file: NormalizedFileInfo = createNormalizedFileInfo({
		path: tfile.path,
		parent: tfile.parent?.path && tfile.parent.path !== '/' ? tfile.parent.path : '',
		name: resolveObsidianFileName(tfile),
		basename: tfile.basename,
		extension: resolveObsidianFileExtension(tfile),
		created: formatEpochMsToMinuteIso(ctime, timeZone),
		modified: formatEpochMsToMinuteIso(mtime, timeZone),
		size,
	});
	setInternalFileEpochMs(file, { ctime, mtime });

	const spanTable = packSpanPairs([
		...headingSectionSpanPairs,
		...blockSpanPairs,
		...taskSpanPairs,
		...linkSpanPairs,
		...embedSpanPairs,
		...occAndScopes.aliasSpanPairs,
		...occAndScopes.tagSpanPairs,
		...occAndScopes.propertySpanPairs,
	]);

	const kindCounts: readonly [number, number, number, number, number, number, number, number] = [
		headings.length,
		blocks.length,
		tasks.length,
		links.length,
		embeds.length,
		Math.floor(occAndScopes.aliasLocationTuples.length / 3),
		Math.floor(occAndScopes.tagLocationTuples.length / 3),
		occAndScopes.propertyOccurrences.length,
	];

	const coreDigest = computeCoreDigest({
		file,
		aliases: occAndScopes.aliases,
		tags: occAndScopes.tags,
		cssclasses: occAndScopes.cssclasses,
		headings,
		links,
		embeds,
		blocks,
		tasks,
		propertyOccurrences: occAndScopes.propertyOccurrences,
	});
	const locationsDigest = computeLocationsDigest(
		occAndScopes.aliasLocationTuples,
		occAndScopes.tagLocationTuples,
		occAndScopes.propertyOccurrences,
	);
	const topologyDigest = computeTopologyDigest(spanTable, kindCounts);

	const doc: NormalizedDocument = {
		normalizationFingerprint,
		file,
		aliases: occAndScopes.aliases,
		tags: occAndScopes.tags,
		cssclasses: occAndScopes.cssclasses,
		headings,
		links,
		embeds,
		blocks,
		tasks,
		propertyOccurrences: occAndScopes.propertyOccurrences,
		aliasLocationTuples: occAndScopes.aliasLocationTuples,
		tagLocationTuples: occAndScopes.tagLocationTuples,
		coreDigest,
		locationsDigest,
		topologyDigest,
		diagnostics: occAndScopes.diagnostics,
	};
	setDocumentSpanTable(doc, spanTable);
	return doc;
}
