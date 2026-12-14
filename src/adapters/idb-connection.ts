export const IDB_OPEN_TIMEOUT_MS = 1_500;

export type IdbConnectionErrorCode =
	'UNAVAILABLE' | 'DISPOSED' | 'TIMEOUT' | 'BLOCKED' | 'OPEN_FAILED';

/**
 * Typed error raised when an {@link IdbConnection} cannot open a database handle due to
 * disposal, missing `IDBFactory`, open timeout, blocking connection, or storage failure.
 */
export class IdbConnectionError extends Error {
	public readonly code: IdbConnectionErrorCode;

	public constructor(code: IdbConnectionErrorCode, message: string, cause?: unknown) {
		super(message, cause !== undefined ? { cause } : undefined);
		this.name = 'IdbConnectionError';
		this.code = code;
	}
}

export interface IdbConnectionOptions {
	readonly dbName: string;
	readonly schemaVersion: number;
	readonly onUpgrade: (db: IDBDatabase, event: IDBVersionChangeEvent) => void;
	readonly idbFactory?: IDBFactory | null | undefined;
	readonly timeoutMs?: number | undefined;
}

export function getDefaultIdbFactory(): IDBFactory | null {
	if (typeof window !== 'undefined' && 'indexedDB' in window && window.indexedDB) {
		return window.indexedDB;
	}
	return null;
}

function safeCloseDb(db: IDBDatabase | null | undefined): void {
	if (!db) return;
	try {
		db.close();
	} catch {
		// Ignore close errors on shutdown or stale handle cleanup
	}
}

/**
 * Shared IndexedDB lifecycle helper managing bounded-timeout connection opening (`1,500 ms`),
 * one-shot `VersionError` downgrade recovery, failed-promise reset on error/blocked/timeout
 * or `onversionchange`, and deterministic `db.close()` disposal on plugin unload.
 */
export class IdbConnection {
	public readonly dbName: string;
	public readonly schemaVersion: number;
	private readonly onUpgrade: (db: IDBDatabase, event: IDBVersionChangeEvent) => void;
	private readonly idbFactory: IDBFactory | null;
	private readonly timeoutMs: number;
	private dbPromise: Promise<IDBDatabase> | null = null;
	private activeDb: IDBDatabase | null = null;
	private disposed = false;

	public constructor(options: IdbConnectionOptions) {
		this.dbName = options.dbName;
		this.schemaVersion = options.schemaVersion;
		this.onUpgrade = options.onUpgrade;
		this.idbFactory =
			options.idbFactory !== undefined ? options.idbFactory : getDefaultIdbFactory();
		this.timeoutMs = options.timeoutMs ?? IDB_OPEN_TIMEOUT_MS;
	}

	public get isDisposed(): boolean {
		return this.disposed;
	}

	public open(): Promise<IDBDatabase> {
		if (this.disposed) {
			return Promise.reject(
				new IdbConnectionError('DISPOSED', `IndexedDB "${this.dbName}" is disposed.`),
			);
		}
		if (!this.idbFactory) {
			return Promise.reject(
				new IdbConnectionError(
					'UNAVAILABLE',
					`IndexedDB unavailable for "${this.dbName}".`,
				),
			);
		}
		if (this.dbPromise !== null) {
			return this.dbPromise;
		}
		const attempt = this.openAttempt(this.idbFactory);
		this.dbPromise = attempt;
		void attempt.catch(() => {
			if (this.dbPromise === attempt) {
				this.dbPromise = null;
			}
		});
		return attempt;
	}

	public async openOrNull(): Promise<IDBDatabase | null> {
		try {
			return await this.open();
		} catch (err: unknown) {
			if (err instanceof IdbConnectionError) {
				return null;
			}
			throw err;
		}
	}

	public close(): void {
		this.disposed = true;
		const inFlight = this.dbPromise;
		this.dbPromise = null;
		if (this.activeDb !== null) {
			safeCloseDb(this.activeDb);
			this.activeDb = null;
		}
		if (inFlight !== null) {
			void inFlight.then(
				(db) => safeCloseDb(db),
				() => {},
			);
		}
	}

	private openAttempt(factory: IDBFactory): Promise<IDBDatabase> {
		let attemptRef: Promise<IDBDatabase> | null = null;
		const promise = new Promise<IDBDatabase>((resolve, reject) => {
			const hasWin = typeof window !== 'undefined';
			let settled = false;
			let timer: number | null = hasWin
				? window.setTimeout(() => {
						timer = null;
						fail('TIMEOUT', `IndexedDB "${this.dbName}" open timed out.`);
					}, this.timeoutMs)
				: null;

			const clearTimer = (): void => {
				if (timer !== null && hasWin) {
					window.clearTimeout(timer);
					timer = null;
				}
			};
			const resetCached = (): void => {
				if (this.dbPromise === attemptRef) this.dbPromise = null;
			};
			const fail = (code: IdbConnectionErrorCode, msg: string, cause?: unknown): void => {
				if (settled) return;
				settled = true;
				clearTimer();
				resetCached();
				reject(new IdbConnectionError(code, msg, cause));
			};
			const succeed = (db: IDBDatabase): void => {
				if (settled || this.disposed) {
					safeCloseDb(db);
					fail('DISPOSED', `IndexedDB "${this.dbName}" closed while opening.`);
					return;
				}
				settled = true;
				clearTimer();
				this.activeDb = db;
				db.onversionchange = () => {
					safeCloseDb(db);
					if (this.activeDb === db) this.activeDb = null;
					resetCached();
				};
				resolve(db);
			};

			const runOpen = (allowVersionReset: boolean): void => {
				if (settled || this.disposed) {
					fail('DISPOSED', `IndexedDB "${this.dbName}" closed before open.`);
					return;
				}
				let req: IDBOpenDBRequest;
				try {
					req = factory.open(this.dbName, this.schemaVersion);
				} catch (cause: unknown) {
					fail('OPEN_FAILED', `Failed to open "${this.dbName}".`, cause);
					return;
				}

				req.onupgradeneeded = (ev) => {
					if (settled || this.disposed) {
						try {
							req.transaction?.abort();
						} catch {
							// Ignore abort errors on already-finishing transactions
						}
						return;
					}
					this.onUpgrade(req.result, ev);
				};
				req.onsuccess = () => succeed(req.result);
				req.onblocked = () => fail('BLOCKED', `IndexedDB "${this.dbName}" blocked.`);
				req.onerror = () => {
					if (settled || this.disposed) {
						fail('DISPOSED', `IndexedDB "${this.dbName}" closed.`);
						return;
					}
					if (allowVersionReset && req.error?.name === 'VersionError') {
						try {
							const delReq = factory.deleteDatabase(this.dbName);
							delReq.onsuccess = () => runOpen(false);
							delReq.onerror = () =>
								fail(
									'OPEN_FAILED',
									`Delete "${this.dbName}" failed.`,
									delReq.error,
								);
							delReq.onblocked = () =>
								fail('BLOCKED', `Delete "${this.dbName}" blocked.`);
							return;
						} catch (cause: unknown) {
							fail('OPEN_FAILED', `Delete "${this.dbName}" threw.`, cause);
							return;
						}
					}
					fail('OPEN_FAILED', `IndexedDB "${this.dbName}" open failed.`, req.error);
				};
			};

			runOpen(true);
		});
		attemptRef = promise;
		return promise;
	}
}
