import type { App, CachedMetadata, TFile } from 'obsidian';
import {
	extractNoteProse,
	type ExtractedNoteProse,
	type ObsidianBodyScannerCacheInput,
} from '@core/scanner';
import { ProseIndex } from '@core/search';
import type { LoggerPort } from '@ports/logger-port';
import type { BodyScanIdbStore, PersistedProseRecord } from './body-scan-idb';
import { registerDevFlushHook, trackDevPromise } from './dev-quiescence';
import { markSensitive } from './logger-format';

export const PROSE_TYPING_DEBOUNCE_MS = 1000;
const PROSE_IDB_FLUSH_DEBOUNCE_MS = 250;
const PROSE_RECONCILE_BATCH_SIZE = 25;

interface PendingProseEdit {
	readonly file: Pick<TFile, 'path' | 'stat'>;
	readonly text: string;
	readonly cache: CachedMetadata | ObsidianBodyScannerCacheInput | null | undefined;
}

/**
 * Lazy-hydrated, idle-debounced prose indexing plane owned by `BodyScanCache`.
 *
 * Isolates ordinary prose keystrokes from `structuralBodyRev` (`NormalizedDocumentCache`):
 * nothing is allocated or read from `'prose_index_cache'` until the first `search(...)`
 * query executes, and subsequent live edits coalesce on a 1000 ms idle debounce timer.
 */
export class ProseScanPlane {
	private readonly app: App;
	private readonly logger: LoggerPort | undefined;
	private readonly idb: BodyScanIdbStore;
	private readonly nowFn: () => number;
	private readonly isIgnoredEntry: (
		path: string,
		cache?: CachedMetadata | ObsidianBodyScannerCacheInput | null,
	) => boolean;
	private readonly debounceMs: number;

	private proseIndex: ProseIndex | null = null;
	private hydrationPromise: Promise<ProseIndex> | null = null;
	private readonly persistedMeta = new Map<string, PersistedProseRecord>();
	private readonly pendingEdits = new Map<string, PendingProseEdit>();
	private readonly pendingPuts = new Map<string, PersistedProseRecord>();
	private readonly pendingDeletes = new Set<string>();
	private typingTimer: number | null = null;
	private idbFlushTimer: number | null = null;
	private proseRev = 0;
	private generation = 0;
	private disposed = false;
	private onProseChanged: (() => void) | null = null;
	declare private unregisterDevHooks?: () => void;

	constructor(options: {
		readonly app: App;
		readonly logger?: LoggerPort | undefined;
		readonly idb: BodyScanIdbStore;
		readonly nowFn: () => number;
		readonly isIgnoredEntry: (
			path: string,
			cache?: CachedMetadata | ObsidianBodyScannerCacheInput | null,
		) => boolean;
		readonly debounceMs?: number | undefined;
	}) {
		this.app = options.app;
		this.logger = options.logger;
		this.idb = options.idb;
		this.nowFn = options.nowFn;
		this.isIgnoredEntry = options.isIgnoredEntry;
		this.debounceMs = options.debounceMs ?? PROSE_TYPING_DEBOUNCE_MS;
		if (__DEV__) {
			const unregProse = registerDevFlushHook(this.app, 'prose', () => {
				if (this.disposed || (this.typingTimer === null && this.pendingEdits.size === 0)) {
					return false;
				}
				this.flushPendingEdits(true);
				return true;
			});
			const unregIdb = registerDevFlushHook(this.app, 'idb', async () => {
				if (
					this.disposed ||
					(this.idbFlushTimer === null &&
						this.pendingPuts.size === 0 &&
						this.pendingDeletes.size === 0)
				) {
					return false;
				}
				await this.flushToIndexedDB();
				return true;
			});
			this.unregisterDevHooks = () => {
				unregProse();
				unregIdb();
			};
		}
	}

	get revision(): number {
		return this.proseRev;
	}

	get isHydrated(): boolean {
		return this.proseIndex !== null;
	}

	setOnProseChanged(listener: (() => void) | null): void {
		this.onProseChanged = listener;
	}

	/**
	 * Buffers a live edit on the 1000 ms idle debounce timer when the prose index has
	 * already been activated by at least one `search(...)` query.
	 */
	queueLiveEdit(
		file: Pick<TFile, 'path' | 'stat'>,
		text: string,
		cache?: CachedMetadata | ObsidianBodyScannerCacheInput | null,
	): void {
		if (this.disposed || this.proseIndex === null) {
			return;
		}
		this.pendingEdits.set(file.path, { file, text, cache });
		this.scheduleTypingFlush();
	}

