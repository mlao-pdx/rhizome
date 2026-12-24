import { type App, normalizePath, type TFile } from 'obsidian';
import { deepFreeze } from '@core/cache/deep-freeze';
import { EMPTY_PROSE_HIERARCHY_STATS, type ProseHierarchyStats } from '@core/scanner';
import {
	EMPTY_FROZEN_ARRAY,
	FORBIDDEN_KEYS,
	hasInternalRhizomeFlag,
	initEngineConfig,
	INTERNAL_RHIZOME_CODES,
	normalizeObsidianMetadata,
	type BacklinkRef,
	type DocumentEvaluationContext,
	type MentionRef,
	type NormalizedDocument,
	type PropertyTypeRegistry,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';
import { projectVaultQueryMatch, type VaultQueryMatch } from '@core/templates';
import type { LoggerPort } from '@ports/logger-port';
import {
	attachBacklinks,
	backlinkArraysEqual,
	copyWithBacklinks,
	isSnapshotSourcesUnchanged,
	projectBacklinks,
	projectBacklinksWithEntries,
	type BacklinkSnapshot,
	type CachedSnapshotSourceEntry,
} from './backlink-index';
import { markSensitive } from './logger-format';
import type { NormalizedDocumentCache } from './normalized-document-cache';
import { logEngineConfigFailure } from './vault-query-logging';
import {
	loadVaultPropertyTypes,
	mergePropertyTypes,
	resolveDefaultTimeZone,
	type VaultPropertyTypeStore,
} from './vault-property-type-store';

export const EMPTY_BACKLINKS: readonly BacklinkRef[] = EMPTY_FROZEN_ARRAY;
export const EMPTY_MENTIONS: readonly MentionRef[] = EMPTY_FROZEN_ARRAY;

export interface CachedMatchProjection {
	readonly match: VaultQueryMatch;
	sources: ReadonlyMap<TFile, number> | undefined;
	snapshotEntries: readonly CachedSnapshotSourceEntry[] | undefined;
}

const projectedMatchCache = new WeakMap<NormalizedDocument, CachedMatchProjection>();

function buildFrozenVaultQueryMatch(
	doc: NormalizedDocument,
	frozenBacklinks: readonly BacklinkRef[],
	nnOrder: number | null = null,
	prose: ProseHierarchyStats = EMPTY_PROSE_HIERARCHY_STATS,
	mentions: readonly MentionRef[] = doc.mentions ?? EMPTY_MENTIONS,
): VaultQueryMatch {
	return projectVaultQueryMatch(doc, frozenBacklinks, nnOrder, prose, mentions);
}

export function getOrUpdateCachedProjection(
	doc: NormalizedDocument,
	backlinks: BacklinkSnapshot | undefined,
	file: TFile,
	isIgnored: (file: TFile) => boolean,
	nnOrder: number | null = null,
	prose: ProseHierarchyStats = EMPTY_PROSE_HIERARCHY_STATS,
	mentions: readonly MentionRef[] = doc.mentions ?? EMPTY_MENTIONS,
): CachedMatchProjection {
	const sources = backlinks?.get(file);
	const cached = projectedMatchCache.get(doc);
	const samePlane2 =
		cached !== undefined &&
		cached.match.file.nnOrder === nnOrder &&
		cached.match.prose === prose &&
		cached.match.mentions === mentions;

	if (sources === undefined || sources.size === 0) {
		if (cached !== undefined && cached.match.backlinks.length === 0 && samePlane2) {
			cached.sources = undefined;
			cached.snapshotEntries = undefined;
			return cached;
		}
		const match = buildFrozenVaultQueryMatch(doc, EMPTY_BACKLINKS, nnOrder, prose, mentions);
		const next: CachedMatchProjection = {
			match,
			sources: undefined,
			snapshotEntries: undefined,
		};
		projectedMatchCache.set(doc, next);
		return next;
	}

	if (
		cached !== undefined &&
		cached.sources === sources &&
		cached.snapshotEntries !== undefined &&
		isSnapshotSourcesUnchanged(cached.snapshotEntries, isIgnored)
	) {
		if (samePlane2) {
			return cached;
		}
		const match = buildFrozenVaultQueryMatch(
			doc,
			cached.match.backlinks,
			nnOrder,
			prose,
			mentions,
		);
		const next: CachedMatchProjection = {
			match,
			sources: cached.sources,
			snapshotEntries: cached.snapshotEntries,
		};
		projectedMatchCache.set(doc, next);
		return next;
	}

	const { refs, entries } = projectBacklinksWithEntries(sources, isIgnored);
	if (samePlane2 && backlinkArraysEqual(cached.match.backlinks, refs)) {
		cached.sources = sources;
		cached.snapshotEntries = entries;
		return cached;
	}

	const frozenRefs = refs.length === 0 ? EMPTY_BACKLINKS : deepFreeze(refs);
	const match = buildFrozenVaultQueryMatch(doc, frozenRefs, nnOrder, prose, mentions);
	const next: CachedMatchProjection = {
		match,
		sources,
		snapshotEntries: entries,
	};
	projectedMatchCache.set(doc, next);
	return next;
}

/**
 * Projects a `NormalizedDocument` into a user-facing `VaultQueryMatch` POJO.
 */
export function toVaultQueryMatch(
	doc: NormalizedDocument,
	backlinks?: readonly BacklinkRef[],
	nnOrder: number | null = null,
	prose: ProseHierarchyStats = EMPTY_PROSE_HIERARCHY_STATS,
	mentions?: readonly MentionRef[],
): VaultQueryMatch {
	if (!Object.isFrozen(doc)) {
		deepFreeze(doc);
	}
	const projectedBacklinks = backlinks ?? doc.backlinks ?? EMPTY_BACKLINKS;
	const projectedMentions = mentions ?? doc.mentions ?? EMPTY_MENTIONS;
	const cached = projectedMatchCache.get(doc);
	if (
		cached !== undefined &&
		cached.match.file.nnOrder === nnOrder &&
		cached.match.prose === prose &&
		cached.match.mentions === projectedMentions &&
		backlinkArraysEqual(cached.match.backlinks, projectedBacklinks)
	) {
		return cached.match;
	}
	const frozenBacklinks =
		projectedBacklinks.length === 0 ? EMPTY_BACKLINKS : deepFreeze(projectedBacklinks);
	const frozenMentions =
		projectedMentions.length === 0 ? EMPTY_MENTIONS : deepFreeze(projectedMentions);
	const match = buildFrozenVaultQueryMatch(doc, frozenBacklinks, nnOrder, prose, frozenMentions);
	projectedMatchCache.set(doc, {
		match,
		sources: undefined,
		snapshotEntries: undefined,
	});
	return match;
}

/**
 * Sanitizes an unknown query map into safe `[name, rawQuery]` pairs, filtering out
 * prototype-pollution keys.
 */
export function sanitizeQueryEntries(queries: unknown): Array<[string, string]> {
	if (typeof queries !== 'object' || queries === null || Array.isArray(queries)) {
		return [];
	}
	const entries: Array<[string, string]> = [];
	for (const [name, rawInput] of Object.entries(queries as Record<string, unknown>)) {
		if (FORBIDDEN_KEYS.has(name) || FORBIDDEN_KEYS.has(name.trim().toLowerCase())) {
			continue;
		}
		entries.push([name, typeof rawInput === 'string' ? rawInput : '']);
	}
	return entries;
}

export function createBacklinkContext(
	snapshot: BacklinkSnapshot | undefined,
	file: TFile,
	isIgnored: (file: TFile) => boolean,
): DocumentEvaluationContext | undefined {
	if (snapshot === undefined) {
		return undefined;
	}
	let projected: readonly BacklinkRef[] | undefined;
	return {
		backlinks: () => {
			projected ??= projectBacklinks(snapshot, file, isIgnored);
			return projected;
		},
	};
}

export function defaultIsIgnoredFile(app: App, file: TFile): boolean {
	return hasInternalRhizomeFlag(
		app.metadataCache.getFileCache(file)?.frontmatter,
		INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY,
	);
}

/**
 * Resolves and normalizes a hosting Markdown note in O(1) time via `vault.getFileByPath`.
 */
export function resolveHostDocument(
	app: App,
	sourcePath: string | undefined,
	config: ResolvedEngineConfig,
	resolveLinkPath?: ResolveLinkPathFn,
	logger?: LoggerPort,
	backlinks?: BacklinkSnapshot,
	isIgnoredFile?: (file: TFile) => boolean,
	cache?: NormalizedDocumentCache,
): NormalizedDocument | null | undefined {
	if (sourcePath === undefined) {
		return undefined;
	}
	if (typeof sourcePath !== 'string' || sourcePath.trim().length === 0) {
		return null;
	}
	const normalized = normalizePath(sourcePath);
	const file =
		app.vault.getFileByPath(normalized) ??
		app.vault.getMarkdownFiles().find((f) => f.path === normalized || f.path === sourcePath);
	if (!file || (file as { deleted?: boolean }).deleted) {
		return null;
	}
	const shouldIgnore =
		isIgnoredFile ?? ((fileToCheck: TFile) => defaultIsIgnoredFile(app, fileToCheck));
	const cacheInput = app.metadataCache.getFileCache(file);
	if (
		hasInternalRhizomeFlag(
			cacheInput?.frontmatter,
			INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY,
		) ||
		shouldIgnore(file)
	) {
		cache?.delete(file.path);
		return null;
	}
	const effectiveResolveLinkPath: ResolveLinkPathFn =
		resolveLinkPath ??
		((rawTarget, linkSourcePath) =>
			app.metadataCache.getFirstLinkpathDest?.(rawTarget, linkSourcePath)?.path ?? null);
	if (cache !== undefined) {
		const doc = cache.ensureFresh(file, config, effectiveResolveLinkPath);
		if (doc === null) {
			return null;
		}
		return backlinks !== undefined
			? copyWithBacklinks(doc, backlinks, file, shouldIgnore)
			: doc;
	}
	try {
		const doc = normalizeObsidianMetadata(
			file,
			cacheInput,
			config,
			[],
			effectiveResolveLinkPath,
		);
		if (backlinks !== undefined) {
			attachBacklinks(doc, backlinks, file, shouldIgnore);
		}
		return deepFreeze(doc);
	} catch (error) {
		logger?.log('error', `Failed to normalize host note ${markSensitive(file.path)}`, {
			source: 'query.run',
			error: String(error),
		});
		return null;
	}
}

/**
 * Loads `.obsidian/types.json`, merges `propertyTypes` overrides, and initializes a
 * `ResolvedEngineConfig` for query compilation or host-note normalization.
 */
export async function resolveGroupEngineConfig(
	app: App,
	timeZone?: string,
	propertyTypes?: PropertyTypeRegistry,
	logger?: LoggerPort,
	propertyTypeStore?: VaultPropertyTypeStore,
): Promise<ResolvedEngineConfig | null> {
	const resolvedTz = timeZone !== undefined ? timeZone : resolveDefaultTimeZone();
	const configResult = propertyTypeStore
		? (await propertyTypeStore.ensureFresh(),
			propertyTypeStore.resolveEngineConfig(resolvedTz, propertyTypes))
		: initEngineConfig({
				timeZone: resolvedTz,
				propertyTypes: mergePropertyTypes(
					await loadVaultPropertyTypes(app, logger),
					propertyTypes,
				),
			});
	if (!configResult.ok) {
		logEngineConfigFailure(logger, resolvedTz, configResult.diagnostics);
		return null;
	}
	return configResult.config;
}
