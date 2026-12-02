import {
	createNormalizedFileInfo,
	getInternalFileEpochMs,
	resolveObsidianFileExtension,
	resolveObsidianFileName,
	setInternalFileEpochMs,
	validateFileStat,
	type ObsidianFileInput,
	type ResolveLinkPathFn,
} from './metadata-normalizer';
import { forwardRawLinkInputs, getRawLinkInputs, rebindOriginTarget } from './origin-resolver';
import { forwardDocumentSpanTable } from './span-table';
import { computeCoreDigest, computeLocationsDigest, forwardPropertiesMemo } from './stage0-digests';
import { formatEpochMsToMinuteIso } from './temporal';
import type {
	DocumentDiagnostic,
	NormalizedBlock,
	NormalizedDocument,
	NormalizedFileInfo,
	NormalizedHeading,
	NormalizedLink,
	NormalizedTask,
	PropertyOccurrence,
	ResolvedEngineConfig,
} from './types';

function formatCanonicalLinkTarget(base: string, subpath: string): string {
	return subpath.startsWith('^') ? `${base}#${subpath}` : `${base}${subpath}`;
}

function splitRawLinkTarget(
	rawLink: string | undefined,
	item: NormalizedLink,
	sourcePath: string,
): { readonly isSelf: boolean; readonly rawTarget: string } {
	if (rawLink !== undefined) {
		if (rawLink.length > 0 && (rawLink[0] === '#' || rawLink[0] === '^')) {
			return { isSelf: true, rawTarget: sourcePath };
		}
		const targetLen = rawLink.length - item.subpath.length;
		return {
			isSelf: false,
			rawTarget:
				item.subpath.length > 0 && targetLen >= 0 ? rawLink.slice(0, targetLen) : rawLink,
		};
	}
	// Fallback for synthetic fixtures created without normalizeObsidianMetadata
	const canonicalSubpath = item.subpath.startsWith('^') ? `#${item.subpath}` : item.subpath;
	if (
		canonicalSubpath.length > 0 &&
		item.path === sourcePath &&
		item.target === `${sourcePath}${canonicalSubpath}`
	) {
		return { isSelf: false, rawTarget: sourcePath };
	}
	const baseTarget =
		canonicalSubpath.length > 0 && item.target.endsWith(canonicalSubpath)
			? item.target.slice(0, item.target.length - canonicalSubpath.length)
			: item.target;
	return { isSelf: false, rawTarget: item.path ?? baseTarget };
}

function rebindLinksOnly(
	items: readonly NormalizedLink[],
	sourcePath: string,
	resolveLinkPath: ResolveLinkPathFn | undefined,
): { readonly items: readonly NormalizedLink[]; readonly changed: boolean } {
	if (items.length === 0) {
		return { items, changed: false };
	}
	const rawLinks = getRawLinkInputs(items);
	let next: NormalizedLink[] | null = null;

	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		const { isSelf, rawTarget } = splitRawLinkTarget(rawLinks?.[i], item, sourcePath);
		const path = isSelf
			? sourcePath
			: resolveLinkPath
				? resolveLinkPath(rawTarget, sourcePath)
				: null;
		const target = formatCanonicalLinkTarget(path ?? rawTarget, item.subpath);

		if (path !== item.path || target !== item.target) {
			if (next === null) {
				next = items.slice(0, i);
			}
			next.push({
				target,
				path,
				subpath: item.subpath,
				label: item.label,
				source: item.source,
				property: item.property,
				origin: item.origin,
			});
		} else if (next !== null) {
			next.push(item);
		}
	}

	if (next !== null) {
		forwardRawLinkInputs(items, next);
		return { items: next, changed: true };
	}
	return { items, changed: false };
}

function rebindMovedLinks(
	items: readonly NormalizedLink[],
	oldSourcePath: string,
	newSourcePath: string,
	resolveLinkPath: ResolveLinkPathFn | undefined,
	rebindOrigin: (prevOrigin: string) => string,
): readonly NormalizedLink[] {
	if (items.length === 0) {
		return items;
	}
	const rawLinks = getRawLinkInputs(items);
	let next: NormalizedLink[] | null = null;

	for (let i = 0; i < items.length; i++) {
		const item = items[i]!;
		const { isSelf, rawTarget: prevRawTarget } = splitRawLinkTarget(
			rawLinks?.[i],
			item,
			oldSourcePath,
		);
		const rawTarget = isSelf ? newSourcePath : prevRawTarget;
		const path = isSelf
			? newSourcePath
			: resolveLinkPath
				? resolveLinkPath(rawTarget, newSourcePath)
				: null;
		const target = formatCanonicalLinkTarget(path ?? rawTarget, item.subpath);
		const origin = rebindOrigin(item.origin);

		if (path !== item.path || target !== item.target || origin !== item.origin) {
			if (next === null) {
				next = items.slice(0, i);
			}
			next.push({
				target,
				path,
				subpath: item.subpath,
				label: item.label,
				source: item.source,
				property: item.property,
				origin,
			});
		} else if (next !== null) {
			next.push(item);
		}
	}

	if (next !== null) {
		forwardRawLinkInputs(items, next);
		return next;
	}
	return items;
}