	/**
	 * Synchronously processes any buffered live prose edits, updating `ProseIndex`,
	 * queueing IDB persistence, and returning the number of notes whose `proseDigest` changed.
	 */
	flushPendingEdits(notifyListener = false): number {
		this.clearTypingTimer();
		if (this.disposed || this.proseIndex === null || this.pendingEdits.size === 0) {
			this.pendingEdits.clear();
			return 0;
		}
		const batch = [...this.pendingEdits.values()];
		this.pendingEdits.clear();
		let changedCount = 0;

		for (const item of batch) {
			if (this.isIgnoredEntry(item.file.path, item.cache)) {
				if (this.evictPath(item.file.path)) changedCount++;
				continue;
			}
			const extracted = extractNoteProse(item.text, item.cache);
			if (this.applyExtracted(item.file, extracted)) {
				changedCount++;
			}
		}

		if (changedCount > 0) {
			this.proseRev++;
			if (notifyListener) {
				this.onProseChanged?.();
			}
		}
		return changedCount;
	}

	/** Lazily hydrates `ProseIndex` from IDB + live vault delta on first `search(...)` run. */
	ensureReady(): Promise<ProseIndex> {
		if (this.proseIndex !== null) {
			this.flushPendingEdits(false);
			return Promise.resolve(this.proseIndex);
		}
		if (this.hydrationPromise === null) {
			const p = this.hydrateAndReconcile();
			this.hydrationPromise = __DEV__
				? trackDevPromise(this.app, p, 'prosePlane.hydrate')
				: p;
		}
		return this.hydrationPromise;
	}

	/** Reconciles the live vault against `ProseIndex` when already hydrated. */
	reconcileIfHydrated(): Promise<number> {
		if (this.disposed || this.proseIndex === null) {
			return Promise.resolve(0);
		}
		this.flushPendingEdits(false);
		const p = this.reconcileLiveFiles(this.proseIndex, this.generation);
		return __DEV__ ? trackDevPromise(this.app, p, 'prosePlane.reconcile') : p;
	}

	delete(path: string): boolean {
		if (this.disposed || path.length === 0) return false;
		this.pendingEdits.delete(path);
		const evicted = this.evictPath(path);
		if (evicted) {
			this.proseRev++;
		}
		return evicted;
	}

	rename(oldPath: string, newPath: string): boolean {
		if (this.disposed || !oldPath || !newPath || oldPath === newPath) {
			return false;
		}
		if (this.isIgnoredEntry(newPath, null)) {
			const r1 = this.evictPath(oldPath);
			const r2 = this.evictPath(newPath);
			if (r1 || r2) this.proseRev++;
			return r1 || r2;
		}

		const pending = this.pendingEdits.get(oldPath);
		if (pending !== undefined) {
			this.pendingEdits.delete(oldPath);
			this.pendingEdits.set(newPath, {
				file: { path: newPath, stat: pending.file.stat },
				text: pending.text,
				cache: pending.cache,
			});
		}

		this.pendingPuts.delete(oldPath);
		this.pendingDeletes.add(oldPath);

		let changed = false;
		if (this.proseIndex !== null && this.proseIndex.rename(oldPath, newPath)) {
			changed = true;
		}
		const prevRec = this.persistedMeta.get(oldPath);
		if (prevRec !== undefined) {
			this.persistedMeta.delete(oldPath);
			const movedRec: PersistedProseRecord = { ...prevRec, path: newPath };
			this.persistedMeta.set(newPath, movedRec);
			this.queueIdbPut(movedRec);
			changed = true;
		} else {
			this.scheduleIdbFlush();
		}

		if (changed) {
			this.proseRev++;
		}
		return changed;
	}

	clearInMemory(): void {
		this.generation++;
		this.clearTypingTimer();
		this.clearIdbFlushTimer();
		this.pendingEdits.clear();
		this.pendingPuts.clear();
		this.pendingDeletes.clear();
		this.persistedMeta.clear();
		this.hydrationPromise = null;
		if (this.proseIndex !== null) {
			this.proseIndex.clear();
			this.proseIndex = null;
			this.proseRev++;
		}
	}

