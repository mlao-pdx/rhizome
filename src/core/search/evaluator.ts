import { getObjectCollectionItems } from './collection-schema';
import {
	and4VL,
	fromBoolean2VL,
	matchesWhereBoundary,
	not4VL,
	or4VL,
	type Truth4VL,
} from './epistemic-4vl';
import { evalBareOrEpistemicSubject4VL } from './evaluator-subject';
import { evalThresholdCompareNode4VL } from './evaluator-threshold';
import {
	getExecutionPlan,
	type CompiledGraphTarget,
	type CompiledSearchNode,
	type ExecutionPlan,
} from './execution-plan';
import {
	computeReachablePaths,
	createGraphEvaluationContext,
	VaultGraphSnapshot,
	type GraphEvaluationContext,
} from './graph-evaluator';
import type { ProseIndex } from './prose-index';
import {
	buildVaultFrontmatterEvalOverlay,
	collectQueryTargetCoercionDiagnostics,
} from './query-coercion-diagnostics';
import { evalGeneralCompare4VL, evalGeneralNullCheck2VL } from './scalar-expr-eval';
import { CalendarShiftMemo } from './temporal-shift';
import type {
	BorderlineUncertainNoteEntry,
	DocumentDiagnostic,
	DocumentEvaluationContext,
	HopBounds,
	NormalizedDocument,
	PreparedQuery,
	VaultEvaluationReport,
} from './types';

function resolveGraphCtx(ctx?: DocumentEvaluationContext): GraphEvaluationContext | undefined {
	return ctx?.graphContext as GraphEvaluationContext | undefined;
}

function hierarchicalTagMatches(docTag: string, lowerTarget: string): boolean {
	const d = docTag.toLowerCase();
	return (
		d === lowerTarget ||
		(d.length > lowerTarget.length &&
			d.startsWith(lowerTarget) &&
			d.charCodeAt(lowerTarget.length) === 47)
	);
}

function evaluateGraphMatchedSet(
	cacheNode: object,
	adjacencyResolver: (
		graph: VaultGraphSnapshot,
	) => ReturnType<VaultGraphSnapshot['getScopeAdjacency']>,
	hops: HopBounds,
	target: CompiledGraphTarget,
	graphCtx: GraphEvaluationContext,
	plan: ExecutionPlan,
	memo?: CalendarShiftMemo,
): ReadonlySet<string> {
	const cached = graphCtx.graphNodeCache.get(cacheNode);
	if (cached !== undefined) return cached;

	const { graph } = graphCtx;
	const targetIndices: number[] = [];

	if (target.kind === 'this_ref') {
		if (target.hostPath !== null) {
			const idx = graph.docIndexByPath.get(target.hostPath);
			if (idx !== undefined) targetIndices.push(idx);
		}
	} else if (target.kind === 'query_ref') {
		for (const qDoc of graphCtx.priorQueryDocs?.get(target.queryName) ?? []) {
			const idx = graph.docIndexByPath.get(qDoc.file.path);
			if (idx !== undefined) targetIndices.push(idx);
		}
	} else {
		for (let i = 0; i < graph.docsByIndex.length; i++) {
			const cand = graph.docsByIndex[i]!;
			const candCtx: DocumentEvaluationContext = {
				backlinks: () =>
					graphCtx.getBacklinksForDoc
						? graphCtx.getBacklinksForDoc(cand)
						: (cand.backlinks ?? []),
				graphContext: graphCtx,
			};
			if (matchesWhereBoundary(evalNode4VL(cand, target.root, plan, candCtx, null, memo))) {
				targetIndices.push(i);
			}
		}
	}

	const matched = computeReachablePaths(graph, adjacencyResolver(graph), hops, targetIndices);
	graphCtx.graphNodeCache.set(cacheNode, matched);
	return matched;
}

