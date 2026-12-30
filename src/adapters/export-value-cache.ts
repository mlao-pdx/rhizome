import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { hashExportCodeblockSource } from '@core/scanner';
import type { QueryImportBinding, QueryImportsMap } from '@core/search';
import {
	type ImportPathConflictInfo,
	type ParsedRhizomeTemplate,
	type TemplateImportSnapshot,
	type TemplateRenderResult,
} from '@core/templates';
import { rekeyExportedValueNotePath } from '@core/uncertain';
import type RhizomePlugin from '../main';
import type {
	ExportGraph,
	ExportGraphMutationDelta,
	ProducerCodeblockNode,
	ProducerId,
} from './export-graph';
import {
	buildProducerEvaluationRecord,
	type CachedProducerEvaluation,
	computeExportImportSignature,
	evaluateProducerHeadless,
	isCachedProducerEvaluationFresh,
} from './export-headless-runner';

const MAX_EXPORT_VALUE_CACHE_ENTRIES = 512;

/**
 * Bounded 512-entry LRU cache of evaluated `ProducerCodeblock` values (`Exports and Imports.md` §2.3),
 * coalescing concurrent in-flight evaluations, deduplicating visual vs. headless Pass-2 runs, and
 * re-keying `AnyUncertainDrop` provenance on `vault.on('rename')` in $O(1)$ without recomputation.
 */
export class ExportValueCache {
	private readonly evaluated = new BoundedLruMap<ProducerId, CachedProducerEvaluation>(
		MAX_EXPORT_VALUE_CACHE_ENTRIES,
	);
	private readonly inFlight = new Map<ProducerId, Promise<CachedProducerEvaluation>>();
	private nextEvaluationRev = 1;
	private graphEpoch = 0;
	private disposed = false;

	public constructor(
		private readonly plugin: RhizomePlugin,
		private readonly exportGraph: ExportGraph,
	) {}

	public get size(): number {
		return this.evaluated.size;
	}

	public clear(): void {
		this.graphEpoch++;
		this.evaluated.clear();
		this.inFlight.clear();
	}

	public dispose(): void {
		this.disposed = true;
		this.clear();
	}

	private evictProducers(ids: Iterable<ProducerId>): void {
		this.graphEpoch++;
		for (const id of ids) {
			this.evaluated.delete(id);
			this.inFlight.delete(id);
		}
	}

	public applyGraphDelta(delta: ExportGraphMutationDelta): void {
		if (!delta.changed) return;
		this.evictProducers(delta.evictedProducerIds);
		this.evictProducers(delta.dirtiedProducerIds);
	}

	/** Invalidates evaluated producers whose underlying query/host/content state became stale. */
	public invalidateStaleEvaluatedProducers(): ReadonlySet<string> {
		const staleSeeds: ProducerId[] = [];
		for (const [id, entry] of this.evaluated.entries()) {
			const node = this.exportGraph.getProducerById(id);
			if (!node || !isCachedProducerEvaluationFresh(this.plugin, entry, node)) {
				staleSeeds.push(id);
			}
		}
		if (staleSeeds.length === 0) return new Set<string>();
		const expanded = this.exportGraph.expandDownstreamFromProducers(staleSeeds);
		this.evictProducers(staleSeeds);
		this.evictProducers(expanded.dirtiedProducerIds);
		return expanded.affectedCanonicalPaths;
	}

	/** Invalidates cached producers whose consulted `TaskBlockIndex` IDs intersect `affectedIds`. */
	public invalidateByTaskIds(affectedIds: ReadonlySet<string>): ReadonlySet<string> {
		if (affectedIds.size === 0 || this.evaluated.size === 0) return new Set<string>();
		const curDigest = this.plugin.taskBlockIndex?.digest() ?? '';
		const staleSeeds: ProducerId[] = [];
		for (const [id, entry] of this.evaluated.entries()) {
			const hitConsulted = entry.consultedTaskIds.some((tid) => affectedIds.has(tid));
			const hitQueryDigest =
				entry.hasAnyQueries && entry.observedTaskBlockDigest !== curDigest;
			if (hitConsulted || hitQueryDigest) staleSeeds.push(id);
		}
		if (staleSeeds.length === 0) return new Set<string>();
		const expanded = this.exportGraph.expandDownstreamFromProducers(staleSeeds);
		this.evictProducers(staleSeeds);
		this.evictProducers(expanded.dirtiedProducerIds);
		return expanded.affectedCanonicalPaths;
	}

