import { EMPTY_PROSE_HIERARCHY_STATS } from '../scanner/prose-hierarchy';
import { getObjectCollectionItems } from './collection-schema';
import {
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRuntimeValueEpistemic,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	fromBoolean2VL,
	reduceOpenWorldEntries4VL,
	type EpistemicStateKeyword,
	type Truth4VL,
} from './epistemic-4vl';
import { evalBareSubjectUncertainBoolean } from './evaluator-threshold';
import type {
	CompiledGraphTarget,
	CompiledSearchNode,
	CompiledSubjectSpec,
	ExecutionPlan,
} from './execution-plan';
import {
	computeReachablePaths,
	type GraphEvaluationContext,
	type VaultGraphSnapshot,
} from './graph-evaluator';
import { matchesWhereBoundary } from './epistemic-4vl';
import { rawScalarToTypedEntries } from './scalar-expr-eval';
import { evaluateTaskBlocked1Hop } from './task-blocked-eval';
import type { CalendarShiftMemo } from './temporal-shift';
import type {
	DocumentEvaluationContext,
	HopBounds,
	NormalizedDocument,
	TypedPropertyValue,
} from './types';
import { UncertainBoolean } from '../uncertain/uncertain-drops';

export function evaluateGraphMatchedSet(
	cacheNode: object,
	adjacencyResolver: (
		graph: VaultGraphSnapshot,
	) => ReturnType<VaultGraphSnapshot['getScopeAdjacency']>,
	hops: HopBounds,
	target: CompiledGraphTarget,
	graphCtx: GraphEvaluationContext,
	plan: ExecutionPlan,
	memo: CalendarShiftMemo | undefined,
	evalNode: (
		doc: NormalizedDocument,
		node: CompiledSearchNode,
		plan: ExecutionPlan,
		ctx: DocumentEvaluationContext | undefined,
		activeItem: Record<string, unknown> | null,
		memo?: CalendarShiftMemo,
	) => Truth4VL,
	parentCtx?: DocumentEvaluationContext,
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
				...(graphCtx.getMentionsForDoc !== undefined
					? { mentions: () => graphCtx.getMentionsForDoc!(cand) }
					: {}),
				graphContext: graphCtx,
				...(parentCtx?.proseIndex !== undefined
					? { proseIndex: parentCtx.proseIndex }
					: {}),
				...(parentCtx?.taskBlockIndex !== undefined
					? { taskBlockIndex: parentCtx.taskBlockIndex }
					: {}),
				...(parentCtx?.onTaskIdConsulted !== undefined
					? { onTaskIdConsulted: parentCtx.onTaskIdConsulted }
					: {}),
				...(parentCtx?.getTreeOrderRank !== undefined
					? { getTreeOrderRank: parentCtx.getTreeOrderRank }
					: {}),
				...(parentCtx?.getProseStats !== undefined
					? { getProseStats: parentCtx.getProseStats }
					: {}),
			};
			if (matchesWhereBoundary(evalNode(cand, target.root, plan, candCtx, null, memo))) {
				targetIndices.push(i);
			}
		}
	}

	const matched = computeReachablePaths(graph, adjacencyResolver(graph), hops, targetIndices);
	graphCtx.graphNodeCache.set(cacheNode, matched);
	return matched;
}

