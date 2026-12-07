import { compileClassifierSelector } from '../scanner/classifier-selector';
import {
	FILE_SCALAR_FIELD_TYPES,
	getObjectCollectionItems,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import {
	classifyEmptyComparisonLowering,
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRegexMatch,
	evalRuntimeValueEpistemic,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	fromBoolean2VL,
	not4VL,
	reduceElementTruths4VL,
	reduceOpenWorldEntries4VL,
	type Truth4VL,
} from './epistemic-4vl';
import { coerceQueryScalarsForProperty, resolveQueryScalarValues } from './graph-evaluator';
import {
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	resolveThisReference,
} from './host-reference';
import { getInternalFileEpochMs } from './metadata-normalizer';
import { isExplicitlyTypedQueryProperty, parseFiniteJsonNumber } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import { selectorHasUnassignedKey } from './query-coercion-diagnostics';
import {
	compareRuntimeOperands4VL,
	entryToRuntimeOperand,
	hostTargetToRuntimeOperand,
	stringifyRuntimeOperand,
	type RuntimeCoercibleOperand,
} from './target-coercion';
import { parseTemporalExpr } from './temporal';
import { shiftDateIntervalBySteps, type DurationStep } from './temporal-shift';
import type {
	DateInterval,
	NormalizedDocument,
	ObsidianPropertyType,
	PredicateNode,
	QueryScalarExpr,
	QuerySubjectAST,
	ResolvedEngineConfig,
	TypedPropertyValue,
} from './types';

type OracleValue =
	| RuntimeCoercibleOperand
	| { readonly kind: 'duration'; readonly steps: readonly DurationStep[]; readonly raw: string };

type OracleOutcome =
	| { readonly state: 'value'; readonly value: OracleValue }
	| { readonly state: 'vacuous' }
	| { readonly state: 'invalid' }
	| { readonly state: 'host_vacuous' }
	| { readonly state: 'query_empty' };

function toOracleTypedEntries(
	raw: unknown,
	propType: ObsidianPropertyType,
	timeZone: string,
	referenceTimeMs: number,
): TypedPropertyValue[] {
	if (raw === null || raw === undefined || raw === '') return [{ kind: 'null' }];
	if (Array.isArray(raw)) {
		if (raw.length === 0) return [{ kind: 'null' }];
		return raw.flatMap((el) => toOracleTypedEntries(el, propType, timeZone, referenceTimeMs));
	}
	if (propType === 'checkbox') {
		return typeof raw === 'boolean'
			? [{ kind: 'checkbox', value: raw, raw: String(raw) }]
			: [{ kind: 'null' }];
	}
	if (propType === 'number') {
		return typeof raw === 'number' && Number.isFinite(raw)
			? [{ kind: 'number', value: raw, raw: String(raw) }]
			: [{ kind: 'null' }];
	}
	if (propType === 'date' || propType === 'datetime') {
		if (typeof raw !== 'string') return [{ kind: 'null' }];
		const p = parseTemporalExpr(raw, {
			allowYearOnly: false,
			allowRelative: false,
			timeZone,
			referenceTimeMs,
		});
		return p.ok ? [{ kind: propType, interval: p.interval, raw }] : [{ kind: 'null' }];
	}
	return typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean'
		? [{ kind: 'text', value: String(raw) }]
		: [{ kind: 'null' }];
}

function isDurationAst(expr: QueryScalarExpr): boolean {
	return (
		expr.kind === 'duration' ||
		(expr.kind === 'binary' && isDurationAst(expr.lhs) && isDurationAst(expr.rhs))
	);
}

function oracleStaticTypeHint(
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
			if (expr.operator === '*' || expr.operator === '/' || expr.operator === '%')
				return 'number';
			if (isDurationAst(expr.lhs) || isDurationAst(expr.rhs))
				return isDurationAst(expr) ? null : 'datetime';
			return 'number';
		default:
			return null;
	}
}

