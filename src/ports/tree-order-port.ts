/**
 * Clean-room runtime contract for computing 1-based custom vault tree order
 * (`file.nnOrder`) from an external tree-order provider (Notebook Navigator).
 *
 * @see docs/spec/Tree Order.md
 * @remarks
 * (design, 2026-12-23) Keeps `src/core` and `src/ports` free of `obsidian` runtime
 * imports and third-party plugin declarations. When no tree-order provider is active,
 * `isActive()` returns `false` and `computeOrder()` returns an empty `ranks` map so
 * `file.nnOrder` evaluates to `null` across queries and templates.
 */
export interface TreeOrderSnapshot {
	readonly active: boolean;
	readonly providerId: 'notebook-navigator' | null;
	readonly ranks: ReadonlyMap<string, number>;
}

export type TreeOrderChangeListener = () => void;

export interface TreeOrderPort {
	/**
	 * Returns `true` when an external tree-order provider (Notebook Navigator)
	 * is installed, enabled, and initialized with live settings.
	 */
	isActive(): boolean;

	/**
	 * Computes the current 1-based contiguous tree order snapshot over eligible
	 * vault Markdown notes, or `{ active: false, providerId: null, ranks: empty }`
	 * when inactive.
	 */
	computeOrder(): TreeOrderSnapshot;

	/**
	 * Registers a listener invoked when provider settings or lifecycle state changes;
	 * returns an idempotent unsubscribe callback.
	 */
	subscribe(listener: TreeOrderChangeListener): () => void;

	/**
	 * Releases any external plugin listeners on Rhizome unload.
	 */
	dispose(): void;
}
