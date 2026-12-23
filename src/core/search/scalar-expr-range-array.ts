import { createNumericInterval } from './comparison-operator';
import {
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	isClosedWorldStringCollectionSegments,
	resolveThisReference,
} from './host-reference';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import {
	coerceOutcomeValueToInterval,
	coerceOutcomeValueToNumber,
	makeTier1Constant,
} from './scalar-expr-combine';
import {
	type CompiledScalarExpr,
	MAX_COMBINED_OUTCOMES,
	type ScalarOutcome,
	type StaticExprDomainHint,
} from './scalar-expr-plan-types';
import { classifyStaticScalarExprDomain, domainHintToPropType } from './scalar-expr-static-domain';
import { evalUncertainRangePair } from './scalar-expr-uncertain-ops';
import { hostTargetToRuntimeOperand } from './target-coercion';
import type {
	NormalizedDocument,
	ObsidianPropertyType,
	QueryScalarExpr,
	ResolvedEngineConfig,
} from './types';
import type { ObjectCollectionName } from './collection-schema';

export function evalRangeScalarPair(
	l: ScalarOutcome,
	r: ScalarOutcome,
	timeZone: string,
	raw: string,
	referenceTimeMs = 0,
): ScalarOutcome {
	if (l.state === 'host_vacuous' || r.state === 'host_vacuous') {
		return { state: 'host_vacuous' };
	}
	if (l.state === 'query_empty' || r.state === 'query_empty') {
		return { state: 'query_empty' };
	}
	if (l.state === 'invalid' || r.state === 'invalid') {
		return { state: 'invalid' };
	}
	if (l.state === 'vacuous' || r.state === 'vacuous') {
		return { state: 'vacuous' };
	}

	const lv = l.value;
	const rv = r.value;
	if (lv.kind === 'uncertain' || rv.kind === 'uncertain') {
		return evalUncertainRangePair(lv, rv, timeZone, raw, undefined, referenceTimeMs);
	}
	if (
		lv.kind === 'duration' ||
		rv.kind === 'duration' ||
		lv.kind === 'numeric_interval' ||
		rv.kind === 'numeric_interval'
	) {
		return { state: 'invalid' };
	}

	if (lv.kind === 'temporal' || rv.kind === 'temporal') {
		const lInt = coerceOutcomeValueToInterval(lv, timeZone);
		const rInt = coerceOutcomeValueToInterval(rv, timeZone);
		if (!lInt || !rInt || lInt.start >= rInt.end) {
			return { state: 'invalid' };
		}
		return {
			state: 'value',
			value: {
				kind: 'temporal',
				interval: Object.freeze({
					start: lInt.start,
					end: rInt.end,
					grain: 'range',
					raw,
				}),
				raw,
			},
		};
	}

	const ln = coerceOutcomeValueToNumber(lv);
	const rn = coerceOutcomeValueToNumber(rv);
	if (ln !== null && rn !== null) {
		const numInt = createNumericInterval(ln, rn, raw);
		return numInt
			? { state: 'value', value: { kind: 'numeric_interval', interval: numInt, raw } }
			: { state: 'invalid' };
	}

	const lInt = coerceOutcomeValueToInterval(lv, timeZone);
	const rInt = coerceOutcomeValueToInterval(rv, timeZone);
	if (lInt && rInt && lInt.start < rInt.end) {
		return {
			state: 'value',
			value: {
				kind: 'temporal',
				interval: Object.freeze({
					start: lInt.start,
					end: rInt.end,
					grain: 'range',
					raw,
				}),
				raw,
			},
		};
	}

	return { state: 'invalid' };
}

export function combineRangeOutcomes(
	left: readonly ScalarOutcome[],
	right: readonly ScalarOutcome[],
	timeZone: string,
	raw: string,
	referenceTimeMs = 0,
): readonly ScalarOutcome[] {
	if (left.length === 0 || right.length === 0) return [];
	const out: ScalarOutcome[] = [];
	for (let i = 0; i < left.length; i++) {
		for (let j = 0; j < right.length; j++) {
			out.push(evalRangeScalarPair(left[i]!, right[j]!, timeZone, raw, referenceTimeMs));
			if (out.length >= MAX_COMBINED_OUTCOMES) return out;
		}
	}
	return out;
}

export type CompileChildScalarFn = (
	expr: QueryScalarExpr,
	expectedPropType: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	collectionCtx: ObjectCollectionName | null,
	expectedDomainOverride?: StaticExprDomainHint,
) => CompiledScalarExpr;