function resolveOracleSubjectEntries(
	subject: QuerySubjectAST,
	doc: NormalizedDocument,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	collectionCtx: ObjectCollectionName | null,
	activeItem: Record<string, unknown> | null,
	peerTypeHint: ObsidianPropertyType | null,
): {
	readonly entries: TypedPropertyValue[];
	readonly hasOcc: boolean;
	readonly closedWorld: boolean;
	readonly propType: ObsidianPropertyType;
	readonly unassigned: boolean;
} {
	if (subject.kind === 'property') {
		const unassigned = !isExplicitlyTypedQueryProperty(
			subject.key,
			resolvedConfig.propertyTypes,
		);
		const propType = unassigned
			? 'text'
			: resolveQueryPropertyType(subject.key, resolvedConfig.propertyTypes);
		const occs = filterOccurrencesByKey(doc.propertyOccurrences, subject.key);
		return {
			entries: occs.flatMap((o) => o.typedValues),
			hasOcc: occs.length > 0,
			closedWorld: false,
			propType,
			unassigned,
		};
	}
	if (subject.kind === 'classifier') {
		const sel = compileClassifierSelector(subject.rawClassifier);
		if (!sel.ok) {
			return {
				entries: [],
				hasOcc: false,
				closedWorld: false,
				propType: 'text',
				unassigned: false,
			};
		}
		const unassigned = selectorHasUnassignedKey(sel.selector, resolvedConfig.propertyTypes);
		const explicit = sel.selector.literalKeys.filter((lk) =>
			isExplicitlyTypedQueryProperty(lk.lowerKey, resolvedConfig.propertyTypes),
		);
		let propType: ObsidianPropertyType = peerTypeHint ?? 'text';
		if (explicit.length > 0) {
			propType = resolveQueryPropertyType(
				explicit[0]!.lowerKey,
				resolvedConfig.propertyTypes,
			);
			for (const lk of explicit) {
				const t = resolveQueryPropertyType(lk.lowerKey, resolvedConfig.propertyTypes);
				if (propType === 'date' && t === 'datetime') propType = 'datetime';
				else if (propType === 'text' && t === 'multitext') propType = 'multitext';
			}
		}
		const occs = filterOccurrencesBySelector(doc.propertyOccurrences, sel.selector);
		const entries = occs.flatMap((o) =>
			o.typedValues.filter(
				(tv) =>
					!(
						sel.selector.hasWildcardKey &&
						tv.kind === 'invalid' &&
						tv.expectedType !== propType
					),
			),
		);
		return { entries, hasOcc: occs.length > 0, closedWorld: false, propType, unassigned };
	}
	if (subject.kind === 'string_collection') {
		return {
			entries: doc[subject.collection].map((s) => ({ kind: 'text', value: s })),
			hasOcc: true,
			closedWorld: true,
			propType: 'multitext',
			unassigned: false,
		};
	}
	if (subject.kind === 'object_collection') {
		return {
			entries: [],
			hasOcc: true,
			closedWorld: true,
			propType: 'text',
			unassigned: false,
		};
	}
	if (subject.kind === 'file_field') {
		const propType = FILE_SCALAR_FIELD_TYPES[subject.field];
		const rawVal = doc.file[subject.field];
		const epochs =
			subject.field === 'created' || subject.field === 'modified'
				? getInternalFileEpochMs(doc.file)
				: undefined;
		const entries: TypedPropertyValue[] =
			epochs !== undefined
				? [
						{
							kind: 'datetime',
							interval: {
								start: subject.field === 'created' ? epochs.ctime : epochs.mtime,
								end:
									(subject.field === 'created' ? epochs.ctime : epochs.mtime) + 1,
								grain: 'ms',
								raw: String(rawVal),
							},
							raw: String(rawVal),
						},
					]
				: toOracleTypedEntries(rawVal, propType, resolvedConfig.timeZone, referenceTimeMs);
		return { entries, hasOcc: true, closedWorld: true, propType, unassigned: false };
	}
	if (subject.kind === 'collection_field') {
		const meta = OBJECT_COLLECTION_SCHEMAS[subject.collection][subject.field]!;
		const items = getObjectCollectionItems(doc, subject.collection);
		const entries: TypedPropertyValue[] = [];
		for (const it of items) {
			const v = it[subject.field];
			if (v === null || v === undefined || v === '') continue;
			for (const tv of toOracleTypedEntries(
				v,
				meta.propertyType,
				resolvedConfig.timeZone,
				referenceTimeMs,
			)) {
				if (tv.kind !== 'null') entries.push(tv);
			}
		}
		return {
			entries,
			hasOcc: true,
			closedWorld: true,
			propType: meta.propertyType,
			unassigned: false,
		};
	}
	const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx!][subject.field]!;
	const itemVal = activeItem ? activeItem[subject.field] : undefined;
	return {
		entries: toOracleTypedEntries(
			itemVal,
			meta.propertyType,
			resolvedConfig.timeZone,
			referenceTimeMs,
		),
		hasOcc: true,
		closedWorld: !meta.nullable,
		propType: meta.propertyType,
		unassigned: false,
	};
}

