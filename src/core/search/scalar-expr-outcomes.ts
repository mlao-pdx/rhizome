import { getObjectCollectionItems } from './collection-schema';
import { filterOccurrencesByKey, filterOccurrencesBySelector } from './epistemic-4vl';
import {
	coerceQueryScalarsForProperty,
	type GraphEvaluationContext,
	resolveQueryScalarValues,
} from './graph-evaluator';
import {
	evalFileFieldOutcomes,
	evalProseFieldOutcomes,
	evalThisDynamicPlane2Outcomes,
	evalThisTreeOrderOutcomes,
} from './scalar-expr-file-outcomes';
import { combineRangeOutcomes } from './scalar-expr-range-array';
import {
	combineScalarOutcomes,
	type CompiledScalarExpr,
	type CompiledSubjectPlan,
	MAX_COMBINED_OUTCOMES,
	type ScalarOutcome,
} from './scalar-expr-plan';
import { evalTier3UncertainOutcomes } from './scalar-expr-uncertain-spec-builder';
import { evalTaskCollectionFieldOutcomes, evalTaskItemFieldOutcomes } from './task-blocked-eval';
import { entryToRuntimeOperand, hostTargetToRuntimeOperand } from './target-coercion';
import { parseTemporalExpr } from './temporal';
import type { CalendarShiftMemo } from './temporal-shift';
import type {
	DocumentEvaluationContext,
	NormalizedDocument,
	ObsidianPropertyType,
	TypedPropertyValue,
} from './types';

export function rawScalarToTypedEntries(
	rawVal: unknown,
	propType: ObsidianPropertyType,
	timeZone: string,
	referenceTimeMs: number,
): TypedPropertyValue[] {
	if (rawVal === null || rawVal === undefined || rawVal === '') return [{ kind: 'null' }];
	if (Array.isArray(rawVal)) {
		return rawVal.length === 0
			? [{ kind: 'null' }]
			: rawVal.flatMap((el) =>
					rawScalarToTypedEntries(el, propType, timeZone, referenceTimeMs),
				);
	}
	if (propType === 'checkbox') {
		return typeof rawVal === 'boolean'
			? [{ kind: 'checkbox', value: rawVal, raw: String(rawVal) }]
			: [{ kind: 'null' }];
	}
	if (propType === 'number') {
		return typeof rawVal === 'number' && Number.isFinite(rawVal)
			? [{ kind: 'number', value: rawVal, raw: String(rawVal) }]
			: [{ kind: 'null' }];
	}
	if (propType === 'date' || propType === 'datetime') {
		if (typeof rawVal !== 'string') return [{ kind: 'null' }];
		const opts = {
			allowYearOnly: propType === 'date',
			allowRelative: false,
			timeZone,
			referenceTimeMs,
		};
		const parsed = parseTemporalExpr(rawVal, opts);
		return parsed.ok
			? [{ kind: propType, interval: parsed.interval, raw: rawVal }]
			: [{ kind: 'null' }];
	}
	return typeof rawVal === 'string' || typeof rawVal === 'number' || typeof rawVal === 'boolean'
		? [{ kind: 'text', value: String(rawVal) }]
		: [{ kind: 'null' }];
}

export function entriesToOutcomes(
	entries: readonly TypedPropertyValue[],
	closedWorld: boolean,
): ScalarOutcome[] {
	const out: ScalarOutcome[] = [];
	for (let i = 0; i < entries.length; i++) {
		const e = entries[i]!;
		if (e.kind === 'null') {
			if (!closedWorld) out.push({ state: 'vacuous' });
		} else if (e.kind === 'invalid') {
			if (!closedWorld) out.push({ state: 'invalid' });
		} else {
			out.push({ state: 'value', value: entryToRuntimeOperand(e) });
		}
	}
	if (!closedWorld && out.length === 0) out.push({ state: 'vacuous' });
	return out;
}

