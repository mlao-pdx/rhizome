import type { App, CachedMetadata, TFile } from 'obsidian';
import { deepFreeze } from '@core/cache/deep-freeze';
import {
	normalizeObsidianMetadata,
	rebindDocumentLinks,
	rebindMovedDocument,
	type NormalizedDocument,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';
import type { LoggerPort } from '@ports/logger-port';
import type { BodyScanCache } from './body-scan-cache';
import {
	type CacheEntry,
	type DocumentCacheKey,
	isIgnoredCache,
	normalizeParentPath,
} from './document-cache-types';
import { FrontmatterTypeTracker } from './frontmatter-type-tracker';
import { type CachedLinkSnapshot, computeLinkSnapshotFromCache } from './link-snapshot-hash';
import { markSensitive } from './logger-format';
import { TaskBlockIndex } from './task-block-index';

export class DocumentCacheState {
	readonly app: App;
	readonly logger: LoggerPort | undefined;
	readonly bodyScanCache: BodyScanCache | undefined;
	readonly isIgnoredFile: ((file: TFile) => boolean) | undefined;
	readonly taskBlockIndex: TaskBlockIndex;
	readonly store = new Map<string, CacheEntry>();
	readonly entriesByFile = new WeakMap<TFile, CacheEntry>();
	readonly metadataRevisions = new WeakMap<object, number>();
	readonly fmTracker = new FrontmatterTypeTracker();
	nextRevision = 1;
	passCounter = 0;
	cacheGeneration = 0;
	mutationCount = 0;
	ready = true;

	constructor(
		app: App,
		logger?: LoggerPort,
		bodyScanCache?: BodyScanCache,
		isIgnoredFile?: (file: TFile) => boolean,
	) {
		this.app = app;
		this.logger = logger;
		this.bodyScanCache = bodyScanCache;
		this.isIgnoredFile = isIgnoredFile;
		this.taskBlockIndex = new TaskBlockIndex(logger);
	}

	isIgnoredNote(file: TFile, cache?: CachedMetadata | null): boolean {
		return isIgnoredCache(cache) || this.isIgnoredFile?.(file) === true;
	}

	deleteEntryOnly(path: string, preserveTaskBlockIndex = false): void {
		if (this.store.delete(path)) {
			this.mutationCount++;
		}
		if (
			!preserveTaskBlockIndex &&
			(this.bodyScanCache === undefined || this.bodyScanCache.getTasks(path).length === 0)
		) {
			this.taskBlockIndex.deleteNote(path);
		}
	}

	ensureFrontmatterTrackerHydratedForSinglePath(config: ResolvedEngineConfig): void {
		if (this.fmTracker.hasMatchingFingerprint(config.normalizationFingerprint)) {
			return;
		}
		this.fmTracker.resetIfFingerprintChanged(config.normalizationFingerprint);
		for (const f of this.app.vault.getMarkdownFiles()) {
			if ((f as { deleted?: boolean }).deleted || !f.path.toLowerCase().endsWith('.md')) {
				continue;
			}
			const ce = this.app.metadataCache.getFileCache(f);
			if (this.isIgnoredNote(f, ce)) continue;
			this.fmTracker.upsertFrontmatterFromRecord(f.path, ce?.frontmatter, config);
		}
	}

	metadataRevision(cache: CachedMetadata | null | undefined): number {
		if (cache === null || cache === undefined) {
			return 0;
		}
		let revision = this.metadataRevisions.get(cache);
		if (revision === undefined) {
			revision = this.nextRevision++;
			this.metadataRevisions.set(cache, revision);
		}
		return revision;
	}

	computeLinkSnapshot(
		path: string,
		cache: CachedMetadata | null | undefined,
		prev: CachedLinkSnapshot | undefined,
		forceHasLinks = false,
	): CachedLinkSnapshot {
		const metadataCache = this.app.metadataCache as {
			resolvedLinks?: Record<string, Record<string, number>>;
			unresolvedLinks?: Record<string, Record<string, number>>;
		};
		return computeLinkSnapshotFromCache(metadataCache, path, cache, prev, forceHasLinks);
	}

	isEntryFreshWithSnapshot(
		stored: CacheEntry,
		ctime: number,
		mtime: number,
		size: number,
		metaRev: number,
		bodyRev: number,
		nextLinkSnapshot: CachedLinkSnapshot,
		fingerprint: string,
	): boolean {
		if (
			stored.key.fingerprint !== fingerprint ||
			(stored.ctime !== undefined && stored.ctime !== ctime) ||
			stored.key.mtime !== mtime ||
			stored.key.size !== size ||
			(stored.metaRev !== undefined && stored.metaRev !== metaRev) ||
			(stored.bodyRev !== undefined && stored.bodyRev !== bodyRev)
		) {
			return false;
		}
		if (stored.metaRev !== undefined && stored.linkSnapshot !== undefined) {
			if (nextLinkSnapshot.signature === stored.linkSnapshot.signature) {
				stored.linkSnapshot = nextLinkSnapshot;
				return true;
			}
			return false;
		}
		return (
			stored.key.revision === `${metaRev}:${bodyRev}:${nextLinkSnapshot.signature}` ||
			(bodyRev === 0 && stored.key.revision === `${metaRev}:${nextLinkSnapshot.signature}`)
		);
	}

	isEntryFresh(
		stored: CacheEntry,
		file: TFile,
		cache: CachedMetadata | null | undefined,
		fingerprint: string,
	): boolean {
		const ctime = file.stat?.ctime ?? 0;
		const mtime = file.stat?.mtime ?? 0;
		const size = file.stat?.size ?? 0;
		if (
			stored.key.fingerprint !== fingerprint ||
			(stored.ctime !== undefined && stored.ctime !== ctime) ||
			stored.key.mtime !== mtime ||
			stored.key.size !== size
		) {
			return false;
		}
		const metaRev = this.metadataRevision(cache);
		if (stored.metaRev !== undefined && stored.metaRev !== metaRev) {
			return false;
		}
		const bodyRev = this.bodyScanCache?.getBodyRevision(file.path) ?? 0;
		if (stored.bodyRev !== undefined && stored.bodyRev !== bodyRev) {
			return false;
		}
		const prevHasLinks = stored.doc.links.length > 0 || stored.doc.embeds.length > 0;
		const nextLinkSnapshot = this.computeLinkSnapshot(
			file.path,
			cache,
			stored.linkSnapshot,
			prevHasLinks,
		);
		return this.isEntryFreshWithSnapshot(
			stored,
			ctime,
			mtime,
			size,
			metaRev,
			bodyRev,
			nextLinkSnapshot,
			fingerprint,
		);
	}

	normalizeOrRebind(
		file: TFile,
		cache: CachedMetadata | null | undefined,
		ctime: number,
		mtime: number,
		size: number,
		metaRev: number,
		bodyRev: number,
		config: ResolvedEngineConfig,
		resolveLinkPath: ResolveLinkPathFn,
		storedAtPath: CacheEntry | undefined,
	): NormalizedDocument | null {
		const fingerprint = config.normalizationFingerprint;

		try {
			if (
				storedAtPath !== undefined &&
				metaRev > 0 &&
				storedAtPath.metaRev === metaRev &&
				storedAtPath.bodyRev !== undefined &&
				storedAtPath.bodyRev === bodyRev &&
				storedAtPath.key.fingerprint === fingerprint &&
				storedAtPath.ctime === ctime &&
				storedAtPath.key.mtime === mtime &&
				storedAtPath.key.size === size &&
				storedAtPath.doc.file.path === file.path &&
				storedAtPath.doc.file.basename === file.basename &&
				storedAtPath.doc.file.name === file.name &&
				storedAtPath.doc.file.extension === file.extension.toLowerCase() &&
				storedAtPath.doc.file.parent === normalizeParentPath(file) &&
				!this.fmTracker.hasStalePropagatedInlineTypes(storedAtPath.doc, config)
			) {
				return rebindDocumentLinks(storedAtPath.doc, file.path, resolveLinkPath);
			}

			const byFileCandidate = this.entriesByFile.get(file);
			const moveCandidate =
				storedAtPath ??
				(byFileCandidate !== undefined &&
				byFileCandidate.generation === this.cacheGeneration
					? byFileCandidate
					: undefined);

			if (
				moveCandidate !== undefined &&
				metaRev > 0 &&
				moveCandidate.metaRev === metaRev &&
				moveCandidate.bodyRev !== undefined &&
				moveCandidate.bodyRev === bodyRev &&
				moveCandidate.key.fingerprint === fingerprint &&
				!this.fmTracker.hasStalePropagatedInlineTypes(moveCandidate.doc, config)
			) {
				return rebindMovedDocument(moveCandidate.doc, file, config, resolveLinkPath);
			}

			const inlineProps = this.bodyScanCache?.getInlineProperties(file.path) ?? [];
			const tasks = this.bodyScanCache?.getTasks(file.path) ?? [];
			return normalizeObsidianMetadata(
				file,
				cache ?? null,
				config,
				inlineProps,
				resolveLinkPath,
				tasks,
				this.fmTracker.snapshot(),
			);
		} catch (error) {
			this.logger?.log(
				'warn',
				`Skipped note that failed normalization: ${markSensitive(file.path)}`,
				{
					source: 'query.cache',
					error: String(error),
				},
			);
			return null;
		}
	}

	setInternal(
		file: TFile,
		path: string,
		doc: NormalizedDocument,
		ctime: number,
		mtime: number,
		size: number,
		metaRev: number,
		bodyRev: number,
		linkSnapshot: CachedLinkSnapshot,
		config: ResolvedEngineConfig,
		lastSeenPass?: number,
	): void {
		const fingerprint = config.normalizationFingerprint;
		const frozen = deepFreeze(doc);
		this.fmTracker.recordInlineOccurrences(path, frozen.propertyOccurrences, config);
		const key: DocumentCacheKey = Object.freeze({
			path,
			mtime,
			size,
			revision: `${metaRev}:${bodyRev}:${linkSnapshot.signature}`,
			fingerprint,
		});
		const entry: CacheEntry = {
			doc: frozen,
			key,
			ctime,
			metaRev,
			bodyRev,
			generation: this.cacheGeneration,
			linkSnapshot,
			lastSeenPass,
		};
		this.store.set(path, entry);
		this.entriesByFile.set(file, entry);
		this.taskBlockIndex.upsertNote(path, frozen.tasks);
		this.mutationCount++;
	}
}
