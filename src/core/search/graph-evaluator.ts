import type { CompiledClassifierSelector } from '../scanner/classifier-selector';
import { resolveClassifierLinkedPaths } from './epistemic-4vl';
import {
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	resolveThisReference,
	type ResolvedHostScalar,
} from './host-reference';
import type { ProseHierarchyStats } from '../scanner/prose-hierarchy';
import type {
	BacklinkRef,
	GraphDirection,
	GraphScopeName,
	MentionRef,
	NormalizedDocument,
	ObsidianPropertyType,
} from './types';

export interface DirectedAdjacency {
	readonly forward: ReadonlyArray<readonly number[]>;
	readonly reverse: ReadonlyArray<readonly number[]>;
}

export type BacklinkSourcePathsResolver =
	| ReadonlyMap<string, readonly string[]>
	| ((targetPath: string) => readonly string[] | undefined);

export interface MentionAdjacencyResolvers {
	/** Returns target paths mentioned unlinked inside `sourcePath`. */
	readonly outgoingTargetsFromSource?: ((sourcePath: string) => readonly string[]) | undefined;
	/** Returns source paths mentioning `targetDoc` unlinked. */
	readonly incomingSourcesForTarget?:
		((targetDoc: NormalizedDocument) => readonly string[]) | undefined;
}

/**
 * Pass-scoped directed graph index built over normalized vault documents.
 * Lazily constructs and memoizes whole-note `links`, `embeds`, `backlinks`, and
 * per-property `NormalizedLink.property` adjacency lists on demand.
 */
export class VaultGraphSnapshot {
	public readonly docsByIndex: readonly NormalizedDocument[];
	public readonly docIndexByPath: ReadonlyMap<string, number>;
	private readonly backlinkResolver: BacklinkSourcePathsResolver | undefined;
	private readonly mentionResolvers: MentionAdjacencyResolvers | undefined;
	private linksAdj: DirectedAdjacency | undefined;
	private embedsAdj: DirectedAdjacency | undefined;
	private backlinksAdj: DirectedAdjacency | undefined;
	private mentionsAdj: DirectedAdjacency | undefined;
	private readonly propertyAdjCache = new Map<string, DirectedAdjacency>();

	public constructor(
		docs: readonly NormalizedDocument[],
		backlinkResolver?: BacklinkSourcePathsResolver,
		mentionResolvers?: MentionAdjacencyResolvers,
	) {
		this.docsByIndex = docs;
		this.backlinkResolver = backlinkResolver;
		this.mentionResolvers = mentionResolvers;
		const indexByPath = new Map<string, number>();
		for (let i = 0; i < docs.length; i++) {
			indexByPath.set(docs[i]!.file.path, i);
		}
		this.docIndexByPath = indexByPath;
	}

	private getOrBuildLinksAdj(): DirectedAdjacency {
		if (this.linksAdj !== undefined) {
			return this.linksAdj;
		}
		const docs = this.docsByIndex;
		const vCount = docs.length;
		const fwdSets = Array.from({ length: vCount }, () => new Set<number>());
		const revSets = Array.from({ length: vCount }, () => new Set<number>());

		for (let u = 0; u < vCount; u++) {
			const links = docs[u]!.links;
			for (let i = 0; i < links.length; i++) {
				const resolved = links[i]!.path;
				if (resolved === null) continue;
				const v = this.docIndexByPath.get(resolved);
				if (v !== undefined) {
					fwdSets[u]!.add(v);
					revSets[v]!.add(u);
				}
			}
		}

		this.linksAdj = {
			forward: fwdSets.map((s) => Array.from(s)),
			reverse: revSets.map((s) => Array.from(s)),
		};
		return this.linksAdj;
	}

	private getOrBuildEmbedsAdj(): DirectedAdjacency {
		if (this.embedsAdj !== undefined) {
			return this.embedsAdj;
		}
		const docs = this.docsByIndex;
		const vCount = docs.length;
		const fwdSets = Array.from({ length: vCount }, () => new Set<number>());
		const revSets = Array.from({ length: vCount }, () => new Set<number>());

		for (let u = 0; u < vCount; u++) {
			const embeds = docs[u]!.embeds;
			for (let i = 0; i < embeds.length; i++) {
				const resolved = embeds[i]!.path;
				if (resolved === null) continue;
				const v = this.docIndexByPath.get(resolved);
				if (v !== undefined) {
					fwdSets[u]!.add(v);
					revSets[v]!.add(u);
				}
			}
		}

		this.embedsAdj = {
			forward: fwdSets.map((s) => Array.from(s)),
			reverse: revSets.map((s) => Array.from(s)),
		};
		return this.embedsAdj;
	}

