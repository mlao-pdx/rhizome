import { compileClassifierSelector } from '../scanner/classifier-selector';
import {
	FILE_SCALAR_FIELD_TYPES,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import { selectorHasUnassignedKey } from './query-coercion-diagnostics';
import type { StaticExprDomainHint } from './scalar-expr-plan-types';
import type {
	ObsidianPropertyType,
	QueryArithmeticOperator,
	QueryScalarExpr,
	ResolvedEngineConfig,
} from './types';

export function exprCanProduceDuration(expr: QueryScalarExpr): boolean {
	if (expr.kind === 'duration' || expr.kind === 'import') return true;
	if (expr.kind === 'subject') {
		const s = expr.subject;
		if (s.kind === 'collection_field') {
			const ed = OBJECT_COLLECTION_SCHEMAS[s.collection][s.field]?.exprDomain;
			return ed === 'duration' || ed === 'effort';
		}
		if (s.kind === 'item_field') {
			return s.field === 'duration' || s.field === 'effort';
		}
		return false;
	}
	if (expr.kind === 'uncertain') {
		return !expr.isPercentEvent && exprCanProduceDuration(expr.lowExpr);
	}
	if (expr.kind !== 'binary') return false;
	if (expr.operator === '%') return false;
	if (expr.operator === '-') return true;
	if (expr.operator === '/') return exprCanProduceDuration(expr.lhs);
	return exprCanProduceDuration(expr.lhs) || exprCanProduceDuration(expr.rhs);
}

export function classifyStaticScalarExprDomain(
	expr: QueryScalarExpr,
	resolvedConfig: ResolvedEngineConfig,
	collectionCtx: ObjectCollectionName | null,
): StaticExprDomainHint {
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
		case 'uncertain': {
			if (expr.isPercentEvent) return 'checkbox';
			const l = classifyStaticScalarExprDomain(expr.lowExpr, resolvedConfig, collectionCtx);
			const h = classifyStaticScalarExprDomain(expr.highExpr, resolvedConfig, collectionCtx);
			if (l === 'temporal' || h === 'temporal') return 'temporal';
			if (l === 'duration' || h === 'duration') return 'duration';
			if (l === 'number' && h === 'number') return 'number';
			return null;
		}
		case 'range': {
			const L = classifyStaticScalarExprDomain(expr.lhs, resolvedConfig, collectionCtx);
			const R = classifyStaticScalarExprDomain(expr.rhs, resolvedConfig, collectionCtx);
			if (L === 'temporal' || R === 'temporal') return 'temporal';
			if (L === 'number' && R === 'number') return 'number';
			return null;
		}
		case 'array': {
			const doms = new Set<StaticExprDomainHint>();
			for (const el of expr.elements) {
				const d = classifyStaticScalarExprDomain(el, resolvedConfig, collectionCtx);
				if (d === null) return null;
				doms.add(d);
			}
			return doms.size === 1 ? [...doms][0]! : null;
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
				if (sel.ok) {
					const explicit = sel.selector.literalKeys.filter((lk) =>
						isExplicitlyTypedQueryProperty(lk.lowerKey, resolvedConfig.propertyTypes),
					);
					if (
						explicit.length > 0 &&
						!selectorHasUnassignedKey(sel.selector, resolvedConfig.propertyTypes)
					) {
						pt = resolveQueryPropertyType(
							explicit[0]!.lowerKey,
							resolvedConfig.propertyTypes,
						);
					}
				}
			} else if (s.kind === 'file_field') pt = FILE_SCALAR_FIELD_TYPES[s.field];
			else if (s.kind === 'prose_field') pt = 'number';
			else if (s.kind === 'string_collection') pt = 'multitext';
			else if (s.kind === 'collection_field') {
				const meta = OBJECT_COLLECTION_SCHEMAS[s.collection][s.field];
				if (meta?.exprDomain === 'duration') return 'duration';
				if (meta?.exprDomain === 'effort') return null;
				pt = meta?.propertyType ?? null;
			} else if (s.kind === 'item_field' && collectionCtx !== null) {
				const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx][s.field];
				if (meta?.exprDomain === 'duration') return 'duration';
				if (meta?.exprDomain === 'effort') return null;
				pt = meta?.propertyType ?? null;
			}
			if (pt === null) return null;
			if (pt === 'date' || pt === 'datetime') return 'temporal';
			if (pt === 'text' || pt === 'multitext') return 'text';
			return pt;
		}
		case 'binary': {
			const op = expr.operator;
			if (op === '%') return 'number';
			const L = classifyStaticScalarExprDomain(expr.lhs, resolvedConfig, collectionCtx);
			const R = classifyStaticScalarExprDomain(expr.rhs, resolvedConfig, collectionCtx);
			const lCanDur = exprCanProduceDuration(expr.lhs);
			const rCanDur = exprCanProduceDuration(expr.rhs);
			if (op === '*') {
				if (L === 'duration' || R === 'duration') return 'duration';
				if (!lCanDur && !rCanDur) return 'number';
				return null;
			}
			if (op === '/') {
				if (R === 'duration') return 'number';
				if (L === 'duration' && R === 'number') return 'duration';
				if (!lCanDur && !rCanDur) return 'number';
				return null;
			}
			if (op === '+') {
				if (L === 'duration' && R === 'duration') return 'duration';
				if (L === 'duration' || R === 'duration') return 'temporal';
				if (!lCanDur && !rCanDur) return 'number';
				return null;
			}
			// op === '-'
			if (L === 'duration' && R === 'duration') return 'duration';
			if (R === 'duration') return 'temporal';
			if (
				(L === 'temporal' && !rCanDur) ||
				(R === 'temporal' && !lCanDur && L !== 'duration')
			) {
				return 'duration';
			}
			if (L === 'number' && R === 'number') return 'number';
			return null;
		}
		default:
			return null;
	}
}

