import type { ObjectCollectionName } from './collection-schema';
import { durationSpanFromStep } from './duration-algebra';
import {
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	isClosedWorldStringCollectionSegments,
	resolveThisReference,
} from './host-reference';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import { combineScalarOutcomes, makeTier1Constant } from './scalar-expr-combine';
import { compileArrayScalarExpr, compileRangeScalarExpr } from './scalar-expr-range-array';
import { compileUncertainScalarExpr } from './scalar-expr-uncertain-spec-builder';
import {
	type CompiledScalarExpr,
	type CompiledSubjectPlan,
	MAX_COMBINED_OUTCOMES,
	type ScalarExprValue,
	type ScalarOutcome,
	type StaticExprDomainHint,
} from './scalar-expr-plan-types';
import {
	classifyStaticScalarExprDomain,
	domainHintToPropType,
	exprCanProduceDuration,
	inferStaticPropTypeHint,
	resolveBinaryChildDomainHints,
} from './scalar-expr-static-domain';
import { compileSubjectPlan } from './scalar-expr-subject-plan';
import { hostTargetToRuntimeOperand } from './target-coercion';
import { parseTemporalExpr } from './temporal';
import type {
	NormalizedDocument,
	ObsidianPropertyType,
	QueryScalarExpr,
	ResolvedEngineConfig,
} from './types';

export {
	classifyStaticScalarExprDomain,
	combineScalarOutcomes,
	type CompiledScalarExpr,
	type CompiledSubjectPlan,
	compileSubjectPlan,
	domainHintToPropType,
	exprCanProduceDuration,
	inferStaticPropTypeHint,
	MAX_COMBINED_OUTCOMES,
	resolveBinaryChildDomainHints,
	type ScalarExprValue,
	type ScalarOutcome,
	type StaticExprDomainHint,
};

