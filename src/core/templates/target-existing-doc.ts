import { deepFreeze } from '@core/cache/deep-freeze';
import {
	buildVaultFrontmatterEvalOverlay,
	computeCoreDigest,
	computeLocationsDigest,
	computeTopologyDigest,
	EMPTY_FROZEN_ARRAY,
	getDocumentSpanTable,
	getInternalFileEpochMs,
	getRawLinkInputs,
	NO_SPAN_OFFSET,
	normalizeObsidianMetadata,
	packSpanPairs,
	setDocumentSpanTable,
	setRawLinkInputs,
	type DocumentDiagnostic,
	type NormalizedDocument,
	type NormalizedLink,
	type ObsidianFileInput,
	type PropertyOccurrence,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';
import { mergeFrontmatterOnlyFromDocument } from './frontmatter-cloner';

/**
 * Overlays staged `{% frontmatter %}` entries onto an existing (or earlier-staged) `TargetNote`'s
 * `NormalizedDocument` while preserving all non-frontmatter body occurrences, tags, aliases,
 * inline links, headings, embeds, blocks, tasks, `file` stats/epochs, spatial spans, and `backlinks`.
 */
export function overlayFrontmatterOnExistingDocument(
	existingDoc: NormalizedDocument,
	stagedFrontmatterSnapshot: Readonly<Record<string, unknown>>,
	hasFrontmatterMutations: boolean,
	resolvedConfig: ResolvedEngineConfig,
	resolveLinkPath?: ResolveLinkPathFn,
): NormalizedDocument {
	if (!hasFrontmatterMutations) {
		return existingDoc;
	}

	const mergedFm: Record<string, unknown> = {};
	const clonedContainers = new Set<Record<string, unknown>>();
	mergeFrontmatterOnlyFromDocument(
		mergedFm,
		clonedContainers,
		existingDoc,
		resolvedConfig.propertyTypes,
	);
	for (const key of Object.keys(stagedFrontmatterSnapshot)) {
		mergedFm[key] = stagedFrontmatterSnapshot[key];
	}

	const epochs = getInternalFileEpochMs(existingDoc.file) ?? { ctime: 0, mtime: 0 };
	const fileInput: ObsidianFileInput = {
		path: existingDoc.file.path,
		name: existingDoc.file.name,
		basename: existingDoc.file.basename,
		extension: existingDoc.file.extension,
		parent: existingDoc.file.parent.length > 0 ? { path: existingDoc.file.parent } : null,
		stat: {
			ctime: epochs.ctime,
			mtime: epochs.mtime,
			size: existingDoc.file.size,
		},
	};

	const fmDoc = normalizeObsidianMetadata(
		fileInput,
		{ frontmatter: mergedFm },
		resolvedConfig,
		[],
		resolveLinkPath,
	);

	const oldTable = getDocumentSpanTable(existingDoc);
	const readOldPair = (slot: number): readonly [number, number] | null => {
		if (slot * 2 + 1 >= oldTable.length) return null;
		const start = oldTable[slot * 2]!;
		const end = oldTable[slot * 2 + 1]!;
		return start === NO_SPAN_OFFSET || end === NO_SPAN_OFFSET ? null : [start, end];
	};

	let slotBase = 0;
	const copyStage1Spans = (count: number): Array<readonly [number, number] | null> => {
		const out: Array<readonly [number, number] | null> = [];
		for (let i = 0; i < count; i++) {
			out.push(readOldPair(slotBase + i));
		}
		slotBase += count;
		return out;
	};

	const headingSpans = copyStage1Spans(existingDoc.headings.length);
	const blockSpans = copyStage1Spans(existingDoc.blocks.length);
	const taskSpans = copyStage1Spans(existingDoc.tasks.length);

	const linksBuf: NormalizedLink[] = [...fmDoc.links];
	const linkSpans: Array<readonly [number, number] | null> = fmDoc.links.map(() => null);
	const fmRawLinks = getRawLinkInputs(fmDoc.links);
	const oldRawLinks = getRawLinkInputs(existingDoc.links);
	const rawLinkStrings: string[] = [];
	let canPreserveRawLinks =
		(fmDoc.links.length === 0 || fmRawLinks !== undefined) &&
		(existingDoc.links.length === 0 || oldRawLinks !== undefined);
	if (canPreserveRawLinks && fmRawLinks) {
		rawLinkStrings.push(...fmRawLinks);
	}
	for (let i = 0; i < existingDoc.links.length; i++) {
		const lnk = existingDoc.links[i]!;
		const pair = readOldPair(slotBase + i);
		if (lnk.source !== 'frontmatter') {
			linksBuf.push(lnk);
			linkSpans.push(pair);
			if (canPreserveRawLinks) {
				const raw = oldRawLinks?.[i];
				if (raw !== undefined) rawLinkStrings.push(raw);
				else canPreserveRawLinks = false;
			}
		}
	}
	slotBase += existingDoc.links.length;

	const embedSpans = copyStage1Spans(existingDoc.embeds.length);

	const aliasTuplesBuf: string[] = [...fmDoc.aliasLocationTuples];
	const aliasSpans: Array<readonly [number, number] | null> = Array.from(
		{ length: Math.floor(fmDoc.aliasLocationTuples.length / 3) },
		() => null,
	);
	const oldAliasCount = Math.floor(existingDoc.aliasLocationTuples.length / 3);
	for (let i = 0; i < oldAliasCount; i++) {
		const src = existingDoc.aliasLocationTuples[i * 3 + 1]!;
		if (src !== 'frontmatter') {
			aliasTuplesBuf.push(
				existingDoc.aliasLocationTuples[i * 3]!,
				src,
				existingDoc.aliasLocationTuples[i * 3 + 2]!,
			);
			aliasSpans.push(readOldPair(slotBase + i));
		}
	}
	slotBase += oldAliasCount;

	const tagTuplesBuf: string[] = [...fmDoc.tagLocationTuples];
	const tagSpans: Array<readonly [number, number] | null> = Array.from(
		{ length: Math.floor(fmDoc.tagLocationTuples.length / 3) },
		() => null,
	);
	const oldTagCount = Math.floor(existingDoc.tagLocationTuples.length / 3);
	for (let i = 0; i < oldTagCount; i++) {
		const src = existingDoc.tagLocationTuples[i * 3 + 1]!;
		if (src !== 'frontmatter') {
			tagTuplesBuf.push(
				existingDoc.tagLocationTuples[i * 3]!,
				src,
				existingDoc.tagLocationTuples[i * 3 + 2]!,
			);
			tagSpans.push(readOldPair(slotBase + i));
		}
	}
	slotBase += oldTagCount;

	const propOccsBuf: PropertyOccurrence[] = [...fmDoc.propertyOccurrences];
	const propSpans: Array<readonly [number, number] | null> = fmDoc.propertyOccurrences.map(
		() => null,
	);
	const oldToNewOccIdx = new Map<number, number>();
	for (let i = 0; i < existingDoc.propertyOccurrences.length; i++) {
		const occ = existingDoc.propertyOccurrences[i]!;
		if (occ.source !== 'frontmatter') {
			oldToNewOccIdx.set(i, propOccsBuf.length);
			propOccsBuf.push(occ);
			propSpans.push(readOldPair(slotBase + i));
		}
	}

	const diagsBuf: DocumentDiagnostic[] = [...fmDoc.diagnostics];
	for (const diag of existingDoc.diagnostics) {
		const mappedIdx = oldToNewOccIdx.get(diag.occurrenceIndex);
		if (mappedIdx !== undefined) {
			diagsBuf.push({ ...diag, occurrenceIndex: mappedIdx });
		}
	}

	const aliasSet = new Set<string>();
	for (let i = 0; i + 2 < aliasTuplesBuf.length; i += 3) {
		aliasSet.add(aliasTuplesBuf[i]!);
	}
	const tagSet = new Set<string>();
	for (let i = 0; i + 2 < tagTuplesBuf.length; i += 3) {
		tagSet.add(tagTuplesBuf[i]!);
	}

	const links: readonly NormalizedLink[] = linksBuf.length === 0 ? EMPTY_FROZEN_ARRAY : linksBuf;
	if (links.length > 0 && canPreserveRawLinks && rawLinkStrings.length === links.length) {
		setRawLinkInputs(links, rawLinkStrings);
	}
	const aliases: readonly string[] =
		aliasSet.size === 0 ? EMPTY_FROZEN_ARRAY : Array.from(aliasSet);
	const tags: readonly string[] =
		tagSet.size === 0 ? EMPTY_FROZEN_ARRAY : Array.from(tagSet).sort();
	const aliasLocationTuples: readonly string[] =
		aliasTuplesBuf.length === 0 ? EMPTY_FROZEN_ARRAY : aliasTuplesBuf;
	const tagLocationTuples: readonly string[] =
		tagTuplesBuf.length === 0 ? EMPTY_FROZEN_ARRAY : tagTuplesBuf;
	let propertyOccurrences: readonly PropertyOccurrence[] =
		propOccsBuf.length === 0 ? EMPTY_FROZEN_ARRAY : propOccsBuf;
	let diagnostics: readonly DocumentDiagnostic[] =
		diagsBuf.length === 0 ? EMPTY_FROZEN_ARRAY : diagsBuf;

	const spanTable = packSpanPairs([
		...headingSpans,
		...blockSpans,
		...taskSpans,
		...linkSpans,
		...embedSpans,
		...aliasSpans,
		...tagSpans,
		...propSpans,
	]);

	// Apply one-way Rung-2 frontmatter -> inline property type propagation when staged frontmatter sets a key's type.
	const preOverlayDoc: NormalizedDocument = {
		...existingDoc,
		aliases,
		tags,
		cssclasses: fmDoc.cssclasses,
		links,
		propertyOccurrences,
		aliasLocationTuples,
		tagLocationTuples,
		diagnostics,
	};
	const propagated = buildVaultFrontmatterEvalOverlay([preOverlayDoc], resolvedConfig)?.get(
		preOverlayDoc,
	);
	if (propagated !== undefined) {
		propertyOccurrences = propagated.propertyOccurrences;
		diagnostics = propagated.diagnostics;
	}

	const kindCounts: readonly [number, number, number, number, number, number, number, number] = [
		existingDoc.headings.length,
		existingDoc.blocks.length,
		existingDoc.tasks.length,
		links.length,
		existingDoc.embeds.length,
		Math.floor(aliasLocationTuples.length / 3),
		Math.floor(tagLocationTuples.length / 3),
		propertyOccurrences.length,
	];

	const combined: NormalizedDocument = {
		normalizationFingerprint: fmDoc.normalizationFingerprint,
		file: existingDoc.file,
		aliases,
		tags,
		cssclasses: fmDoc.cssclasses,
		headings: existingDoc.headings,
		links,
		embeds: existingDoc.embeds,
		blocks: existingDoc.blocks,
		tasks: existingDoc.tasks,
		propertyOccurrences,
		aliasLocationTuples,
		tagLocationTuples,
		coreDigest: computeCoreDigest({
			file: existingDoc.file,
			aliases,
			tags,
			cssclasses: fmDoc.cssclasses,
			headings: existingDoc.headings,
			links,
			embeds: existingDoc.embeds,
			blocks: existingDoc.blocks,
			tasks: existingDoc.tasks,
			propertyOccurrences,
		}),
		locationsDigest: computeLocationsDigest(
			aliasLocationTuples,
			tagLocationTuples,
			propertyOccurrences,
		),
		topologyDigest: computeTopologyDigest(spanTable, kindCounts),
		diagnostics,
		backlinks: existingDoc.backlinks ?? EMPTY_FROZEN_ARRAY,
		mentions: existingDoc.mentions ?? EMPTY_FROZEN_ARRAY,
	};
	setDocumentSpanTable(combined, spanTable);
	return deepFreeze(combined);
}