export function evalSubjectOutcomes(
	subj: CompiledSubjectPlan,
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
): readonly ScalarOutcome[] {
	switch (subj.kind) {
		case 'property': {
			const occs = filterOccurrencesByKey(doc.propertyOccurrences, subj.key);
			if (occs.length === 0) return [{ state: 'vacuous' }];
			const out: ScalarOutcome[] = [];
			for (let i = 0; i < occs.length; i++) {
				const occ = occs[i]!;
				for (let j = 0; j < occ.typedValues.length; j++) {
					const tv = occ.typedValues[j]!;
					if (tv.kind === 'null') continue;
					if (tv.kind === 'invalid') out.push({ state: 'invalid' });
					else {
						const seed = {
							kind: 'prop' as const,
							docPath: doc.file.path,
							lowerPropertyKey: occ.key,
							occurrenceIndex: i * 1024 + j,
						};
						out.push({ state: 'value', value: entryToRuntimeOperand(tv, seed) });
					}
				}
			}
			return out.length === 0 ? [{ state: 'vacuous' }] : out;
		}
		case 'classifier': {
			const occs = filterOccurrencesBySelector(doc.propertyOccurrences, subj.selector);
			if (occs.length === 0) return [{ state: 'vacuous' }];
			const out: ScalarOutcome[] = [];
			for (let i = 0; i < occs.length; i++) {
				const occ = occs[i]!;
				for (let j = 0; j < occ.typedValues.length; j++) {
					const tv = occ.typedValues[j]!;
					if (
						subj.wildcardKey &&
						tv.kind === 'invalid' &&
						tv.expectedType !== subj.propType
					)
						continue;
					if (tv.kind === 'null') continue;
					if (tv.kind === 'invalid') out.push({ state: 'invalid' });
					else {
						const seed = {
							kind: 'prop' as const,
							docPath: doc.file.path,
							lowerPropertyKey: occ.key,
							occurrenceIndex: i * 1024 + j,
						};
						out.push({ state: 'value', value: entryToRuntimeOperand(tv, seed) });
					}
				}
			}
			return out.length === 0 ? [{ state: 'vacuous' }] : out;
		}
		case 'string_collection':
			return doc[subj.collection].map((s) => ({
				state: 'value',
				value: { kind: 'text', value: s },
			}));
		case 'object_collection':
			return [];
		case 'file_field':
			return evalFileFieldOutcomes(
				doc,
				subj,
				ctx,
				rawScalarToTypedEntries,
				entriesToOutcomes,
			);
		case 'prose_field':
			return evalProseFieldOutcomes(doc, subj, ctx);
		case 'collection_field': {
			const items = getObjectCollectionItems(
				doc,
				subj.collection,
				ctx?.backlinks,
				ctx?.mentions,
			);
			if (subj.exprDomain && subj.exprDomain !== 'taskPriority') {
				return evalTaskCollectionFieldOutcomes(subj.exprDomain, items, doc.file.path, ctx);
			}
			const out: ScalarOutcome[] = [];
			for (let i = 0; i < items.length; i++) {
				const v = items[i]![subj.field];
				if (v === null || v === undefined || v === '') continue;
				for (const tv of rawScalarToTypedEntries(
					v,
					subj.propType,
					subj.timeZone,
					subj.referenceTimeMs,
				)) {
					if (tv.kind !== 'null' && tv.kind !== 'invalid') {
						out.push({ state: 'value', value: entryToRuntimeOperand(tv) });
					}
				}
			}
			return out;
		}
		case 'item_field': {
			if (subj.exprDomain && subj.exprDomain !== 'taskPriority') {
				return evalTaskItemFieldOutcomes(subj.exprDomain, doc, activeItem, ctx);
			}
			const typed = rawScalarToTypedEntries(
				activeItem?.[subj.field],
				subj.propType,
				subj.timeZone,
				subj.referenceTimeMs,
			);
			return entriesToOutcomes(typed, !subj.nullable);
		}
	}
}

