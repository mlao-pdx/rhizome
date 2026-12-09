import {
	compileClassifierSelector,
	type CompiledClassifierSelector,
} from '../scanner/classifier-selector';
import {
	FILE_SCALAR_FIELD_TYPES,
	OBJECT_COLLECTION_SCHEMAS,
	type FileScalarFieldName,
	type ObjectCollectionName,
	type StringCollectionName,
} from './collection-schema';
import {
	addOrSubtractDurationSpans,
	divideDurationByNumber,
	divideDurationSpans,
	durationSpanFromStep,
	durationSpanToShiftSteps,
	type DurationSpanValue,
	scaleDurationSpan,
	subtractDateIntervals,
} from './duration-algebra';
import {
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	resolveThisReference,
} from './host-reference';
import { isExplicitlyTypedQueryProperty, parseFiniteJsonNumber } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import { selectorHasUnassignedKey } from './query-coercion-diagnostics';
import { hostTargetToRuntimeOperand, type RuntimeCoercibleOperand } from './target-coercion';
import { parseTemporalExpr } from './temporal';
import { shiftDateIntervalBySteps, type DurationStep } from './temporal-shift';
import type {
	DateInterval,
	NormalizedDocument,
	ObsidianPropertyType,
	QueryArithmeticOperator,
	QueryScalarExpr,
	QuerySubjectAST,
	ResolvedEngineConfig,
} from './types';

export type ScalarExprValue =
	| RuntimeCoercibleOperand
	| { readonly kind: 'duration'; readonly span: DurationSpanValue; readonly raw: string };

export type ScalarOutcome =
	| { readonly state: 'value'; readonly value: ScalarExprValue }
	| { readonly state: 'vacuous' }
	| { readonly state: 'invalid' }
	| { readonly state: 'host_vacuous' }
	| { readonly state: 'query_empty' };

export type CompiledSubjectPlan =
	| {
			readonly kind: 'property';
			readonly key: string;
			readonly propType: ObsidianPropertyType;
			readonly unassigned: boolean;
	  }
	| {
			readonly kind: 'classifier';
			readonly selector: CompiledClassifierSelector;
			readonly propType: ObsidianPropertyType;
			readonly wildcardKey: boolean;
			readonly unassigned: boolean;
	  }
	| {
			readonly kind: 'file_field';
			readonly field: FileScalarFieldName;
			readonly propType: ObsidianPropertyType;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
	  }
	| { readonly kind: 'string_collection'; readonly collection: StringCollectionName }
	| { readonly kind: 'object_collection'; readonly collection: ObjectCollectionName }
	| {
			readonly kind: 'collection_field';
			readonly collection: ObjectCollectionName;
			readonly field: string;
			readonly propType: ObsidianPropertyType;
			readonly isArray: boolean;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
	  }
	| {
			readonly kind: 'item_field';
			readonly field: string;
			readonly propType: ObsidianPropertyType;
			readonly nullable: boolean;
			readonly isArray: boolean;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
	  };

export type CompiledScalarExpr =
	| {
			readonly tier: 1;
			readonly kind: 'constant';
			readonly outcomes: readonly ScalarOutcome[];
			readonly singleNumber: number | null;
			readonly singleInterval: DateInterval | null;
			readonly singleDurationSpan: DurationSpanValue | null;
			readonly singleDurationSteps: readonly DurationStep[] | null;
			readonly closedWorldSubject: false;
	  }
	| {
			readonly tier: 2;
			readonly kind: 'query_ref';
			readonly queryName: string;
			readonly segments: readonly string[];
			readonly expectedPropType: ObsidianPropertyType | null;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
			readonly closedWorldSubject: false;
	  }
	| {
			readonly tier: 2;
			readonly kind: 'tier2_binary';
			readonly operator: QueryArithmeticOperator;
			readonly lhs: CompiledScalarExpr;
			readonly rhs: CompiledScalarExpr;
			readonly timeZone: string;
			readonly closedWorldSubject: false;
	  }
	| {
			readonly tier: 3;
			readonly kind: 'subject';
			readonly subject: CompiledSubjectPlan;
			readonly closedWorldSubject: boolean;
	  }
	| {
			readonly tier: 3;
			readonly kind: 'tier3_binary';
			readonly operator: QueryArithmeticOperator;
			readonly lhs: CompiledScalarExpr;
			readonly rhs: CompiledScalarExpr;
			readonly timeZone: string;
			readonly closedWorldSubject: boolean;
	  };

