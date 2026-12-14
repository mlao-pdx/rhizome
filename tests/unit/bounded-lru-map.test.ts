import { describe, expect, it } from 'vitest';
import { BoundedLruMap } from '../../src/core/cache/bounded-lru-map';

describe('BoundedLruMap', () => {
	it('rejects non-integer or non-positive maxEntries', () => {
		expect(() => new BoundedLruMap(0)).toThrow(RangeError);
		expect(() => new BoundedLruMap(-5)).toThrow(RangeError);
		expect(() => new BoundedLruMap(1.5)).toThrow(RangeError);
		expect(() => new BoundedLruMap(Number.NaN)).toThrow(RangeError);
		expect(() => new BoundedLruMap(Number.POSITIVE_INFINITY)).toThrow(RangeError);
	});

	it('evicts the least-recently-used entry on overflow and promotes on get and set', () => {
		const lru = new BoundedLruMap<string, number>(3);
		lru.set('a', 1).set('b', 2).set('c', 3);
		expect([...lru.keys()]).toEqual(['a', 'b', 'c']);
		expect(lru.size).toBe(3);

		// Promote 'a' via get -> order becomes ['b', 'c', 'a']
		expect(lru.get('a')).toBe(1);
		expect([...lru.keys()]).toEqual(['b', 'c', 'a']);

		// has('b') MUST NOT promote 'b'
		expect(lru.has('b')).toBe(true);
		expect([...lru.keys()]).toEqual(['b', 'c', 'a']);

		// Inserting 'd' evicts 'b'
		lru.set('d', 4);
		expect(lru.has('b')).toBe(false);
		expect([...lru.entries()]).toEqual([
			['c', 3],
			['a', 1],
			['d', 4],
		]);

		// Updating 'c' via set promotes 'c' without evicting
		lru.set('c', 30);
		expect([...lru.entries()]).toEqual([
			['a', 1],
			['d', 4],
			['c', 30],
		]);
		expect([...lru.values()]).toEqual([1, 4, 30]);
		expect([...lru]).toEqual([
			['a', 1],
			['d', 4],
			['c', 30],
		]);
	});

	it('supports capacity 1, undefined values, delete, and clear', () => {
		const single = new BoundedLruMap<string, string | undefined>(1);
		single.set('x', undefined);
		expect(single.has('x')).toBe(true);
		expect(single.get('x')).toBeUndefined();
		single.set('y', 'two');
		expect(single.has('x')).toBe(false);
		expect(single.get('y')).toBe('two');

		expect(single.delete('missing')).toBe(false);
		expect(single.delete('y')).toBe(true);
		expect(single.size).toBe(0);

		single.set('z', 'three');
		single.clear();
		expect(single.size).toBe(0);
		expect([...single.keys()]).toEqual([]);
	});
});