export function evalScalarExprOutcomes(
	expr: CompiledScalarExpr,
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo?: CalendarShiftMemo,
): readonly ScalarOutcome[] {
	if (expr.tier === 1) return expr.outcomes;

	if (expr.tier === 2) {
		if (expr.kind === 'this_tree_order') {
			return evalThisTreeOrderOutcomes(expr.hostPath, expr.expectedPropType, ctx);
		}
		const graphCtx = ctx?.graphContext as GraphEvaluationContext | undefined;
		if (expr.kind === 'this_dynamic_plane2') {
			return evalThisDynamicPlane2Outcomes(expr, ctx, graphCtx?.getMentionsForDoc);
		}
		if (!graphCtx) return [{ state: 'query_empty' }];
		const cached = graphCtx.queryScalarCache.get(expr) as readonly ScalarOutcome[] | undefined;
		if (cached !== undefined) return cached;

		let computed: readonly ScalarOutcome[];
		if (expr.kind === 'query_ref') {
			const scalars = resolveQueryScalarValues(
				graphCtx.priorQueryDocs?.get(expr.queryName),
				expr.segments,
				graphCtx.getBacklinksForDoc,
				ctx?.getTreeOrderRank,
				ctx?.getProseStats,
				graphCtx.getMentionsForDoc,
			);
			const coerced = coerceQueryScalarsForProperty(
				scalars,
				expr.expectedPropType ?? 'text',
				expr.timeZone,
				expr.referenceTimeMs,
				expr.expectedPropType === null,
			);
			computed =
				coerced.length === 0
					? [{ state: 'query_empty' }]
					: coerced.map((c) => ({
							state: 'value',
							value: hostTargetToRuntimeOperand(c),
						}));
		} else if (expr.kind === 'tier2_binary') {
			computed = combineScalarOutcomes(
				evalScalarExprOutcomes(expr.lhs, doc, ctx, activeItem, memo),
				expr.operator,
				evalScalarExprOutcomes(expr.rhs, doc, ctx, activeItem, memo),
				expr.timeZone,
				memo,
				expr.referenceTimeMs,
			);
		} else if (expr.kind === 'tier2_range') {
			computed = combineRangeOutcomes(
				evalScalarExprOutcomes(expr.lhs, doc, ctx, activeItem, memo),
				evalScalarExprOutcomes(expr.rhs, doc, ctx, activeItem, memo),
				expr.timeZone,
				expr.raw,
				expr.referenceTimeMs,
			);
		} else {
			const out: ScalarOutcome[] = [];
			for (let i = 0; i < expr.elements.length; i++) {
				const elemOutcomes = evalScalarExprOutcomes(
					expr.elements[i]!,
					doc,
					ctx,
					activeItem,
					memo,
				);
				for (let j = 0; j < elemOutcomes.length; j++) {
					const o = elemOutcomes[j]!;
					if (
						o.state !== 'vacuous' &&
						o.state !== 'host_vacuous' &&
						o.state !== 'query_empty'
					) {
						out.push(o);
						if (out.length >= MAX_COMBINED_OUTCOMES) break;
					}
				}
				if (out.length >= MAX_COMBINED_OUTCOMES) break;
			}
			computed = out;
		}
		graphCtx.queryScalarCache.set(expr, computed);
		return computed;
	}

	if (expr.kind === 'subject') {
		return evalSubjectOutcomes(expr.subject, doc, ctx, activeItem);
	}
	if (expr.kind === 'tier3_range') {
		return combineRangeOutcomes(
			evalScalarExprOutcomes(expr.lhs, doc, ctx, activeItem, memo),
			evalScalarExprOutcomes(expr.rhs, doc, ctx, activeItem, memo),
			expr.timeZone,
			expr.raw,
			expr.referenceTimeMs,
		);
	}
	if (expr.kind === 'tier3_array') {
		const out: ScalarOutcome[] = [];
		for (let i = 0; i < expr.elements.length && out.length < MAX_COMBINED_OUTCOMES; i++) {
			const elemOutcomes = evalScalarExprOutcomes(
				expr.elements[i]!,
				doc,
				ctx,
				activeItem,
				memo,
			);
			for (let j = 0; j < elemOutcomes.length && out.length < MAX_COMBINED_OUTCOMES; j++) {
				const o = elemOutcomes[j]!;
				if (
					o.state !== 'vacuous' &&
					o.state !== 'host_vacuous' &&
					o.state !== 'query_empty'
				)
					out.push(o);
			}
		}
		return out;
	}
	if (expr.kind === 'tier3_uncertain') {
		return evalTier3UncertainOutcomes(expr, doc, ctx, activeItem, memo, evalScalarExprOutcomes);
	}
	return combineScalarOutcomes(
		evalScalarExprOutcomes(expr.lhs, doc, ctx, activeItem, memo),
		expr.operator,
		evalScalarExprOutcomes(expr.rhs, doc, ctx, activeItem, memo),
		expr.timeZone,
		memo,
		expr.referenceTimeMs,
	);
}
