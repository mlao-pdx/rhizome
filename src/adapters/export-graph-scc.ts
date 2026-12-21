import { isStrictExportPathPrefix } from '@core/search';
import type { ImportPathConflictInfo } from '@core/templates';
import {
	detectExportGraphClashes,
	type ExportGraphDerivedSnapshot,
	type ExportOwnerEntry,
	formatNoteWikilink,
	type ProducerCodeblockNode,
	type ProducerId,
	type ProducerIssueEntry,
} from './export-graph-types';

interface DirectedEdge {
	readonly from: ProducerId;
	readonly to: ProducerId;
	readonly viaImportPath: string;
	readonly importLine: number;
}

function findDeterministicCycleTrace(
	startId: ProducerId,
	sccSet: ReadonlySet<ProducerId>,
	edgesByFrom: ReadonlyMap<ProducerId, readonly DirectedEdge[]>,
	producersById: ReadonlyMap<ProducerId, ProducerCodeblockNode>,
): string {
	const startNode = producersById.get(startId)!;
	const selfEdge = (edgesByFrom.get(startId) ?? []).find((e) => e.to === startId);
	if (selfEdge) {
		const step = `${formatNoteWikilink(startNode.notePath)} (line ${String(selfEdge.importLine)})`;
		return `${step} -> ${step}`;
	}

	const queue: Array<{ readonly id: ProducerId; readonly chain: readonly DirectedEdge[] }> = [
		{ id: startId, chain: [] },
	];
	const visited = new Set<ProducerId>();

	while (queue.length > 0) {
		const cur = queue.shift()!;
		for (const edge of edgesByFrom.get(cur.id) ?? []) {
			if (!sccSet.has(edge.to)) continue;
			const nextChain = [...cur.chain, edge];
			if (edge.to === startId) {
				const parts = nextChain.map((step) => {
					const pNode = producersById.get(step.from)!;
					return `${formatNoteWikilink(pNode.notePath)} (line ${String(step.importLine)})`;
				});
				parts.push(parts[0]!);
				return parts.join(' -> ');
			}
			if (!visited.has(edge.to)) {
				visited.add(edge.to);
				queue.push({ id: edge.to, chain: nextChain });
			}
		}
	}

	const fallback = `${formatNoteWikilink(startNode.notePath)} (line ${String(startNode.startLine)})`;
	return `${fallback} -> ${fallback}`;
}

