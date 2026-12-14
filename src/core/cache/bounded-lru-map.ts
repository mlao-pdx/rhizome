/**
 * Zero-dependency capacity-bounded least-recently-used map built on JavaScript `Map`
 * insertion order.
 *
 * - `get(key)` promotes an existing entry to most-recently-used in `O(1)`.
 * - `set(key, value)` promotes or inserts `key` as most-recently-used and evicts the
 *   oldest entry when `size` would exceed `maxEntries` in `O(1)`.
 * - `has(key)` checks membership in `O(1)` without altering recency order.
 */
export class BoundedLruMap<K, V> implements Iterable<[K, V]> {
	public readonly maxEntries: number;
	private readonly map = new Map<K, V>();

	public constructor(maxEntries: number) {
		if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
			throw new RangeError(
				`BoundedLruMap maxEntries must be a safe integer >= 1 (received ${String(maxEntries)}).`,
			);
		}
		this.maxEntries = maxEntries;
	}

	public get size(): number {
		return this.map.size;
	}

	public get(key: K): V | undefined {
		if (!this.map.has(key)) {
			return undefined;
		}
		const value = this.map.get(key) as V;
		this.map.delete(key);
		this.map.set(key, value);
		return value;
	}

	public set(key: K, value: V): this {
		if (this.map.has(key)) {
			this.map.delete(key);
		} else if (this.map.size >= this.maxEntries) {
			const oldest = this.map.keys().next();
			if (!oldest.done) {
				this.map.delete(oldest.value);
			}
		}
		this.map.set(key, value);
		return this;
	}

	public has(key: K): boolean {
		return this.map.has(key);
	}

	public delete(key: K): boolean {
		return this.map.delete(key);
	}

	public clear(): void {
		this.map.clear();
	}

	public keys(): IterableIterator<K> {
		return this.map.keys();
	}

	public values(): IterableIterator<V> {
		return this.map.values();
	}

	public entries(): IterableIterator<[K, V]> {
		return this.map.entries();
	}

	public [Symbol.iterator](): IterableIterator<[K, V]> {
		return this.map[Symbol.iterator]();
	}
}
