import { compileClassifierSelector } from '../scanner/classifier-selector';
import {
	FILE_SCALAR_FIELD_TYPES,
	OBJECT_COLLECTION_SCHEMAS,
	PROSE_FIELD_TYPES,
	type ObjectCollectionName,
} from './collection-schema';
import { suggestQueryNameHint } from './graph-dag';
import { coerceHostScalarForProperty, resolveThisReference } from './host-reference';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { FORBIDDEN_KEYS, resolveQueryPropertyType } from './property-coercion';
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
	| 'null'
	| 'checkbox'
	| 'number'
	| 'temporal'
	| 'duration'
	| 'text'
	| 'regex'
	| 'array'
	| 'open'
	| 'error';

export interface InferredExprInfo {
	readonly domain: ScalarStaticDomain;
	readonly propType: ObsidianPropertyType | null;
	readonly isFourDigitYear: boolean;
	readonly isEmptyString: boolean;
	readonly canBeDuration: boolean;
	readonly isInterval?: boolean;
	readonly isArrayLiteral?: boolean;
	readonly isHeterogeneousArray?: boolean;
	readonly arrayElementDomain?: ScalarStaticDomain | null;
	readonly isClosedWorldNonNullable?: boolean;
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
		case 'prose_field':
		case 'collection_field':
			return subject.rawPath;
		case 'string_collection':
		case 'object_collection':
			return subject.collection;
		case 'item_field':
			return subject.field;
	}
}

export function propTypeToDomain(
	t: ObsidianPropertyType,
): 'text' | 'number' | 'checkbox' | 'temporal' {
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

export function checkHostCoercionWarning(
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
		case 'prose_field': {
			const propType = PROSE_FIELD_TYPES[subj.field];
			return { domain: propTypeToDomain(propType), propType };
		}
		case 'string_collection':
			return { domain: 'text', propType: 'multitext' };
		case 'object_collection':
			return { domain: 'open', propType: null };
		case 'collection_field': {
			const meta = OBJECT_COLLECTION_SCHEMAS[subj.collection][subj.field];
			if (!meta) return { domain: 'error', propType: null };
			if (meta.exprDomain === 'duration') return { domain: 'duration', propType: null };
			if (meta.exprDomain === 'effort') return { domain: 'open', propType: null };
			return { domain: propTypeToDomain(meta.propertyType), propType: meta.propertyType };
		}
		case 'item_field': {
			if (env.collectionCtx === null) return { domain: 'error', propType: null };
			const meta = OBJECT_COLLECTION_SCHEMAS[env.collectionCtx][subj.field];
			if (!meta) return { domain: 'error', propType: null };
			if (meta.exprDomain === 'duration') return { domain: 'duration', propType: null };
			if (meta.exprDomain === 'effort') return { domain: 'open', propType: null };
			return { domain: propTypeToDomain(meta.propertyType), propType: meta.propertyType };
		}
	}
}
