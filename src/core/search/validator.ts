import { compileClassifierSelector } from '../scanner/classifier-selector';
import type { ObjectCollectionName } from './collection-schema';
import { FORBIDDEN_KEYS } from './property-coercion';
import {
	checkKnownQueryRef,
	formatSubjectLabel,
	inferScalarExprInfo,
	validateComparePredicateNode,
	validateSubjectType,
	type ScalarValidationEnv,
} from './scalar-expr-validator';
import { validateThresholdCompareNode } from './scalar-expr-validator-uncertain';
import type {
	NormalizedDocument,
	PredicateNode,
	QuerySubjectAST,
	ResolvedEngineConfig,
	SearchAST,
	SearchDiagnostic,
} from './types';

export interface ValidationResult {
	readonly ast: SearchAST;
	readonly diagnostics: SearchDiagnostic[];
	readonly invalidPredicateNodes: ReadonlySet<PredicateNode>;
}

/**
 * Computes the Levenshtein edit distance between two strings.
 */
export function levenshteinDistance(a: string, b: string): number {
	const m = a.length;
	const n = b.length;
	if (m === 0) return n;
	if (n === 0) return m;

	let prev = new Array<number>(n + 1);
	let curr = new Array<number>(n + 1);
	for (let j = 0; j <= n; j++) prev[j] = j;

	for (let i = 1; i <= m; i++) {
		curr[0] = i;
		const aChar = a.charCodeAt(i - 1);
		for (let j = 1; j <= n; j++) {
			const cost = aChar === b.charCodeAt(j - 1) ? 0 : 1;
			curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
		}
		const tmp = prev;
		prev = curr;
		curr = tmp;
	}
	return prev[n]!;
}

/**
 * Legacy helper retained for diagnostic suggestion compatibility.
 */
export function suggestScopeHint(
	rawScope: string,
	resolvedConfig: ResolvedEngineConfig,
): string | null {
	const lower = rawScope.trim().toLowerCase();
	let bestMatch: string | null = null;
	let bestDist = 3;
	for (const candidate of resolvedConfig.getAllScopeNames()) {
		const dist = levenshteinDistance(lower, candidate.toLowerCase());
		if (dist <= 2 && dist < bestDist) {
			bestDist = dist;
			bestMatch = candidate;
		}
	}
	return bestMatch !== null ? `Did you mean "${bestMatch}"?` : null;
}

export function formatSubjectDisplay(subject: QuerySubjectAST): string {
	return formatSubjectLabel(subject);
}

/**
 * Validates semantic types, operators, classifier selectors, `this`, and `query` references.
 */
export function validateQueryAST(
	ast: SearchAST,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	initialInvalidPredicates?: ReadonlySet<PredicateNode>,
	hostDoc?: NormalizedDocument | null,
	knownQueryNames?: ReadonlySet<string>,
): ValidationResult {
	const diagnostics: SearchDiagnostic[] = [];
	const invalidPredicateNodes = new Set<PredicateNode>(initialInvalidPredicates);

	function visit(node: SearchAST, collectionCtx: ObjectCollectionName | null): void {
		const env: ScalarValidationEnv = {
			resolvedConfig,
			referenceTimeMs,
			hostDoc,
			knownQueryNames,
			collectionCtx,
			diagnostics,
			invalidPredicateNodes,
		};

		switch (node.type) {
			case 'MATCH_ALL':
			case 'TAG_FILTER':
			case 'SEARCH_PROSE':
				return;
			case 'NOT':
				visit(node.child, collectionCtx);
				return;
			case 'LOGICAL':
				for (const c of node.children) visit(c, collectionCtx);
				return;
			case 'COLLECTION_BLOCK':
				visit(node.filter, node.collection);
				return;
			case 'THRESHOLD_COMPARE':
				visit(node.condition, collectionCtx);
				validateThresholdCompareNode(node, env, inferScalarExprInfo);
				return;
			case 'PREDICATE':
				if (invalidPredicateNodes.has(node)) return;
				if (node.predicate.kind === 'bare' || node.predicate.kind === 'epistemic') {
					validateSubjectType(node.predicate.subject, node, false, env);
				} else {
					validateComparePredicateNode(node, env);
				}
				return;
			case 'SCOPE_GRAPH_FILTER':
			case 'PROPERTY_GRAPH_FILTER': {
				if (node.type === 'PROPERTY_GRAPH_FILTER') {
					if (node.selector.kind === 'key') {
						if (
							FORBIDDEN_KEYS.has(node.selector.key) ||
							FORBIDDEN_KEYS.has(node.selector.rawKey)
						) {
							diagnostics.push({
								code: 'SYNTAX_ERROR',
								severity: 'error',
								issue: `Property key "${node.selector.rawKey}" is reserved.`,
								hint: null,
								span: node.span ?? null,
							});
						}
					} else {
						const compiled = compileClassifierSelector(node.selector.rawClassifier);
						if (!compiled.ok) {
							diagnostics.push({
								code: 'SYNTAX_ERROR',
								severity: 'error',
								issue: compiled.message,
								hint: null,
								span: node.span ?? null,
							});
						}
					}
				}

				if (node.target.kind === 'query_ref') {
					checkKnownQueryRef(
						node.target.queryName,
						node.target.span ?? node.span ?? null,
						env,
					);
				} else if (node.target.kind === 'this_ref') {
					if (hostDoc === null) {
						diagnostics.push({
							code: 'WARN_MISSING_THIS_VALUE',
							severity: 'warning',
							issue: 'Host note "this" is unavailable for graph traversal.',
							hint: null,
							span: node.target.span ?? node.span ?? null,
						});
					}
				} else {
					visit(node.target.ast, null);
				}
				return;
			}
		}
	}

	visit(ast, null);
	return { ast, diagnostics, invalidPredicateNodes };
}
