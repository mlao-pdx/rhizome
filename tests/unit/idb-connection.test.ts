import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	IDB_OPEN_TIMEOUT_MS,
	IdbConnection,
	IdbConnectionError,
} from '../../src/adapters/idb-connection';

if (typeof window === 'undefined') {
	(global as { window?: unknown }).window = global;
}

interface ControllableOpenRequest {
	result: IDBDatabase | undefined;
	error: DOMException | null;
	onupgradeneeded: ((ev: IDBVersionChangeEvent) => void) | null;
	onsuccess: (() => void) | null;
	onerror: (() => void) | null;
	onblocked: (() => void) | null;
}

function makeStubDb(name = 'test-db'): IDBDatabase & { closedCount: number } {
	const db = {
		name,
		closedCount: 0,
		onversionchange: null as (() => void) | null,
		close() {
			this.closedCount += 1;
		},
	};
	return db as unknown as IDBDatabase & { closedCount: number };
}

describe('IdbConnection (M1)', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('returns UNAVAILABLE / null when idbFactory is null', async () => {
		const conn = new IdbConnection({
			dbName: 'no-factory',
			schemaVersion: 1,
			idbFactory: null,
			onUpgrade: () => {},
		});

		await expect(conn.open()).rejects.toMatchObject({
			name: 'IdbConnectionError',
			code: 'UNAVAILABLE',
		});
		expect(await conn.openOrNull()).toBeNull();
	});

	it('times out after 1,500 ms, closes late-arriving DB handles, and self-heals on subsequent open()', async () => {
		vi.useFakeTimers();
		const requests: ControllableOpenRequest[] = [];
		const factory = {
			open: () => {
				const req: ControllableOpenRequest = {
					result: undefined,
					error: null,
					onupgradeneeded: null,
					onsuccess: null,
					onerror: null,
					onblocked: null,
				};
				requests.push(req);
				return req as unknown as IDBOpenDBRequest;
			},
		} as unknown as IDBFactory;

		const conn = new IdbConnection({
			dbName: 'timeout-db',
			schemaVersion: 1,
			idbFactory: factory,
			onUpgrade: () => {},
		});

		const firstOpen = conn.open();
		const caughtPromise = firstOpen.catch((e: unknown) => e);
		// Concurrent open() coalesces onto the same in-flight promise
		expect(conn.open()).toBe(firstOpen);

		await vi.advanceTimersByTimeAsync(IDB_OPEN_TIMEOUT_MS);
		const err = await caughtPromise;
		expect(err).toBeInstanceOf(IdbConnectionError);
		expect((err as IdbConnectionError).code).toBe('TIMEOUT');

		// Late resolution on the timed-out request immediately closes the orphaned handle
		const lateDb = makeStubDb('late');
		requests[0]!.result = lateDb;
		requests[0]!.onsuccess?.();
		expect(lateDb.closedCount).toBe(1);

		// Self-healing: subsequent open() creates a fresh request and succeeds!
		const secondOpen = conn.open();
		expect(requests).toHaveLength(2);
		const healthyDb = makeStubDb('healthy');
		requests[1]!.result = healthyDb;
		requests[1]!.onsuccess?.();

		expect(await secondOpen).toBe(healthyDb);
		expect(healthyDb.closedCount).toBe(0);
		conn.close();
		expect(healthyDb.closedCount).toBe(1);
	});

	it('resets dbPromise on onblocked, closes late-arriving DB handles, and recovers on retry', async () => {
		const requests: ControllableOpenRequest[] = [];
		const factory = {
			open: () => {
				const req: ControllableOpenRequest = {
					result: undefined,
					error: null,
					onupgradeneeded: null,
					onsuccess: null,
					onerror: null,
					onblocked: null,
				};
				requests.push(req);
				return req as unknown as IDBOpenDBRequest;
			},
		} as unknown as IDBFactory;

		const conn = new IdbConnection({
			dbName: 'blocked-db',
			schemaVersion: 2,
			idbFactory: factory,
			onUpgrade: () => {},
		});

		const blockedOpen = conn.open();
		requests[0]!.onblocked?.();
		await expect(blockedOpen).rejects.toMatchObject({
			name: 'IdbConnectionError',
			code: 'BLOCKED',
		});

		// Late onsuccess after unblock closes the unreferenced handle
		const lateBlockedDb = makeStubDb('late-blocked');
		requests[0]!.result = lateBlockedDb;
		requests[0]!.onsuccess?.();
		expect(lateBlockedDb.closedCount).toBe(1);

		// Retry succeeds cleanly
		const retryOpen = conn.open();
		const retryDb = makeStubDb('retry-ok');
		requests[1]!.result = retryDb;
		requests[1]!.onsuccess?.();
		expect(await retryOpen).toBe(retryDb);
		conn.close();
	});

	it('closes active handle and resets dbPromise on db.onversionchange', async () => {
		const requests: ControllableOpenRequest[] = [];
		const factory = {
			open: () => {
				const req: ControllableOpenRequest = {
					result: undefined,
					error: null,
					onupgradeneeded: null,
					onsuccess: null,
					onerror: null,
					onblocked: null,
				};
				requests.push(req);
				return req as unknown as IDBOpenDBRequest;
			},
		} as unknown as IDBFactory;

		const conn = new IdbConnection({
			dbName: 'versionchange-db',
			schemaVersion: 1,
			idbFactory: factory,
			onUpgrade: () => {},
		});

		const p1 = conn.open();
		const db1 = makeStubDb('v1');
		requests[0]!.result = db1;
		requests[0]!.onsuccess?.();
		expect(await p1).toBe(db1);

		// Simulate another context upgrading the DB
		db1.onversionchange?.({} as IDBVersionChangeEvent);
		expect(db1.closedCount).toBe(1);

		// Next open() opens a new connection instead of returning closed db1
		const p2 = conn.open();
		expect(requests).toHaveLength(2);
		const db2 = makeStubDb('v2');
		requests[1]!.result = db2;
		requests[1]!.onsuccess?.();
		expect(await p2).toBe(db2);
		conn.close();
	});

	it('recovers from VersionError downgrade by deleting and recreating the database once', async () => {
		const idb = new FakeIDBFactory();

		// Seed version 5 first
		const v5 = new IdbConnection({
			dbName: 'downgrade-db',
			schemaVersion: 5,
			idbFactory: idb,
			onUpgrade: (db) => {
				db.createObjectStore('items', { keyPath: 'id' });
			},
		});
		const db5 = await v5.open();
		expect(db5.version).toBe(5);
		v5.close();

		// Now open with downgraded schemaVersion 2 -> triggers VersionError -> deleteDatabase -> re-open at v2
		let upgrades = 0;
		const v2 = new IdbConnection({
			dbName: 'downgrade-db',
			schemaVersion: 2,
			idbFactory: idb,
			onUpgrade: (db) => {
				upgrades += 1;
				db.createObjectStore('items', { keyPath: 'id' });
			},
		});
		const db2 = await v2.open();
		expect(db2.version).toBe(2);
		expect(upgrades).toBe(1);
		expect(db2.objectStoreNames.contains('items')).toBe(true);
		v2.close();
	});

	it('disposes in-flight open() calls when close() runs mid-open and closes the handle immediately upon resolution', async () => {
		const requests: ControllableOpenRequest[] = [];
		const factory = {
			open: () => {
				const req: ControllableOpenRequest = {
					result: undefined,
					error: null,
					onupgradeneeded: null,
					onsuccess: null,
					onerror: null,
					onblocked: null,
				};
				requests.push(req);
				return req as unknown as IDBOpenDBRequest;
			},
		} as unknown as IDBFactory;

		const conn = new IdbConnection({
			dbName: 'inflight-close-db',
			schemaVersion: 1,
			idbFactory: factory,
			onUpgrade: () => {},
		});

		const inFlightOrNull = conn.openOrNull();
		conn.close();
		expect(conn.isDisposed).toBe(true);

		const db = makeStubDb('inflight');
		requests[0]!.result = db;
		requests[0]!.onsuccess?.();

		expect(await inFlightOrNull).toBeNull();
		expect(db.closedCount).toBe(1);

		await expect(conn.open()).rejects.toMatchObject({
			name: 'IdbConnectionError',
			code: 'DISPOSED',
		});
		expect(await conn.openOrNull()).toBeNull();
	});

	it('self-heals after a synchronous factory.open() throw and aborts late onupgradeneeded transactions after timeout', async () => {
		vi.useFakeTimers();
		let calls = 0;
		const requests: Array<
			ControllableOpenRequest & { transaction?: { abort: () => void } | null }
		> = [];
		const factory = {
			open: () => {
				calls += 1;
				if (calls === 1) {
					throw new DOMException('Transient SecurityError', 'SecurityError');
				}
				const req: ControllableOpenRequest & {
					transaction?: { abort: () => void } | null;
				} = {
					result: undefined,
					error: null,
					transaction: null,
					onupgradeneeded: null,
					onsuccess: null,
					onerror: null,
					onblocked: null,
				};
				requests.push(req);
				return req as unknown as IDBOpenDBRequest;
			},
		} as unknown as IDBFactory;

		const conn = new IdbConnection({
			dbName: 'sync-throw-db',
			schemaVersion: 2,
			idbFactory: factory,
			onUpgrade: () => {},
		});

		// 1. First open() throws synchronously inside factory.open()
		await expect(conn.open()).rejects.toMatchObject({
			name: 'IdbConnectionError',
			code: 'OPEN_FAILED',
		});

		// 2. Second open() self-heals (dbPromise was NOT poisoned!) and times out, then aborts late upgrade
		const secondOpen = conn.open().catch((e: unknown) => e);
		expect(calls).toBe(2);
		await vi.advanceTimersByTimeAsync(IDB_OPEN_TIMEOUT_MS);
		const timeoutErr = await secondOpen;
		expect((timeoutErr as IdbConnectionError).code).toBe('TIMEOUT');

		let aborted = 0;
		requests[0]!.transaction = {
			abort: () => {
				aborted += 1;
			},
		};
		requests[0]!.result = makeStubDb('late-upgrade');
		requests[0]!.onupgradeneeded?.({} as IDBVersionChangeEvent);
		expect(aborted).toBe(1);

		// 3. Third open() succeeds cleanly
		const thirdOpen = conn.open();
		const okDb = makeStubDb('ok');
		requests[1]!.result = okDb;
		requests[1]!.onsuccess?.();
		expect(await thirdOpen).toBe(okDb);
		conn.close();
	});
});