	private getOrBuildBacklinksAdj(): DirectedAdjacency {
		if (this.backlinksAdj !== undefined) {
			return this.backlinksAdj;
		}
		const docs = this.docsByIndex;
		const vCount = docs.length;
		const fwdSets = Array.from({ length: vCount }, () => new Set<number>());
		const revSets = Array.from({ length: vCount }, () => new Set<number>());
		const resolver = this.backlinkResolver;

		for (let u = 0; u < vCount; u++) {
			const doc = docs[u]!;
			const explicitPaths =
				typeof resolver === 'function'
					? resolver(doc.file.path)
					: resolver?.get(doc.file.path);
			if (explicitPaths !== undefined) {
				for (let i = 0; i < explicitPaths.length; i++) {
					const v = this.docIndexByPath.get(explicitPaths[i]!);
					if (v !== undefined) {
						fwdSets[u]!.add(v);
						revSets[v]!.add(u);
					}
				}
			} else if (doc.backlinks !== undefined) {
				for (let i = 0; i < doc.backlinks.length; i++) {
					const v = this.docIndexByPath.get(doc.backlinks[i]!.path);
					if (v !== undefined) {
						fwdSets[u]!.add(v);
						revSets[v]!.add(u);
					}
				}
			} else {
				const linksRev = this.getOrBuildLinksAdj().reverse[u]!;
				for (let i = 0; i < linksRev.length; i++) {
					const v = linksRev[i]!;
					fwdSets[u]!.add(v);
					revSets[v]!.add(u);
				}
				const embedsRev = this.getOrBuildEmbedsAdj().reverse[u]!;
				for (let i = 0; i < embedsRev.length; i++) {
					const v = embedsRev[i]!;
					fwdSets[u]!.add(v);
					revSets[v]!.add(u);
				}
			}
		}

		this.backlinksAdj = {
			forward: fwdSets.map((s) => Array.from(s)),
			reverse: revSets.map((s) => Array.from(s)),
		};
		return this.backlinksAdj;
	}

	private getOrBuildMentionsAdj(): DirectedAdjacency {
		if (this.mentionsAdj !== undefined) {
			return this.mentionsAdj;
		}
		const docs = this.docsByIndex;
		const vCount = docs.length;
		const fwdSets = Array.from({ length: vCount }, () => new Set<number>());
		const revSets = Array.from({ length: vCount }, () => new Set<number>());
		const outFn = this.mentionResolvers?.outgoingTargetsFromSource;
		const inFn = this.mentionResolvers?.incomingSourcesForTarget;

		if (outFn !== undefined) {
			for (let u = 0; u < vCount; u++) {
				const targets = outFn(docs[u]!.file.path);
				for (let i = 0; i < targets.length; i++) {
					const v = this.docIndexByPath.get(targets[i]!);
					if (v !== undefined && v !== u) {
						// Mirror `backlinks` edge orientation: `fwdSets[target]` holds source notes `u`
						// in `target.mentions` so `mentions -> this` finds targets mentioned inside `this`,
						// and `mentions <- this` finds source notes mentioning `this`!
						fwdSets[v]!.add(u);
						revSets[u]!.add(v);
					}
				}
			}
		} else {
			for (let u = 0; u < vCount; u++) {
				const targetDoc = docs[u]!;
				const sources = inFn
					? inFn(targetDoc)
					: (targetDoc.mentions ?? []).map((m) => m.path);
				for (let i = 0; i < sources.length; i++) {
					const v = this.docIndexByPath.get(sources[i]!);
					if (v !== undefined && v !== u) {
						fwdSets[u]!.add(v);
						revSets[v]!.add(u);
					}
				}
			}
		}

		this.mentionsAdj = {
			forward: fwdSets.map((s) => Array.from(s)),
			reverse: revSets.map((s) => Array.from(s)),
		};
		return this.mentionsAdj;
	}

	public getScopeAdjacency(scope: GraphScopeName, direction: GraphDirection): DirectedAdjacency {
		const base =
			scope === 'links'
				? this.getOrBuildLinksAdj()
				: scope === 'embeds'
					? this.getOrBuildEmbedsAdj()
					: scope === 'mentions'
						? this.getOrBuildMentionsAdj()
						: this.getOrBuildBacklinksAdj();
		return direction === 'outgoing' ? base : { forward: base.reverse, reverse: base.forward };
	}

	public getPropertyAdjacency(lowerKey: string, direction: GraphDirection): DirectedAdjacency {
		let base = this.propertyAdjCache.get(lowerKey);
		if (base === undefined) {
			const vCount = this.docsByIndex.length;
			const fwdSets = Array.from({ length: vCount }, () => new Set<number>());
			const revSets = Array.from({ length: vCount }, () => new Set<number>());
			for (let u = 0; u < vCount; u++) {
				const links = this.docsByIndex[u]!.links;
				for (let i = 0; i < links.length; i++) {
					const link = links[i]!;
					if (
						link.property !== null &&
						link.path !== null &&
						link.property.toLowerCase() === lowerKey
					) {
						const v = this.docIndexByPath.get(link.path);
						if (v !== undefined) {
							fwdSets[u]!.add(v);
							revSets[v]!.add(u);
						}
					}
				}
			}
			base = {
				forward: fwdSets.map((s) => Array.from(s)),
				reverse: revSets.map((s) => Array.from(s)),
			};
			this.propertyAdjCache.set(lowerKey, base);
		}
		return direction === 'outgoing' ? base : { forward: base.reverse, reverse: base.forward };
	}

