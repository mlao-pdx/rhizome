import { unwrapLiquidValue } from './temporal-drop';

/**
 * Pinned sequence neighbors (`@prev` and `@next`) recorded by `| window` (`null` at boundaries).
 */
export interface WindowNeighbors {
	readonly prev: unknown;
	readonly next: unknown;
	readonly index?: number | undefined;
}

/**
 * Shared boundary/default neighbor pair when `| window` has not pinned neighbors for an item.
 */
export const NULL_WINDOW_NEIGHBORS: WindowNeighbors = Object.freeze({
	prev: null,
	next: null,
});

const windowNeighborRegistry = new WeakMap<object, WindowNeighbors>();
const windowArrayNeighborRegistry = new WeakMap<readonly unknown[], readonly WindowNeighbors[]>();

export function setObjectWindowNeighbors(target: object, neighbors: WindowNeighbors): void {
	windowNeighborRegistry.set(target, neighbors);
}

export function setArrayWindowNeighbors(
	target: readonly unknown[],
	neighborsList: readonly WindowNeighbors[],
): void {
	windowArrayNeighborRegistry.set(target, neighborsList);
}

/**
 * Propagates `| window` neighbor metadata across `shallowClonePlainRecord` clones so
 * `@prev` and `@next` survive `| cumulative`, `| lookup`, `| inside`, `| encloses`, and `| where`.
 */
export function forwardWindowNeighbors(source: object, target: object): void {
	const existing = windowNeighborRegistry.get(source);
	if (existing !== undefined) {
		windowNeighborRegistry.set(target, existing);
	}
}

/**
 * Propagates array-level `| window` neighbor metadata for kept `indices` onto `target`
 * so primitive pipelines (`[10, 25, 30] | window | where: ... | map: ...`) retain `@prev` / `@next`.
 */
export function forwardFilteredArrayWindowNeighbors(
	source: readonly unknown[],
	indices: readonly number[],
	target: readonly unknown[],
): void {
	const srcList = windowArrayNeighborRegistry.get(source);
	if (srcList === undefined) return;
	const nextList: WindowNeighbors[] = new Array<WindowNeighbors>(indices.length);
	for (let i = 0; i < indices.length; i++) {
		nextList[i] = srcList[indices[i]!] ?? NULL_WINDOW_NEIGHBORS;
	}
	windowArrayNeighborRegistry.set(target, Object.freeze(nextList));
}

/**
 * Reads `{ prev, next }` pinned on `item` (`{ prev: null, next: null }` when unpinned or scalar).
 */
export function getWindowNeighbors(item: unknown): WindowNeighbors {
	const u = unwrapLiquidValue(item);
	if (u !== null && typeof u === 'object') {
		const hit = windowNeighborRegistry.get(u);
		if (hit !== undefined) return hit;
	}
	return NULL_WINDOW_NEIGHBORS;
}

/**
 * Reads `{ prev, next }` for `collection[index]`, checking per-object `WeakMap` identity first
 * and falling back to array-keyed `WeakMap` entries for primitive sequences.
 */
export function getWindowNeighborsFromCollection(
	collection: readonly unknown[],
	index: number,
): WindowNeighbors {
	const item = unwrapLiquidValue(collection[index]);
	if (item !== null && typeof item === 'object') {
		const hit = windowNeighborRegistry.get(item);
		if (hit !== undefined) {
			return { prev: hit.prev, next: hit.next, index };
		}
	}
	const arrEntries = windowArrayNeighborRegistry.get(collection);
	if (arrEntries !== undefined && index >= 0 && index < arrEntries.length) {
		const hit = arrEntries[index]!;
		return { prev: hit.prev, next: hit.next, index };
	}
	return { prev: null, next: null, index };
}
