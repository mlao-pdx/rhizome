import { walkScalarExpr } from './ast-utils';
import {
	GRAPH_SCOPE_NAMES,
	isGraphScopeCanonicalName,
	MAX_GRAPH_HOPS,
	type ParsedGraphArrowResult,
	parseGraphArrow,
} from './graph-arrow-parser';
import type { HopBounds, QueryScalarExpr, SearchAST, SearchDiagnostic, SourceSpan } from './types';

export {
	GRAPH_SCOPE_NAMES,
	type HopBounds,
	isGraphScopeCanonicalName,
	MAX_GRAPH_HOPS,
	type ParsedGraphArrowResult,
	parseGraphArrow,
	type SearchDiagnostic,
};

function editDistance(a: string, b: string): number {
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
 * Produces an actionable fix-it hint for an unknown `query.<name>` reference,
 * suggesting the closest declared query name within Levenshtein distance 2 when available.
 */
export function suggestQueryNameHint(queryName: string, knownQueryNames: Iterable<string>): string {
	const lower = queryName.toLowerCase();
	let bestMatch: string | null = null;
	let bestDist = 3;
	const candidates: string[] = [];
	for (const candidate of knownQueryNames) {
		candidates.push(candidate);
		const dist = editDistance(lower, candidate.toLowerCase());
		if (dist <= 2 && dist < bestDist) {
			bestDist = dist;
			bestMatch = candidate;
		}
	}
	if (bestMatch !== null) {
		return `Did you mean "query.${bestMatch}"?`;
	}
	if (candidates.length > 0 && candidates.length <= 5) {
		return `Available queries: ${candidates.map((c) => `"query.${c}"`).join(', ')}.`;
	}
	return `Declare "{% query ${queryName} %}...{% endquery %}" before referencing "query.${queryName}".`;
}

export interface QueryReferenceOccurrence {
	readonly queryName: string;
	readonly raw: string;
	readonly span: SourceSpan | null;
	readonly kind: 'node_set' | 'scalar_projection';
}

/**
 * Collects all `@query.<name>` graph-target and `@query.<name>.<path>` scalar-leaf references
 * across `ast` and any nested `{ ... }` subqueries in AST traversal order.
 */
export function collectQueryReferences(
	ast: SearchAST,
	out: QueryReferenceOccurrence[] = [],
): QueryReferenceOccurrence[] {
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
			return out;
		case 'NOT':
			return collectQueryReferences(ast.child, out);
		case 'LOGICAL':
			for (const child of ast.children) {
				collectQueryReferences(child, out);
			}
			return out;
		case 'COLLECTION_BLOCK':
			return collectQueryReferences(ast.filter, out);
		case 'THRESHOLD_COMPARE':
			collectQueryReferences(ast.condition, out);
			walkScalarExpr(ast.threshold, (node) => {
				if (node.kind === 'query') {
					out.push({
						queryName: node.queryName,
						raw: node.raw,
						span: node.span ?? ast.span ?? null,
						kind: 'scalar_projection',
					});
				}
			});
			return out;
		case 'PREDICATE':
			if (ast.predicate.kind === 'compare') {
				const pushQueryRefs = (node: QueryScalarExpr): void => {
					if (node.kind === 'query') {
						out.push({
							queryName: node.queryName,
							raw: node.raw,
							span: node.span ?? ast.span ?? null,
							kind: 'scalar_projection',
						});
					}
				};
				walkScalarExpr(ast.predicate.lhs, pushQueryRefs);
				walkScalarExpr(ast.predicate.rhs, pushQueryRefs);
			}
			return out;
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			if (ast.target.kind === 'query_ref') {
				out.push({
					queryName: ast.target.queryName,
					raw: ast.target.raw,
					span: ast.target.span ?? ast.span ?? null,
					kind: 'node_set',
				});
			} else if (ast.target.kind === 'subquery') {
				collectQueryReferences(ast.target.ast, out);
			}
			return out;
	}
}

/**
 * Returns `true` when `ast` (or any nested `{ ... }` subquery) references `@this` or `@this.<path>`.
 */
