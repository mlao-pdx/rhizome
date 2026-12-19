import {
	compileClassifierSelector,
	type CompiledClassifierSelector,
} from '../scanner/classifier-selector';
import { parseSearchQueryPhrase } from '../scanner/prose-stopwords';
import { astUsesProseSearch, collectReferencedPropertyKeys } from './ast-utils';
import type { ObjectCollectionName } from './collection-schema';
import { parseComparisonOperator } from './comparison-operator';
import { classifyEmptyComparisonLowering, type EpistemicStateKeyword } from './epistemic-4vl';
import { astUsesGraphFeatures } from './graph-dag';
import { validateRegexLiteral } from './literals';
import type { CompiledProseSearchClause } from './prose-index';
import {
	extractUnassignedTargetExpectations,
	type UnassignedTargetExpectation,
} from './query-coercion-diagnostics';
import {
	hasKnownDurationDomain,
	hasKnownNumericDomain,
	hasKnownTemporalDomain,
	isFastDurationCandidate,
	isFastNumericCandidate,
	isFastTemporalCandidate,
} from './scalar-expr-eval';
import {
	classifyStaticScalarExprDomain,
	compileScalarExpr,
	compileSubjectPlan,
	domainHintToPropType,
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

			if (operator === '==' || operator === '!=') {
				for (const [subjSide, otherSide] of [[lhs, rhs] as const, [rhs, lhs] as const]) {
					if (
						subjSide.kind === 'subject' &&
						(otherSide.kind === 'null' ||
							(otherSide.kind === 'string' && otherSide.value === ''))
					) {
						const compiledSubj = compileSubjectPlan(
							subjSide.subject,
							null,
							resolvedConfig,
							referenceTimeMs,
							collectionCtx,
						).subject;
						const effType =
							(compiledSubj.kind === 'property' ||
								compiledSubj.kind === 'classifier') &&
							compiledSubj.unassigned
								? 'text'
								: 'propType' in compiledSubj
									? compiledSubj.propType
									: 'multitext';
						const low = classifyEmptyComparisonLowering(operator, otherSide, effType);
						if (low.kind === 'epistemic_null') {
							return {
								type: 'PREDICATE',
								kind: 'epistemic',
								subject: compiledSubj,
								state: 'null',
								negated: low.negated,
							};
						}
					}
				}
				if (lhs.kind === 'null' || rhs.kind === 'null') {
					const nonNullSide = lhs.kind === 'null' ? rhs : lhs;
					return {
						type: 'PREDICATE',
						kind: 'null_expr',
						expr: compileScalarExpr(
							nonNullSide,
							null,
							resolvedConfig,
							referenceTimeMs,
							hostDoc,
							collectionCtx,
						),
						negated: operator === '!=',
					};
				}
			}

			const lhsDom = classifyStaticScalarExprDomain(rhs, resolvedConfig, collectionCtx);
			const rhsDom = classifyStaticScalarExprDomain(lhs, resolvedConfig, collectionCtx);
			const lhsHint = domainHintToPropType(lhsDom);
			const rhsHint = domainHintToPropType(rhsDom);
			const compiledLhs = compileScalarExpr(
				lhs,
				lhsHint,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
				lhsDom,
			);

			const parsedOp = parseComparisonOperator(operator);
			if (parsedOp?.baseOp === 'matches') {
				if (rhs.kind !== 'regex') throw new Error('Non-regex RHS reached matches plan.');
				const rx = validateRegexLiteral(rhs.pattern, rhs.flags);
				if (rx === null) throw new Error(`Invalid regex literal "${rhs.raw}" in plan.`);
				return {
					type: 'PREDICATE',
					kind: 'compare',
					lhs: compiledLhs,
					operator,
					rhs: compiledLhs,
					compiledRegex: rx,
					fastKind: 'none',
				};
			}

			const compiledRhs = compileScalarExpr(
				rhs,
				rhsHint,
				resolvedConfig,
				referenceTimeMs,
				hostDoc,
				collectionCtx,
				rhsDom,
			);

			let fastKind: 'numeric' | 'temporal' | 'duration' | 'none' = 'none';
			if (
				collectionCtx === null &&
				parsedOp &&
				!parsedOp.lhsNullable &&
				!parsedOp.rhsNullable &&
				parsedOp.baseOp !== 'in' &&
				parsedOp.baseOp !== 'contains' &&
				parsedOp.baseOp !== 'overlaps'
			) {
				if (
					(hasKnownNumericDomain(compiledLhs) || hasKnownNumericDomain(compiledRhs)) &&
					isFastNumericCandidate(compiledLhs) &&
					isFastNumericCandidate(compiledRhs)
				) {
					fastKind = 'numeric';
				} else if (
					(hasKnownTemporalDomain(compiledLhs) || hasKnownTemporalDomain(compiledRhs)) &&
					isFastTemporalCandidate(compiledLhs) &&
					isFastTemporalCandidate(compiledRhs)
				) {
					fastKind = 'temporal';
				} else if (
					(hasKnownDurationDomain(compiledLhs) || hasKnownDurationDomain(compiledRhs)) &&
					isFastDurationCandidate(compiledLhs) &&
					isFastDurationCandidate(compiledRhs)
				) {
					fastKind = 'duration';
				}
			}

			return {
				type: 'PREDICATE',
				kind: 'compare',
				lhs: compiledLhs,
				operator,
				rhs: compiledRhs,
				compiledRegex: null,
				fastKind,
			};
		}
	}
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
