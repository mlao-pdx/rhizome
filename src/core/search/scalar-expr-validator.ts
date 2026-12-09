import { compileClassifierSelector } from '../scanner/classifier-selector';
import {
	FILE_SCALAR_FIELD_TYPES,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import { classifyEmptyComparisonLowering } from './epistemic-4vl';
import { suggestQueryNameHint } from './graph-dag';
import { coerceHostScalarForProperty, resolveThisReference } from './host-reference';
import { formatScalarExprDisplay } from './linter';
import { validateRegexLiteral } from './literals';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { FORBIDDEN_KEYS, resolveQueryPropertyType } from './property-coercion';
import { parseTemporalExpr } from './temporal';
import type {
	NormalizedDocument,
	ObsidianPropertyType,
	PredicateNode,
	QueryScalarExpr,
	QuerySubjectAST,
	ResolvedEngineConfig,
	SearchDiagnostic,
	SourceSpan,
} from './types';

export type ScalarStaticDomain =
	'null' | 'checkbox' | 'number' | 'temporal' | 'duration' | 'text' | 'regex' | 'open' | 'error';

export interface InferredExprInfo {
	readonly domain: ScalarStaticDomain;
	readonly propType: ObsidianPropertyType | null;
	readonly isFourDigitYear: boolean;
	readonly isEmptyString: boolean;
	readonly canBeDuration: boolean;
	readonly label: string;
	readonly span: SourceSpan | null;
	readonly hostExpr: Extract<QueryScalarExpr, { kind: 'this' }> | null;
}

export interface ScalarValidationEnv {
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly referenceTimeMs: number;
	readonly hostDoc: NormalizedDocument | null | undefined;
	readonly knownQueryNames: ReadonlySet<string> | undefined;
	readonly collectionCtx: ObjectCollectionName | null;
	readonly diagnostics: SearchDiagnostic[];
	readonly invalidPredicateNodes: Set<PredicateNode>;
}

export function formatSubjectLabel(subject: QuerySubjectAST): string {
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
		case 'collection_field':
			return subject.rawPath;
		case 'string_collection':
		case 'object_collection':
			return subject.collection;
		case 'item_field':
			return subject.field;
	}
}

function propTypeToDomain(t: ObsidianPropertyType): 'text' | 'number' | 'checkbox' | 'temporal' {
	if (t === 'text' || t === 'multitext') return 'text';
	if (t === 'date' || t === 'datetime') return 'temporal';
	return t;
}

export function checkKnownQueryRef(
	queryName: string,
	span: SourceSpan | null,
	env: ScalarValidationEnv,
): void {
	if (
		env.knownQueryNames !== undefined &&
		queryName.length > 0 &&
		!env.knownQueryNames.has(queryName)
	) {
		env.diagnostics.push({
			code: 'ERROR_UNKNOWN_QUERY_REF',
			severity: 'error',
			issue: `Unknown query reference "query.${queryName}".`,
			hint: suggestQueryNameHint(queryName, env.knownQueryNames),
			span,
		});
	}
}