const MAX_COMBINED_OUTCOMES = 256;

function coerceOutcomeValueToNumber(val: ScalarExprValue): number | null {
	if (val.kind === 'number') return val.value;
	if (val.kind === 'text') return parseFiniteJsonNumber(val.value);
	return null;
}

function coerceOutcomeValueToInterval(val: ScalarExprValue, timeZone: string): DateInterval | null {
	if (val.kind === 'temporal') return val.interval;
	if (val.kind === 'text') {
		const p = parseTemporalExpr(val.value, {
			allowYearOnly: true,
			allowRelative: false,
			timeZone,
		});
		return p.ok ? p.interval : null;
	}
	if (
		val.kind === 'number' &&
		Number.isSafeInteger(val.value) &&
		val.value >= 1000 &&
		val.value <= 9999
	) {
		const p = parseTemporalExpr(String(val.value), {
			allowYearOnly: true,
			allowRelative: false,
			timeZone,
		});
		return p.ok ? p.interval : null;
	}
	return null;
}

function evalBinaryScalarPair(
	l: ScalarOutcome,
	op: QueryArithmeticOperator,
	r: ScalarOutcome,
	timeZone: string,
	memo?: Parameters<typeof shiftDateIntervalBySteps>[4],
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

	if (op === '%') {
		if (lv.kind === 'duration' || rv.kind === 'duration') {
			return { state: 'invalid' };
		}
	} else if (op === '*') {
		if (lv.kind === 'duration' && rv.kind === 'duration') {
			return { state: 'invalid' };
		}
		if (lv.kind === 'duration') {
			const rn = coerceOutcomeValueToNumber(rv);
			if (rn === null) return { state: 'invalid' };
			const scaled = scaleDurationSpan(lv.span, rn);
			return scaled
				? {
						state: 'value',
						value: { kind: 'duration', span: scaled, raw: `${lv.raw}*${String(rn)}` },
					}
				: { state: 'vacuous' };
		}
		if (rv.kind === 'duration') {
			const ln = coerceOutcomeValueToNumber(lv);
			if (ln === null) return { state: 'invalid' };
			const scaled = scaleDurationSpan(rv.span, ln);
			return scaled
				? {
						state: 'value',
						value: { kind: 'duration', span: scaled, raw: `${String(ln)}*${rv.raw}` },
					}
				: { state: 'vacuous' };
		}
	} else if (op === '/') {
		if (lv.kind === 'duration' && rv.kind === 'duration') {
			const ratio = divideDurationSpans(lv.span, rv.span);
			return ratio !== null
				? { state: 'value', value: { kind: 'number', value: ratio } }
				: { state: 'vacuous' };
		}
		if (lv.kind === 'duration') {
			const rn = coerceOutcomeValueToNumber(rv);
			if (rn === null) return { state: 'invalid' };
			if (rn === 0) return { state: 'vacuous' };
			const scaled = divideDurationByNumber(lv.span, rn);
			return scaled
				? {
						state: 'value',
						value: { kind: 'duration', span: scaled, raw: `${lv.raw}/${String(rn)}` },
					}
				: { state: 'vacuous' };
		}
		if (rv.kind === 'duration') {
			return { state: 'invalid' };
		}
	} else {
		// op === '+' || op === '-'
		if (lv.kind === 'duration' && rv.kind === 'duration') {
			const combined = addOrSubtractDurationSpans(lv.span, rv.span, op === '-' ? -1 : 1);
			return combined
				? {
						state: 'value',
						value: { kind: 'duration', span: combined, raw: `${lv.raw}${op}${rv.raw}` },
					}
				: { state: 'vacuous' };
		}
		if (rv.kind === 'duration') {
			const baseInt = coerceOutcomeValueToInterval(lv, timeZone);
			if (!baseInt) return { state: 'invalid' };
			const steps = durationSpanToShiftSteps(rv.span);
			if (!steps) return { state: 'vacuous' };
			const shifted = shiftDateIntervalBySteps(
				baseInt,
				steps,
				op === '-' ? -1 : 1,
				timeZone,
				memo,
			);
			return shifted
				? {
						state: 'value',
						value: { kind: 'temporal', interval: shifted, raw: shifted.raw },
					}
				: { state: 'vacuous' };
		}
		if (op === '+' && lv.kind === 'duration') {
			const baseInt = coerceOutcomeValueToInterval(rv, timeZone);
			if (!baseInt) return { state: 'invalid' };
			const steps = durationSpanToShiftSteps(lv.span);
			if (!steps) return { state: 'vacuous' };
			const shifted = shiftDateIntervalBySteps(baseInt, steps, 1, timeZone, memo);
			return shifted
				? {
						state: 'value',
						value: { kind: 'temporal', interval: shifted, raw: shifted.raw },
					}
				: { state: 'vacuous' };
		}
		if (op === '-' && lv.kind === 'duration') {
			return { state: 'invalid' };
		}
	}

	const ln = coerceOutcomeValueToNumber(lv);
	const rn = coerceOutcomeValueToNumber(rv);
	if (ln === null || rn === null) {
		if (op === '-') {
			const lInt = coerceOutcomeValueToInterval(lv, timeZone);
			const rInt = coerceOutcomeValueToInterval(rv, timeZone);
			if (lInt !== null && rInt !== null) {
				const span = subtractDateIntervals(lInt, rInt, timeZone, memo);
				return span
					? {
							state: 'value',
							value: {
								kind: 'duration',
								span,
								raw: `${lInt.raw}-${rInt.raw}`,
							},
						}
					: { state: 'vacuous' };
			}
		}
		return { state: 'invalid' };
	}
	if ((op === '/' || op === '%') && rn === 0) {
		return { state: 'vacuous' };
	}
	const res =
		op === '*'
			? ln * rn
			: op === '/'
				? ln / rn
				: op === '%'
					? ln % rn
					: op === '+'
						? ln + rn
						: ln - rn;
	if (!Number.isFinite(res)) {
		return { state: 'vacuous' };
	}
	return { state: 'value', value: { kind: 'number', value: res === 0 ? 0 : res } };
}

