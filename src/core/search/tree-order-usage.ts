import { BoundedLruMap } from '../cache/bounded-lru-map';
import { parseQuery } from './parser';
import type { QueryScalarExpr, QuerySubjectAST, SearchAST } from './ast-types';

const QUICK_NN_ORDER_RE = /\bnnorder\b/i;
const rawQueryTreeOrderCache = new BoundedLruMap<string, boolean>(256);

export function segmentsReferenceTreeOrder(segments: readonly string[]): boolean {
	return (
		segments.length >= 2 &&
		segments[0]!.toLowerCase() === 'file' &&
		segments[1]!.toLowerCase() === 'nnorder'
	);
}

export function subjectUsesTreeOrder(subject: QuerySubjectAST): boolean {
	return subject.kind === 'file_field' && subject.field === 'nnOrder';
}

export function scalarExprUsesTreeOrder(expr: QueryScalarExpr): boolean {
	switch (expr.kind) {
		case 'subject':
			return subjectUsesTreeOrder(expr.subject);
		case 'this':
		case 'query':
			return segmentsReferenceTreeOrder(expr.segments);
		case 'binary':
		case 'range':
			return scalarExprUsesTreeOrder(expr.lhs) || scalarExprUsesTreeOrder(expr.rhs);
		case 'array':
			return expr.elements.some(scalarExprUsesTreeOrder);
		case 'uncertain':
			return (
				(expr.minExpr !== null && scalarExprUsesTreeOrder(expr.minExpr)) ||
				scalarExprUsesTreeOrder(expr.lowExpr) ||
				(expr.likelyExpr !== null && scalarExprUsesTreeOrder(expr.likelyExpr)) ||
				scalarExprUsesTreeOrder(expr.highExpr) ||
				(expr.maxExpr !== null && scalarExprUsesTreeOrder(expr.maxExpr))
			);
		default:
			return false;
	}
}

export function astUsesTreeOrder(ast: SearchAST): boolean {
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
			return false;
		case 'NOT':
			return astUsesTreeOrder(ast.child);
		case 'LOGICAL':
			return ast.children.some(astUsesTreeOrder);
		case 'PREDICATE': {
			const p = ast.predicate;
			if (p.kind === 'bare' || p.kind === 'epistemic') {
				return subjectUsesTreeOrder(p.subject);
			}
			return scalarExprUsesTreeOrder(p.lhs) || scalarExprUsesTreeOrder(p.rhs);
		}
		case 'THRESHOLD_COMPARE':
			return astUsesTreeOrder(ast.condition) || scalarExprUsesTreeOrder(ast.threshold);
		case 'COLLECTION_BLOCK':
			return astUsesTreeOrder(ast.filter);
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			return ast.target.kind === 'subquery' ? astUsesTreeOrder(ast.target.ast) : false;
	}
}

export function rawQueryUsesTreeOrder(rawQuery: string): boolean {
	if (!QUICK_NN_ORDER_RE.test(rawQuery)) return false;
	const cached = rawQueryTreeOrderCache.get(rawQuery);
	if (cached !== undefined) return cached;
	const parsed = parseQuery(rawQuery);
	const uses =
		parsed.ast !== null
			? astUsesTreeOrder(parsed.ast)
			: /\bfile\s*\.\s*['"]?nnorder['"]?\b/i.test(rawQuery);
	rawQueryTreeOrderCache.set(rawQuery, uses);
	return uses;
}
