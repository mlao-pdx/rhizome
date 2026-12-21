import type { ScannedExportedCodeblock } from '@core/scanner';
import { isStrictExportPathPrefix, parseExportPathString } from '@core/search';
import type { ImportPathConflictInfo } from '@core/templates';
import { buildExportGraphDerivedSnapshot } from './export-graph-scc';
import {
	computeExportGraphMutationDelta,
	type ExportGraphDerivedSnapshot,
	type ExportGraphMutationDelta,
	type ExportOwnerEntry,
	formatNoteWikilink,
	makeProducerId,
	type ProducerCodeblockNode,
	type ProducerId,
	type ProducerIssueEntry,
	toProducerNodes,
} from './export-graph-types';

export {
	type ExportGraphMutationDelta,
	type ExportOwnerEntry,
	formatNoteWikilink,
	makeProducerId,
	type ProducerCodeblockNode,
	type ProducerId,
	type ProducerIssueEntry,
};

const EMPTY_DELTA: ExportGraphMutationDelta = Object.freeze({
	changed: false,
	affectedCanonicalPaths: new Set<string>(),
	evictedProducerIds: Object.freeze([]),
	dirtiedProducerIds: Object.freeze([]),
});

function segmentsEqual(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

/**
 * Vault-wide static dependency graph of `ProducerCodeblock`s, `<ExportPath>` ownership,
 * cross-note / cross-codeblock clashes, and Tarjan SCC cycles (`Exports and Imports.md` §2–§3).
 */
export class ExportGraph {
	private readonly noteProducers = new Map<string, readonly ProducerCodeblockNode[]>();
	private snapshotCache: ExportGraphDerivedSnapshot | null = null;
	private revision = 0;

	public get graphRevision(): number {
		return this.revision;
	}

	public get producerNoteCount(): number {
		return this.noteProducers.size;
	}

	private getSnapshot(): ExportGraphDerivedSnapshot {
		if (this.snapshotCache === null) {
			this.snapshotCache = buildExportGraphDerivedSnapshot(this.noteProducers);
		}
		return this.snapshotCache;
	}

	public clear(): void {
		if (this.noteProducers.size === 0) return;
		this.noteProducers.clear();
		this.snapshotCache = null;
		this.revision++;
	}

	public seedNoteFromHydration(
		notePath: string,
		blocks: readonly ScannedExportedCodeblock[],
	): void {
		if (blocks.length === 0) {
			if (!this.noteProducers.has(notePath)) return;
			this.noteProducers.delete(notePath);
		} else {
			this.noteProducers.set(notePath, toProducerNodes(notePath, blocks));
		}
		this.snapshotCache = null;
		this.revision++;
	}

	public upsertNote(
		notePath: string,
		blocks: readonly ScannedExportedCodeblock[],
	): ExportGraphMutationDelta {
		const prevNodes = this.noteProducers.get(notePath) ?? [];
		if (prevNodes.length === 0 && blocks.length === 0) return EMPTY_DELTA;

		const nextNodes = blocks.length === 0 ? [] : toProducerNodes(notePath, blocks);
		if (
			prevNodes.length === nextNodes.length &&
			prevNodes.every(
				(p, idx) =>
					p.blockOrdinal === nextNodes[idx]!.blockOrdinal &&
					p.startLine === nextNodes[idx]!.startLine &&
					p.sourceHash === nextNodes[idx]!.sourceHash,
			)
		) {
			return EMPTY_DELTA;
		}

		const beforeSnap = this.getSnapshot();
		if (nextNodes.length === 0) this.noteProducers.delete(notePath);
		else this.noteProducers.set(notePath, nextNodes);
		this.snapshotCache = null;
		this.revision++;
		const afterSnap = this.getSnapshot();

		return computeExportGraphMutationDelta(prevNodes, nextNodes, beforeSnap, afterSnap, (ids) =>
			this.expandDownstreamFromProducers(ids),
		);
	}

	public deleteNote(notePath: string): ExportGraphMutationDelta {
		return this.upsertNote(notePath, []);
	}

	public renameNote(
		oldPath: string,
		newPath: string,
	): {
		readonly movedProducers: ReadonlyArray<{
			readonly oldId: ProducerId;
			readonly newId: ProducerId;
		}>;
		readonly overwrittenEvictedIds: readonly ProducerId[];
	} {
		if (oldPath === newPath) return { movedProducers: [], overwrittenEvictedIds: [] };
		const prevOld = this.noteProducers.get(oldPath);
		const prevNew = this.noteProducers.get(newPath);
		if (!prevOld && !prevNew) return { movedProducers: [], overwrittenEvictedIds: [] };

		const overwrittenEvictedIds = prevNew ? prevNew.map((n) => n.id) : [];
		const movedProducers: Array<{ readonly oldId: ProducerId; readonly newId: ProducerId }> =
			[];

		this.noteProducers.delete(oldPath);
		if (prevOld && prevOld.length > 0) {
			const renamedNodes = prevOld.map((n) => {
				const newId = makeProducerId(newPath, n.blockOrdinal);
				movedProducers.push({ oldId: n.id, newId });
				return Object.freeze({ ...n, id: newId, notePath: newPath });
			});
			this.noteProducers.set(newPath, Object.freeze(renamedNodes));
		} else {
			this.noteProducers.delete(newPath);
		}
		this.snapshotCache = null;
		this.revision++;
		return {
			movedProducers: Object.freeze(movedProducers),
			overwrittenEvictedIds: Object.freeze(overwrittenEvictedIds),
		};
	}

	public getProducersInNote(notePath: string): readonly ProducerCodeblockNode[] {
		return this.noteProducers.get(notePath) ?? [];
	}

	public getProducerById(id: ProducerId): ProducerCodeblockNode | undefined {
		return this.getSnapshot().producersById.get(id);
	}

	public findProducerForCodeblock(
		notePath: string,
		sourceHash: string,
		fenceStartLineOneBased?: number | null,
	): ProducerCodeblockNode | null {
		const nodes = this.noteProducers.get(notePath);
		if (!nodes || nodes.length === 0) return null;
		if (typeof fenceStartLineOneBased === 'number' && fenceStartLineOneBased > 0) {
			const byLine = nodes.find((n) => n.startLine === fenceStartLineOneBased);
			if (byLine) return byLine;
		}
		const matchingHash = nodes.filter((n) => n.sourceHash === sourceHash);
		return matchingHash.length === 1 ? matchingHash[0]! : null;
	}

	public isProducerCyclic(id: ProducerId): boolean {
		return this.getSnapshot().cyclicProducerIds.has(id);
	}

	public getIssuesForNote(notePath: string): readonly ProducerIssueEntry[] {
		return this.getSnapshot().issuesByNotePath.get(notePath) ?? [];
	}

	public getConflictForPath(canonicalPath: string): ImportPathConflictInfo | undefined {
		return this.getSnapshot().conflictsByPath.get(canonicalPath);
	}

	public getAllConflicts(): ReadonlyMap<string, ImportPathConflictInfo> {
		return this.getSnapshot().conflictsByPath;
	}

	public getUniqueHealthyOwner(canonicalPath: string): ExportOwnerEntry | undefined {
		return this.getSnapshot().uniqueHealthyOwnerByPath.get(canonicalPath);
	}

	public getAllHealthyOwners(): ReadonlyMap<string, ExportOwnerEntry> {
		return this.getSnapshot().uniqueHealthyOwnerByPath;
	}

	public getOwnersForPath(canonicalPath: string): readonly ExportOwnerEntry[] {
		return this.getSnapshot().ownersByPath.get(canonicalPath) ?? [];
	}

	public getAllOwnersByPath(): ReadonlyMap<string, readonly ExportOwnerEntry[]> {
		return this.getSnapshot().ownersByPath;
	}

	public resolveUpstreamProducersTopological(
		importSegmentsList: ReadonlyArray<readonly string[]>,
		excludeProducerId?: ProducerId,
	): readonly ProducerCodeblockNode[] {
		if (importSegmentsList.length === 0) return [];
		const snap = this.getSnapshot();
		const targetIds = new Set<ProducerId>();

		for (const reqSegs of importSegmentsList) {
			if (reqSegs.length === 0) continue;
			for (const owner of snap.uniqueHealthyOwnerByPath.values()) {
				if (snap.cyclicProducerIds.has(owner.producerId)) continue;
				if (owner.producerId === excludeProducerId) continue;
				if (
					segmentsEqual(reqSegs, owner.segments) ||
					isStrictExportPathPrefix(reqSegs, owner.segments)
				) {
					targetIds.add(owner.producerId);
				}
			}
		}
		if (targetIds.size === 0) return [];

		const ordered: ProducerCodeblockNode[] = [];
		const visited = new Set<ProducerId>();
		const visit = (id: ProducerId): void => {
			if (visited.has(id) || snap.cyclicProducerIds.has(id) || id === excludeProducerId) {
				return;
			}
			visited.add(id);
			for (const upId of snap.upstreamByProducerId.get(id) ?? []) visit(upId);
			const node = snap.producersById.get(id);
			if (node) ordered.push(node);
		};
		for (const id of targetIds) visit(id);
		return Object.freeze(ordered);
	}

	public consumerMatchesChangedPaths(
		consumerImports: ReadonlyArray<readonly string[]>,
		changedCanonicalPaths: ReadonlySet<string>,
	): boolean {
		if (consumerImports.length === 0 || changedCanonicalPaths.size === 0) return false;
		const parsedChanged: Array<readonly string[]> = [];
		for (const p of changedCanonicalPaths) {
			const segs = parseExportPathString(p);
			if (segs) parsedChanged.push(segs);
		}
		for (const impSegs of consumerImports) {
			for (const chSegs of parsedChanged) {
				if (
					segmentsEqual(impSegs, chSegs) ||
					isStrictExportPathPrefix(impSegs, chSegs) ||
					isStrictExportPathPrefix(chSegs, impSegs)
				) {
					return true;
				}
			}
		}
		return false;
	}

	public expandDownstreamFromProducers(seedProducerIds: Iterable<ProducerId>): {
		readonly dirtiedProducerIds: readonly ProducerId[];
		readonly affectedCanonicalPaths: ReadonlySet<string>;
	} {
		const snap = this.getSnapshot();
		const visited = new Set<ProducerId>();
		const queue: ProducerId[] = [];
		for (const id of seedProducerIds) {
			if (snap.producersById.has(id) && !visited.has(id)) {
				visited.add(id);
				queue.push(id);
			}
		}
		while (queue.length > 0) {
			const cur = queue.shift()!;
			for (const down of snap.downstreamByProducerId.get(cur) ?? []) {
				if (!visited.has(down)) {
					visited.add(down);
					queue.push(down);
				}
			}
		}
		const affected = new Set<string>();
		for (const id of visited) {
			const node = snap.producersById.get(id);
			if (!node) continue;
			for (const decl of node.exports) affected.add(decl.canonicalPath);
		}
		return {
			dirtiedProducerIds: Object.freeze([...visited]),
			affectedCanonicalPaths: affected,
		};
	}
}