export function evalBareOrEpistemicSubject4VL(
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
	strictTie = false,
): Truth4VL {
	if (mode.kind === 'bare' && (subject.kind === 'property' || subject.kind === 'classifier')) {
		const res = evalBareSubjectUncertainBoolean(doc, subject);
		if (res !== null) {
			if (res instanceof UncertainBoolean) {
				const baseTruth = res.collapseTo4VL();
				const outerMatched = strictTie ? baseTruth === 'FALSE' : baseTruth === 'TRUE';
				if (outerMatched && res.isBorderline() && ctx?.recordBorderlineUncertain) {
					ctx.recordBorderlineUncertain({
						path: doc.file.path,
						basename: doc.file.basename,
						matchProbability: strictTie ? 1 - res.match : res.match,
					});
				}
				return baseTruth;
			}
			return res;
		}
	}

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
		const items = getObjectCollectionItems(
			doc,
			subject.collection,
			ctx?.backlinks,
			ctx?.mentions,
		);
		if (mode.kind === 'bare') return fromBoolean2VL(items.length > 0);
		return evalClosedWorldCollectionEpistemic(items.length, mode.state, mode.negated);
	}

	if (subject.kind === 'prose_field') {
		const stats = ctx?.getProseStats?.(doc.file.path) ?? EMPTY_PROSE_HIERARCHY_STATS;
		if (subject.field === 'sentenceWords') {
			if (mode.kind === 'bare') return fromBoolean2VL(stats.sentenceWords.length > 0);
			return evalClosedWorldCollectionEpistemic(
				stats.sentenceWords.length,
				mode.state,
				mode.negated,
			);
		}
		const n = stats[subject.field];
		if (mode.kind === 'bare') return fromBoolean2VL(n !== 0);
		return evalRuntimeValueEpistemic(n, true, mode.state, mode.negated);
	}

	if (subject.kind === 'string_collection') {
		const arr = doc[subject.collection];
		if (mode.kind === 'bare') return fromBoolean2VL(arr.length > 0);
		return evalClosedWorldCollectionEpistemic(arr.length, mode.state, mode.negated);
	}

	if (subject.kind === 'file_field') {
		if (subject.field === 'nnOrder') {
			const rank = ctx?.getTreeOrderRank?.(doc.file.path) ?? null;
			if (mode.kind === 'bare') return rank === null ? 'VACUOUS' : fromBoolean2VL(rank !== 0);
			return evalRuntimeValueEpistemic(rank, rank !== null, mode.state, mode.negated);
		}
		const rawVal = doc.file[subject.field];
		if (mode.kind === 'bare') return fromBoolean2VL(rawVal !== '' && rawVal !== 0);
		return evalRuntimeValueEpistemic(rawVal, true, mode.state, mode.negated);
	}

	if (subject.kind === 'collection_field') {
		const items = getObjectCollectionItems(
			doc,
			subject.collection,
			ctx?.backlinks,
			ctx?.mentions,
		);
		const nonNullEntries: TypedPropertyValue[] = [];
		for (let i = 0; i < items.length; i++) {
			const it = items[i]!;
			if (subject.exprDomain === 'taskBlocked') {
				const b = evaluateTaskBlocked1Hop(it, ctx?.taskBlockIndex, ctx?.onTaskIdConsulted);
				nonNullEntries.push({ kind: 'checkbox', value: b, raw: String(b) });
				continue;
			}
			const v = it[subject.field];
			if (v === null || v === undefined || v === '') continue;
			if (subject.exprDomain === 'duration' || subject.exprDomain === 'effort') {
				nonNullEntries.push({ kind: 'text', value: 'present' });
				continue;
			}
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

	if (subject.exprDomain === 'taskBlocked') {
		const b = activeItem
			? evaluateTaskBlocked1Hop(activeItem, ctx?.taskBlockIndex, ctx?.onTaskIdConsulted)
			: false;
		if (mode.kind === 'epistemic') {
			return evalRuntimeValueEpistemic(b, true, mode.state, mode.negated);
		}
		return fromBoolean2VL(b);
	}

	const itemVal = activeItem ? activeItem[subject.field] : undefined;
	if (mode.kind === 'epistemic') {
		if (subject.isArray && Array.isArray(itemVal)) {
			return evalClosedWorldCollectionEpistemic(itemVal.length, mode.state, mode.negated);
		}
		return evalRuntimeValueEpistemic(itemVal, true, mode.state, mode.negated);
	}
	if (subject.exprDomain === 'duration' || subject.exprDomain === 'effort') {
		return itemVal === null || itemVal === undefined ? 'VACUOUS' : 'TRUE';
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
