import {
	compileClassifierSelector,
	type CompiledClassifierSelector,
} from '../scanner/classifier-selector';
import { parseSearchQueryPhrase } from '../scanner/prose-stopwords';
import { astUsesProseSearch, collectReferencedPropertyKeys } from './ast-utils';
import {
	FILE_SCALAR_FIELD_TYPES,
	OBJECT_COLLECTION_SCHEMAS,
	type FileScalarFieldName,
	type ObjectCollectionName,
	type StringCollectionName,
} from './collection-schema';
import { classifyEmptyComparisonLowering, type EpistemicStateKeyword } from './epistemic-4vl';
import { astUsesGraphFeatures } from './graph-dag';
import {
	coerceHostScalarForProperty,
	coerceHostScalarForUnassignedProperty,
	resolveThisReference,
	type CoercedHostPropertyTarget,
} from './host-reference';
import { validateRegexLiteral } from './literals';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import type { CompiledProseSearchClause } from './prose-index';
import {
	extractUnassignedTargetExpectations,
	selectorHasUnassignedKey,
	type UnassignedTargetExpectation,
} from './query-coercion-diagnostics';
import { parseTemporalExpr } from './temporal';
import type {
	DateInterval,
	GraphDirection,
	GraphScopeName,
	HopBounds,
	NormalizedDocument,
	ObsidianPropertyType,
	PreparedQuery,
	QueryComparisonOperator,
	QueryRhsOperandAST,
	ResolvedEngineConfig,
	SearchAST,
} from './types';

export type CompiledTargetValue =
	| { readonly kind: 'boolean'; readonly value: boolean }
	| { readonly kind: 'number'; readonly value: number }
	| { readonly kind: 'text'; readonly value: string }
	| { readonly kind: 'temporal'; readonly interval: DateInterval }
	| { readonly kind: 'regex'; readonly regex: RegExp }
	| {
			readonly kind: 'this';
			readonly resolved: boolean;
			readonly targets: ReadonlyArray<
				Exclude<CoercedHostPropertyTarget, { readonly ok: false }>
			>;
	  }
	| {
			readonly kind: 'query';
			readonly queryName: string;
			readonly segments: readonly string[];
			readonly propType: ObsidianPropertyType;
			readonly unassigned: boolean;
			readonly timeZone: string;
			readonly referenceTimeMs: number;
	  };

export type CompiledPredicateSpec =
	| { readonly kind: 'bare' }
	| {
			readonly kind: 'epistemic';
			readonly state: EpistemicStateKeyword;
			readonly negated: boolean;
	  }
	| {
			readonly kind: 'compare';
			readonly operator: QueryComparisonOperator;
			readonly target: CompiledTargetValue;
	  };

export type CompiledSubjectSpec =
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

export type CompiledGraphTarget =
	| { readonly kind: 'subquery'; readonly root: CompiledSearchNode }
	| { readonly kind: 'query_ref'; readonly queryName: string }
	| { readonly kind: 'this_ref'; readonly hostPath: string | null };

export type CompiledSearchNode =
	| { readonly type: 'MATCH_ALL' }
	| { readonly type: 'NOT'; readonly child: CompiledSearchNode }
	| {
			readonly type: 'LOGICAL';
			readonly operator: 'AND' | 'OR';
			readonly children: readonly CompiledSearchNode[];
	  }
	| { readonly type: 'TAG_FILTER'; readonly tag: string }
	| { readonly type: 'SEARCH_PROSE'; readonly clause: CompiledProseSearchClause }
	| {
			readonly type: 'PREDICATE';
			readonly subject: CompiledSubjectSpec;
			readonly predicate: CompiledPredicateSpec;
	  }
	| {
			readonly type: 'COLLECTION_BLOCK';
			readonly collection: ObjectCollectionName;
			readonly filter: CompiledSearchNode;
	  }
	| {
			readonly type: 'SCOPE_GRAPH_FILTER';
			readonly scope: GraphScopeName;
			readonly direction: GraphDirection;
			readonly hops: HopBounds;
			readonly target: CompiledGraphTarget;
	  }
	| {
			readonly type: 'PROPERTY_GRAPH_FILTER';
			readonly selector:
				| { readonly kind: 'key'; readonly key: string }
				| { readonly kind: 'classifier'; readonly compiled: CompiledClassifierSelector };
			readonly direction: GraphDirection;
			readonly hops: HopBounds;
			readonly target: CompiledGraphTarget;
	  };

