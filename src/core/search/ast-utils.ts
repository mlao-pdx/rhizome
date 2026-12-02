import {
	compileClassifierSelector,
	normalizeQueryWhitespace,
} from '../scanner/classifier-selector';
import type {
	GraphTargetAST,
	LogicalNode,
	QueryPredicateOpAST,
	QueryRhsOperandAST,
	QuerySubjectAST,
	SearchAST,
} from './types';

function deepFreezeRhs(rhs: QueryRhsOperandAST): QueryRhsOperandAST {
	if (rhs.span) Object.freeze(rhs.span);
	if (rhs.kind === 'this' || rhs.kind === 'query') {
		Object.freeze(rhs.segments);
	}
	return Object.freeze(rhs);
}

function deepFreezeSubject(subject: QuerySubjectAST): QuerySubjectAST {
	if (subject.span) Object.freeze(subject.span);
	return Object.freeze(subject);
}

function deepFreezeGraphTarget(target: GraphTargetAST): GraphTargetAST {
	if (target.span) Object.freeze(target.span);
	if (target.kind === 'subquery') {
		deepFreezeAST(target.ast);
	}
	return Object.freeze(target);
}

/**
 * Recursively freezes a `SearchAST` tree, including all child arrays, predicates, and spans.
 */
export function deepFreezeAST(ast: SearchAST): SearchAST {
	if (ast.type === 'MATCH_ALL') return Object.freeze(ast);
	if ('span' in ast && ast.span) Object.freeze(ast.span);

	switch (ast.type) {
		case 'NOT':
			deepFreezeAST(ast.child);
			return Object.freeze(ast);
		case 'TAG_FILTER':
			return Object.freeze(ast);
		case 'SEARCH_PROSE':
			for (const item of ast.items) {
				if (item.span) Object.freeze(item.span);
				Object.freeze(item);
			}
			Object.freeze(ast.items);
			return Object.freeze(ast);
		case 'PREDICATE':
			deepFreezeSubject(ast.subject);
			if (ast.predicate.kind === 'compare') {
				deepFreezeRhs(ast.predicate.rhs);
			}
			Object.freeze(ast.predicate);
			return Object.freeze(ast);
		case 'COLLECTION_BLOCK':
			deepFreezeAST(ast.filter);
			return Object.freeze(ast);
		case 'SCOPE_GRAPH_FILTER':
			Object.freeze(ast.hops);
			deepFreezeGraphTarget(ast.target);
			return Object.freeze(ast);
		case 'PROPERTY_GRAPH_FILTER':
			Object.freeze(ast.selector);
			Object.freeze(ast.hops);
			deepFreezeGraphTarget(ast.target);
			return Object.freeze(ast);
		case 'LOGICAL':
			for (const c of ast.children) deepFreezeAST(c);
			Object.freeze(ast.children);
			return Object.freeze(ast);
	}
}

/**
 * Collects all non-virtual user property keys referenced anywhere in `ast`,
 * including inside nested `{ ... }` graph subqueries (`'*'` when a wildcard classifier key is used).
 */