function rebindLocationTuples(
	tuples: readonly string[],
	rebindOrigin: (prevOrigin: string) => string,
): readonly string[] {
	if (tuples.length === 0) {
		return tuples;
	}
	const next = tuples.slice();
	let changed = false;
	for (let i = 2; i < next.length; i += 3) {
		const prevOrigin = next[i]!;
		const rebound = rebindOrigin(prevOrigin);
		if (rebound !== prevOrigin) {
			next[i] = rebound;
			changed = true;
		}
	}
	return changed ? next : tuples;
}

/**
 * Incrementally re-evaluates `path` and `target` on `prevDoc.links` and `prevDoc.embeds`
 * for an unmoved note whose intrinsic metadata, body scan, stats, and engine config
 * are unchanged.
 */
export function rebindDocumentLinks(
	prevDoc: NormalizedDocument,
	sourcePath: string,
	resolveLinkPath?: ResolveLinkPathFn,
): NormalizedDocument {
	const reboundLinks = rebindLinksOnly(prevDoc.links, sourcePath, resolveLinkPath);
	const reboundEmbeds = rebindLinksOnly(prevDoc.embeds, sourcePath, resolveLinkPath);
	if (!reboundLinks.changed && !reboundEmbeds.changed) {
		return prevDoc;
	}

	const coreDigest = computeCoreDigest({
		file: prevDoc.file,
		aliases: prevDoc.aliases,
		tags: prevDoc.tags,
		cssclasses: prevDoc.cssclasses,
		headings: prevDoc.headings,
		links: reboundLinks.items,
		embeds: reboundEmbeds.items,
		blocks: prevDoc.blocks,
		tasks: prevDoc.tasks,
		propertyOccurrences: prevDoc.propertyOccurrences,
	});

	const nextDoc: NormalizedDocument = {
		normalizationFingerprint: prevDoc.normalizationFingerprint,
		file: prevDoc.file,
		aliases: prevDoc.aliases,
		tags: prevDoc.tags,
		cssclasses: prevDoc.cssclasses,
		headings: prevDoc.headings,
		links: reboundLinks.items,
		embeds: reboundEmbeds.items,
		blocks: prevDoc.blocks,
		tasks: prevDoc.tasks,
		propertyOccurrences: prevDoc.propertyOccurrences,
		aliasLocationTuples: prevDoc.aliasLocationTuples,
		tagLocationTuples: prevDoc.tagLocationTuples,
		coreDigest,
		locationsDigest: prevDoc.locationsDigest,
		topologyDigest: prevDoc.topologyDigest,
		diagnostics: prevDoc.diagnostics,
	};
	forwardDocumentSpanTable(prevDoc, nextDoc);
	return nextDoc;
}

/**
 * Incrementally rebinds a `NormalizedDocument` after a `TFile` move/rename (or `stat`-only
 * update) when its `CachedMetadata` object, `BodyScanCache` revision, and engine config
 * fingerprint are unchanged.
 */