export function domainHintToPropType(dom: StaticExprDomainHint): ObsidianPropertyType | null {
	if (dom === 'number') return 'number';
	if (dom === 'temporal') return 'datetime';
	if (dom === 'checkbox') return 'checkbox';
	if (dom === 'text') return 'text';
	return null;
}

export function resolveBinaryChildDomainHints(
	op: QueryArithmeticOperator,
	lhs: QueryScalarExpr,
	rhs: QueryScalarExpr,
	expectedDomain: StaticExprDomainHint,
	resolvedConfig: ResolvedEngineConfig,
	collectionCtx: ObjectCollectionName | null,
): { readonly lDom: StaticExprDomainHint; readonly rDom: StaticExprDomainHint } {
	if (op === '%') return { lDom: 'number', rDom: 'number' };
	const L = classifyStaticScalarExprDomain(lhs, resolvedConfig, collectionCtx);
	const R = classifyStaticScalarExprDomain(rhs, resolvedConfig, collectionCtx);
	const lCanDur = exprCanProduceDuration(lhs);
	const rCanDur = exprCanProduceDuration(rhs);

	if (op === '*') {
		if (L === 'duration') return { lDom: 'duration', rDom: 'number' };
		if (R === 'duration') return { lDom: 'number', rDom: 'duration' };
		if (expectedDomain === 'duration') {
			if (lCanDur && !rCanDur) return { lDom: 'duration', rDom: 'number' };
			if (rCanDur && !lCanDur) return { lDom: 'number', rDom: 'duration' };
			return { lDom: null, rDom: null };
		}
		if (expectedDomain === 'number' || (!lCanDur && !rCanDur)) {
			return { lDom: 'number', rDom: 'number' };
		}
		return { lDom: null, rDom: null };
	}

	if (op === '/') {
		if (R === 'duration') return { lDom: 'duration', rDom: 'duration' };
		if (L === 'duration') {
			const rDom: StaticExprDomainHint =
				expectedDomain === 'duration' || !rCanDur
					? 'number'
					: expectedDomain === 'number'
						? 'duration'
						: null;
			return { lDom: 'duration', rDom };
		}
		if (expectedDomain === 'duration') return { lDom: 'duration', rDom: 'number' };
		if (!lCanDur && !rCanDur) return { lDom: 'number', rDom: 'number' };
		return { lDom: null, rDom: null };
	}

	if (op === '+') {
		if (L === 'duration' && R === 'duration') return { lDom: 'duration', rDom: 'duration' };
		if (R === 'duration' || (expectedDomain === 'temporal' && rCanDur && !lCanDur)) {
			return {
				lDom: expectedDomain === 'duration' ? 'duration' : 'temporal',
				rDom: 'duration',
			};
		}
		if (L === 'duration' || (expectedDomain === 'temporal' && lCanDur && !rCanDur)) {
			return {
				lDom: 'duration',
				rDom: expectedDomain === 'duration' ? 'duration' : 'temporal',
			};
		}
		if (expectedDomain === 'duration') return { lDom: 'duration', rDom: 'duration' };
		if (!lCanDur && !rCanDur) return { lDom: 'number', rDom: 'number' };
		return { lDom: null, rDom: null };
	}

	// op === '-'
	if (L === 'duration' && R === 'duration') return { lDom: 'duration', rDom: 'duration' };
	if (R === 'duration' || (expectedDomain === 'temporal' && rCanDur && !lCanDur)) {
		return { lDom: expectedDomain === 'duration' ? 'duration' : 'temporal', rDom: 'duration' };
	}
	if ((L === 'temporal' && !rCanDur) || (R === 'temporal' && !lCanDur && L !== 'duration')) {
		return { lDom: 'temporal', rDom: 'temporal' };
	}
	if (expectedDomain === 'duration' && !lCanDur && !rCanDur) {
		return { lDom: 'temporal', rDom: 'temporal' };
	}
	if (expectedDomain === 'number' || (L === 'number' && R === 'number')) {
		return { lDom: 'number', rDom: 'number' };
	}
	return { lDom: null, rDom: null };
}

export function inferStaticPropTypeHint(
	expr: QueryScalarExpr,
	resolvedConfig: ResolvedEngineConfig,
	collectionCtx: ObjectCollectionName | null,
): ObsidianPropertyType | null {
	return domainHintToPropType(
		classifyStaticScalarExprDomain(expr, resolvedConfig, collectionCtx),
	);
}
