import type { ExtractedTaskInput } from '@core/scanner';
import type { InlinePropertyInput } from '@core/search';

export const SCANNER_SCHEMA_VERSION = 3;
export const BODY_SCAN_STORE_NAME = 'body_text_cache';
export const PROSE_INDEX_STORE_NAME = 'prose_index_cache';

export interface PersistedBodyScanRecord {
	readonly path: string;
	readonly mtime: number;
	readonly size: number;
	readonly bodyDigest: string;
	readonly inlineProperties: readonly InlinePropertyInput[];
	readonly tasks: readonly ExtractedTaskInput[];
}

export interface PersistedProseRecord {
	readonly path: string;
	readonly mtime: number;
	readonly size: number;
	readonly proseDigest: string;
	readonly termTable: string;
	readonly termOffsets: Uint32Array;
	readonly packedPostings: Uint32Array;
	readonly blockSpans: Uint32Array;
}

function getDefaultIdbFactory(): IDBFactory | null {
	if (typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB) {
		return window.indexedDB;
	}
	return null;
}

/**
 * Zero-dependency wrapper around browser `indexedDB` for persisting raw `BodyScanResult`
 * records and lazy per-note prose posting buffers in separate object stores across sessions.
 *
 * @remarks
 * Uses `SCANNER_SCHEMA_VERSION` as the native IndexedDB version integer: bumping the
 * schema version triggers `onupgradeneeded`, which drops and recreates both
 * `'body_text_cache'` and `'prose_index_cache'` at the engine level without deserializing
 * stale records. `getAll()` reads only `'body_text_cache'` so startups without `search(...)`
 * queries never deserialize prose postings.
 */
export class BodyScanIdbStore {
	private readonly dbName: string;
	private readonly schemaVersion: number;
	private readonly idbFactory: IDBFactory | null;
	private dbPromise: Promise<IDBDatabase | null> | null = null;
	private closed = false;

	constructor(
		dbName: string,
		idbFactory: IDBFactory | null = getDefaultIdbFactory(),
		schemaVersion: number = SCANNER_SCHEMA_VERSION,
	) {
		this.dbName = dbName;
		this.idbFactory = idbFactory;
		this.schemaVersion = schemaVersion;
	}

	async getAll(): Promise<PersistedBodyScanRecord[]> {
		const db = await this.getDb();
		if (!db) {
			return [];
		}
		return new Promise<PersistedBodyScanRecord[]>((resolve) => {
			try {
				const tx = db.transaction(BODY_SCAN_STORE_NAME, 'readonly');
				const store = tx.objectStore(BODY_SCAN_STORE_NAME);
				const req = store.getAll();
				req.onsuccess = () => {
					const raw = Array.isArray(req.result) ? req.result : [];
					resolve(raw as PersistedBodyScanRecord[]);
				};
				req.onerror = () => resolve([]);
			} catch {
				resolve([]);
			}
		});
	}

	async getAllProse(): Promise<PersistedProseRecord[]> {
		const db = await this.getDb();
		if (!db || !db.objectStoreNames.contains(PROSE_INDEX_STORE_NAME)) {
			return [];
		}
		return new Promise<PersistedProseRecord[]>((resolve) => {
			try {
				const tx = db.transaction(PROSE_INDEX_STORE_NAME, 'readonly');
				const store = tx.objectStore(PROSE_INDEX_STORE_NAME);
				const req = store.getAll();
				req.onsuccess = () => {
					const raw = Array.isArray(req.result) ? req.result : [];
					resolve(raw as PersistedProseRecord[]);
				};
				req.onerror = () => resolve([]);
			} catch {
				resolve([]);
			}
		});
	}