	/**
	 * Builds and caches directed adjacency for a `.(<Classifier>)` property link selector.
	 */
	getClassifierPropertyAdjacency(
		selector: CompiledClassifierSelector,
		direction: GraphDirection,
	): DirectedAdjacency {
		const cacheKey = `\0cls:${selector.normalizedSource}`;
		let base = this.propertyAdjCache.get(cacheKey);
		if (!base) {
			const vCount = this.docsByIndex.length;
			const fwdSets: Array<Set<number>> = Array.from({ length: vCount }, () => new Set());
			const revSets: Array<Set<number>> = Array.from({ length: vCount }, () => new Set());

			for (let u = 0; u < vCount; u++) {
				const doc = this.docsByIndex[u]!;
				const linkedPaths = resolveClassifierLinkedPaths(
					doc.propertyOccurrences,
					selector,
					doc.links,
					doc.file.path,
				);
				for (let i = 0; i < linkedPaths.length; i++) {
					const v = this.docIndexByPath.get(linkedPaths[i]!);
					if (v !== undefined && v !== u) {
						fwdSets[u]!.add(v);
						revSets[v]!.add(u);
					}
				}
			}

			base = {
				forward: fwdSets.map((s) => Array.from(s)),
				reverse: revSets.map((s) => Array.from(s)),
			};
			this.propertyAdjCache.set(cacheKey, base);
		}
		return direction === 'outgoing' ? base : { forward: base.reverse, reverse: base.forward };
	}
}

export { computeReachablePaths } from './graph-reachability';

/**
 * Projects and flattens scalar values across all documents matched by `@query.<name>`
 * for `@query.<name>.<segments>`, applying existential `OR` semantics.
 */
export function resolveQueryScalarValues(
	matchedDocs: readonly NormalizedDocument[] | undefined,
	segments: readonly string[],
	getBacklinksForDoc?: (doc: NormalizedDocument) => readonly BacklinkRef[],
	getTreeOrderRank?: (path: string) => number | null,
	getProseStats?: (path: string) => ProseHierarchyStats,
	getMentionsForDoc?: (doc: NormalizedDocument) => readonly MentionRef[],
): ResolvedHostScalar[] {
	if (!matchedDocs || matchedDocs.length === 0 || segments.length === 0) return [];
	const needsBacklinks =
		segments[0]?.toLowerCase() === 'backlinks' && getBacklinksForDoc !== undefined;
	const out: ResolvedHostScalar[] = [];
	for (let i = 0; i < matchedDocs.length; i++) {
		const doc = matchedDocs[i]!;
		const effectiveDoc =
			needsBacklinks && doc.backlinks === undefined
				? { ...doc, backlinks: getBacklinksForDoc(doc) }
				: doc;
		const res = resolveThisReference(
			effectiveDoc,
			segments,
			getTreeOrderRank,
			getProseStats,
			getMentionsForDoc,
		);
		if (res.resolved) {
			for (let j = 0; j < res.values.length; j++) {
				out.push(res.values[j]!);
			}
		}
	}
	return out;
}

/**
 * Coerces flattened scalar values from `@query.<name>.<segments>` for a typed property filter.
 */
export function coerceQueryScalarsForProperty(
	scalars: readonly ResolvedHostScalar[],
	propType: ObsidianPropertyType,
	timeZone: string,
	referenceTimeMs: number,
	unassigned = false,
) {
	if (unassigned) {
		return scalars.map((val) => coerceHostScalarForUnassignedProperty(val, timeZone));
	}
	return scalars
		.map((val) => coerceHostScalarForProperty(val, propType, timeZone, referenceTimeMs))
		.filter((c): c is Exclude<typeof c, { readonly ok: false }> => c.ok);
}

/**
 * Pass- and wave-scoped evaluation state shared across candidate documents during
 * graph traversal and `@query.<name>` resolution.
 */
export interface GraphEvaluationContext {
	readonly graph: VaultGraphSnapshot;
	readonly priorQueryDocs?: ReadonlyMap<string, readonly NormalizedDocument[]> | undefined;
	readonly getBacklinksForDoc?: ((doc: NormalizedDocument) => readonly BacklinkRef[]) | undefined;
	readonly getMentionsForDoc?: ((doc: NormalizedDocument) => readonly MentionRef[]) | undefined;
	readonly graphNodeCache: WeakMap<object, ReadonlySet<string>>;
	readonly queryScalarCache: WeakMap<object, unknown>;
}

/**
 * Creates a fresh `GraphEvaluationContext` with memoization caches for a single evaluation wave.
 */
export function createGraphEvaluationContext(
	graph: VaultGraphSnapshot,
	priorQueryDocs?: ReadonlyMap<string, readonly NormalizedDocument[]>,
	getBacklinksForDoc?: (doc: NormalizedDocument) => readonly BacklinkRef[],
	getMentionsForDoc?: (doc: NormalizedDocument) => readonly MentionRef[],
): GraphEvaluationContext {
	return {
		graph,
		priorQueryDocs,
		getBacklinksForDoc,
		getMentionsForDoc,
		graphNodeCache: new WeakMap(),
		queryScalarCache: new WeakMap(),
	};
}
