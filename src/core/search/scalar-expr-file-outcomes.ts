import { EMPTY_PROSE_HIERARCHY_STATS } from '../scanner/prose-hierarchy';
import {
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	isClosedWorldStringCollectionSegments,
	resolveThisReference,
} from './host-reference';
import { getInternalFileEpochMs } from './metadata-normalizer';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import { makeTier1Constant } from './scalar-expr-combine';
import type {
	CompiledScalarExpr,
	CompiledSubjectPlan,
	ScalarOutcome,
} from './scalar-expr-plan-types';
import { hostTargetToRuntimeOperand } from './target-coercion';
import type {
	DocumentEvaluationContext,
	NormalizedDocument,
	ObsidianPropertyType,
	ResolvedEngineConfig,
	TypedPropertyValue,
} from './types';

export function compileThisReferenceScalarPlan(
	segments: readonly string[],
	expectedPropType: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
): CompiledScalarExpr {
	if (!hostDoc?.file) return makeTier1Constant([{ state: 'host_vacuous' }]);
	if (
		segments.length === 2 &&
		segments[0]!.toLowerCase() === 'file' &&
		segments[1]!.toLowerCase() === 'nnorder'
	) {
		return {
			tier: 2,
			kind: 'this_tree_order',
			hostPath: hostDoc.file.path,
			expectedPropType,
			closedWorldSubject: false,
		};
	}
	if (
		segments.length >= 1 &&
		(segments[0]!.toLowerCase() === 'prose' || segments[0]!.toLowerCase() === 'mentions')
	) {
		const closedSet = isClosedWorldStringCollectionSegments(segments);
		return {
			tier: 2,
			kind: 'this_dynamic_plane2',
			hostDoc,
			segments,
			expectedPropType,
			timeZone: resolvedConfig.timeZone,
			referenceTimeMs,
			closedWorldSubject: closedSet,
			isCollection: closedSet,
		};
	}
	const closedSet = isClosedWorldStringCollectionSegments(segments);
	const isHostMultitext =
		segments.length === 2 &&
		segments[0]!.toLowerCase() === 'properties' &&
		isExplicitlyTypedQueryProperty(segments[1]!.toLowerCase(), resolvedConfig.propertyTypes) &&
		resolveQueryPropertyType(segments[1]!.toLowerCase(), resolvedConfig.propertyTypes) ===
			'multitext';
	const res = resolveThisReference(hostDoc, segments);
	if (!res.resolved || res.values.length === 0) {
		return closedSet
			? makeTier1Constant([], { isCollection: true, closedWorldSubject: true })
			: makeTier1Constant([{ state: 'host_vacuous' }]);
	}
	const hostOpts = { isCollection: closedSet || isHostMultitext, closedWorldSubject: closedSet };
	if (expectedPropType === null) {
		const outcomes: ScalarOutcome[] = res.values.map((v) => ({
			state: 'value',
			value: hostTargetToRuntimeOperand(
				coerceHostScalarForUnassignedProperty(v, resolvedConfig.timeZone),
			),
		}));
		return makeTier1Constant(outcomes, hostOpts);
	}
	const validOutcomes: ScalarOutcome[] = [];
	for (const v of res.values) {
		const coerced = coerceHostScalarForProperty(
			v,
			expectedPropType,
			resolvedConfig.timeZone,
			referenceTimeMs,
		);
		if (coerced.ok) {
			validOutcomes.push({ state: 'value', value: hostTargetToRuntimeOperand(coerced) });
		}
	}
	if (validOutcomes.length === 0) {
		return closedSet
			? makeTier1Constant([], hostOpts)
			: makeTier1Constant([{ state: 'host_vacuous' }]);
	}
	return makeTier1Constant(validOutcomes, hostOpts);
}

export function evalProseFieldOutcomes(
	doc: NormalizedDocument,
	subj: Extract<CompiledSubjectPlan, { kind: 'prose_field' }>,
	ctx: DocumentEvaluationContext | undefined,
): readonly ScalarOutcome[] {
	const stats = ctx?.getProseStats?.(doc.file.path) ?? EMPTY_PROSE_HIERARCHY_STATS;
	if (subj.field === 'sentenceWords') {
		return stats.sentenceWords.map((w) => ({
			state: 'value',
			value: { kind: 'number', value: w },
		}));
	}
	return [{ state: 'value', value: { kind: 'number', value: stats[subj.field] } }];
}

