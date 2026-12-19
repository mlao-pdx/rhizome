import { type App, type CachedMetadata, TFile } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { ActiveQueryRoster } from '../../src/adapters/active-query-roster';
import { BodyScanCache } from '../../src/adapters/body-scan-cache';
import {
	BODY_SCAN_STORE_NAME,
	BodyScanIdbStore,
	PROSE_INDEX_STORE_NAME,
	type PersistedBodyScanRecord,
} from '../../src/adapters/body-scan-idb';
import { NormalizedDocumentCache } from '../../src/adapters/normalized-document-cache';
import {
	initEngineConfig,
	normalizeObsidianMetadata,
	parseSearchQueryPhrase,
} from '../../src/core/search';
import { isPathInExcludedFolders } from '../../src/core/templates';

/**
 * In-memory fake `IDBFactory` that simulates native IndexedDB versioning,
 * `onupgradeneeded`, `VersionError` on downgrade, and `getAll` / `put` / `delete` / `clear`.
 */
function createFakeIdbFactory() {
	const databases = new Map<
		string,
		{
			version: number;
			stores: Map<string, Map<string, PersistedBodyScanRecord>>;
		}
	>();
	let upgradeCount = 0;
	let deleteDatabaseCount = 0;

	const factory = {
		get upgradeCount() {
			return upgradeCount;
		},
		get deleteDatabaseCount() {
			return deleteDatabaseCount;
		},
		open(name: string, version = 1): IDBOpenDBRequest {
			const req: Record<string, unknown> = {
				result: null,
				error: null,
				onupgradeneeded: null,
				onsuccess: null,
				onerror: null,
				onblocked: null,
			};

			queueMicrotask(() => {
				const existing = databases.get(name);
				if (existing && version < existing.version) {
					req.error = { name: 'VersionError' };
					if (typeof req.onerror === 'function') {
						(req.onerror as () => void)();
					}
					return;
				}

				const needsUpgrade = !existing || version > existing.version;
				const state = existing ?? {
					version,
					stores: new Map<string, Map<string, PersistedBodyScanRecord>>(),
				};
				state.version = version;
				databases.set(name, state);

				const db = {
					objectStoreNames: {
						contains: (storeName: string) => state.stores.has(storeName),
					},
					deleteObjectStore: (storeName: string) => {
						state.stores.delete(storeName);
					},
					createObjectStore: (storeName: string) => {
						const map = new Map<string, PersistedBodyScanRecord>();
						state.stores.set(storeName, map);
						return {};
					},
					transaction: (storeName: string, _mode: string) => {
						const storeMap =
							state.stores.get(storeName) ??
							new Map<string, PersistedBodyScanRecord>();
						const tx: Record<string, unknown> = {
							oncomplete: null,
							onerror: null,
							onabort: null,
							objectStore: () => ({
								getAll: () => {
									const getReq: Record<string, unknown> = {
										result: [...storeMap.values()],
										onsuccess: null,
										onerror: null,
									};
									queueMicrotask(() => {
										if (typeof getReq.onsuccess === 'function') {
											(getReq.onsuccess as () => void)();
										}
									});
									return getReq;
								},
								put: (rec: PersistedBodyScanRecord) => {
									storeMap.set(rec.path, structuredClone(rec));
								},
								delete: (key: string) => {
									storeMap.delete(key);
								},
								clear: () => {
									storeMap.clear();
								},
							}),
						};
						queueMicrotask(() => {
							if (typeof tx.oncomplete === 'function') {
								(tx.oncomplete as () => void)();
							}
						});
						return tx;
					},
					close: () => {},
					onversionchange: null,
				};

				req.result = db;
				if (needsUpgrade && typeof req.onupgradeneeded === 'function') {
					upgradeCount++;
					(req.onupgradeneeded as () => void)();
				}
				if (typeof req.onsuccess === 'function') {
					(req.onsuccess as () => void)();
				}
			});

			return req as unknown as IDBOpenDBRequest;
		},
		deleteDatabase(name: string): IDBOpenDBRequest {
			deleteDatabaseCount++;
			databases.delete(name);
			const req: Record<string, unknown> = {
				onsuccess: null,
				onerror: null,
				onblocked: null,
			};
			queueMicrotask(() => {
				if (typeof req.onsuccess === 'function') {
					(req.onsuccess as () => void)();
				}
			});
			return req as unknown as IDBOpenDBRequest;
		},
		getRawStore(dbName: string): Map<string, PersistedBodyScanRecord> | undefined {
			return databases.get(dbName)?.stores.get(BODY_SCAN_STORE_NAME);
		},
		getRawProseStore(dbName: string): Map<string, unknown> | undefined {
			return databases.get(dbName)?.stores.get(PROSE_INDEX_STORE_NAME);
		},
	};

	return factory;
}

interface MockVaultNote {
	path: string;
	mtime: number;
	size: number;
	content: string;
	cache?: CachedMetadata | null;
}

