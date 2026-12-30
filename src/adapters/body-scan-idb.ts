import type {
	ExtractedTaskInput,
	ScannedExportedCodeblock,
	ScannedPositionMarker,
} from '@core/scanner';
import type { InlinePropertyInput } from '@core/search';
import { getDefaultIdbFactory, IdbConnection } from './idb-connection';

export const SCANNER_SCHEMA_VERSION = 11;
export const BODY_SCAN_STORE_NAME = 'body_text_cache';
export const PROSE_INDEX_STORE_NAME = 'prose_index_cache';

export interface PersistedBodyScanRecord {
	readonly path: string;
	readonly mtime: number;
	readonly size: number;
	readonly bodyDigest: string;
	readonly inlineProperties: readonly InlinePropertyInput[];
	readonly tasks: readonly ExtractedTaskInput[];
	readonly exportedCodeblocks?: readonly ScannedExportedCodeblock[] | undefined;
	readonly positionMarkers?: readonly ScannedPositionMarker[] | undefined;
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
	readonly sentenceWords: Uint16Array;
	readonly paragraphSentenceCounts: Uint16Array;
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
 * queries never deserialize prose postings. Connection opening, `1,500 ms` timeout bounds,
 * `VersionError` recovery, and unload disposal delegate to {@link IdbConnection}.
 */
export class BodyScanIdbStore {
	private readonly connection: IdbConnection;

	constructor(
		dbName: string,
		idbFactory: IDBFactory | null = getDefaultIdbFactory(),
		schemaVersion: number = SCANNER_SCHEMA_VERSION,
	) {
		this.connection = new IdbConnection({
			dbName,
			schemaVersion,
			idbFactory,
			onUpgrade: (db) => {
				if (db.objectStoreNames.contains(BODY_SCAN_STORE_NAME)) {
					db.deleteObjectStore(BODY_SCAN_STORE_NAME);
				}
				db.createObjectStore(BODY_SCAN_STORE_NAME, { keyPath: 'path' });
				if (db.objectStoreNames.contains(PROSE_INDEX_STORE_NAME)) {
					db.deleteObjectStore(PROSE_INDEX_STORE_NAME);
				}
				db.createObjectStore(PROSE_INDEX_STORE_NAME, { keyPath: 'path' });
			},
		});
	}

	async getAll(): Promise<PersistedBodyScanRecord[]> {
		const db = await this.connection.openOrNull();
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
		const db = await this.connection.openOrNull();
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
		const db = await this.connection.openOrNull();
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
		const db = await this.connection.openOrNull();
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
		const db = await this.connection.openOrNull();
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
		this.connection.close();
	}
}

const toU32 = (v: unknown): Uint32Array =>
	v instanceof Uint32Array
		? v
		: Array.isArray(v)
			? Uint32Array.from(v as number[])
			: new Uint32Array(0);
const toU16 = (v: unknown): Uint16Array =>
	v instanceof Uint16Array
		? v
		: Array.isArray(v)
			? Uint16Array.from(v as number[])
			: new Uint16Array(0);

export function normalizeStoredProseRecord(
	rec: PersistedProseRecord,
	now: number,
): PersistedProseRecord | null {
	if (typeof rec.proseDigest !== 'string' || rec.proseDigest.length === 0) return null;
	const termTable = typeof rec.termTable === 'string' ? rec.termTable : '';
	const expectedOffsetsLen = termTable.length > 0 ? termTable.split('\n').length + 1 : 1;
	const termOffsets = toU32(rec.termOffsets);
	const packedPostings = toU32(rec.packedPostings);
	const blockSpans = toU32(rec.blockSpans);
	const sentenceWords = toU16(rec.sentenceWords);
	const paragraphSentenceCounts = toU16(rec.paragraphSentenceCounts);
	if (
		termOffsets.length !== expectedOffsetsLen ||
		(termOffsets[termOffsets.length - 1] ?? 0) > packedPostings.length ||
		(blockSpans.length & 1) !== 0
	) {
		return null;
	}
	return {
		path: rec.path,
		mtime: Math.min(rec.mtime, now),
		size: rec.size,
		proseDigest: rec.proseDigest,
		termTable,
		termOffsets,
		packedPostings,
		blockSpans,
		sentenceWords,
		paragraphSentenceCounts,
	};
}

export function buildPersistedProseRecord(
	path: string,
	clampedMtime: number,
	size: number,
	extracted: import('@core/scanner').ExtractedNoteProse,
): PersistedProseRecord {
	return {
		path,
		mtime: clampedMtime,
		size,
		proseDigest: extracted.proseDigest,
		termTable: extracted.termTable,
		termOffsets: extracted.termOffsets,
		packedPostings: extracted.packedPostings,
		blockSpans: extracted.blockSpans,
		sentenceWords: extracted.sentenceWords,
		paragraphSentenceCounts: extracted.paragraphSentenceCounts,
	};
}
