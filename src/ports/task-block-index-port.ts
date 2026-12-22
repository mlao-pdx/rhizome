/**
 * Incremental in-memory cross-note task lookup contract for 1-hop `.blocked`
 * evaluation, reverse `Blocks N` counts, and transitive `| dependencies` traversal.
 *
 * @see docs/spec/Task Management.md
 * @remarks
 * (design, 2026-12-21) Keeps `src/core` completely free of `obsidian` runtime imports
 * and adapter cache implementations. `get(id)` returns `undefined` both when `id` is
 * absent and when two or more indexed tasks claim the same `id` (duplicate-ID clash),
 * so 1-hop `.blocked` evaluates deterministically to `false` without cross-file
 * `NormalizedDocumentCache` re-normalization.
 */
export type IndexedTaskStatus = 'todo' | 'in_progress' | 'done' | 'cancelled' | 'non_task';

export interface TaskBlockEntry {
	readonly path: string;
	readonly taskIndex: number;
	readonly status: IndexedTaskStatus;
	readonly text: string;
	readonly recurrence: string | null;
	readonly dependsOn: readonly string[];
}

export interface TaskBlockIndexPort {
	/**
	 * Resolves the unique indexed task for `id` (without a leading `^`), or `undefined`
	 * when `id` is missing or conflicted across two or more indexed tasks.
	 */
	get(id: string): TaskBlockEntry | undefined;

	/**
	 * Returns the set of vault note paths containing at least one task whose `dependsOn`
	 * references `id`.
	 */
	getDependents(id: string): ReadonlySet<string>;

	/**
	 * Returns `true` when two or more indexed tasks currently claim `id`.
	 */
	isConflicted(id: string): boolean;

	/**
	 * Computes an order-independent xxhash64 hex digest over active entries,
	 * conflicted claim sets, and reverse `dependentsById` edges.
	 */
	digest(): string;
}
