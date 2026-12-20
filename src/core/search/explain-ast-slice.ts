import { formatRhsOperandDisplay } from './linter';
import type { GraphTargetAST, SearchAST } from './types';
import { formatSubjectDisplay } from './validator';

export function formatGraphTargetDisplay(target: GraphTargetAST): string {
	if (target.kind === 'this_ref' || target.kind === 'query_ref') return target.raw;
	const inner = extractAstSlice('', target.ast);
	return inner.length > 0 ? `{ ${inner} }` : '{}';
}

/**
 * Extracts the exact authored substring of `input` covered by `node.span`,
 * falling back to reconstructed syntax when `span` is absent or out of bounds.
 */
export function extractAstSlice(input: string, node: SearchAST): string {
	if (node.type === 'MATCH_ALL') return input.trim();
	if (
		node.span &&
		node.span.startOffset >= 0 &&
		node.span.endOffset >= node.span.startOffset &&
		node.span.endOffset <= input.length
	) {
		return input.slice(node.span.startOffset, node.span.endOffset);
	}
	switch (node.type) {
		case 'TAG_FILTER':
			return node.rawTag;
		case 'SEARCH_PROSE': {
			const args = node.items.map((it) => it.raw);
			if (node.near !== null) args.push(`near: ${node.near}`);
			if (node.fuzzy) args.push('fuzzy: true');
			return `search(${args.join(', ')})`;
		}
		case 'PREDICATE': {
			if (node.predicate.kind === 'bare') return formatSubjectDisplay(node.predicate.subject);
			if (node.predicate.kind === 'epistemic') {
				const s = formatSubjectDisplay(node.predicate.subject);
				return `${s} is ${node.predicate.negated ? 'not ' : ''}${node.predicate.state}`;
			}
			return `${formatRhsOperandDisplay(node.predicate.lhs)} ${node.predicate.operator} ${formatRhsOperandDisplay(node.predicate.rhs)}`;
		}
		case 'COLLECTION_BLOCK': {
			const inner = extractAstSlice('', node.filter);
			return inner ? `${node.collection} { ${inner} }` : `${node.collection} {}`;
		}
		case 'THRESHOLD_COMPARE': {
			const condStr = `(${extractAstSlice('', node.condition)})`;
			const threshStr = formatRhsOperandDisplay(node.threshold);
			return node.conditionOnLeft
				? `${condStr} ${node.operator} ${threshStr}`
				: `${threshStr} ${node.operator} ${condStr}`;
		}
		case 'SCOPE_GRAPH_FILTER':
			return `${node.scope} ${node.hops.raw} ${formatGraphTargetDisplay(node.target)}`;
		case 'PROPERTY_GRAPH_FILTER': {
			const sel =
				node.selector.kind === 'key'
					? `.${node.selector.rawKey}`
					: `.(${node.selector.rawClassifier})`;
			return `${sel} ${node.hops.raw} ${formatGraphTargetDisplay(node.target)}`;
		}
		case 'NOT':
			return `not ${extractAstSlice(input, node.child)}`;
		case 'LOGICAL': {
			const joiner = node.operator === 'OR' ? ' or ' : node.implicit ? ' ' : ' and ';
			const inner = node.children.map((c) => extractAstSlice(input, c)).join(joiner);
			return node.parenthesized ? `(${inner})` : inner;
		}
	}
}
