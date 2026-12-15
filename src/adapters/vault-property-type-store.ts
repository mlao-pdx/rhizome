import { type App, normalizePath, type Stat } from 'obsidian';
import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { XxHash64Accumulator } from '@core/hash/xxhash64';
import {
	FORBIDDEN_KEYS,
	initEngineConfig,
	type PropertyTypeRegistry,
	type ResolvedEngineConfig,
} from '@core/search';
import type { ConfigResult } from '@core/search/types';
import type { LoggerPort } from '@ports/logger-port';
import { markSensitive } from './logger-format';
import { inspectObsidianTypesJson } from './vault-query-logging';

const MAX_TIMEZONE_CONFIG_CACHE_ENTRIES = 64;

const EMPTY_FROZEN_REGISTRY: Readonly<PropertyTypeRegistry> = Object.freeze(
	Object.create(null) as PropertyTypeRegistry,
);

export type PropertyTypeSubscriber = (registry: Readonly<PropertyTypeRegistry>) => void;

interface SubscriptionRecord {
	readonly listener: PropertyTypeSubscriber;
	readonly signal?: AbortSignal | undefined;
	readonly onAbort: () => void;
}

function freezeNullPrototypeRegistry(source: PropertyTypeRegistry): Readonly<PropertyTypeRegistry> {
	const target = Object.create(null) as PropertyTypeRegistry;
	const keys = Object.keys(source).sort();
	for (let i = 0; i < keys.length; i++) {
		const k = keys[i]!;
		target[k] = source[k]!;
	}
	return Object.freeze(target);
}

function computeRegistryDigest(registry: Readonly<PropertyTypeRegistry>): string {
	const keys = Object.keys(registry).sort();
	const acc = new XxHash64Accumulator();
	acc.updateTag(0x54, keys.length);
	for (let i = 0; i < keys.length; i++) {
		const k = keys[i]!;
		acc.updateString(k);
		acc.updateString(String(registry[k]));
	}
	return acc.digest().hex;
}

const EMPTY_REGISTRY_DIGEST = computeRegistryDigest(EMPTY_FROZEN_REGISTRY);

/**
 * Resolves the host's default IANA timezone identifier, falling back to `'UTC'`.
 */
export function resolveDefaultTimeZone(): string {
	try {
		const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		return typeof tz === 'string' && tz.trim() ? tz.trim() : 'UTC';
	} catch {
		return 'UTC';
	}
}

/**
 * Merges optional caller `propertyTypes` overrides case-insensitively on top of `vaultTypes`.
 */
export function mergePropertyTypes(
	vaultTypes: PropertyTypeRegistry,
	overrides?: PropertyTypeRegistry,
): PropertyTypeRegistry {
	if (overrides === undefined || typeof overrides !== 'object' || overrides === null) {
		return vaultTypes;
	}

	const shadowedKeys = new Set<string>();
	for (const rawKey of Object.keys(overrides)) {
		const normalizedKey = rawKey.trim().toLowerCase();
		if (normalizedKey && !FORBIDDEN_KEYS.has(normalizedKey) && !FORBIDDEN_KEYS.has(rawKey)) {
			shadowedKeys.add(normalizedKey);
		}
	}

	const merged = Object.create(null) as PropertyTypeRegistry;
	for (const [key, val] of Object.entries(vaultTypes)) {
		if (!shadowedKeys.has(key.trim().toLowerCase())) {
			merged[key] = val;
		}
	}
	for (const [rawKey, val] of Object.entries(overrides)) {
		const normalizedKey = rawKey.trim().toLowerCase();
		if (FORBIDDEN_KEYS.has(rawKey) || FORBIDDEN_KEYS.has(normalizedKey)) {
			continue;
		}
		merged[rawKey] = val;
	}

	return merged;
}