export function evalThisDynamicPlane2Outcomes(
	expr: Extract<
		import('./scalar-expr-plan-types').CompiledScalarExpr,
		{ kind: 'this_dynamic_plane2' }
	>,
	ctx: DocumentEvaluationContext | undefined,
	getMentionsForDoc?: (doc: NormalizedDocument) => readonly import('./types').MentionRef[],
): readonly ScalarOutcome[] {
	const res = resolveThisReference(
		expr.hostDoc,
		expr.segments,
		ctx?.getTreeOrderRank,
		ctx?.getProseStats,
		getMentionsForDoc,
	);
	if (!res.resolved || res.values.length === 0) {
		return expr.closedWorldSubject ? [] : [{ state: 'host_vacuous' }];
	}
	if (expr.expectedPropType === null) {
		return res.values.map((v) => ({
			state: 'value',
			value: hostTargetToRuntimeOperand(
				coerceHostScalarForUnassignedProperty(v, expr.timeZone),
			),
		}));
	}
	const valid: ScalarOutcome[] = [];
	for (const v of res.values) {
		const c = coerceHostScalarForProperty(
			v,
			expr.expectedPropType,
			expr.timeZone,
			expr.referenceTimeMs,
		);
		if (c.ok) valid.push({ state: 'value', value: hostTargetToRuntimeOperand(c) });
	}
	if (valid.length === 0) {
		return expr.closedWorldSubject ? [] : [{ state: 'host_vacuous' }];
	}
	return valid;
}

export function evalThisTreeOrderOutcomes(
	hostPath: string | null,
	expectedPropType: ObsidianPropertyType | null,
	ctx: DocumentEvaluationContext | undefined,
): readonly ScalarOutcome[] {
	if (hostPath === null) return [{ state: 'host_vacuous' }];
	const rank = ctx?.getTreeOrderRank?.(hostPath) ?? null;
	if (rank === null) return [{ state: 'host_vacuous' }];
	if (expectedPropType === null || expectedPropType === 'number') {
		return [{ state: 'value', value: { kind: 'number', value: rank } }];
	}
	if (expectedPropType === 'text' || expectedPropType === 'multitext') {
		return [{ state: 'value', value: { kind: 'text', value: String(rank) } }];
	}
	return [{ state: 'host_vacuous' }];
}

export function evalFileFieldOutcomes(
	doc: NormalizedDocument,
	subj: Extract<CompiledSubjectPlan, { kind: 'file_field' }>,
	ctx: DocumentEvaluationContext | undefined,
	rawScalarToTypedEntries: (
		rawVal: unknown,
		propType: ObsidianPropertyType,
		timeZone: string,
		referenceTimeMs: number,
	) => readonly TypedPropertyValue[],
	entriesToOutcomes: (
		entries: readonly TypedPropertyValue[],
		closedWorld: boolean,
	) => readonly ScalarOutcome[],
): readonly ScalarOutcome[] {
	if (subj.field === 'nnOrder') {
		const rank = ctx?.getTreeOrderRank?.(doc.file.path) ?? null;
		return rank === null
			? [{ state: 'vacuous' }]
			: [{ state: 'value', value: { kind: 'number', value: rank } }];
	}
	const rawVal = doc.file[subj.field];
	const epochs =
		subj.field === 'created' || subj.field === 'modified'
			? getInternalFileEpochMs(doc.file)
			: undefined;
	if (epochs !== undefined) {
		const ms = subj.field === 'created' ? epochs.ctime : epochs.mtime;
		return [
			{
				state: 'value',
				value: {
					kind: 'temporal',
					interval: { start: ms, end: ms + 1, grain: 'ms', raw: String(rawVal) },
					raw: String(rawVal),
				},
			},
		];
	}
	return entriesToOutcomes(
		rawScalarToTypedEntries(rawVal, subj.propType, subj.timeZone, subj.referenceTimeMs),
		true,
	);
}