function makeTFile(n: MockVaultNote): TFile {
	const slashIdx = n.path.lastIndexOf('/');
	const name = slashIdx === -1 ? n.path : n.path.slice(slashIdx + 1);
	const dotIdx = name.lastIndexOf('.');
	const basename = dotIdx === -1 ? name : name.slice(0, dotIdx);
	const extension = dotIdx === -1 ? '' : name.slice(dotIdx + 1);
	return Object.assign(new TFile(), {
		path: n.path,
		name,
		basename,
		extension,
		parent: { path: slashIdx === -1 ? '/' : n.path.slice(0, slashIdx) },
		stat: { ctime: 1700000000000, mtime: n.mtime, size: n.size },
	});
}

describe('BodyScanCache & BodyScanIdbStore', () => {
	it('clamps future mtime via Math.min(mtime, now) and re-scans future-dated notes until wall-clock now catches up', async () => {
		let now = 1_700_000_000_000;
		const futureMtime = now + 60_000;
		const notes: MockVaultNote[] = [
			{
				path: 'notes/future.md',
				mtime: futureMtime,
				size: 40,
				content: '- [ ] Future task 📅 2026-09-01',
				cache: {},
			},
		];

		let cachedReadCalls = 0;
		const app = {
			vault: {
				getMarkdownFiles: () => notes.map(makeTFile),
				cachedRead: async (file: { path: string }) => {
					cachedReadCalls++;
					return notes.find((n) => n.path === file.path)?.content ?? '';
				},
			},
			metadataCache: {
				getFileCache: (file: { path: string }) =>
					notes.find((n) => n.path === file.path)?.cache ?? null,
			},
		} as unknown as App;

		const idb = new BodyScanIdbStore('test-future', null);
		const bodyCache = new BodyScanCache(app, undefined, idb, () => now);

		// Pass 1: now < futureMtime -> scanned, stored mtime clamped to `now`
		const pass1 = await bodyCache.reconcileVaultBodies();
		expect(pass1).toMatchObject({ scanned: 1, hits: 0, changed: 1 });
		expect(bodyCache.getEntry('notes/future.md')?.mtime).toBe(now);
		expect(cachedReadCalls).toBe(1);

		// Pass 2: still before futureMtime, and content edited without mtime advancing -> re-scanned because stored.mtime < futureMtime!
		now += 10_000;
		notes[0]!.content = '- [x] Future task 📅 2026-09-01';
		const pass2 = await bodyCache.reconcileVaultBodies();
		expect(pass2).toMatchObject({ scanned: 1, hits: 0, changed: 1 });
		expect(bodyCache.getTasks('notes/future.md')[0]?.done).toBe(true);
		expect(bodyCache.getTasks('notes/future.md')[0]?.status).toBe('done');
		expect(bodyCache.getEntry('notes/future.md')?.mtime).toBe(now);
		expect(cachedReadCalls).toBe(2);

		// Pass 3: wall-clock now reaches futureMtime -> scanned once to lock in clampedMtime === futureMtime
		now = futureMtime + 1_000;
		const pass3 = await bodyCache.reconcileVaultBodies();
		expect(pass3).toMatchObject({ scanned: 1, hits: 0, changed: 0 });
		expect(bodyCache.getEntry('notes/future.md')?.mtime).toBe(futureMtime);
		expect(cachedReadCalls).toBe(3);

		// Pass 4: subsequent pass is now a clean cache hit (zero cachedRead calls!)
		const pass4 = await bodyCache.reconcileVaultBodies();
		expect(pass4).toMatchObject({ scanned: 0, hits: 1, changed: 0 });
		expect(cachedReadCalls).toBe(3);
	});

	it('gates bodyRev on bodyDigest so prose-only edits do not bump bodyRev, while task/property edits do', () => {
		const now = 1_700_000_000_000;
		const app = {
			vault: { getMarkdownFiles: () => [], cachedRead: async () => '' },
			metadataCache: { getFileCache: () => ({}) },
		} as unknown as App;

		const bodyCache = new BodyScanCache(
			app,
			undefined,
			new BodyScanIdbStore('test-gate', null),
			() => now,
		);

		const file1 = {
			path: 'notes/prose.md',
			stat: { ctime: now, mtime: now - 2000, size: 50 },
		};
		const changed1 = bodyCache.ingestFromText(
			file1,
			'Opening paragraph.\n[status:: draft]\n- [ ] Write tests',
		);
		expect(changed1).toBe(true);
		const rev1 = bodyCache.getBodyRevision('notes/prose.md');
		expect(rev1).toBeGreaterThan(0);

		// Edit trailing prose without altering [status:: draft] or the task line
		const file2 = {
			path: 'notes/prose.md',
			stat: { ctime: now, mtime: now - 1000, size: 80 },
		};
		const changed2 = bodyCache.ingestFromText(
			file2,
			'Opening paragraph.\n[status:: draft]\n- [ ] Write tests\nAdded more prose at the bottom.',
		);
		expect(changed2).toBe(false);
		expect(bodyCache.getBodyRevision('notes/prose.md')).toBe(rev1);
		expect(bodyCache.getEntry('notes/prose.md')?.mtime).toBe(now - 1000);
		expect(bodyCache.getEntry('notes/prose.md')?.size).toBe(80);

		// Now check off the task -> bodyDigest changes and bodyRev increments!
		const file3 = {
			path: 'notes/prose.md',
			stat: { ctime: now, mtime: now, size: 80 },
		};
		const changed3 = bodyCache.ingestFromText(
			file3,
			'Opening paragraph.\n[status:: draft]\n- [x] Write tests\nAdded more prose at the bottom.',
		);
		expect(changed3).toBe(true);
		expect(bodyCache.getBodyRevision('notes/prose.md')).toBeGreaterThan(rev1);
	});

	it('preserves newer live events during IndexedDB hydration and async cachedRead', async () => {
		const fakeIdb = createFakeIdbFactory();
		const dbName = 'rhizome-race';
		const now = 1_700_000_000_000;

		// Seed IndexedDB with an older record (mtime = now - 5000)
		const seedStore = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory, 1);
		await seedStore.flushBatch(
			[
				{
					path: 'notes/live.md',
					mtime: now - 5000,
					size: 20,
					bodyDigest: 'old-digest',
					inlineProperties: [{ key: 'stage', value: 'old', source: 'dataview', line: 1 }],
					tasks: [],
				},
			],
			[],
		);

		let resolveSlowRead = (_text: string): void => {};
		const fileObj = makeTFile({
			path: 'notes/live.md',
			mtime: now - 2000,
			size: 30,
			content: '[stage:: stale-read]',
		});

		const app = {
			vault: {
				getMarkdownFiles: () => [fileObj],
				cachedRead: () =>
					new Promise<string>((resolve) => {
						resolveSlowRead = resolve;
					}),
			},
			metadataCache: {
				getFileCache: () => ({}),
			},
		} as unknown as App;

		const liveStore = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory, 1);
		const bodyCache = new BodyScanCache(app, undefined, liveStore, () => now);

		// 1. Live metadataCache.on('changed') arrives BEFORE hydrateFromIndexedDB completes
		bodyCache.ingestFromText(
			{ path: 'notes/live.md', stat: { ctime: now, mtime: now - 1000, size: 25 } },
			'[stage:: fresh-live]',
		);
		expect(bodyCache.getInlineProperties('notes/live.md')[0]?.value).toBe('fresh-live');

		// 2. Hydrating from IndexedDB must NOT overwrite the newer live entry
		const hydratedCount = await bodyCache.hydrateFromIndexedDB();
		expect(hydratedCount).toBe(0);
		expect(bodyCache.getInlineProperties('notes/live.md')[0]?.value).toBe('fresh-live');

		// 3. Start reconcileVaultBodies for a miss, then inject a live event while cachedRead is in flight
		(fileObj as { stat: { mtime: number; size: number } }).stat = {
			mtime: now - 500,
			size: 30,
		};
		const reconcilePromise = bodyCache.reconcileVaultBodies();

		// While cachedRead is pending, a newer live event arrives
		bodyCache.ingestFromText(
			{ path: 'notes/live.md', stat: { ctime: now, mtime: now, size: 35 } },
			'[stage:: newest-live]',
		);
		resolveSlowRead('[stage:: stale-read]');
		await reconcilePromise;

		// Stale cachedRead must not overwrite the newer live event!
		expect(bodyCache.getInlineProperties('notes/live.md')[0]?.value).toBe('newest-live');
	});

	it('resets the object store on SCANNER_SCHEMA_VERSION upgrade and recovers from VersionError downgrade', async () => {
		const fakeIdb = createFakeIdbFactory();
		const dbName = 'rhizome-versioning';

		// Open at version 1 and write a record
		const v1 = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory, 1);
		await v1.flushBatch(
			[
				{
					path: 'notes/a.md',
					mtime: 1000,
					size: 10,
					bodyDigest: 'd1',
					inlineProperties: [],
					tasks: [],
				},
			],
			[],
		);
		expect(await v1.getAll()).toHaveLength(1);
		v1.close();

		// Upgrade to version 2 -> onupgradeneeded drops and recreates the store (0 records)
		const v2 = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory, 2);
		expect(await v2.getAll()).toHaveLength(0);
		await v2.flushBatch(
			[
				{
					path: 'notes/b.md',
					mtime: 2000,
					size: 20,
					bodyDigest: 'd2',
					inlineProperties: [],
					tasks: [],
				},
			],
			[],
		);
		expect(await v2.getAll()).toHaveLength(1);
		v2.close();

		// Downgrade back to version 1 -> catches VersionError, deletes DB, and reopens cleanly
		const v1Downgraded = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory, 1);
		expect(await v1Downgraded.getAll()).toHaveLength(0);
		expect(fakeIdb.deleteDatabaseCount).toBe(1);
		v1Downgraded.close();
	});

	it('evicts DO_NOT_INDEX_OR_QUERY notes and propagates bodyRev into NormalizedDocumentCache', async () => {
		const fakeIdb = createFakeIdbFactory();
		const dbName = 'rhizome-evict';
		const now = 1_700_000_000_000;

		const notes: MockVaultNote[] = [
			{
				path: 'notes/work.md',
				mtime: now,
				size: 45,
				content: '[team:: platform]\n- [ ] Deploy service 📅 2026-10-01',
				cache: {},
			},
		];

		const app = {
			vault: {
				getMarkdownFiles: () => notes.map(makeTFile),
				cachedRead: async (file: { path: string }) =>
					notes.find((n) => n.path === file.path)?.content ?? '',
			},
			metadataCache: {
				getFileCache: (file: { path: string }) =>
					notes.find((n) => n.path === file.path)?.cache ?? null,
			},
		} as unknown as App;

		const idb = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory, 1);
		const bodyCache = new BodyScanCache(app, undefined, idb, () => now);
		const docCache = new NormalizedDocumentCache(app, undefined, bodyCache);
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected valid config');

		// Reconcile document cache before body scan -> 0 tasks
		docCache.reconcile(notes.map(makeTFile), cfgRes.config, () => null);
		expect(docCache.get('notes/work.md')?.tasks).toHaveLength(0);

		// Run body scan -> bodyRev bumps, causing NormalizedDocumentCache.reconcile to update the doc!
		await bodyCache.reconcileVaultBodies();
		const recAfterScan = docCache.reconcile(notes.map(makeTFile), cfgRes.config, () => null);
		expect(recAfterScan.changed).toBe(true);
		expect(recAfterScan.stats.update).toBe(1);
		expect(docCache.get('notes/work.md')?.propertyOccurrences[0]?.rawValue).toBe('platform');
		expect(docCache.get('notes/work.md')?.tasks).toHaveLength(1);
		expect(docCache.get('notes/work.md')?.tasks[0]?.due).toBe('2026-10-01');

		// Mark note with ◊Rhizome 001 -> evicted from both BodyScanCache, IDB, and NormalizedDocumentCache
		notes[0]!.cache = {
			frontmatter: {
				'◊Rhizome': { '001': 'Do not index or query.' },
			},
		};
		await bodyCache.reconcileVaultBodies();
		expect(bodyCache.getEntry('notes/work.md')).toBeUndefined();
		expect(await idb.getAll()).toHaveLength(0);

		const recAfterIgnore = docCache.reconcile(notes.map(makeTFile), cfgRes.config, () => null);
		expect(recAfterIgnore.changed).toBe(true);
		expect(docCache.get('notes/work.md')).toBeUndefined();
	});

	it('preserves tasks, inlineProperties, and bodyRev across single, chained, and swap renames in memory and IndexedDB with zero cachedRead calls', async () => {
		const fakeIdb = createFakeIdbFactory();
		const dbName = 'rhizome-rename';
		const now = 1_700_000_000_000;

		const notes: MockVaultNote[] = [
			{
				path: 'inbox/alpha.md',
				mtime: now - 1000,
				size: 48,
				content: '[owner:: alice]\n- [ ] Ship alpha 📅 2026-11-01',
				cache: {},
			},
			{
				path: 'inbox/beta.md',
				mtime: now - 500,
				size: 46,
				content: '[owner:: bob]\n- [x] Review beta ✅ 2026-11-02',
				cache: {},
			},
		];

		let cachedReadCalls = 0;
		const app = {
			vault: {
				getMarkdownFiles: () => notes.map(makeTFile),
				cachedRead: async (file: { path: string }) => {
					cachedReadCalls++;
					return notes.find((n) => n.path === file.path)?.content ?? '';
				},
			},
			metadataCache: {
				getFileCache: (file: { path: string }) =>
					notes.find((n) => n.path === file.path)?.cache ?? null,
			},
		} as unknown as App;

		const idb = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory, 1);
		const bodyCache = new BodyScanCache(app, undefined, idb, () => now);

		await bodyCache.reconcileVaultBodies();
		expect(cachedReadCalls).toBe(2);
		const alphaRev = bodyCache.getBodyRevision('inbox/alpha.md');
		const betaRev = bodyCache.getBodyRevision('inbox/beta.md');

		// 1. Chained rename: inbox/alpha.md -> stage/alpha.md -> archive/alpha.md
		notes[0]!.path = 'stage/alpha.md';
		expect(bodyCache.rename('inbox/alpha.md', 'stage/alpha.md')).toBe(true);
		notes[0]!.path = 'archive/alpha.md';
		expect(bodyCache.rename('stage/alpha.md', 'archive/alpha.md')).toBe(true);

		expect(bodyCache.getEntry('inbox/alpha.md')).toBeUndefined();
		expect(bodyCache.getEntry('stage/alpha.md')).toBeUndefined();
		expect(bodyCache.getEntry('archive/alpha.md')?.path).toBe('archive/alpha.md');
		expect(bodyCache.getBodyRevision('archive/alpha.md')).toBe(alphaRev);
		expect(bodyCache.getInlineProperties('archive/alpha.md')[0]?.value).toBe('alice');
		expect(bodyCache.getTasks('archive/alpha.md')[0]?.due).toBe('2026-11-01');

		// 2. Swap rename before IDB flush: archive/alpha.md <-> inbox/beta.md via tmp.md
		expect(bodyCache.rename('archive/alpha.md', 'tmp.md')).toBe(true);
		expect(bodyCache.rename('inbox/beta.md', 'archive/alpha.md')).toBe(true);
		expect(bodyCache.rename('tmp.md', 'inbox/beta.md')).toBe(true);
		notes[0]!.path = 'inbox/beta.md';
		notes[1]!.path = 'archive/alpha.md';

		expect(bodyCache.getInlineProperties('inbox/beta.md')[0]?.value).toBe('alice');
		expect(bodyCache.getBodyRevision('inbox/beta.md')).toBe(alphaRev);
		expect(bodyCache.getInlineProperties('archive/alpha.md')[0]?.value).toBe('bob');
		expect(bodyCache.getBodyRevision('archive/alpha.md')).toBe(betaRev);

		// Flush to IndexedDB and verify exact persisted paths & zero disk reads on reconcile
		await bodyCache.flushToIndexedDB();
		const persisted = await idb.getAll();
		expect(persisted.map((r) => r.path).sort()).toEqual(['archive/alpha.md', 'inbox/beta.md']);
		expect(persisted.find((r) => r.path === 'inbox/beta.md')?.inlineProperties[0]?.value).toBe(
			'alice',
		);
		expect(
			persisted.find((r) => r.path === 'archive/alpha.md')?.inlineProperties[0]?.value,
		).toBe('bob');

		const passAfterMove = await bodyCache.reconcileVaultBodies();
		expect(passAfterMove).toMatchObject({ scanned: 0, hits: 2, evicted: 0, changed: 0 });
		expect(cachedReadCalls).toBe(2);
	});

	it('bumps bodyRev when rename overwrites an existing target with a distinct bodyDigest', () => {
		const now = 1_700_000_000_000;
		const app = {
			vault: { getMarkdownFiles: () => [], cachedRead: async () => '' },
			metadataCache: { getFileCache: () => ({}) },
		} as unknown as App;
		const bodyCache = new BodyScanCache(
			app,
			undefined,
			new BodyScanIdbStore('rhizome-overwrite', null),
			() => now,
		);

		bodyCache.ingestFromText(
			{ path: 'a.md', stat: { ctime: now, mtime: now - 100, size: 20 } },
			'[phase:: alpha]',
		);
		bodyCache.ingestFromText(
			{ path: 'b.md', stat: { ctime: now, mtime: now - 50, size: 20 } },
			'[phase:: beta]',
		);
		const revA = bodyCache.getBodyRevision('a.md');
		const revB = bodyCache.getBodyRevision('b.md');

		const docCache = new NormalizedDocumentCache(app, undefined, bodyCache);
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected valid config');

		const fileB = makeTFile({ path: 'b.md', mtime: now - 50, size: 20, content: '' });
		docCache.reconcile([fileB], cfgRes.config, () => null);
		expect(docCache.get('b.md')?.propertyOccurrences[0]?.rawValue).toBe('beta');

		// Overwrite b.md with a.md
		expect(bodyCache.rename('a.md', 'b.md')).toBe(true);
		const newRevB = bodyCache.getBodyRevision('b.md');
		expect(newRevB).toBeGreaterThan(Math.max(revA, revB));
		expect(bodyCache.getInlineProperties('b.md')[0]?.value).toBe('alpha');

		// NormalizedDocumentCache sees the bumped bodyRev and refreshes b.md's properties
		const fileBAfter = makeTFile({ path: 'b.md', mtime: now - 100, size: 20, content: '' });
		const rec = docCache.reconcile([fileBAfter], cfgRes.config, () => null);
		expect(rec.changed).toBe(true);
		expect(docCache.get('b.md')?.propertyOccurrences[0]?.rawValue).toBe('alpha');
	});

	it('remaps pre-hydration renames and skips pre-hydration deletes when hydrateFromIndexedDB is in flight', async () => {
		const fakeIdb = createFakeIdbFactory();
		const dbName = 'rhizome-prehydrate-rename';
		const now = 1_700_000_000_000;

		const seedStore = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory, 1);
		await seedStore.flushBatch(
			[
				{
					path: 'old/one.md',
					mtime: now - 2000,
					size: 30,
					bodyDigest: 'digest-one',
					inlineProperties: [{ key: 'tag', value: 'one', source: 'dataview', line: 1 }],
					tasks: [],
				},
				{
					path: 'old/two.md',
					mtime: now - 2000,
					size: 30,
					bodyDigest: 'digest-two',
					inlineProperties: [{ key: 'tag', value: 'two', source: 'dataview', line: 1 }],
					tasks: [],
				},
				{
					path: 'old/deleted.md',
					mtime: now - 2000,
					size: 30,
					bodyDigest: 'digest-del',
					inlineProperties: [{ key: 'tag', value: 'del', source: 'dataview', line: 1 }],
					tasks: [],
				},
			],
			[],
		);

		const notes: MockVaultNote[] = [
			{ path: 'moved/final-one.md', mtime: now - 2000, size: 30, content: '' },
			{ path: 'old/one.md', mtime: now - 2000, size: 30, content: '' },
		];
		let cachedReadCalls = 0;
		const app = {
			vault: {
				getMarkdownFiles: () => notes.map(makeTFile),
				cachedRead: async () => {
					cachedReadCalls++;
					return '';
				},
			},
			metadataCache: {
				getFileCache: () => ({}),
			},
		} as unknown as App;

		const liveStore = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory, 1);
		const bodyCache = new BodyScanCache(app, undefined, liveStore, () => now);

		// Kick off hydration, then emit renames and deletes BEFORE microtasks resolve IDB open/getAll
		const hydratePromise = bodyCache.hydrateFromIndexedDB();
		bodyCache.rename('old/one.md', 'mid/one.md');
		bodyCache.rename('mid/one.md', 'moved/final-one.md');
		bodyCache.rename('old/two.md', 'old/one.md');
		bodyCache.delete('old/deleted.md');

		const hydrated = await hydratePromise;
		expect(hydrated).toBe(2);

		expect(bodyCache.getInlineProperties('moved/final-one.md')[0]?.value).toBe('one');
		expect(bodyCache.getInlineProperties('old/one.md')[0]?.value).toBe('two');
		expect(bodyCache.getEntry('old/two.md')).toBeUndefined();
		expect(bodyCache.getEntry('old/deleted.md')).toBeUndefined();

		await bodyCache.flushToIndexedDB();
		const persistedAfter = await liveStore.getAll();
		expect(persistedAfter.map((r) => r.path).sort()).toEqual([
			'moved/final-one.md',
			'old/one.md',
		]);

		const rec = await bodyCache.reconcileVaultBodies();
		expect(rec).toMatchObject({ scanned: 0, hits: 2, evicted: 0, changed: 0 });
		expect(cachedReadCalls).toBe(0);
	});

	it('lazily hydrates ProseIndex on demand, persists to prose_index_cache, and isolates metadata-only subscribers', async () => {
		const fakeIdb = createFakeIdbFactory();
		const dbName = 'rhizome-two-plane';
		const now = 1_800_000_000_000;
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		expect(cfgRes.ok).toBe(true);
		if (!cfgRes.ok) return;

		const notes: MockVaultNote[] = [
			{
				path: 'Notes/Neuro.md',
				mtime: now - 5_000,
				size: 64,
				content: 'Synaptic plasticity during hippocampal consolidation.',
				cache: { frontmatter: { tags: ['project'] } },
			},
			{
				path: 'Templates/T.md',
				mtime: now - 5_000,
				size: 32,
				content: 'Synaptic template ignored content.',
			},
			{
				path: 'Logs/Diag.md',
				mtime: now - 5_000,
				size: 40,
				content: 'Synaptic diagnostic ignored content.',
				cache: { frontmatter: { '◊Rhizome': { '001': 'Do not index or query.' } } },
			},
		];

		let cachedReadCalls = 0;
		const app = {
			vault: {
				configDir: 'vault-config',
				adapter: { exists: async () => false },
				getMarkdownFiles: () => notes.map(makeTFile),
				cachedRead: async (file: TFile) => {
					cachedReadCalls++;
					return notes.find((n) => n.path === file.path)?.content ?? '';
				},
			},
			metadataCache: {
				getFileCache: (file: TFile) => notes.find((n) => n.path === file.path)?.cache ?? {},
				getFirstLinkpathDest: () => null,
			},
		} as unknown as App;

		const store1 = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory);
		const bodyCache1 = new BodyScanCache(
			app,
			undefined,
			store1,
			() => now,
			(p) => p.startsWith('Templates/'),
			25,
		);
		const docCache = new NormalizedDocumentCache(
			app,
			undefined,
			bodyCache1,
			(f) => f.path.startsWith('Templates/') || f.path.startsWith('Logs/'),
		);
		docCache.setReady(true);

		// Startup body hydration + reconciliation NEVER hydrates ProseIndex
		await bodyCache1.hydrateFromIndexedDB();
		await bodyCache1.reconcileVaultBodies();
		expect(bodyCache1.isProseHydrated).toBe(false);
		expect(bodyCache1.proseRevision).toBe(0);
		expect(fakeIdb.getRawProseStore(dbName)?.size ?? 0).toBe(0);

		// Reconcile NormalizedDocumentCache and register a metadata-only subscriber
		docCache.reconcile(notes.map(makeTFile), cfgRes.config, () => null);
		const initialStructRev = bodyCache1.getStructuralBodyRevision('Notes/Neuro.md');

		const roster = new ActiveQueryRoster(app, undefined, undefined, docCache);
		let metaSubUpdates = 0;
		roster.register(
			{ q: 'tag:project' },
			{ timeZone: 'UTC', propertyTypes: {} },
			{ q: [] },
			() => {
				metaSubUpdates++;
			},
		);

		// First demand hydrates ProseIndex, excluding template-folder and ◊Rhizome:001 notes
		const proseIndex = await bodyCache1.ensureProseIndexReady();
		expect(bodyCache1.isProseHydrated).toBe(true);
		expect(proseIndex.has('Notes/Neuro.md')).toBe(true);
		expect(proseIndex.has('Templates/T.md')).toBe(false);
		expect(proseIndex.has('Logs/Diag.md')).toBe(false);
		await bodyCache1.flushToIndexedDB();
		expect(fakeIdb.getRawProseStore(dbName)?.size).toBe(1);

		// Live prose-only edit: structuralBodyRev & docCache.mutationRevision stay UNCHANGED!
		notes[0] = {
			...notes[0]!,
			mtime: now - 1_000,
			size: 72,
			content: 'Synaptic plasticity and dendritic spines.',
		};
		const structChanged = bodyCache1.ingestFromText(
			makeTFile(notes[0]),
			notes[0].content,
			notes[0].cache,
		);
		expect(structChanged).toBe(false);
		expect(bodyCache1.getStructuralBodyRevision('Notes/Neuro.md')).toBe(initialStructRev);

		const proseRevBeforeFlush = bodyCache1.proseRevision;
		// Before idle debounce flushes, proseRevision is unchanged
		expect(bodyCache1.proseRevision).toBe(proseRevBeforeFlush);

		// 250ms pass settles file stat (mtime/size) while prose debounce is still pending
		await roster.nudge(now, { onlyIfChanged: true });
		const docMutRevAfterStatSettle = docCache.mutationRevision;
		const metaUpdatesAfterStatSettle = metaSubUpdates;

		// 1000ms idle prose timer fires: ONLY proseRevision increments!
		expect(bodyCache1.flushPendingProseEdits()).toBe(1);
		expect(bodyCache1.proseRevision).toBe(proseRevBeforeFlush + 1);

		// Metadata-only subscriber does NOT re-evaluate when only proseRevision bumped!
		await roster.nudge(now, { onlyIfChanged: true });
		expect(docCache.mutationRevision).toBe(docMutRevAfterStatSettle);
		expect(metaSubUpdates).toBe(metaUpdatesAfterStatSettle);

		// Rename re-keys ProseIndex in O(1) without disk reads
		const readsBeforeRename = cachedReadCalls;
		bodyCache1.rename('Notes/Neuro.md', 'Notes/RenamedNeuro.md');
		expect(cachedReadCalls).toBe(readsBeforeRename);
		expect(proseIndex.has('Notes/RenamedNeuro.md')).toBe(true);
		const renamedDoc = normalizeObsidianMetadata(
			makeTFile({ ...notes[0], path: 'Notes/RenamedNeuro.md' }),
			{},
			cfgRes.config,
		);
		expect(
			proseIndex.matchesDocument(renamedDoc, {
				phrases: [{ tokens: parseSearchQueryPhrase('dendritic spines').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);
		await bodyCache1.flushToIndexedDB();

		// Cold session 2 hydrates ProseIndex from IndexedDB with ZERO cachedRead calls!
		notes[0] = { ...notes[0], path: 'Notes/RenamedNeuro.md' };
		cachedReadCalls = 0;
		const store2 = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory);
		const bodyCache2 = new BodyScanCache(
			app,
			undefined,
			store2,
			() => now,
			(p) => p.startsWith('Templates/'),
		);
		const proseIndex2 = await bodyCache2.ensureProseIndexReady();
		expect(cachedReadCalls).toBe(0);
		expect(
			proseIndex2.matchesDocument(renamedDoc, {
				phrases: [{ tokens: parseSearchQueryPhrase('dendritic spines').tokens }],
				tags: [],
				near: null,
				fuzzy: false,
			}),
		).toBe(true);
	});

	it('enforces dynamic isPathInExcludedFolders across IDB hydration, ingestFromText, rename, and reconcileVaultBodies (both Plane 1 and Plane 2)', async () => {
		const fakeIdb = createFakeIdbFactory();
		const dbName = 'test-excluded-folders-planes';
		const now = 1_700_000_000_000;

		let excludedFolders: readonly string[] = [];
		const notes: MockVaultNote[] = [
			{
				path: 'Notes/Keep.md',
				mtime: now - 5_000,
				size: 60,
				content: '[stage:: active]\n- [ ] Keep task\nhippocampus memory consolidation',
				cache: {},
			},
			{
				path: 'Documentation/Guide.md',
				mtime: now - 5_000,
				size: 70,
				content: '[stage:: draft]\n- [ ] Guide task\ncortical column oscillation',
				cache: {},
			},
		];

		const app = {
			vault: {
				getMarkdownFiles: () => notes.map(makeTFile),
				cachedRead: async (file: { path: string }) =>
					notes.find((n) => n.path === file.path)?.content ?? '',
			},
			metadataCache: {
				getFileCache: (file: { path: string }) =>
					notes.find((n) => n.path === file.path)?.cache ?? null,
			},
		} as unknown as App;

		// Session 1: Documentation is NOT excluded yet; populate both Plane-1 and Plane-2 in IDB
		const idb1 = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory);
		const cache1 = new BodyScanCache(
			app,
			undefined,
			idb1,
			() => now,
			(p) => isPathInExcludedFolders(p, excludedFolders),
		);
		await cache1.reconcileVaultBodies();
		const prose1 = await cache1.ensureProseIndexReady();
		expect(cache1.getEntry('Documentation/Guide.md')?.inlineProperties).toHaveLength(1);
		expect(prose1.has('Documentation/Guide.md')).toBe(true);
		await cache1.flushToIndexedDB();
		expect(fakeIdb.getRawStore(dbName)?.has('Documentation/Guide.md')).toBe(true);
		expect(fakeIdb.getRawProseStore(dbName)?.has('Documentation/Guide.md')).toBe(true);

		// Session 2: Start up with excludedFolders = ['Documentation'] -> hydrateFromIndexedDB skips & deletes from IDB
		excludedFolders = ['Documentation'];
		const idb2 = new BodyScanIdbStore(dbName, fakeIdb as unknown as IDBFactory);
		const cache2 = new BodyScanCache(
			app,
			undefined,
			idb2,
			() => now,
			(p) => isPathInExcludedFolders(p, excludedFolders),
		);
		const hydrated2 = await cache2.hydrateFromIndexedDB();
		expect(hydrated2).toBe(1);
		expect(cache2.getEntry('Notes/Keep.md')).toBeDefined();
		expect(cache2.getEntry('Documentation/Guide.md')).toBeUndefined();
		const prose2 = await cache2.ensureProseIndexReady();
		expect(prose2.has('Notes/Keep.md')).toBe(true);
		expect(prose2.has('Documentation/Guide.md')).toBe(false);
		await cache2.flushToIndexedDB();
		expect(fakeIdb.getRawStore(dbName)?.has('Documentation/Guide.md')).toBe(false);
		expect(fakeIdb.getRawProseStore(dbName)?.has('Documentation/Guide.md')).toBe(false);

		// ingestFromText on an excluded note is rejected and does not populate either plane
		expect(
			cache2.ingestFromText(makeTFile(notes[1]!), notes[1]!.content, notes[1]!.cache),
		).toBe(false);
		expect(cache2.getEntry('Documentation/Guide.md')).toBeUndefined();
		expect(prose2.has('Documentation/Guide.md')).toBe(false);

		// Rename an indexed note INTO an excluded folder evicts it from both Plane 1 and Plane 2
		cache2.rename('Notes/Keep.md', 'Documentation/MovedKeep.md');
		expect(cache2.getEntry('Notes/Keep.md')).toBeUndefined();
		expect(cache2.getEntry('Documentation/MovedKeep.md')).toBeUndefined();
		expect(prose2.has('Notes/Keep.md')).toBe(false);
		expect(prose2.has('Documentation/MovedKeep.md')).toBe(false);

		// Restore Notes/Keep.md and un-exclude Documentation -> reconcileVaultBodies scans both Plane 1 and Plane 2
		excludedFolders = [];
		const unexcludedStats = await cache2.reconcileVaultBodies();
		expect(unexcludedStats.scanned).toBe(2);
		expect(unexcludedStats.changed).toBe(2);
		expect(cache2.getEntry('Documentation/Guide.md')?.inlineProperties[0]?.key).toBe('stage');
		expect(cache2.getEntry('Documentation/Guide.md')?.tasks).toHaveLength(1);
		expect(prose2.has('Documentation/Guide.md')).toBe(true);

		// Re-excluding Documentation live -> reconcileVaultBodies evicts Plane 1 & Plane 2 and flushes IDB
		excludedFolders = ['Documentation'];
		const reexcludedStats = await cache2.reconcileVaultBodies();
		expect(reexcludedStats.evicted).toBeGreaterThanOrEqual(1);
		expect(reexcludedStats.changed).toBe(1);
		expect(cache2.getEntry('Documentation/Guide.md')).toBeUndefined();
		expect(prose2.has('Documentation/Guide.md')).toBe(false);
		expect(fakeIdb.getRawStore(dbName)?.has('Documentation/Guide.md')).toBe(false);
		expect(fakeIdb.getRawProseStore(dbName)?.has('Documentation/Guide.md')).toBe(false);
	});
});
