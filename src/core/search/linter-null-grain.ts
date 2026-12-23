import { OBJECT_COLLECTION_SCHEMAS, type ObjectCollectionName } from './collection-schema';
import { parseComparisonOperator } from './comparison-operator';
import { isExplicitlyTypedQueryProperty } from './property-assessment';
import { resolveQueryPropertyType } from './property-coercion';
import { parseTemporalExpr } from './temporal';
import type {
	ObsidianPropertyType,
	PredicateNode,
	QueryScalarExpr,
	QuerySubjectAST,
	ResolvedEngineConfig,
	SearchAST,
	SearchDiagnostic,
} from './types';
import { formatSubjectDisplay } from './validator';

type CoarseOrFineTemporalGrain =
	'year' | 'quarter' | 'month' | 'week' | 'day' | 'minute' | 'second' | 'ms' | 'range';

function inferStaticTemporalGrain(
	expr: QueryScalarExpr,
	resolvedConfig: ResolvedEngineConfig | undefined,
	collectionCtx: ObjectCollectionName | null,
): CoarseOrFineTemporalGrain | 'numeric_range' | null {
	if (expr.kind === 'range') {
		const lGrain = inferStaticTemporalGrain(expr.lhs, resolvedConfig, collectionCtx);
		const rGrain = inferStaticTemporalGrain(expr.rhs, resolvedConfig, collectionCtx);
		if (lGrain && lGrain !== 'numeric_range') return 'range';
		if (rGrain && rGrain !== 'numeric_range') return 'range';
		return 'numeric_range';
	}
	if (expr.kind === 'temporal') {
		const parsed = parseTemporalExpr(expr.raw, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone: resolvedConfig?.timeZone ?? 'UTC',
			referenceTimeMs: 0,
		});
		return parsed.ok ? parsed.interval.grain : null;
	}
	if (expr.kind === 'number' && /^\d{4}$/.test(expr.raw)) return null;
	if (expr.kind === 'subject') {
		const pt = resolveStaticSubjectPropType(expr.subject, resolvedConfig, collectionCtx);
		return pt === 'date' ? 'day' : pt === 'datetime' ? 'minute' : null;
	}
	return null;
}

function resolveStaticSubjectPropType(
	subj: QuerySubjectAST,
	resolvedConfig: ResolvedEngineConfig | undefined,
	collectionCtx: ObjectCollectionName | null,
): ObsidianPropertyType | null {
	if (subj.kind === 'property') {
		if (!resolvedConfig) return null;
		return isExplicitlyTypedQueryProperty(subj.key, resolvedConfig.propertyTypes)
			? resolveQueryPropertyType(subj.key, resolvedConfig.propertyTypes)
			: null;
	}
	if (subj.kind === 'file_field') {
		if (subj.field === 'created' || subj.field === 'modified') return 'datetime';
		if (subj.field === 'size' || subj.field === 'nnOrder') return 'number';
		return 'text';
	}
	if (subj.kind === 'collection_field') {
		return OBJECT_COLLECTION_SCHEMAS[subj.collection][subj.field]?.propertyType ?? null;
	}
	if (subj.kind === 'item_field' && collectionCtx !== null) {
		return OBJECT_COLLECTION_SCHEMAS[collectionCtx][subj.field]?.propertyType ?? null;
	}
	return null;
}

function isStaticallyNonNullableExpr(
	expr: QueryScalarExpr,
	collectionCtx: ObjectCollectionName | null,
): boolean {
	switch (expr.kind) {
		case 'boolean':
		case 'number':
		case 'string':
		case 'wikilink':
		case 'temporal':
		case 'duration':
		case 'regex':
		case 'array':
			return expr.kind === 'string' ? expr.value.length > 0 : true;
		case 'range':
			return (
				isStaticallyNonNullableExpr(expr.lhs, collectionCtx) &&
				isStaticallyNonNullableExpr(expr.rhs, collectionCtx)
			);
		case 'subject': {
			const s = expr.subject;
			if (
				(s.kind === 'file_field' && s.field !== 'nnOrder') ||
				s.kind === 'string_collection' ||
				s.kind === 'object_collection'
			) {
				return true;
			}
			if (s.kind === 'collection_field') {
				const meta = OBJECT_COLLECTION_SCHEMAS[s.collection][s.field];
				return Boolean(meta && !meta.nullable);
			}
			if (s.kind === 'item_field' && collectionCtx !== null) {
				const meta = OBJECT_COLLECTION_SCHEMAS[collectionCtx][s.field];
				return Boolean(meta && !meta.nullable);
			}
			return false;
		}
		case 'null':
		case 'this':
		case 'query':
		case 'import':
		case 'binary':
		case 'uncertain':
			return false;
	}
}

