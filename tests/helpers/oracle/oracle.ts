import { compileClassifierSelector } from '@core/scanner/classifier-selector';
import { parseSearchQueryPhrase } from '@core/scanner/prose-stopwords';
import { collectReferencedPropertyKeys } from '@core/search/ast-utils';
import {
	getObjectCollectionItems,
	type ObjectCollectionName,
} from '@core/search/collection-schema';
import {
	and4VL,
	fromBoolean2VL,
	matchesWhereBoundary,
	not4VL,
	or4VL,
	resolveClassifierLinkedPaths,
	type Truth4VL,
} from '@core/search/epistemic-4vl';
import { createGraphEvaluationContext, VaultGraphSnapshot } from '@core/search/graph-evaluator';
import type { ProseIndex } from '@core/search/prose-index';
import type { TaskBlockIndexPort } from '@ports/task-block-index-port';
import {
	buildVaultFrontmatterEvalOverlay,
	collectQueryTargetCoercionDiagnostics,
	extractUnassignedTargetExpectations,
} from '@core/search/query-coercion-diagnostics';
import type { ProseHierarchyStats } from '@core/scanner/prose-hierarchy';
import type {
	DocumentDiagnostic,
	GraphDirection,
	GraphScopeName,
	GraphTargetAST,
	HopBounds,
	MentionRef,
	NormalizedDocument,
	PreparedQuery,
	ResolvedEngineConfig,
	SearchAST,
	VaultEvaluationReport,
} from '@core/search/types';
import { oracleEvalPredicateNode4VL } from './oracle-scalar-expr';

interface OracleGraphState {
	readonly docsByPath: ReadonlyMap<string, NormalizedDocument>;
	readonly allDocs: readonly NormalizedDocument[];
	readonly priorQueryDocs?: ReadonlyMap<string, readonly NormalizedDocument[]> | undefined;
	readonly proseIndex?: ProseIndex | undefined;
	readonly imports?: import('@core/search/import-reference').QueryImportsMap | undefined;
	readonly taskBlockIndex?: TaskBlockIndexPort | undefined;
	readonly onTaskIdConsulted?: ((id: string) => void) | undefined;
	readonly treeOrderRanks?: ReadonlyMap<string, number> | undefined;
	readonly proseStatsByPath?: ReadonlyMap<string, ProseHierarchyStats> | undefined;
	readonly mentionsByTargetPath?: ReadonlyMap<string, readonly MentionRef[]> | undefined;
	readonly outgoingMentionsBySource?: ReadonlyMap<string, readonly string[]> | undefined;
}

function tagMatchesHierarchical(docTag: string, lowerTarget: string): boolean {
	const d = docTag.toLowerCase();
	return d === lowerTarget || d.startsWith(`${lowerTarget}/`);
}

function oracleStepNeighbors(
	doc: NormalizedDocument,
	edgeKind:
		| { readonly kind: 'scope'; readonly scope: GraphScopeName }
		| { readonly kind: 'prop_key'; readonly key: string }
		| { readonly kind: 'prop_cls'; readonly rawClassifier: string },
	direction: GraphDirection,
	state: OracleGraphState,
): NormalizedDocument[] {
	const out = new Map<string, NormalizedDocument>();
	const srcPath = doc.file.path;

	const outgoingPathsOf = (candidate: NormalizedDocument): Set<string> => {
		const paths = new Set<string>();
		if (edgeKind.kind === 'scope') {
			if (edgeKind.scope === 'links') {
				for (const l of candidate.links) {
					if (l.path && l.path !== candidate.file.path && state.docsByPath.has(l.path)) {
						paths.add(l.path);
					}
				}
			} else if (edgeKind.scope === 'embeds') {
				for (const e of candidate.embeds) {
					if (e.path && e.path !== candidate.file.path && state.docsByPath.has(e.path)) {
						paths.add(e.path);
					}
				}
			} else if (edgeKind.scope === 'mentions') {
				const mRefs =
					state.mentionsByTargetPath?.get(candidate.file.path) ??
					candidate.mentions ??
					[];
				for (const m of mRefs) {
					if (m.path !== candidate.file.path && state.docsByPath.has(m.path)) {
						paths.add(m.path);
					}
				}
			} else {
				for (const other of state.allDocs) {
					if (other.file.path === candidate.file.path) continue;
					const hits =
						other.links.some((l) => l.path === candidate.file.path) ||
						other.embeds.some((e) => e.path === candidate.file.path);
					if (hits) paths.add(other.file.path);
				}
			}
		} else if (edgeKind.kind === 'prop_key') {
			for (const l of candidate.links) {
				if (
					l.property?.trim().toLowerCase() === edgeKind.key &&
					l.path &&
					l.path !== candidate.file.path &&
					state.docsByPath.has(l.path)
				) {
					paths.add(l.path);
				}
			}
		} else {
			const sel = compileClassifierSelector(edgeKind.rawClassifier);
			if (sel.ok) {
				const linkedPaths = resolveClassifierLinkedPaths(
					candidate.propertyOccurrences,
					sel.selector,
					candidate.links,
					candidate.file.path,
				);
				for (const p of linkedPaths) {
					if (state.docsByPath.has(p)) paths.add(p);
				}
			}
		}
		return paths;
	};

	if (direction === 'outgoing') {
		for (const p of outgoingPathsOf(doc)) {
			const dst = state.docsByPath.get(p);
			if (dst) out.set(p, dst);
		}
	} else {
		for (const other of state.allDocs) {
			if (other.file.path === srcPath) continue;
			if (outgoingPathsOf(other).has(srcPath)) {
				out.set(other.file.path, other);
			}
		}
	}
	return [...out.values()];
}

