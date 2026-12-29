import { XxHash64Accumulator } from '@core/hash/xxhash64';
import type { NormalizedDocument } from '@core/search';
import type { LoggerPort } from '@ports/logger-port';
import type {
	IndexedTaskStatus,
	TaskBlockEntry,
	TaskBlockIndexPort,
} from '@ports/task-block-index-port';
import { markSensitive } from './logger-format';
import {
	compareStringsLex,
	compareTaskEntries,
	type EffectiveTaskIdSnapshot,
	hashTaskBlockEntry,
	taskSnapshotsEqual,
} from './task-reactive-helpers';

const EMPTY_STRING_SET: ReadonlySet<string> = Object.freeze(new Set<string>());

export interface IndexableTaskItem {
	readonly id: string | null;
	readonly status: IndexedTaskStatus;
	readonly text: string;
	readonly recurrence: string | null;
	readonly dependsOn: readonly string[];
}

export interface TaskBlockIndexMutationSummary {
	readonly changed: boolean;
	readonly affectedIds: ReadonlySet<string>;
}

/**
 * Incremental in-memory lookup table over indexed task IDs (`^block-id` / legacy `🆔`)
 * and reverse `dependsOn` edges.
 *
 * @see docs/spec/Task Management.md §5.3.3
 */
export class TaskBlockIndex implements TaskBlockIndexPort {
	private readonly claimsById = new Map<string, TaskBlockEntry[]>();
	private readonly idsByPath = new Map<string, readonly string[]>();
	private readonly outgoingDepsByPath = new Map<string, ReadonlySet<string>>();
	private readonly dependentsById = new Map<string, Set<string>>();
	private readonly loggedConflictSignatures = new Map<string, string>();
	private readonly logger: LoggerPort | undefined;
	private cachedDigest: string | null = null;

	constructor(logger?: LoggerPort) {
		this.logger = logger;
	}

	/** Count of unambiguous (non-conflicted) indexed task IDs. */
	get size(): number {
		let count = 0;
		for (const claims of this.claimsById.values()) {
			if (claims.length === 1) count++;
		}
		return count;
	}

	get(id: string): TaskBlockEntry | undefined {
		const claims = this.claimsById.get(id);
		return claims !== undefined && claims.length === 1 ? claims[0] : undefined;
	}

	getDependents(id: string): ReadonlySet<string> {
		return this.dependentsById.get(id) ?? EMPTY_STRING_SET;
	}

	isConflicted(id: string): boolean {
		const claims = this.claimsById.get(id);
		return claims !== undefined && claims.length > 1;
	}

	upsertNote(path: string, tasks: readonly IndexableTaskItem[]): TaskBlockIndexMutationSummary {
		if (
			path.length === 0 ||
			(tasks.length === 0 && !this.idsByPath.has(path) && !this.outgoingDepsByPath.has(path))
		) {
			return { changed: false, affectedIds: EMPTY_STRING_SET };
		}

		const candidateIds = new Set<string>(this.idsByPath.get(path) ?? []);
		for (let i = 0; i < tasks.length; i++) {
			const id = tasks[i]!.id;
			if (id !== null && id.length > 0) candidateIds.add(id);
		}
		const before = this.captureSnapshots(candidateIds);
		const reverseChanged = this.removeNoteClaimsAndReverseDeps(path);

		const nextIds: string[] = [];
		const nextOutgoing = new Set<string>();
		for (let i = 0; i < tasks.length; i++) {
			const t = tasks[i]!;
			const cleanDeps: string[] = [];
			for (let j = 0; j < t.dependsOn.length; j++) {
				const dep = t.dependsOn[j]!;
				if (dep.length > 0) {
					cleanDeps.push(dep);
					nextOutgoing.add(dep);
				}
			}
			if (t.id !== null && t.id.length > 0) {
				nextIds.push(t.id);
				const entry: TaskBlockEntry = Object.freeze({
					path,
					taskIndex: i,
					status: t.status,
					text: t.text,
					recurrence: t.recurrence,
					dependsOn: Object.freeze(cleanDeps),
				});
				const claims = this.claimsById.get(t.id);
				if (claims === undefined) {
					this.claimsById.set(t.id, [entry]);
				} else {
					claims.push(entry);
					claims.sort(compareTaskEntries);
				}
			}
		}

		if (nextIds.length > 0) this.idsByPath.set(path, nextIds);
		let reverseAdded = false;
		if (nextOutgoing.size > 0) {
			this.outgoingDepsByPath.set(path, nextOutgoing);
			for (const depId of nextOutgoing) {
				let depSet = this.dependentsById.get(depId);
				if (depSet === undefined) {
					depSet = new Set<string>();
					this.dependentsById.set(depId, depSet);
				}
				if (!depSet.has(path)) {
					depSet.add(path);
					reverseAdded = true;
				}
			}
		}

		const affectedIds = this.diffSnapshotsAndWarn(candidateIds, before);
		const changed = affectedIds.size > 0 || reverseChanged || reverseAdded;
		if (changed) this.cachedDigest = null;
		return { changed, affectedIds };
	}