export function compileRangeScalarExpr(
	expr: Extract<QueryScalarExpr, { kind: 'range' }>,
	expectedPropType: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	collectionCtx: ObjectCollectionName | null,
	activeDomain: StaticExprDomainHint,
	compileChild: CompileChildScalarFn,
): CompiledScalarExpr {
	const lDom = classifyStaticScalarExprDomain(expr.lhs, resolvedConfig, collectionCtx);
	const rDom = classifyStaticScalarExprDomain(expr.rhs, resolvedConfig, collectionCtx);
	const isTemporalRange = lDom === 'temporal' || rDom === 'temporal';
	const childHint: ObsidianPropertyType | null = isTemporalRange
		? 'datetime'
		: lDom === 'number' && rDom === 'number'
			? 'number'
			: expectedPropType;
	const childDom: StaticExprDomainHint = isTemporalRange
		? 'temporal'
		: childHint === 'number'
			? 'number'
			: activeDomain;
	const compiledL = compileChild(
		expr.lhs,
		childHint,
		resolvedConfig,
		referenceTimeMs,
		hostDoc,
		collectionCtx,
		childDom,
	);
	const compiledR = compileChild(
		expr.rhs,
		childHint,
		resolvedConfig,
		referenceTimeMs,
		hostDoc,
		collectionCtx,
		childDom,
	);
	if (compiledL.tier === 1 && compiledR.tier === 1) {
		return makeTier1Constant(
			combineRangeOutcomes(
				compiledL.outcomes,
				compiledR.outcomes,
				resolvedConfig.timeZone,
				expr.raw,
				referenceTimeMs,
			),
		);
	}
	if (compiledL.tier <= 2 && compiledR.tier <= 2) {
		return {
			tier: 2,
			kind: 'tier2_range',
			lhs: compiledL,
			rhs: compiledR,
			raw: expr.raw,
			timeZone: resolvedConfig.timeZone,
			referenceTimeMs,
			closedWorldSubject: false,
		};
	}
	return {
		tier: 3,
		kind: 'tier3_range',
		lhs: compiledL,
		rhs: compiledR,
		raw: expr.raw,
		timeZone: resolvedConfig.timeZone,
		referenceTimeMs,
		closedWorldSubject: compiledL.closedWorldSubject && compiledR.closedWorldSubject,
	};
}

export function compileArrayScalarExpr(
	expr: Extract<QueryScalarExpr, { kind: 'array' }>,
	expectedPropType: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	collectionCtx: ObjectCollectionName | null,
	compileChild: CompileChildScalarFn,
): CompiledScalarExpr {
	const elemDomains = new Set<StaticExprDomainHint>();
	let allKnownDomain = expr.elements.length > 0;
	for (const el of expr.elements) {
		const d = classifyStaticScalarExprDomain(el, resolvedConfig, collectionCtx);
		if (d === null) allKnownDomain = false;
		else elemDomains.add(d);
	}
	const isHeterogeneousArrayLiteral = elemDomains.size > 1;
	const elemPropHint =
		allKnownDomain && elemDomains.size === 1
			? domainHintToPropType([...elemDomains][0]!)
			: expectedPropType;
	const compiledElems = expr.elements.map((el) =>
		compileChild(
			el,
			isHeterogeneousArrayLiteral ? null : elemPropHint,
			resolvedConfig,
			referenceTimeMs,
			hostDoc,
			collectionCtx,
		),
	);
	if (compiledElems.every((e) => e.tier === 1)) {
		const flatOutcomes: ScalarOutcome[] = [];
		for (const e of compiledElems) {
			for (const o of e.outcomes) {
				if (o.state !== 'vacuous') {
					flatOutcomes.push(o);
					if (flatOutcomes.length >= MAX_COMBINED_OUTCOMES) break;
				}
			}
			if (flatOutcomes.length >= MAX_COMBINED_OUTCOMES) break;
		}
		return makeTier1Constant(flatOutcomes, {
			isExplicitSet: true,
			isHeterogeneousArrayLiteral,
		});
	}
	if (compiledElems.every((e) => e.tier <= 2)) {
		return {
			tier: 2,
			kind: 'tier2_array',
			elements: compiledElems,
			closedWorldSubject: false,
			isExplicitSet: true,
			isHeterogeneousArrayLiteral,
		};
	}
	return {
		tier: 3,
		kind: 'tier3_array',
		elements: compiledElems,
		closedWorldSubject: compiledElems.every((e) => e.closedWorldSubject || e.tier === 1),
		isExplicitSet: true,
		isHeterogeneousArrayLiteral,
	};
}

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
		if (coerced.ok)
			validOutcomes.push({ state: 'value', value: hostTargetToRuntimeOperand(coerced) });
	}
	if (validOutcomes.length === 0) {
		return closedSet
			? makeTier1Constant([], hostOpts)
			: makeTier1Constant([{ state: 'host_vacuous' }]);
	}
	return makeTier1Constant(validOutcomes, hostOpts);
}