export interface ExecutionPlan {
	readonly root: CompiledSearchNode;
	readonly queriedKeys: ReadonlySet<string>;
	readonly expectedFingerprint: string;
	readonly usesGraph: boolean;
	readonly usesProseSearch: boolean;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly referenceTimeMs: number;
	readonly unassignedTargetExpectations: readonly UnassignedTargetExpectation[];
}

const planCache = new WeakMap<PreparedQuery, ExecutionPlan>();

function compileTargetValue(
	rhs: QueryRhsOperandAST,
	propType: ObsidianPropertyType,
	unassigned: boolean,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc?: NormalizedDocument | null,
): CompiledTargetValue {
	switch (rhs.kind) {
		case 'boolean':
			return { kind: 'boolean', value: rhs.value };
		case 'number':
			if (!unassigned && (propType === 'date' || propType === 'datetime')) {
				const parsed = parseTemporalExpr(rhs.raw, {
					allowYearOnly: true,
					allowRelative: true,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				});
				if (!parsed.ok) {
					throw new Error(`Invalid temporal year "${rhs.raw}" reached execution plan.`);
				}
				return { kind: 'temporal', interval: parsed.interval };
			}
			return { kind: 'number', value: rhs.value };
		case 'string':
			return { kind: 'text', value: rhs.value };
		case 'temporal': {
			const parsed = parseTemporalExpr(rhs.raw, {
				allowYearOnly: true,
				allowRelative: true,
				timeZone: resolvedConfig.timeZone,
				referenceTimeMs,
			});
			if (!parsed.ok) {
				throw new Error(`Invalid temporal literal "${rhs.raw}" reached execution plan.`);
			}
			return { kind: 'temporal', interval: parsed.interval };
		}
		case 'regex': {
			const rx = validateRegexLiteral(rhs.pattern, rhs.flags);
			if (rx === null) {
				throw new Error(`Invalid regex literal "${rhs.raw}" reached execution plan.`);
			}
			return { kind: 'regex', regex: rx };
		}
		case 'this': {
			if (!hostDoc) {
				return { kind: 'this', resolved: false, targets: [] };
			}
			const res = resolveThisReference(hostDoc, rhs.segments);
			if (!res.resolved) {
				return { kind: 'this', resolved: false, targets: [] };
			}
			const targets = unassigned
				? res.values.map((v) =>
						coerceHostScalarForUnassignedProperty(v, resolvedConfig.timeZone),
					)
				: res.values
						.map((v) =>
							coerceHostScalarForProperty(
								v,
								propType,
								resolvedConfig.timeZone,
								referenceTimeMs,
							),
						)
						.filter(
							(c): c is Exclude<CoercedHostPropertyTarget, { readonly ok: false }> =>
								c.ok,
						);
			return { kind: 'this', resolved: true, targets };
		}
		case 'query':
			return {
				kind: 'query',
				queryName: rhs.queryName,
				segments: rhs.segments,
				propType,
				unassigned,
				timeZone: resolvedConfig.timeZone,
				referenceTimeMs,
			};
		case 'null':
			throw new Error('Unlowered null RHS reached compileTargetValue.');
	}
}