	deleteNote(path: string): TaskBlockIndexMutationSummary {
		if (path.length === 0) return { changed: false, affectedIds: EMPTY_STRING_SET };
		const candidateIds = new Set<string>(this.idsByPath.get(path) ?? []);
		const before = this.captureSnapshots(candidateIds);
		const reverseChanged = this.removeNoteClaimsAndReverseDeps(path);
		const affectedIds = this.diffSnapshotsAndWarn(candidateIds, before);
		const changed = affectedIds.size > 0 || reverseChanged;
		if (changed) this.cachedDigest = null;
		return { changed, affectedIds };
	}

	renameNote(
		oldPath: string,
		newPath: string,
		tasks?: readonly IndexableTaskItem[],
	): TaskBlockIndexMutationSummary {
		if (oldPath.length === 0 || newPath.length === 0 || oldPath === newPath) {
			return { changed: false, affectedIds: EMPTY_STRING_SET };
		}
		if (tasks !== undefined) {
			const del = this.deleteNote(oldPath);
			const up = this.upsertNote(newPath, tasks);
			if (!del.changed && !up.changed) {
				return { changed: false, affectedIds: EMPTY_STRING_SET };
			}
			const merged = new Set<string>(del.affectedIds);
			for (const id of up.affectedIds) merged.add(id);
			return { changed: true, affectedIds: merged.size > 0 ? merged : EMPTY_STRING_SET };
		}

		const oldIds = this.idsByPath.get(oldPath) ?? [];
		const overwrittenIds = this.idsByPath.get(newPath) ?? [];
		const candidateIds = new Set<string>([...oldIds, ...overwrittenIds]);
		const before = this.captureSnapshots(candidateIds);
		const removedNewRev = this.removeNoteClaimsAndReverseDeps(newPath);

		let movedClaims = false;
		if (oldIds.length > 0) {
			this.idsByPath.delete(oldPath);
			this.idsByPath.set(newPath, oldIds);
			for (const id of new Set<string>(oldIds)) {
				const claims = this.claimsById.get(id);
				if (!claims) continue;
				for (let i = 0; i < claims.length; i++) {
					const c = claims[i]!;
					if (c.path === oldPath) {
						claims[i] = Object.freeze({ ...c, path: newPath });
						movedClaims = true;
					}
				}
				claims.sort(compareTaskEntries);
			}
		}

		let movedDeps = false;
		const oldOutgoing = this.outgoingDepsByPath.get(oldPath);
		if (oldOutgoing !== undefined) {
			this.outgoingDepsByPath.delete(oldPath);
			this.outgoingDepsByPath.set(newPath, oldOutgoing);
			for (const depId of oldOutgoing) {
				const depSet = this.dependentsById.get(depId);
				if (depSet?.delete(oldPath)) {
					depSet.add(newPath);
					movedDeps = true;
				}
			}
		}

		const affectedIds = this.diffSnapshotsAndWarn(candidateIds, before);
		const changed = affectedIds.size > 0 || removedNewRev || movedClaims || movedDeps;
		if (changed) this.cachedDigest = null;
		return { changed, affectedIds };
	}

	clear(): void {
		this.claimsById.clear();
		this.idsByPath.clear();
		this.outgoingDepsByPath.clear();
		this.dependentsById.clear();
		this.loggedConflictSignatures.clear();
		this.cachedDigest = null;
	}

	rebuild(docs: Iterable<NormalizedDocument>): void {
		this.clear();
		for (const doc of docs) {
			if (doc.tasks.length > 0) this.upsertNote(doc.file.path, doc.tasks);
		}
	}