export function astUsesHostReference(ast: SearchAST): boolean {
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
			return false;
		case 'NOT':
			return astUsesHostReference(ast.child);
		case 'LOGICAL':
			return ast.children.some(astUsesHostReference);
		case 'COLLECTION_BLOCK':
			return astUsesHostReference(ast.filter);
		case 'THRESHOLD_COMPARE': {
			if (astUsesHostReference(ast.condition)) return true;
			let foundThis = false;
			walkScalarExpr(ast.threshold, (node) => {
				if (node.kind === 'this') foundThis = true;
			});
			return foundThis;
		}
		case 'PREDICATE': {
			if (ast.predicate.kind !== 'compare') return false;
			let foundThis = false;
			const checkThis = (node: QueryScalarExpr): void => {
				if (node.kind === 'this') foundThis = true;
			};
			walkScalarExpr(ast.predicate.lhs, checkThis);
			if (!foundThis) walkScalarExpr(ast.predicate.rhs, checkThis);
			return foundThis;
		}
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			if (ast.target.kind === 'this_ref') return true;
			if (ast.target.kind === 'subquery') return astUsesHostReference(ast.target.ast);
			return false;
	}
}

/**
 * Returns `true` when `ast` contains graph traversal filters (`SCOPE_GRAPH_FILTER`,
 * `PROPERTY_GRAPH_FILTER`) or `@query.<name>.<path>` scalar projections.
 */
export function astUsesGraphFeatures(ast: SearchAST): boolean {
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
			return false;
		case 'NOT':
			return astUsesGraphFeatures(ast.child);
		case 'LOGICAL':
			return ast.children.some(astUsesGraphFeatures);
		case 'COLLECTION_BLOCK':
			return astUsesGraphFeatures(ast.filter);
		case 'THRESHOLD_COMPARE': {
			if (astUsesGraphFeatures(ast.condition)) return true;
			let foundQuery = false;
			walkScalarExpr(ast.threshold, (node) => {
				if (node.kind === 'query') foundQuery = true;
			});
			return foundQuery;
		}
		case 'PREDICATE': {
			if (ast.predicate.kind !== 'compare') return false;
			let foundQuery = false;
			const checkQuery = (node: QueryScalarExpr): void => {
				if (node.kind === 'query') foundQuery = true;
			};
			walkScalarExpr(ast.predicate.lhs, checkQuery);
			if (!foundQuery) walkScalarExpr(ast.predicate.rhs, checkQuery);
			return foundQuery;
		}
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			return true;
	}
}

export interface QueryDagEntryInput {
	readonly name: string;
	readonly ast: SearchAST | null;
}

export interface QueryDagAnalysis {
	/** Ordered dependency waves; queries within each wave depend only on earlier waves. */
	readonly waves: ReadonlyArray<readonly string[]>;
	/** `ERROR_UNKNOWN_QUERY_REF` diagnostics keyed by declaring query name. */
	readonly unknownRefDiagnosticsByQuery: ReadonlyMap<string, readonly SearchDiagnostic[]>;
	/** `ERROR_CIRCULAR_QUERY_REF` diagnostics keyed by declaring query name. */
	readonly cycleDiagnosticsByQuery: ReadonlyMap<string, readonly SearchDiagnostic[]>;
	/** Queries that cannot execute due to a cycle or unknown `@query.<name>` dependency. */
	readonly blockedQueryNames: ReadonlySet<string>;
}

/**
 * Validates `@query.<name>` existence and circular dependencies across a batch of named queries,
 * partitioning executable queries into topological dependency waves.
 */
