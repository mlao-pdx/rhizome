import { compileClassifierSelector } from '../scanner/classifier-selector';
import {
	FILE_SCALAR_FIELD_TYPES,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import { classifyEmptyComparisonLowering } from './epistemic-4vl';
import { suggestQueryNameHint } from './graph-dag';
import { coerceHostScalarForProperty, resolveThisReference } from './host-reference';
import { validateRegexLiteral } from './literals';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { FORBIDDEN_KEYS, resolveQueryPropertyType } from './property-coercion';
import { parseTemporalExpr } from './temporal';
import type {
	NormalizedDocument,
	ObsidianPropertyType,
	PredicateNode,
	QuerySubjectAST,
	ResolvedEngineConfig,
	SearchAST,
	SearchDiagnostic,
	SourceSpan,
} from './types';

export interface ValidationResult {
	readonly ast: SearchAST;
	readonly diagnostics: SearchDiagnostic[];
	readonly invalidPredicateNodes: ReadonlySet<PredicateNode>;
}

/**
 * Computes the Levenshtein edit distance between two strings.
 */
export function levenshteinDistance(a: string, b: string): number {
	const m = a.length;
	const n = b.length;
	if (m === 0) return n;
	if (n === 0) return m;

	let prev = new Array<number>(n + 1);
	let curr = new Array<number>(n + 1);
	for (let j = 0; j <= n; j++) prev[j] = j;

	for (let i = 1; i <= m; i++) {
		curr[0] = i;
		const aChar = a.charCodeAt(i - 1);
		for (let j = 1; j <= n; j++) {
			const cost = aChar === b.charCodeAt(j - 1) ? 0 : 1;
			curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
		}
		const tmp = prev;
		prev = curr;
		curr = tmp;
	}
	return prev[n]!;
}

/**
 * Legacy helper retained for diagnostic suggestion compatibility.
 */
export function suggestScopeHint(
	rawScope: string,
	resolvedConfig: ResolvedEngineConfig,
): string | null {
	const lower = rawScope.trim().toLowerCase();
	let bestMatch: string | null = null;
	let bestDist = 3;
	for (const candidate of resolvedConfig.getAllScopeNames()) {
		const dist = levenshteinDistance(lower, candidate.toLowerCase());
		if (dist <= 2 && dist < bestDist) {
			bestDist = dist;
			bestMatch = candidate;
		}
	}
	return bestMatch !== null ? `Did you mean "${bestMatch}"?` : null;
}

export function formatSubjectDisplay(subject: QuerySubjectAST): string {
	switch (subject.kind) {
		case 'property':
			return subject.explicitNamespace
				? `properties.${subject.rawKey}`
				: `.${subject.rawKey}`;
		case 'classifier':
			return subject.explicitNamespace
				? `properties.(${subject.rawClassifier})`
				: `.(${subject.rawClassifier})`;
		case 'file_field':
			return subject.rawPath;
		case 'string_collection':
			return subject.collection;
		case 'object_collection':
			return subject.collection;
		case 'collection_field':
			return subject.rawPath;
		case 'item_field':
			return subject.field;
	}
}

function typeFamily(t: ObsidianPropertyType): 'text' | 'number' | 'checkbox' | 'temporal' {
	if (t === 'text' || t === 'multitext') return 'text';
	if (t === 'date' || t === 'datetime') return 'temporal';
	return t;
}

/**
 * Validates semantic types, operators, classifier selectors, `@this`, and `@query` references.
 */
export function validateQueryAST(
	ast: SearchAST,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	initialInvalidPredicates?: ReadonlySet<PredicateNode>,
	hostDoc?: NormalizedDocument | null,
	knownQueryNames?: ReadonlySet<string>,
): ValidationResult {
	const diagnostics: SearchDiagnostic[] = [];
	const invalidPredicateNodes = new Set<PredicateNode>(initialInvalidPredicates);

	function checkQueryRefName(queryName: string, span: SourceSpan | null): void {
		if (
			knownQueryNames !== undefined &&
			queryName.length > 0 &&
			!knownQueryNames.has(queryName)
		) {
			diagnostics.push({
				code: 'ERROR_UNKNOWN_QUERY_REF',
				severity: 'error',
				issue: `Unknown query reference "@query.${queryName}".`,
				hint: suggestQueryNameHint(queryName, knownQueryNames),
				span,
			});
		}
	}

	function resolveSubjectPropertyType(
		node: PredicateNode,
		collectionCtx: ObjectCollectionName | null,
	): { readonly propType: ObsidianPropertyType; readonly unassigned: boolean } | null {
		const subj = node.subject;
		const span = subj.span ?? node.span ?? null;

		switch (subj.kind) {
			case 'property': {
				if (FORBIDDEN_KEYS.has(subj.key) || FORBIDDEN_KEYS.has(subj.rawKey)) {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Property key "${subj.rawKey}" is reserved and cannot be queried.`,
						hint: null,
						span,
					});
					invalidPredicateNodes.add(node);
					return null;
				}
				if (!isExplicitlyTypedQueryProperty(subj.key, resolvedConfig.propertyTypes)) {
					return { propType: 'text', unassigned: true };
				}
				return {
					propType: resolveQueryPropertyType(subj.key, resolvedConfig.propertyTypes),
					unassigned: false,
				};
			}
			case 'classifier': {
				const compiled = compileClassifierSelector(subj.rawClassifier);
				if (!compiled.ok) {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: compiled.message,
						hint: null,
						span,
					});
					invalidPredicateNodes.add(node);
					return null;
				}
				if (node.predicate.kind !== 'compare' || node.predicate.rhs.kind === 'null') {
					return { propType: 'text', unassigned: false };
				}
				const explicitKeys = compiled.selector.literalKeys.filter((lk) =>
					isExplicitlyTypedQueryProperty(lk.lowerKey, resolvedConfig.propertyTypes),
				);
				if (explicitKeys.length === 0) {
					return { propType: 'text', unassigned: true };
				}
				let chosenType = resolveQueryPropertyType(
					explicitKeys[0]!.lowerKey,
					resolvedConfig.propertyTypes,
				);
				const firstFamily = typeFamily(chosenType);
				for (let i = 1; i < explicitKeys.length; i++) {
					const nextType = resolveQueryPropertyType(
						explicitKeys[i]!.lowerKey,
						resolvedConfig.propertyTypes,
					);
					if (typeFamily(nextType) !== firstFamily) {
						diagnostics.push({
							code: 'ERROR_TYPE_MISMATCH',
							severity: 'error',
							issue: `Classifier selector "${formatSubjectDisplay(subj)}" combines properties with incompatible types ("${explicitKeys[0]!.rawKey}": ${chosenType}, "${explicitKeys[i]!.rawKey}": ${nextType}) in a value comparison.`,
							hint: 'Split incompatible property types into separate "or" clauses.',
							span,
						});
						invalidPredicateNodes.add(node);
						return null;
					}
					if (chosenType === 'date' && nextType === 'datetime') {
						chosenType = 'datetime';
					} else if (chosenType === 'text' && nextType === 'multitext') {
						chosenType = 'multitext';
					}
				}
				return { propType: chosenType, unassigned: false };
			}
			case 'file_field':
				return { propType: FILE_SCALAR_FIELD_TYPES[subj.field], unassigned: false };
			case 'string_collection':
				return { propType: 'multitext', unassigned: false };
			case 'object_collection':
				return null;
			case 'collection_field': {
				const meta = OBJECT_COLLECTION_SCHEMAS[subj.collection][subj.field];
				return meta ? { propType: meta.propertyType, unassigned: false } : null;
			}
			case 'item_field': {
				if (collectionCtx === null) return null;
				const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx][subj.field];
				return meta ? { propType: meta.propertyType, unassigned: false } : null;
			}
		}
	}

	function validatePredicateNode(
		node: PredicateNode,
		collectionCtx: ObjectCollectionName | null,
	): void {
		if (invalidPredicateNodes.has(node)) {
			return;
		}

		const resolvedSubj = resolveSubjectPropertyType(node, collectionCtx);
		if (invalidPredicateNodes.has(node)) {
			return;
		}

		if (node.predicate.kind !== 'compare') {
			return;
		}
		if (resolvedSubj === null) {
			return;
		}
		const { propType, unassigned } = resolvedSubj;

		const { operator, rhs } = node.predicate;
		const rhsSpan = rhs.span ?? node.span ?? null;
		const subjLabel = formatSubjectDisplay(node.subject);

		if (rhs.kind === 'query') {
			checkQueryRefName(rhs.queryName, rhsSpan);
		}

		if (operator === 'matches') {
			if (rhs.kind !== 'regex') {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Operator "matches" requires a regular expression "/pattern/flags" (got "${rhs.kind === 'null' ? 'null' : rhs.raw}").`,
					hint: 'Use "matches /pattern/i" or use "contains" / "==" for plain strings.',
					span: rhsSpan,
				});
				invalidPredicateNodes.add(node);
				return;
			}
			if (validateRegexLiteral(rhs.pattern, rhs.flags) === null) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Invalid regular expression "${rhs.raw}".`,
					hint: 'Supported flags are i, m, s, u (without duplicates).',
					span: rhsSpan,
				});
				invalidPredicateNodes.add(node);
				return;
			}
			if (propType !== 'text' && propType !== 'multitext') {
				diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Operator "matches" cannot be applied to ${propType} field "${subjLabel}".`,
					hint: null,
					span: node.span ?? rhsSpan,
				});
				invalidPredicateNodes.add(node);
			}
			return;
		}

		if (rhs.kind === 'regex') {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Regular expression "${rhs.raw}" cannot be used with "${operator}".`,
				hint: `Use "${subjLabel} matches ${rhs.raw}" instead.`,
				span: rhsSpan,
			});
			invalidPredicateNodes.add(node);
			return;
		}

		if (operator === 'contains' && propType !== 'text' && propType !== 'multitext') {
			diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Operator "contains" is not valid for ${propType} field "${subjLabel}".`,
				hint: 'Use "==" for existential equality.',
				span: node.span ?? rhsSpan,
			});
			invalidPredicateNodes.add(node);
			return;
		}

		if (
			propType === 'checkbox' &&
			(operator === '<' || operator === '<=' || operator === '>' || operator === '>=')
		) {
			diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Ordering operator "${operator}" is not valid for checkbox field "${subjLabel}".`,
				hint: `Use "${subjLabel} == true", "${subjLabel} == false", or bare "${subjLabel}".`,
				span: node.span ?? rhsSpan,
			});
			invalidPredicateNodes.add(node);
			return;
		}

		if (rhs.kind === 'null') {
			if (operator !== '==' && operator !== '!=') {
				diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `"null" cannot be used with "${operator}".`,
					hint: `Use "${subjLabel} is null" or "${subjLabel} is not null".`,
					span: rhsSpan,
				});
				invalidPredicateNodes.add(node);
			}
			return;
		}

		if (rhs.kind === 'string' && rhs.value === '' && (operator === '==' || operator === '!=')) {
			const lowering = classifyEmptyComparisonLowering(operator, rhs, propType);
			if (lowering.kind === 'type_mismatch') {
				diagnostics.push({
					code: 'ERROR_TYPE_MISMATCH',
					severity: 'error',
					issue: `Empty string "" is not a valid ${propType} for "${subjLabel}".`,
					hint: `Use "${subjLabel} ${operator === '==' ? 'is null' : 'is not null'}" to test for empty or missing values.`,
					span: rhsSpan,
				});
				invalidPredicateNodes.add(node);
			}
			return;
		}

		if (unassigned) {
			if (
				operator === 'contains' &&
				rhs.kind !== 'string' &&
				rhs.kind !== 'this' &&
				rhs.kind !== 'query'
			) {
				diagnostics.push({
					code: 'ERROR_TYPE_MISMATCH',
					severity: 'error',
					issue: `Unquoted ${rhs.kind} "${rhs.raw}" cannot be used with "contains" on "${subjLabel}".`,
					hint: `Wrap "${rhs.raw}" in quotes or use "==" for equality.`,
					span: rhsSpan,
				});
				invalidPredicateNodes.add(node);
				return;
			}
			if (
				rhs.kind === 'boolean' &&
				(operator === '<' || operator === '<=' || operator === '>' || operator === '>=')
			) {
				diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Ordering operator "${operator}" is not valid for boolean literal "${rhs.raw}" on "${subjLabel}".`,
					hint: `Use "${subjLabel} == ${rhs.raw}", "${subjLabel} != ${rhs.raw}", or bare "${subjLabel}".`,
					span: node.span ?? rhsSpan,
				});
				invalidPredicateNodes.add(node);
				return;
			}
			if (rhs.kind === 'temporal') {
				const parsedTemp = parseTemporalExpr(rhs.raw, {
					allowYearOnly: true,
					allowRelative: true,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				});
				if (!parsedTemp.ok) {
					if (parsedTemp.reason === 'REVERSED_RANGE') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `The left endpoint '${parsedTemp.leftRaw}' starts on or after the exclusive end contributed by '${parsedTemp.rightRaw}'.`,
							hint: parsedTemp.hint,
							span: rhsSpan,
						});
					} else {
						diagnostics.push({
							code: 'ERROR_TYPE_MISMATCH',
							severity: 'error',
							issue: `"${rhs.raw}" is not a valid date/datetime literal for "${subjLabel}".`,
							hint: null,
							span: rhsSpan,
						});
					}
					invalidPredicateNodes.add(node);
				}
				return;
			}
			if (rhs.kind === 'this') {
				if (hostDoc !== undefined) {
					if (hostDoc === null) {
						diagnostics.push({
							code: 'WARN_MISSING_THIS_VALUE',
							severity: 'warning',
							issue: `Host note "@this" is unavailable while evaluating "${rhs.raw}".`,
							hint: null,
							span: rhsSpan,
						});
					} else {
						const resolved = resolveThisReference(hostDoc, rhs.segments);
						if (!resolved.resolved) {
							diagnostics.push({
								code: 'WARN_MISSING_THIS_VALUE',
								severity: 'warning',
								issue: `Host note reference "${rhs.raw}" resolved to no value on "${hostDoc.file.path}".`,
								hint: null,
								span: rhsSpan,
							});
						} else if (
							(operator === '<' ||
								operator === '<=' ||
								operator === '>' ||
								operator === '>=') &&
							resolved.values.every((v) => typeof v === 'boolean')
						) {
							diagnostics.push({
								code: 'WARN_THIS_TYPE_MISMATCH',
								severity: 'warning',
								issue: `Boolean value(s) from "${rhs.raw}" cannot be ordered with "${operator}" for "${subjLabel}".`,
								hint: null,
								span: rhsSpan,
							});
						}
					}
				}
				return;
			}
			return;
		}

		if (rhs.kind === 'this') {
			if (hostDoc !== undefined) {
				if (hostDoc === null) {
					diagnostics.push({
						code: 'WARN_MISSING_THIS_VALUE',
						severity: 'warning',
						issue: `Host note "@this" is unavailable while evaluating "${rhs.raw}".`,
						hint: null,
						span: rhsSpan,
					});
				} else {
					const resolved = resolveThisReference(hostDoc, rhs.segments);
					if (!resolved.resolved) {
						diagnostics.push({
							code: 'WARN_MISSING_THIS_VALUE',
							severity: 'warning',
							issue: `Host note reference "${rhs.raw}" resolved to no value on "${hostDoc.file.path}".`,
							hint: null,
							span: rhsSpan,
						});
					} else {
						const anyCoerced = resolved.values.some(
							(v) =>
								coerceHostScalarForProperty(
									v,
									propType,
									resolvedConfig.timeZone,
									referenceTimeMs,
								).ok,
						);
						if (!anyCoerced) {
							diagnostics.push({
								code: 'WARN_THIS_TYPE_MISMATCH',
								severity: 'warning',
								issue: `Value(s) from "${rhs.raw}" cannot be coerced to ${propType} for "${subjLabel}".`,
								hint: null,
								span: rhsSpan,
							});
						}
					}
				}
			}
			return;
		}

		if (rhs.kind === 'query') {
			return;
		}

		switch (propType) {
			case 'checkbox':
				if (rhs.kind !== 'boolean') {
					diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `"${rhs.raw}" is not a valid checkbox boolean for "${subjLabel}".`,
						hint: 'Use unquoted "true" or "false".',
						span: rhsSpan,
					});
					invalidPredicateNodes.add(node);
				}
				return;

			case 'number':
				if (rhs.kind !== 'number') {
					diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `"${rhs.raw}" is not a valid number for "${subjLabel}".`,
						hint: 'Use an unquoted numeric literal (e.g. 42 or 3.5).',
						span: rhsSpan,
					});
					invalidPredicateNodes.add(node);
				}
				return;

			case 'date':
			case 'datetime': {
				const isFourDigitYear = rhs.kind === 'number' && /^\d{4}$/.test(rhs.raw);
				if (rhs.kind !== 'temporal' && !isFourDigitYear) {
					const looksTemporal =
						rhs.kind === 'string' &&
						parseTemporalExpr(rhs.value, {
							allowYearOnly: true,
							allowRelative: true,
							timeZone: resolvedConfig.timeZone,
							referenceTimeMs,
						}).ok;
					diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `"${rhs.raw}" is not a valid ${propType} literal for "${subjLabel}".`,
						hint: looksTemporal
							? `Remove quotes around temporal literal (${rhs.value}).`
							: 'Use an unquoted ISO date/datetime or relative anchor such as 2026-03-15 or @today.',
						span: rhsSpan,
					});
					invalidPredicateNodes.add(node);
					return;
				}
				const parsedTemp = parseTemporalExpr(rhs.raw, {
					allowYearOnly: true,
					allowRelative: true,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				});
				if (!parsedTemp.ok) {
					if (parsedTemp.reason === 'REVERSED_RANGE') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `The left endpoint '${parsedTemp.leftRaw}' starts on or after the exclusive end contributed by '${parsedTemp.rightRaw}'.`,
							hint: parsedTemp.hint,
							span: rhsSpan,
						});
					} else {
						diagnostics.push({
							code: 'ERROR_TYPE_MISMATCH',
							severity: 'error',
							issue: `"${rhs.raw}" is not a valid ${propType} literal for "${subjLabel}".`,
							hint: null,
							span: rhsSpan,
						});
					}
					invalidPredicateNodes.add(node);
				}
				return;
			}

			case 'text':
			case 'multitext':
				if (rhs.kind !== 'string') {
					diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `Unquoted ${rhs.kind} "${rhs.raw}" cannot be compared against text field "${subjLabel}".`,
						hint: `Wrap "${rhs.raw}" in quotes (e.g. "${rhs.raw}").`,
						span: rhsSpan,
					});
					invalidPredicateNodes.add(node);
				}
				return;
		}
	}

	function visit(node: SearchAST, collectionCtx: ObjectCollectionName | null): void {
		switch (node.type) {
			case 'MATCH_ALL':
			case 'TAG_FILTER':
			case 'SEARCH_PROSE':
				return;
			case 'NOT':
				visit(node.child, collectionCtx);
				return;
			case 'LOGICAL':
				for (const c of node.children) visit(c, collectionCtx);
				return;
			case 'COLLECTION_BLOCK':
				visit(node.filter, node.collection);
				return;
			case 'PREDICATE':
				validatePredicateNode(node, collectionCtx);
				return;
			case 'SCOPE_GRAPH_FILTER':
			case 'PROPERTY_GRAPH_FILTER': {
				if (node.type === 'PROPERTY_GRAPH_FILTER') {
					if (node.selector.kind === 'key') {
						if (
							FORBIDDEN_KEYS.has(node.selector.key) ||
							FORBIDDEN_KEYS.has(node.selector.rawKey)
						) {
							diagnostics.push({
								code: 'SYNTAX_ERROR',
								severity: 'error',
								issue: `Property key "${node.selector.rawKey}" is reserved.`,
								hint: null,
								span: node.span ?? null,
							});
						}
					} else {
						const compiled = compileClassifierSelector(node.selector.rawClassifier);
						if (!compiled.ok) {
							diagnostics.push({
								code: 'SYNTAX_ERROR',
								severity: 'error',
								issue: compiled.message,
								hint: null,
								span: node.span ?? null,
							});
						}
					}
				}

				if (node.target.kind === 'query_ref') {
					checkQueryRefName(node.target.queryName, node.target.span ?? node.span ?? null);
				} else if (node.target.kind === 'this_ref') {
					if (hostDoc === null) {
						diagnostics.push({
							code: 'WARN_MISSING_THIS_VALUE',
							severity: 'warning',
							issue: 'Host note "@this" is unavailable for graph traversal.',
							hint: null,
							span: node.target.span ?? node.span ?? null,
						});
					}
				} else {
					visit(node.target.ast, null);
				}
				return;
			}
		}
	}

	visit(ast, null);
	return { ast, diagnostics, invalidPredicateNodes };
}