function oracleEvalScalarExpr(
	expr: QueryScalarExpr,
	expectedType: ObsidianPropertyType | null,
	doc: NormalizedDocument,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	priorQueryDocs: ReadonlyMap<string, readonly NormalizedDocument[]> | undefined,
	collectionCtx: ObjectCollectionName | null,
	activeItem: Record<string, unknown> | null,
): { readonly outcomes: readonly OracleOutcome[]; readonly closedWorld: boolean } {
	switch (expr.kind) {
		case 'null':
			return { outcomes: [{ state: 'vacuous' }], closedWorld: false };
		case 'boolean':
			return {
				outcomes: [{ state: 'value', value: { kind: 'checkbox', value: expr.value } }],
				closedWorld: false,
			};
		case 'number':
			if (
				(expectedType === 'date' || expectedType === 'datetime') &&
				/^\d{4}$/.test(expr.raw)
			) {
				const p = parseTemporalExpr(expr.raw, {
					allowYearOnly: true,
					allowRelative: true,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				});
				if (p.ok) {
					return {
						outcomes: [
							{
								state: 'value',
								value: { kind: 'temporal', interval: p.interval, raw: expr.raw },
							},
						],
						closedWorld: false,
					};
				}
			}
			return {
				outcomes: [{ state: 'value', value: { kind: 'number', value: expr.value } }],
				closedWorld: false,
			};
		case 'string':
			return {
				outcomes: [{ state: 'value', value: { kind: 'text', value: expr.value } }],
				closedWorld: false,
			};
		case 'wikilink':
			return {
				outcomes: [{ state: 'value', value: { kind: 'text', value: expr.target } }],
				closedWorld: false,
			};
		case 'duration':
			return {
				outcomes: [
					{
						state: 'value',
						value: {
							kind: 'duration',
							steps: [{ amount: expr.amount, unit: expr.unit }],
							raw: expr.raw,
						},
					},
				],
				closedWorld: false,
			};
		case 'temporal': {
			const p = parseTemporalExpr(expr.raw, {
				allowYearOnly: true,
				allowRelative: true,
				timeZone: resolvedConfig.timeZone,
				referenceTimeMs,
			});
			return p.ok
				? {
						outcomes: [
							{
								state: 'value',
								value: { kind: 'temporal', interval: p.interval, raw: expr.raw },
							},
						],
						closedWorld: false,
					}
				: { outcomes: [{ state: 'invalid' }], closedWorld: false };
		}
		case 'regex':
			return { outcomes: [{ state: 'invalid' }], closedWorld: false };
		case 'this': {
			if (!hostDoc) return { outcomes: [{ state: 'host_vacuous' }], closedWorld: false };
			const res = resolveThisReference(hostDoc, expr.segments);
			if (!res.resolved || res.values.length === 0) {
				return { outcomes: [{ state: 'host_vacuous' }], closedWorld: false };
			}
			if (expectedType === null) {
				return {
					outcomes: res.values.map((v) => ({
						state: 'value',
						value: hostTargetToRuntimeOperand(
							coerceHostScalarForUnassignedProperty(v, resolvedConfig.timeZone),
						),
					})),
					closedWorld: false,
				};
			}
			const valid: OracleOutcome[] = [];
			for (const v of res.values) {
				const c = coerceHostScalarForProperty(
					v,
					expectedType,
					resolvedConfig.timeZone,
					referenceTimeMs,
				);
				if (c.ok) valid.push({ state: 'value', value: hostTargetToRuntimeOperand(c) });
			}
			return {
				outcomes: valid.length > 0 ? valid : [{ state: 'host_vacuous' }],
				closedWorld: false,
			};
		}
		case 'query': {
			const scalars = resolveQueryScalarValues(
				priorQueryDocs?.get(expr.queryName),
				expr.segments,
			);
			const coerced = coerceQueryScalarsForProperty(
				scalars,
				expectedType ?? 'text',
				resolvedConfig.timeZone,
				referenceTimeMs,
				expectedType === null,
			);
			return {
				outcomes:
					coerced.length === 0
						? [{ state: 'query_empty' }]
						: coerced.map((c) => ({
								state: 'value',
								value: hostTargetToRuntimeOperand(c),
							})),
				closedWorld: false,
			};
		}
		case 'subject': {
			const sub = resolveOracleSubjectEntries(
				expr.subject,
				doc,
				resolvedConfig,
				referenceTimeMs,
				collectionCtx,
				activeItem,
				expectedType,
			);
			const out: OracleOutcome[] = [];
			for (const e of sub.entries) {
				if (e.kind === 'null') {
					if (!sub.closedWorld) out.push({ state: 'vacuous' });
				} else if (e.kind === 'invalid') {
					if (!sub.closedWorld) out.push({ state: 'invalid' });
				} else {
					out.push({ state: 'value', value: entryToRuntimeOperand(e) });
				}
			}
			if (!sub.closedWorld && out.length === 0) out.push({ state: 'vacuous' });
			return { outcomes: out, closedWorld: sub.closedWorld };
		}
		case 'binary': {
			const op = expr.operator;
			const lDur = isDurationAst(expr.lhs);
			const rDur = isDurationAst(expr.rhs);
			const lHint: ObsidianPropertyType | null =
				op === '*' || op === '/' || op === '%'
					? 'number'
					: rDur && !lDur
						? 'datetime'
						: !lDur && !rDur
							? 'number'
							: null;
			const rHint: ObsidianPropertyType | null =
				op === '*' || op === '/' || op === '%'
					? 'number'
					: op === '+' && lDur && !rDur
						? 'datetime'
						: !lDur && !rDur
							? 'number'
							: null;
			const L = oracleEvalScalarExpr(
				expr.lhs,
				lHint,
				doc,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				priorQueryDocs,
				collectionCtx,
				activeItem,
			);
			const R = oracleEvalScalarExpr(
				expr.rhs,
				rHint,
				doc,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				priorQueryDocs,
				collectionCtx,
				activeItem,
			);
			if (L.outcomes.length === 0 || R.outcomes.length === 0) {
				return { outcomes: [], closedWorld: L.closedWorld || R.closedWorld };
			}
			const combined: OracleOutcome[] = [];
			for (const lo of L.outcomes) {
				for (const ro of R.outcomes) {
					combined.push(oracleCombinePair(lo, op, ro, resolvedConfig.timeZone));
					if (combined.length >= 256) break;
				}
				if (combined.length >= 256) break;
			}
			return {
				outcomes: combined,
				closedWorld: L.closedWorld || R.closedWorld,
			};
		}
	}
}

