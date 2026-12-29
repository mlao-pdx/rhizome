function isFreezableContainer(value: object): boolean {
	const proto: object | null = Reflect.getPrototypeOf(value);
	return (
		proto === Object.prototype ||
		proto === null ||
		Array.isArray(value) ||
		Reflect.getPrototypeOf(proto) === null
	);
}

const deeplyFrozen = new WeakSet<object>();

function freezeValue(value: unknown): void {
	if (value === null || typeof value !== 'object') {
		return;
	}
	if (deeplyFrozen.has(value) || !isFreezableContainer(value)) {
		return;
	}
	Object.freeze(value);
	deeplyFrozen.add(value);
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			freezeValue(value[i]);
		}
		return;
	}
	const rec = value as Record<string, unknown>;
	for (const key in rec) {
		if (Object.prototype.hasOwnProperty.call(rec, key)) {
			freezeValue(rec[key]);
		}
	}
}

/**
 * Recursively freezes plain objects and arrays in place and returns the same reference.
 *
 * @remarks
 * (design, 2026-11-18) Cached `NormalizedDocument` payloads are handed to query evaluators and
 * template renderers as snapshots. Freezing them makes accidental mutation fail loudly in
 * strict-mode code instead of silently corrupting every later read of the cache entry; only
 * plain objects and arrays are traversed so boxed primitives and other exotic values are left
 * untouched. Containers this function has already frozen are registered before recursing, so
 * cycles terminate in `O(1)` without per-call `WeakSet` allocations and freezing a fresh wrapper
 * around cached subtrees costs only the wrapper. A parent that was frozen elsewhere is still
 * traversed so a shallow freeze cannot hide mutable children.
 */
export function deepFreeze<T>(value: T): T {
	freezeValue(value);
	return value;
}