function compileSearchNode(
	ast: SearchAST,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	collectionCtx: ObjectCollectionName | null,
): CompiledSearchNode {
	switch (ast.type) {
		case 'MATCH_ALL':
			return { type: 'MATCH_ALL' };
		case 'NOT':
			return {
				type: 'NOT',
				child: compileSearchNode(
					ast.child,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					collectionCtx,
				),
			};
		case 'LOGICAL':
			return {
				type: 'LOGICAL',
				operator: ast.operator,
				children: ast.children.map((c) =>
					compileSearchNode(c, resolvedConfig, referenceTimeMs, hostDoc, collectionCtx),
				),
			};
		case 'TAG_FILTER':
			return { type: 'TAG_FILTER', tag: ast.tag };
		case 'SEARCH_PROSE': {
			const phrases = ast.items
				.filter((it): it is Extract<typeof it, { kind: 'phrase' }> => it.kind === 'phrase')
				.map((it) => ({ tokens: parseSearchQueryPhrase(it.value).tokens }));
			const tags = ast.items
				.filter((it): it is Extract<typeof it, { kind: 'tag' }> => it.kind === 'tag')
				.map((it) => it.tag);
			return {
				type: 'SEARCH_PROSE',
				clause: { phrases, tags, near: ast.near, fuzzy: ast.fuzzy },
			};
		}
		case 'COLLECTION_BLOCK':
			return {
				type: 'COLLECTION_BLOCK',
				collection: ast.collection,
				filter: compileSearchNode(
					ast.filter,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					ast.collection,
				),
			};
		case 'SCOPE_GRAPH_FILTER':
			return {
				type: 'SCOPE_GRAPH_FILTER',
				scope: ast.scope,
				direction: ast.direction,
				hops: ast.hops,
				target: compileGraphTarget(ast.target, resolvedConfig, referenceTimeMs, hostDoc),
			};
		case 'PROPERTY_GRAPH_FILTER': {
			if (ast.selector.kind === 'key') {
				return {
					type: 'PROPERTY_GRAPH_FILTER',
					selector: { kind: 'key', key: ast.selector.key },
					direction: ast.direction,
					hops: ast.hops,
					target: compileGraphTarget(
						ast.target,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
					),
				};
			}
			const sel = compileClassifierSelector(ast.selector.rawClassifier);
			if (!sel.ok) {
				throw new Error(`Invalid classifier "${ast.selector.rawClassifier}" in plan.`);
			}
			return {
				type: 'PROPERTY_GRAPH_FILTER',
				selector: { kind: 'classifier', compiled: sel.selector },
				direction: ast.direction,
				hops: ast.hops,
				target: compileGraphTarget(ast.target, resolvedConfig, referenceTimeMs, hostDoc),
			};
		}
		case 'PREDICATE': {
			const subj = ast.subject;
			let compiledSubject: CompiledSubjectSpec;
			let propType: ObsidianPropertyType = 'text';
			let unassigned = false;

			switch (subj.kind) {
				case 'property':
					unassigned = !isExplicitlyTypedQueryProperty(
						subj.key,
						resolvedConfig.propertyTypes,
					);
					propType = unassigned
						? 'text'
						: resolveQueryPropertyType(subj.key, resolvedConfig.propertyTypes);
					compiledSubject = { kind: 'property', key: subj.key, propType, unassigned };
					break;
				case 'classifier': {
					const sel = compileClassifierSelector(subj.rawClassifier);
					if (!sel.ok) {
						throw new Error(`Invalid classifier "${subj.rawClassifier}" in plan.`);
					}
					unassigned = selectorHasUnassignedKey(
						sel.selector,
						resolvedConfig.propertyTypes,
					);
					const explicitKeys = sel.selector.literalKeys.filter((lk) =>
						isExplicitlyTypedQueryProperty(lk.lowerKey, resolvedConfig.propertyTypes),
					);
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
							else if (propType === 'text' && t === 'multitext')
								propType = 'multitext';
						}
					} else if (ast.predicate.kind === 'compare') {
						const r = ast.predicate.rhs;
						if (r.kind === 'boolean') propType = 'checkbox';
						else if (r.kind === 'number') propType = 'number';
						else if (r.kind === 'temporal') propType = 'datetime';
						else propType = 'text';
					}
					compiledSubject = {
						kind: 'classifier',
						selector: sel.selector,
						propType,
						wildcardKey: sel.selector.hasWildcardKey,
						unassigned,
					};
					break;
				}
				case 'file_field':
					propType = FILE_SCALAR_FIELD_TYPES[subj.field];
					compiledSubject = {
						kind: 'file_field',
						field: subj.field,
						propType,
						timeZone: resolvedConfig.timeZone,
						referenceTimeMs,
					};
					break;
				case 'string_collection':
					propType = 'multitext';
					compiledSubject = { kind: 'string_collection', collection: subj.collection };
					break;
				case 'object_collection':
					compiledSubject = { kind: 'object_collection', collection: subj.collection };
					break;
				case 'collection_field': {
					const meta = OBJECT_COLLECTION_SCHEMAS[subj.collection][subj.field]!;
					propType = meta.propertyType;
					compiledSubject = {
						kind: 'collection_field',
						collection: subj.collection,
						field: subj.field,
						propType,
						isArray: meta.isArray,
						timeZone: resolvedConfig.timeZone,
						referenceTimeMs,
					};
					break;
				}
				case 'item_field': {
					const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx!][subj.field]!;
					propType = meta.propertyType;
					compiledSubject = {
						kind: 'item_field',
						field: subj.field,
						propType,
						nullable: meta.nullable,
						isArray: meta.isArray,
						timeZone: resolvedConfig.timeZone,
						referenceTimeMs,
					};
					break;
				}
			}

			if (ast.predicate.kind === 'bare') {
				return {
					type: 'PREDICATE',
					subject: compiledSubject,
					predicate: { kind: 'bare' },
				};
			}
			if (ast.predicate.kind === 'epistemic') {
				return {
					type: 'PREDICATE',
					subject: compiledSubject,
					predicate: {
						kind: 'epistemic',
						state: ast.predicate.state,
						negated: ast.predicate.negated,
					},
				};
			}

			const { operator, rhs } = ast.predicate;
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
					return {
						type: 'PREDICATE',
						subject: compiledSubject,
						predicate: {
							kind: 'epistemic',
							state: 'null',
							negated: low.negated,
						},
					};
				}
			}

			return {
				type: 'PREDICATE',
				subject: compiledSubject,
				predicate: {
					kind: 'compare',
					operator,
					target: compileTargetValue(
						rhs,
						propType,
						unassigned,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
					),
				},
			};
		}
	}
}