export function lintCompareGrainAndNullability(
	node: PredicateNode,
	collectionCtx: ObjectCollectionName | null,
	resolvedConfig: ResolvedEngineConfig | undefined,
	formatExpr: (expr: QueryScalarExpr) => string,
	diagnostics: SearchDiagnostic[],
): void {
	if (node.predicate.kind !== 'compare') return;
	const { lhs, operator, rhs } = node.predicate;
	const parsedOp = parseComparisonOperator(operator);
	if (!parsedOp) return;

	for (const [isNull, expr, sideLabel, stripped] of [
		[
			parsedOp.lhsNullable,
			lhs,
			'Left',
			parsedOp.rhsNullable ? `${parsedOp.baseOp}?` : parsedOp.baseOp,
		] as const,
		[
			parsedOp.rhsNullable,
			rhs,
			'Right',
			parsedOp.lhsNullable ? `?${parsedOp.baseOp}` : parsedOp.baseOp,
		] as const,
	]) {
		if (isNull && isStaticallyNonNullableExpr(expr, collectionCtx)) {
			diagnostics.push({
				code: 'WARN_REDUNDANT_NULL_CHECK',
				severity: 'warning',
				issue: `${sideLabel}-side '?' on '${operator}' is redundant because '${formatExpr(expr)}' can never be null or missing.`,
				hint: `Use '${stripped}' instead of '${operator}'.`,
				span: node.predicate.opSpan ?? node.span ?? null,
			});
		}
	}

	// 2. WARN_GRAIN_MISMATCH_EQ: `==` / `!=` (or nullable `?` variants) across non-identical grains or explicit `..` ranges
	if (parsedOp.baseOp === '==' || parsedOp.baseOp === '!=') {
		const lGrain = inferStaticTemporalGrain(lhs, resolvedConfig, collectionCtx);
		const rGrain = inferStaticTemporalGrain(rhs, resolvedConfig, collectionCtx);
		const lhsDisplay = formatExpr(lhs);
		const rhsDisplay = formatExpr(rhs);

		const isNumericRangeEq =
			(lGrain === 'numeric_range' && rGrain !== 'numeric_range') ||
			(rGrain === 'numeric_range' && lGrain !== 'numeric_range');

		const isTemporalGrainMismatch =
			(lGrain !== null &&
				lGrain !== 'numeric_range' &&
				rGrain !== null &&
				rGrain !== 'numeric_range' &&
				(lGrain !== rGrain || lGrain === 'range' || rGrain === 'range')) ||
			((lGrain === 'year' ||
				lGrain === 'quarter' ||
				lGrain === 'month' ||
				lGrain === 'week' ||
				lGrain === 'range') &&
				lhs.kind !== 'subject' &&
				rhs.kind === 'subject') ||
			((rGrain === 'year' ||
				rGrain === 'quarter' ||
				rGrain === 'month' ||
				rGrain === 'week' ||
				rGrain === 'range') &&
				rhs.kind !== 'subject' &&
				lhs.kind === 'subject') ||
			(rhs.kind === 'number' &&
				/^\d{4}$/.test(rhs.raw) &&
				lGrain !== null &&
				lGrain !== 'numeric_range' &&
				lGrain !== 'year') ||
			(lhs.kind === 'number' &&
				/^\d{4}$/.test(lhs.raw) &&
				rGrain !== null &&
				rGrain !== 'numeric_range' &&
				rGrain !== 'year');

		if (isNumericRangeEq || isTemporalGrainMismatch) {
			const containerOnRight =
				rGrain === 'numeric_range' ||
				rGrain === 'range' ||
				rGrain === 'year' ||
				rGrain === 'quarter' ||
				rGrain === 'month' ||
				rGrain === 'week' ||
				(rhs.kind === 'number' && /^\d{4}$/.test(rhs.raw));
			const memberOp = containerOnRight ? 'in' : 'contains';
			const nullableMemberOp = `${parsedOp.lhsNullable ? '?' : ''}${memberOp}${parsedOp.rhsNullable ? '?' : ''}`;
			const suggestion =
				parsedOp.baseOp === '!='
					? `not (${lhsDisplay} ${nullableMemberOp} ${rhsDisplay})`
					: `${lhsDisplay} ${nullableMemberOp} ${rhsDisplay}`;
			diagnostics.push({
				code: 'WARN_GRAIN_MISMATCH_EQ',
				severity: 'warning',
				issue: `"${lhsDisplay} ${operator} ${rhsDisplay}" checks exact interval bound equality rather than containment.`,
				hint: `Use '${suggestion}' to test interval containment.`,
				span: node.span ?? null,
			});
		}
	}
}

function extractSubjectKeyForContradiction(expr: QueryScalarExpr): string | null {
	if (expr.kind !== 'subject') return null;
	const s = expr.subject;
	switch (s.kind) {
		case 'property':
			return `prop:${s.key}`;
		case 'classifier':
			return `cls:${s.rawClassifier.trim()}`;
		case 'file_field':
			return `file:${s.field}`;
		case 'string_collection':
		case 'object_collection':
			return `col:${s.collection}`;
		case 'collection_field':
			return `colf:${s.collection}.${s.field}`;
		case 'item_field':
			return `item:${s.field}`;
	}
}

