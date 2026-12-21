import { compileClassifierSelector } from '../scanner/classifier-selector';
import { normalizeAST } from './ast-normalizer';
import type { GraphTargetAST, QueryScalarExpr, QuerySubjectAST, SearchAST } from './types';

export { normalizeAST };

function deepFreezeSubject(subject: QuerySubjectAST): QuerySubjectAST {
	if (subject.span) Object.freeze(subject.span);
	return Object.freeze(subject);
}

function deepFreezeScalarExpr(expr: QueryScalarExpr): QueryScalarExpr {
	if (expr.span) Object.freeze(expr.span);
	if (expr.kind === 'this' || expr.kind === 'query' || expr.kind === 'import') {
		Object.freeze(expr.segments);
	} else if (expr.kind === 'subject') {
		deepFreezeSubject(expr.subject);
	} else if (expr.kind === 'binary' || expr.kind === 'range') {
		deepFreezeScalarExpr(expr.lhs);
		deepFreezeScalarExpr(expr.rhs);
	} else if (expr.kind === 'array') {
		for (const el of expr.elements) deepFreezeScalarExpr(el);
		Object.freeze(expr.elements);
	} else if (expr.kind === 'uncertain') {
		if (expr.minExpr) deepFreezeScalarExpr(expr.minExpr);
		deepFreezeScalarExpr(expr.lowExpr);
		if (expr.likelyExpr) deepFreezeScalarExpr(expr.likelyExpr);
		deepFreezeScalarExpr(expr.highExpr);
		if (expr.maxExpr) deepFreezeScalarExpr(expr.maxExpr);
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
	} else if (expr.kind === 'uncertain') {
		if (expr.minExpr) walkScalarExpr(expr.minExpr, fn);
		walkScalarExpr(expr.lowExpr, fn);
		if (expr.likelyExpr) walkScalarExpr(expr.likelyExpr, fn);
		walkScalarExpr(expr.highExpr, fn);
		if (expr.maxExpr) walkScalarExpr(expr.maxExpr, fn);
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
		case 'THRESHOLD_COMPARE':
			if (ast.opSpan) Object.freeze(ast.opSpan);
			deepFreezeAST(ast.condition);
			deepFreezeScalarExpr(ast.threshold);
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
		case 'THRESHOLD_COMPARE': {
			collectReferencedPropertyKeys(ast.condition, out);
			walkScalarExpr(ast.threshold, (node) => {
				if (node.kind === 'subject') addSubjectPropertyKeys(node.subject, out);
			});
			return out;
		}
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