function oracleHasSimplePath(
	startDoc: NormalizedDocument,
	edgeKind: Parameters<typeof oracleStepNeighbors>[1],
	direction: GraphDirection,
	hops: HopBounds,
	targetPaths: ReadonlySet<string>,
	state: OracleGraphState,
): boolean {
	if (targetPaths.size === 0) return false;
	if (hops.minHops === 0 && targetPaths.has(startDoc.file.path)) return true;

	const visited = new Set<string>([startDoc.file.path]);
	const dfs = (curr: NormalizedDocument, depth: number): boolean => {
		if (depth >= hops.maxHops) return false;
		const nextDepth = depth + 1;
		for (const next of oracleStepNeighbors(curr, edgeKind, direction, state)) {
			if (visited.has(next.file.path)) continue;
			if (nextDepth >= hops.minHops && targetPaths.has(next.file.path)) return true;
			if (nextDepth < hops.maxHops) {
				visited.add(next.file.path);
				const hit = dfs(next, nextDepth);
				visited.delete(next.file.path);
				if (hit) return true;
			}
		}
		return false;
	};
	return dfs(startDoc, 0);
}

function oracleResolveTargetPaths(
	target: GraphTargetAST,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	state: OracleGraphState,
): Set<string> {
	const paths = new Set<string>();
	if (target.kind === 'this_ref') {
		if (hostDoc && state.docsByPath.has(hostDoc.file.path)) paths.add(hostDoc.file.path);
	} else if (target.kind === 'query_ref') {
		for (const q of state.priorQueryDocs?.get(target.queryName) ?? []) {
			if (state.docsByPath.has(q.file.path)) paths.add(q.file.path);
		}
	} else {
		for (const cand of state.allDocs) {
			if (
				matchesWhereBoundary(
					oracleEvalAst4VL(
						cand,
						target.ast,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
						state,
						null,
						null,
					),
				)
			) {
				paths.add(cand.file.path);
			}
		}
	}
	return paths;
}

