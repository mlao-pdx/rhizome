import type { App, TFile } from 'obsidian';
import { deepFreeze } from '@core/cache/deep-freeze';
import { digestNormalizedDocument } from '@core/cache/doc-digest';
import { XxHash64Accumulator } from '@core/hash/xxhash64';
import type {
	NormalizedDocument,
	PropertyTypeRegistry,
	ResolvedEngineConfig,
	ResolveLinkPathFn,
} from '@core/search';
import type { DocumentCachePort } from '@ports/document-cache-port';
import type { LoggerPort } from '@ports/logger-port';
import type { BodyScanCache } from './body-scan-cache';
import { runAsyncReconcilePass, runSyncReconcilePass } from './document-cache-reconcile';
import { DocumentCacheState } from './document-cache-state';
import type { TaskBlockIndex } from './task-block-index';
import type {
	AsyncCacheReconcileOptions,
	AsyncCacheReconcileResult,
	CacheReconcileResult,
	DocumentCacheKey,
	DocumentCacheStats,
} from './document-cache-types';

export type {
	AsyncCacheReconcileOptions,
	AsyncCacheReconcileResult,
	CacheReconcileResult,
	DocumentCacheKey,
	DocumentCacheStats,
};

/**
 * In-memory cache of metadata-only `NormalizedDocument`s with event-independent reconciliation.
 */
export class NormalizedDocumentCache implements DocumentCachePort<
	NormalizedDocument,
	DocumentCacheKey
