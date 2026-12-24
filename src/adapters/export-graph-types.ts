import type {
	ScannedExportedCodeblock,
	ScannedExportPathDecl,
	ScannedImportPathRef,
} from '@core/scanner';
import { isStrictExportPathPrefix } from '@core/search';
import type { ImportPathConflictInfo } from '@core/templates';

export type ProducerId = string;

export function makeProducerId(notePath: string, blockOrdinal: number): ProducerId {
	return `${notePath}#${String(blockOrdinal)}`;
}

export function formatNoteWikilink(notePath: string): string {
	const stripped = notePath.replace(/\.md$/i, '');
	return `[[${stripped}]]`;
}

export interface ProducerCodeblockNode {
	readonly id: ProducerId;
	readonly notePath: string;
	readonly blockOrdinal: number;
	readonly startLine: number;
	readonly source: string;
	readonly sourceHash: string;
	readonly exports: readonly ScannedExportPathDecl[];
	readonly imports: readonly ScannedImportPathRef[];
	readonly usesTreeOrder: boolean;
	readonly usesProse: boolean;
	readonly usesMentions: boolean;
}

export interface ExportOwnerEntry {
	readonly producerId: ProducerId;
	readonly notePath: string;
	readonly blockOrdinal: number;
	readonly line: number;
	readonly canonicalPath: string;
	readonly segments: readonly string[];
}

export interface ProducerIssueEntry {
	readonly kind: 'clash' | 'cycle';
	readonly canonicalPath: string;
	readonly line: number;
	readonly issue: string;
	readonly hint: string;
}

export interface ExportGraphDerivedSnapshot {
	readonly producersById: ReadonlyMap<ProducerId, ProducerCodeblockNode>;
	readonly ownersByPath: ReadonlyMap<string, readonly ExportOwnerEntry[]>;
	readonly uniqueHealthyOwnerByPath: ReadonlyMap<string, ExportOwnerEntry>;
	readonly conflictsByPath: ReadonlyMap<string, ImportPathConflictInfo>;
	readonly issuesByNotePath: ReadonlyMap<string, readonly ProducerIssueEntry[]>;
	readonly cyclicProducerIds: ReadonlySet<ProducerId>;
	readonly upstreamByProducerId: ReadonlyMap<ProducerId, readonly ProducerId[]>;
	readonly downstreamByProducerId: ReadonlyMap<ProducerId, readonly ProducerId[]>;
}

export interface ExportGraphMutationDelta {
	readonly changed: boolean;
	readonly affectedCanonicalPaths: ReadonlySet<string>;
	readonly evictedProducerIds: readonly ProducerId[];
	readonly dirtiedProducerIds: readonly ProducerId[];
}

export function toProducerNodes(
	notePath: string,
	blocks: readonly ScannedExportedCodeblock[],
): readonly ProducerCodeblockNode[] {
	return Object.freeze(
		blocks.map((b) =>
			Object.freeze({
				id: makeProducerId(notePath, b.blockOrdinal),
				notePath,
				blockOrdinal: b.blockOrdinal,
				startLine: b.startLine,
				source: b.source,
				sourceHash: b.sourceHash,
				exports: b.exports,
				imports: b.imports,
				usesTreeOrder: b.usesTreeOrder === true,
				usesProse: b.usesProse === true,
				usesMentions: b.usesMentions === true,
			}),
		),
	);
}

/**
 * Populates exact multi-owner clashes and scalar/namespace prefix clashes (`<P>` vs `<P>.<rest>`)
 * into `conflictsByPath` and `issuesMut`.
 */