export function compileScalarExpr(
	expr: QueryScalarExpr,
	expectedPropType: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	collectionCtx: ObjectCollectionName | null,
	expectedDomainOverride?: StaticExprDomainHint,
): CompiledScalarExpr {
	const activeDomain: StaticExprDomainHint =
		expectedDomainOverride !== undefined
			? expectedDomainOverride
			: expectedPropType === 'date' || expectedPropType === 'datetime'
				? 'temporal'
				: expectedPropType === 'multitext'
					? 'text'
					: expectedPropType;
	switch (expr.kind) {
		case 'null':
			return makeTier1Constant([{ state: 'vacuous' }]);
		case 'boolean':
			return makeTier1Constant([
				{ state: 'value', value: { kind: 'checkbox', value: expr.value } },
			]);
		case 'number':
			if (
				(expectedPropType === 'date' || expectedPropType === 'datetime') &&
				/^\d{4}$/.test(expr.raw)
			) {
				const parsed = parseTemporalExpr(expr.raw, {
					allowYearOnly: true,
					allowRelative: true,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				});
				if (!parsed.ok) {
					throw new Error(`Invalid temporal year "${expr.raw}" reached execution plan.`);
				}
				return makeTier1Constant([
					{
						state: 'value',
						value: { kind: 'temporal', interval: parsed.interval, raw: expr.raw },
					},
				]);
			}
			return makeTier1Constant([
				{
					state: 'value',
					value: {
						kind: 'number',
						value: expr.value,
						...(expr.isPercent ? { isPercent: true } : {}),
					},
				},
			]);
		case 'string':
			return makeTier1Constant([
				{ state: 'value', value: { kind: 'text', value: expr.value } },
			]);
		case 'wikilink':
			return makeTier1Constant([
				{ state: 'value', value: { kind: 'text', value: expr.target } },
			]);
		case 'duration': {
			const span = durationSpanFromStep(expr.amount, expr.unit);
			if (!span) return makeTier1Constant([{ state: 'vacuous' }]);
			return makeTier1Constant([
				{
					state: 'value',
					value: {
						kind: 'duration',
						span,
						raw: expr.raw,
					},
				},
			]);
		}
		case 'temporal': {
			const parsed = parseTemporalExpr(expr.raw, {
				allowYearOnly: true,
				allowRelative: true,
				timeZone: resolvedConfig.timeZone,
				referenceTimeMs,
			});
			if (!parsed.ok) {
				throw new Error(`Invalid temporal literal "${expr.raw}" reached execution plan.`);
			}
			return makeTier1Constant([
				{
					state: 'value',
					value: { kind: 'temporal', interval: parsed.interval, raw: expr.raw },
				},
			]);
		}
		case 'regex':
			throw new Error(`Regex literal "${expr.raw}" must be compiled as matches pattern.`);
		case 'this': {
			if (!hostDoc) return makeTier1Constant([{ state: 'host_vacuous' }]);
			const closedSet = isClosedWorldStringCollectionSegments(expr.segments);
			const isHostMultitext =
				expr.segments.length === 2 &&
				expr.segments[0]!.toLowerCase() === 'properties' &&
				isExplicitlyTypedQueryProperty(
					expr.segments[1]!.toLowerCase(),
					resolvedConfig.propertyTypes,
				) &&
				resolveQueryPropertyType(
					expr.segments[1]!.toLowerCase(),
					resolvedConfig.propertyTypes,
				) === 'multitext';
			const res = resolveThisReference(hostDoc, expr.segments);
			if (!res.resolved || res.values.length === 0) {
				if (closedSet) {
					return makeTier1Constant([], {
						isCollection: true,
						closedWorldSubject: true,
					});
				}
				return makeTier1Constant([{ state: 'host_vacuous' }]);
			}
			const hostOpts = {
				isCollection: closedSet || isHostMultitext,
				closedWorldSubject: closedSet,
			};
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
					validOutcomes.push({
						state: 'value',
						value: hostTargetToRuntimeOperand(coerced),
					});
				}
			}
			if (validOutcomes.length === 0) {
				if (closedSet) {
					return makeTier1Constant([], hostOpts);
				}
				return makeTier1Constant([{ state: 'host_vacuous' }]);
			}
			return makeTier1Constant(validOutcomes, hostOpts);
		}
		case 'query':
			return {
				tier: 2,
				kind: 'query_ref',
				queryName: expr.queryName,
				segments: expr.segments,
				expectedPropType,
				timeZone: resolvedConfig.timeZone,
				referenceTimeMs,
				closedWorldSubject: false,
			};
		case 'subject': {
			const compiled = compileSubjectPlan(
				expr.subject,
				expectedPropType,
				resolvedConfig,
				referenceTimeMs,
				collectionCtx,
			);
			return {
				tier: 3,
				kind: 'subject',
				subject: compiled.subject,
				closedWorldSubject: compiled.closedWorld,
			};
		}
		case 'binary': {
			const op = expr.operator;
			const { lDom, rDom } = resolveBinaryChildDomainHints(
				op,
				expr.lhs,
				expr.rhs,
				activeDomain,
				resolvedConfig,
				collectionCtx,
			);
			const lhsHint = domainHintToPropType(lDom);
			const rhsHint = domainHintToPropType(rDom);

			const compiledL = compileScalarExpr(
				expr.lhs,
				lhsHint,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
				lDom,
			);
			const compiledR = compileScalarExpr(
				expr.rhs,
				rhsHint,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
				rDom,
			);

			if (compiledL.tier === 1 && compiledR.tier === 1) {
				const folded = combineScalarOutcomes(
					compiledL.outcomes,
					op,
					compiledR.outcomes,
					resolvedConfig.timeZone,
					undefined,
					referenceTimeMs,
				);
				return makeTier1Constant(folded);
			}
			if (compiledL.tier <= 2 && compiledR.tier <= 2) {
				return {
					tier: 2,
					kind: 'tier2_binary',
					operator: op,
					lhs: compiledL,
					rhs: compiledR,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
					closedWorldSubject: false,
				};
			}
			return {
				tier: 3,
				kind: 'tier3_binary',
				operator: op,
				lhs: compiledL,
				rhs: compiledR,
				timeZone: resolvedConfig.timeZone,
				referenceTimeMs,
				closedWorldSubject:
					(compiledL.closedWorldSubject && compiledR.tier === 1) ||
					(compiledR.closedWorldSubject && compiledL.tier === 1) ||
					(compiledL.closedWorldSubject && compiledR.closedWorldSubject),
			};
		}
		case 'range':
			return compileRangeScalarExpr(
				expr,
				expectedPropType,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
				activeDomain,
				compileScalarExpr,
			);
		case 'array':
			return compileArrayScalarExpr(
				expr,
				expectedPropType,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
				compileScalarExpr,
			);
		case 'uncertain':
			return compileUncertainScalarExpr(
				expr,
				expectedPropType,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
				activeDomain,
				compileScalarExpr,
			);
	}
}