export function combineScalarOutcomes(
	left: readonly ScalarOutcome[],
	op: QueryArithmeticOperator,
	right: readonly ScalarOutcome[],
	timeZone: string,
	memo?: Parameters<typeof shiftDateIntervalBySteps>[4],
): readonly ScalarOutcome[] {
	if (left.length === 0 || right.length === 0) return [];
	const out: ScalarOutcome[] = [];
	for (let i = 0; i < left.length; i++) {
		for (let j = 0; j < right.length; j++) {
			out.push(evalBinaryScalarPair(left[i]!, op, right[j]!, timeZone, memo));
			if (out.length >= MAX_COMBINED_OUTCOMES) return out;
		}
	}
	return out;
}

function makeTier1Constant(outcomes: readonly ScalarOutcome[]): CompiledScalarExpr {
	let singleNumber: number | null = null;
	let singleInterval: DateInterval | null = null;
	let singleDurationSpan: DurationSpanValue | null = null;
	let singleDurationSteps: readonly DurationStep[] | null = null;
	if (outcomes.length === 1 && outcomes[0]!.state === 'value') {
		const v = outcomes[0]!.value;
		if (v.kind === 'number') singleNumber = v.value;
		else if (v.kind === 'temporal') singleInterval = v.interval;
		else if (v.kind === 'duration') {
			singleDurationSpan = v.span;
			singleDurationSteps = durationSpanToShiftSteps(v.span);
		}
	}
	return {
		tier: 1,
		kind: 'constant',
		outcomes,
		singleNumber,
		singleInterval,
		singleDurationSpan,
		singleDurationSteps,
		closedWorldSubject: false,
	};
}

