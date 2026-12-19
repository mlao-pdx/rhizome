import {
	compileClassifierSelector,
	normalizeQueryWhitespace,
} from '../scanner/classifier-selector';
import type {
	GraphTargetAST,
	LogicalNode,
	QueryPredicateOpAST,
	QueryScalarExpr,
	QuerySubjectAST,
	SearchAST,
} from './types';

function deepFreezeSubject(subject: QuerySubjectAST): QuerySubjectAST {
	if (subject.span) Object.freeze(subject.span);
	return Object.freeze(subject);
}

function deepFreezeScalarExpr(expr: QueryScalarExpr): QueryScalarExpr {
	if (expr.span) Object.freeze(expr.span);
	if (expr.kind === 'this' || expr.kind === 'query') {
		Object.freeze(expr.segments);
	} else if (expr.kind === 'subject') {
		deepFreezeSubject(expr.subject);
	} else if (expr.kind === 'binary' || expr.kind === 'range') {
		deepFreezeScalarExpr(expr.lhs);
		deepFreezeScalarExpr(expr.rhs);
	} else if (expr.kind === 'array') {
		for (const el of expr.elements) deepFreezeScalarExpr(el);
		Object.freeze(expr.elements);
	}
	return Object.freeze(expr);
}

function deepFreezeGraphTarget(target: GraphTargetAST): GraphTargetAST {
	if (target.span) Object.freeze(target.span);
	if (target.kind === 'subquery') {
		deepFreezeAST(target.ast);
	}
	return Object.freeze(target);
}

/**
 * Visits every node in a `QueryScalarExpr` tree in pre-order.
 */
export function walkScalarExpr(expr: QueryScalarExpr, fn: (node: QueryScalarExpr) => void): void {
	fn(expr);
	if (expr.kind === 'binary' || expr.kind === 'range') {
		walkScalarExpr(expr.lhs, fn);
		walkScalarExpr(expr.rhs, fn);
	} else if (expr.kind === 'array') {
		for (const el of expr.elements) walkScalarExpr(el, fn);
	}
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
			if (ast.predicate.kind === 'bare' || ast.predicate.kind === 'epistemic') {
				deepFreezeSubject(ast.predicate.subject);
			} else {
				if (ast.predicate.opSpan) Object.freeze(ast.predicate.opSpan);
				deepFreezeScalarExpr(ast.predicate.lhs);
				deepFreezeScalarExpr(ast.predicate.rhs);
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

function addSubjectPropertyKeys(subject: QuerySubjectAST, out: Set<string>): void {
	if (subject.kind === 'property') {
		const k = subject.key.trim().toLowerCase();
		if (k.length > 0) out.add(k);
	} else if (subject.kind === 'classifier') {
		const compiled = compileClassifierSelector(subject.rawClassifier);
		if (compiled.ok) {
			if (compiled.selector.hasWildcardKey) out.add('*');
			for (const lk of compiled.selector.literalKeys) out.add(lk.lowerKey);
		}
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
			if (ast.predicate.kind === 'bare' || ast.predicate.kind === 'epistemic') {
				addSubjectPropertyKeys(ast.predicate.subject, out);
			} else {
				const collectFromExpr = (node: QueryScalarExpr): void => {
					if (node.kind === 'subject') addSubjectPropertyKeys(node.subject, out);
				};
				walkScalarExpr(ast.predicate.lhs, collectFromExpr);
				walkScalarExpr(ast.predicate.rhs, collectFromExpr);
			}
			return out;
		}
		case 'PROPERTY_GRAPH_FILTER': {
			const k = ast.selector.kind === 'key' ? ast.selector.key.trim().toLowerCase() : '';
			if (k.length > 0) out.add(k);
			if (ast.selector.kind === 'classifier') {
				const compiled = compileClassifierSelector(ast.selector.rawClassifier);
				if (compiled.ok) {
					if (compiled.selector.hasWildcardKey) out.add('*');
					for (const lk of compiled.selector.literalKeys) out.add(lk.lowerKey);
				}
			}
			if (ast.target.kind === 'subquery') collectReferencedPropertyKeys(ast.target.ast, out);
			return out;
		}
		case 'SCOPE_GRAPH_FILTER':
			if (ast.target.kind === 'subquery') collectReferencedPropertyKeys(ast.target.ast, out);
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

function normalizeScalarExpr(expr: QueryScalarExpr): QueryScalarExpr {
	switch (expr.kind) {
		case 'null':
			return { kind: 'null' };
		case 'boolean':
			return { kind: 'boolean', value: expr.value, raw: String(expr.value) };
		case 'number':
			return {
				kind: 'number',
				value: expr.value === 0 ? 0 : expr.value,
				raw: String(expr.value === 0 ? 0 : expr.value),
			};
		case 'string':
			return {
				kind: 'string',
				value: expr.value,
				quoted: true,
				raw: JSON.stringify(expr.value),
			};
		case 'wikilink':
			return { kind: 'wikilink', target: expr.target, raw: `[[${expr.target}]]` };
		case 'temporal':
			return { kind: 'temporal', raw: expr.raw.trim() };
		case 'duration':
			return {
				kind: 'duration',
				amount: expr.amount,
				unit: expr.unit,
				raw: `${String(expr.amount)}${expr.unit}`,
			};
		case 'regex':
			return {
				kind: 'regex',
				pattern: expr.pattern,
				flags: expr.flags,
				raw: `/${expr.pattern}/${expr.flags}`,
			};
		case 'subject':
			return { kind: 'subject', subject: normalizeSubject(expr.subject) };
		case 'this':
			return { kind: 'this', raw: expr.raw, segments: [...expr.segments] };
		case 'query':
			return {
				kind: 'query',
				raw: expr.raw,
				queryName: expr.queryName,
				segments: [...expr.segments],
			};
		case 'binary':
			return {
				kind: 'binary',
				operator: expr.operator,
				lhs: normalizeScalarExpr(expr.lhs),
				rhs: normalizeScalarExpr(expr.rhs),
			};
		case 'range':
			return {
				kind: 'range',
				lhs: normalizeScalarExpr(expr.lhs),
				rhs: normalizeScalarExpr(expr.rhs),
				raw: expr.raw.trim(),
			};
		case 'array':
			return {
				kind: 'array',
				elements: expr.elements.map(normalizeScalarExpr),
				raw: expr.raw.trim(),
			};
	}
}

function normalizePredicateOp(op: QueryPredicateOpAST): QueryPredicateOpAST {
	if (op.kind === 'bare') {
		return { kind: 'bare', subject: normalizeSubject(op.subject) };
	}
	if (op.kind === 'epistemic') {
		return {
			kind: 'epistemic',
			subject: normalizeSubject(op.subject),
			state: op.state,
			negated: op.negated,
		};
	}
	return {
		kind: 'compare',
		lhs: normalizeScalarExpr(op.lhs),
		operator: op.operator,
		rhs: normalizeScalarExpr(op.rhs),
	};
}

function normalizeGraphTarget(target: GraphTargetAST): GraphTargetAST {
	if (target.kind === 'subquery') return { kind: 'subquery', ast: normalizeAST(target.ast) };
	if (target.kind === 'query_ref') {
		return { kind: 'query_ref', raw: `query.${target.queryName}`, queryName: target.queryName };
	}
	return { kind: 'this_ref', raw: 'this' };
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
				hops: { ...ast.hops },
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
				hops: { ...ast.hops },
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