function evalNode4VL(
	doc: NormalizedDocument,
	node: CompiledSearchNode,
	plan: ExecutionPlan,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo?: CalendarShiftMemo,
	strictUncertainTie = false,
): Truth4VL {
	switch (node.type) {
		case 'MATCH_ALL':
			return 'TRUE';
		case 'NOT':
			return not4VL(
				evalNode4VL(doc, node.child, plan, ctx, activeItem, memo, !strictUncertainTie),
			);
		case 'LOGICAL': {
			if (node.operator === 'AND') {
				let acc: Truth4VL = 'TRUE';
				for (let i = 0; i < node.children.length; i++) {
					acc = and4VL(
						acc,
						evalNode4VL(
							doc,
							node.children[i]!,
							plan,
							ctx,
							activeItem,
							memo,
							strictUncertainTie,
						),
					);
					if (acc === 'FALSE') return 'FALSE';
				}
				return acc;
			}
			let acc: Truth4VL = 'FALSE';
			for (let i = 0; i < node.children.length; i++) {
				acc = or4VL(
					acc,
					evalNode4VL(
						doc,
						node.children[i]!,
						plan,
						ctx,
						activeItem,
						memo,
						strictUncertainTie,
					),
				);
				if (acc === 'TRUE') return 'TRUE';
			}
			return acc;
		}
		case 'TAG_FILTER': {
			const tagList =
				activeItem !== null && Array.isArray(activeItem.tags)
					? (activeItem.tags as readonly string[])
					: doc.tags;
			return fromBoolean2VL(tagList.some((t) => hierarchicalTagMatches(t, node.tag)));
		}
		case 'SEARCH_PROSE':
			return fromBoolean2VL(ctx?.proseIndex?.matchesDocument(doc, node.clause) === true);
		case 'COLLECTION_BLOCK': {
			const items = getObjectCollectionItems(doc, node.collection, ctx?.backlinks);
			for (let i = 0; i < items.length; i++) {
				if (evalNode4VL(doc, node.filter, plan, ctx, items[i]!, memo) === 'TRUE') {
					return 'TRUE';
				}
			}
			return 'FALSE';
		}
		case 'SCOPE_GRAPH_FILTER': {
			const graphCtx =
				resolveGraphCtx(ctx) ?? createGraphEvaluationContext(new VaultGraphSnapshot([doc]));
			const set = evaluateGraphMatchedSet(
				node,
				(g) => g.getScopeAdjacency(node.scope, node.direction),
				node.hops,
				node.target,
				graphCtx,
				plan,
				memo,
			);
			return fromBoolean2VL(set.has(doc.file.path));
		}
		case 'PROPERTY_GRAPH_FILTER': {
			const graphCtx =
				resolveGraphCtx(ctx) ?? createGraphEvaluationContext(new VaultGraphSnapshot([doc]));
			const sel = node.selector;
			const set = evaluateGraphMatchedSet(
				node,
				(g) =>
					sel.kind === 'key'
						? g.getPropertyAdjacency(sel.key, node.direction)
						: g.getClassifierPropertyAdjacency(sel.compiled, node.direction),
				node.hops,
				node.target,
				graphCtx,
				plan,
				memo,
			);
			return fromBoolean2VL(set.has(doc.file.path));
		}
		case 'THRESHOLD_COMPARE':
			return evalThresholdCompareNode4VL(
				doc,
				node,
				plan,
				ctx,
				activeItem,
				memo,
				(d, n, p, c, a, m) => evalNode4VL(d, n, p, c, a, m),
			);
		case 'PREDICATE': {
			if (node.kind === 'bare') {
				return evalBareOrEpistemicSubject4VL(
					doc,
					node.subject,
					{ kind: 'bare' },
					ctx,
					activeItem,
					strictUncertainTie,
				);
			}
			if (node.kind === 'epistemic') {
				return evalBareOrEpistemicSubject4VL(
					doc,
					node.subject,
					{ kind: 'epistemic', state: node.state, negated: node.negated },
					ctx,
					activeItem,
				);
			}
			if (node.kind === 'null_expr') {
				return evalGeneralNullCheck2VL(node.expr, node.negated, doc, ctx, activeItem, memo);
			}
			return evalGeneralCompare4VL(
				node.lhs,
				node.operator,
				node.rhs,
				node.compiledRegex,
				node.fastKind,
				doc,
				ctx,
				activeItem,
				plan.resolvedConfig.timeZone,
				plan.referenceTimeMs,
				strictUncertainTie,
				memo,
			);
		}
	}
}