export function compileSubjectPlan(
	subj: QuerySubjectAST,
	peerPropTypeHint: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	collectionCtx: ObjectCollectionName | null,
): { readonly subject: CompiledSubjectPlan; readonly closedWorld: boolean } {
	switch (subj.kind) {
		case 'property': {
			const unassigned = !isExplicitlyTypedQueryProperty(
				subj.key,
				resolvedConfig.propertyTypes,
			);
			const propType = unassigned
				? 'text'
				: resolveQueryPropertyType(subj.key, resolvedConfig.propertyTypes);
			return {
				subject: { kind: 'property', key: subj.key, propType, unassigned },
				closedWorld: false,
			};
		}
		case 'classifier': {
			const sel = compileClassifierSelector(subj.rawClassifier);
			if (!sel.ok) {
				throw new Error(`Invalid classifier "${subj.rawClassifier}" in plan.`);
			}
			const unassigned = selectorHasUnassignedKey(sel.selector, resolvedConfig.propertyTypes);
			const explicitKeys = sel.selector.literalKeys.filter((lk) =>
				isExplicitlyTypedQueryProperty(lk.lowerKey, resolvedConfig.propertyTypes),
			);
			let propType: ObsidianPropertyType = peerPropTypeHint ?? 'text';
			if (explicitKeys.length > 0) {
				propType = resolveQueryPropertyType(
					explicitKeys[0]!.lowerKey,
					resolvedConfig.propertyTypes,
				);
				for (let i = 1; i < explicitKeys.length; i++) {
					const t = resolveQueryPropertyType(
						explicitKeys[i]!.lowerKey,
						resolvedConfig.propertyTypes,
					);
					if (propType === 'date' && t === 'datetime') propType = 'datetime';
					else if (propType === 'text' && t === 'multitext') propType = 'multitext';
				}
			}
			return {
				subject: {
					kind: 'classifier',
					selector: sel.selector,
					propType,
					wildcardKey: sel.selector.hasWildcardKey,
					unassigned,
				},
				closedWorld: false,
			};
		}
		case 'file_field':
			return {
				subject: {
					kind: 'file_field',
					field: subj.field,
					propType: FILE_SCALAR_FIELD_TYPES[subj.field],
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				},
				closedWorld: true,
			};
		case 'string_collection':
			return {
				subject: { kind: 'string_collection', collection: subj.collection },
				closedWorld: true,
			};
		case 'object_collection':
			return {
				subject: { kind: 'object_collection', collection: subj.collection },
				closedWorld: true,
			};
		case 'collection_field': {
			const meta = OBJECT_COLLECTION_SCHEMAS[subj.collection][subj.field]!;
			return {
				subject: {
					kind: 'collection_field',
					collection: subj.collection,
					field: subj.field,
					propType: meta.propertyType,
					isArray: meta.isArray,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				},
				closedWorld: true,
			};
		}
		case 'item_field': {
			const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx!][subj.field]!;
			return {
				subject: {
					kind: 'item_field',
					field: subj.field,
					propType: meta.propertyType,
					nullable: meta.nullable,
					isArray: meta.isArray,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				},
				closedWorld: !meta.nullable,
			};
		}
	}
}

export type StaticExprDomainHint = 'number' | 'temporal' | 'duration' | 'checkbox' | 'text' | null;

export function exprCanProduceDuration(expr: QueryScalarExpr): boolean {
	if (expr.kind === 'duration') return true;
	if (expr.kind !== 'binary') return false;
	if (expr.operator === '%') return false;
	if (expr.operator === '-') return true;
	if (expr.operator === '/') return exprCanProduceDuration(expr.lhs);
	return exprCanProduceDuration(expr.lhs) || exprCanProduceDuration(expr.rhs);
}

