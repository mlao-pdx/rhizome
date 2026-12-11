import { getObjectCollectionItems } from './collection-schema';
import {
	and4VL,
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRuntimeValueEpistemic,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	fromBoolean2VL,
	matchesWhereBoundary,
	not4VL,
	or4VL,
	reduceOpenWorldEntries4VL,
	type EpistemicStateKeyword,
	type Truth4VL,
} from './epistemic-4vl';
import {
	getExecutionPlan,
	type CompiledGraphTarget,
	type CompiledSearchNode,
	type CompiledSubjectSpec,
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
import {
	evalGeneralCompare4VL,
	evalGeneralNullCheck2VL,
	rawScalarToTypedEntries,
} from './scalar-expr-eval';
import type { TemporalCoercionContext } from './target-coercion';
import { CalendarShiftMemo } from './temporal-shift';
import type {
	DocumentDiagnostic,
	DocumentEvaluationContext,
	HopBounds,
	NormalizedDocument,
	PreparedQuery,
	TypedPropertyValue,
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

function evalBareOrEpistemicSubject4VL(
	doc: NormalizedDocument,
	subject: CompiledSubjectSpec,
	mode:
		| { readonly kind: 'bare' }
		| {
				readonly kind: 'epistemic';
				readonly state: EpistemicStateKeyword;
				readonly negated: boolean;
		  },
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
): Truth4VL {
	if (subject.kind === 'property' || subject.kind === 'classifier') {
		const occs =
			subject.kind === 'property'
				? filterOccurrencesByKey(doc.propertyOccurrences, subject.key)
				: filterOccurrencesBySelector(doc.propertyOccurrences, subject.selector);
		const entries: TypedPropertyValue[] = [];
		for (let i = 0; i < occs.length; i++) {
			const occ = occs[i]!;
			for (let j = 0; j < occ.typedValues.length; j++) {
				const tv = occ.typedValues[j]!;
				if (
					subject.kind === 'classifier' &&
					subject.wildcardKey &&
					tv.kind === 'invalid' &&
					tv.expectedType !== subject.propType
				) {
					continue;
				}
				entries.push(tv);
			}
		}
		if (mode.kind === 'bare') {
			return reduceOpenWorldEntries4VL(entries, (e) =>
				e.kind === 'checkbox' ? e.value === true : true,
			);
		}
		return evalOpenWorldEpistemic(occs.length > 0, entries, mode.state, mode.negated);
	}

	if (subject.kind === 'object_collection') {
		const items = getObjectCollectionItems(doc, subject.collection, ctx?.backlinks);
		if (mode.kind === 'bare') return fromBoolean2VL(items.length > 0);
		return evalClosedWorldCollectionEpistemic(items.length, mode.state, mode.negated);
	}

	if (subject.kind === 'string_collection') {
		const arr = doc[subject.collection];
		if (mode.kind === 'bare') return fromBoolean2VL(arr.length > 0);
		return evalClosedWorldCollectionEpistemic(arr.length, mode.state, mode.negated);
	}

	if (subject.kind === 'file_field') {
		const rawVal = doc.file[subject.field];
		if (mode.kind === 'bare') return fromBoolean2VL(rawVal !== '' && rawVal !== 0);
		return evalRuntimeValueEpistemic(rawVal, true, mode.state, mode.negated);
	}

	if (subject.kind === 'collection_field') {
		const items = getObjectCollectionItems(doc, subject.collection, ctx?.backlinks);
		const nonNullEntries: TypedPropertyValue[] = [];
		for (let i = 0; i < items.length; i++) {
			const v = items[i]![subject.field];
			if (v === null || v === undefined || v === '') continue;
			for (const tv of rawScalarToTypedEntries(
				v,
				subject.propType,
				subject.timeZone,
				subject.referenceTimeMs,
			)) {
				if (tv.kind !== 'null') nonNullEntries.push(tv);
			}
		}
		if (mode.kind === 'bare') {
			return fromBoolean2VL(
				nonNullEntries.some((e) => (e.kind === 'checkbox' ? e.value === true : true)),
			);
		}
		return evalClosedWorldCollectionEpistemic(nonNullEntries.length, mode.state, mode.negated);
	}

	const itemVal = activeItem ? activeItem[subject.field] : undefined;
	if (mode.kind === 'epistemic') {
		if (subject.isArray && Array.isArray(itemVal)) {
			return evalClosedWorldCollectionEpistemic(itemVal.length, mode.state, mode.negated);
		}
		return evalRuntimeValueEpistemic(itemVal, true, mode.state, mode.negated);
	}
	const entries = rawScalarToTypedEntries(
		itemVal,
		subject.propType,
		subject.timeZone,
		subject.referenceTimeMs,
	);
	if (!subject.nullable) {
		return fromBoolean2VL(
			entries.some(
				(e) =>
					e.kind !== 'null' &&
					e.kind !== 'invalid' &&
					(e.kind === 'checkbox' ? e.value === true : true),
			),
		);
	}
	return reduceOpenWorldEntries4VL(entries, (e) =>
		e.kind === 'checkbox' ? e.value === true : true,
	);
}

function evalNode4VL(
	doc: NormalizedDocument,
	node: CompiledSearchNode,
	plan: ExecutionPlan,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo?: CalendarShiftMemo,
): Truth4VL {
	const temporalCtx: TemporalCoercionContext = {
		timeZone: plan.resolvedConfig.timeZone,
		referenceTimeMs: plan.referenceTimeMs,
	};
	switch (node.type) {
		case 'MATCH_ALL':
			return 'TRUE';
		case 'NOT':
			return not4VL(evalNode4VL(doc, node.child, plan, ctx, activeItem, memo));
		case 'LOGICAL': {
			if (node.operator === 'AND') {
				let acc: Truth4VL = 'TRUE';
				for (let i = 0; i < node.children.length; i++) {
					acc = and4VL(
						acc,
						evalNode4VL(doc, node.children[i]!, plan, ctx, activeItem, memo),
					);
					if (acc === 'FALSE') return 'FALSE';
				}
				return acc;
			}
			let acc: Truth4VL = 'FALSE';
			for (let i = 0; i < node.children.length; i++) {
				acc = or4VL(acc, evalNode4VL(doc, node.children[i]!, plan, ctx, activeItem, memo));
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
		case 'PREDICATE': {
			if (node.kind === 'bare') {
				return evalBareOrEpistemicSubject4VL(
					doc,
					node.subject,
					{ kind: 'bare' },
					ctx,
					activeItem,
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
				temporalCtx,
				memo,
			);
		}
	}
}

/**
 * Evaluates a single document against `prepared` and returns `true` iff the 4VL outcome is `'TRUE'`.
 */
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
		};
		return matchesWhereBoundary(evalNode4VL(doc, plan.root, plan, mergedCtx, null, activeMemo));
	}
	return matchesWhereBoundary(evalNode4VL(doc, plan.root, plan, ctx, null, activeMemo));
}

/**
 * Evaluates all documents in `docs` against `prepared`, preserving vault order and
 * aggregating `propertyDiagnostics` for referenced property keys.
 */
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
	for (let i = 0; i < docs.length; i++) {
		const doc = docs[i]!;
		const evalDoc = evalDocs[i]!;
		const ctx: DocumentEvaluationContext | undefined =
			graphCtx !== undefined || proseIndex !== undefined
				? {
						backlinks: () => evalDoc.backlinks ?? [],
						...(graphCtx !== undefined ? { graphContext: graphCtx } : {}),
						...(proseIndex !== undefined ? { proseIndex } : {}),
					}
				: undefined;
		if (matchesWhereBoundary(evalNode4VL(evalDoc, root, plan, ctx, null, memo))) {
			matches.push(doc);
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
					ctx,
				),
			);
		}
	}

	return { matches, propertyDiagnostics };
}