	async flushBatch(
		puts: readonly PersistedBodyScanRecord[],
		deletes: readonly string[],
	): Promise<void> {
		if (puts.length === 0 && deletes.length === 0) {
			return;
		}
		const db = await this.getDb();
		if (!db) {
			return;
		}
		return new Promise<void>((resolve) => {
			try {
				const tx = db.transaction(BODY_SCAN_STORE_NAME, 'readwrite');
				const store = tx.objectStore(BODY_SCAN_STORE_NAME);
				for (const path of deletes) {
					store.delete(path);
				}
				for (const record of puts) {
					store.put(record);
				}
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async flushProseBatch(
		puts: readonly PersistedProseRecord[],
		deletes: readonly string[],
	): Promise<void> {
		if (puts.length === 0 && deletes.length === 0) {
			return;
		}
		const db = await this.getDb();
		if (!db || !db.objectStoreNames.contains(PROSE_INDEX_STORE_NAME)) {
			return;
		}
		return new Promise<void>((resolve) => {
			try {
				const tx = db.transaction(PROSE_INDEX_STORE_NAME, 'readwrite');
				const store = tx.objectStore(PROSE_INDEX_STORE_NAME);
				for (const path of deletes) {
					store.delete(path);
				}
				for (const record of puts) {
					store.put(record);
				}
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async clear(): Promise<void> {
		const db = await this.getDb();
		if (!db) {
			return;
		}
		const clearStore = (storeName: string): Promise<void> =>
			new Promise<void>((resolve) => {
				try {
					if (!db.objectStoreNames.contains(storeName)) {
						resolve();
						return;
					}
					const tx = db.transaction(storeName, 'readwrite');
					tx.objectStore(storeName).clear();
					tx.oncomplete = () => resolve();
					tx.onerror = () => resolve();
					tx.onabort = () => resolve();
				} catch {
					resolve();
				}
			});
		await clearStore(BODY_SCAN_STORE_NAME);
		await clearStore(PROSE_INDEX_STORE_NAME);
	}

	close(): void {
		this.closed = true;
		const p = this.dbPromise;
		this.dbPromise = null;
		if (p) {
			void p.then((db) => {
				try {
					db?.close();
				} catch {
					// Ignore close errors on shutdown
				}
			});
		}
	}

	private getDb(): Promise<IDBDatabase | null> {
		if (this.closed || !this.idbFactory) {
			return Promise.resolve(null);
		}
		this.dbPromise ??= this.openWithFallback(this.idbFactory, true);
		return this.dbPromise;
	}

	private openWithFallback(
		factory: IDBFactory,
		allowVersionReset: boolean,
	): Promise<IDBDatabase | null> {
		return new Promise<IDBDatabase | null>((resolve) => {
			let req: IDBOpenDBRequest;
			try {
				req = factory.open(this.dbName, this.schemaVersion);
			} catch {
				resolve(null);
				return;
			}

			req.onupgradeneeded = () => {
				const db = req.result;
				if (db.objectStoreNames.contains(BODY_SCAN_STORE_NAME)) {
					db.deleteObjectStore(BODY_SCAN_STORE_NAME);
				}
				db.createObjectStore(BODY_SCAN_STORE_NAME, { keyPath: 'path' });
				if (db.objectStoreNames.contains(PROSE_INDEX_STORE_NAME)) {
					db.deleteObjectStore(PROSE_INDEX_STORE_NAME);
				}
				db.createObjectStore(PROSE_INDEX_STORE_NAME, { keyPath: 'path' });
			};

			req.onsuccess = () => {
				const db = req.result;
				if (this.closed) {
					db.close();
					resolve(null);
					return;
				}
				db.onversionchange = () => {
					db.close();
					this.dbPromise = null;
				};
				resolve(db);
			};

			req.onerror = () => {
				const errName = req.error?.name;
				if (allowVersionReset && errName === 'VersionError') {
					try {
						const delReq = factory.deleteDatabase(this.dbName);
						delReq.onsuccess = () => {
							void this.openWithFallback(factory, false).then(resolve);
						};
						delReq.onerror = () => resolve(null);
						delReq.onblocked = () => resolve(null);
						return;
					} catch {
						resolve(null);
						return;
					}
				}
				resolve(null);
			};

			req.onblocked = () => resolve(null);
		});
	}
}
