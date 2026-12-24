import type { QueryScalarExpr, QuerySubjectAST, SearchAST } from '../../src/core/search';

const SIMPLE_IDENT_RE = /^[\p{L}_][\p{L}\p{N}_]*(?:-+[\p{L}\p{N}_]+)*$/u;

export function encodeDoubleQuoted(value: string): string {
	let out = '"';
	for (const ch of value) {
		if (ch === '\\') out += '\\\\';
		else if (ch === '"') out += '\\"';
		else if (ch === '\n') out += '\\n';
		else if (ch === '\r') out += '\\r';
		else if (ch === '\t') out += '\\t';
		else out += ch;
	}
	return out + '"';
}

function formatPropertyKeySegment(key: string): string {
	return SIMPLE_IDENT_RE.test(key) ? key : encodeDoubleQuoted(key);
}

export function printSubject(subject: QuerySubjectAST): string {
	switch (subject.kind) {
		case 'property': {
			const seg = formatPropertyKeySegment(subject.rawKey);
			return subject.explicitNamespace ? `properties.${seg}` : `.${seg}`;
		}
		case 'classifier':
			return subject.explicitNamespace
				? `properties.(${subject.rawClassifier})`
				: `.(${subject.rawClassifier})`;
		case 'file_field':
			return `file.${subject.field}`;
		case 'prose_field':
			return `prose.${subject.field}`;
		case 'string_collection':
		case 'object_collection':
			return subject.collection;
		case 'collection_field':
			return `${subject.collection}.${subject.field}`;
		case 'item_field':
			return subject.field;
	}
}

function binaryOpPrec(op: '*' | '/' | '%' | '+' | '-'): number {
	return op === '*' || op === '/' || op === '%' ? 5 : 4;
}

export function printScalarExpr(
	expr: QueryScalarExpr,
	parentPrec = 0,
	isRightChild = false,
): string {
	switch (expr.kind) {
		case 'null':
			return 'null';
		case 'boolean':
			return String(expr.value);
		case 'number':
			return String(expr.value === 0 ? 0 : expr.value);
		case 'string':
			return encodeDoubleQuoted(expr.value);
		case 'wikilink':
			return `[[${expr.target}]]`;
		case 'temporal':
			return expr.raw.trim();
		case 'duration':
			return `${String(expr.amount)}${expr.unit}`;
		case 'regex':
			return `/${expr.pattern}/${expr.flags}`;
		case 'subject':
			return printSubject(expr.subject);
		case 'this':
			return expr.raw;
		case 'query':
			return expr.raw;
		case 'import':
			return expr.raw;
		case 'binary': {
			const myPrec = binaryOpPrec(expr.operator);
			const lhsStr = printScalarExpr(expr.lhs, myPrec, false);
			const rhsStr = printScalarExpr(expr.rhs, myPrec, true);
			const inner = `${lhsStr} ${expr.operator} ${rhsStr}`;
			const needParens =
				Boolean(expr.parenthesized) ||
				myPrec < parentPrec ||
				(isRightChild && myPrec === parentPrec);
			return needParens ? `(${inner})` : inner;
		}
		case 'range': {
			const myPrec = 6;
			const lhsStr = printScalarExpr(expr.lhs, myPrec, false);
			const rhsStr = printScalarExpr(expr.rhs, myPrec, true);
			const inner = `${lhsStr}..${rhsStr}`;
			const needParens = Boolean(expr.parenthesized) || myPrec < parentPrec;
			return needParens ? `(${inner})` : inner;
		}
		case 'array': {
			return `[${expr.elements.map((el) => printScalarExpr(el, 0, false)).join(', ')}]`;
		}
		case 'uncertain':
			return expr.raw;
	}
}

export const printRhs = printScalarExpr;

function computeScalarDepth(expr: QueryScalarExpr, parentPrec = 0, isRightChild = false): number {
	if (expr.kind === 'array') {
		let maxEl = 0;
		for (const el of expr.elements) {
			const d = computeScalarDepth(el, 0, false);
			if (d > maxEl) maxEl = d;
		}
		return 1 + maxEl;
	}
	if (expr.kind === 'range') {
		const myPrec = 6;
		const needParens = Boolean(expr.parenthesized) || myPrec < parentPrec;
		const childMax = Math.max(
			computeScalarDepth(expr.lhs, myPrec, false),
			computeScalarDepth(expr.rhs, myPrec, true),
		);
		return childMax + (needParens ? 1 : 0);
	}
	if (expr.kind !== 'binary') return 0;
	const myPrec = binaryOpPrec(expr.operator);
	const needParens =
		Boolean(expr.parenthesized) ||
		myPrec < parentPrec ||
		(isRightChild && myPrec === parentPrec);
	const childMax = Math.max(
		computeScalarDepth(expr.lhs, myPrec, false),
		computeScalarDepth(expr.rhs, myPrec, true),
	);
	return childMax + (needParens ? 1 : 0);
}