/**
 * Sole plugin-owned reader and cache for `${app.vault.configDir}/types.json` (Spec §2.4).
 *
 * Uses public Obsidian `Vault.adapter.stat` (`mtime` + `size`) to skip redundant disk reads
 * and `JSON.parse` passes, maintains a `BoundedLruMap<string, ResolvedEngineConfig>(64)` by
 * timezone, and broadcasts digest changes to registered subscribers.
 */
export class VaultPropertyTypeStore {
	private cachedMtime = -1;
	private cachedSize = -1;
	private hydrated = false;
	private registry: Readonly<PropertyTypeRegistry> = EMPTY_FROZEN_REGISTRY;
	private registryDigest: string = EMPTY_REGISTRY_DIGEST;
	private readonly engineConfigByZone = new BoundedLruMap<string, ResolvedEngineConfig>(
		MAX_TIMEZONE_CONFIG_CACHE_ENTRIES,
	);
	private inFlight: Promise<Readonly<PropertyTypeRegistry>> | null = null;
	private readonly subscribers = new Set<SubscriptionRecord>();
	private disposed = false;

	constructor(
		private readonly app: App,
		private readonly logger?: LoggerPort,
	) {}

	get typesPath(): string {
		return normalizePath(`${this.app.vault.configDir}/types.json`);
	}

	get isHydrated(): boolean {
		return this.hydrated;
	}

	get digest(): string {
		return this.registryDigest;
	}

	getRegistry(): Readonly<PropertyTypeRegistry> {
		return this.registry;
	}

	ensureFresh(): Promise<Readonly<PropertyTypeRegistry>> {
		if (this.disposed) {
			return Promise.resolve(this.registry);
		}
		if (this.inFlight !== null) {
			return this.inFlight;
		}
		const run = this.checkAndLoad().finally(() => {
			if (this.inFlight === run) {
				this.inFlight = null;
			}
		});
		this.inFlight = run;
		return run;
	}

	async forceReload(): Promise<Readonly<PropertyTypeRegistry>> {
		if (this.disposed) {
			return this.registry;
		}
		if (this.inFlight !== null) {
			try {
				await this.inFlight;
			} catch {
				// Ignore prior in-flight failure before forcing fresh stat + read
			}
		}
		this.hydrated = false;
		this.cachedMtime = -1;
		this.cachedSize = -1;
		return this.ensureFresh();
	}

