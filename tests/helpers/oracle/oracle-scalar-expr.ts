import { compileClassifierSelector } from '@core/scanner/classifier-selector';
import {
	FILE_SCALAR_FIELD_TYPES,
	getObjectCollectionItems,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from '@core/search/collection-schema';
import { createNumericInterval, parseComparisonOperator } from '@core/search/comparison-operator';
import {
	addOrSubtractDurationSpans,
	divideDurationByNumber,
	divideDurationSpans,
	durationSpanFromStep,
	durationSpanToShiftSteps,
	type DurationSpanValue,
	scaleDurationSpan,
	subtractDateIntervals,
} from '@core/search/duration-algebra';
import {
	classifyEmptyComparisonLowering,
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRegexMatch,
	evalRuntimeValueEpistemic,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	fromBoolean2VL,
	reduceElementTruths4VL,
	reduceOpenWorldEntries4VL,
	type Truth4VL,
} from '@core/search/epistemic-4vl';
import {
	coerceQueryScalarsForProperty,
	resolveQueryScalarValues,
} from '@core/search/graph-evaluator';
import { type QueryImportsMap, resolveQueryImportOutcomes } from '@core/search/import-reference';
import {
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	isClosedWorldStringCollectionSegments,
	resolveThisReference,
} from '@core/search/host-reference';
import { getInternalFileEpochMs } from '@core/search/metadata-normalizer';
import {
	isExplicitlyTypedQueryProperty,
	parseFiniteJsonNumber,
} from '@core/search/property-assessment';
import { resolveQueryPropertyType } from '@core/search/property-coercion';
import { selectorHasUnassignedKey } from '@core/search/query-coercion-diagnostics';
import {
	classifyStaticScalarExprDomain,
	domainHintToPropType,
	resolveBinaryChildDomainHints,
	type StaticExprDomainHint,
} from '@core/search/scalar-expr-plan';
import {
	evaluateUnifiedComparison4VL,
	type SetIntervalOperandShape,
} from '@core/search/set-interval-algebra';
import {
	entryToRuntimeOperand,
	hostTargetToRuntimeOperand,
	stringifyRuntimeOperand,
	type RuntimeCoercibleOperand,
} from '@core/search/target-coercion';
import { parseTemporalExpr } from '@core/search/temporal';
import { shiftDateIntervalBySteps } from '@core/search/temporal-shift';
import { isUncertainSpec } from '@core/uncertain/uncertain-spec';
import {
	EMPTY_PROSE_HIERARCHY_STATS,
	type ProseHierarchyStats,
} from '@core/scanner/prose-hierarchy';
import type { TaskBlockIndexPort } from '@ports/task-block-index-port';
import {
	isTaskPriority,
	TASK_PRIORITY_RANK,
	type DateInterval,
	type MentionRef,
	type NormalizedDocument,
	type NumericInterval,
	type ObsidianPropertyType,
	type PredicateNode,
	type QueryScalarExpr,
	type QuerySubjectAST,
	type ResolvedEngineConfig,
	type TypedPropertyValue,
} from '@core/search/types';

type OracleValue =
	| RuntimeCoercibleOperand
	| { readonly kind: 'duration'; readonly span: DurationSpanValue; readonly raw: string }
	| {
			readonly kind: 'numeric_interval';
			readonly interval: NumericInterval;
			readonly raw: string;
	  };

type OracleOutcome =
	| { readonly state: 'value'; readonly value: OracleValue }
	| { readonly state: 'vacuous' }
	| { readonly state: 'invalid' }
	| { readonly state: 'host_vacuous' }
	| { readonly state: 'query_empty' };

interface OracleTaskEvalContext {
	readonly taskBlockIndex?: TaskBlockIndexPort | undefined;
	readonly onTaskIdConsulted?: ((id: string) => void) | undefined;
	readonly activeItemIndex?: number | undefined;
	readonly treeOrderRanks?: ReadonlyMap<string, number> | undefined;
	readonly proseStatsByPath?: ReadonlyMap<string, ProseHierarchyStats> | undefined;
	readonly mentionsByTargetPath?: ReadonlyMap<string, readonly MentionRef[]> | undefined;
}

function oracleEvalTaskBlocked(
	task: Record<string, unknown>,
	taskCtx?: OracleTaskEvalContext,
): boolean {
	const status = task.status;
	if (status === 'done' || status === 'cancelled' || status === 'non_task') {
		return false;
	}
	const dependsOn = Array.isArray(task.dependsOn) ? task.dependsOn : [];
	if (dependsOn.length === 0) {
		return false;
	}
	let blocked = false;
	for (const rawId of dependsOn) {
		if (typeof rawId !== 'string' || rawId.length === 0) continue;
		taskCtx?.onTaskIdConsulted?.(rawId);
		const entry = taskCtx?.taskBlockIndex?.get(rawId);
		if (entry && (entry.status === 'todo' || entry.status === 'in_progress')) {
			blocked = true;
		}
	}
	return blocked;
}

function isDurationSpanRecord(val: unknown): val is DurationSpanValue {
	return (
		typeof val === 'object' &&
		val !== null &&
		'months' in val &&
		'days' in val &&
		'ms' in val &&
		typeof (val as DurationSpanValue).days === 'number'
	);
}

function oracleTaskSpecialOutcome(
	exprDomain: 'duration' | 'effort' | 'taskBlocked',
	item: Record<string, unknown>,
	itemIndex: number,
	docPath: string,
	taskCtx?: OracleTaskEvalContext,
): OracleOutcome {
	if (exprDomain === 'taskBlocked') {
		return {
			state: 'value',
			value: { kind: 'checkbox', value: oracleEvalTaskBlocked(item, taskCtx) },
		};
	}
	if (exprDomain === 'duration') {
		const raw = item.duration;
		if (raw === null || raw === undefined) return { state: 'vacuous' };
		if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
			const span = durationSpanFromStep(raw, 'd');
			return span
				? { state: 'value', value: { kind: 'duration', span, raw: `${String(raw)}d` } }
				: { state: 'vacuous' };
		}
		return { state: 'invalid' };
	}
	const raw = item.effort;
	if (raw === null || raw === undefined) return { state: 'vacuous' };
	if (typeof raw === 'number' && Number.isFinite(raw)) {
		return { state: 'value', value: { kind: 'number', value: raw } };
	}
	if (isUncertainSpec(raw)) {
		const idOrOrdinal = typeof item.id === 'string' && item.id.length > 0 ? item.id : itemIndex;
		return {
			state: 'value',
			value: {
				kind: 'uncertain',
				spec: raw,
				seedTuple: { kind: 'task-effort', docPath, idOrOrdinal },
				drop: null,
				raw: '~...~',
			},
		};
	}
	if (isDurationSpanRecord(raw)) {
		return { state: 'value', value: { kind: 'duration', span: raw, raw: 'effort' } };
	}
	return { state: 'invalid' };
}