export function collectReferencedPropertyKeys(
	ast: SearchAST,
	out: Set<string> = new Set(),
): Set<string> {
	switch (ast.type) {
		case 'PREDICATE': {
			if (ast.subject.kind === 'property') {
				const k = ast.subject.key.trim().toLowerCase();
				if (k.length > 0) out.add(k);
			} else if (ast.subject.kind === 'classifier') {
				const compiled = compileClassifierSelector(ast.subject.rawClassifier);
				if (compiled.ok) {
					if (compiled.selector.hasWildcardKey) out.add('*');
					for (const lk of compiled.selector.literalKeys) out.add(lk.lowerKey);
				}
			}
			return out;
		}
		case 'PROPERTY_GRAPH_FILTER': {
			if (ast.selector.kind === 'key') {
				const k = ast.selector.key.trim().toLowerCase();
				if (k.length > 0) out.add(k);
			} else {
				const compiled = compileClassifierSelector(ast.selector.rawClassifier);
				if (compiled.ok) {
					if (compiled.selector.hasWildcardKey) out.add('*');
					for (const lk of compiled.selector.literalKeys) out.add(lk.lowerKey);
				}
			}
			if (ast.target.kind === 'subquery') {
				collectReferencedPropertyKeys(ast.target.ast, out);
			}
			return out;
		}
		case 'SCOPE_GRAPH_FILTER':
			if (ast.target.kind === 'subquery') {
				collectReferencedPropertyKeys(ast.target.ast, out);
			}
			return out;
		case 'COLLECTION_BLOCK':
			return collectReferencedPropertyKeys(ast.filter, out);
		case 'NOT':
			return collectReferencedPropertyKeys(ast.child, out);
		case 'LOGICAL':
			for (const c of ast.children) collectReferencedPropertyKeys(c, out);
			return out;
		default:
			return out;
	}
}

/** Returns `true` when `ast` (or any nested `{ ... }` subquery) contains a `SEARCH_PROSE` clause. */
export function astUsesProseSearch(ast: SearchAST): boolean {
	switch (ast.type) {
		case 'SEARCH_PROSE':
			return true;
		case 'NOT':
			return astUsesProseSearch(ast.child);
		case 'LOGICAL':
			return ast.children.some(astUsesProseSearch);
		case 'COLLECTION_BLOCK':
			return astUsesProseSearch(ast.filter);
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			return ast.target.kind === 'subquery' ? astUsesProseSearch(ast.target.ast) : false;
		default:
			return false;
	}
}

function normalizeSubject(subject: QuerySubjectAST): QuerySubjectAST {
	switch (subject.kind) {
		case 'property':
			return {
				kind: 'property',
				key: subject.key.trim().toLowerCase(),
				rawKey: subject.key.trim().toLowerCase(),
				explicitNamespace: false,
			};
		case 'classifier':
			return {
				kind: 'classifier',
				rawClassifier: normalizeQueryWhitespace(subject.rawClassifier).trim(),
				explicitNamespace: false,
			};
		case 'file_field':
			return { kind: 'file_field', field: subject.field, rawPath: `file.${subject.field}` };
		case 'string_collection':
			return { kind: 'string_collection', collection: subject.collection };
		case 'object_collection':
			return { kind: 'object_collection', collection: subject.collection };
		case 'collection_field':
			return {
				kind: 'collection_field',
				collection: subject.collection,
				field: subject.field,
				rawPath: `${subject.collection}.${subject.field}`,
			};
		case 'item_field':
			return { kind: 'item_field', field: subject.field };
	}
}

function normalizeRhs(rhs: QueryRhsOperandAST): QueryRhsOperandAST {
	switch (rhs.kind) {
		case 'null':
			return { kind: 'null' };
		case 'boolean':
			return { kind: 'boolean', value: rhs.value, raw: String(rhs.value) };
		case 'number':
			return {
				kind: 'number',
				value: rhs.value === 0 ? 0 : rhs.value,
				raw: String(rhs.value),
			};
		case 'string':
			return {
				kind: 'string',
				value: rhs.value,
				quoted: true,
				raw: JSON.stringify(rhs.value),
			};
		case 'temporal':
			return { kind: 'temporal', raw: rhs.raw.trim() };
		case 'regex':
			return {
				kind: 'regex',
				pattern: rhs.pattern,
				flags: rhs.flags,
				raw: `/${rhs.pattern}/${rhs.flags}`,
			};
		case 'this':
			return { kind: 'this', raw: rhs.raw, segments: [...rhs.segments] };
		case 'query':
			return {
				kind: 'query',
				raw: rhs.raw,
				queryName: rhs.queryName,
				segments: [...rhs.segments],
			};
	}
}