function oracleEvalAst4VL(
	doc: NormalizedDocument,
	ast: SearchAST,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	state: OracleGraphState,
	collectionCtx: ObjectCollectionName | null,
	activeItem: Record<string, unknown> | null,
	activeItemIndex = 0,
): Truth4VL {
	switch (ast.type) {
		case 'MATCH_ALL':
			return 'TRUE';
		case 'NOT':
			return not4VL(
				oracleEvalAst4VL(
					doc,
					ast.child,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					state,
					collectionCtx,
					activeItem,
					activeItemIndex,
				),
			);
		case 'LOGICAL': {
			if (ast.operator === 'AND') {
				let acc: Truth4VL = 'TRUE';
				for (const c of ast.children) {
					acc = and4VL(
						acc,
						oracleEvalAst4VL(
							doc,
							c,
							resolvedConfig,
							referenceTimeMs,
							hostDoc,
							state,
							collectionCtx,
							activeItem,
							activeItemIndex,
						),
					);
				}
				return acc;
			}
			let acc: Truth4VL = 'FALSE';
			for (const c of ast.children) {
				acc = or4VL(
					acc,
					oracleEvalAst4VL(
						doc,
						c,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
						state,
						collectionCtx,
						activeItem,
						activeItemIndex,
					),
				);
			}
			return acc;
		}
		case 'TAG_FILTER': {
			const list =
				activeItem !== null && Array.isArray(activeItem.tags)
					? (activeItem.tags as readonly string[])
					: doc.tags;
			return fromBoolean2VL(list.some((t) => tagMatchesHierarchical(t, ast.tag)));
		}
		case 'SEARCH_PROSE': {
			if (!state.proseIndex) return 'FALSE';
			const phrases = ast.items
				.filter((it): it is Extract<typeof it, { kind: 'phrase' }> => it.kind === 'phrase')
				.map((it) => ({ tokens: parseSearchQueryPhrase(it.value).tokens }));
			const tags = ast.items
				.filter((it): it is Extract<typeof it, { kind: 'tag' }> => it.kind === 'tag')
				.map((it) => it.tag);
			return fromBoolean2VL(
				state.proseIndex.matchesDocument(doc, {
					phrases,
					tags,
					near: ast.near,
					fuzzy: ast.fuzzy,
				}),
			);
		}
		case 'COLLECTION_BLOCK': {
			const items = getObjectCollectionItems(
				doc,
				ast.collection,
				undefined,
				ast.collection === 'mentions'
					? () => state.mentionsByTargetPath?.get(doc.file.path) ?? doc.mentions ?? []
					: undefined,
			);
			for (let idx = 0; idx < items.length; idx++) {
				const item = items[idx]!;
				if (
					oracleEvalAst4VL(
						doc,
						ast.filter,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
						state,
						ast.collection,
						item,
						idx,
					) === 'TRUE'
				) {
					return 'TRUE';
				}
			}
			return 'FALSE';
		}
		case 'THRESHOLD_COMPARE':
			return oracleEvalAst4VL(
				doc,
				ast.condition,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				state,
				collectionCtx,
				activeItem,
				activeItemIndex,
			);
		case 'SCOPE_GRAPH_FILTER': {
			const targets = oracleResolveTargetPaths(
				ast.target,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				state,
			);
			return fromBoolean2VL(
				oracleHasSimplePath(
					doc,
					{ kind: 'scope', scope: ast.scope },
					ast.direction,
					ast.hops,
					targets,
					state,
				),
			);
		}
		case 'PROPERTY_GRAPH_FILTER': {
			const targets = oracleResolveTargetPaths(
				ast.target,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				state,
			);
			const edgeKind =
				ast.selector.kind === 'key'
					? ({ kind: 'prop_key', key: ast.selector.key } as const)
					: ({ kind: 'prop_cls', rawClassifier: ast.selector.rawClassifier } as const);
			return fromBoolean2VL(
				oracleHasSimplePath(doc, edgeKind, ast.direction, ast.hops, targets, state),
			);
		}
		case 'PREDICATE':
			return oracleEvalPredicateNode4VL(
				ast,
				doc,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				state.priorQueryDocs,
				collectionCtx,
				activeItem,
				state.imports,
				{
					taskBlockIndex: state.taskBlockIndex,
					onTaskIdConsulted: state.onTaskIdConsulted,
					activeItemIndex,
					treeOrderRanks: state.treeOrderRanks,
					proseStatsByPath: state.proseStatsByPath,
					mentionsByTargetPath: state.mentionsByTargetPath,
				},
			);
	}
}

export function oracleEvaluateDoc(
	doc: NormalizedDocument,
	prepared: PreparedQuery,
	proseIndex?: ProseIndex,
	taskBlockIndex?: TaskBlockIndexPort,
	onTaskIdConsulted?: (id: string) => void,
	treeOrderRanks?: ReadonlyMap<string, number>,
	proseStatsByPath?: ReadonlyMap<string, ProseHierarchyStats>,
	mentionsByTargetPath?: ReadonlyMap<string, readonly MentionRef[]>,
	outgoingMentionsBySource?: ReadonlyMap<string, readonly string[]>,
): boolean {
	if (doc.normalizationFingerprint !== prepared.resolvedConfig.normalizationFingerprint) {
		throw new Error(`Document "${doc.file.path}" normalizationFingerprint mismatch.`);
	}
	const allDocs =
		prepared.hostDoc && prepared.hostDoc.file.path !== doc.file.path
			? [doc, prepared.hostDoc]
			: [doc];
	const docsByPath = new Map<string, NormalizedDocument>();
	for (const d of allDocs) docsByPath.set(d.file.path, d);
	return matchesWhereBoundary(
		oracleEvalAst4VL(
			doc,
			prepared.ast,
			prepared.resolvedConfig,
			prepared.referenceTimeMs,
			prepared.hostDoc,
			{
				docsByPath,
				allDocs,
				proseIndex,
				imports: prepared.imports,
				taskBlockIndex,
				onTaskIdConsulted,
				treeOrderRanks,
				proseStatsByPath,
				mentionsByTargetPath,
				outgoingMentionsBySource,
			},
			null,
			null,
		),
	);
}