export function evaluateDoc(
	doc: NormalizedDocument,
	prepared: PreparedQuery,
	ctx?: DocumentEvaluationContext,
	memo?: CalendarShiftMemo,
): boolean {
	const plan = getExecutionPlan(prepared);
	if (doc.normalizationFingerprint !== plan.expectedFingerprint) {
		throw new Error(`Document "${doc.file.path}" normalizationFingerprint mismatch.`);
	}
	const activeMemo =
		memo !== undefined && memo.timeZone === plan.resolvedConfig.timeZone
			? memo
			: new CalendarShiftMemo(plan.resolvedConfig.timeZone);
	if (plan.usesGraph && ctx?.graphContext === undefined) {
		const docs =
			prepared.hostDoc && prepared.hostDoc.file.path !== doc.file.path
				? [doc, prepared.hostDoc]
				: [doc];
		const graphCtx = createGraphEvaluationContext(new VaultGraphSnapshot(docs));
		const mergedCtx: DocumentEvaluationContext = {
			backlinks: ctx ? ctx.backlinks : () => doc.backlinks ?? [],
			graphContext: graphCtx,
			...(ctx?.proseIndex !== undefined ? { proseIndex: ctx.proseIndex } : {}),
			...(ctx?.recordBorderlineUncertain !== undefined
				? { recordBorderlineUncertain: ctx.recordBorderlineUncertain }
				: {}),
		};
		return matchesWhereBoundary(evalNode4VL(doc, plan.root, plan, mergedCtx, null, activeMemo));
	}
	return matchesWhereBoundary(evalNode4VL(doc, plan.root, plan, ctx, null, activeMemo));
}

export function evaluateVault(
	docs: readonly NormalizedDocument[],
	prepared: PreparedQuery,
	priorQueryDocs?: ReadonlyMap<string, readonly NormalizedDocument[]>,
	proseIndex?: ProseIndex,
): VaultEvaluationReport {
	const plan = getExecutionPlan(prepared);
	const {
		expectedFingerprint,
		queriedKeys,
		referenceTimeMs,
		resolvedConfig,
		root,
		unassignedTargetExpectations,
		usesGraph,
	} = plan;
	const matches: NormalizedDocument[] = [];
	const propertyDiagnostics: DocumentDiagnostic[] = [];
	const borderlineUncertain: BorderlineUncertainNoteEntry[] = [];

	for (const doc of docs) {
		if (doc.normalizationFingerprint !== expectedFingerprint) {
			throw new Error(
				`Document "${doc.file.path}" normalizationFingerprint mismatch: expected ${expectedFingerprint}, got ${doc.normalizationFingerprint}`,
			);
		}
	}

	const overlay = buildVaultFrontmatterEvalOverlay(docs, resolvedConfig);
	const evalDocs = overlay ? docs.map((d) => overlay.get(d) ?? d) : docs;

	const graphCtx = usesGraph
		? createGraphEvaluationContext(new VaultGraphSnapshot(evalDocs), priorQueryDocs)
		: undefined;
	const memo = new CalendarShiftMemo(resolvedConfig.timeZone);

	const matchAllKeys = queriedKeys.has('*');
	let activeEvalDoc: NormalizedDocument = evalDocs[0]!;
	let docBorderline: BorderlineUncertainNoteEntry | null = null;
	const sharedLoopCtx: DocumentEvaluationContext = {
		backlinks: () => activeEvalDoc.backlinks ?? [],
		...(graphCtx !== undefined ? { graphContext: graphCtx } : {}),
		...(proseIndex !== undefined ? { proseIndex } : {}),
		recordBorderlineUncertain: (entry) => {
			if (!docBorderline) docBorderline = entry;
		},
	};
	for (let i = 0; i < docs.length; i++) {
		const doc = docs[i]!;
		const evalDoc = evalDocs[i]!;
		activeEvalDoc = evalDoc;
		docBorderline = null;
		if (matchesWhereBoundary(evalNode4VL(evalDoc, root, plan, sharedLoopCtx, null, memo))) {
			matches.push(doc);
			if (docBorderline) borderlineUncertain.push(docBorderline);
		}
		if (queriedKeys.size > 0 && evalDoc.diagnostics.length > 0) {
			for (const diag of evalDoc.diagnostics) {
				if (matchAllKeys || queriedKeys.has(diag.propertyKey)) {
					propertyDiagnostics.push(diag);
				}
			}
		}
		if (unassignedTargetExpectations.length > 0) {
			propertyDiagnostics.push(
				...collectQueryTargetCoercionDiagnostics(
					evalDoc,
					unassignedTargetExpectations,
					resolvedConfig,
					referenceTimeMs,
					sharedLoopCtx,
				),
			);
		}
	}

	return {
		matches,
		propertyDiagnostics,
		...(borderlineUncertain.length > 0 ? { borderlineUncertain } : {}),
	};
}
