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
	reduceElementTruths4VL,
	reduceOpenWorldEntries4VL,
	type Truth4VL,
	type ValidTypedPropertyEntry,
} from './epistemic-4vl';
import {
	getExecutionPlan,
	type CompiledGraphTarget,
	type CompiledSearchNode,
	type CompiledTargetValue,
	type ExecutionPlan,
} from './execution-plan';
import {
	coerceQueryScalarsForProperty,
	computeReachablePaths,
	createGraphEvaluationContext,
	resolveQueryScalarValues,
	VaultGraphSnapshot,
	type GraphEvaluationContext,
} from './graph-evaluator';
import type { CoercedHostPropertyTarget } from './host-reference';
import { getInternalFileEpochMs } from './metadata-normalizer';
import type { ProseIndex } from './prose-index';
import {
	buildVaultFrontmatterEvalOverlay,
	collectQueryTargetCoercionDiagnostics,
} from './query-coercion-diagnostics';
import {
	compareNumbers,
	compareRuntimeOperands4VL,
	compareStrings,
	entryToRuntimeOperand,
	hostTargetToRuntimeOperand,
	reduceOpenWorldTruths4VL,
	stringifyValidEntryForTextOp,
	type RuntimeCoercibleOperand,
	type TemporalCoercionContext,
} from './target-coercion';
import { compareDateIntervals, parseTemporalExpr } from './temporal';
import type {
	DocumentDiagnostic,
	DocumentEvaluationContext,
	HopBounds,
	NormalizedDocument,
	ObsidianPropertyType,
	PreparedQuery,
	QueryComparisonOperator,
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

function evalEntryAgainstScalarTarget(
	entry: ValidTypedPropertyEntry,
	op: Exclude<QueryComparisonOperator, '!='>,
	target: Exclude<CompiledTargetValue, { kind: 'this' | 'query' }>,
): boolean {
	if (op === 'matches') {
		return target.kind === 'regex' && entry.kind === 'text' && target.regex.test(entry.value);
	}
	switch (target.kind) {
		case 'boolean':
			return entry.kind === 'checkbox' && op === '==' && entry.value === target.value;
		case 'number':
			return (
				entry.kind === 'number' &&
				op !== 'contains' &&
				compareNumbers(entry.value, op, target.value)
			);
		case 'text':
			return entry.kind === 'text' && compareStrings(entry.value, op, target.value);
		case 'temporal':
			return (
				(entry.kind === 'date' || entry.kind === 'datetime') &&
				op !== 'contains' &&
				compareDateIntervals(entry.interval, op, target.interval)
			);
		case 'regex':
			return false;
	}
}

function evalEntryAgainstHostTarget(
	entry: ValidTypedPropertyEntry,
	op: Exclude<QueryComparisonOperator, '!=' | 'matches'>,
	target: Exclude<CoercedHostPropertyTarget, { readonly ok: false }>,
): boolean {
	switch (target.kind) {
		case 'checkbox':
			return entry.kind === 'checkbox' && op === '==' && entry.value === target.rhsBool;
		case 'number':
			return (
				entry.kind === 'number' &&
				op !== 'contains' &&
				compareNumbers(entry.value, op, target.rhsNum)
			);
		case 'text':
			return entry.kind === 'text' && compareStrings(entry.value, op, target.rhsRaw);
		case 'temporal':
			return (
				(entry.kind === 'date' || entry.kind === 'datetime') &&
				op !== 'contains' &&
				compareDateIntervals(entry.interval, op, target.rhsInterval)
			);
	}
}

function resolveDynamicHostTargets(
	target: Extract<CompiledTargetValue, { kind: 'this' | 'query' }>,
	cacheNodeKey: object,
	ctx?: DocumentEvaluationContext,
): {
	readonly resolved: boolean;
	readonly targets: ReadonlyArray<Exclude<CoercedHostPropertyTarget, { readonly ok: false }>>;
} {
	if (target.kind === 'this') {
		return { resolved: target.resolved, targets: target.targets };
	}
	const graphCtx = resolveGraphCtx(ctx);
	if (!graphCtx) {
		return { resolved: false, targets: [] };
	}
	let cached = graphCtx.queryScalarCache.get(cacheNodeKey) as
		ReadonlyArray<Exclude<CoercedHostPropertyTarget, { readonly ok: false }>> | undefined;
	if (cached === undefined) {
		const scalars = resolveQueryScalarValues(
			graphCtx.priorQueryDocs?.get(target.queryName),
			target.segments,
			graphCtx.getBacklinksForDoc,
		);
		cached = coerceQueryScalarsForProperty(
			scalars,
			target.propType,
			target.timeZone,
			target.referenceTimeMs,
			target.unassigned,
		);
		graphCtx.queryScalarCache.set(cacheNodeKey, cached);
	}
	return { resolved: cached.length > 0, targets: cached };
}

function rawScalarToTypedEntries(
	rawVal: unknown,
	propType: ObsidianPropertyType,
	timeZone: string,
	referenceTimeMs: number,
): TypedPropertyValue[] {
	if (rawVal === null || rawVal === undefined || rawVal === '') {
		return [{ kind: 'null' }];
	}
	if (Array.isArray(rawVal)) {
		if (rawVal.length === 0) return [{ kind: 'null' }];
		const out: TypedPropertyValue[] = [];
		for (const el of rawVal) {
			out.push(...rawScalarToTypedEntries(el, propType, timeZone, referenceTimeMs));
		}
		return out;
	}
	switch (propType) {
		case 'checkbox':
			return typeof rawVal === 'boolean'
				? [{ kind: 'checkbox', value: rawVal, raw: String(rawVal) }]
				: [{ kind: 'null' }];
		case 'number':
			return typeof rawVal === 'number' && Number.isFinite(rawVal)
				? [{ kind: 'number', value: rawVal, raw: String(rawVal) }]
				: [{ kind: 'null' }];
		case 'date':
		case 'datetime': {
			if (typeof rawVal !== 'string') return [{ kind: 'null' }];
			const parsed = parseTemporalExpr(rawVal, {
				allowYearOnly: false,
				allowRelative: false,
				timeZone,
				referenceTimeMs,
			});
			return parsed.ok
				? [{ kind: propType, interval: parsed.interval, raw: rawVal }]
				: [{ kind: 'null' }];
		}
		case 'text':
		case 'multitext':
			return typeof rawVal === 'string' ||
				typeof rawVal === 'number' ||
				typeof rawVal === 'boolean'
				? [{ kind: 'text', value: String(rawVal) }]
				: [{ kind: 'null' }];
	}
}

function compiledScalarTargetToOperand(
	target: Exclude<CompiledTargetValue, { kind: 'this' | 'query' | 'regex' }>,
): RuntimeCoercibleOperand {
	switch (target.kind) {
		case 'boolean':
			return { kind: 'checkbox', value: target.value };
		case 'number':
			return { kind: 'number', value: target.value };
		case 'text':
			return { kind: 'text', value: target.value };
		case 'temporal':
			return { kind: 'temporal', interval: target.interval, raw: target.interval.raw };
	}
}

function evalCompareOnEntries(
	entries: readonly TypedPropertyValue[],
	operator: QueryComparisonOperator,
	target: CompiledTargetValue,
	cacheKey: object,
	ctx: DocumentEvaluationContext | undefined,
	closedWorld: boolean,
	unassigned: boolean,
	temporalCtx: TemporalCoercionContext,
): Truth4VL {
	const baseOp: Exclude<QueryComparisonOperator, '!='> = operator === '!=' ? '==' : operator;

	if (target.kind === 'this' || target.kind === 'query') {
		if (baseOp === 'matches') return closedWorld ? 'FALSE' : 'VACUOUS';
		const dyn = resolveDynamicHostTargets(target, cacheKey, ctx);
		if (!dyn.resolved || dyn.targets.length === 0) {
			return target.kind === 'this' ? 'VACUOUS' : closedWorld ? 'FALSE' : 'VACUOUS';
		}
		if (closedWorld) {
			const hit = entries.some(
				(e) =>
					e.kind !== 'null' &&
					e.kind !== 'invalid' &&
					dyn.targets.some((t) => evalEntryAgainstHostTarget(e, baseOp, t)),
			);
			return fromBoolean2VL(operator === '!=' ? !hit : hit);
		}
		if (unassigned) {
			const rhsOperands = dyn.targets.map(hostTargetToRuntimeOperand);
			const baseRes = reduceOpenWorldTruths4VL(entries, (e) => {
				const lhs = entryToRuntimeOperand(e);
				return reduceElementTruths4VL(
					rhsOperands.map((rhs) =>
						compareRuntimeOperands4VL(baseOp, lhs, rhs, temporalCtx),
					),
				);
			});
			return operator === '!=' ? not4VL(baseRes) : baseRes;
		}
		const baseRes = reduceOpenWorldEntries4VL(entries, (e) =>
			dyn.targets.some((t) => evalEntryAgainstHostTarget(e, baseOp, t)),
		);
		return operator === '!=' ? not4VL(baseRes) : baseRes;
	}

	if (closedWorld) {
		const hit = entries.some(
			(e) =>
				e.kind !== 'null' &&
				e.kind !== 'invalid' &&
				evalEntryAgainstScalarTarget(e, baseOp, target),
		);
		return fromBoolean2VL(operator === '!=' ? !hit : hit);
	}

	if (unassigned) {
		if (baseOp === 'matches' || target.kind === 'regex') {
			const baseRes = reduceOpenWorldEntries4VL(
				entries,
				(e) =>
					baseOp === 'matches' &&
					target.kind === 'regex' &&
					target.regex.test(stringifyValidEntryForTextOp(e)),
			);
			return operator === '!=' ? not4VL(baseRes) : baseRes;
		}
		const rhsOperand = compiledScalarTargetToOperand(target);
		const baseRes = reduceOpenWorldTruths4VL(entries, (e) =>
			compareRuntimeOperands4VL(baseOp, entryToRuntimeOperand(e), rhsOperand, temporalCtx),
		);
		return operator === '!=' ? not4VL(baseRes) : baseRes;
	}

	const baseRes = reduceOpenWorldEntries4VL(entries, (e) =>
		evalEntryAgainstScalarTarget(e, baseOp, target),
	);
	return operator === '!=' ? not4VL(baseRes) : baseRes;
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
			if (matchesWhereBoundary(evalNode4VL(cand, target.root, plan, candCtx, null))) {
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
): Truth4VL {
	const temporalCtx: TemporalCoercionContext = {
		timeZone: plan.resolvedConfig.timeZone,
		referenceTimeMs: plan.referenceTimeMs,
	};
	switch (node.type) {
		case 'MATCH_ALL':
			return 'TRUE';
		case 'NOT':
			return not4VL(evalNode4VL(doc, node.child, plan, ctx, activeItem));
		case 'LOGICAL': {
			if (node.operator === 'AND') {
				let acc: Truth4VL = 'TRUE';
				for (let i = 0; i < node.children.length; i++) {
					acc = and4VL(acc, evalNode4VL(doc, node.children[i]!, plan, ctx, activeItem));
					if (acc === 'FALSE') return 'FALSE';
				}
				return acc;
			}
			let acc: Truth4VL = 'FALSE';
			for (let i = 0; i < node.children.length; i++) {
				acc = or4VL(acc, evalNode4VL(doc, node.children[i]!, plan, ctx, activeItem));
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
				if (evalNode4VL(doc, node.filter, plan, ctx, items[i]!) === 'TRUE') {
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
			);
			return fromBoolean2VL(set.has(doc.file.path));
		}
		case 'PREDICATE': {
			const { subject, predicate } = node;

			if (subject.kind === 'property' || subject.kind === 'classifier') {
				const occs =
					subject.kind === 'property'
						? filterOccurrencesByKey(doc.propertyOccurrences, subject.key)
						: filterOccurrencesBySelector(doc.propertyOccurrences, subject.selector);
				const hasOcc = occs.length > 0;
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

				if (predicate.kind === 'bare') {
					return reduceOpenWorldEntries4VL(entries, (e) =>
						e.kind === 'checkbox' ? e.value === true : true,
					);
				}
				if (predicate.kind === 'epistemic') {
					return evalOpenWorldEpistemic(
						hasOcc,
						entries,
						predicate.state,
						predicate.negated,
					);
				}
				return evalCompareOnEntries(
					entries,
					predicate.operator,
					predicate.target,
					node,
					ctx,
					false,
					subject.unassigned,
					temporalCtx,
				);
			}

			if (subject.kind === 'object_collection') {
				const items = getObjectCollectionItems(doc, subject.collection, ctx?.backlinks);
				if (predicate.kind === 'bare') {
					return fromBoolean2VL(items.length > 0);
				}
				if (predicate.kind === 'epistemic') {
					return evalClosedWorldCollectionEpistemic(
						items.length,
						predicate.state,
						predicate.negated,
					);
				}
				return 'FALSE';
			}

			if (subject.kind === 'string_collection') {
				const arr = doc[subject.collection];
				if (predicate.kind === 'bare') {
					return fromBoolean2VL(arr.length > 0);
				}
				if (predicate.kind === 'epistemic') {
					return evalClosedWorldCollectionEpistemic(
						arr.length,
						predicate.state,
						predicate.negated,
					);
				}
				const entries: TypedPropertyValue[] = arr.map((s) => ({ kind: 'text', value: s }));
				return evalCompareOnEntries(
					entries,
					predicate.operator,
					predicate.target,
					node,
					ctx,
					true,
					false,
					temporalCtx,
				);
			}

			if (subject.kind === 'file_field') {
				const rawVal = doc.file[subject.field];
				if (predicate.kind === 'bare') {
					return fromBoolean2VL(rawVal !== '' && rawVal !== 0);
				}
				if (predicate.kind === 'epistemic') {
					return evalRuntimeValueEpistemic(
						rawVal,
						true,
						predicate.state,
						predicate.negated,
					);
				}
				let entries: TypedPropertyValue[];
				const epochs =
					subject.field === 'created' || subject.field === 'modified'
						? getInternalFileEpochMs(doc.file)
						: undefined;
				if (epochs !== undefined) {
					const ms = subject.field === 'created' ? epochs.ctime : epochs.mtime;
					entries = [
						{
							kind: 'datetime',
							interval: { start: ms, end: ms + 1, grain: 'ms', raw: String(rawVal) },
							raw: String(rawVal),
						},
					];
				} else {
					entries = rawScalarToTypedEntries(
						rawVal,
						subject.propType,
						subject.timeZone,
						subject.referenceTimeMs,
					);
				}
				return evalCompareOnEntries(
					entries,
					predicate.operator,
					predicate.target,
					node,
					ctx,
					true,
					false,
					temporalCtx,
				);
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
				if (predicate.kind === 'bare') {
					return fromBoolean2VL(
						nonNullEntries.some((e) =>
							e.kind === 'checkbox' ? e.value === true : true,
						),
					);
				}
				if (predicate.kind === 'epistemic') {
					return evalClosedWorldCollectionEpistemic(
						nonNullEntries.length,
						predicate.state,
						predicate.negated,
					);
				}
				return evalCompareOnEntries(
					nonNullEntries,
					predicate.operator,
					predicate.target,
					node,
					ctx,
					true,
					false,
					temporalCtx,
				);
			}

			// `item_field` inside a correlated `{ ... }` collection block
			const itemVal = activeItem ? activeItem[subject.field] : undefined;
			const entries = rawScalarToTypedEntries(
				itemVal,
				subject.propType,
				subject.timeZone,
				subject.referenceTimeMs,
			);
			const isClosed = !subject.nullable;
			if (predicate.kind === 'bare') {
				if (isClosed) {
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
			if (predicate.kind === 'epistemic') {
				if (subject.isArray && Array.isArray(itemVal)) {
					return evalClosedWorldCollectionEpistemic(
						itemVal.length,
						predicate.state,
						predicate.negated,
					);
				}
				return evalRuntimeValueEpistemic(itemVal, true, predicate.state, predicate.negated);
			}
			return evalCompareOnEntries(
				entries,
				predicate.operator,
				predicate.target,
				node,
				ctx,
				isClosed,
				false,
				temporalCtx,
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
): boolean {
	const plan = getExecutionPlan(prepared);
	if (doc.normalizationFingerprint !== plan.expectedFingerprint) {
		throw new Error(`Document "${doc.file.path}" normalizationFingerprint mismatch.`);
	}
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
		return matchesWhereBoundary(evalNode4VL(doc, plan.root, plan, mergedCtx, null));
	}
	return matchesWhereBoundary(evalNode4VL(doc, plan.root, plan, ctx, null));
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
		if (matchesWhereBoundary(evalNode4VL(evalDoc, root, plan, ctx, null))) {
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