> {
	private readonly state: DocumentCacheState;
	private reconcileQueue: Promise<void> = Promise.resolve();

	constructor(
		app: App,
		logger?: LoggerPort,
		bodyScanCache?: BodyScanCache,
		isIgnoredFile?: (file: TFile) => boolean,
	) {
		this.state = new DocumentCacheState(app, logger, bodyScanCache, isIgnoredFile);
	}

	/** Underlying two-plane body scanner cache when configured. */
	get bodyScanner(): BodyScanCache | undefined {
		return this.state.bodyScanCache;
	}

	/** Incremental cross-note task ID lookup index paired with this document cache. */
	get taskBlockIndex(): TaskBlockIndex {
		return this.state.taskBlockIndex;
	}

	/** Snapshot of vault-wide Rung-2 frontmatter property types. */
	getFrontmatterTypes(): Readonly<PropertyTypeRegistry> {
		return this.state.fmTracker.snapshot();
	}

	/**
	 * Incrementally updates Rung-2 frontmatter property types for `path` against live
	 * `metadataCache` and returns `true` iff any effective vault frontmatter type changed.
	 */
	syncFrontmatterTypesForPath(path: string, config: ResolvedEngineConfig): boolean {
		if (!this.state.ready) return false;
		this.state.ensureFrontmatterTrackerHydratedForSinglePath(config);
		const file =
			this.state.app.vault.getFileByPath(path) ??
			this.state.app.vault.getMarkdownFiles().find((f) => f.path === path) ??
			null;
		if (
			!file ||
			(file as { deleted?: boolean }).deleted ||
			!path.toLowerCase().endsWith('.md')
		) {
			return this.state.fmTracker.deletePath(path);
		}
		const cache = this.state.app.metadataCache.getFileCache(file);
		if (this.state.isIgnoredNote(file, cache)) return this.state.fmTracker.deletePath(path);
		return this.state.fmTracker.upsertFrontmatterFromRecord(path, cache?.frontmatter, config);
	}

	/** Number of stored entries. */
	get size(): number {
		return this.state.store.size;
	}

	/** Monotonic counter incremented whenever any cached document is added, updated, removed, or cleared. */
	get mutationRevision(): number {
		return this.state.mutationCount;
	}

	/** Whether cold builds are currently allowed. */
	get isReady(): boolean {
		return this.state.ready;
	}

	/** Gates cold builds on the vault's `resolved`/layout-ready signal. */
	setReady(ready: boolean): void {
		this.state.ready = ready;
		if (!ready) this.clear();
	}

	/** Returns the cached document for `path`. */
	get(path: string): NormalizedDocument | undefined {
		return this.state.store.get(path)?.doc;
	}

	/** Returns the cached key for `path`. */
	getKey(path: string): DocumentCacheKey | undefined {
		return this.state.store.get(path)?.key;
	}

	getForConfig(path: string, fingerprint: string): NormalizedDocument | undefined {
		const entry = this.state.store.get(path);
		return entry?.key.fingerprint === fingerprint ? entry.doc : undefined;
	}

	set(path: string, doc: NormalizedDocument, key: DocumentCacheKey): void {
		const frozen = deepFreeze(doc);
		this.state.store.set(path, {
			doc: frozen,
			key: Object.freeze({ ...key }),
			generation: this.state.cacheGeneration,
		});
		this.state.taskBlockIndex.upsertNote(path, frozen.tasks);
		this.state.mutationCount++;
	}

	delete(path: string): void {
		this.state.fmTracker.deletePath(path);
		this.state.deleteEntryOnly(path);
	}

	rename(oldPath: string, newPath: string): void {
		this.state.fmTracker.deletePath(oldPath);
		this.state.taskBlockIndex.renameNote(oldPath, newPath);
		this.state.deleteEntryOnly(oldPath, true);
	}

	*entries(): IterableIterator<readonly [string, NormalizedDocument]> {
		for (const [path, entry] of this.state.store) {
			yield [path, entry.doc] as const;
		}
	}

	/** Iterates cached paths. */
	keys(): IterableIterator<string> {
		return this.state.store.keys();
	}

	/** Clears every entry and invalidates `entriesByFile` generation references in O(1). */
	clear(): void {
		this.state.cacheGeneration++;
		this.state.passCounter++;
		this.state.fmTracker.clear();
		if (this.state.store.size > 0) {
			this.state.mutationCount++;
		}
		this.state.store.clear();
		if (this.state.bodyScanCache === undefined) {
			this.state.taskBlockIndex.clear();
		}
	}

	/**
	 * Checks whether `file`'s stored cache entry is missing or has a stale revision/stat
	 * without mutating the cache. Used to fast-reject no-op `metadataCache.on('resolve')` events.
	 */
	hasLinkResolutionChanged(file: TFile): boolean {
		if (!this.state.ready) {
			return false;
		}
		const stored = this.state.store.get(file.path);
		if ((file as { deleted?: boolean }).deleted || !file.path.toLowerCase().endsWith('.md')) {
			return stored !== undefined;
		}
		const cache = this.state.app.metadataCache.getFileCache(file);
		if (this.state.isIgnoredNote(file, cache)) {
			return stored !== undefined;
		}
		if (stored === undefined) {
			return true;
		}
		return !this.state.isEntryFresh(stored, file, cache, stored.key.fingerprint);
	}

	/**
	 * Normalizes or incrementally rebinds a single file if its cached entry is missing or stale.
	 * Returns `null` for ignored, missing, deleted, or invalid notes.
	 */
	ensureFresh(
		file: TFile,
		config: ResolvedEngineConfig,
		resolveLinkPath: ResolveLinkPathFn,
	): NormalizedDocument | null {
		if (!this.state.ready || (file as { deleted?: boolean }).deleted) {
			this.delete(file.path);
			return null;
		}
		const cache = this.state.app.metadataCache.getFileCache(file);
		if (this.state.isIgnoredNote(file, cache)) {
			this.delete(file.path);
			return null;
		}
		const stored = this.state.store.get(file.path);
		this.state.ensureFrontmatterTrackerHydratedForSinglePath(config);
		this.state.fmTracker.upsertFrontmatterFromRecord(file.path, cache?.frontmatter, config);
		if (
			stored !== undefined &&
			this.state.isEntryFresh(stored, file, cache, config.normalizationFingerprint) &&
			!this.state.fmTracker.hasStalePropagatedInlineTypes(stored.doc, config)
		) {
			return stored.doc;
		}
		const prevLinkSnapshot = stored?.linkSnapshot;
		const ctime = file.stat?.ctime ?? 0;
		const mtime = file.stat?.mtime ?? 0;
		const size = file.stat?.size ?? 0;
		const metaRev = this.state.metadataRevision(cache);
		const bodyRev = this.state.bodyScanCache?.getBodyRevision(file.path) ?? 0;
		if (stored !== undefined) {
			this.state.deleteEntryOnly(file.path);
		}
		const doc = this.state.normalizeOrRebind(
			file,
			cache,
			ctime,
			mtime,
			size,
			metaRev,
			bodyRev,
			config,
			resolveLinkPath,
			stored,
		);
		if (doc !== null) {
			const hasDocLinks = doc.links.length > 0 || doc.embeds.length > 0;
			const linkSnapshot = this.state.computeLinkSnapshot(
				file.path,
				cache,
				prevLinkSnapshot,
				hasDocLinks,
			);
			this.state.setInternal(
				file,
				file.path,
				doc,
				ctime,
				mtime,
				size,
				metaRev,
				bodyRev,
				linkSnapshot,
				config,
			);
		} else {
			this.state.fmTracker.deletePath(file.path);
		}
		return doc;
	}

	/**
	 * Synchronously reconciles every stored entry with the live vault state and normalizes
	 * or incrementally rebinds only mismatches.
	 */
	reconcile(
		files: readonly TFile[],
		config: ResolvedEngineConfig,
		resolveLinkPath: ResolveLinkPathFn,
	): CacheReconcileResult {
		const startedAt = Date.now();
		if (!this.state.ready) {
			return {
				stats: { add: 0, update: 0, remove: 0, hits: 0, stale: 0, uncached: 0 },
				changed: false,
			};
		}

		const passId = ++this.state.passCounter;
		const { hits, uncached, remove, add, update, removedOnFailedUpdate } = runSyncReconcilePass(
			this.state,
			files,
			config,
			resolveLinkPath,
			passId,
		);

		const stats: DocumentCacheStats = {
			add,
			update,
			remove,
			hits,
			stale: update,
			uncached,
		};
		const changed = add > 0 || update > 0 || remove > 0 || removedOnFailedUpdate > 0;
		this.state.logger?.log('debug', 'Reconciled normalized document cache', {
			source: 'query.cache',
			durationMs: Math.max(0, Date.now() - startedAt),
			count: add + update + remove,
			...stats,
			changed,
		});
		return { stats, changed };
	}

	/**
	 * Asynchronously reconciles the cache in time-bounded slices (`~16 ms`), committing each
	 * normalized/rebound entry immediately and exiting early (`superseded: true`) if `signal`
	 * aborts or `shouldSupersede()` returns `true`. Concurrent calls are serialized.
	 */
	reconcileAsync(
		files: readonly TFile[],
		config: ResolvedEngineConfig,
		resolveLinkPath: ResolveLinkPathFn,
		options?: AsyncCacheReconcileOptions,
	): Promise<AsyncCacheReconcileResult> {
		const run = () =>
			runAsyncReconcilePass(this.state, files, config, resolveLinkPath, options);
		const queued = this.reconcileQueue.then(run, run);
		this.reconcileQueue = queued.then(
			() => undefined,
			() => undefined,
		);
		return queued;
	}

	/** Deterministic digest over all cached documents, sorted by path. */
	digest(): string {
		const acc = new XxHash64Accumulator();
		const paths = [...this.state.store.keys()].sort();
		acc.updateTag(0x51, paths.length);
		for (const path of paths) {
			acc.updateString(path);
			const doc = this.state.store.get(path)!.doc;
			acc.updateString(digestNormalizedDocument(doc));
		}
		return acc.digest().hex;
	}
}