function oracleToInterval(val: OracleValue, timeZone: string): DateInterval | null {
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

function oracleCombinePair(
	l: OracleOutcome,
	op: '*' | '/' | '%' | '+' | '-',
	r: OracleOutcome,
	timeZone: string,
): OracleOutcome {
	if (l.state === 'host_vacuous' || r.state === 'host_vacuous') return { state: 'host_vacuous' };
	if (l.state === 'query_empty' || r.state === 'query_empty') return { state: 'query_empty' };
	if (l.state === 'invalid' || r.state === 'invalid') return { state: 'invalid' };
	if (l.state === 'vacuous' || r.state === 'vacuous') return { state: 'vacuous' };

	if (op === '+' || op === '-') {
		if (l.value.kind === 'duration' && r.value.kind === 'duration') {
			const sign = op === '-' ? -1 : 1;
			const steps: DurationStep[] = [...l.value.steps];
			for (const s of r.value.steps) {
				const signed = sign * s.amount;
				if (!Number.isSafeInteger(signed)) return { state: 'vacuous' };
				steps.push({ amount: signed, unit: s.unit });
			}
			return {
				state: 'value',
				value: { kind: 'duration', steps, raw: `${l.value.raw}${op}${r.value.raw}` },
			};
		}
		if (r.value.kind === 'duration') {
			const base = oracleToInterval(l.value, timeZone);
			if (!base) return { state: 'invalid' };
			const shifted = shiftDateIntervalBySteps(
				base,
				r.value.steps,
				op === '-' ? -1 : 1,
				timeZone,
			);
			return shifted
				? {
						state: 'value',
						value: { kind: 'temporal', interval: shifted, raw: shifted.raw },
					}
				: { state: 'vacuous' };
		}
		if (op === '+' && l.value.kind === 'duration') {
			const base = oracleToInterval(r.value, timeZone);
			if (!base) return { state: 'invalid' };
			const shifted = shiftDateIntervalBySteps(base, l.value.steps, 1, timeZone);
			return shifted
				? {
						state: 'value',
						value: { kind: 'temporal', interval: shifted, raw: shifted.raw },
					}
				: { state: 'vacuous' };
		}
		if (op === '-' && l.value.kind === 'duration') {
			return { state: 'vacuous' };
		}
		if (
			op === '-' &&
			(l.value.kind === 'temporal' || r.value.kind === 'temporal') &&
			oracleToInterval(l.value, timeZone) !== null &&
			oracleToInterval(r.value, timeZone) !== null
		) {
			return { state: 'vacuous' };
		}
	}

	const ln =
		l.value.kind === 'number'
			? l.value.value
			: l.value.kind === 'text'
				? parseFiniteJsonNumber(l.value.value)
				: null;
	const rn =
		r.value.kind === 'number'
			? r.value.value
			: r.value.kind === 'text'
				? parseFiniteJsonNumber(r.value.value)
				: null;
	if (ln === null || rn === null) return { state: 'invalid' };
	if ((op === '/' || op === '%') && rn === 0) return { state: 'vacuous' };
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
	if (!Number.isFinite(res)) return { state: 'vacuous' };
	return { state: 'value', value: { kind: 'number', value: res === 0 ? 0 : res } };
}

export function oracleEvalPredicateNode4VL(
	node: PredicateNode,
	doc: NormalizedDocument,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	priorQueryDocs: ReadonlyMap<string, readonly NormalizedDocument[]> | undefined,
	collectionCtx: ObjectCollectionName | null,
	activeItem: Record<string, unknown> | null,
): Truth4VL {
	const { predicate } = node;

	if (predicate.kind === 'bare' || predicate.kind === 'epistemic') {
		const subj = predicate.subject;
		if (subj.kind === 'object_collection') {
			const items = getObjectCollectionItems(doc, subj.collection);
			return predicate.kind === 'bare'
				? fromBoolean2VL(items.length > 0)
				: evalClosedWorldCollectionEpistemic(
						items.length,
						predicate.state,
						predicate.negated,
					);
		}
		if (subj.kind === 'string_collection') {
			const arr = doc[subj.collection];
			return predicate.kind === 'bare'
				? fromBoolean2VL(arr.length > 0)
				: evalClosedWorldCollectionEpistemic(
						arr.length,
						predicate.state,
						predicate.negated,
					);
		}
		if (subj.kind === 'file_field') {
			const rawVal = doc.file[subj.field];
			return predicate.kind === 'bare'
				? fromBoolean2VL(rawVal !== '' && rawVal !== 0)
				: evalRuntimeValueEpistemic(rawVal, true, predicate.state, predicate.negated);
		}
		if (subj.kind === 'item_field' && predicate.kind === 'epistemic') {
			const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx!][subj.field]!;
			const itemVal = activeItem ? activeItem[subj.field] : undefined;
			if (meta.isArray && Array.isArray(itemVal)) {
				return evalClosedWorldCollectionEpistemic(
					itemVal.length,
					predicate.state,
					predicate.negated,
				);
			}
			return evalRuntimeValueEpistemic(itemVal, true, predicate.state, predicate.negated);
		}
		const resolved = resolveOracleSubjectEntries(
			subj,
			doc,
			resolvedConfig,
			referenceTimeMs,
			collectionCtx,
			activeItem,
			null,
		);
		if (subj.kind === 'collection_field') {
			return predicate.kind === 'bare'
				? fromBoolean2VL(
						resolved.entries.some((e) =>
							e.kind === 'checkbox' ? e.value === true : true,
						),
					)
				: evalClosedWorldCollectionEpistemic(
						resolved.entries.length,
						predicate.state,
						predicate.negated,
					);
		}
		if (predicate.kind === 'bare') {
			return resolved.closedWorld
				? fromBoolean2VL(
						resolved.entries.some(
							(e) =>
								e.kind !== 'null' &&
								e.kind !== 'invalid' &&
								(e.kind === 'checkbox' ? e.value === true : true),
						),
					)
				: reduceOpenWorldEntries4VL(resolved.entries, (e) =>
						e.kind === 'checkbox' ? e.value === true : true,
					);
		}
		return evalOpenWorldEpistemic(
			resolved.hasOcc,
			resolved.entries,
			predicate.state,
			predicate.negated,
		);
	}

	const { lhs, operator, rhs } = predicate;

	if (operator === '==' || operator === '!=') {
		for (const [subjSide, otherSide] of [[lhs, rhs] as const, [rhs, lhs] as const]) {
			if (
				subjSide.kind === 'subject' &&
				(otherSide.kind === 'null' ||
					(otherSide.kind === 'string' && otherSide.value === ''))
			) {
				const sub = resolveOracleSubjectEntries(
					subjSide.subject,
					doc,
					resolvedConfig,
					referenceTimeMs,
					collectionCtx,
					activeItem,
					null,
				);
				const low = classifyEmptyComparisonLowering(
					operator,
					otherSide,
					sub.unassigned ? 'text' : sub.propType,
				);
				if (low.kind === 'epistemic_null') {
					return oracleEvalPredicateNode4VL(
						{
							type: 'PREDICATE',
							predicate: {
								kind: 'epistemic',
								subject: subjSide.subject,
								state: 'null',
								negated: low.negated,
							},
						},
						doc,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
						priorQueryDocs,
						collectionCtx,
						activeItem,
					);
				}
			}
		}
		if (lhs.kind === 'null' || rhs.kind === 'null') {
			const nonNull = lhs.kind === 'null' ? rhs : lhs;
			const evaled = oracleEvalScalarExpr(
				nonNull,
				null,
				doc,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				priorQueryDocs,
				collectionCtx,
				activeItem,
			);
			const isNull =
				evaled.outcomes.length === 0 ||
				evaled.outcomes.every(
					(o) =>
						o.state === 'vacuous' ||
						o.state === 'host_vacuous' ||
						o.state === 'query_empty',
				);
			return fromBoolean2VL(operator === '!=' ? !isNull : isNull);
		}
	}

	const lhsHint = oracleStaticTypeHint(rhs, resolvedConfig, collectionCtx);
	const rhsHint = oracleStaticTypeHint(lhs, resolvedConfig, collectionCtx);
	const L = oracleEvalScalarExpr(
		lhs,
		lhsHint,
		doc,
		resolvedConfig,
		referenceTimeMs,
		hostDoc,
		priorQueryDocs,
		collectionCtx,
		activeItem,
	);

	if (operator === 'matches') {
		if (rhs.kind !== 'regex') return 'FALSE';
		if (L.outcomes.some((o) => o.state === 'host_vacuous')) return 'VACUOUS';
		if (L.outcomes.some((o) => o.state === 'query_empty')) {
			return L.closedWorld ? 'FALSE' : 'VACUOUS';
		}
		if (L.outcomes.length === 0) return 'FALSE';
		const truths: Truth4VL[] = [];
		for (const o of L.outcomes) {
			if (o.state === 'vacuous') truths.push('VACUOUS');
			else if (o.state !== 'value' || o.value.kind === 'duration') truths.push('INVALID');
			else {
				const hit =
					evalRegexMatch(stringifyRuntimeOperand(o.value), rhs.pattern, rhs.flags) ===
					true;
				if (hit) return 'TRUE';
				truths.push('FALSE');
			}
		}
		return reduceElementTruths4VL(truths);
	}

	const R = oracleEvalScalarExpr(
		rhs,
		rhsHint,
		doc,
		resolvedConfig,
		referenceTimeMs,
		hostDoc,
		priorQueryDocs,
		collectionCtx,
		activeItem,
	);

	if (
		L.outcomes.some((o) => o.state === 'host_vacuous') ||
		R.outcomes.some((o) => o.state === 'host_vacuous')
	) {
		return 'VACUOUS';
	}
	if (L.outcomes.some((o) => o.state === 'query_empty')) {
		return R.closedWorld ? 'FALSE' : 'VACUOUS';
	}
	if (R.outcomes.some((o) => o.state === 'query_empty')) {
		return L.closedWorld ? 'FALSE' : 'VACUOUS';
	}

	if (L.outcomes.length === 0 || R.outcomes.length === 0) {
		const nonEmpty = L.outcomes.length === 0 ? R.outcomes : L.outcomes;
		if (nonEmpty.length > 0 && nonEmpty.every((o) => o.state === 'vacuous')) return 'VACUOUS';
		if (
			nonEmpty.length > 0 &&
			nonEmpty.every((o) => o.state === 'invalid' || o.state === 'vacuous')
		) {
			return 'INVALID';
		}
		return operator === '!=' ? 'TRUE' : 'FALSE';
	}

	const baseOp = operator === '!=' ? '==' : operator;
	const temporalCtx = { timeZone: resolvedConfig.timeZone, referenceTimeMs };
	const pairTruths: Truth4VL[] = [];
	for (const lo of L.outcomes) {
		for (const ro of R.outcomes) {
			if (lo.state === 'invalid' || ro.state === 'invalid') pairTruths.push('INVALID');
			else if (lo.state === 'vacuous' || ro.state === 'vacuous') pairTruths.push('VACUOUS');
			else if (
				lo.state !== 'value' ||
				ro.state !== 'value' ||
				lo.value.kind === 'duration' ||
				ro.value.kind === 'duration'
			) {
				pairTruths.push('INVALID');
			} else {
				const t = compareRuntimeOperands4VL(baseOp, lo.value, ro.value, temporalCtx);
				if (t === 'TRUE') return operator === '!=' ? 'FALSE' : 'TRUE';
				pairTruths.push(t);
			}
		}
	}
	const reduced = reduceElementTruths4VL(pairTruths);
	return operator === '!=' ? not4VL(reduced) : reduced;
}