export function classifyStaticScalarExprDomain(
	expr: QueryScalarExpr,
	resolvedConfig: ResolvedEngineConfig,
	collectionCtx: ObjectCollectionName | null,
): StaticExprDomainHint {
	switch (expr.kind) {
		case 'boolean':
			return 'checkbox';
		case 'number':
			return 'number';
		case 'string':
		case 'wikilink':
			return 'text';
		case 'temporal':
			return 'temporal';
		case 'duration':
			return 'duration';
		case 'subject': {
			const s = expr.subject;
			let pt: ObsidianPropertyType | null = null;
			if (s.kind === 'property') {
				pt = isExplicitlyTypedQueryProperty(s.key, resolvedConfig.propertyTypes)
					? resolveQueryPropertyType(s.key, resolvedConfig.propertyTypes)
					: null;
			} else if (s.kind === 'classifier') {
				const sel = compileClassifierSelector(s.rawClassifier);
				if (sel.ok) {
					const explicit = sel.selector.literalKeys.filter((lk) =>
						isExplicitlyTypedQueryProperty(lk.lowerKey, resolvedConfig.propertyTypes),
					);
					if (
						explicit.length > 0 &&
						!selectorHasUnassignedKey(sel.selector, resolvedConfig.propertyTypes)
					) {
						pt = resolveQueryPropertyType(
							explicit[0]!.lowerKey,
							resolvedConfig.propertyTypes,
						);
					}
				}
			} else if (s.kind === 'file_field') pt = FILE_SCALAR_FIELD_TYPES[s.field];
			else if (s.kind === 'string_collection') pt = 'multitext';
			else if (s.kind === 'collection_field')
				pt = OBJECT_COLLECTION_SCHEMAS[s.collection][s.field]?.propertyType ?? null;
			else if (s.kind === 'item_field' && collectionCtx !== null)
				pt = OBJECT_COLLECTION_SCHEMAS[collectionCtx][s.field]?.propertyType ?? null;
			if (pt === null) return null;
			if (pt === 'date' || pt === 'datetime') return 'temporal';
			if (pt === 'text' || pt === 'multitext') return 'text';
			return pt;
		}
		case 'binary': {
			const op = expr.operator;
			if (op === '%') return 'number';
			const L = classifyStaticScalarExprDomain(expr.lhs, resolvedConfig, collectionCtx);
			const R = classifyStaticScalarExprDomain(expr.rhs, resolvedConfig, collectionCtx);
			const lCanDur = exprCanProduceDuration(expr.lhs);
			const rCanDur = exprCanProduceDuration(expr.rhs);
			if (op === '*') {
				if (L === 'duration' || R === 'duration') return 'duration';
				if (!lCanDur && !rCanDur) return 'number';
				return null;
			}
			if (op === '/') {
				if (R === 'duration') return 'number';
				if (L === 'duration' && R === 'number') return 'duration';
				if (!lCanDur && !rCanDur) return 'number';
				return null;
			}
			if (op === '+') {
				if (L === 'duration' && R === 'duration') return 'duration';
				if (L === 'duration' || R === 'duration') return 'temporal';
				if (!lCanDur && !rCanDur) return 'number';
				return null;
			}
			// op === '-'
			if (L === 'duration' && R === 'duration') return 'duration';
			if (R === 'duration') return 'temporal';
			if (
				(L === 'temporal' && !rCanDur) ||
				(R === 'temporal' && !lCanDur && L !== 'duration')
			) {
				return 'duration';
			}
			if (L === 'number' && R === 'number') return 'number';
			return null;
		}
		default:
			return null;
	}
}

export function domainHintToPropType(dom: StaticExprDomainHint): ObsidianPropertyType | null {
	if (dom === 'number') return 'number';
	if (dom === 'temporal') return 'datetime';
	if (dom === 'checkbox') return 'checkbox';
	if (dom === 'text') return 'text';
	return null;
}