	/** Re-keys cached producer entries across `vault.on('rename')` (`oldPath -> newPath`) in `O(k)`. */
	public renameNote(
		oldPath: string,
		newPath: string,
		movedProducers: ReadonlyArray<{ readonly oldId: ProducerId; readonly newId: ProducerId }>,
		overwrittenEvictedIds: readonly ProducerId[],
	): void {
		this.evictProducers(overwrittenEvictedIds);
		const movedNewIds = new Set<ProducerId>();
		const staleMovedNewIds: ProducerId[] = [];
		for (const { oldId, newId } of movedProducers) {
			const prev = this.evaluated.get(oldId);
			this.evaluated.delete(oldId);
			this.inFlight.delete(oldId);
			if (!prev) continue;
			if (
				prev.referencesHost ||
				prev.usesTreeOrder ||
				prev.referencesLocations ||
				prev.referencesTopology
			) {
				staleMovedNewIds.push(newId);
				continue;
			}
			movedNewIds.add(newId);
			const rekeyedValues = new Map<string, unknown>();
			for (const [canonicalPath, val] of prev.values) {
				rekeyedValues.set(canonicalPath, rekeyExportedValueNotePath(val, oldPath, newPath));
			}
			this.evaluated.set(
				newId,
				Object.freeze({
					...prev,
					producerId: newId,
					notePath: newPath,
					values: rekeyedValues,
					evaluationRevision: ++this.nextEvaluationRev,
				}),
			);
		}
		for (const [id, entry] of [...this.evaluated.entries()]) {
			if (movedNewIds.has(id)) continue;
			let anyChanged = false;
			const nextValues = new Map<string, unknown>();
			for (const [canonicalPath, val] of entry.values) {
				const rekeyedVal = rekeyExportedValueNotePath(val, oldPath, newPath);
				if (rekeyedVal !== val) anyChanged = true;
				nextValues.set(canonicalPath, rekeyedVal);
			}
			if (anyChanged) {
				this.evaluated.set(
					id,
					Object.freeze({
						...entry,
						values: nextValues,
						evaluationRevision: ++this.nextEvaluationRev,
					}),
				);
			}
		}
		if (staleMovedNewIds.length > 0) {
			const expanded = this.exportGraph.expandDownstreamFromProducers(staleMovedNewIds);
			this.evictProducers(expanded.dirtiedProducerIds);
		}
		if (overwrittenEvictedIds.length > 0 || staleMovedNewIds.length > 0) {
			this.invalidateStaleEvaluatedProducers();
		}
	}

	/** Records exported values produced by an already-mounted visual `rhizome` codeblock. */
	public ingestVisualProducerResult(
		notePath: string,
		source: string,
		fenceStartLineOneBased: number | null | undefined,
		parsed: ParsedRhizomeTemplate,
		result: TemplateRenderResult,
	): ProducerCodeblockNode | null {
		if (this.disposed || notePath.length === 0) return null;
		const sourceHash = hashExportCodeblockSource(source);
		const node = this.exportGraph.findProducerForCodeblock(
			notePath,
			sourceHash,
			fenceStartLineOneBased,
		);
		if (!node || this.exportGraph.isProducerCyclic(node.id)) return null;

		const existing = this.evaluated.get(node.id);
		if (existing && isCachedProducerEvaluationFresh(this.plugin, existing, node)) {
			const nextCount = result.exportedValues ? Object.keys(result.exportedValues).length : 0;
			const same =
				existing.values.size === nextCount &&
				(!result.exportedValues ||
					[...existing.values.entries()].every(
						([k, v]) => result.exportedValues![k] === v,
					));
			if (same) return node;
		}

		const record = buildProducerEvaluationRecord({
			plugin: this.plugin,
			node,
			parsed,
			result,
			evaluationRevision: ++this.nextEvaluationRev,
		});
		this.evaluated.set(node.id, record);
		return node;
	}