export function rebindMovedDocument(
	prevDoc: NormalizedDocument,
	tfile: ObsidianFileInput,
	resolvedConfig: ResolvedEngineConfig,
	resolveLinkPath?: ResolveLinkPathFn,
): NormalizedDocument {
	const { ctime, mtime, size } = validateFileStat(tfile);
	const { timeZone, normalizationFingerprint } = resolvedConfig;

	const prevEpochs = getInternalFileEpochMs(prevDoc.file);
	const created =
		prevEpochs?.ctime === ctime
			? prevDoc.file.created
			: formatEpochMsToMinuteIso(ctime, timeZone);
	const modified =
		prevEpochs?.mtime === mtime
			? prevDoc.file.modified
			: formatEpochMsToMinuteIso(mtime, timeZone);

	const nextName = resolveObsidianFileName(tfile);
	const nextExtension = resolveObsidianFileExtension(tfile);
	const file: NormalizedFileInfo = createNormalizedFileInfo({
		path: tfile.path,
		parent: tfile.parent?.path && tfile.parent.path !== '/' ? tfile.parent.path : '',
		name: nextName,
		basename: tfile.basename,
		extension: nextExtension,
		created,
		modified,
		size,
	});
	setInternalFileEpochMs(file, { ctime, mtime });

	const oldPath = prevDoc.file.path;
	const oldBasename = prevDoc.file.basename;
	const pathMoved = oldPath !== tfile.path;
	const basenameChanged =
		oldBasename !== tfile.basename ||
		prevDoc.file.name !== nextName ||
		prevDoc.file.extension !== nextExtension;

	if (!pathMoved && !basenameChanged) {
		const reboundLinks = rebindLinksOnly(prevDoc.links, tfile.path, resolveLinkPath);
		const reboundEmbeds = rebindLinksOnly(prevDoc.embeds, tfile.path, resolveLinkPath);
		const coreDigest = computeCoreDigest({
			file,
			aliases: prevDoc.aliases,
			tags: prevDoc.tags,
			cssclasses: prevDoc.cssclasses,
			headings: prevDoc.headings,
			links: reboundLinks.items,
			embeds: reboundEmbeds.items,
			blocks: prevDoc.blocks,
			tasks: prevDoc.tasks,
			propertyOccurrences: prevDoc.propertyOccurrences,
		});
		const nextDoc: NormalizedDocument = {
			normalizationFingerprint,
			file,
			aliases: prevDoc.aliases,
			tags: prevDoc.tags,
			cssclasses: prevDoc.cssclasses,
			headings: prevDoc.headings,
			links: reboundLinks.items,
			embeds: reboundEmbeds.items,
			blocks: prevDoc.blocks,
			tasks: prevDoc.tasks,
			propertyOccurrences: prevDoc.propertyOccurrences,
			aliasLocationTuples: prevDoc.aliasLocationTuples,
			tagLocationTuples: prevDoc.tagLocationTuples,
			coreDigest,
			locationsDigest: prevDoc.locationsDigest,
			topologyDigest: prevDoc.topologyDigest,
			diagnostics: prevDoc.diagnostics,
		};
		forwardDocumentSpanTable(prevDoc, nextDoc);
		return nextDoc;
	}

	const originMemo = new Map<string, string>([[oldPath, tfile.path]]);
	const rebindOrigin = (prevOrigin: string): string => {
		if (!pathMoved) return prevOrigin;
		const hit = originMemo.get(prevOrigin);
		if (hit !== undefined) return hit;
		const rebound = rebindOriginTarget(prevOrigin, oldPath, tfile.path);
		originMemo.set(prevOrigin, rebound);
		return rebound;
	};

	const aliasLocationTuples = pathMoved
		? rebindLocationTuples(prevDoc.aliasLocationTuples, rebindOrigin)
		: prevDoc.aliasLocationTuples;
	const tagLocationTuples = pathMoved
		? rebindLocationTuples(prevDoc.tagLocationTuples, rebindOrigin)
		: prevDoc.tagLocationTuples;

	const headings: readonly NormalizedHeading[] =
		!pathMoved || prevDoc.headings.length === 0
			? prevDoc.headings
			: prevDoc.headings.map((h) => ({
					text: h.text,
					level: h.level,
					origin: rebindOrigin(h.origin),
				}));

	const links = pathMoved
		? rebindMovedLinks(prevDoc.links, oldPath, tfile.path, resolveLinkPath, rebindOrigin)
		: rebindLinksOnly(prevDoc.links, tfile.path, resolveLinkPath).items;
	const embeds = pathMoved
		? rebindMovedLinks(prevDoc.embeds, oldPath, tfile.path, resolveLinkPath, rebindOrigin)
		: rebindLinksOnly(prevDoc.embeds, tfile.path, resolveLinkPath).items;

	const blocks: readonly NormalizedBlock[] =
		!pathMoved || prevDoc.blocks.length === 0
			? prevDoc.blocks
			: prevDoc.blocks.map((b) => ({
					id: b.id,
					origin: rebindOrigin(b.origin),
				}));

	const tasks: readonly NormalizedTask[] =
		!pathMoved || prevDoc.tasks.length === 0
			? prevDoc.tasks
			: prevDoc.tasks.map((t) => ({
					...t,
					origin: rebindOrigin(t.origin),
				}));

	const propertyOccurrences: readonly PropertyOccurrence[] =
		!pathMoved || prevDoc.propertyOccurrences.length === 0
			? prevDoc.propertyOccurrences
			: prevDoc.propertyOccurrences.map((occ) => ({
					...occ,
					origin: rebindOrigin(occ.origin),
				}));
	forwardPropertiesMemo(prevDoc.propertyOccurrences, propertyOccurrences);

	const diagnostics: readonly DocumentDiagnostic[] =
		prevDoc.diagnostics.length === 0
			? prevDoc.diagnostics
			: prevDoc.diagnostics.map((d) => ({
					...d,
					filePath: tfile.path,
					fileBasename: tfile.basename,
				}));

	const coreDigest = computeCoreDigest({
		file,
		aliases: prevDoc.aliases,
		tags: prevDoc.tags,
		cssclasses: prevDoc.cssclasses,
		headings,
		links,
		embeds,
		blocks,
		tasks,
		propertyOccurrences,
	});
	const locationsDigest = pathMoved
		? computeLocationsDigest(aliasLocationTuples, tagLocationTuples, propertyOccurrences)
		: prevDoc.locationsDigest;

	const nextDoc: NormalizedDocument = {
		normalizationFingerprint,
		file,
		aliases: prevDoc.aliases,
		tags: prevDoc.tags,
		cssclasses: prevDoc.cssclasses,
		headings,
		links,
		embeds,
		blocks,
		tasks,
		propertyOccurrences,
		aliasLocationTuples,
		tagLocationTuples,
		coreDigest,
		locationsDigest,
		topologyDigest: prevDoc.topologyDigest,
		diagnostics,
	};
	forwardDocumentSpanTable(prevDoc, nextDoc);
	return nextDoc;
}
