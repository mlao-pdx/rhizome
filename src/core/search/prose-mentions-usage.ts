import { BoundedLruMap } from '../cache/bounded-lru-map';
import { parseQuery } from './parser';
import type { QueryScalarExpr, QuerySubjectAST, SearchAST } from './ast-types';

const QUICK_PROSE_OR_MENTIONS_RE = /\b(?:prose|mentions)\b/i;
const rawQueryPlane2Cache = new BoundedLruMap<
	string,
	{ readonly usesProse: boolean; readonly usesMentions: boolean }
>(256);

export function segmentsReferenceProse(segments: readonly string[]): boolean {
	return segments.length >= 1 && segments[0]!.toLowerCase() === 'prose';
}

export function segmentsReferenceMentions(segments: readonly string[]): boolean {
	return segments.length >= 1 && segments[0]!.toLowerCase() === 'mentions';
}

export function subjectUsesProse(subject: QuerySubjectAST): boolean {
	return subject.kind === 'prose_field';
}

export function subjectUsesMentions(subject: QuerySubjectAST): boolean {
	return (
		(subject.kind === 'object_collection' && subject.collection === 'mentions') ||
		(subject.kind === 'collection_field' && subject.collection === 'mentions')
	);
}

function scalarExprUses(
	expr: QueryScalarExpr,
	checkSubj: (s: QuerySubjectAST) => boolean,
	checkSegs: (segs: readonly string[]) => boolean,
): boolean {
	switch (expr.kind) {
		case 'subject':
			return checkSubj(expr.subject);
		case 'this':
		case 'query':
			return checkSegs(expr.segments);
		case 'binary':
		case 'range':
			return (
				scalarExprUses(expr.lhs, checkSubj, checkSegs) ||
				scalarExprUses(expr.rhs, checkSubj, checkSegs)
			);
		case 'array':
			return expr.elements.some((e) => scalarExprUses(e, checkSubj, checkSegs));
		case 'uncertain':
			return (
				(expr.minExpr !== null && scalarExprUses(expr.minExpr, checkSubj, checkSegs)) ||
				scalarExprUses(expr.lowExpr, checkSubj, checkSegs) ||
				(expr.likelyExpr !== null &&
					scalarExprUses(expr.likelyExpr, checkSubj, checkSegs)) ||
				scalarExprUses(expr.highExpr, checkSubj, checkSegs) ||
				(expr.maxExpr !== null && scalarExprUses(expr.maxExpr, checkSubj, checkSegs))
			);
		default:
			return false;
	}
}

export function astUsesProseHierarchy(ast: SearchAST): boolean {
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
			return false;
		case 'NOT':
			return astUsesProseHierarchy(ast.child);
		case 'LOGICAL':
			return ast.children.some(astUsesProseHierarchy);
		case 'PREDICATE': {
			const p = ast.predicate;
			if (p.kind === 'bare' || p.kind === 'epistemic') {
				return subjectUsesProse(p.subject);
			}
			return (
				scalarExprUses(p.lhs, subjectUsesProse, segmentsReferenceProse) ||
				scalarExprUses(p.rhs, subjectUsesProse, segmentsReferenceProse)
			);
		}
		case 'THRESHOLD_COMPARE':
			return (
				astUsesProseHierarchy(ast.condition) ||
				scalarExprUses(ast.threshold, subjectUsesProse, segmentsReferenceProse)
			);
		case 'COLLECTION_BLOCK':
			return astUsesProseHierarchy(ast.filter);
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			return ast.target.kind === 'subquery' ? astUsesProseHierarchy(ast.target.ast) : false;
	}
}

export function astUsesMentions(ast: SearchAST): boolean {
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
			return false;
		case 'NOT':
			return astUsesMentions(ast.child);
		case 'LOGICAL':
			return ast.children.some(astUsesMentions);
		case 'PREDICATE': {
			const p = ast.predicate;
			if (p.kind === 'bare' || p.kind === 'epistemic') {
				return subjectUsesMentions(p.subject);
			}
			return (
				scalarExprUses(p.lhs, subjectUsesMentions, segmentsReferenceMentions) ||
				scalarExprUses(p.rhs, subjectUsesMentions, segmentsReferenceMentions)
			);
		}
		case 'THRESHOLD_COMPARE':
			return (
				astUsesMentions(ast.condition) ||
				scalarExprUses(ast.threshold, subjectUsesMentions, segmentsReferenceMentions)
			);
		case 'COLLECTION_BLOCK':
			return ast.collection === 'mentions' || astUsesMentions(ast.filter);
		case 'SCOPE_GRAPH_FILTER':
			return (
				ast.scope === 'mentions' ||
				(ast.target.kind === 'subquery' && astUsesMentions(ast.target.ast))
			);
		case 'PROPERTY_GRAPH_FILTER':
			return ast.target.kind === 'subquery' ? astUsesMentions(ast.target.ast) : false;
	}
}

export function rawQueryPlane2Usage(rawQuery: string): {
	readonly usesProse: boolean;
	readonly usesMentions: boolean;
} {
	if (!QUICK_PROSE_OR_MENTIONS_RE.test(rawQuery)) {
		return { usesProse: false, usesMentions: false };
	}
	const cached = rawQueryPlane2Cache.get(rawQuery);
	if (cached !== undefined) return cached;
	const parsed = parseQuery(rawQuery);
	const res =
		parsed.ast !== null
			? {
					usesProse: astUsesProseHierarchy(parsed.ast),
					usesMentions: astUsesMentions(parsed.ast),
				}
			: {
					usesProse: /\bprose\b/i.test(rawQuery),
					usesMentions: /\bmentions\b/i.test(rawQuery),
				};
	rawQueryPlane2Cache.set(rawQuery, res);
	return res;
}