export function resolveBinaryChildDomainHints(
	op: QueryArithmeticOperator,
	lhs: QueryScalarExpr,
	rhs: QueryScalarExpr,
	expectedDomain: StaticExprDomainHint,
	resolvedConfig: ResolvedEngineConfig,
	collectionCtx: ObjectCollectionName | null,
): { readonly lDom: StaticExprDomainHint; readonly rDom: StaticExprDomainHint } {
	if (op === '%') return { lDom: 'number', rDom: 'number' };
	const L = classifyStaticScalarExprDomain(lhs, resolvedConfig, collectionCtx);
	const R = classifyStaticScalarExprDomain(rhs, resolvedConfig, collectionCtx);
	const lCanDur = exprCanProduceDuration(lhs);
	const rCanDur = exprCanProduceDuration(rhs);

	if (op === '*') {
		if (L === 'duration') return { lDom: 'duration', rDom: 'number' };
		if (R === 'duration') return { lDom: 'number', rDom: 'duration' };
		if (expectedDomain === 'duration') {
			if (lCanDur && !rCanDur) return { lDom: 'duration', rDom: 'number' };
			if (rCanDur && !lCanDur) return { lDom: 'number', rDom: 'duration' };
			return { lDom: null, rDom: null };
		}
		if (expectedDomain === 'number' || (!lCanDur && !rCanDur)) {
			return { lDom: 'number', rDom: 'number' };
		}
		return { lDom: null, rDom: null };
	}

	if (op === '/') {
		if (R === 'duration') return { lDom: 'duration', rDom: 'duration' };
		if (L === 'duration') {
			const rDom: StaticExprDomainHint =
				expectedDomain === 'duration' || !rCanDur
					? 'number'
					: expectedDomain === 'number'
						? 'duration'
						: null;
			return { lDom: 'duration', rDom };
		}
		if (expectedDomain === 'duration') return { lDom: 'duration', rDom: 'number' };
		if (!lCanDur && !rCanDur) return { lDom: 'number', rDom: 'number' };
		return { lDom: null, rDom: null };
	}

	if (op === '+') {
		if (L === 'duration' && R === 'duration') return { lDom: 'duration', rDom: 'duration' };
		if (R === 'duration' || (expectedDomain === 'temporal' && rCanDur && !lCanDur)) {
			return {
				lDom: expectedDomain === 'duration' ? 'duration' : 'temporal',
				rDom: 'duration',
			};
		}
		if (L === 'duration' || (expectedDomain === 'temporal' && lCanDur && !rCanDur)) {
			return {
				lDom: 'duration',
				rDom: expectedDomain === 'duration' ? 'duration' : 'temporal',
			};
		}
		if (expectedDomain === 'duration') return { lDom: 'duration', rDom: 'duration' };
		if (!lCanDur && !rCanDur) return { lDom: 'number', rDom: 'number' };
		return { lDom: null, rDom: null };
	}

	// op === '-'
	if (L === 'duration' && R === 'duration') return { lDom: 'duration', rDom: 'duration' };
	if (R === 'duration' || (expectedDomain === 'temporal' && rCanDur && !lCanDur)) {
		return { lDom: expectedDomain === 'duration' ? 'duration' : 'temporal', rDom: 'duration' };
	}
	if ((L === 'temporal' && !rCanDur) || (R === 'temporal' && !lCanDur && L !== 'duration')) {
		return { lDom: 'temporal', rDom: 'temporal' };
	}
	if (expectedDomain === 'duration' && !lCanDur && !rCanDur) {
		return { lDom: 'temporal', rDom: 'temporal' };
	}
	if (expectedDomain === 'number' || (L === 'number' && R === 'number')) {
		return { lDom: 'number', rDom: 'number' };
	}
	return { lDom: null, rDom: null };
}

export function inferStaticPropTypeHint(
	expr: QueryScalarExpr,
	resolvedConfig: ResolvedEngineConfig,
	collectionCtx: ObjectCollectionName | null,
): ObsidianPropertyType | null {
	return domainHintToPropType(
		classifyStaticScalarExprDomain(expr, resolvedConfig, collectionCtx),
	);
}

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
				{ state: 'value', value: { kind: 'number', value: expr.value } },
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
			const res = resolveThisReference(hostDoc, expr.segments);
			if (!res.resolved || res.values.length === 0) {
				return makeTier1Constant([{ state: 'host_vacuous' }]);
			}
			if (expectedPropType === null) {
				const outcomes: ScalarOutcome[] = res.values.map((v) => ({
					state: 'value',
					value: hostTargetToRuntimeOperand(
						coerceHostScalarForUnassignedProperty(v, resolvedConfig.timeZone),
					),
				}));
				return makeTier1Constant(outcomes);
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
				return makeTier1Constant([{ state: 'host_vacuous' }]);
			}
			return makeTier1Constant(validOutcomes);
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
				closedWorldSubject:
					(compiledL.closedWorldSubject && compiledR.tier === 1) ||
					(compiledR.closedWorldSubject && compiledL.tier === 1) ||
					(compiledL.closedWorldSubject && compiledR.closedWorldSubject),
			};
		}
	}
}