export function validateSubjectType(
	subj: QuerySubjectAST,
	node: PredicateNode,
	checkClassifierDomainMix: boolean,
	env: ScalarValidationEnv,
): { readonly domain: ScalarStaticDomain; readonly propType: ObsidianPropertyType | null } {
	const span = subj.span ?? node.span ?? null;
	switch (subj.kind) {
		case 'property': {
			if (FORBIDDEN_KEYS.has(subj.key) || FORBIDDEN_KEYS.has(subj.rawKey)) {
				env.diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Property key "${subj.rawKey}" is reserved and cannot be queried.`,
					hint: null,
					span,
				});
				env.invalidPredicateNodes.add(node);
				return { domain: 'error', propType: null };
			}
			if (!isExplicitlyTypedQueryProperty(subj.key, env.resolvedConfig.propertyTypes)) {
				return { domain: 'open', propType: null };
			}
			const propType = resolveQueryPropertyType(subj.key, env.resolvedConfig.propertyTypes);
			return { domain: propTypeToDomain(propType), propType };
		}
		case 'classifier': {
			const compiled = compileClassifierSelector(subj.rawClassifier);
			if (!compiled.ok) {
				env.diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: compiled.message,
					hint: null,
					span,
				});
				env.invalidPredicateNodes.add(node);
				return { domain: 'error', propType: null };
			}
			if (!checkClassifierDomainMix) {
				return { domain: 'open', propType: null };
			}
			const explicitKeys = compiled.selector.literalKeys.filter((lk) =>
				isExplicitlyTypedQueryProperty(lk.lowerKey, env.resolvedConfig.propertyTypes),
			);
			if (explicitKeys.length === 0) {
				return { domain: 'open', propType: null };
			}
			let chosenType = resolveQueryPropertyType(
				explicitKeys[0]!.lowerKey,
				env.resolvedConfig.propertyTypes,
			);
			const firstDom = propTypeToDomain(chosenType);
			for (let i = 1; i < explicitKeys.length; i++) {
				const nextType = resolveQueryPropertyType(
					explicitKeys[i]!.lowerKey,
					env.resolvedConfig.propertyTypes,
				);
				if (propTypeToDomain(nextType) !== firstDom) {
					env.diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `Classifier selector "${formatSubjectLabel(subj)}" combines properties with incompatible types ("${explicitKeys[0]!.rawKey}": ${chosenType}, "${explicitKeys[i]!.rawKey}": ${nextType}) in a value expression.`,
						hint: 'Split incompatible property types into separate "or" clauses.',
						span,
					});
					env.invalidPredicateNodes.add(node);
					return { domain: 'error', propType: null };
				}
				if (chosenType === 'date' && nextType === 'datetime') chosenType = 'datetime';
				else if (chosenType === 'text' && nextType === 'multitext')
					chosenType = 'multitext';
			}
			return { domain: firstDom, propType: chosenType };
		}
		case 'file_field': {
			const propType = FILE_SCALAR_FIELD_TYPES[subj.field];
			return { domain: propTypeToDomain(propType), propType };
		}
		case 'string_collection':
			return { domain: 'text', propType: 'multitext' };
		case 'object_collection':
			return { domain: 'open', propType: null };
		case 'collection_field': {
			const meta = OBJECT_COLLECTION_SCHEMAS[subj.collection][subj.field];
			return meta
				? { domain: propTypeToDomain(meta.propertyType), propType: meta.propertyType }
				: { domain: 'error', propType: null };
		}
		case 'item_field': {
			if (env.collectionCtx === null) return { domain: 'error', propType: null };
			const meta = OBJECT_COLLECTION_SCHEMAS[env.collectionCtx][subj.field];
			return meta
				? { domain: propTypeToDomain(meta.propertyType), propType: meta.propertyType }
				: { domain: 'error', propType: null };
		}
	}
}

function checkHostCoercionWarning(
	hostExpr: Extract<QueryScalarExpr, { kind: 'this' }>,
	expectedPropType: ObsidianPropertyType,
	peerLabel: string,
	env: ScalarValidationEnv,
): void {
	if (!env.hostDoc) return;
	const resolved = resolveThisReference(env.hostDoc, hostExpr.segments);
	if (!resolved.resolved) return;
	const anyOk = resolved.values.some(
		(v) =>
			coerceHostScalarForProperty(
				v,
				expectedPropType,
				env.resolvedConfig.timeZone,
				env.referenceTimeMs,
			).ok,
	);
	if (!anyOk) {
		env.diagnostics.push({
			code: 'WARN_THIS_TYPE_MISMATCH',
			severity: 'warning',
			issue: `Value(s) from "${hostExpr.raw}" cannot be coerced to ${expectedPropType} for "${peerLabel}".`,
			hint: null,
			span: hostExpr.span ?? null,
		});
	}
}

function inferScalarExprInfo(
	expr: QueryScalarExpr,
	node: PredicateNode,
	checkClassifierDomainMix: boolean,
	env: ScalarValidationEnv,
): InferredExprInfo {
	const span = expr.span ?? node.span ?? null;
	const label = formatScalarExprDisplay(expr);
	const make = (
		domain: ScalarStaticDomain,
		propType: ObsidianPropertyType | null = null,
		extra?: Partial<InferredExprInfo>,
	): InferredExprInfo => ({
		domain,
		propType,
		isFourDigitYear: false,
		isEmptyString: false,
		canBeDuration: domain === 'duration',
		label,
		span,
		hostExpr: null,
		...extra,
	});

	switch (expr.kind) {
		case 'null':
			return make('null');
		case 'boolean':
			return make('checkbox', 'checkbox');
		case 'number':
			return make('number', 'number', { isFourDigitYear: /^\d{4}$/.test(expr.raw) });
		case 'string':
			return make('text', 'text', { isEmptyString: expr.value === '' });
		case 'wikilink':
			return make('text', 'text', { isEmptyString: expr.target === '' });
		case 'duration':
			return make('duration');
		case 'regex':
			return make('regex');
		case 'temporal': {
			const parsed = parseTemporalExpr(expr.raw, {
				allowYearOnly: true,
				allowRelative: true,
				timeZone: env.resolvedConfig.timeZone,
				referenceTimeMs: env.referenceTimeMs,
			});
			if (!parsed.ok) {
				if (parsed.reason === 'REVERSED_RANGE') {
					env.diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `The left endpoint '${parsed.leftRaw}' starts on or after the exclusive end contributed by '${parsed.rightRaw}'.`,
						hint: parsed.hint,
						span,
					});
				} else {
					env.diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `"${expr.raw}" is not a valid date/datetime literal.`,
						hint: null,
						span,
					});
				}
				env.invalidPredicateNodes.add(node);
				return make('error');
			}
			const g = parsed.interval.grain;
			const propType: ObsidianPropertyType =
				g === 'minute' || g === 'second' || g === 'ms' ? 'datetime' : 'date';
			return make('temporal', propType);
		}
		case 'subject': {
			const sub = validateSubjectType(expr.subject, node, checkClassifierDomainMix, env);
			return make(sub.domain, sub.propType);
		}
		case 'this': {
			if (env.hostDoc !== undefined) {
				if (env.hostDoc === null) {
					env.diagnostics.push({
						code: 'WARN_MISSING_THIS_VALUE',
						severity: 'warning',
						issue: `Host note "this" is unavailable while evaluating "${expr.raw}".`,
						hint: null,
						span,
					});
				} else if (!resolveThisReference(env.hostDoc, expr.segments).resolved) {
					env.diagnostics.push({
						code: 'WARN_MISSING_THIS_VALUE',
						severity: 'warning',
						issue: `Host note reference "${expr.raw}" resolved to no value on "${env.hostDoc.file.path}".`,
						hint: null,
						span,
					});
				}
			}
			return make('open', null, { hostExpr: expr });
		}
		case 'query':
			checkKnownQueryRef(expr.queryName, span, env);
			return make('open');
		case 'binary': {
			const L = inferScalarExprInfo(expr.lhs, node, true, env);
			const R = inferScalarExprInfo(expr.rhs, node, true, env);
			if (L.domain === 'error' || R.domain === 'error') return make('error');
			const op = expr.operator;

			if (op === '%') {
				const lOk = L.domain === 'number' || (L.domain === 'open' && !L.canBeDuration);
				const rOk = R.domain === 'number' || (R.domain === 'open' && !R.canBeDuration);
				if (L.domain === 'duration' || R.domain === 'duration' || !lOk || !rOk) {
					const bad = L.domain === 'duration' || !lOk ? L : R;
					env.diagnostics.push({
						code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
						severity: 'error',
						issue: `Arithmetic operator "%" requires numeric operands (cannot apply to "${bad.label}").`,
						hint: null,
						span: bad.span ?? span,
					});
					env.invalidPredicateNodes.add(node);
					return make('error');
				}
				if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'number', label, env);
				if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'number', label, env);
				return make('number', 'number');
			}

			if (op === '*' || op === '/') {
				for (const side of [L, R]) {
					if (
						side.domain === 'null' ||
						side.domain === 'checkbox' ||
						side.domain === 'temporal' ||
						side.domain === 'text' ||
						side.domain === 'regex'
					) {
						env.diagnostics.push({
							code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
							severity: 'error',
							issue: `Arithmetic operator "${op}" cannot be applied to ${side.domain} operand "${side.label}".`,
							hint: null,
							span: side.span ?? span,
						});
						env.invalidPredicateNodes.add(node);
						return make('error');
					}
				}

				if (op === '*') {
					if (L.domain === 'duration' && R.domain === 'duration') {
						env.diagnostics.push({
							code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
							severity: 'error',
							issue: `Cannot multiply two duration expressions ("${L.label} * ${R.label}").`,
							hint: `Divide two durations ("${L.label} / ${R.label}") to cancel units into a number, or scale a duration by a number.`,
							span,
						});
						env.invalidPredicateNodes.add(node);
						return make('error');
					}
					if (L.domain === 'duration' || R.domain === 'duration') {
						const numPeer = L.domain === 'duration' ? R : L;
						if (numPeer.hostExpr) {
							checkHostCoercionWarning(numPeer.hostExpr, 'number', label, env);
						}
						return make('duration', null, { canBeDuration: true });
					}
					if (L.canBeDuration || R.canBeDuration) {
						return make('open', null, { canBeDuration: true });
					}
					if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'number', label, env);
					if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'number', label, env);
					return make('number', 'number');
				}

				// op === '/'
				if (R.domain === 'duration') {
					if (L.domain === 'number') {
						env.diagnostics.push({
							code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
							severity: 'error',
							issue: `Cannot divide numeric expression "${L.label}" by duration "${R.label}".`,
							hint: null,
							span,
						});
						env.invalidPredicateNodes.add(node);
						return make('error');
					}
					return make('number', 'number');
				}
				if (L.domain === 'duration') {
					if (R.domain === 'number') {
						return make('duration', null, { canBeDuration: true });
					}
					if (R.hostExpr) {
						checkHostCoercionWarning(R.hostExpr, 'number', label, env);
					}
					return make('open', null, { canBeDuration: true });
				}
				if (L.canBeDuration || R.canBeDuration) {
					return make('open', null, { canBeDuration: true });
				}
				if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'number', label, env);
				if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'number', label, env);
				return make('number', 'number');
			}

			for (const side of [L, R]) {
				if (
					side.domain === 'null' ||
					side.domain === 'checkbox' ||
					side.domain === 'text' ||
					side.domain === 'regex'
				) {
					env.diagnostics.push({
						code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
						severity: 'error',
						issue: `Operator "${op}" cannot be applied to ${side.domain} operand "${side.label}".`,
						hint:
							op === '+' && side.domain === 'text'
								? 'String concatenation is not supported in queries; use template filters ("append") when rendering.'
								: null,
						span: side.span ?? span,
					});
					env.invalidPredicateNodes.add(node);
					return make('error');
				}
			}

			if (
				op === '+' &&
				((L.domain === 'temporal' &&
					(R.domain === 'temporal' ||
						(R.domain === 'open' && !R.canBeDuration) ||
						R.isFourDigitYear)) ||
					(R.domain === 'temporal' &&
						((L.domain === 'open' && !L.canBeDuration) || L.isFourDigitYear)))
			) {
				env.diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Cannot add two temporal expressions ("${L.label} + ${R.label}").`,
					hint: 'Add a duration literal such as "+ 7d" or "+ 3w" to shift a date/datetime.',
					span,
				});
				env.invalidPredicateNodes.add(node);
				return make('error');
			}

			if (
				(L.domain === 'duration' && R.domain === 'duration') ||
				(L.domain === 'duration' && R.canBeDuration) ||
				(R.domain === 'duration' && L.canBeDuration)
			) {
				return make('duration', null, { canBeDuration: true });
			}

			if (
				(L.domain === 'temporal' || L.domain === 'open' || L.isFourDigitYear) &&
				R.domain === 'duration'
			) {
				if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'datetime', label, env);
				return make('temporal', L.propType ?? 'date');
			}
			if (
				op === '+' &&
				L.domain === 'duration' &&
				(R.domain === 'temporal' || R.domain === 'open' || R.isFourDigitYear)
			) {
				if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'datetime', label, env);
				return make('temporal', R.propType ?? 'date');
			}

			if (op === '-' && L.domain === 'duration') {
				env.diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Cannot subtract "${R.label}" from duration "${L.label}".`,
					hint:
						R.domain === 'temporal' || R.domain === 'open' || R.isFourDigitYear
							? `Put the date/datetime expression on the left (e.g. "${R.label} - ${L.label}").`
							: null,
					span,
				});
				env.invalidPredicateNodes.add(node);
				return make('error');
			}

			if (
				L.domain === 'temporal' &&
				R.domain === 'open' &&
				R.canBeDuration &&
				(op === '+' || op === '-')
			) {
				return make('temporal', L.propType ?? 'date');
			}
			if (op === '+' && L.domain === 'open' && L.canBeDuration && R.domain === 'temporal') {
				return make('temporal', R.propType ?? 'date');
			}

			if (
				op === '-' &&
				((L.domain === 'temporal' &&
					(R.domain === 'temporal' ||
						(R.domain === 'open' && !R.canBeDuration) ||
						R.isFourDigitYear)) ||
					(R.domain === 'temporal' &&
						((L.domain === 'open' && !L.canBeDuration) || L.isFourDigitYear)))
			) {
				if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'datetime', label, env);
				if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'datetime', label, env);
				return make('duration', null, { canBeDuration: true });
			}

			if (L.domain === 'temporal' || R.domain === 'temporal') {
				const numSide = L.domain === 'temporal' ? R : L;
				env.diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Cannot shift temporal expression by unitless number "${numSide.label}".`,
					hint: `Specify a duration unit (e.g. "${numSide.label}d", "${numSide.label}w", or "${numSide.label}h").`,
					span: numSide.span ?? span,
				});
				env.invalidPredicateNodes.add(node);
				return make('error');
			}
			if (L.domain === 'duration' || R.domain === 'duration') {
				const durSide = L.domain === 'duration' ? L : R;
				env.diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: `Cannot combine numeric expression with duration "${durSide.label}".`,
					hint: null,
					span: durSide.span ?? span,
				});
				env.invalidPredicateNodes.add(node);
				return make('error');
			}

			if (
				op === '-' &&
				((L.domain === 'open' && (R.domain === 'open' || R.isFourDigitYear)) ||
					(R.domain === 'open' && L.isFourDigitYear))
			) {
				return make('open', null, { canBeDuration: true });
			}
			if (L.canBeDuration || R.canBeDuration) {
				return make('open', null, { canBeDuration: true });
			}

			if (L.hostExpr) checkHostCoercionWarning(L.hostExpr, 'number', label, env);
			if (R.hostExpr) checkHostCoercionWarning(R.hostExpr, 'number', label, env);
			return make('number', 'number');
		}
	}
}

