import {
	compileClassifierSelector,
	type CompiledClassifierSelector,
} from '../scanner/classifier-selector';
import { parseSearchQueryPhrase } from '../scanner/prose-stopwords';
import { astUsesProseSearch, collectReferencedPropertyKeys } from './ast-utils';
import { astUsesMentions, astUsesProseHierarchy } from './prose-mentions-usage';
import type { ObjectCollectionName } from './collection-schema';
import type { EpistemicStateKeyword } from './epistemic-4vl';
import { compileComparePredicatePlan } from './execution-plan-compare';
import { astUsesGraphFeatures } from './graph-dag';
import type { QueryImportsMap } from './import-reference';
import type { CompiledProseSearchClause } from './prose-index';
import {
	extractUnassignedTargetExpectations,
	type UnassignedTargetExpectation,
} from './query-coercion-diagnostics';
import {
	compileScalarExpr,
	compileSubjectPlan,
	type CompiledScalarExpr,
	type CompiledSubjectPlan,
} from './scalar-expr-plan';
import type {
	GraphDirection,
	GraphScopeName,
	HopBounds,
	NormalizedDocument,
	PreparedQuery,
	QueryComparisonOperator,
	QueryThresholdOperator,
	ResolvedEngineConfig,
	SearchAST,
} from './types';

export type CompiledSubjectSpec = CompiledSubjectPlan;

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
			readonly kind: 'bare';
			readonly subject: CompiledSubjectPlan;
	  }
	| {
			readonly type: 'PREDICATE';
			readonly kind: 'epistemic';
			readonly subject: CompiledSubjectPlan;
			readonly state: EpistemicStateKeyword;
			readonly negated: boolean;
	  }
	| {
			readonly type: 'PREDICATE';
			readonly kind: 'null_expr';
			readonly expr: CompiledScalarExpr;
			readonly negated: boolean;
	  }
	| {
			readonly type: 'PREDICATE';
			readonly kind: 'compare';
			readonly lhs: CompiledScalarExpr;
			readonly operator: QueryComparisonOperator;
			readonly rhs: CompiledScalarExpr;
			readonly compiledRegex: RegExp | null;
			readonly fastKind: 'numeric' | 'temporal' | 'duration' | 'none';
	  }
	| {
			readonly type: 'THRESHOLD_COMPARE';
			readonly condition: CompiledSearchNode;
			readonly operator: QueryThresholdOperator;
			readonly threshold: CompiledScalarExpr;
			readonly conditionOnLeft: boolean;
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
	readonly usesProse: boolean;
	readonly usesMentions: boolean;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly referenceTimeMs: number;
	readonly unassignedTargetExpectations: readonly UnassignedTargetExpectation[];
}

const planCache = new WeakMap<PreparedQuery, ExecutionPlan>();

function compileGraphTarget(
	target: Extract<SearchAST, { type: 'SCOPE_GRAPH_FILTER' }>['target'],
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	imports?: QueryImportsMap,
): CompiledGraphTarget {
	if (target.kind === 'subquery') {
		return {
			kind: 'subquery',
			root: compileSearchNode(
				target.ast,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				null,
				imports,
			),
		};
	}
	return target.kind === 'query_ref'
		? { kind: 'query_ref', queryName: target.queryName }
		: { kind: 'this_ref', hostPath: hostDoc ? hostDoc.file.path : null };
}

function compileSearchNode(
	ast: SearchAST,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	collectionCtx: ObjectCollectionName | null,
	imports?: QueryImportsMap,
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
					imports,
				),
			};
		case 'LOGICAL':
			return {
				type: 'LOGICAL',
				operator: ast.operator,
				children: ast.children.map((c) =>
					compileSearchNode(
						c,
						resolvedConfig,
						referenceTimeMs,
						hostDoc,
						collectionCtx,
						imports,
					),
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
					imports,
				),
			};
		case 'THRESHOLD_COMPARE':
			return {
				type: 'THRESHOLD_COMPARE',
				condition: compileSearchNode(
					ast.condition,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					collectionCtx,
					imports,
				),
				operator: ast.operator,
				threshold: compileScalarExpr(
					ast.threshold,
					'number',
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					collectionCtx,
					'number',
					imports,
				),
				conditionOnLeft: ast.conditionOnLeft,
			};
		case 'SCOPE_GRAPH_FILTER':
			return {
				type: 'SCOPE_GRAPH_FILTER',
				scope: ast.scope,
				direction: ast.direction,
				hops: ast.hops,
				target: compileGraphTarget(
					ast.target,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					imports,
				),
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
						imports,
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
				target: compileGraphTarget(
					ast.target,
					resolvedConfig,
					referenceTimeMs,
					hostDoc,
					imports,
				),
			};
		}
		case 'PREDICATE': {
			if (ast.predicate.kind === 'bare' || ast.predicate.kind === 'epistemic') {
				const subject = compileSubjectPlan(
					ast.predicate.subject,
					null,
					resolvedConfig,
					referenceTimeMs,
					collectionCtx,
				).subject;
				return ast.predicate.kind === 'bare'
					? { type: 'PREDICATE', kind: 'bare', subject }
					: {
							type: 'PREDICATE',
							kind: 'epistemic',
							subject,
							state: ast.predicate.state,
							negated: ast.predicate.negated,
						};
			}

			const { lhs, operator, rhs } = ast.predicate;
			return compileComparePredicatePlan(
				lhs,
				operator,
				rhs,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
				imports,
			);
		}
	}
}

export function getExecutionPlan(prepared: PreparedQuery): ExecutionPlan {
	const cached = planCache.get(prepared);
	if (cached !== undefined) return cached;
	const { ast, resolvedConfig, referenceTimeMs, hostDoc, imports } = prepared;
	const plan: ExecutionPlan = {
		root: compileSearchNode(ast, resolvedConfig, referenceTimeMs, hostDoc, null, imports),
		queriedKeys: collectReferencedPropertyKeys(ast),
		expectedFingerprint: resolvedConfig.normalizationFingerprint,
		usesGraph: astUsesGraphFeatures(ast),
		usesProseSearch: astUsesProseSearch(ast),
		usesProse: astUsesProseHierarchy(ast),
		usesMentions: astUsesMentions(ast),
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