export function lintConjunctionNullContradictions(
	children: readonly SearchAST[],
	invalidPredicateNodes: ReadonlySet<PredicateNode> | undefined,
	diagnostics: SearchDiagnostic[],
): void {
	// Collect `X is not null` / `X is present` / `X is valid` / strict `X <op> Y` vs `X ?<op> Y` or `X is null`?
	// Specifically Spec §3.5.3: `WARN_CONTRADICTORY_NULL_CHECK`:
	// "Using a nullable `?` operator alongside an `is not null`, `is present`, `is valid`, or strict comparison on the same subject in the same `and` conjunction (e.g. `.due is not null and .due ?<= @today`)."
	const nonNullSubjects = new Map<string, string>();
	for (const child of children) {
		if (child.type !== 'PREDICATE' || invalidPredicateNodes?.has(child)) continue;
		if (child.predicate.kind === 'bare') {
			const k = extractSubjectKeyForContradiction({
				kind: 'subject',
				subject: child.predicate.subject,
			});
			if (k) nonNullSubjects.set(k, formatSubjectDisplay(child.predicate.subject));
		} else if (child.predicate.kind === 'epistemic') {
			const { subject, state, negated } = child.predicate;
			const requiresNonNull =
				(!negated && (state === 'present' || state === 'valid')) ||
				(negated && (state === 'null' || state === 'missing'));
			if (requiresNonNull) {
				const k = extractSubjectKeyForContradiction({ kind: 'subject', subject });
				if (k) nonNullSubjects.set(k, formatSubjectDisplay(subject));
			}
		} else if (child.predicate.kind === 'compare') {
			const parsed = parseComparisonOperator(child.predicate.operator);
			if (!parsed) continue;
			const isNullEq =
				(parsed.baseOp === '==' || parsed.baseOp === '!=') &&
				(child.predicate.lhs.kind === 'null' ||
					child.predicate.rhs.kind === 'null' ||
					(child.predicate.lhs.kind === 'string' && child.predicate.lhs.value === '') ||
					(child.predicate.rhs.kind === 'string' && child.predicate.rhs.value === ''));
			if (isNullEq) {
				if (parsed.baseOp === '!=') {
					const nonNullSide =
						child.predicate.lhs.kind === 'null' ||
						(child.predicate.lhs.kind === 'string' && child.predicate.lhs.value === '')
							? child.predicate.rhs
							: child.predicate.lhs;
					const k = extractSubjectKeyForContradiction(nonNullSide);
					if (k && nonNullSide.kind === 'subject') {
						nonNullSubjects.set(k, formatSubjectDisplay(nonNullSide.subject));
					}
				}
				continue;
			}
			if (!parsed.lhsNullable) {
				const k = extractSubjectKeyForContradiction(child.predicate.lhs);
				if (k && child.predicate.lhs.kind === 'subject') {
					nonNullSubjects.set(k, formatSubjectDisplay(child.predicate.lhs.subject));
				}
			}
			if (!parsed.rhsNullable) {
				const k = extractSubjectKeyForContradiction(child.predicate.rhs);
				if (k && child.predicate.rhs.kind === 'subject') {
					nonNullSubjects.set(k, formatSubjectDisplay(child.predicate.rhs.subject));
				}
			}
		}
	}

	if (nonNullSubjects.size === 0) return;

	for (const child of children) {
		if (
			child.type !== 'PREDICATE' ||
			invalidPredicateNodes?.has(child) ||
			child.predicate.kind !== 'compare'
		) {
			continue;
		}
		const parsed = parseComparisonOperator(child.predicate.operator);
		if (!parsed) continue;
		for (const [isNull, expr, stripped] of [
			[
				parsed.lhsNullable,
				child.predicate.lhs,
				parsed.rhsNullable ? `${parsed.baseOp}?` : parsed.baseOp,
			] as const,
			[
				parsed.rhsNullable,
				child.predicate.rhs,
				parsed.lhsNullable ? `?${parsed.baseOp}` : parsed.baseOp,
			] as const,
		]) {
			if (!isNull) continue;
			const k = extractSubjectKeyForContradiction(expr);
			const subjLabel = k ? nonNullSubjects.get(k) : undefined;
			if (subjLabel) {
				diagnostics.push({
					code: 'WARN_CONTRADICTORY_NULL_CHECK',
					severity: 'warning',
					issue: `Nullable '${child.predicate.operator}' on '${subjLabel}' has no effect because another 'and' clause already requires '${subjLabel}' to be present/non-null.`,
					hint: `Use strict '${stripped}' or remove the redundant null guard.`,
					span: child.predicate.opSpan ?? child.span ?? null,
				});
			}
		}
	}
}