export function validateComparePredicateNode(node: PredicateNode, env: ScalarValidationEnv): void {
	if (node.predicate.kind !== 'compare') return;
	const { lhs, operator, rhs } = node.predicate;
	const checkClassifierMix = lhs.kind !== 'null' && rhs.kind !== 'null';
	const L = inferScalarExprInfo(lhs, node, checkClassifierMix, env);
	const R = inferScalarExprInfo(rhs, node, checkClassifierMix, env);
	if (L.domain === 'error' || R.domain === 'error') return;

	if (operator === 'matches') {
		if (rhs.kind !== 'regex') {
			env.diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Operator "matches" requires a regular expression "/pattern/flags" (got "${R.label}").`,
				hint: 'Use "matches /pattern/i" or use "contains" / "==" for plain strings.',
				span: R.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
			return;
		}
		if (validateRegexLiteral(rhs.pattern, rhs.flags) === null) {
			env.diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Invalid regular expression "${rhs.raw}".`,
				hint: 'Supported flags are i, m, s, u (without duplicates).',
				span: R.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
			return;
		}
		if (L.domain !== 'text' && L.domain !== 'open') {
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Operator "matches" cannot be applied to ${L.propType ?? L.domain} expression "${L.label}".`,
				hint: null,
				span: node.span ?? L.span,
			});
			env.invalidPredicateNodes.add(node);
		}
		return;
	}

	if (L.domain === 'regex' || R.domain === 'regex') {
		const rx = L.domain === 'regex' ? L : R;
		const other = L.domain === 'regex' ? R : L;
		env.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Regular expression "${rx.label}" cannot be used with "${operator}".`,
			hint: `Use "${other.label} matches ${rx.label}" instead.`,
			span: rx.span ?? node.span ?? null,
		});
		env.invalidPredicateNodes.add(node);
		return;
	}

	if (operator === 'contains') {
		if (L.domain !== 'text' && L.domain !== 'open') {
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Operator "contains" is not valid for ${L.propType ?? L.domain} expression "${L.label}".`,
				hint: 'Use "==" for existential equality.',
				span: node.span ?? L.span,
			});
			env.invalidPredicateNodes.add(node);
			return;
		}
		if (R.domain === 'duration') {
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Duration "${R.label}" cannot be used with "contains" on "${L.label}".`,
				hint: `Wrap "${R.label}" in quotes to search for literal text.`,
				span: R.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
			return;
		}
		if (R.domain !== 'text' && R.domain !== 'open') {
			env.diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Unquoted ${R.domain} "${R.label}" cannot be used with "contains" on "${L.label}".`,
				hint: `Wrap "${R.label}" in quotes or use "==" for equality.`,
				span: R.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
		}
		return;
	}

	const isOrdering =
		operator === '<' || operator === '<=' || operator === '>' || operator === '>=';
	if (L.domain === 'null' || R.domain === 'null') {
		if (isOrdering) {
			const nullSide = L.domain === 'null' ? L : R;
			const other = L.domain === 'null' ? R : L;
			env.diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `"null" cannot be used with "${operator}".`,
				hint: `Use "${other.label} is null" or "${other.label} is not null".`,
				span: nullSide.span ?? node.span ?? null,
			});
			env.invalidPredicateNodes.add(node);
		}
		return;
	}

	if (L.domain === 'duration' || R.domain === 'duration') {
		if (
			(L.domain === 'duration' && R.domain === 'duration') ||
			L.domain === 'open' ||
			R.domain === 'open'
		) {
			return;
		}
		const dur = L.domain === 'duration' ? L : R;
		const peer = L.domain === 'duration' ? R : L;
		env.diagnostics.push({
			code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
			severity: 'error',
			issue: `Duration "${dur.label}" cannot be compared against ${peer.propType ?? peer.domain} expression "${peer.label}" with "${operator}".`,
			hint:
				peer.domain === 'temporal'
					? `Shift a date/datetime expression instead (e.g. "${peer.label} + ${dur.label}") or compare against a date subtraction ("a - b ${operator} ${dur.label}").`
					: `Compare duration "${dur.label}" against another duration or date subtraction ("a - b ${operator} ${dur.label}").`,
			span: dur.span ?? node.span ?? null,
		});
		env.invalidPredicateNodes.add(node);
		return;
	}

	if (isOrdering && (L.domain === 'checkbox' || R.domain === 'checkbox')) {
		const cb = L.domain === 'checkbox' ? L : R;
		const other = L.domain === 'checkbox' ? R : L;
		env.diagnostics.push({
			code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
			severity: 'error',
			issue: `Ordering operator "${operator}" is not valid for checkbox/boolean "${cb.label}".`,
			hint: `Use "${other.label} == true", "${other.label} == false", or bare "${other.label}".`,
			span: node.span ?? cb.span,
		});
		env.invalidPredicateNodes.add(node);
		return;
	}

	if (operator === '==' || operator === '!=') {
		for (const [emptyCandidate, rawExpr, typedPeer] of [
			[R, rhs, L] as const,
			[L, lhs, R] as const,
		]) {
			if (
				emptyCandidate.isEmptyString &&
				rawExpr.kind === 'string' &&
				typedPeer.propType !== null
			) {
				const low = classifyEmptyComparisonLowering(operator, rawExpr, typedPeer.propType);
				if (low.kind === 'type_mismatch') {
					env.diagnostics.push({
						code: 'ERROR_TYPE_MISMATCH',
						severity: 'error',
						issue: `Empty string "" is not a valid ${typedPeer.propType} for "${typedPeer.label}".`,
						hint: `Use "${typedPeer.label} ${operator === '==' ? 'is null' : 'is not null'}" to test for empty or missing values.`,
						span: emptyCandidate.span ?? node.span ?? null,
					});
					env.invalidPredicateNodes.add(node);
					return;
				}
			}
		}
	}

	if (L.domain === 'open' || R.domain === 'open') {
		const hostSide = L.hostExpr ? L : R.hostExpr ? R : null;
		const peerSide = hostSide === L ? R : L;
		if (hostSide?.hostExpr && env.hostDoc) {
			if (peerSide.propType !== null) {
				checkHostCoercionWarning(hostSide.hostExpr, peerSide.propType, peerSide.label, env);
			} else if (isOrdering) {
				const resolved = resolveThisReference(env.hostDoc, hostSide.hostExpr.segments);
				if (resolved.resolved && resolved.values.every((v) => typeof v === 'boolean')) {
					env.diagnostics.push({
						code: 'WARN_THIS_TYPE_MISMATCH',
						severity: 'warning',
						issue: `Boolean value(s) from "${hostSide.hostExpr.raw}" cannot be ordered with "${operator}" for "${peerSide.label}".`,
						hint: null,
						span: hostSide.span ?? node.span ?? null,
					});
				}
			}
		}
		return;
	}

	if (L.domain === R.domain) return;
	if (
		(L.domain === 'temporal' && R.isFourDigitYear) ||
		(R.domain === 'temporal' && L.isFourDigitYear)
	) {
		return;
	}

	const primaryIsSubject = lhs.kind === 'subject' && rhs.kind !== 'subject';
	const targetSide = primaryIsSubject
		? L
		: rhs.kind === 'subject' && lhs.kind !== 'subject'
			? R
			: L;
	const valueSide = targetSide === L ? R : L;
	const valueRawExpr = targetSide === L ? rhs : lhs;

	if (targetSide.domain === 'temporal') {
		const looksTemporal =
			valueRawExpr.kind === 'string' &&
			parseTemporalExpr(valueRawExpr.value, {
				allowYearOnly: true,
				allowRelative: true,
				timeZone: env.resolvedConfig.timeZone,
				referenceTimeMs: env.referenceTimeMs,
			}).ok;
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `"${valueSide.label}" is not a valid ${targetSide.propType ?? 'date'} expression for "${targetSide.label}".`,
			hint:
				looksTemporal && valueRawExpr.kind === 'string'
					? `Remove quotes around temporal literal (${valueRawExpr.value}).`
					: 'Use an unquoted ISO date/datetime or relative anchor such as 2026-03-15 or @today.',
			span: valueSide.span ?? node.span ?? null,
		});
	} else if (targetSide.domain === 'text') {
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `Unquoted ${valueSide.domain} "${valueSide.label}" cannot be compared against text expression "${targetSide.label}".`,
			hint: `Wrap "${valueSide.label}" in quotes (e.g. "${valueSide.label}").`,
			span: valueSide.span ?? node.span ?? null,
		});
	} else if (targetSide.domain === 'checkbox') {
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `"${valueSide.label}" is not a valid checkbox boolean for "${targetSide.label}".`,
			hint: 'Use unquoted "true" or "false".',
			span: valueSide.span ?? node.span ?? null,
		});
	} else {
		env.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `"${valueSide.label}" is not a valid number for "${targetSide.label}".`,
			hint: 'Use an unquoted numeric literal or arithmetic expression (e.g. 42 or 3.5).',
			span: valueSide.span ?? node.span ?? null,
		});
	}
	env.invalidPredicateNodes.add(node);
}
