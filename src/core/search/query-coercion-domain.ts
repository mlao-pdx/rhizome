import {
	compileClassifierSelector,
	type CompiledClassifierSelector,
} from '../scanner/classifier-selector';
import { FILE_SCALAR_FIELD_TYPES, OBJECT_COLLECTION_SCHEMAS } from './collection-schema';
import { coerceHostScalarForUnassignedProperty, resolveThisReference } from './host-reference';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import { hostTargetToRuntimeOperand, type RuntimeCoercibleOperand } from './target-coercion';
import type {
	NormalizedDocument,
	ObsidianPropertyType,
	PropertyTypeRegistry,
	QueryScalarExpr,
	ResolvedEngineConfig,
} from './types';

export type DiagDomain = 'number' | 'temporal' | 'duration' | 'checkbox' | 'text' | null;

export function selectorHasUnassignedKey(
	selector: CompiledClassifierSelector,
	propertyTypes: Readonly<PropertyTypeRegistry>,
): boolean {
	if (selector.hasWildcardKey) return true;
	return selector.literalKeys.some(
		(lk) => !isExplicitlyTypedQueryProperty(lk.lowerKey, propertyTypes),
	);
}

export function diagExprCanProduceDuration(expr: QueryScalarExpr): boolean {
	if (expr.kind === 'duration' || expr.kind === 'import') return true;
	if (expr.kind !== 'binary') return false;
	if (expr.operator === '%') return false;
	if (expr.operator === '-') return true;
	if (expr.operator === '/') return diagExprCanProduceDuration(expr.lhs);
	return diagExprCanProduceDuration(expr.lhs) || diagExprCanProduceDuration(expr.rhs);
}

export function classifyDiagExprDomain(
	expr: QueryScalarExpr,
	resolvedConfig: ResolvedEngineConfig,
	hostDoc?: NormalizedDocument | null,
): DiagDomain {
	switch (expr.kind) {
		case 'boolean':
			return 'checkbox';
		case 'number':
			return 'number';
		case 'string':
		case 'wikilink':
			return 'text';
		case 'temporal':
			return 'temporal';
		case 'duration':
			return 'duration';
		case 'range': {
			const L = classifyDiagExprDomain(expr.lhs, resolvedConfig, hostDoc);
			const R = classifyDiagExprDomain(expr.rhs, resolvedConfig, hostDoc);
			if (L === 'temporal' || R === 'temporal') return 'temporal';
			if (L === 'number' && R === 'number') return 'number';
			return null;
		}
		case 'array': {
			if (expr.elements.length === 0) return null;
			const doms = new Set<DiagDomain>();
			for (const el of expr.elements) {
				const d = classifyDiagExprDomain(el, resolvedConfig, hostDoc);
				if (d === null) return null;
				doms.add(d);
			}
			return doms.size === 1 ? [...doms][0]! : null;
		}
		case 'this': {
			if (!hostDoc) return null;
			if (
				expr.segments.length === 2 &&
				expr.segments[0]!.toLowerCase() === 'file' &&
				expr.segments[1]!.toLowerCase() === 'nnorder'
			) {
				return 'number';
			}
			const res = resolveThisReference(hostDoc, expr.segments);
			if (!res.resolved || res.values.length === 0) return null;
			const kinds = new Set(
				res.values.map(
					(v) =>
						hostTargetToRuntimeOperand(
							coerceHostScalarForUnassignedProperty(v, resolvedConfig.timeZone),
						).kind,
				),
			);
			if (kinds.size !== 1) return null;
			const only = [...kinds][0]!;
			return only === 'temporal'
				? 'temporal'
				: only === 'number'
					? 'number'
					: only === 'checkbox'
						? 'checkbox'
						: 'text';
		}
		case 'subject': {
			const s = expr.subject;
			let pt: ObsidianPropertyType | null = null;
			if (s.kind === 'property') {
				pt = isExplicitlyTypedQueryProperty(s.key, resolvedConfig.propertyTypes)
					? resolveQueryPropertyType(s.key, resolvedConfig.propertyTypes)
					: null;
			} else if (s.kind === 'classifier') {
				const sel = compileClassifierSelector(s.rawClassifier);
				if (
					sel.ok &&
					!selectorHasUnassignedKey(sel.selector, resolvedConfig.propertyTypes) &&
					sel.selector.literalKeys.length > 0
				) {
					pt = resolveQueryPropertyType(
						sel.selector.literalKeys[0]!.lowerKey,
						resolvedConfig.propertyTypes,
					);
				}
			} else if (s.kind === 'file_field') pt = FILE_SCALAR_FIELD_TYPES[s.field];
			else if (s.kind === 'prose_field') pt = 'number';
			else if (s.kind === 'string_collection') pt = 'multitext';
			else if (s.kind === 'collection_field')
				pt = OBJECT_COLLECTION_SCHEMAS[s.collection][s.field]?.propertyType ?? null;
			if (pt === null) return null;
			if (pt === 'date' || pt === 'datetime') return 'temporal';
			if (pt === 'text' || pt === 'multitext') return 'text';
			return pt;
		}
		case 'binary': {
			const op = expr.operator;
			if (op === '%') return 'number';
			const L = classifyDiagExprDomain(expr.lhs, resolvedConfig, hostDoc);
			const R = classifyDiagExprDomain(expr.rhs, resolvedConfig, hostDoc);
			const lCanDur = diagExprCanProduceDuration(expr.lhs);
			const rCanDur = diagExprCanProduceDuration(expr.rhs);
			if (op === '*') {
				if (L === 'duration' || R === 'duration') return 'duration';
				return !lCanDur && !rCanDur ? 'number' : null;
			}
			if (op === '/') {
				if (R === 'duration') return 'number';
				if (L === 'duration' && R === 'number') return 'duration';
				return !lCanDur && !rCanDur ? 'number' : null;
			}
			if (op === '+') {
				if (L === 'duration' && R === 'duration') return 'duration';
				if (L === 'duration' || R === 'duration') return 'temporal';
				return !lCanDur && !rCanDur ? 'number' : null;
			}
			if (L === 'duration' && R === 'duration') return 'duration';
			if (R === 'duration') return 'temporal';
			if (
				(L === 'temporal' && !rCanDur) ||
				(R === 'temporal' && !lCanDur && L !== 'duration')
			) {
				return 'duration';
			}
			return L === 'number' && R === 'number' ? 'number' : null;
		}
		default:
			return null;
	}
}

export function expectedTypeForOperand(operand: RuntimeCoercibleOperand): ObsidianPropertyType {
	if (operand.kind === 'number') return 'number';
	if (operand.kind === 'checkbox') return 'checkbox';
	if (operand.kind === 'text') return 'text';
	if (operand.kind === 'temporal') {
		const g = operand.interval.grain;
		return g === 'minute' || g === 'second' || g === 'ms' ? 'datetime' : 'date';
	}
	const dom = operand.spec?.domain;
	return dom === 'boolean'
		? 'checkbox'
		: dom === 'date'
			? 'date'
			: dom === 'datetime'
				? 'datetime'
				: 'number';
}

export function flipBaseOp(op: '==' | '<' | '<=' | '>' | '>='): '==' | '<' | '<=' | '>' | '>=' {
	if (op === '<') return '>';
	if (op === '<=') return '>=';
	if (op === '>') return '<';
	if (op === '>=') return '<=';
	return '==';
}