	digest(): string {
		if (this.cachedDigest !== null) return this.cachedDigest;
		const acc = new XxHash64Accumulator();
		const sortedIds = [...this.claimsById.keys()].sort(compareStringsLex);
		const activeIds: string[] = [];
		const conflictedIds: string[] = [];
		for (const id of sortedIds) {
			const len = this.claimsById.get(id)!.length;
			if (len === 1) activeIds.push(id);
			else if (len > 1) conflictedIds.push(id);
		}

		acc.updateU32(activeIds.length);
		for (const id of activeIds) {
			acc.updateString(id);
			hashTaskBlockEntry(acc, this.claimsById.get(id)![0]!);
		}

		acc.updateU32(conflictedIds.length);
		for (const id of conflictedIds) {
			const claims = [...this.claimsById.get(id)!].sort(compareTaskEntries);
			acc.updateString(id);
			acc.updateU32(claims.length);
			for (const c of claims) hashTaskBlockEntry(acc, c);
		}

		const sortedDepIds = [...this.dependentsById.keys()].sort(compareStringsLex);
		acc.updateU32(sortedDepIds.length);
		for (const depId of sortedDepIds) {
			const paths = [...this.dependentsById.get(depId)!].sort(compareStringsLex);
			acc.updateString(depId);
			acc.updateU32(paths.length);
			for (const p of paths) acc.updateString(p);
		}
		this.cachedDigest = acc.digest().hex;
		return this.cachedDigest;
	}

	private captureSnapshots(ids: ReadonlySet<string>): Map<string, EffectiveTaskIdSnapshot> {
		const map = new Map<string, EffectiveTaskIdSnapshot>();
		for (const id of ids) map.set(id, this.snapshotId(id));
		return map;
	}

	private diffSnapshotsAndWarn(
		ids: ReadonlySet<string>,
		before: ReadonlyMap<string, EffectiveTaskIdSnapshot>,
	): ReadonlySet<string> {
		const affected = new Set<string>();
		for (const id of ids) {
			this.reconcileConflictWarning(id);
			if (!taskSnapshotsEqual(before.get(id)!, this.snapshotId(id))) affected.add(id);
		}
		return affected.size > 0 ? affected : EMPTY_STRING_SET;
	}

	private snapshotId(id: string): EffectiveTaskIdSnapshot {
		const claims = this.claimsById.get(id);
		if (!claims || claims.length === 0) return { conflicted: false, entry: undefined };
		if (claims.length > 1) return { conflicted: true, entry: undefined };
		return { conflicted: false, entry: claims[0] };
	}

	private removeNoteClaimsAndReverseDeps(path: string): boolean {
		let reverseChanged = false;
		const prevIds = this.idsByPath.get(path);
		if (prevIds !== undefined) {
			this.idsByPath.delete(path);
			for (const id of new Set<string>(prevIds)) {
				const claims = this.claimsById.get(id);
				if (!claims) continue;
				const kept = claims.filter((c) => c.path !== path);
				if (kept.length === 0) this.claimsById.delete(id);
				else this.claimsById.set(id, kept);
			}
		}
		const prevOutgoing = this.outgoingDepsByPath.get(path);
		if (prevOutgoing !== undefined) {
			this.outgoingDepsByPath.delete(path);
			for (const depId of prevOutgoing) {
				const depSet = this.dependentsById.get(depId);
				if (depSet?.delete(path)) {
					reverseChanged = true;
					if (depSet.size === 0) this.dependentsById.delete(depId);
				}
			}
		}
		return reverseChanged;
	}

	private reconcileConflictWarning(id: string): void {
		const claims = this.claimsById.get(id);
		if (!claims || claims.length <= 1) {
			this.loggedConflictSignatures.delete(id);
			return;
		}
		const sorted = [...claims].sort(compareTaskEntries);
		const sig = sorted.map((c) => `${c.path}#${String(c.taskIndex)}`).join('|');
		if (this.loggedConflictSignatures.get(id) === sig) return;
		this.loggedConflictSignatures.set(id, sig);
		this.logger?.log(
			'warn',
			`Duplicate task block ID ${markSensitive(id)} detected; omitting conflicted ID from dependency resolution`,
			{
				source: 'index.tasks',
				id: markSensitive(id),
				locations: markSensitive(
					sorted.map((c) => `${c.path}#${String(c.taskIndex)}`).join(', '),
				),
			},
		);
	}
}
