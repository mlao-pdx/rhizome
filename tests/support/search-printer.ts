import type { QueryRhsOperandAST, QuerySubjectAST, SearchAST } from '../../src/core/search';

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

function printPropNameSegment(rawKey: string): string {
	if (/^[\p{L}_](?:[\p{L}\p{N}_]|-(?!>))*$/u.test(rawKey)) {
		return rawKey;
	}
	return encodeDoubleQuoted(rawKey);
}

export function printSubject(subject: QuerySubjectAST): string {
	switch (subject.kind) {
		case 'property': {
			const seg = printPropNameSegment(subject.rawKey);
			return subject.explicitNamespace ? `properties.${seg}` : `.${seg}`;
		}
		case 'classifier':
			return subject.explicitNamespace
				? `properties.(${subject.rawClassifier})`
				: `.(${subject.rawClassifier})`;
		case 'file_field':
			return `file.${subject.field}`;
		case 'string_collection':
		case 'object_collection':
			return subject.collection;
		case 'collection_field':
			return `${subject.collection}.${subject.field}`;
		case 'item_field':
			return subject.field;
	}
}

export function printRhsOperand(rhs: QueryRhsOperandAST): string {
	switch (rhs.kind) {
		case 'null':
			return 'null';
		case 'boolean':
			return rhs.value ? 'true' : 'false';
		case 'number':
			return String(rhs.value === 0 ? 0 : rhs.value);
		case 'string':
			return encodeDoubleQuoted(rhs.value);
		case 'temporal':
			return rhs.raw;
		case 'regex':
			return `/${rhs.pattern}/${rhs.flags}`;
		case 'this':
		case 'query':
			return rhs.raw;
	}
}

function printSearchAST(ast: SearchAST, parentOp?: 'AND' | 'OR' | 'NOT'): string {
	switch (ast.type) {
		case 'MATCH_ALL':
			return '';
		case 'NOT': {
			const child =
				ast.child.type === 'LOGICAL'
					? `(${printSearchAST(ast.child)})`
					: printSearchAST(ast.child, 'NOT');
			return `not ${child}`;
		}
		case 'TAG_FILTER':
			return `#${ast.tag}`;
		case 'SEARCH_PROSE': {
			const parts = ast.items.map((it) =>
				it.kind === 'phrase' ? encodeDoubleQuoted(it.value) : `#${it.tag}`,
			);
			if (ast.near !== null) parts.push(`near: ${ast.near}`);
			if (ast.fuzzy > 0) parts.push(`fuzzy: ${ast.fuzzy}`);
			return `search(${parts.join(', ')})`;
		}
		case 'PREDICATE': {
			const subj = printSubject(ast.subject);
			if (ast.predicate.kind === 'bare') return subj;
			if (ast.predicate.kind === 'epistemic') {
				return `${subj} is ${ast.predicate.negated ? 'not ' : ''}${ast.predicate.state}`;
			}
			return `${subj} ${ast.predicate.operator} ${printRhsOperand(ast.predicate.rhs)}`;
		}
		case 'COLLECTION_BLOCK': {
			const inner = printSearchAST(ast.filter);
			return inner.length > 0 ? `${ast.collection} { ${inner} }` : `${ast.collection} {}`;
		}
		case 'SCOPE_GRAPH_FILTER': {
			const targetStr =
				ast.target.kind === 'subquery'
					? `{ ${printSearchAST(ast.target.ast)} }`
					: ast.target.raw;
			return `${ast.scope} ${ast.hops.raw} ${targetStr}`;
		}
		case 'PROPERTY_GRAPH_FILTER': {
			const selStr =
				ast.selector.kind === 'key'
					? `.${printPropNameSegment(ast.selector.rawKey)}`
					: `.(${ast.selector.rawClassifier})`;
			const targetStr =
				ast.target.kind === 'subquery'
					? `{ ${printSearchAST(ast.target.ast)} }`
					: ast.target.raw;
			return `${selStr} ${ast.hops.raw} ${targetStr}`;
		}
		case 'LOGICAL': {
			const kw = ast.operator === 'OR' ? ' or ' : ast.implicit ? ' ' : ' and ';
			const joined = ast.children
				.map((child) => printSearchAST(child, ast.operator))
				.join(kw);
			return ast.parenthesized || (parentOp && parentOp !== ast.operator)
				? `(${joined})`
				: joined;
		}
	}
}

/** Pretty-prints a `SearchAST` into a valid Liquid-harmonized query string. */
export function printAST(ast: SearchAST): string {
	return printSearchAST(ast);
}

/** Computes the printed syntactic nesting depth of a `SearchAST`. */
export function computeSyntacticDepth(ast: SearchAST, parentOp?: 'AND' | 'OR' | 'NOT'): number {
	switch (ast.type) {
		case 'MATCH_ALL':
		case 'TAG_FILTER':
		case 'SEARCH_PROSE':
		case 'PREDICATE':
			return 0;
		case 'NOT': {
			const needsParens = ast.child.type === 'LOGICAL';
			return (
				1 +
				(needsParens ? 1 : 0) +
				computeSyntacticDepth(ast.child, needsParens ? undefined : 'NOT')
			);
		}
		case 'COLLECTION_BLOCK':
			return 1 + computeSyntacticDepth(ast.filter);
		case 'SCOPE_GRAPH_FILTER':
		case 'PROPERTY_GRAPH_FILTER':
			return ast.target.kind === 'subquery' ? 1 + computeSyntacticDepth(ast.target.ast) : 0;
		case 'LOGICAL': {
			const needsParens = Boolean(
				ast.parenthesized || (parentOp && parentOp !== ast.operator),
			);
			const maxChild = Math.max(
				0,
				...ast.children.map((child) => computeSyntacticDepth(child, ast.operator)),
			);
			return (needsParens ? 1 : 0) + maxChild;
		}
	}
}