export function oracleEvaluateVault(
	docs: readonly NormalizedDocument[],
	prepared: PreparedQuery,
	priorQueryDocs?: ReadonlyMap<string, readonly NormalizedDocument[]>,
	proseIndex?: ProseIndex,
	taskBlockIndex?: TaskBlockIndexPort,
	onTaskIdConsulted?: (id: string) => void,
	treeOrderRanks?: ReadonlyMap<string, number>,
	proseStatsByPath?: ReadonlyMap<string, ProseHierarchyStats>,
	mentionsByTargetPath?: ReadonlyMap<string, readonly MentionRef[]>,
	outgoingMentionsBySource?: ReadonlyMap<string, readonly string[]>,
): VaultEvaluationReport {
	const { ast, resolvedConfig, referenceTimeMs, hostDoc } = prepared;
	const expectedFp = resolvedConfig.normalizationFingerprint;
	const queriedKeys = collectReferencedPropertyKeys(ast);
	const expectations = extractUnassignedTargetExpectations(
		ast,
		resolvedConfig,
		referenceTimeMs,
		hostDoc,
	);
	const matches: NormalizedDocument[] = [];
	const propertyDiagnostics: DocumentDiagnostic[] = [];

	for (const doc of docs) {
		if (doc.normalizationFingerprint !== expectedFp) {
			throw new Error(
				`Document "${doc.file.path}" normalizationFingerprint mismatch: expected ${expectedFp}, got ${doc.normalizationFingerprint}`,
			);
		}
	}

	const overlay = buildVaultFrontmatterEvalOverlay(docs, resolvedConfig);
	const evalDocs = overlay ? docs.map((d) => overlay.get(d) ?? d) : docs;
	const docsByPath = new Map<string, NormalizedDocument>();
	for (const evalDoc of evalDocs) docsByPath.set(evalDoc.file.path, evalDoc);
	const state: OracleGraphState = {
		docsByPath,
		allDocs: evalDocs,
		priorQueryDocs,
		proseIndex,
		imports: prepared.imports,
		taskBlockIndex,
		onTaskIdConsulted,
		treeOrderRanks,
		proseStatsByPath,
		mentionsByTargetPath,
		outgoingMentionsBySource,
	};
	const matchAllKeys = queriedKeys.has('*');
	const diagGraphCtx = expectations.some((e) => e.target.kind === 'query')
		? createGraphEvaluationContext(new VaultGraphSnapshot(evalDocs), priorQueryDocs)
		: undefined;

	for (let i = 0; i < docs.length; i++) {
		const doc = docs[i]!;
		const evalDoc = evalDocs[i]!;
		if (
			matchesWhereBoundary(
				oracleEvalAst4VL(
					evalDoc,
					ast,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					state,
					null,
					null,
				),
			)
		) {
			matches.push(doc);
		}
		if (queriedKeys.size > 0 && evalDoc.diagnostics.length > 0) {
			for (const diag of evalDoc.diagnostics) {
				if (matchAllKeys || queriedKeys.has(diag.propertyKey)) {
					propertyDiagnostics.push(diag);
				}
			}
		}
		if (expectations.length > 0) {
			propertyDiagnostics.push(
				...collectQueryTargetCoercionDiagnostics(
					evalDoc,
					expectations,
					resolvedConfig,
					referenceTimeMs,
					diagGraphCtx
						? { backlinks: () => evalDoc.backlinks ?? [], graphContext: diagGraphCtx }
						: undefined,
				),
			);
		}
	}

	return { matches, propertyDiagnostics };
}