	getEngineConfig(timeZone: string = resolveDefaultTimeZone()): ResolvedEngineConfig {
		const cached = this.engineConfigByZone.get(timeZone);
		if (cached !== undefined) {
			return cached;
		}
		const res = initEngineConfig({ timeZone, propertyTypes: this.registry });
		if (res.ok) {
			this.engineConfigByZone.set(timeZone, res.config);
			return res.config;
		}
		const cachedUtc = this.engineConfigByZone.get('UTC');
		if (cachedUtc !== undefined) {
			return cachedUtc;
		}
		const utcRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: this.registry });
		if (utcRes.ok) {
			this.engineConfigByZone.set('UTC', utcRes.config);
			return utcRes.config;
		}
		const emptyUtc = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!emptyUtc.ok) {
			throw new Error('Failed to initialize fallback UTC engine config.');
		}
		return emptyUtc.config;
	}

	resolveEngineConfig(timeZone: string, overrides?: PropertyTypeRegistry): ConfigResult {
		const hasOverrides =
			overrides !== undefined &&
			typeof overrides === 'object' &&
			overrides !== null &&
			Object.keys(overrides).length > 0;
		if (!hasOverrides) {
			const cached = this.engineConfigByZone.get(timeZone);
			if (cached !== undefined) {
				return { ok: true, config: cached, diagnostics: [] };
			}
			const res = initEngineConfig({ timeZone, propertyTypes: this.registry });
			if (res.ok) {
				this.engineConfigByZone.set(timeZone, res.config);
			}
			return res;
		}
		const merged = mergePropertyTypes(this.registry, overrides);
		return initEngineConfig({ timeZone, propertyTypes: merged });
	}

	subscribe(listener: PropertyTypeSubscriber, signal?: AbortSignal): () => void {
		if (this.disposed || signal?.aborted) {
			return () => {};
		}
		const record: SubscriptionRecord = {
			listener,
			signal,
			onAbort: () => {
				if (!this.subscribers.delete(record)) return;
				record.signal?.removeEventListener('abort', record.onAbort);
			},
		};
		this.subscribers.add(record);
		signal?.addEventListener('abort', record.onAbort, { once: true });
		return record.onAbort;
	}

	dispose(): void {
		this.disposed = true;
		for (const record of this.subscribers) {
			record.signal?.removeEventListener('abort', record.onAbort);
		}
		this.subscribers.clear();
		this.engineConfigByZone.clear();
	}

	private async checkAndLoad(): Promise<Readonly<PropertyTypeRegistry>> {
		const typesPath = this.typesPath;
		let stat: Stat | null = null;
		try {
			stat = await this.app.vault.adapter.stat(typesPath);
		} catch {
			stat = null;
		}
		if (this.disposed) return this.registry;
		if (stat === null || stat.type !== 'file') {
			if (this.hydrated && this.cachedMtime === -1 && this.cachedSize === -1) {
				return this.registry;
			}
			this.cachedMtime = -1;
			this.cachedSize = -1;
			this.hydrated = true;
			this.commitRegistry(EMPTY_FROZEN_REGISTRY);
			return this.registry;
		}
		if (this.hydrated && this.cachedMtime === stat.mtime && this.cachedSize === stat.size) {
			return this.registry;
		}

		let raw: string;
		try {
			raw = await this.app.vault.adapter.read(typesPath);
		} catch {
			this.hydrated = false;
			this.cachedMtime = -1;
			this.cachedSize = -1;
			this.commitRegistry(EMPTY_FROZEN_REGISTRY);
			return this.registry;
		}
		if (this.disposed) return this.registry;

		const inspected = inspectObsidianTypesJson(raw);
		if (inspected.malformedReason !== null) {
			this.logger?.log(
				'warn',
				`Failed to parse vault property types from ${markSensitive(typesPath)}`,
				{
					source: 'query.types',
					reason: inspected.malformedReason,
				},
			);
		} else if (inspected.unsupportedCount > 0 || inspected.collisionCount > 0) {
			this.logger?.log(
				'debug',
				`Filtered unsupported or colliding property types in ${markSensitive(typesPath)}`,
				{
					source: 'query.types',
					count: inspected.validCount,
					validCount: inspected.validCount,
					unsupportedCount: inspected.unsupportedCount,
					collisionCount: inspected.collisionCount,
				},
			);
		}

		const nextRegistry = freezeNullPrototypeRegistry(inspected.registry);
		this.cachedMtime = stat.mtime;
		this.cachedSize = stat.size;
		this.hydrated = true;
		this.commitRegistry(nextRegistry);
		return this.registry;
	}

	private commitRegistry(nextRegistry: Readonly<PropertyTypeRegistry>): void {
		const nextDigest = computeRegistryDigest(nextRegistry);
		if (nextDigest === this.registryDigest) return;
		this.registry = nextRegistry;
		this.registryDigest = nextDigest;
		this.engineConfigByZone.clear();
		if (this.disposed) return;
		for (const record of [...this.subscribers]) {
			try {
				record.listener(this.registry);
			} catch (err: unknown) {
				this.logger?.log('error', 'Property type subscriber callback failed', {
					source: 'query.types',
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}
}

/**
 * Reads `${app.vault.configDir}/types.json` via `VaultPropertyTypeStore`, returning a frozen
 * null-prototype `PropertyTypeRegistry` and logging parse/filtering diagnostics when `logger` is provided.
 */
export async function loadVaultPropertyTypes(
	app: App,
	logger?: LoggerPort,
	store?: VaultPropertyTypeStore,
): Promise<PropertyTypeRegistry> {
	return (store ?? new VaultPropertyTypeStore(app, logger)).ensureFresh();
}
