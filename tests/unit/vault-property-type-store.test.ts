import type { App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { VaultPropertyTypeStore } from '../../src/adapters/vault-property-type-store';
import type { LoggerPort } from '../../src/ports/logger-port';
import { createFakeVaultAdapter } from '../helpers/obsidian-fakes';

vi.mock('obsidian', async () => await import('../support/mock-obsidian-app'));

function makeStoreApp(configDir = '.obsidian', initialFiles: Record<string, string> = {}) {
	const fake = createFakeVaultAdapter(initialFiles);
	const logs: Array<{ level: string; msg: string; meta?: Record<string, unknown> | undefined }> =
		[];
	const logger: LoggerPort = {
		log(level, msg, meta) {
			logs.push({ level, msg, meta });
		},
	};
	const app = {
		vault: {
			configDir,
			adapter: fake.adapter,
		},
	} as unknown as App;
	return { app, fake, logger, logs };
}

describe('VaultPropertyTypeStore', () => {
	it('hydrates via stat + read once and skips adapter.read when (mtime, size) are unchanged', async () => {
		const { app, fake, logger } = makeStoreApp('.obsidian', {
			'.obsidian/types.json': JSON.stringify({ types: { due: 'date', score: 'number' } }),
		});
		const store = new VaultPropertyTypeStore(app, logger);
		expect(store.isHydrated).toBe(false);

		const reg1 = await store.ensureFresh();
		expect(store.isHydrated).toBe(true);
		expect(Object.isFrozen(reg1)).toBe(true);
		expect(Object.getPrototypeOf(reg1)).toBeNull();
		expect({ ...reg1 }).toEqual({ due: 'date', score: 'number' });
		expect(fake.counts).toEqual({ stat: 1, read: 1 });

		const cfgUtc1 = store.getEngineConfig('UTC');
		expect(cfgUtc1.propertyTypes.due).toBe('date');

		// Subsequent ensureFresh() calls hit stat and perform 0 disk reads
		for (let i = 0; i < 4; i++) {
			const regAgain = await store.ensureFresh();
			expect(regAgain).toBe(reg1);
		}
		expect(fake.counts).toEqual({ stat: 5, read: 1 });
		expect(store.getEngineConfig('UTC')).toBe(cfgUtc1);
	});

	it('caches missing types.json via stat sentinel with zero adapter.read calls', async () => {
		const { app, fake, logger } = makeStoreApp('.obsidian', {});
		const store = new VaultPropertyTypeStore(app, logger);

		const reg = await store.ensureFresh();
		expect({ ...reg }).toEqual({});
		expect(store.isHydrated).toBe(true);
		expect(fake.counts).toEqual({ stat: 1, read: 0 });

		await store.ensureFresh();
		await store.ensureFresh();
		expect(fake.counts).toEqual({ stat: 3, read: 0 });
	});

	it('coalesces concurrent ensureFresh() callers onto a single in-flight stat + read', async () => {
		const { app, fake, logger } = makeStoreApp('.obsidian', {
			'.obsidian/types.json': JSON.stringify({ types: { priority: 'number' } }),
		});
		const store = new VaultPropertyTypeStore(app, logger);

		const results = await Promise.all(Array.from({ length: 10 }, () => store.ensureFresh()));
		expect(fake.counts).toEqual({ stat: 1, read: 1 });
		for (const r of results) {
			expect(r).toBe(results[0]);
			expect({ ...r }).toEqual({ priority: 'number' });
		}
	});

	it('suppresses subscriber notifications and preserves engineConfig cache on whitespace-only rewrites', async () => {
		const { app, fake, logger } = makeStoreApp('.obsidian', {
			'.obsidian/types.json': '{"types":{"due":"date"}}',
		});
		const store = new VaultPropertyTypeStore(app, logger);
		await store.ensureFresh();

		const cfgBefore = store.getEngineConfig('UTC');
		const digestBefore = store.digest;
		const subscriber = vi.fn();
		store.subscribe(subscriber);

		// Rewrite with extra formatting whitespace -> mtime & byte size change, semantic registry does not
		fake.setFile('.obsidian/types.json', '{\n  "types": {\n    "due": "date"\n  }\n}');
		await store.ensureFresh();
		expect(fake.counts.read).toBe(2);
		expect(store.digest).toBe(digestBefore);
		expect(subscriber).not.toHaveBeenCalled();
		expect(store.getEngineConfig('UTC')).toBe(cfgBefore);

		// Meaningful type change -> digest updates, cache clears, subscriber fires once
		fake.setFile('.obsidian/types.json', '{"types":{"due":"datetime","count":"number"}}');
		await store.ensureFresh();
		expect(store.digest).not.toBe(digestBefore);
		expect(subscriber).toHaveBeenCalledTimes(1);
		expect({ ...subscriber.mock.calls[0]![0] }).toEqual({
			count: 'number',
			due: 'datetime',
		});
		expect(store.getEngineConfig('UTC')).not.toBe(cfgBefore);
		expect(store.getEngineConfig('UTC').propertyTypes.due).toBe('datetime');
	});

	it('supports forceReload(), AbortSignal unsubscription, subscriber error isolation, and LRU zone eviction', async () => {
		const { app, fake, logger, logs } = makeStoreApp('.obsidian', {
			'.obsidian/types.json': '{"types":{"flag":"checkbox"}}',
		});
		const store = new VaultPropertyTypeStore(app, logger);
		await store.ensureFresh();

		const abortCtrl = new AbortController();
		const abortedSub = vi.fn();
		const throwingSub = vi.fn(() => {
			throw new Error('boom');
		});
		const healthySub = vi.fn();

		store.subscribe(abortedSub, abortCtrl.signal);
		store.subscribe(throwingSub);
		const unsubHealthy = store.subscribe(healthySub);

		abortCtrl.abort();
		// Duplicate registration of the same callback with two AbortSignals stays independent
		const sigA = new AbortController();
		const sigB = new AbortController();
		const sharedCb = vi.fn();
		store.subscribe(sharedCb, sigA.signal);
		store.subscribe(sharedCb, sigB.signal);
		sigA.abort();

		// Mutate content with same mtime/size blocked unless forceReload() is used
		fake.setFile('.obsidian/types.json', '{"types":{"flag":"text"}}');
		await store.forceReload();

		expect(abortedSub).not.toHaveBeenCalled();
		expect(sharedCb).toHaveBeenCalledTimes(1);
		sigB.abort();
		expect(throwingSub).toHaveBeenCalledTimes(1);
		expect(healthySub).toHaveBeenCalledTimes(1);
		expect(logs.some((l) => l.level === 'error' && l.meta?.source === 'query.types')).toBe(
			true,
		);

		// Exercise > 64 distinct valid/fallback timezones to verify BoundedLruMap cap & UTC fallback
		const validZones = Intl.supportedValuesOf('timeZone').slice(0, 70);
		for (const z of validZones) {
			const cfg = store.getEngineConfig(z);
			expect(cfg.propertyTypes.flag).toBe('text');
		}
		const fallbackCfg = store.getEngineConfig('Invalid/Not_A_Zone');
		expect(fallbackCfg.timeZone).toBe('UTC');

		unsubHealthy();
		store.dispose();
		fake.setFile('.obsidian/types.json', '{"types":{"flag":"number"}}');
		await store.ensureFresh();
		expect(healthySub).toHaveBeenCalledTimes(1);
	});
});