export function analyzeQueryDependencyDag(
	entries: readonly QueryDagEntryInput[],
	options?: {
		readonly checkUnknownRefs?: boolean | undefined;
		readonly extraKnownQueryNames?: Iterable<string> | undefined;
	},
): QueryDagAnalysis {
	const checkUnknown = options?.checkUnknownRefs ?? true;
	const entryOrder: string[] = [];
	const entryNames = new Set<string>();
	for (const entry of entries) {
		if (!entryNames.has(entry.name)) {
			entryNames.add(entry.name);
			entryOrder.push(entry.name);
		}
	}

	const knownNames = new Set<string>(entryNames);
	if (options?.extraKnownQueryNames) {
		for (const extra of options.extraKnownQueryNames) {
			knownNames.add(extra);
		}
	}

	const refsByQuery = new Map<string, QueryReferenceOccurrence[]>();
	const depsByQuery = new Map<string, string[]>();
	const unknownRefDiagnosticsByQuery = new Map<string, SearchDiagnostic[]>();
	const cycleDiagnosticsByQuery = new Map<string, SearchDiagnostic[]>();
	const blockedQueryNames = new Set<string>();

	for (const entry of entries) {
		const refs = entry.ast ? collectQueryReferences(entry.ast) : [];
		refsByQuery.set(entry.name, refs);
		const seenDeps = new Set<string>();
		const deps: string[] = [];
		for (const ref of refs) {
			if (!knownNames.has(ref.queryName)) {
				if (checkUnknown) {
					const others = [...knownNames].filter((n) => n !== entry.name);
					const list = unknownRefDiagnosticsByQuery.get(entry.name) ?? [];
					list.push({
						code: 'ERROR_UNKNOWN_QUERY_REF',
						severity: 'error',
						issue: `Unknown query reference "query.${ref.queryName}".`,
						hint: suggestQueryNameHint(ref.queryName, others),
						span: ref.span,
					});
					unknownRefDiagnosticsByQuery.set(entry.name, list);
					blockedQueryNames.add(entry.name);
				}
				continue;
			}
			if (entryNames.has(ref.queryName) && !seenDeps.has(ref.queryName)) {
				seenDeps.add(ref.queryName);
				deps.push(ref.queryName);
			}
		}
		depsByQuery.set(entry.name, deps);
	}

	// Find exact cycle trace from `start` if `start` can reach a cycle (or itself).
	function findCycleChainFrom(start: string): string[] | null {
		const path: string[] = [];
		const indexInPath = new Map<string, number>();
		const visitedClean = new Set<string>();

		function dfs(curr: string): string[] | null {
			const existingIdx = indexInPath.get(curr);
			if (existingIdx !== undefined) {
				return [...path, curr];
			}
			if (visitedClean.has(curr)) {
				return null;
			}
			indexInPath.set(curr, path.length);
			path.push(curr);
			for (const dep of depsByQuery.get(curr) ?? []) {
				const found = dfs(dep);
				if (found !== null) {
					return found;
				}
			}
			path.pop();
			indexInPath.delete(curr);
			visitedClean.add(curr);
			return null;
		}

		return dfs(start);
	}

	for (const name of entryOrder) {
		const chain = findCycleChainFrom(name);
		if (chain !== null) {
			blockedQueryNames.add(name);
			const nextDep = chain[1];
			const refs = refsByQuery.get(name) ?? [];
			const matchingRef = refs.find((r) => r.queryName === nextDep) ?? refs[0];
			const cycleStartIdx = chain.indexOf(chain[chain.length - 1]!);
			const pureCycle = chain.slice(cycleStartIdx);
			const displayChain = chain.join(' -> ');
			const pureCycleDisplay = pureCycle.join(' -> ');
			const list = cycleDiagnosticsByQuery.get(name) ?? [];
			list.push({
				code: 'ERROR_CIRCULAR_QUERY_REF',
				severity: 'error',
				issue: `Circular query reference detected: ${displayChain}.`,
				hint: `Break the "${pureCycleDisplay}" dependency cycle between your "{% query %}" blocks.`,
				span: matchingRef?.span ?? null,
			});
			cycleDiagnosticsByQuery.set(name, list);
		}
	}

	// Propagate blocked status to downstream queries that depend on a blocked query.
	let changed = true;
	while (changed) {
		changed = false;
		for (const name of entryOrder) {
			if (blockedQueryNames.has(name)) continue;
			const deps = depsByQuery.get(name) ?? [];
			if (deps.some((d) => blockedQueryNames.has(d))) {
				blockedQueryNames.add(name);
				changed = true;
			}
		}
	}

	// Partition unblocked queries into topological waves preserving declaration order.
	const remaining = entryOrder.filter((name) => !blockedQueryNames.has(name));
	const scheduled = new Set<string>();
	const waves: string[][] = [];
	while (remaining.length > scheduled.size) {
		const wave: string[] = [];
		for (const name of remaining) {
			if (scheduled.has(name)) continue;
			const deps = depsByQuery.get(name) ?? [];
			if (deps.every((d) => !entryNames.has(d) || scheduled.has(d))) {
				wave.push(name);
			}
		}
		if (wave.length === 0) {
			break;
		}
		for (const name of wave) {
			scheduled.add(name);
		}
		waves.push(wave);
	}

	return {
		waves,
		unknownRefDiagnosticsByQuery,
		cycleDiagnosticsByQuery,
		blockedQueryNames,
	};
}
