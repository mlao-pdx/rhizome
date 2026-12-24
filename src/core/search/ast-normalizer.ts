import { normalizeQueryWhitespace } from '../scanner/classifier-selector';
import type {
	GraphTargetAST,
	LogicalNode,
	QueryPredicateOpAST,
	QueryScalarExpr,
	QuerySubjectAST,
	SearchAST,
} from './types';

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
			return {
				kind: 'file_field',
				field: subject.field,
				rawPath: `file.${subject.field}`,
			};
		case 'prose_field':
			return {
				kind: 'prose_field',
				field: subject.field,
				rawPath: `prose.${subject.field}`,
			};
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
			return { kind: 'boolean', value: expr.value, raw: expr.value ? 'true' : 'false' };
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
		case 'import':
			return {
				kind: 'import',
				raw: expr.raw,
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
		case 'uncertain':
			return {
				kind: 'uncertain',
				arity: expr.arity,
				isPercentEvent: expr.isPercentEvent,
				minExpr: expr.minExpr ? normalizeScalarExpr(expr.minExpr) : null,
				lowExpr: normalizeScalarExpr(expr.lowExpr),
				likelyExpr: expr.likelyExpr ? normalizeScalarExpr(expr.likelyExpr) : null,
				highExpr: normalizeScalarExpr(expr.highExpr),
				maxExpr: expr.maxExpr ? normalizeScalarExpr(expr.maxExpr) : null,
				exprOrdinal: expr.exprOrdinal,
				raw: expr.raw.trim(),
			};
	}
}

function normalizePredicateOp(op: QueryPredicateOpAST): QueryPredicateOpAST {
	if (op.kind === 'bare') return { kind: 'bare', subject: normalizeSubject(op.subject) };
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
			return { type: 'PREDICATE', predicate: normalizePredicateOp(ast.predicate) };
		case 'COLLECTION_BLOCK':
			return {
				type: 'COLLECTION_BLOCK',
				collection: ast.collection,
				rawCollection: ast.collection,
				filter: normalizeAST(ast.filter),
			};
		case 'THRESHOLD_COMPARE':
			return {
				type: 'THRESHOLD_COMPARE',
				condition: normalizeAST(ast.condition),
				operator: ast.operator,
				threshold: normalizeScalarExpr(ast.threshold),
				conditionOnLeft: ast.conditionOnLeft,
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