export function buildExportGraphDerivedSnapshot(
	noteProducers: ReadonlyMap<string, readonly ProducerCodeblockNode[]>,
): ExportGraphDerivedSnapshot {
	const producersById = new Map<ProducerId, ProducerCodeblockNode>();
	const ownersMut = new Map<string, ExportOwnerEntry[]>();
	const allOwners: ExportOwnerEntry[] = [];

	const sortedNotes = [...noteProducers.keys()].sort();
	for (const notePath of sortedNotes) {
		for (const node of noteProducers.get(notePath)!) {
			producersById.set(node.id, node);
			for (const decl of node.exports) {
				const owner: ExportOwnerEntry = Object.freeze({
					producerId: node.id,
					notePath: node.notePath,
					blockOrdinal: node.blockOrdinal,
					line: decl.line,
					canonicalPath: decl.canonicalPath,
					segments: decl.segments,
				});
				allOwners.push(owner);
				const bucket = ownersMut.get(decl.canonicalPath);
				if (bucket) bucket.push(owner);
				else ownersMut.set(decl.canonicalPath, [owner]);
			}
		}
	}

	const conflictsByPath = new Map<string, ImportPathConflictInfo>();
	const issuesMut = new Map<string, ProducerIssueEntry[]>();
	const pushIssue = (notePath: string, issue: ProducerIssueEntry): void => {
		const list = issuesMut.get(notePath);
		if (list) list.push(issue);
		else issuesMut.set(notePath, [issue]);
	};

	detectExportGraphClashes(ownersMut, allOwners, conflictsByPath, pushIssue);

	const edgesByFrom = new Map<ProducerId, DirectedEdge[]>();
	const upstreamMut = new Map<ProducerId, Set<ProducerId>>();
	const downstreamMut = new Map<ProducerId, Set<ProducerId>>();

	for (const pNode of producersById.values()) {
		edgesByFrom.set(pNode.id, []);
		upstreamMut.set(pNode.id, new Set());
		downstreamMut.set(pNode.id, new Set());
	}

	for (const consumer of producersById.values()) {
		for (const imp of consumer.imports) {
			for (const owner of allOwners) {
				if (
					imp.canonicalPath === owner.canonicalPath ||
					isStrictExportPathPrefix(imp.segments, owner.segments)
				) {
					edgesByFrom.get(consumer.id)!.push({
						from: consumer.id,
						to: owner.producerId,
						viaImportPath: imp.canonicalPath,
						importLine: imp.line,
					});
					if (owner.producerId !== consumer.id) {
						upstreamMut.get(consumer.id)!.add(owner.producerId);
						downstreamMut.get(owner.producerId)!.add(consumer.id);
					}
				}
			}
		}
	}

	let tarjanIndex = 0;
	const indices = new Map<ProducerId, number>();
	const lowlink = new Map<ProducerId, number>();
	const onStack = new Set<ProducerId>();
	const stack: ProducerId[] = [];
	const cyclicProducerIds = new Set<ProducerId>();

	const strongConnect = (v: ProducerId): void => {
		indices.set(v, tarjanIndex);
		lowlink.set(v, tarjanIndex);
		tarjanIndex++;
		stack.push(v);
		onStack.add(v);

		for (const edge of edgesByFrom.get(v) ?? []) {
			const w = edge.to;
			if (!indices.has(w)) {
				strongConnect(w);
				lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
			} else if (onStack.has(w)) {
				lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
			}
		}

		if (lowlink.get(v) === indices.get(v)) {
			const scc: ProducerId[] = [];
			let w: ProducerId;
			do {
				w = stack.pop()!;
				onStack.delete(w);
				scc.push(w);
			} while (w !== v);

			const hasSelfLoop =
				scc.length === 1 && (edgesByFrom.get(scc[0]!) ?? []).some((e) => e.to === scc[0]);
			if (scc.length > 1 || hasSelfLoop) {
				const sccSet = new Set(scc);
				scc.sort();
				for (const memberId of scc) {
					cyclicProducerIds.add(memberId);
					const pNode = producersById.get(memberId)!;
					const trace = findDeterministicCycleTrace(
						memberId,
						sccSet,
						edgesByFrom,
						producersById,
					);
					for (const decl of pNode.exports) {
						const cycleMsg = `Import cycle detected on '${decl.canonicalPath}': ${trace}.`;
						const cycleHint =
							'Break the dependency cycle so exported values form a directed acyclic graph.';
						if (!conflictsByPath.has(decl.canonicalPath)) {
							conflictsByPath.set(
								decl.canonicalPath,
								Object.freeze({
									kind: 'cycle',
									canonicalPath: decl.canonicalPath,
									segments: decl.segments,
									issue: cycleMsg,
									hint: cycleHint,
								}),
							);
						}
						pushIssue(
							pNode.notePath,
							Object.freeze({
								kind: 'cycle',
								canonicalPath: decl.canonicalPath,
								line: decl.line,
								issue: cycleMsg,
								hint: cycleHint,
							}),
						);
					}
				}
			}
		}
	};

	for (const id of producersById.keys()) {
		if (!indices.has(id)) strongConnect(id);
	}

	const uniqueHealthyOwnerByPath = new Map<string, ExportOwnerEntry>();
	const ownersByPath = new Map<string, readonly ExportOwnerEntry[]>();
	for (const [canonicalPath, bucket] of ownersMut) {
		ownersByPath.set(canonicalPath, Object.freeze(bucket));
		if (bucket.length === 1 && !conflictsByPath.has(canonicalPath)) {
			uniqueHealthyOwnerByPath.set(canonicalPath, bucket[0]!);
		}
	}

	const issuesByNotePath = new Map<string, readonly ProducerIssueEntry[]>();
	for (const [notePath, list] of issuesMut) {
		issuesByNotePath.set(notePath, Object.freeze(list));
	}
	const upstreamByProducerId = new Map<ProducerId, readonly ProducerId[]>();
	for (const [id, set] of upstreamMut) upstreamByProducerId.set(id, Object.freeze([...set]));
	const downstreamByProducerId = new Map<ProducerId, readonly ProducerId[]>();
	for (const [id, set] of downstreamMut) downstreamByProducerId.set(id, Object.freeze([...set]));

	return Object.freeze({
		producersById,
		ownersByPath,
		uniqueHealthyOwnerByPath,
		conflictsByPath,
		issuesByNotePath,
		cyclicProducerIds,
		upstreamByProducerId,
		downstreamByProducerId,
	});
}
