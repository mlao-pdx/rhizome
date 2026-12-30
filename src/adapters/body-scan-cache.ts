import type { App, CachedMetadata, TFile } from 'obsidian';
import {
	digestBodyScanResult,
	digestExportedCodeblocks,
	EMPTY_EXPORTED_CODEBLOCKS,
	scanNoteBody,
	scanNoteExportedCodeblocks,
	type ExtractedTaskInput,
	type ObsidianBodyScannerCacheInput,
	type ProseHierarchyStats,
	type ScannedExportedCodeblock,
	type ScannedPositionMarker,
} from '@core/scanner';
import type { InlinePropertyInput, ProseIndex } from '@core/search';
import type { LoggerPort } from '@ports/logger-port';
import { BodyScanIdbStore, type PersistedBodyScanRecord } from './body-scan-idb';
import {
	type BodyExportsChangeEvent,
	type BodyScanCacheEntry,
	BodyScanPreHydrationTracker,
	type BodyTasksChangeEvent,
	EMPTY_POSITION_MARKERS,
	isIgnoredBodyMetadata,
	isLegacyPersistedTaskSlice,
	resolveBodyScanDbName,
	toPersistedBodyScanRecord,
} from './body-scan-prehydration';

export type { BodyExportsChangeEvent, BodyScanCacheEntry, BodyTasksChangeEvent };
import { registerDevFlushHook, trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';
import { ProseScanPlane } from './prose-scan-plane';

const EMPTY_BODY_DIGEST = digestBodyScanResult({
	inlineProperties: [],
	tasks: [],
});

const EMPTY_INLINE_PROPERTIES: readonly InlinePropertyInput[] = Object.freeze([]);
const EMPTY_TASKS: readonly ExtractedTaskInput[] = Object.freeze([]);
const RECONCILE_BATCH_SIZE = 25;
const IDB_FLUSH_DEBOUNCE_MS = 250;

/**
 * In-memory cache of raw per-note body scan extracts (`inlineProperties` and `tasks`),
 * backed by native IndexedDB persistence and gated by 64-bit `bodyDigest` true-change checks.
 */
export class BodyScanCache {
	private readonly app: App;
	private readonly logger: LoggerPort | undefined;
	private readonly idb: BodyScanIdbStore;
	private readonly nowFn: () => number;
	private readonly isIgnoredPath: ((path: string) => boolean) | undefined;
	private readonly prosePlane: ProseScanPlane;
	private readonly store = new Map<string, BodyScanCacheEntry>();
	private readonly pendingPuts = new Map<string, PersistedBodyScanRecord>();
	private readonly pendingDeletes = new Set<string>();
	private readonly preHydration = new BodyScanPreHydrationTracker();
	private onExportsChanged: ((event: BodyExportsChangeEvent) => void) | null = null;
	private onTasksChanged: ((event: BodyTasksChangeEvent) => void) | null = null;
	private flushTimer: number | null = null;
	private nextRev = 1;
	private reconcileToken = 0;
	private disposed = false;
	declare private unregisterDevHook?: () => void;

	constructor(
		app: App,
		logger?: LoggerPort,
		idbStore?: BodyScanIdbStore,
		nowFn: () => number = () => Date.now(),
		isIgnoredPath?: (path: string) => boolean,
		proseDebounceMs?: number,
	) {
		this.app = app;
		this.logger = logger;
		this.idb = idbStore ?? new BodyScanIdbStore(resolveBodyScanDbName(app));
		this.nowFn = nowFn;
		this.isIgnoredPath = isIgnoredPath;
		this.prosePlane = new ProseScanPlane({
			app,
			logger,
			idb: this.idb,
			nowFn,
			isIgnoredEntry: (path, cache) => this.isIgnoredEntry(path, cache),
			debounceMs: proseDebounceMs,
		});
		if (__DEV__) {
			this.unregisterDevHook = registerDevFlushHook(this.app, 'idb', async () => {
				if (
					this.disposed ||
					(this.flushTimer === null &&
						this.pendingPuts.size === 0 &&
						this.pendingDeletes.size === 0)
				) {
					return false;
				}
				await this.flushToIndexedDB();
				return true;
			});
		}
	}

	private isIgnoredEntry(
		path: string,
		cache?: CachedMetadata | ObsidianBodyScannerCacheInput | null,
	): boolean {
		return (
			isIgnoredBodyMetadata(cache as CachedMetadata | null | undefined) ||
			this.isIgnoredPath?.(path) === true
		);
	}

	get size(): number {
		return this.store.size;
	}

	getEntry(path: string): BodyScanCacheEntry | undefined {
		return this.store.get(path);
	}

	getBodyRevision(path: string): number {
		return this.store.get(path)?.bodyRev ?? 0;
	}

	/** Explicit alias for Plane-1 structural body revision (`inlineProperties` + `tasks`). */
	getStructuralBodyRevision(path: string): number {
		return this.getBodyRevision(path);
	}

	get proseRevision(): number {
		return this.prosePlane.revision;
	}
	get isProseHydrated(): boolean {
		return this.prosePlane.isHydrated;
	}
	get hydratedProseIndex(): ProseIndex | null {
		return this.prosePlane.hydratedIndex;
	}
	getProseStats(path: string): ProseHierarchyStats {
		return this.prosePlane.getProseStats(path);
	}
	setLocaleResolver(fn: (() => string) | null): void {
		this.prosePlane.setLocaleResolver(fn);
	}
	setOnProseChanged(listener: ((changedPaths?: ReadonlySet<string>) => void) | null): void {
		this.prosePlane.setOnProseChanged(listener);
	}
	async ensureProseIndexReady(): Promise<ProseIndex> {
		return this.prosePlane.ensureReady();
	}
	flushPendingProseEdits(notifyListener = false): number {
		return this.prosePlane.flushPendingEdits(notifyListener);
	}

	getInlineProperties(path: string): readonly InlinePropertyInput[] {
		return this.store.get(path)?.inlineProperties ?? EMPTY_INLINE_PROPERTIES;
	}

	getTasks(path: string): readonly ExtractedTaskInput[] {
		return this.store.get(path)?.tasks ?? EMPTY_TASKS;
	}

	getExportedCodeblocks(path: string): readonly ScannedExportedCodeblock[] {
		return this.store.get(path)?.exportedCodeblocks ?? EMPTY_EXPORTED_CODEBLOCKS;
	}

	getPositionMarkers(path: string): readonly ScannedPositionMarker[] {
		return this.store.get(path)?.positionMarkers ?? EMPTY_POSITION_MARKERS;
	}

	setOnExportsChanged(listener: ((event: BodyExportsChangeEvent) => void) | null): void {
		this.onExportsChanged = listener;
	}

	setOnTasksChanged(listener: ((event: BodyTasksChangeEvent) => void) | null): void {
		this.onTasksChanged = listener;
	}

	/**
	 * Hydrates the in-memory map from IndexedDB on startup without overwriting any
	 * entry that was already populated by a newer live event.
	 */
	hydrateFromIndexedDB(): Promise<number> {
		const p = this.runHydrateFromIndexedDB();
		return __DEV__ ? trackDevPromise(this.app, p, 'bodyScanCache.hydrate') : p;
	}

	private async runHydrateFromIndexedDB(): Promise<number> {
		if (this.disposed) {
			return 0;
		}
		const records = await this.idb.getAll();
		if (this.disposed) {
			return 0;
		}
		const { pendingRenames, preHydrationDeletes } = this.preHydration.snapshotAndComplete();

		if (records.length === 0) {
			return 0;
		}
		const now = this.nowFn();
		const retiredOrigins: string[] = [];
		let hydrated = 0;
		for (const rec of records) {
			if (!rec || typeof rec.path !== 'string' || rec.path.length === 0) {
				continue;
			}
			if (preHydrationDeletes.has(rec.path)) {
				retiredOrigins.push(rec.path);
				continue;
			}
			const targetPath = pendingRenames.get(rec.path) ?? rec.path;
			const wasRenamed = targetPath !== rec.path;
			if (wasRenamed) {
				retiredOrigins.push(rec.path);
			}
			if (this.isIgnoredPath?.(targetPath) === true) {
				retiredOrigins.push(targetPath);
				continue;
			}
			if (isLegacyPersistedTaskSlice(rec.tasks)) continue;
			const existing = this.store.get(targetPath);
			if (existing !== undefined && existing.mtime >= rec.mtime) {
				continue;
			}
			const clampedMtime = Math.min(rec.mtime, now);
			const bodyRev =
				existing !== undefined
					? existing.bodyDigest === rec.bodyDigest
						? existing.bodyRev
						: ++this.nextRev
					: rec.bodyDigest === EMPTY_BODY_DIGEST
						? 0
						: ++this.nextRev;
			const exportedCodeblocks = rec.exportedCodeblocks ?? EMPTY_EXPORTED_CODEBLOCKS;
			const entry: BodyScanCacheEntry = {
				path: targetPath,
				mtime: clampedMtime,
				size: rec.size,
				bodyDigest: rec.bodyDigest,
				bodyRev,
				inlineProperties: rec.inlineProperties ?? EMPTY_INLINE_PROPERTIES,
				tasks: rec.tasks ?? EMPTY_TASKS,
				exportedCodeblocks,
				exportDigest: digestExportedCodeblocks(exportedCodeblocks),
				positionMarkers: rec.positionMarkers ?? EMPTY_POSITION_MARKERS,
			};
			this.store.set(targetPath, entry);
			if (entry.tasks.length > 0 || existing?.tasks.length) {
				this.onTasksChanged?.({ kind: 'set', path: targetPath, tasks: entry.tasks });
			}
			if (exportedCodeblocks.length > 0 || existing?.exportedCodeblocks.length) {
				this.onExportsChanged?.({
					kind: 'set',
					path: targetPath,
					codeblocks: exportedCodeblocks,
				});
			}
			if (wasRenamed) {
				this.queuePut(entry);
			}
			hydrated++;
		}
		for (const oldOrigin of retiredOrigins) {
			if (!this.store.has(oldOrigin) && !this.pendingPuts.has(oldOrigin)) {
				this.pendingDeletes.add(oldOrigin);
				this.scheduleFlush();
			}
		}
		return hydrated;
	}

	/**
	 * Synchronously scans `text` for `file` and updates the in-memory cache.
	 * Returns `true` iff the note's effective `bodyDigest` changed (or a non-empty entry was evicted).
	 */
	ingestFromText(
		file: Pick<TFile, 'path' | 'stat'>,
		text: string,
		cache?: CachedMetadata | ObsidianBodyScannerCacheInput | null,
	): boolean {
		if (this.disposed) {
			return false;
		}
		if (this.isIgnoredEntry(file.path, cache)) {
			return this.delete(file.path);
		}

		const retiredIngestOrigin = this.preHydration.recordIngest(file.path);
		if (retiredIngestOrigin !== null) {
			if (
				!this.store.has(retiredIngestOrigin) &&
				!this.pendingPuts.has(retiredIngestOrigin)
			) {
				this.pendingDeletes.add(retiredIngestOrigin);
				this.scheduleFlush();
			}
		}

		const now = this.nowFn();
		const rawMtime = file.stat?.mtime ?? 0;
		const clampedMtime = Math.min(rawMtime, now);
		const size = file.stat?.size ?? 0;

		const scanned = scanNoteBody(text, cache);
		const exportedCodeblocks = scanNoteExportedCodeblocks(text);
		const nextExportDigest = digestExportedCodeblocks(exportedCodeblocks);
		const nextDigest =
			scanned.inlineProperties.length === 0 && scanned.tasks.length === 0
				? EMPTY_BODY_DIGEST
				: digestBodyScanResult(scanned);

		const prev = this.store.get(file.path);
		const digestChanged =
			prev === undefined ? nextDigest !== EMPTY_BODY_DIGEST : prev.bodyDigest !== nextDigest;
		const exportChanged = (prev?.exportDigest ?? '0') !== nextExportDigest;

		const bodyRev = digestChanged ? ++this.nextRev : prev !== undefined ? prev.bodyRev : 0;

		const nextEntry: BodyScanCacheEntry = {
			path: file.path,
			mtime: clampedMtime,
			size,
			bodyDigest: nextDigest,
			bodyRev,
			inlineProperties:
				scanned.inlineProperties.length === 0
					? EMPTY_INLINE_PROPERTIES
					: scanned.inlineProperties,
			tasks: scanned.tasks.length === 0 ? EMPTY_TASKS : scanned.tasks,
			exportedCodeblocks,
			exportDigest: nextExportDigest,
			positionMarkers: scanned.positionMarkers ?? EMPTY_POSITION_MARKERS,
		};
		this.store.set(file.path, nextEntry);

		const markersChanged =
			(prev?.positionMarkers.length ?? 0) !== nextEntry.positionMarkers.length ||
			nextEntry.positionMarkers.some(
				(m, i) =>
					prev?.positionMarkers[i]?.kind !== m.kind ||
					prev?.positionMarkers[i]?.label !== m.label,
			);
		if (
			prev === undefined ||
			prev.mtime !== clampedMtime ||
			prev.size !== size ||
			prev.bodyDigest !== nextDigest ||
			exportChanged ||
			markersChanged
		) {
			this.queuePut(nextEntry);
		}

		if (digestChanged || nextEntry.tasks.length > 0 || Boolean(prev?.tasks.length)) {
			this.onTasksChanged?.({ kind: 'set', path: file.path, tasks: nextEntry.tasks });
		}
		if (exportChanged) {
			this.onExportsChanged?.({
				kind: 'set',
				path: file.path,
				codeblocks: exportedCodeblocks,
			});
		}

		this.prosePlane.queueLiveEdit(file, text, cache);

		return digestChanged || exportChanged;
	}

	/**
	 * Removes `path` from the in-memory cache and queues an IndexedDB deletion.
	 * Returns `true` if the removed entry held non-empty tasks or inline properties.
	 */
	delete(path: string): boolean {
		if (this.disposed || path.length === 0) {
			return false;
		}
		this.prosePlane.delete(path);
		const retiredDeleteOrigin = this.preHydration.recordDelete(path);
		if (retiredDeleteOrigin !== null) {
			if (
				!this.store.has(retiredDeleteOrigin) &&
				!this.pendingPuts.has(retiredDeleteOrigin)
			) {
				this.pendingDeletes.add(retiredDeleteOrigin);
				this.scheduleFlush();
			}
		}
		const prev = this.store.get(path);
		if (prev === undefined) {
			return false;
		}
		this.store.delete(path);
		this.pendingPuts.delete(path);
		this.pendingDeletes.add(path);
		this.scheduleFlush();
		if (prev.tasks.length > 0) this.onTasksChanged?.({ kind: 'delete', path });
		if (prev.exportedCodeblocks.length > 0) this.onExportsChanged?.({ kind: 'delete', path });
		return prev.bodyDigest !== EMPTY_BODY_DIGEST || prev.exportedCodeblocks.length > 0;
	}

	/**
	 * Re-keys a cached body-scan entry from `oldPath` to `newPath` across vault moves/renames,
	 * preserving extracted tasks, inline properties, and `bodyRev` without re-reading disk.
	 * Returns `true` if a non-empty entry was moved or overwritten.
	 */
	rename(oldPath: string, newPath: string): boolean {
		if (this.disposed || oldPath.length === 0 || newPath.length === 0 || oldPath === newPath) {
			return false;
		}
		this.prosePlane.rename(oldPath, newPath);

		const retiredOverwrite = this.preHydration.recordRename(
			oldPath,
			newPath,
			this.store.has(oldPath),
		);
		if (
			retiredOverwrite !== null &&
			!this.store.has(retiredOverwrite) &&
			!this.pendingPuts.has(retiredOverwrite)
		) {
			this.pendingDeletes.add(retiredOverwrite);
			this.scheduleFlush();
		}

		if (this.isIgnoredPath?.(newPath) === true) {
			const removedOld = this.delete(oldPath);
			const removedNew = this.delete(newPath);
			return removedOld || removedNew;
		}

		const prev = this.store.get(oldPath);
		const existingTarget = this.store.get(newPath);

		if (prev === undefined) {
			if (existingTarget !== undefined) {
				this.store.delete(newPath);
				this.pendingPuts.delete(newPath);
				this.pendingDeletes.add(newPath);
				this.scheduleFlush();
				if (existingTarget.tasks.length > 0) {
					this.onTasksChanged?.({ kind: 'delete', path: newPath });
				}
				if (existingTarget.exportedCodeblocks.length > 0) {
					this.onExportsChanged?.({ kind: 'delete', path: newPath });
				}
				return existingTarget.bodyDigest !== EMPTY_BODY_DIGEST;
			}
			return false;
		}

		this.store.delete(oldPath);
		this.pendingPuts.delete(oldPath);
		this.pendingDeletes.add(oldPath);

		const bodyRev =
			existingTarget !== undefined && existingTarget.bodyDigest !== prev.bodyDigest
				? ++this.nextRev
				: prev.bodyRev;

		const rekeyed: BodyScanCacheEntry = {
			path: newPath,
			mtime: prev.mtime,
			size: prev.size,
			bodyDigest: prev.bodyDigest,
			bodyRev,
			inlineProperties: prev.inlineProperties,
			tasks: prev.tasks,
			exportedCodeblocks: prev.exportedCodeblocks,
			exportDigest: prev.exportDigest,
			positionMarkers: prev.positionMarkers,
		};
		this.store.set(newPath, rekeyed);
		this.queuePut(rekeyed);
		if (prev.tasks.length > 0 || Boolean(existingTarget?.tasks.length)) {
			this.onTasksChanged?.({ kind: 'rename', oldPath, newPath });
		}
		if (
			prev.exportedCodeblocks.length > 0 ||
			(existingTarget !== undefined && existingTarget.exportedCodeblocks.length > 0)
		) {
			this.onExportsChanged?.({ kind: 'rename', oldPath, newPath });
		}

		return (
			prev.bodyDigest !== EMPTY_BODY_DIGEST ||
			(existingTarget !== undefined && existingTarget.bodyDigest !== EMPTY_BODY_DIGEST)
		);
	}

	/**
	 * Reconciles all live Markdown files in the vault against the in-memory `BodyScanCache`,
	 * reading and scanning only missing, stale, or future-dated files in batches.
	 */
	reconcileVaultBodies(onTrueChange?: () => void): Promise<{
		scanned: number;
		hits: number;
		evicted: number;
		changed: number;
	}> {
		const p = this.runReconcileVaultBodies(onTrueChange);
		return __DEV__ ? trackDevPromise(this.app, p, 'bodyScanCache.reconcile') : p;
	}

	private async runReconcileVaultBodies(onTrueChange?: () => void): Promise<{
		scanned: number;
		hits: number;
		evicted: number;
		changed: number;
	}> {
		if (this.disposed) {
			return { scanned: 0, hits: 0, evicted: 0, changed: 0 };
		}
		const token = ++this.reconcileToken;
		const now = this.nowFn();
		const files = this.app.vault.getMarkdownFiles();
		const livePaths = new Set<string>();
		const misses: TFile[] = [];
		let hits = 0;
		let evicted = 0;
		let changed = 0;

		for (const file of files) {
			if (
				(file as { deleted?: boolean }).deleted ||
				!file.path.toLowerCase().endsWith('.md')
			) {
				continue;
			}
			const cache = this.app.metadataCache.getFileCache(file);
			if (this.isIgnoredEntry(file.path, cache)) {
				if (this.delete(file.path)) {
					changed++;
				}
				evicted++;
				continue;
			}
			livePaths.add(file.path);

			const stored = this.store.get(file.path);
			const rawMtime = file.stat?.mtime ?? 0;
			const size = file.stat?.size ?? 0;
			if (
				stored !== undefined &&
				rawMtime <= now &&
				stored.mtime === rawMtime &&
				stored.size === size
			) {
				hits++;
				continue;
			}
			misses.push(file);
		}

		for (const existingPath of [...this.store.keys()]) {
			if (!livePaths.has(existingPath)) {
				if (this.delete(existingPath)) {
					changed++;
				}
				evicted++;
			}
		}

		if (changed > 0) {
			onTrueChange?.();
		}

		let scanned = 0;
		for (let i = 0; i < misses.length; i += RECONCILE_BATCH_SIZE) {
			if (this.disposed || token !== this.reconcileToken) {
				break;
			}
			const batch = misses.slice(i, i + RECONCILE_BATCH_SIZE);
			let batchChanged = false;

			for (const file of batch) {
				if (this.disposed || token !== this.reconcileToken) {
					break;
				}
				if ((file as { deleted?: boolean }).deleted) {
					continue;
				}
				const cacheBefore = this.app.metadataCache.getFileCache(file);
				if (this.isIgnoredEntry(file.path, cacheBefore)) {
					if (this.delete(file.path)) {
						batchChanged = true;
						changed++;
					}
					continue;
				}

				const storedBeforeRead = this.store.get(file.path);
				let text: string;
				try {
					text = await this.app.vault.cachedRead(file);
				} catch (error) {
					const errStr = String(error);
					if (!errStr.includes('ENOENT')) {
						this.logger?.log(
							'warn',
							`Failed to read note body for indexing: ${markSensitive(file.path)}`,
							{
								source: 'scanner.cache',
								error: markSensitive(errStr),
							},
						);
					}
					continue;
				}

				if (this.disposed || token !== this.reconcileToken) {
					break;
				}
				if ((file as { deleted?: boolean }).deleted) {
					continue;
				}

				// Guard against overwriting a live metadataCache.on('changed') update that arrived during cachedRead
				const currentStored = this.store.get(file.path);
				if (currentStored !== undefined && currentStored !== storedBeforeRead) {
					continue;
				}

				const latestCache = this.app.metadataCache.getFileCache(file);
				const fileChanged = this.ingestFromText(file, text, latestCache);
				scanned++;
				if (fileChanged) {
					batchChanged = true;
					changed++;
				}
			}

			if (batchChanged) {
				onTrueChange?.();
			}
		}

		if (!this.disposed && token === this.reconcileToken) {
			this.preHydration.markCompleted();
		}

		if (this.prosePlane.isHydrated) {
			const proseChanged = await this.prosePlane.reconcileIfHydrated();
			if (proseChanged > 0) {
				onTrueChange?.();
			}
		}

		await this.flushToIndexedDB();
		return { scanned, hits, evicted, changed };
	}

	/**
	 * Clears all in-memory and persisted IndexedDB entries.
	 */
	clearAll(): Promise<void> {
		this.reconcileToken++;
		this.clearFlushTimer();
		this.prosePlane.clearInMemory();
		this.preHydration.markCompleted();
		this.pendingPuts.clear();
		this.pendingDeletes.clear();
		this.store.clear();
		this.onTasksChanged?.({ kind: 'clear' });
		this.onExportsChanged?.({ kind: 'clear' });
		const p = this.idb.clear();
		return __DEV__ ? trackDevPromise(this.app, p, 'bodyScanCache.clearAll') : p;
	}

	flushToIndexedDB(): Promise<void> {
		const run = async (): Promise<void> => {
			this.clearFlushTimer();
			await this.prosePlane.flushToIndexedDB();
			if (this.disposed || (this.pendingPuts.size === 0 && this.pendingDeletes.size === 0)) {
				return;
			}
			const puts = [...this.pendingPuts.values()];
			const deletes = [...this.pendingDeletes];
			this.pendingPuts.clear();
			this.pendingDeletes.clear();
			await this.idb.flushBatch(puts, deletes);
		};
		const p = run();
		return __DEV__ ? trackDevPromise(this.app, p, 'bodyScanCache.flushBatch') : p;
	}

	dispose(): void {
		if (__DEV__) {
			this.unregisterDevHook?.();
			delete this.unregisterDevHook;
		}
		this.reconcileToken++;
		this.clearFlushTimer();
		this.prosePlane.dispose();
		const puts = [...this.pendingPuts.values()];
		const deletes = [...this.pendingDeletes];
		this.preHydration.clear();
		this.pendingPuts.clear();
		this.pendingDeletes.clear();
		this.store.clear();
		this.onTasksChanged = null;
		this.onExportsChanged = null;
		if (puts.length > 0 || deletes.length > 0) {
			const p = this.idb.flushBatch(puts, deletes).finally(() => this.idb.close());
			if (__DEV__) void trackDevPromise(this.app, p, 'bodyScanCache.disposeFlush');
			else void p;
		} else {
			this.idb.close();
		}
		this.disposed = true;
	}

	private queuePut(entry: BodyScanCacheEntry): void {
		this.pendingDeletes.delete(entry.path);
		this.pendingPuts.set(entry.path, toPersistedBodyScanRecord(entry));
		this.scheduleFlush();
	}

	private scheduleFlush(): void {
		if (this.disposed || this.flushTimer !== null || typeof window === 'undefined') {
			return;
		}
		this.flushTimer = window.setTimeout(() => {
			this.flushTimer = null;
			void this.flushToIndexedDB();
		}, IDB_FLUSH_DEBOUNCE_MS);
	}

	private clearFlushTimer(): void {
		if (this.flushTimer !== null && typeof window !== 'undefined') {
			window.clearTimeout(this.flushTimer);
			this.flushTimer = null;
		}
	}
}
