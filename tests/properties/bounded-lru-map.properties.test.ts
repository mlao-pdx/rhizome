import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BoundedLruMap } from '../../src/core/cache/bounded-lru-map';
import { assertProperty } from '../support/assertProperty';

type LruOp =
	| { readonly kind: 'set'; readonly key: string; readonly value: number }
	| { readonly kind: 'get'; readonly key: string }
	| { readonly kind: 'has'; readonly key: string }
	| { readonly kind: 'delete'; readonly key: string }
	| { readonly kind: 'clear' };

const arbKey = fc.constantFrom('k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7');
const arbOp: fc.Arbitrary<LruOp> = fc.oneof(
	fc.record({ kind: fc.constant('set' as const), key: arbKey, value: fc.integer() }),
	fc.record({ kind: fc.constant('get' as const), key: arbKey }),
	fc.record({ kind: fc.constant('has' as const), key: arbKey }),
	fc.record({ kind: fc.constant('delete' as const), key: arbKey }),
	fc.constant({ kind: 'clear' as const }),
);

describe('BoundedLruMap property invariants', () => {
	it('cache/bounded-lru-map__model-equivalence', () => {
		return assertProperty(
			'cache/bounded-lru-map__model-equivalence',
			fc.property(
				fc.integer({ min: 1, max: 5 }),
				fc.array(arbOp, { minLength: 1, maxLength: 80 }),
				(capacity, ops) => {
					const sut = new BoundedLruMap<string, number>(capacity);
					// Reference model: ordered array from oldest (index 0) to MRU (end).
					let model: Array<[string, number]> = [];

					for (const op of ops) {
						switch (op.kind) {
							case 'set': {
								sut.set(op.key, op.value);
								const existingIdx = model.findIndex(([k]) => k === op.key);
								if (existingIdx >= 0) {
									model.splice(existingIdx, 1);
								} else if (model.length >= capacity) {
									model.shift();
								}
								model.push([op.key, op.value]);
								break;
							}
							case 'get': {
								const actual = sut.get(op.key);
								const existingIdx = model.findIndex(([k]) => k === op.key);
								if (existingIdx >= 0) {
									const [entry] = model.splice(existingIdx, 1);
									model.push(entry!);
									expect(actual).toBe(entry![1]);
								} else {
									expect(actual).toBeUndefined();
								}
								break;
							}
							case 'has': {
								const actual = sut.has(op.key);
								const expected = model.some(([k]) => k === op.key);
								expect(actual).toBe(expected);
								break;
							}
							case 'delete': {
								const actual = sut.delete(op.key);
								const existingIdx = model.findIndex(([k]) => k === op.key);
								if (existingIdx >= 0) {
									model.splice(existingIdx, 1);
									expect(actual).toBe(true);
								} else {
									expect(actual).toBe(false);
								}
								break;
							}
							case 'clear': {
								sut.clear();
								model = [];
								break;
							}
						}

						expect(sut.size).toBeLessThanOrEqual(capacity);
						expect(sut.size).toBe(model.length);
						expect([...sut.entries()]).toEqual(model);
					}
				},
			),
		);
	});
});
