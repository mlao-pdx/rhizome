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
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	resolveThisReference,
} from './host-reference';
import { parseFiniteJsonNumber, isExplicitlyTypedQueryProperty } from './property-assessment';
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
	| { readonly kind: 'duration'; readonly steps: readonly DurationStep[]; readonly raw: string };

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

	if (op === '+' || op === '-') {
		if (lv.kind === 'duration' && rv.kind === 'duration') {
			const sign = op === '-' ? -1 : 1;
			const nextSteps: DurationStep[] = [...lv.steps];
			for (let i = 0; i < rv.steps.length; i++) {
				const s = rv.steps[i]!;
				const signed = sign * s.amount;
				if (!Number.isSafeInteger(signed)) return { state: 'vacuous' };
				nextSteps.push({ amount: signed, unit: s.unit });
			}
			return {
				state: 'value',
				value: { kind: 'duration', steps: nextSteps, raw: `${lv.raw}${op}${rv.raw}` },
			};
		}
		if (rv.kind === 'duration') {
			const baseInt = coerceOutcomeValueToInterval(lv, timeZone);
			if (!baseInt) return { state: 'invalid' };
			const shifted = shiftDateIntervalBySteps(
				baseInt,
				rv.steps,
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
			const shifted = shiftDateIntervalBySteps(baseInt, lv.steps, 1, timeZone, memo);
			return shifted
				? {
						state: 'value',
						value: { kind: 'temporal', interval: shifted, raw: shifted.raw },
					}
				: { state: 'vacuous' };
		}
		if (op === '-' && lv.kind === 'duration') {
			return { state: 'vacuous' };
		}
		if (
			op === '-' &&
			(lv.kind === 'temporal' || rv.kind === 'temporal') &&
			coerceOutcomeValueToInterval(lv, timeZone) !== null &&
			coerceOutcomeValueToInterval(rv, timeZone) !== null
		) {
			return { state: 'vacuous' };
		}
	}

	const ln = coerceOutcomeValueToNumber(lv);
	const rn = coerceOutcomeValueToNumber(rv);
	if (ln === null || rn === null) {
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
	let singleDurationSteps: readonly DurationStep[] | null = null;
	if (outcomes.length === 1 && outcomes[0]!.state === 'value') {
		const v = outcomes[0]!.value;
		if (v.kind === 'number') singleNumber = v.value;
		else if (v.kind === 'temporal') singleInterval = v.interval;
		else if (v.kind === 'duration') singleDurationSteps = v.steps;
	}
	return {
		tier: 1,
		kind: 'constant',
		outcomes,
		singleNumber,
		singleInterval,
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

function isDurationExprAst(expr: QueryScalarExpr): boolean {
	return (
		expr.kind === 'duration' ||
		(expr.kind === 'binary' && isDurationExprAst(expr.lhs) && isDurationExprAst(expr.rhs))
	);
}

export function inferStaticPropTypeHint(
	expr: QueryScalarExpr,
	resolvedConfig: ResolvedEngineConfig,
	collectionCtx: ObjectCollectionName | null,
): ObsidianPropertyType | null {
	switch (expr.kind) {
		case 'boolean':
			return 'checkbox';
		case 'number':
			return 'number';
		case 'string':
		case 'wikilink':
			return 'text';
		case 'temporal':
			return 'datetime';
		case 'subject': {
			const s = expr.subject;
			if (s.kind === 'property') {
				return isExplicitlyTypedQueryProperty(s.key, resolvedConfig.propertyTypes)
					? resolveQueryPropertyType(s.key, resolvedConfig.propertyTypes)
					: null;
			}
			if (s.kind === 'classifier') {
				const sel = compileClassifierSelector(s.rawClassifier);
				if (!sel.ok) return null;
				const explicit = sel.selector.literalKeys.filter((lk) =>
					isExplicitlyTypedQueryProperty(lk.lowerKey, resolvedConfig.propertyTypes),
				);
				return explicit.length > 0 &&
					!selectorHasUnassignedKey(sel.selector, resolvedConfig.propertyTypes)
					? resolveQueryPropertyType(explicit[0]!.lowerKey, resolvedConfig.propertyTypes)
					: null;
			}
			if (s.kind === 'file_field') return FILE_SCALAR_FIELD_TYPES[s.field];
			if (s.kind === 'string_collection') return 'multitext';
			if (s.kind === 'collection_field')
				return OBJECT_COLLECTION_SCHEMAS[s.collection][s.field]?.propertyType ?? null;
			if (s.kind === 'item_field' && collectionCtx !== null)
				return OBJECT_COLLECTION_SCHEMAS[collectionCtx][s.field]?.propertyType ?? null;
			return null;
		}
		case 'binary':
			if (expr.operator === '*' || expr.operator === '/' || expr.operator === '%') {
				return 'number';
			}
			if (isDurationExprAst(expr.lhs) || isDurationExprAst(expr.rhs)) {
				return isDurationExprAst(expr) ? null : 'datetime';
			}
			return 'number';
		default:
			return null;
	}
}

export function compileScalarExpr(
	expr: QueryScalarExpr,
	expectedPropType: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	collectionCtx: ObjectCollectionName | null,
): CompiledScalarExpr {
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
		case 'duration':
			return makeTier1Constant([
				{
					state: 'value',
					value: {
						kind: 'duration',
						steps: [{ amount: expr.amount, unit: expr.unit }],
						raw: expr.raw,
					},
				},
			]);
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
			let lhsHint: ObsidianPropertyType | null = null;
			let rhsHint: ObsidianPropertyType | null = null;
			if (op === '*' || op === '/' || op === '%') {
				lhsHint = 'number';
				rhsHint = 'number';
			} else {
				const lDur = isDurationExprAst(expr.lhs);
				const rDur = isDurationExprAst(expr.rhs);
				if (rDur && !lDur) lhsHint = 'datetime';
				else if (op === '+' && lDur && !rDur) rhsHint = 'datetime';
				else if (!lDur && !rDur) {
					lhsHint = 'number';
					rhsHint = 'number';
				}
			}

			const compiledL = compileScalarExpr(
				expr.lhs,
				lhsHint,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
			);
			const compiledR = compileScalarExpr(
				expr.rhs,
				rhsHint,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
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