	/**
	 * Ensures all healthy upstream `ProducerCodeblock`s required by `importSegmentsList` are
	 * evaluated in topological upstream-first order. Returns `true` if at least one producer was
	 * newly evaluated during this call.
	 */
	public async ensureForImportSegments(
		importSegmentsList: ReadonlyArray<readonly string[]>,
		referenceTimeMs: number = Date.now(),
		excludeProducerId?: ProducerId,
	): Promise<boolean> {
		if (this.disposed || importSegmentsList.length === 0) return false;
		const ordered = this.exportGraph.resolveUpstreamProducersTopological(
			importSegmentsList,
			excludeProducerId,
		);
		const batchEpoch = this.graphEpoch;
		let evaluatedAny = false;
		for (const node of ordered) {
			if (this.disposed || this.graphEpoch !== batchEpoch) break;
			const didEval = await this.ensureSingleProducerEvaluated(node, referenceTimeMs);
			if (didEval) evaluatedAny = true;
		}
		return evaluatedAny;
	}

	private async ensureSingleProducerEvaluated(
		node: ProducerCodeblockNode,
		referenceTimeMs: number,
	): Promise<boolean> {
		const cached = this.evaluated.get(node.id);
		if (cached && isCachedProducerEvaluationFresh(this.plugin, cached, node)) {
			return false;
		}
		const existingFlight = this.inFlight.get(node.id);
		if (existingFlight) {
			await existingFlight;
			return true;
		}

		const startEpoch = this.graphEpoch;
		const upstreamSnapshot = this.buildTemplateImportSnapshot();
		const promise = evaluateProducerHeadless({
			plugin: this.plugin,
			node,
			upstreamImportSnapshot: upstreamSnapshot,
			referenceTimeMs,
			evaluationRevision: ++this.nextEvaluationRev,
		});
		this.inFlight.set(node.id, promise);
		try {
			const record = await promise;
			const latestNode = this.exportGraph.getProducerById(node.id);
			if (
				!this.disposed &&
				this.graphEpoch === startEpoch &&
				this.inFlight.get(node.id) === promise &&
				latestNode &&
				latestNode.sourceHash === node.sourceHash
			) {
				this.evaluated.set(node.id, record);
			}
			return true;
		} finally {
			if (this.inFlight.get(node.id) === promise) {
				this.inFlight.delete(node.id);
			}
		}
	}

	/** Builds a synchronous `TemplateImportSnapshot` from cached healthy values and active conflicts. */
	public buildTemplateImportSnapshot(): TemplateImportSnapshot {
		const leaves = new Map<
			string,
			{ readonly segments: readonly string[]; readonly value: unknown }
		>();
		for (const [canonicalPath, owner] of this.exportGraph.getAllHealthyOwners()) {
			const cached = this.evaluated.get(owner.producerId);
			if (!cached) continue;
			if (cached.values.has(canonicalPath)) {
				leaves.set(canonicalPath, {
					segments: owner.segments,
					value: cached.values.get(canonicalPath),
				});
			}
		}
		const conflicts: ReadonlyMap<string, ImportPathConflictInfo> =
			this.exportGraph.getAllConflicts();
		return Object.freeze({ leaves, conflicts });
	}

	/** Builds a `QueryImportsMap` for `@core/search` `compileQuery` / `explainQuery`. */
	public buildQueryImportsMap(): QueryImportsMap {
		const map = new Map<string, QueryImportBinding>();
		for (const [canonicalPath, conflict] of this.exportGraph.getAllConflicts()) {
			map.set(
				canonicalPath,
				Object.freeze({ status: 'conflict', kind: conflict.kind, issue: conflict.issue }),
			);
		}
		for (const [canonicalPath, owner] of this.exportGraph.getAllHealthyOwners()) {
			if (map.has(canonicalPath)) continue;
			const cached = this.evaluated.get(owner.producerId);
			if (!cached || !cached.values.has(canonicalPath)) continue;
			map.set(
				canonicalPath,
				Object.freeze({
					status: 'value',
					value: cached.values.get(canonicalPath),
					ownerPath: owner.notePath,
					ownerLine: owner.line,
				}),
			);
		}
		return map;
	}

	/** Computes a selective 64-bit signature over conflicts and upstream producers for `importSegmentsList`. */
	public computeConsumerImportSignature(
		importSegmentsList: ReadonlyArray<readonly string[]>,
	): string {
		return computeExportImportSignature(
			this.plugin,
			this.exportGraph,
			this.evaluated,
			importSegmentsList,
		);
	}
}
