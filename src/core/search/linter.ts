import type {
	PredicateNode,
	QueryRhsOperandAST,
	ResolvedEngineConfig,
	SearchAST,
	SearchDiagnostic,
	SourceSpan,
} from './types';
import { formatSubjectDisplay } from './validator';

type SingleValuedField =
	'file.extension' | 'file.name' | 'file.basename' | 'file.path' | 'file.parent';

interface SingleValueEquality {
	readonly field: SingleValuedField;
	readonly normalized: string;
	readonly raw: string;
}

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

export function formatRhsOperandDisplay(rhs: QueryRhsOperandAST): string {
	switch (rhs.kind) {
		case 'null':
			return 'null';
		case 'boolean':
		case 'number':
		case 'temporal':
		case 'regex':
		case 'this':
		case 'query':
			return rhs.raw;
		case 'string':
			return encodeDoubleQuoted(rhs.value);
	}
}

export function createWikilinkBracketsHint(span: SourceSpan | null): SearchDiagnostic {
	return {
		code: 'HINT_WIKILINK_BRACKETS_IN_SCOPE',
		severity: 'hint',
		issue: 'Wikilink brackets "[[...]]" are not needed.',
		hint: 'Stripped "[[...]]" automatically.',
		span,
	};
}

function extractSingleValueEquality(child: SearchAST): SingleValueEquality | null {
	if (
		child.type === 'PREDICATE' &&
		child.subject.kind === 'file_field' &&
		child.predicate.kind === 'compare' &&
		child.predicate.operator === '==' &&
		child.predicate.rhs.kind === 'string'
	) {
		const f = child.subject.field;
		if (
			f === 'extension' ||
			f === 'name' ||
			f === 'basename' ||
			f === 'path' ||
			f === 'parent'
		) {
			const val = child.predicate.rhs.value;
			return {
				field: `file.${f}`,
				normalized: f === 'extension' ? val.toLowerCase() : val,
				raw: val,
			};
		}
	}
	return null;
}

/**
 * Non-blocking AST linter pass emitting warnings and hints (`WARN_SINGLE_VALUE_CONTRADICTION`,
 * `HINT_AMBIGUOUS_PRECEDENCE`, `HINT_PROP_NEQ_EXISTENCE`).
 */
export function lintQueryAST(
	ast: SearchAST,
	invalidPredicateNodes?: ReadonlySet<PredicateNode>,
	_resolvedConfig?: ResolvedEngineConfig,
): SearchDiagnostic[] {
	const diagnostics: SearchDiagnostic[] = [];

	function traverse(node: SearchAST): void {
		switch (node.type) {
			case 'MATCH_ALL':
			case 'TAG_FILTER':
			case 'SEARCH_PROSE':
				return;

			case 'PREDICATE': {
				if (invalidPredicateNodes?.has(node)) return;
				if (
					(node.subject.kind === 'property' || node.subject.kind === 'classifier') &&
					node.predicate.kind === 'compare' &&
					node.predicate.operator === '!=' &&
					node.predicate.rhs.kind !== 'null' &&
					!(node.predicate.rhs.kind === 'string' && node.predicate.rhs.value === '')
				) {
					const subjDisplay = formatSubjectDisplay(node.subject);
					const rhsDisplay = formatRhsOperandDisplay(node.predicate.rhs);
					diagnostics.push({
						code: 'HINT_PROP_NEQ_EXISTENCE',
						severity: 'hint',
						issue: `"${subjDisplay} != ${rhsDisplay}" requires "${subjDisplay}" to have a valid non-empty value.`,
						hint: `To also include notes where "${subjDisplay}" is missing or empty, use "(${subjDisplay} != ${rhsDisplay} or ${subjDisplay} is null)".`,
						span: node.span ?? null,
					});
				}
				return;
			}

			case 'COLLECTION_BLOCK':
				traverse(node.filter);
				return;

			case 'NOT':
				traverse(node.child);
				return;

			case 'SCOPE_GRAPH_FILTER':
			case 'PROPERTY_GRAPH_FILTER':
				if (node.target.kind === 'subquery') {
					traverse(node.target.ast);
				}
				return;

			case 'LOGICAL': {
				if (node.operator === 'AND') {
					const seenByField = new Map<
						SingleValuedField,
						{ normalized: string; raw: string }
					>();
					const contradictedFields = new Set<SingleValuedField>();
					for (const child of node.children) {
						const eq = extractSingleValueEquality(child);
						if (!eq) continue;
						const prev = seenByField.get(eq.field);
						if (!prev) {
							seenByField.set(eq.field, { normalized: eq.normalized, raw: eq.raw });
						} else if (
							prev.normalized !== eq.normalized &&
							!contradictedFields.has(eq.field)
						) {
							contradictedFields.add(eq.field);
							const childSpan = 'span' in child ? child.span : undefined;
							diagnostics.push({
								code: 'WARN_SINGLE_VALUE_CONTRADICTION',
								severity: 'warning',
								issue: `A single file cannot match both "${prev.raw}" and "${eq.raw}" on "${eq.field}".`,
								hint: 'Did you mean "or"?',
								span: node.span ?? childSpan ?? null,
							});
						}
					}
				} else if (node.operator === 'OR') {
					for (const child of node.children) {
						if (
							child.type === 'LOGICAL' &&
							child.operator === 'AND' &&
							child.parenthesized !== true
						) {
							diagnostics.push({
								code: 'HINT_AMBIGUOUS_PRECEDENCE',
								severity: 'hint',
								issue: 'Evaluated as "(A and B) or C".',
								hint: 'Add parentheses to make precedence explicit.',
								span: child.span ?? node.span ?? null,
							});
						}
					}
				}

				for (const child of node.children) {
					traverse(child);
				}
				return;
			}
		}
	}

	traverse(ast);
	return diagnostics;
}