export function computeSyntacticDepth(ast: SearchAST): number {
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
			return 0;
		case 'PREDICATE':
			return ast.predicate.kind === 'compare'
				? Math.max(
						computeScalarDepth(ast.predicate.lhs),
						computeScalarDepth(ast.predicate.rhs),
					)
				: 0;
		case 'COLLECTION_BLOCK':
			return 1 + computeSyntacticDepth(ast.filter);
		case 'THRESHOLD_COMPARE':
			return Math.max(
				1 + computeSyntacticDepth(ast.condition),
				computeScalarDepth(ast.threshold),
			);
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			return ast.target.kind === 'subquery' ? 1 + computeSyntacticDepth(ast.target.ast) : 0;
		case 'NOT':
			if (ast.child.type === 'LOGICAL' || ast.child.type === 'MATCH_ALL') {
				return 2 + computeSyntacticDepth(ast.child);
			}
			return 1 + computeSyntacticDepth(ast.child);
		case 'LOGICAL': {
			let maxChild = 0;
			for (const child of ast.children) {
				const needParens =
					child.type === 'MATCH_ALL' ||
					(child.type === 'LOGICAL' &&
						(Boolean(child.parenthesized) ||
							(ast.operator === 'AND' && child.operator === 'OR')));
				const childDepth = computeSyntacticDepth(child) + (needParens ? 1 : 0);
				if (childDepth > maxChild) maxChild = childDepth;
			}
			return maxChild + (ast.parenthesized ? 1 : 0);
		}
	}
}

/**
 * Serializes a `SearchAST` into canonical Liquid-harmonized query syntax.
 */
export function printAST(ast: SearchAST): string {
	switch (ast.type) {
		case 'MATCH_ALL':
			return '';
		case 'TAG_FILTER':
			return `#${ast.tag}`;
		case 'SEARCH_PROSE': {
			const parts = ast.items.map((it) =>
				it.kind === 'phrase' ? encodeDoubleQuoted(it.value) : `#${it.tag}`,
			);
			if (ast.near !== null) parts.push(`near: ${ast.near}`);
			if (ast.fuzzy) parts.push('fuzzy: true');
			return `search(${parts.join(', ')})`;
		}
		case 'PREDICATE': {
			if (ast.predicate.kind === 'bare') {
				return printSubject(ast.predicate.subject);
			}
			if (ast.predicate.kind === 'epistemic') {
				const subj = printSubject(ast.predicate.subject);
				return `${subj} is ${ast.predicate.negated ? 'not ' : ''}${ast.predicate.state}`;
			}
			return `${printScalarExpr(ast.predicate.lhs)} ${ast.predicate.operator} ${printScalarExpr(ast.predicate.rhs)}`;
		}
		case 'COLLECTION_BLOCK':
			return `${ast.collection} { ${printAST(ast.filter)} }`;
		case 'THRESHOLD_COMPARE': {
			const cond = `(${printAST(ast.condition)})`;
			const thresh = printScalarExpr(ast.threshold);
			return ast.conditionOnLeft
				? `${cond} ${ast.operator} ${thresh}`
				: `${thresh} ${ast.operator} ${cond}`;
		}
		case 'SCOPE_GRAPH_FILTER': {
			const arrow = `${ast.direction === 'outgoing' ? '->' : '<-'}${ast.hops.raw}`;
			const tgt =
				ast.target.kind === 'subquery'
					? `{ ${printAST(ast.target.ast)} }`
					: ast.target.kind === 'query_ref'
						? `query.${ast.target.queryName}`
						: 'this';
			return `${ast.scope} ${arrow} ${tgt}`;
		}
		case 'PROPERTY_GRAPH_FILTER': {
			const sel =
				ast.selector.kind === 'key'
					? `.${formatPropertyKeySegment(ast.selector.rawKey)}`
					: `.(${ast.selector.rawClassifier})`;
			const arrow = `${ast.direction === 'outgoing' ? '->' : '<-'}${ast.hops.raw}`;
			const tgt =
				ast.target.kind === 'subquery'
					? `{ ${printAST(ast.target.ast)} }`
					: ast.target.kind === 'query_ref'
						? `query.${ast.target.queryName}`
						: 'this';
			return `${sel} ${arrow} ${tgt}`;
		}
		case 'NOT': {
			const inner = printAST(ast.child);
			return ast.child.type === 'LOGICAL' || ast.child.type === 'MATCH_ALL'
				? `not (${inner})`
				: `not ${inner}`;
		}
		case 'LOGICAL': {
			const sep = ast.operator === 'AND' ? (ast.implicit ? ' ' : ' and ') : ' or ';
			const rendered = ast.children.map((child) => {
				const childStr = printAST(child);
				const needParens =
					child.type === 'MATCH_ALL' ||
					(child.type === 'LOGICAL' &&
						(Boolean(child.parenthesized) ||
							(ast.operator === 'AND' && child.operator === 'OR')));
				return needParens ? `(${childStr})` : childStr;
			});
			const body = rendered.join(sep);
			return ast.parenthesized ? `(${body})` : body;
		}
	}
}