function normalizePredicateOp(op: QueryPredicateOpAST): QueryPredicateOpAST {
	if (op.kind === 'bare') return { kind: 'bare' };
	if (op.kind === 'epistemic') return { kind: 'epistemic', state: op.state, negated: op.negated };
	return { kind: 'compare', operator: op.operator, rhs: normalizeRhs(op.rhs) };
}

function normalizeGraphTarget(target: GraphTargetAST): GraphTargetAST {
	if (target.kind === 'subquery') {
		return { kind: 'subquery', ast: normalizeAST(target.ast) };
	}
	if (target.kind === 'query_ref') {
		return {
			kind: 'query_ref',
			raw: `@query.${target.queryName}`,
			queryName: target.queryName,
		};
	}
	return { kind: 'this_ref', raw: '@this' };
}

/**
 * Produces a canonical `SearchAST` with `span`, `implicit`, `parenthesized`, and `.prop` vs
 * `properties.prop` surface distinctions stripped, and nested `LOGICAL` chains flattened.
 */
export function normalizeAST(ast: SearchAST): SearchAST {
	switch (ast.type) {
		case 'MATCH_ALL':
			return { type: 'MATCH_ALL' };
		case 'NOT':
			return { type: 'NOT', child: normalizeAST(ast.child) };
		case 'TAG_FILTER':
			return { type: 'TAG_FILTER', tag: ast.tag, rawTag: `#${ast.tag}` };
		case 'SEARCH_PROSE':
			return {
				type: 'SEARCH_PROSE',
				items: ast.items.map((it) =>
					it.kind === 'phrase'
						? { kind: 'phrase', value: it.value, raw: JSON.stringify(it.value) }
						: { kind: 'tag', tag: it.tag, raw: `#${it.tag}` },
				),
				near: ast.near,
				fuzzy: ast.fuzzy,
			};
		case 'PREDICATE':
			return {
				type: 'PREDICATE',
				subject: normalizeSubject(ast.subject),
				predicate: normalizePredicateOp(ast.predicate),
			};
		case 'COLLECTION_BLOCK':
			return {
				type: 'COLLECTION_BLOCK',
				collection: ast.collection,
				rawCollection: ast.collection,
				filter: normalizeAST(ast.filter),
			};
		case 'SCOPE_GRAPH_FILTER':
			return {
				type: 'SCOPE_GRAPH_FILTER',
				scope: ast.scope,
				rawScope: ast.scope,
				direction: ast.direction,
				hops: {
					minHops: ast.hops.minHops,
					maxHops: ast.hops.maxHops,
					unbounded: ast.hops.unbounded,
					raw: ast.hops.raw,
				},
				target: normalizeGraphTarget(ast.target),
			};
		case 'PROPERTY_GRAPH_FILTER':
			return {
				type: 'PROPERTY_GRAPH_FILTER',
				selector:
					ast.selector.kind === 'key'
						? {
								kind: 'key',
								key: ast.selector.key.trim().toLowerCase(),
								rawKey: ast.selector.key.trim().toLowerCase(),
							}
						: {
								kind: 'classifier',
								rawClassifier: normalizeQueryWhitespace(
									ast.selector.rawClassifier,
								).trim(),
							},
				direction: ast.direction,
				hops: {
					minHops: ast.hops.minHops,
					maxHops: ast.hops.maxHops,
					unbounded: ast.hops.unbounded,
					raw: ast.hops.raw,
				},
				target: normalizeGraphTarget(ast.target),
			};
		case 'LOGICAL': {
			const flatChildren: SearchAST[] = [];
			for (const c of ast.children) {
				const normC = normalizeAST(c);
				if (normC.type === 'LOGICAL' && normC.operator === ast.operator) {
					flatChildren.push(...normC.children);
				} else {
					flatChildren.push(normC);
				}
			}
			if (flatChildren.length === 1) return flatChildren[0]!;
			const out: LogicalNode = {
				type: 'LOGICAL',
				operator: ast.operator,
				children: flatChildren,
			};
			return out;
		}
	}
}