function compileGraphTarget(
	target: Extract<SearchAST, { type: 'SCOPE_GRAPH_FILTER' }>['target'],
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
): CompiledGraphTarget {
	if (target.kind === 'subquery') {
		return {
			kind: 'subquery',
			root: compileSearchNode(target.ast, resolvedConfig, referenceTimeMs, hostDoc, null),
		};
	}
	if (target.kind === 'query_ref') {
		return { kind: 'query_ref', queryName: target.queryName };
	}
	return { kind: 'this_ref', hostPath: hostDoc ? hostDoc.file.path : null };
}

/**
 * Compiles and memoizes an `ExecutionPlan` for `prepared`.
 */
export function getExecutionPlan(prepared: PreparedQuery): ExecutionPlan {
	const cached = planCache.get(prepared);
	if (cached !== undefined) {
		return cached;
	}
	const { ast, resolvedConfig, referenceTimeMs, hostDoc } = prepared;
	const plan: ExecutionPlan = {
		root: compileSearchNode(ast, resolvedConfig, referenceTimeMs, hostDoc, null),
		queriedKeys: collectReferencedPropertyKeys(ast),
		expectedFingerprint: resolvedConfig.normalizationFingerprint,
		usesGraph: astUsesGraphFeatures(ast),
		usesProseSearch: astUsesProseSearch(ast),
		resolvedConfig,
		referenceTimeMs,
		unassignedTargetExpectations: extractUnassignedTargetExpectations(
			ast,
			resolvedConfig,
			referenceTimeMs,
			hostDoc,
		),
	};
	planCache.set(prepared, plan);
	return plan;
}