export function detectExportGraphClashes(
	ownersMut: ReadonlyMap<string, readonly ExportOwnerEntry[]>,
	allOwners: readonly ExportOwnerEntry[],
	conflictsByPath: Map<string, ImportPathConflictInfo>,
	pushIssue: (notePath: string, issue: ProducerIssueEntry) => void,
): void {
	for (const [canonicalPath, bucket] of ownersMut) {
		if (bucket.length <= 1) continue;
		const first = bucket[0]!;
		const second = bucket[1]!;
		conflictsByPath.set(
			canonicalPath,
			Object.freeze({
				kind: 'clash',
				canonicalPath,
				segments: first.segments,
				issue: `Export '${canonicalPath}' has multiple owners: ${formatNoteWikilink(first.notePath)} (line ${String(first.line)}) and ${formatNoteWikilink(second.notePath)} (line ${String(second.line)}).`,
				hint: 'Rename one export path so each export has a single owner across the vault.',
			}),
		);
		for (const owner of bucket) {
			const peer = bucket.find((o) => o !== owner) ?? second;
			pushIssue(
				owner.notePath,
				Object.freeze({
					kind: 'clash',
					canonicalPath,
					line: owner.line,
					issue: `Export '${canonicalPath}' clashes with ${formatNoteWikilink(peer.notePath)} (line ${String(peer.line)}). Rename one export path so each export has a single owner.`,
					hint: `Choose a unique '<ExportPath>' for '${canonicalPath}'.`,
				}),
			);
		}
	}

	for (let i = 0; i < allOwners.length; i++) {
		const a = allOwners[i]!;
		for (let j = i + 1; j < allOwners.length; j++) {
			const b = allOwners[j]!;
			const aIsPrefix = isStrictExportPathPrefix(a.segments, b.segments);
			const bIsPrefix = !aIsPrefix && isStrictExportPathPrefix(b.segments, a.segments);
			if (!aIsPrefix && !bIsPrefix) continue;

			const scalarOwner = aIsPrefix ? a : b;
			const nsOwner = aIsPrefix ? b : a;
			const summaryIssue = `Export '${scalarOwner.canonicalPath}' (${formatNoteWikilink(scalarOwner.notePath)}, line ${String(scalarOwner.line)}) clashes with namespace path '${nsOwner.canonicalPath}' (${formatNoteWikilink(nsOwner.notePath)}, line ${String(nsOwner.line)}).`;
			const summaryHint =
				'Rename one export path so a scalar export never collides with a namespace prefix.';

			for (const entry of [scalarOwner, nsOwner]) {
				if (!conflictsByPath.has(entry.canonicalPath)) {
					conflictsByPath.set(
						entry.canonicalPath,
						Object.freeze({
							kind: 'clash',
							canonicalPath: entry.canonicalPath,
							segments: entry.segments,
							issue: summaryIssue,
							hint: summaryHint,
						}),
					);
				}
			}
			pushIssue(
				scalarOwner.notePath,
				Object.freeze({
					kind: 'clash',
					canonicalPath: scalarOwner.canonicalPath,
					line: scalarOwner.line,
					issue: `Export '${scalarOwner.canonicalPath}' clashes with '${nsOwner.canonicalPath}' in ${formatNoteWikilink(nsOwner.notePath)} (line ${String(nsOwner.line)}). Rename one export path so each export has a single owner.`,
					hint: summaryHint,
				}),
			);
			pushIssue(
				nsOwner.notePath,
				Object.freeze({
					kind: 'clash',
					canonicalPath: nsOwner.canonicalPath,
					line: nsOwner.line,
					issue: `Export '${nsOwner.canonicalPath}' clashes with scalar export '${scalarOwner.canonicalPath}' in ${formatNoteWikilink(scalarOwner.notePath)} (line ${String(scalarOwner.line)}). Rename one export path so each export has a single owner.`,
					hint: summaryHint,
				}),
			);
		}
	}
}

export function computeExportGraphMutationDelta(
	prevNodes: readonly ProducerCodeblockNode[],
	nextNodes: readonly ProducerCodeblockNode[],
	beforeSnap: ExportGraphDerivedSnapshot,
	afterSnap: ExportGraphDerivedSnapshot,
	expandDownstream: (seedIds: Iterable<ProducerId>) => {
		readonly dirtiedProducerIds: readonly ProducerId[];
		readonly affectedCanonicalPaths: ReadonlySet<string>;
	},
): ExportGraphMutationDelta {
	const affected = new Set<string>();
	const nextById = new Map(nextNodes.map((n) => [n.id, n]));
	const evictedIds: ProducerId[] = [];
	const seedDirtyIds = new Set<ProducerId>();

	for (const prev of prevNodes) {
		for (const d of prev.exports) affected.add(d.canonicalPath);
		const next = nextById.get(prev.id);
		if (!next) {
			evictedIds.push(prev.id);
			for (const down of beforeSnap.downstreamByProducerId.get(prev.id) ?? []) {
				seedDirtyIds.add(down);
			}
		} else if (prev.sourceHash !== next.sourceHash) {
			seedDirtyIds.add(next.id);
			for (const down of beforeSnap.downstreamByProducerId.get(prev.id) ?? []) {
				seedDirtyIds.add(down);
			}
		}
	}
	for (const next of nextNodes) {
		for (const d of next.exports) affected.add(d.canonicalPath);
		const prev = beforeSnap.producersById.get(next.id);
		if (!prev || prev.sourceHash !== next.sourceHash) seedDirtyIds.add(next.id);
	}

	const allConflictKeys = new Set([
		...beforeSnap.conflictsByPath.keys(),
		...afterSnap.conflictsByPath.keys(),
	]);
	for (const key of allConflictKeys) {
		const bConf = beforeSnap.conflictsByPath.get(key);
		const aConf = afterSnap.conflictsByPath.get(key);
		if (bConf?.kind !== aConf?.kind || bConf?.issue !== aConf?.issue) {
			affected.add(key);
			const healthyAfter = afterSnap.uniqueHealthyOwnerByPath.get(key);
			if (healthyAfter) seedDirtyIds.add(healthyAfter.producerId);
		}
	}

	const expanded = expandDownstream(seedDirtyIds);
	for (const p of expanded.affectedCanonicalPaths) affected.add(p);

	return Object.freeze({
		changed: true,
		affectedCanonicalPaths: affected,
		evictedProducerIds: Object.freeze(evictedIds),
		dirtiedProducerIds: expanded.dirtiedProducerIds,
	});
}
