import { compileClassifierSelector } from '../scanner/classifier-selector';
import {
	FILE_SCALAR_FIELD_TYPES,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import { selectorHasUnassignedKey } from './query-coercion-diagnostics';
import type { CompiledSubjectPlan } from './scalar-expr-plan-types';
import type { ObsidianPropertyType, QuerySubjectAST, ResolvedEngineConfig } from './types';

export function compileSubjectPlan(
	subj: QuerySubjectAST,
	peerPropTypeHint: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	collectionCtx: ObjectCollectionName | null,
): { readonly subject: CompiledSubjectPlan; readonly closedWorld: boolean } {
	switch (subj.kind) {
		case 'property': {
			const unassigned = !isExplicitlyTypedQueryProperty(
				subj.key,
				resolvedConfig.propertyTypes,
			);
			const propType = unassigned
				? 'text'
				: resolveQueryPropertyType(subj.key, resolvedConfig.propertyTypes);
			return {
				subject: { kind: 'property', key: subj.key, propType, unassigned },
				closedWorld: false,
			};
		}
		case 'classifier': {
			const sel = compileClassifierSelector(subj.rawClassifier);
			if (!sel.ok) {
				throw new Error(`Invalid classifier "${subj.rawClassifier}" in plan.`);
			}
			const unassigned = selectorHasUnassignedKey(sel.selector, resolvedConfig.propertyTypes);
			const explicitKeys = sel.selector.literalKeys.filter((lk) =>
				isExplicitlyTypedQueryProperty(lk.lowerKey, resolvedConfig.propertyTypes),
			);
			let propType: ObsidianPropertyType = peerPropTypeHint ?? 'text';
			if (explicitKeys.length > 0) {
				propType = resolveQueryPropertyType(
					explicitKeys[0]!.lowerKey,
					resolvedConfig.propertyTypes,
				);
				for (let i = 1; i < explicitKeys.length; i++) {
					const t = resolveQueryPropertyType(
						explicitKeys[i]!.lowerKey,
						resolvedConfig.propertyTypes,
					);
					if (propType === 'date' && t === 'datetime') propType = 'datetime';
					else if (propType === 'text' && t === 'multitext') propType = 'multitext';
				}
			}
			return {
				subject: {
					kind: 'classifier',
					selector: sel.selector,
					propType,
					wildcardKey: sel.selector.hasWildcardKey,
					unassigned,
				},
				closedWorld: false,
			};
		}
		case 'file_field':
			return {
				subject: {
					kind: 'file_field',
					field: subj.field,
					propType: FILE_SCALAR_FIELD_TYPES[subj.field],
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
				},
				closedWorld: true,
			};
		case 'prose_field':
			return {
				subject: {
					kind: 'prose_field',
					field: subj.field,
				},
				closedWorld: true,
			};
		case 'string_collection':
			return {
				subject: { kind: 'string_collection', collection: subj.collection },
				closedWorld: true,
			};
		case 'object_collection':
			return {
				subject: { kind: 'object_collection', collection: subj.collection },
				closedWorld: true,
			};
		case 'collection_field': {
			const meta = OBJECT_COLLECTION_SCHEMAS[subj.collection][subj.field]!;
			return {
				subject: {
					kind: 'collection_field',
					collection: subj.collection,
					field: subj.field,
					propType: meta.propertyType,
					isArray: meta.isArray,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
					...(meta.exprDomain !== undefined ? { exprDomain: meta.exprDomain } : {}),
				},
				closedWorld: true,
			};
		}
		case 'item_field': {
			const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx!][subj.field]!;
			return {
				subject: {
					kind: 'item_field',
					field: subj.field,
					propType: meta.propertyType,
					nullable: meta.nullable,
					isArray: meta.isArray,
					timeZone: resolvedConfig.timeZone,
					referenceTimeMs,
					...(meta.exprDomain !== undefined ? { exprDomain: meta.exprDomain } : {}),
				},
				closedWorld: !meta.nullable,
			};
		}
	}
}
