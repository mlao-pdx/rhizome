import { getDefaultIdbFactory, IdbConnection } from './idb-connection';

export const SENTINEL_SCHEMA_VERSION = 2;
export const RENDER_SENTINEL_STORE_NAME = 'render_sentinels';

export type RenderSentinelStatus = 'running' | 'ok' | 'probation' | 'quarantined';

export interface PersistedRenderSentinelRecord {
	readonly hash: string;
	readonly status: RenderSentinelStatus;
	readonly runId: string;
	readonly records: number;
	readonly outputChars: number;
	readonly outputLines: number;
	readonly lastOkDurationMs: number | null;
	readonly lastOkChars: number | null;
	readonly lastOkLines: number | null;
	readonly updatedAt: number;
}

/**
 * Zero-dependency IndexedDB wrapper for persisting device-local codeblock render crash
 * sentinels across Obsidian sessions (`rhizome-sentinels-<appId>`).
 *
 * @remarks
 * (design, 2026-11-20) Isolated in its own IndexedDB database (`rhizome-sentinels-<appId>`)
 * rather than sharing `BodyScanIdbStore` (`rhizome-<appId>`) so schema bumps or downgrade
 * `VersionError` resets never interfere with the body scan cache. Write-ahead `put()`
 * resolves strictly on `tx.oncomplete` so Chromium's storage process commits `'running'`
 * before `MarkdownRenderer.render` begins heavy DOM layout or PrismJS work. Connection
 * management delegates to {@link IdbConnection}.
 */
export class RenderSentinelIdbStore {
	private readonly connection: IdbConnection;

	constructor(
		dbName: string,
		idbFactory: IDBFactory | null = getDefaultIdbFactory(),
		schemaVersion: number = SENTINEL_SCHEMA_VERSION,
	) {
		this.connection = new IdbConnection({
			dbName,
			schemaVersion,
			idbFactory,
			onUpgrade: (db) => {
				if (db.objectStoreNames.contains(RENDER_SENTINEL_STORE_NAME)) {
					db.deleteObjectStore(RENDER_SENTINEL_STORE_NAME);
				}
				db.createObjectStore(RENDER_SENTINEL_STORE_NAME, { keyPath: 'hash' });
			},
		});
	}

	async getAll(): Promise<PersistedRenderSentinelRecord[]> {
		const db = await this.connection.openOrNull();
		if (!db) {
			return [];
		}
		return new Promise<PersistedRenderSentinelRecord[]>((resolve) => {
			try {
				const tx = db.transaction(RENDER_SENTINEL_STORE_NAME, 'readonly');
				const store = tx.objectStore(RENDER_SENTINEL_STORE_NAME);
				const req = store.getAll();
				req.onsuccess = () => {
					const raw = Array.isArray(req.result) ? req.result : [];
					resolve(raw as PersistedRenderSentinelRecord[]);
				};
				req.onerror = () => resolve([]);
			} catch {
				resolve([]);
			}
		});
	}

	async put(record: PersistedRenderSentinelRecord): Promise<void> {
		const db = await this.connection.openOrNull();
		if (!db) {
			return;
		}
		return new Promise<void>((resolve) => {
			try {
				const tx = db.transaction(RENDER_SENTINEL_STORE_NAME, 'readwrite');
				const store = tx.objectStore(RENDER_SENTINEL_STORE_NAME);
				store.put(record);
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async delete(hash: string): Promise<void> {
		const db = await this.connection.openOrNull();
		if (!db) {
			return;
		}
		return new Promise<void>((resolve) => {
			try {
				const tx = db.transaction(RENDER_SENTINEL_STORE_NAME, 'readwrite');
				const store = tx.objectStore(RENDER_SENTINEL_STORE_NAME);
				store.delete(hash);
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	async flushBatch(
		puts: readonly PersistedRenderSentinelRecord[],
		deletes: readonly string[],
	): Promise<void> {
		if (puts.length === 0 && deletes.length === 0) {
			return;
		}
		const db = await this.connection.openOrNull();
		if (!db) {
			return;
		}
		return new Promise<void>((resolve) => {
			try {
				const tx = db.transaction(RENDER_SENTINEL_STORE_NAME, 'readwrite');
				const store = tx.objectStore(RENDER_SENTINEL_STORE_NAME);
				for (const hash of deletes) {
					store.delete(hash);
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
		const db = await this.connection.openOrNull();
		if (!db) {
			return;
		}
		return new Promise<void>((resolve) => {
			try {
				const tx = db.transaction(RENDER_SENTINEL_STORE_NAME, 'readwrite');
				const store = tx.objectStore(RENDER_SENTINEL_STORE_NAME);
				store.clear();
				tx.oncomplete = () => resolve();
				tx.onerror = () => resolve();
				tx.onabort = () => resolve();
			} catch {
				resolve();
			}
		});
	}

	flushAndClose(
		puts: readonly PersistedRenderSentinelRecord[],
		deletes: readonly string[],
	): void {
		if (puts.length === 0 && deletes.length === 0) {
			this.close();
			return;
		}
		void this.flushBatch(puts, deletes).finally(() => {
			this.close();
		});
	}

	close(): void {
		this.connection.close();
	}
}
