import type { ObjectCollectionName } from './collection-schema';
import {
	lintCompareGrainAndNullability,
	lintConjunctionNullContradictions,
} from './linter-null-grain';
import { lintPercentAdditionInScalarExpr } from './linter-percent-addition';
import type {
	PredicateNode,
	QueryScalarExpr,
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

export function formatScalarExprDisplay(expr: QueryScalarExpr): string {
	switch (expr.kind) {
		case 'null':
			return 'null';
		case 'boolean':
		case 'number':
		case 'temporal':
		case 'duration':
		case 'regex':
		case 'wikilink':
		case 'this':
		case 'query':
		case 'import':
			return expr.raw;
		case 'string':
			return encodeDoubleQuoted(expr.value);
		case 'subject':
			return formatSubjectDisplay(expr.subject);
		case 'binary': {
			const inner = `${formatScalarExprDisplay(expr.lhs)} ${expr.operator} ${formatScalarExprDisplay(expr.rhs)}`;
			return expr.parenthesized ? `(${inner})` : inner;
		}
		case 'range': {
			const lStr =
				expr.lhs.kind === 'binary' && !expr.lhs.parenthesized
					? `(${formatScalarExprDisplay(expr.lhs)})`
					: formatScalarExprDisplay(expr.lhs);
			const rStr =
				expr.rhs.kind === 'binary' && !expr.rhs.parenthesized
					? `(${formatScalarExprDisplay(expr.rhs)})`
					: formatScalarExprDisplay(expr.rhs);
			const inner = `${lStr}..${rStr}`;
			return expr.parenthesized ? `(${inner})` : inner;
		}
		case 'array':
			return `[${expr.elements.map(formatScalarExprDisplay).join(', ')}]`;
		case 'uncertain':
			return expr.raw;
	}
}

export const formatRhsOperandDisplay = formatScalarExprDisplay;

export function createWikilinkBracketsHint(span: SourceSpan | null): SearchDiagnostic {
	return {
		code: 'HINT_WIKILINK_BRACKETS_IN_SCOPE',
		severity: 'hint',
		issue: 'Wikilink brackets "[[...]]" are not needed.',
		hint: 'Stripped "[[...]]" automatically.',
		span,
	};
}

function asSingleValuedFileEquality(
	fileExpr: QueryScalarExpr,
	valExpr: QueryScalarExpr,
): SingleValueEquality | null {
	if (
		fileExpr.kind === 'subject' &&
		fileExpr.subject.kind === 'file_field' &&
		(valExpr.kind === 'string' || valExpr.kind === 'wikilink')
	) {
		const f = fileExpr.subject.field;
		if (
			f === 'extension' ||
			f === 'name' ||
			f === 'basename' ||
			f === 'path' ||
			f === 'parent'
		) {
			const val = valExpr.kind === 'string' ? valExpr.value : valExpr.target;
			return {
				field: `file.${f}`,
				normalized: f === 'extension' ? val.toLowerCase() : val,
				raw: val,
			};
		}
	}
	return null;
}

function extractSingleValueEquality(child: SearchAST): SingleValueEquality | null {
	if (
		child.type === 'PREDICATE' &&
		child.predicate.kind === 'compare' &&
		child.predicate.operator === '=='
	) {
		return (
			asSingleValuedFileEquality(child.predicate.lhs, child.predicate.rhs) ??
			asSingleValuedFileEquality(child.predicate.rhs, child.predicate.lhs)
		);
	}
	return null;
}

function isPropertyOrClassifierExpr(
	expr: QueryScalarExpr,
): expr is Extract<QueryScalarExpr, { kind: 'subject' }> {
	return (
		expr.kind === 'subject' &&
		(expr.subject.kind === 'property' || expr.subject.kind === 'classifier')
	);
}

function isEmptyCheckExpr(expr: QueryScalarExpr): boolean {
	return expr.kind === 'null' || (expr.kind === 'string' && expr.value === '');
}

/**
 * Non-blocking AST linter pass emitting warnings and hints (`WARN_SINGLE_VALUE_CONTRADICTION`,
 * `HINT_AMBIGUOUS_PRECEDENCE`, `HINT_PROP_NEQ_EXISTENCE`).
 */
export function lintQueryAST(
	ast: SearchAST,
	invalidPredicateNodes?: ReadonlySet<PredicateNode>,
	resolvedConfig?: ResolvedEngineConfig,
): SearchDiagnostic[] {
	const diagnostics: SearchDiagnostic[] = [];

	function traverse(node: SearchAST, collectionCtx: ObjectCollectionName | null): void {
		switch (node.type) {
			case 'MATCH_ALL':
			case 'TAG_FILTER':
			case 'SEARCH_PROSE':
				return;

			case 'PREDICATE': {
				if (invalidPredicateNodes?.has(node)) return;
				if (node.predicate.kind === 'compare') {
					lintPercentAdditionInScalarExpr(node.predicate.lhs, diagnostics);
					lintPercentAdditionInScalarExpr(node.predicate.rhs, diagnostics);
				}
				lintCompareGrainAndNullability(
					node,
					collectionCtx,
					resolvedConfig,
					formatScalarExprDisplay,
					diagnostics,
				);
				if (
					node.predicate.kind === 'compare' &&
					node.predicate.operator === '!=' &&
					!isEmptyCheckExpr(node.predicate.lhs) &&
					!isEmptyCheckExpr(node.predicate.rhs)
				) {
					const lhsIsProp = isPropertyOrClassifierExpr(node.predicate.lhs);
					const rhsIsProp = isPropertyOrClassifierExpr(node.predicate.rhs);
					if (lhsIsProp && !rhsIsProp) {
						const subjDisplay = formatSubjectDisplay(node.predicate.lhs.subject);
						const rhsDisplay = formatScalarExprDisplay(node.predicate.rhs);
						diagnostics.push({
							code: 'HINT_PROP_NEQ_EXISTENCE',
							severity: 'hint',
							issue: `"${subjDisplay} != ${rhsDisplay}" requires "${subjDisplay}" to have a valid non-empty value.`,
							hint: `To also include notes where "${subjDisplay}" is missing or empty, use '${subjDisplay} ?!= ${rhsDisplay}'.`,
							span: node.span ?? null,
						});
					} else if (rhsIsProp && !lhsIsProp) {
						const subjDisplay = formatSubjectDisplay(node.predicate.rhs.subject);
						const lhsDisplay = formatScalarExprDisplay(node.predicate.lhs);
						diagnostics.push({
							code: 'HINT_PROP_NEQ_EXISTENCE',
							severity: 'hint',
							issue: `"${lhsDisplay} != ${subjDisplay}" requires "${subjDisplay}" to have a valid non-empty value.`,
							hint: `To also include notes where "${subjDisplay}" is missing or empty, use '${lhsDisplay} !=? ${subjDisplay}'.`,
							span: node.span ?? null,
						});
					}
				}
				return;
			}

			case 'COLLECTION_BLOCK':
				traverse(node.filter, node.collection);
				return;

			case 'THRESHOLD_COMPARE':
				lintPercentAdditionInScalarExpr(node.threshold, diagnostics);
				traverse(node.condition, collectionCtx);
				return;

			case 'NOT':
				traverse(node.child, collectionCtx);
				return;

			case 'SCOPE_GRAPH_FILTER':
			case 'PROPERTY_GRAPH_FILTER':
				if (node.target.kind === 'subquery') {
					traverse(node.target.ast, null);
				}
				return;

			case 'LOGICAL': {
				if (node.operator === 'AND') {
					lintConjunctionNullContradictions(
						node.children,
						invalidPredicateNodes,
						diagnostics,
					);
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
					traverse(child, collectionCtx);
				}
				return;
			}
		}
	}

	traverse(ast, null);
	return diagnostics;
}
