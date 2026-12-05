import { compileClassifierSelector } from '../scanner/classifier-selector';
import { parseSearchQueryPhrase } from '../scanner/prose-stopwords';
import { collectReferencedPropertyKeys } from './ast-utils';
import {
	FILE_SCALAR_FIELD_TYPES,
	getObjectCollectionItems,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import {
	and4VL,
	classifyEmptyComparisonLowering,
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRegexMatch,
	evalRuntimeValueEpistemic,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	fromBoolean2VL,
	matchesWhereBoundary,
	not4VL,
	or4VL,
	reduceElementTruths4VL,
	reduceOpenWorldEntries4VL,
	resolveClassifierLinkedPaths,
	type Truth4VL,
	type ValidTypedPropertyEntry,
} from './epistemic-4vl';
import {
	coerceQueryScalarsForProperty,
	createGraphEvaluationContext,
	resolveQueryScalarValues,
	VaultGraphSnapshot,
} from './graph-evaluator';
import {
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	resolveThisReference,
} from './host-reference';
import { getInternalFileEpochMs } from './metadata-normalizer';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import type { ProseIndex } from './prose-index';
import {
	buildVaultFrontmatterEvalOverlay,
	collectQueryTargetCoercionDiagnostics,
	extractUnassignedTargetExpectations,
	selectorHasUnassignedKey,
} from './query-coercion-diagnostics';
import {
	compareRuntimeOperands4VL,
	entryToRuntimeOperand,
	hostTargetToRuntimeOperand,
	reduceOpenWorldTruths4VL,
	stringifyValidEntryForTextOp,
} from './target-coercion';
import { compareDateIntervals, parseTemporalExpr } from './temporal';
import type {
	DocumentDiagnostic,
	GraphDirection,
	GraphScopeName,
	GraphTargetAST,
	HopBounds,
	NormalizedDocument,
	ObsidianPropertyType,
	PreparedQuery,
	QueryComparisonOperator,
	QueryRhsOperandAST,
	ResolvedEngineConfig,
	SearchAST,
	TypedPropertyValue,
	VaultEvaluationReport,
} from './types';

interface OracleGraphState {
	readonly docsByPath: ReadonlyMap<string, NormalizedDocument>;
	readonly allDocs: readonly NormalizedDocument[];
	readonly priorQueryDocs?: ReadonlyMap<string, readonly NormalizedDocument[]> | undefined;
	readonly proseIndex?: ProseIndex | undefined;
}

function tagMatchesHierarchical(docTag: string, lowerTarget: string): boolean {
	const d = docTag.toLowerCase();
	return d === lowerTarget || d.startsWith(`${lowerTarget}/`);
}

function oracleStepNeighbors(
	doc: NormalizedDocument,
	edgeKind:
		| { readonly kind: 'scope'; readonly scope: GraphScopeName }
		| { readonly kind: 'prop_key'; readonly key: string }
		| { readonly kind: 'prop_cls'; readonly rawClassifier: string },
	direction: GraphDirection,
	state: OracleGraphState,
): NormalizedDocument[] {
	const out = new Map<string, NormalizedDocument>();
	const srcPath = doc.file.path;

	const outgoingPathsOf = (candidate: NormalizedDocument): Set<string> => {
		const paths = new Set<string>();
		if (edgeKind.kind === 'scope') {
			if (edgeKind.scope === 'links') {
				for (const l of candidate.links) {
					if (l.path && l.path !== candidate.file.path && state.docsByPath.has(l.path)) {
						paths.add(l.path);
					}
				}
			} else if (edgeKind.scope === 'embeds') {
				for (const e of candidate.embeds) {
					if (e.path && e.path !== candidate.file.path && state.docsByPath.has(e.path)) {
						paths.add(e.path);
					}
				}
			} else {
				// `backlinks` natural outgoing direction is incoming links/embeds onto `candidate`!
				for (const other of state.allDocs) {
					if (other.file.path === candidate.file.path) continue;
					const hits =
						other.links.some((l) => l.path === candidate.file.path) ||
						other.embeds.some((e) => e.path === candidate.file.path);
					if (hits) paths.add(other.file.path);
				}
			}
		} else if (edgeKind.kind === 'prop_key') {
			for (const l of candidate.links) {
				if (
					l.property?.trim().toLowerCase() === edgeKind.key &&
					l.path &&
					l.path !== candidate.file.path &&
					state.docsByPath.has(l.path)
				) {
					paths.add(l.path);
				}
			}
		} else {
			const sel = compileClassifierSelector(edgeKind.rawClassifier);
			if (sel.ok) {
				const linkedPaths = resolveClassifierLinkedPaths(
					candidate.propertyOccurrences,
					sel.selector,
					candidate.links,
					candidate.file.path,
				);
				for (const p of linkedPaths) {
					if (state.docsByPath.has(p)) {
						paths.add(p);
					}
				}
			}
		}
		return paths;
	};

	if (direction === 'outgoing') {
		for (const p of outgoingPathsOf(doc)) {
			const dst = state.docsByPath.get(p);
			if (dst) out.set(p, dst);
		}
	} else {
		for (const other of state.allDocs) {
			if (other.file.path === srcPath) continue;
			if (outgoingPathsOf(other).has(srcPath)) {
				out.set(other.file.path, other);
			}
		}
	}
	return [...out.values()];
}

function oracleHasSimplePath(
	startDoc: NormalizedDocument,
	edgeKind: Parameters<typeof oracleStepNeighbors>[1],
	direction: GraphDirection,
	hops: HopBounds,
	targetPaths: ReadonlySet<string>,
	state: OracleGraphState,
): boolean {
	if (targetPaths.size === 0) return false;
	if (hops.minHops === 0 && targetPaths.has(startDoc.file.path)) return true;

	const visited = new Set<string>([startDoc.file.path]);
	const dfs = (curr: NormalizedDocument, depth: number): boolean => {
		if (depth >= hops.maxHops) return false;
		const nextDepth = depth + 1;
		for (const next of oracleStepNeighbors(curr, edgeKind, direction, state)) {
			if (visited.has(next.file.path)) continue;
			if (nextDepth >= hops.minHops && targetPaths.has(next.file.path)) return true;
			if (nextDepth < hops.maxHops) {
				visited.add(next.file.path);
				const hit = dfs(next, nextDepth);
				visited.delete(next.file.path);
				if (hit) return true;
			}
		}
		return false;
	};
	return dfs(startDoc, 0);
}

function oracleResolveTargetPaths(
	target: GraphTargetAST,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	state: OracleGraphState,
): Set<string> {
	const paths = new Set<string>();
	if (target.kind === 'this_ref') {
		if (hostDoc && state.docsByPath.has(hostDoc.file.path)) paths.add(hostDoc.file.path);
	} else if (target.kind === 'query_ref') {
		for (const q of state.priorQueryDocs?.get(target.queryName) ?? []) {
			if (state.docsByPath.has(q.file.path)) paths.add(q.file.path);
		}
	} else {
		for (const cand of state.allDocs) {
			if (
				matchesWhereBoundary(
					oracleEvalAst4VL(
						cand,
						target.ast,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
						state,
						null,
						null,
					),
				)
			) {
				paths.add(cand.file.path);
			}
		}
	}
	return paths;
}

function toOracleEntries(
	raw: unknown,
	propType: ObsidianPropertyType,
	timeZone: string,
	referenceTimeMs: number,
): TypedPropertyValue[] {
	if (raw === null || raw === undefined || raw === '') return [{ kind: 'null' }];
	if (Array.isArray(raw)) {
		if (raw.length === 0) return [{ kind: 'null' }];
		return raw.flatMap((el) => toOracleEntries(el, propType, timeZone, referenceTimeMs));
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

function oracleCompareValidEntry(
	entry: ValidTypedPropertyEntry,
	baseOp: Exclude<QueryComparisonOperator, '!='>,
	rhs: QueryRhsOperandAST,
	propType: ObsidianPropertyType,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	state: OracleGraphState,
): boolean {
	if (baseOp === 'matches') {
		return (
			rhs.kind === 'regex' &&
			entry.kind === 'text' &&
			evalRegexMatch(entry.value, rhs.pattern, rhs.flags) === true
		);
	}
	if (rhs.kind === 'this' || rhs.kind === 'query') {
		const scalars =
			rhs.kind === 'this'
				? hostDoc
					? resolveThisReference(hostDoc, rhs.segments).values
					: []
				: resolveQueryScalarValues(state.priorQueryDocs?.get(rhs.queryName), rhs.segments);
		const targets = coerceQueryScalarsForProperty(
			scalars,
			propType,
			resolvedConfig.timeZone,
			referenceTimeMs,
		);
		return targets.some((t) => {
			if (t.kind === 'checkbox')
				return entry.kind === 'checkbox' && baseOp === '==' && entry.value === t.rhsBool;
			if (t.kind === 'number') {
				if (entry.kind !== 'number' || baseOp === 'contains') return false;
				return baseOp === '=='
					? entry.value === t.rhsNum
					: baseOp === '<'
						? entry.value < t.rhsNum
						: baseOp === '<='
							? entry.value <= t.rhsNum
							: baseOp === '>'
								? entry.value > t.rhsNum
								: entry.value >= t.rhsNum;
			}
			if (t.kind === 'temporal') {
				return (
					(entry.kind === 'date' || entry.kind === 'datetime') &&
					baseOp !== 'contains' &&
					compareDateIntervals(entry.interval, baseOp, t.rhsInterval)
				);
			}
			if (entry.kind !== 'text') return false;
			return baseOp === '=='
				? entry.value === t.rhsRaw
				: baseOp === 'contains'
					? t.rhsRaw.length > 0 && entry.value.includes(t.rhsRaw)
					: baseOp === '<'
						? entry.value < t.rhsRaw
						: baseOp === '<='
							? entry.value <= t.rhsRaw
							: baseOp === '>'
								? entry.value > t.rhsRaw
								: entry.value >= t.rhsRaw;
		});
	}

	if (rhs.kind === 'boolean') {
		return entry.kind === 'checkbox' && baseOp === '==' && entry.value === rhs.value;
	}
	if (rhs.kind === 'number' && propType !== 'date' && propType !== 'datetime') {
		if (entry.kind !== 'number' || baseOp === 'contains') return false;
		return baseOp === '=='
			? entry.value === rhs.value
			: baseOp === '<'
				? entry.value < rhs.value
				: baseOp === '<='
					? entry.value <= rhs.value
					: baseOp === '>'
						? entry.value > rhs.value
						: entry.value >= rhs.value;
	}
	if (
		rhs.kind === 'temporal' ||
		(rhs.kind === 'number' && (propType === 'date' || propType === 'datetime'))
	) {
		if ((entry.kind !== 'date' && entry.kind !== 'datetime') || baseOp === 'contains')
			return false;
		const parsed = parseTemporalExpr(rhs.raw, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone: resolvedConfig.timeZone,
			referenceTimeMs,
		});
		return parsed.ok && compareDateIntervals(entry.interval, baseOp, parsed.interval);
	}
	if (rhs.kind === 'string') {
		if (entry.kind !== 'text') return false;
		return baseOp === '=='
			? entry.value === rhs.value
			: baseOp === 'contains'
				? rhs.value.length > 0 && entry.value.includes(rhs.value)
				: baseOp === '<'
					? entry.value < rhs.value
					: baseOp === '<='
						? entry.value <= rhs.value
						: baseOp === '>'
							? entry.value > rhs.value
							: entry.value >= rhs.value;
	}
	return false;
}

function oracleEvalAst4VL(
	doc: NormalizedDocument,
	ast: SearchAST,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	state: OracleGraphState,
	collectionCtx: ObjectCollectionName | null,
	activeItem: Record<string, unknown> | null,
): Truth4VL {
	switch (ast.type) {
		case 'MATCH_ALL':
			return 'TRUE';
		case 'NOT':
			return not4VL(
				oracleEvalAst4VL(
					doc,
					ast.child,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					state,
					collectionCtx,
					activeItem,
				),
			);
		case 'LOGICAL': {
			if (ast.operator === 'AND') {
				let acc: Truth4VL = 'TRUE';
				for (const c of ast.children) {
					acc = and4VL(
						acc,
						oracleEvalAst4VL(
							doc,
							c,
							resolvedConfig,
							referenceTimeMs,
							hostDoc,
							state,
							collectionCtx,
							activeItem,
						),
					);
				}
				return acc;
			}
			let acc: Truth4VL = 'FALSE';
			for (const c of ast.children) {
				acc = or4VL(
					acc,
					oracleEvalAst4VL(
						doc,
						c,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
						state,
						collectionCtx,
						activeItem,
					),
				);
			}
			return acc;
		}
		case 'TAG_FILTER': {
			const list =
				activeItem !== null && Array.isArray(activeItem.tags)
					? (activeItem.tags as readonly string[])
					: doc.tags;
			return fromBoolean2VL(list.some((t) => tagMatchesHierarchical(t, ast.tag)));
		}
		case 'SEARCH_PROSE': {
			if (!state.proseIndex) return 'FALSE';
			const phrases = ast.items
				.filter((it): it is Extract<typeof it, { kind: 'phrase' }> => it.kind === 'phrase')
				.map((it) => ({ tokens: parseSearchQueryPhrase(it.value).tokens }));
			const tags = ast.items
				.filter((it): it is Extract<typeof it, { kind: 'tag' }> => it.kind === 'tag')
				.map((it) => it.tag);
			return fromBoolean2VL(
				state.proseIndex.matchesDocument(doc, {
					phrases,
					tags,
					near: ast.near,
					fuzzy: ast.fuzzy,
				}),
			);
		}
		case 'COLLECTION_BLOCK': {
			const items = getObjectCollectionItems(doc, ast.collection);
			for (const item of items) {
				if (
					oracleEvalAst4VL(
						doc,
						ast.filter,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
						state,
						ast.collection,
						item,
					) === 'TRUE'
				) {
					return 'TRUE';
				}
			}
			return 'FALSE';
		}
		case 'SCOPE_GRAPH_FILTER': {
			const targets = oracleResolveTargetPaths(
				ast.target,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				state,
			);
			return fromBoolean2VL(
				oracleHasSimplePath(
					doc,
					{ kind: 'scope', scope: ast.scope },
					ast.direction,
					ast.hops,
					targets,
					state,
				),
			);
		}
		case 'PROPERTY_GRAPH_FILTER': {
			const targets = oracleResolveTargetPaths(
				ast.target,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				state,
			);
			const edgeKind =
				ast.selector.kind === 'key'
					? ({ kind: 'prop_key', key: ast.selector.key } as const)
					: ({ kind: 'prop_cls', rawClassifier: ast.selector.rawClassifier } as const);
			return fromBoolean2VL(
				oracleHasSimplePath(doc, edgeKind, ast.direction, ast.hops, targets, state),
			);
		}
		case 'PREDICATE': {
			const { subject, predicate } = ast;
			let propType: ObsidianPropertyType = 'text';
			let entries: TypedPropertyValue[] = [];
			let hasOcc = false;
			let closedWorld = true;
			let unassigned = false;

			if (subject.kind === 'property') {
				closedWorld = false;
				unassigned = !isExplicitlyTypedQueryProperty(
					subject.key,
					resolvedConfig.propertyTypes,
				);
				propType = unassigned
					? 'text'
					: resolveQueryPropertyType(subject.key, resolvedConfig.propertyTypes);
				const occs = filterOccurrencesByKey(doc.propertyOccurrences, subject.key);
				hasOcc = occs.length > 0;
				entries = occs.flatMap((o) => o.typedValues);
			} else if (subject.kind === 'classifier') {
				closedWorld = false;
				const sel = compileClassifierSelector(subject.rawClassifier);
				if (!sel.ok) return 'VACUOUS';
				unassigned = selectorHasUnassignedKey(sel.selector, resolvedConfig.propertyTypes);
				const explicitKeys = sel.selector.literalKeys.filter((lk) =>
					isExplicitlyTypedQueryProperty(lk.lowerKey, resolvedConfig.propertyTypes),
				);
				if (explicitKeys.length > 0) {
					propType = resolveQueryPropertyType(
						explicitKeys[0]!.lowerKey,
						resolvedConfig.propertyTypes,
					);
					for (const lk of explicitKeys) {
						const t = resolveQueryPropertyType(
							lk.lowerKey,
							resolvedConfig.propertyTypes,
						);
						if (propType === 'date' && t === 'datetime') propType = 'datetime';
						else if (propType === 'text' && t === 'multitext') propType = 'multitext';
					}
				} else if (predicate.kind === 'compare') {
					const r = predicate.rhs;
					propType =
						r.kind === 'boolean'
							? 'checkbox'
							: r.kind === 'number'
								? 'number'
								: r.kind === 'temporal'
									? 'datetime'
									: 'text';
				}
				const occs = filterOccurrencesBySelector(doc.propertyOccurrences, sel.selector);
				hasOcc = occs.length > 0;
				entries = occs.flatMap((o) =>
					o.typedValues.filter(
						(tv) =>
							!(
								sel.selector.hasWildcardKey &&
								tv.kind === 'invalid' &&
								tv.expectedType !== propType
							),
					),
				);
			} else if (subject.kind === 'object_collection') {
				const items = getObjectCollectionItems(doc, subject.collection);
				if (predicate.kind === 'bare') return fromBoolean2VL(items.length > 0);
				if (predicate.kind === 'epistemic') {
					return evalClosedWorldCollectionEpistemic(
						items.length,
						predicate.state,
						predicate.negated,
					);
				}
				return 'FALSE';
			} else if (subject.kind === 'string_collection') {
				propType = 'multitext';
				const arr = doc[subject.collection];
				if (predicate.kind === 'bare') return fromBoolean2VL(arr.length > 0);
				if (predicate.kind === 'epistemic') {
					return evalClosedWorldCollectionEpistemic(
						arr.length,
						predicate.state,
						predicate.negated,
					);
				}
				entries = arr.map((s) => ({ kind: 'text', value: s }));
			} else if (subject.kind === 'file_field') {
				propType = FILE_SCALAR_FIELD_TYPES[subject.field];
				const rawVal = doc.file[subject.field];
				if (predicate.kind === 'bare') return fromBoolean2VL(rawVal !== '' && rawVal !== 0);
				if (predicate.kind === 'epistemic') {
					return evalRuntimeValueEpistemic(
						rawVal,
						true,
						predicate.state,
						predicate.negated,
					);
				}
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
					entries = toOracleEntries(
						rawVal,
						propType,
						resolvedConfig.timeZone,
						referenceTimeMs,
					);
				}
			} else if (subject.kind === 'collection_field') {
				const meta = OBJECT_COLLECTION_SCHEMAS[subject.collection][subject.field]!;
				propType = meta.propertyType;
				const items = getObjectCollectionItems(doc, subject.collection);
				for (const it of items) {
					const v = it[subject.field];
					if (v === null || v === undefined || v === '') continue;
					for (const tv of toOracleEntries(
						v,
						propType,
						resolvedConfig.timeZone,
						referenceTimeMs,
					)) {
						if (tv.kind !== 'null') entries.push(tv);
					}
				}
				if (predicate.kind === 'bare') {
					return fromBoolean2VL(
						entries.some((e) => (e.kind === 'checkbox' ? e.value === true : true)),
					);
				}
				if (predicate.kind === 'epistemic') {
					return evalClosedWorldCollectionEpistemic(
						entries.length,
						predicate.state,
						predicate.negated,
					);
				}
			} else {
				const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx!][subject.field]!;
				propType = meta.propertyType;
				closedWorld = !meta.nullable;
				const itemVal = activeItem ? activeItem[subject.field] : undefined;
				entries = toOracleEntries(
					itemVal,
					propType,
					resolvedConfig.timeZone,
					referenceTimeMs,
				);
				hasOcc = true;
				if (predicate.kind === 'epistemic') {
					if (meta.isArray && Array.isArray(itemVal)) {
						return evalClosedWorldCollectionEpistemic(
							itemVal.length,
							predicate.state,
							predicate.negated,
						);
					}
					return evalRuntimeValueEpistemic(
						itemVal,
						true,
						predicate.state,
						predicate.negated,
					);
				}
			}

			if (predicate.kind === 'bare') {
				if (closedWorld) {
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
				return evalOpenWorldEpistemic(hasOcc, entries, predicate.state, predicate.negated);
			}

			const { operator, rhs } = predicate;
			if (
				(operator === '==' || operator === '!=') &&
				(rhs.kind === 'null' || (rhs.kind === 'string' && rhs.value === ''))
			) {
				const low = classifyEmptyComparisonLowering(
					operator,
					rhs,
					unassigned ? 'text' : propType,
				);
				if (low.kind === 'epistemic_null') {
					if (subject.kind === 'string_collection') {
						return evalClosedWorldCollectionEpistemic(
							doc[subject.collection].length,
							'null',
							low.negated,
						);
					}
					if (subject.kind === 'collection_field') {
						return evalClosedWorldCollectionEpistemic(
							entries.length,
							'null',
							low.negated,
						);
					}
					if (subject.kind === 'file_field') {
						return evalRuntimeValueEpistemic(
							doc.file[subject.field],
							true,
							'null',
							low.negated,
						);
					}
					if (subject.kind === 'item_field') {
						const itemVal = activeItem ? activeItem[subject.field] : undefined;
						if (Array.isArray(itemVal)) {
							return evalClosedWorldCollectionEpistemic(
								itemVal.length,
								'null',
								low.negated,
							);
						}
						return evalRuntimeValueEpistemic(itemVal, true, 'null', low.negated);
					}
					return evalOpenWorldEpistemic(hasOcc, entries, 'null', low.negated);
				}
			}

			if (rhs.kind === 'this') {
				if (!hostDoc) return 'VACUOUS';
				const res = resolveThisReference(hostDoc, rhs.segments);
				if (
					!res.resolved ||
					(!unassigned &&
						!res.values.some(
							(v) =>
								coerceHostScalarForProperty(
									v,
									propType,
									resolvedConfig.timeZone,
									referenceTimeMs,
								).ok,
						)) ||
					(unassigned && res.values.length === 0)
				) {
					return 'VACUOUS';
				}
			} else if (rhs.kind === 'query') {
				const scalars = resolveQueryScalarValues(
					state.priorQueryDocs?.get(rhs.queryName),
					rhs.segments,
				);
				const targets = coerceQueryScalarsForProperty(
					scalars,
					propType,
					resolvedConfig.timeZone,
					referenceTimeMs,
					unassigned,
				);
				if (targets.length === 0) {
					return closedWorld ? 'FALSE' : 'VACUOUS';
				}
			}

			const baseOp: Exclude<QueryComparisonOperator, '!='> =
				operator === '!=' ? '==' : operator;

			if (closedWorld) {
				const hit = entries.some(
					(e) =>
						e.kind !== 'null' &&
						e.kind !== 'invalid' &&
						oracleCompareValidEntry(
							e,
							baseOp,
							rhs,
							propType,
							resolvedConfig,
							referenceTimeMs,
							hostDoc,
							state,
						),
				);
				return fromBoolean2VL(operator === '!=' ? !hit : hit);
			}

			if (unassigned) {
				const temporalCtx = { timeZone: resolvedConfig.timeZone, referenceTimeMs };
				if (baseOp === 'matches') {
					const openMatch = reduceOpenWorldEntries4VL(
						entries,
						(e) =>
							rhs.kind === 'regex' &&
							evalRegexMatch(
								stringifyValidEntryForTextOp(e),
								rhs.pattern,
								rhs.flags,
							) === true,
					);
					return operator === '!=' ? not4VL(openMatch) : openMatch;
				}
				if (rhs.kind === 'this' || rhs.kind === 'query') {
					const scalars =
						rhs.kind === 'this'
							? hostDoc
								? resolveThisReference(hostDoc, rhs.segments).values
								: []
							: resolveQueryScalarValues(
									state.priorQueryDocs?.get(rhs.queryName),
									rhs.segments,
								);
					const rhsOperands = scalars.map((v) =>
						hostTargetToRuntimeOperand(
							coerceHostScalarForUnassignedProperty(v, resolvedConfig.timeZone),
						),
					);
					const dynRes = reduceOpenWorldTruths4VL(entries, (e) => {
						const lhs = entryToRuntimeOperand(e);
						return reduceElementTruths4VL(
							rhsOperands.map((rOpnd) =>
								compareRuntimeOperands4VL(baseOp, lhs, rOpnd, temporalCtx),
							),
						);
					});
					return operator === '!=' ? not4VL(dynRes) : dynRes;
				}
				if (rhs.kind === 'boolean') {
					const rOpnd = { kind: 'checkbox' as const, value: rhs.value };
					const res = reduceOpenWorldTruths4VL(entries, (e) =>
						compareRuntimeOperands4VL(
							baseOp,
							entryToRuntimeOperand(e),
							rOpnd,
							temporalCtx,
						),
					);
					return operator === '!=' ? not4VL(res) : res;
				}
				if (rhs.kind === 'number') {
					const rOpnd = { kind: 'number' as const, value: rhs.value };
					const res = reduceOpenWorldTruths4VL(entries, (e) =>
						compareRuntimeOperands4VL(
							baseOp,
							entryToRuntimeOperand(e),
							rOpnd,
							temporalCtx,
						),
					);
					return operator === '!=' ? not4VL(res) : res;
				}
				if (rhs.kind === 'temporal') {
					const parsed = parseTemporalExpr(rhs.raw, {
						allowYearOnly: true,
						allowRelative: true,
						timeZone: resolvedConfig.timeZone,
						referenceTimeMs,
					});
					if (!parsed.ok) return 'FALSE';
					const rOpnd = {
						kind: 'temporal' as const,
						interval: parsed.interval,
						raw: rhs.raw,
					};
					const res = reduceOpenWorldTruths4VL(entries, (e) =>
						compareRuntimeOperands4VL(
							baseOp,
							entryToRuntimeOperand(e),
							rOpnd,
							temporalCtx,
						),
					);
					return operator === '!=' ? not4VL(res) : res;
				}
				if (rhs.kind === 'string') {
					const rOpnd = { kind: 'text' as const, value: rhs.value };
					const res = reduceOpenWorldTruths4VL(entries, (e) =>
						compareRuntimeOperands4VL(
							baseOp,
							entryToRuntimeOperand(e),
							rOpnd,
							temporalCtx,
						),
					);
					return operator === '!=' ? not4VL(res) : res;
				}
				return 'FALSE';
			}

			const openRes = reduceOpenWorldEntries4VL(entries, (e) =>
				oracleCompareValidEntry(
					e,
					baseOp,
					rhs,
					propType,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					state,
				),
			);
			return operator === '!=' ? not4VL(openRes) : openRes;
		}
	}
}

export function oracleEvaluateDoc(
	doc: NormalizedDocument,
	prepared: PreparedQuery,
	proseIndex?: ProseIndex,
): boolean {
	if (doc.normalizationFingerprint !== prepared.resolvedConfig.normalizationFingerprint) {
		throw new Error(`Document "${doc.file.path}" normalizationFingerprint mismatch.`);
	}
	const allDocs =
		prepared.hostDoc && prepared.hostDoc.file.path !== doc.file.path
			? [doc, prepared.hostDoc]
			: [doc];
	const docsByPath = new Map<string, NormalizedDocument>();
	for (const d of allDocs) docsByPath.set(d.file.path, d);
	return matchesWhereBoundary(
		oracleEvalAst4VL(
			doc,
			prepared.ast,
			prepared.resolvedConfig,
			prepared.referenceTimeMs,
			prepared.hostDoc,
			{ docsByPath, allDocs, proseIndex },
			null,
			null,
		),
	);
}

export function oracleEvaluateVault(
	docs: readonly NormalizedDocument[],
	prepared: PreparedQuery,
	priorQueryDocs?: ReadonlyMap<string, readonly NormalizedDocument[]>,
	proseIndex?: ProseIndex,
): VaultEvaluationReport {
	const { ast, resolvedConfig, referenceTimeMs, hostDoc } = prepared;
	const expectedFp = resolvedConfig.normalizationFingerprint;
	const queriedKeys = collectReferencedPropertyKeys(ast);
	const expectations = extractUnassignedTargetExpectations(
		ast,
		resolvedConfig,
		referenceTimeMs,
		hostDoc,
	);
	const matches: NormalizedDocument[] = [];
	const propertyDiagnostics: DocumentDiagnostic[] = [];

	for (const doc of docs) {
		if (doc.normalizationFingerprint !== expectedFp) {
			throw new Error(
				`Document "${doc.file.path}" normalizationFingerprint mismatch: expected ${expectedFp}, got ${doc.normalizationFingerprint}`,
			);
		}
	}

	const overlay = buildVaultFrontmatterEvalOverlay(docs, resolvedConfig);
	const evalDocs = overlay ? docs.map((d) => overlay.get(d) ?? d) : docs;
	const docsByPath = new Map<string, NormalizedDocument>();
	for (const evalDoc of evalDocs) {
		docsByPath.set(evalDoc.file.path, evalDoc);
	}
	const state: OracleGraphState = { docsByPath, allDocs: evalDocs, priorQueryDocs, proseIndex };
	const matchAllKeys = queriedKeys.has('*');
	const diagGraphCtx = expectations.some((e) => e.target.kind === 'query')
		? createGraphEvaluationContext(new VaultGraphSnapshot(evalDocs), priorQueryDocs)
		: undefined;

	for (let i = 0; i < docs.length; i++) {
		const doc = docs[i]!;
		const evalDoc = evalDocs[i]!;
		if (
			matchesWhereBoundary(
				oracleEvalAst4VL(
					evalDoc,
					ast,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					state,
					null,
					null,
				),
			)
		) {
			matches.push(doc);
		}
		if (queriedKeys.size > 0 && evalDoc.diagnostics.length > 0) {
			for (const diag of evalDoc.diagnostics) {
				if (matchAllKeys || queriedKeys.has(diag.propertyKey)) {
					propertyDiagnostics.push(diag);
				}
			}
		}
		if (expectations.length > 0) {
			propertyDiagnostics.push(
				...collectQueryTargetCoercionDiagnostics(
					evalDoc,
					expectations,
					resolvedConfig,
					referenceTimeMs,
					diagGraphCtx
						? { backlinks: () => evalDoc.backlinks ?? [], graphContext: diagGraphCtx }
						: undefined,
				),
			);
		}
	}

	return { matches, propertyDiagnostics };
}