	flushToIndexedDB(): Promise<void> {
		this.clearIdbFlushTimer();
		if (this.disposed || (this.pendingPuts.size === 0 && this.pendingDeletes.size === 0)) {
			return Promise.resolve();
		}
		const puts = [...this.pendingPuts.values()];
		const deletes = [...this.pendingDeletes];
		this.pendingPuts.clear();
		this.pendingDeletes.clear();
		const p = this.idb.flushProseBatch(puts, deletes);
		return __DEV__ ? trackDevPromise(this.app, p, 'prosePlane.flushProseBatch') : p;
	}

	dispose(): void {
		if (__DEV__) {
			this.unregisterDevHooks?.();
			delete this.unregisterDevHooks;
		}
		this.generation++;
		this.clearTypingTimer();
		this.clearIdbFlushTimer();
		const puts = [...this.pendingPuts.values()];
		const deletes = [...this.pendingDeletes];
		this.pendingEdits.clear();
		this.pendingPuts.clear();
		this.pendingDeletes.clear();
		this.persistedMeta.clear();
		this.proseIndex?.clear();
		this.proseIndex = null;
		this.hydrationPromise = null;
		if (puts.length > 0 || deletes.length > 0) {
			const p = this.idb.flushProseBatch(puts, deletes);
			if (__DEV__) {
				void trackDevPromise(this.app, p, 'prosePlane.disposeFlush');
			} else {
				void p;
			}
		}
		this.disposed = true;
	}

	private async hydrateAndReconcile(): Promise<ProseIndex> {
		const gen = this.generation;
		const index = new ProseIndex();
		const storedRecords = await this.idb.getAllProse();
		if (this.disposed || gen !== this.generation) {
			this.hydrationPromise = null;
			return index;
		}

		const toU32 = (v: unknown): Uint32Array =>
			v instanceof Uint32Array
				? v
				: Array.isArray(v)
					? Uint32Array.from(v as number[])
					: new Uint32Array(0);
		const now = this.nowFn();
		for (const rec of storedRecords) {
			if (!rec || typeof rec.path !== 'string' || rec.path.length === 0) continue;
			if (this.isIgnoredEntry(rec.path, null)) {
				this.pendingDeletes.add(rec.path);
				continue;
			}
			const clamped: PersistedProseRecord = {
				path: rec.path,
				mtime: Math.min(rec.mtime, now),
				size: rec.size,
				proseDigest: rec.proseDigest,
				termTable: typeof rec.termTable === 'string' ? rec.termTable : '',
				termOffsets: toU32(rec.termOffsets),
				packedPostings: toU32(rec.packedPostings),
				blockSpans: toU32(rec.blockSpans),
			};
			this.persistedMeta.set(clamped.path, clamped);
			index.upsertExtracted(clamped.path, clamped);
		}

		await this.reconcileLiveFiles(index, gen);
		if (this.disposed || gen !== this.generation) {
			this.hydrationPromise = null;
			return index;
		}

		this.proseIndex = index;
		this.hydrationPromise = null;
		this.flushPendingEdits(false);
		this.proseRev++;
		void this.flushToIndexedDB();
		return index;
	}