function isOracleTaskPrioritySubject(
	expr: QueryScalarExpr,
	collectionCtx: ObjectCollectionName | null,
): boolean {
	if (expr.kind !== 'subject') return false;
	if (expr.subject.kind === 'collection_field') {
		return expr.subject.collection === 'tasks' && expr.subject.field === 'priority';
	}
	if (expr.subject.kind === 'item_field') {
		return collectionCtx === 'tasks' && expr.subject.field === 'priority';
	}
	return false;
}

function mapOutcomesToPriorityRank(outcomes: readonly OracleOutcome[]): readonly OracleOutcome[] {
	return outcomes.map((o): OracleOutcome => {
		if (o.state !== 'value') return o;
		if (o.value.kind === 'text' && isTaskPriority(o.value.value)) {
			return {
				state: 'value',
				value: { kind: 'number', value: TASK_PRIORITY_RANK[o.value.value] },
			};
		}
		return { state: 'invalid' };
	});
}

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
			allowYearOnly: propType === 'date',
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

function resolveOracleSubjectEntries(
	subject: QuerySubjectAST,
	doc: NormalizedDocument,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	collectionCtx: ObjectCollectionName | null,
	activeItem: Record<string, unknown> | null,
	peerTypeHint: ObsidianPropertyType | null,
	taskCtx?: OracleTaskEvalContext,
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
		if ((subject.field as string) === 'nnOrder') {
			const rank = taskCtx?.treeOrderRanks?.get(doc.file.path) ?? null;
			if (rank === null) {
				return {
					entries: [{ kind: 'null' }],
					hasOcc: false,
					closedWorld: false,
					propType: 'number',
					unassigned: false,
				};
			}
			return {
				entries: [{ kind: 'number', value: rank, raw: String(rank) }],
				hasOcc: true,
				closedWorld: true,
				propType: 'number',
				unassigned: false,
			};
		}
		const propType = FILE_SCALAR_FIELD_TYPES[subject.field];
		const rawVal = doc.file[subject.field as keyof NormalizedDocument['file']];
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
	if (subject.kind === 'prose_field') {
		const stats = taskCtx?.proseStatsByPath?.get(doc.file.path) ?? EMPTY_PROSE_HIERARCHY_STATS;
		if (subject.field === 'sentenceWords') {
			return {
				entries: stats.sentenceWords.map((w) => ({
					kind: 'number' as const,
					value: w,
					raw: String(w),
				})),
				hasOcc: true,
				closedWorld: true,
				propType: 'number',
				unassigned: false,
			};
		}
		const n = stats[subject.field];
		return {
			entries: [{ kind: 'number', value: n, raw: String(n) }],
			hasOcc: true,
			closedWorld: true,
			propType: 'number',
			unassigned: false,
		};
	}
	if (subject.kind === 'collection_field') {
		const meta = OBJECT_COLLECTION_SCHEMAS[subject.collection][subject.field]!;
		const items = getObjectCollectionItems(
			doc,
			subject.collection,
			undefined,
			subject.collection === 'mentions'
				? () => taskCtx?.mentionsByTargetPath?.get(doc.file.path) ?? doc.mentions ?? []
				: undefined,
		);
		const entries: TypedPropertyValue[] = [];
		for (const it of items) {
			if (meta.exprDomain === 'taskBlocked') {
				const b = oracleEvalTaskBlocked(it, taskCtx);
				entries.push({ kind: 'checkbox', value: b, raw: String(b) });
				continue;
			}
			const v = it[subject.field];
			if (v === null || v === undefined || v === '') continue;
			if (meta.exprDomain === 'duration' || meta.exprDomain === 'effort') {
				entries.push({ kind: 'text', value: 'present' });
				continue;
			}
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
	if (meta.exprDomain === 'taskBlocked' && activeItem) {
		const b = oracleEvalTaskBlocked(activeItem, taskCtx);
		return {
			entries: [{ kind: 'checkbox', value: b, raw: String(b) }],
			hasOcc: true,
			closedWorld: true,
			propType: 'checkbox',
			unassigned: false,
		};
	}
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
	expectedDomainOverride?: StaticExprDomainHint,
	imports?: QueryImportsMap,
	taskCtx?: OracleTaskEvalContext,
): {
	readonly outcomes: readonly OracleOutcome[];
	readonly closedWorld: boolean;
	readonly isExplicitSet?: boolean;
	readonly isCollection?: boolean;
	readonly isHeterogeneousArrayLiteral?: boolean;
} {
	const activeDom: StaticExprDomainHint =
		expectedDomainOverride !== undefined
			? expectedDomainOverride
			: expectedType === 'date' || expectedType === 'datetime'
				? 'temporal'
				: expectedType === 'multitext'
					? 'text'
					: expectedType;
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
		case 'duration': {
			const span = durationSpanFromStep(expr.amount, expr.unit);
			if (!span) return { outcomes: [{ state: 'vacuous' }], closedWorld: false };
			return {
				outcomes: [
					{
						state: 'value',
						value: {
							kind: 'duration',
							span,
							raw: expr.raw,
						},
					},
				],
				closedWorld: false,
			};
		}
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
			if (
				expr.segments.length === 2 &&
				expr.segments[0]!.toLowerCase() === 'file' &&
				expr.segments[1]!.toLowerCase() === 'nnorder'
			) {
				const rank = taskCtx?.treeOrderRanks?.get(hostDoc.file.path) ?? null;
				if (rank === null) {
					return { outcomes: [{ state: 'host_vacuous' }], closedWorld: false };
				}
				if (expectedType === null || expectedType === 'number') {
					return {
						outcomes: [{ state: 'value', value: { kind: 'number', value: rank } }],
						closedWorld: false,
					};
				}
				if (expectedType === 'text' || expectedType === 'multitext') {
					return {
						outcomes: [
							{ state: 'value', value: { kind: 'text', value: String(rank) } },
						],
						closedWorld: false,
					};
				}
				return { outcomes: [{ state: 'host_vacuous' }], closedWorld: false };
			}
			if (expr.segments.length >= 2 && expr.segments[0]!.toLowerCase() === 'prose') {
				const stats =
					taskCtx?.proseStatsByPath?.get(hostDoc.file.path) ??
					EMPTY_PROSE_HIERARCHY_STATS;
				const f = expr.segments[1]!;
				if (f === 'words' || f === 'sentences' || f === 'paragraphs') {
					const n = stats[f];
					if (expectedType === null || expectedType === 'number') {
						return {
							outcomes: [{ state: 'value', value: { kind: 'number', value: n } }],
							closedWorld: false,
						};
					}
					if (expectedType === 'text' || expectedType === 'multitext') {
						return {
							outcomes: [
								{ state: 'value', value: { kind: 'text', value: String(n) } },
							],
							closedWorld: false,
						};
					}
					return { outcomes: [{ state: 'host_vacuous' }], closedWorld: false };
				}
				if (f === 'sentenceWords') {
					if (stats.sentenceWords.length === 0) {
						return { outcomes: [], closedWorld: true, isCollection: true };
					}
					if (expectedType === null || expectedType === 'number') {
						return {
							outcomes: stats.sentenceWords.map((w) => ({
								state: 'value',
								value: { kind: 'number', value: w },
							})),
							closedWorld: true,
							isCollection: true,
						};
					}
					if (expectedType === 'text' || expectedType === 'multitext') {
						return {
							outcomes: stats.sentenceWords.map((w) => ({
								state: 'value',
								value: { kind: 'text', value: String(w) },
							})),
							closedWorld: true,
							isCollection: true,
						};
					}
					return { outcomes: [{ state: 'host_vacuous' }], closedWorld: false };
				}
			}
			if (expr.segments.length >= 1 && expr.segments[0]!.toLowerCase() === 'mentions') {
				const mItems =
					taskCtx?.mentionsByTargetPath?.get(hostDoc.file.path) ?? hostDoc.mentions ?? [];
				if (expr.segments.length === 2 && expr.segments[1] === 'path') {
					if (mItems.length === 0) {
						return { outcomes: [], closedWorld: true, isCollection: true };
					}
					return {
						outcomes: mItems.map((m) => ({
							state: 'value',
							value: { kind: 'text', value: m.path },
						})),
						closedWorld: true,
						isCollection: true,
					};
				}
			}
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
					return { outcomes: [], closedWorld: true, isCollection: true };
				}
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
					closedWorld: closedSet,
					isCollection: closedSet || isHostMultitext,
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
			if (valid.length === 0 && closedSet) {
				return { outcomes: [], closedWorld: true, isCollection: true };
			}
			return {
				outcomes: valid.length > 0 ? valid : [{ state: 'host_vacuous' }],
				closedWorld: closedSet,
				isCollection: closedSet || isHostMultitext,
			};
		}
		case 'query': {
			const qDocs = priorQueryDocs?.get(expr.queryName) ?? [];
			const scalars =
				expr.segments.length === 2 &&
				expr.segments[0]!.toLowerCase() === 'file' &&
				expr.segments[1]!.toLowerCase() === 'nnorder'
					? qDocs.flatMap((d) => {
							const r = taskCtx?.treeOrderRanks?.get(d.file.path) ?? null;
							return r !== null ? [r] : [];
						})
					: expr.segments.length === 2 && expr.segments[0]!.toLowerCase() === 'prose'
						? qDocs.flatMap((d) => {
								const s =
									taskCtx?.proseStatsByPath?.get(d.file.path) ??
									EMPTY_PROSE_HIERARCHY_STATS;
								const f = expr.segments[1]!;
								if (f === 'words' || f === 'sentences' || f === 'paragraphs') {
									return [s[f]];
								}
								if (f === 'sentenceWords') return [...s.sentenceWords];
								return [];
							})
						: expr.segments.length === 2 &&
							  expr.segments[0]!.toLowerCase() === 'mentions' &&
							  expr.segments[1] === 'path'
							? qDocs.flatMap((d) =>
									(
										taskCtx?.mentionsByTargetPath?.get(d.file.path) ??
										d.mentions ??
										[]
									).map((m) => m.path),
								)
							: resolveQueryScalarValues(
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
		case 'import': {
			const res = resolveQueryImportOutcomes(
				expr.segments,
				expectedType,
				imports,
				resolvedConfig,
				referenceTimeMs,
			);
			return {
				outcomes: res.outcomes,
				closedWorld: res.closedWorldSubject,
				isCollection: res.isCollection,
				isExplicitSet: res.isExplicitSet,
			};
		}
		case 'subject': {
			if (expr.subject.kind === 'collection_field') {
				const meta = OBJECT_COLLECTION_SCHEMAS[expr.subject.collection][expr.subject.field];
				if (
					meta?.exprDomain === 'duration' ||
					meta?.exprDomain === 'effort' ||
					meta?.exprDomain === 'taskBlocked'
				) {
					const items = getObjectCollectionItems(doc, expr.subject.collection);
					const out: OracleOutcome[] = [];
					for (let i = 0; i < items.length; i++) {
						const o = oracleTaskSpecialOutcome(
							meta.exprDomain,
							items[i]!,
							i,
							doc.file.path,
							taskCtx,
						);
						if (o.state === 'value' || o.state === 'invalid') {
							out.push(o);
						}
					}
					return { outcomes: out, closedWorld: true, isCollection: false };
				}
			}
			if (expr.subject.kind === 'item_field' && collectionCtx !== null) {
				const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx][expr.subject.field];
				if (
					meta?.exprDomain === 'duration' ||
					meta?.exprDomain === 'effort' ||
					meta?.exprDomain === 'taskBlocked'
				) {
					const o = activeItem
						? oracleTaskSpecialOutcome(
								meta.exprDomain,
								activeItem,
								taskCtx?.activeItemIndex ?? 0,
								doc.file.path,
								taskCtx,
							)
						: ({ state: 'vacuous' } as const);
					return {
						outcomes: [o],
						closedWorld: !meta.nullable,
						isCollection: false,
					};
				}
			}
			const sub = resolveOracleSubjectEntries(
				expr.subject,
				doc,
				resolvedConfig,
				referenceTimeMs,
				collectionCtx,
				activeItem,
				expectedType,
				taskCtx,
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
			const isCol =
				expr.subject.kind === 'string_collection' ||
				expr.subject.kind === 'object_collection' ||
				(expr.subject.kind === 'prose_field' && expr.subject.field === 'sentenceWords') ||
				(expr.subject.kind === 'collection_field' &&
					Boolean(
						OBJECT_COLLECTION_SCHEMAS[expr.subject.collection][expr.subject.field]
							?.isArray,
					)) ||
				(expr.subject.kind === 'item_field' &&
					Boolean(
						OBJECT_COLLECTION_SCHEMAS[collectionCtx!]?.[expr.subject.field]?.isArray,
					)) ||
				sub.propType === 'multitext';
			return {
				outcomes: out,
				closedWorld: sub.closedWorld,
				isCollection: isCol,
			};
		}
		case 'range': {
			const lDom = classifyStaticScalarExprDomain(expr.lhs, resolvedConfig, collectionCtx);
			const rDom = classifyStaticScalarExprDomain(expr.rhs, resolvedConfig, collectionCtx);
			const isTemp = lDom === 'temporal' || rDom === 'temporal';
			const childHint: ObsidianPropertyType | null = isTemp
				? 'datetime'
				: lDom === 'number' && rDom === 'number'
					? 'number'
					: expectedType;
			const childDom: StaticExprDomainHint = isTemp
				? 'temporal'
				: childHint === 'number'
					? 'number'
					: activeDom;
			const L = oracleEvalScalarExpr(
				expr.lhs,
				childHint,
				doc,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				priorQueryDocs,
				collectionCtx,
				activeItem,
				childDom,
				imports,
				taskCtx,
			);
			const R = oracleEvalScalarExpr(
				expr.rhs,
				childHint,
				doc,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				priorQueryDocs,
				collectionCtx,
				activeItem,
				childDom,
				imports,
				taskCtx,
			);
			const combined: OracleOutcome[] = [];
			for (const lo of L.outcomes) {
				for (const ro of R.outcomes) {
					combined.push(
						oracleCombineRangePair(lo, ro, resolvedConfig.timeZone, expr.raw),
					);
					if (combined.length >= 256) break;
				}
				if (combined.length >= 256) break;
			}
			return {
				outcomes: combined,
				closedWorld: L.closedWorld && R.closedWorld,
			};
		}
		case 'array': {
			const elemDomains = new Set<StaticExprDomainHint>();
			let allKnown = expr.elements.length > 0;
			for (const el of expr.elements) {
				const d = classifyStaticScalarExprDomain(el, resolvedConfig, collectionCtx);
				if (d === null) allKnown = false;
				else elemDomains.add(d);
			}
			const isHeterogeneousArrayLiteral = elemDomains.size > 1;
			const elemHint =
				allKnown && elemDomains.size === 1
					? domainHintToPropType([...elemDomains][0]!)
					: expectedType;
			const out: OracleOutcome[] = [];
			for (const el of expr.elements) {
				const evaled = oracleEvalScalarExpr(
					el,
					isHeterogeneousArrayLiteral ? null : elemHint,
					doc,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					priorQueryDocs,
					collectionCtx,
					activeItem,
					undefined,
					imports,
					taskCtx,
				);
				for (const o of evaled.outcomes) {
					if (
						o.state !== 'vacuous' &&
						o.state !== 'host_vacuous' &&
						o.state !== 'query_empty'
					) {
						out.push(o);
						if (out.length >= 256) break;
					}
				}
				if (out.length >= 256) break;
			}
			return {
				outcomes: out,
				closedWorld: false,
				isExplicitSet: true,
				isCollection: true,
				isHeterogeneousArrayLiteral,
			};
		}
		case 'binary': {
			const op = expr.operator;
			const { lDom, rDom } = resolveBinaryChildDomainHints(
				op,
				expr.lhs,
				expr.rhs,
				activeDom,
				resolvedConfig,
				collectionCtx,
			);
			const lHint = domainHintToPropType(lDom);
			const rHint = domainHintToPropType(rDom);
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
				lDom,
				imports,
				taskCtx,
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
				rDom,
				imports,
				taskCtx,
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
		case 'uncertain':
			return {
				outcomes: [{ state: 'invalid' }],
				closedWorld: false,
			};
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

function oracleCombineRangePair(
	l: OracleOutcome,
	r: OracleOutcome,
	timeZone: string,
	raw: string,
): OracleOutcome {
	if (l.state === 'host_vacuous' || r.state === 'host_vacuous') return { state: 'host_vacuous' };
	if (l.state === 'query_empty' || r.state === 'query_empty') return { state: 'query_empty' };
	if (l.state === 'invalid' || r.state === 'invalid') return { state: 'invalid' };
	if (l.state === 'vacuous' || r.state === 'vacuous') return { state: 'vacuous' };
	if (
		l.value.kind === 'duration' ||
		r.value.kind === 'duration' ||
		l.value.kind === 'numeric_interval' ||
		r.value.kind === 'numeric_interval'
	) {
		return { state: 'invalid' };
	}
	if (l.value.kind === 'temporal' || r.value.kind === 'temporal') {
		const lInt = oracleToInterval(l.value, timeZone);
		const rInt = oracleToInterval(r.value, timeZone);
		if (!lInt || !rInt || lInt.start >= rInt.end) return { state: 'invalid' };
		return {
			state: 'value',
			value: {
				kind: 'temporal',
				interval: Object.freeze({ start: lInt.start, end: rInt.end, grain: 'range', raw }),
				raw,
			},
		};
	}
	const toNum = (v: OracleValue): number | null =>
		v.kind === 'number' ? v.value : v.kind === 'text' ? parseFiniteJsonNumber(v.value) : null;
	const ln = toNum(l.value);
	const rn = toNum(r.value);
	if (ln !== null && rn !== null) {
		const numInt = createNumericInterval(ln, rn, raw);
		return numInt
			? { state: 'value', value: { kind: 'numeric_interval', interval: numInt, raw } }
			: { state: 'invalid' };
	}
	const lInt = oracleToInterval(l.value, timeZone);
	const rInt = oracleToInterval(r.value, timeZone);
	if (lInt && rInt && lInt.start < rInt.end) {
		return {
			state: 'value',
			value: {
				kind: 'temporal',
				interval: Object.freeze({ start: lInt.start, end: rInt.end, grain: 'range', raw }),
				raw,
			},
		};
	}
	return { state: 'invalid' };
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
	if (l.value.kind === 'numeric_interval' || r.value.kind === 'numeric_interval') {
		return { state: 'invalid' };
	}

	const toNum = (v: OracleValue): number | null =>
		v.kind === 'number' ? v.value : v.kind === 'text' ? parseFiniteJsonNumber(v.value) : null;

	if (op === '%') {
		if (l.value.kind === 'duration' || r.value.kind === 'duration') return { state: 'invalid' };
	} else if (op === '*') {
		if (l.value.kind === 'duration' && r.value.kind === 'duration') return { state: 'invalid' };
		if (l.value.kind === 'duration') {
			const rn = toNum(r.value);
			if (rn === null) return { state: 'invalid' };
			const scaled = scaleDurationSpan(l.value.span, rn);
			return scaled
				? {
						state: 'value',
						value: {
							kind: 'duration',
							span: scaled,
							raw: `${l.value.raw}*${String(rn)}`,
						},
					}
				: { state: 'vacuous' };
		}
		if (r.value.kind === 'duration') {
			const ln = toNum(l.value);
			if (ln === null) return { state: 'invalid' };
			const scaled = scaleDurationSpan(r.value.span, ln);
			return scaled
				? {
						state: 'value',
						value: {
							kind: 'duration',
							span: scaled,
							raw: `${String(ln)}*${r.value.raw}`,
						},
					}
				: { state: 'vacuous' };
		}
	} else if (op === '/') {
		if (l.value.kind === 'duration' && r.value.kind === 'duration') {
			const ratio = divideDurationSpans(l.value.span, r.value.span);
			return ratio !== null
				? { state: 'value', value: { kind: 'number', value: ratio } }
				: { state: 'vacuous' };
		}
		if (l.value.kind === 'duration') {
			const rn = toNum(r.value);
			if (rn === null) return { state: 'invalid' };
			if (rn === 0) return { state: 'vacuous' };
			const scaled = divideDurationByNumber(l.value.span, rn);
			return scaled
				? {
						state: 'value',
						value: {
							kind: 'duration',
							span: scaled,
							raw: `${l.value.raw}/${String(rn)}`,
						},
					}
				: { state: 'vacuous' };
		}
		if (r.value.kind === 'duration') return { state: 'invalid' };
	} else {
		if (l.value.kind === 'duration' && r.value.kind === 'duration') {
			const combined = addOrSubtractDurationSpans(
				l.value.span,
				r.value.span,
				op === '-' ? -1 : 1,
			);
			return combined
				? {
						state: 'value',
						value: {
							kind: 'duration',
							span: combined,
							raw: `${l.value.raw}${op}${r.value.raw}`,
						},
					}
				: { state: 'vacuous' };
		}
		if (r.value.kind === 'duration') {
			const base = oracleToInterval(l.value, timeZone);
			if (!base) return { state: 'invalid' };
			const steps = durationSpanToShiftSteps(r.value.span);
			if (!steps) return { state: 'vacuous' };
			const shifted = shiftDateIntervalBySteps(base, steps, op === '-' ? -1 : 1, timeZone);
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
			const steps = durationSpanToShiftSteps(l.value.span);
			if (!steps) return { state: 'vacuous' };
			const shifted = shiftDateIntervalBySteps(base, steps, 1, timeZone);
			return shifted
				? {
						state: 'value',
						value: { kind: 'temporal', interval: shifted, raw: shifted.raw },
					}
				: { state: 'vacuous' };
		}
		if (op === '-' && l.value.kind === 'duration') {
			return { state: 'invalid' };
		}
	}

	const ln = toNum(l.value);
	const rn = toNum(r.value);
	if (ln === null || rn === null) {
		if (op === '-') {
			const lInt = oracleToInterval(l.value, timeZone);
			const rInt = oracleToInterval(r.value, timeZone);
			if (lInt !== null && rInt !== null) {
				const span = subtractDateIntervals(lInt, rInt, timeZone);
				return span
					? {
							state: 'value',
							value: { kind: 'duration', span, raw: `${lInt.raw}-${rInt.raw}` },
						}
					: { state: 'vacuous' };
			}
		}
		return { state: 'invalid' };
	}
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
	imports?: QueryImportsMap,
	taskCtx?: OracleTaskEvalContext,
): Truth4VL {
	const { predicate } = node;

	if (predicate.kind === 'bare' || predicate.kind === 'epistemic') {
		const subj = predicate.subject;
		if (subj.kind === 'object_collection') {
			const items = getObjectCollectionItems(
				doc,
				subj.collection,
				undefined,
				subj.collection === 'mentions'
					? () => taskCtx?.mentionsByTargetPath?.get(doc.file.path) ?? doc.mentions ?? []
					: undefined,
			);
			return predicate.kind === 'bare'
				? fromBoolean2VL(items.length > 0)
				: evalClosedWorldCollectionEpistemic(
						items.length,
						predicate.state,
						predicate.negated,
					);
		}
		if (subj.kind === 'prose_field') {
			const stats =
				taskCtx?.proseStatsByPath?.get(doc.file.path) ?? EMPTY_PROSE_HIERARCHY_STATS;
			if (subj.field === 'sentenceWords') {
				return predicate.kind === 'bare'
					? fromBoolean2VL(stats.sentenceWords.length > 0)
					: evalClosedWorldCollectionEpistemic(
							stats.sentenceWords.length,
							predicate.state,
							predicate.negated,
						);
			}
			const n = stats[subj.field];
			return predicate.kind === 'bare'
				? fromBoolean2VL(n !== 0)
				: evalRuntimeValueEpistemic(n, true, predicate.state, predicate.negated);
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
			if ((subj.field as string) === 'nnOrder') {
				const rank = taskCtx?.treeOrderRanks?.get(doc.file.path) ?? null;
				if (predicate.kind === 'bare') {
					return rank === null ? 'VACUOUS' : fromBoolean2VL(rank !== 0);
				}
				return evalRuntimeValueEpistemic(
					rank,
					rank !== null,
					predicate.state,
					predicate.negated,
				);
			}
			const rawVal = doc.file[subj.field as keyof NormalizedDocument['file']];
			return predicate.kind === 'bare'
				? fromBoolean2VL(rawVal !== '' && rawVal !== 0)
				: evalRuntimeValueEpistemic(rawVal, true, predicate.state, predicate.negated);
		}
		if (subj.kind === 'item_field' && predicate.kind === 'epistemic') {
			const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx!][subj.field]!;
			if (meta.exprDomain === 'taskBlocked' && activeItem) {
				const b = oracleEvalTaskBlocked(activeItem, taskCtx);
				return evalRuntimeValueEpistemic(b, true, predicate.state, predicate.negated);
			}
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
			taskCtx,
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
					taskCtx,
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
						imports,
						taskCtx,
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
				undefined,
				imports,
				taskCtx,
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

	const lhsDom = classifyStaticScalarExprDomain(rhs, resolvedConfig, collectionCtx);
	const rhsDom = classifyStaticScalarExprDomain(lhs, resolvedConfig, collectionCtx);
	const lhsHint = domainHintToPropType(lhsDom);
	const rhsHint = domainHintToPropType(rhsDom);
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
		lhsDom,
		imports,
		taskCtx,
	);

	const parsedOp = parseComparisonOperator(operator);
	if (!parsedOp) return 'INVALID';

	if (parsedOp.baseOp === 'matches') {
		if (rhs.kind !== 'regex') return 'FALSE';
		const hasValue = L.outcomes.some((o) => o.state === 'value');
		const hasInvalid = L.outcomes.some(
			(o) =>
				o.state === 'invalid' ||
				(o.state === 'value' &&
					(o.value.kind === 'duration' || o.value.kind === 'numeric_interval')),
		);
		if (!hasValue) {
			if (hasInvalid) return 'INVALID';
			if (L.closedWorld && !L.outcomes.some((o) => o.state === 'host_vacuous'))
				return 'FALSE';
			return parsedOp.lhsNullable ? 'TRUE' : 'VACUOUS';
		}
		const truths: Truth4VL[] = [];
		for (const o of L.outcomes) {
			if (o.state === 'vacuous' || o.state === 'host_vacuous' || o.state === 'query_empty') {
				truths.push('VACUOUS');
			} else if (
				o.state !== 'value' ||
				o.value.kind === 'duration' ||
				o.value.kind === 'numeric_interval'
			) {
				truths.push('INVALID');
			} else {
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
		rhsDom,
		imports,
		taskCtx,
	);

	const isPriorityOrdering =
		(parsedOp.baseOp === '<' ||
			parsedOp.baseOp === '<=' ||
			parsedOp.baseOp === '>' ||
			parsedOp.baseOp === '>=') &&
		(isOracleTaskPrioritySubject(lhs, collectionCtx) ||
			isOracleTaskPrioritySubject(rhs, collectionCtx));

	const lhsOutcomes = isPriorityOrdering ? mapOutcomesToPriorityRank(L.outcomes) : L.outcomes;
	const rhsOutcomes = isPriorityOrdering ? mapOutcomesToPriorityRank(R.outcomes) : R.outcomes;

	const lhsShape: SetIntervalOperandShape = {
		outcomes: lhsOutcomes,
		closedWorld: L.closedWorld,
		isExplicitSet: Boolean(L.isExplicitSet),
		isCollection: Boolean(L.isCollection),
		isHeterogeneousArrayLiteral: Boolean(L.isHeterogeneousArrayLiteral),
	};
	const rhsShape: SetIntervalOperandShape = {
		outcomes: rhsOutcomes,
		closedWorld: R.closedWorld,
		isExplicitSet: Boolean(R.isExplicitSet),
		isCollection: Boolean(R.isCollection),
		isHeterogeneousArrayLiteral: Boolean(R.isHeterogeneousArrayLiteral),
	};

	return evaluateUnifiedComparison4VL(parsedOp, lhsShape, rhsShape, {
		timeZone: resolvedConfig.timeZone,
		referenceTimeMs,
	});
}