	private async reconcileLiveFiles(index: ProseIndex, gen: number): Promise<number> {
		const now = this.nowFn();
		const files = this.app.vault.getMarkdownFiles();
		const livePaths = new Set<string>();
		const misses: TFile[] = [];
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
				if (this.evictPathFromIndex(index, file.path)) changed++;
				continue;
			}
			livePaths.add(file.path);
			const stored = this.persistedMeta.get(file.path);
			const rawMtime = file.stat?.mtime ?? 0;
			const size = file.stat?.size ?? 0;
			if (
				stored !== undefined &&
				rawMtime <= now &&
				stored.mtime === rawMtime &&
				stored.size === size
			) {
				continue;
			}
			misses.push(file);
		}

		for (const existingPath of [...this.persistedMeta.keys()]) {
			if (!livePaths.has(existingPath)) {
				if (this.evictPathFromIndex(index, existingPath)) changed++;
			}
		}

		for (let i = 0; i < misses.length; i += PROSE_RECONCILE_BATCH_SIZE) {
			if (this.disposed || gen !== this.generation) break;
			const batch = misses.slice(i, i + PROSE_RECONCILE_BATCH_SIZE);
			for (const file of batch) {
				if (this.disposed || gen !== this.generation) break;
				if ((file as { deleted?: boolean }).deleted) continue;
				if (this.pendingEdits.has(file.path)) continue;
				let text: string;
				try {
					text = await this.app.vault.cachedRead(file);
				} catch (error) {
					const errStr = String(error);
					if (!errStr.includes('ENOENT')) {
						this.logger?.log(
							'warn',
							`Failed to read note prose for indexing: ${markSensitive(file.path)}`,
							{ source: 'scanner.prose', error: markSensitive(errStr) },
						);
					}
					continue;
				}
				if (this.disposed || gen !== this.generation) break;
				if (this.pendingEdits.has(file.path)) continue;
				const latestCache = this.app.metadataCache.getFileCache(file);
				if (this.isIgnoredEntry(file.path, latestCache)) {
					if (this.evictPathFromIndex(index, file.path)) changed++;
					continue;
				}
				const extracted = extractNoteProse(text, latestCache);
				if (this.applyExtractedToIndex(index, file, extracted)) {
					changed++;
				}
			}
		}

		if (changed > 0 && index === this.proseIndex) {
			this.proseRev++;
		}
		this.scheduleIdbFlush();
		return changed;
	}

	private applyExtracted(
		file: Pick<TFile, 'path' | 'stat'>,
		extracted: ExtractedNoteProse,
	): boolean {
		return this.proseIndex !== null
			? this.applyExtractedToIndex(this.proseIndex, file, extracted)
			: false;
	}

	private applyExtractedToIndex(
		index: ProseIndex,
		file: Pick<TFile, 'path' | 'stat'>,
		extracted: ExtractedNoteProse,
	): boolean {
		const clampedMtime = Math.min(file.stat?.mtime ?? 0, this.nowFn());
		const size = file.stat?.size ?? 0;
		const digestChanged = index.upsertExtracted(file.path, extracted);
		const prevRec = this.persistedMeta.get(file.path);
		if (
			prevRec === undefined ||
			prevRec.mtime !== clampedMtime ||
			prevRec.size !== size ||
			prevRec.proseDigest !== extracted.proseDigest
		) {
			const rec: PersistedProseRecord = {
				path: file.path,
				mtime: clampedMtime,
				size,
				proseDigest: extracted.proseDigest,
				termTable: extracted.termTable,
				termOffsets: extracted.termOffsets,
				packedPostings: extracted.packedPostings,
				blockSpans: extracted.blockSpans,
			};
			this.persistedMeta.set(file.path, rec);
			this.queueIdbPut(rec);
		}
		return digestChanged;
	}

	private evictPath(path: string): boolean {
		if (this.proseIndex !== null) {
			return this.evictPathFromIndex(this.proseIndex, path);
		}
		const hadMeta = this.persistedMeta.delete(path);
		this.pendingPuts.delete(path);
		this.pendingDeletes.add(path);
		this.scheduleIdbFlush();
		return hadMeta;
	}

	private evictPathFromIndex(index: ProseIndex, path: string): boolean {
		const removedIndex = index.delete(path);
		const removedMeta = this.persistedMeta.delete(path);
		this.pendingPuts.delete(path);
		this.pendingDeletes.add(path);
		this.scheduleIdbFlush();
		return removedIndex || removedMeta;
	}

	private queueIdbPut(rec: PersistedProseRecord): void {
		this.pendingDeletes.delete(rec.path);
		this.pendingPuts.set(rec.path, rec);
		this.scheduleIdbFlush();
	}

	private scheduleTypingFlush(): void {
		if (this.disposed || typeof window === 'undefined') return;
		if (this.typingTimer !== null) {
			window.clearTimeout(this.typingTimer);
		}
		this.typingTimer = window.setTimeout(() => {
			this.typingTimer = null;
			this.flushPendingEdits(true);
		}, this.debounceMs);
	}

	private clearTypingTimer(): void {
		if (this.typingTimer !== null && typeof window !== 'undefined') {
			window.clearTimeout(this.typingTimer);
			this.typingTimer = null;
		}
	}

	private scheduleIdbFlush(): void {
		if (
			this.disposed ||
			this.idbFlushTimer !== null ||
			typeof window === 'undefined' ||
			(this.pendingPuts.size === 0 && this.pendingDeletes.size === 0)
		) {
			return;
		}
		this.idbFlushTimer = window.setTimeout(() => {
			this.idbFlushTimer = null;
			void this.flushToIndexedDB();
		}, PROSE_IDB_FLUSH_DEBOUNCE_MS);
	}

	private clearIdbFlushTimer(): void {
		if (this.idbFlushTimer !== null && typeof window !== 'undefined') {
			window.clearTimeout(this.idbFlushTimer);
			this.idbFlushTimer = null;
		}
	}
}
