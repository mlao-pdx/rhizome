import { compileClassifierSelector } from '../scanner/classifier-selector';
import type { ObjectCollectionName } from './collection-schema';
import { FILE_SCALAR_FIELD_TYPES, OBJECT_COLLECTION_SCHEMAS } from './collection-schema';
import { parseComparisonOperator } from './comparison-operator';
import {
	describeClassifierPhrase,
	type ExplainConceptKey,
	formatPropertyTypeOriginPhrase,
} from './explain-concepts';
import {
	buildRegex101Url,
	formatDateIntervalWindow,
	formatInlineCode,
	formatRhsOperandDisplay,
	resolvePropertyTypeWithOrigin,
} from './explain-helpers';
import type { EpistemicStateKeyword } from './epistemic-4vl';
import { resolveThisReference } from './host-reference';
import { compileScalarExpr } from './scalar-expr-plan';
import { parseTemporalExpr } from './temporal';
import type {
	DateInterval,
	NormalizedDocument,
	ObsidianPropertyType,
	PropertyTypeRegistry,
	QueryComparisonOperator,
	QueryScalarExpr,
	QuerySubjectAST,
	ResolvedEngineConfig,
	SearchDiagnostic,
} from './types';

export interface AstExplainTreeContext {
	readonly input: string;
	readonly effectiveConfig: ResolvedEngineConfig;
	readonly frontmatterTypes?: Readonly<PropertyTypeRegistry> | undefined;
	readonly referenceTimeMs: number;
	readonly validRefTime: boolean;
	readonly hostDoc?: NormalizedDocument | null | undefined;
	readonly diagnostics: readonly SearchDiagnostic[];
	readonly concepts: Set<ExplainConceptKey>;
	readonly pathFilterLiterals: string[];
}

function grainToTemporalPropType(grain: string): ObsidianPropertyType {
	return grain === 'minute' || grain === 'second' || grain === 'ms' ? 'datetime' : 'date';
}

export function inferOperandExpectedType(
	expr: QueryScalarExpr,
	ctx: AstExplainTreeContext,
): ObsidianPropertyType | undefined {
	if (expr.kind === 'number') return 'number';
	if (expr.kind === 'boolean') return 'checkbox';
	if (expr.kind === 'temporal') {
		const p = parseTemporalExpr(expr.raw, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone: ctx.effectiveConfig.timeZone,
			referenceTimeMs: ctx.referenceTimeMs,
		});
		return p.ok ? grainToTemporalPropType(p.interval.grain) : 'date';
	}
	if ((expr.kind === 'binary' || expr.kind === 'range') && ctx.validRefTime) {
		try {
			const c = compileScalarExpr(
				expr,
				null,
				ctx.effectiveConfig,
				ctx.referenceTimeMs,
				ctx.hostDoc,
				null,
			);
			if (c.tier === 1 && c.singleNumber !== null) return 'number';
			if (
				c.tier === 1 &&
				c.outcomes.length === 1 &&
				c.outcomes[0]?.state === 'value' &&
				c.outcomes[0].value.kind === 'numeric_interval'
			)
				return 'number';
			if (c.tier === 1 && c.singleInterval !== null) {
				return grainToTemporalPropType(c.singleInterval.grain);
			}
		} catch {
			return undefined;
		}
	}
	if (expr.kind === 'array' && expr.elements.length > 0) {
		const ts = new Set(
			expr.elements.map((e) => inferOperandExpectedType(e, ctx)).filter(Boolean),
		);
		if (ts.size === 1) return [...ts][0];
	}
	return undefined;
}

export function resolveSubjectDetails(
	subject: QuerySubjectAST,
	collectionCtx: ObjectCollectionName | null,
	ctx: AstExplainTreeContext,
	inferredTargetType?: ObsidianPropertyType,
): {
	readonly kindTitle: string;
	readonly phrase: string;
	readonly originNote: string;
	readonly propType: ObsidianPropertyType;
	readonly isUserProperty: boolean;
} {
	switch (subject.kind) {
		case 'property': {
			ctx.concepts.add('epistemic-4vl');
			ctx.concepts.add('property-coercion');
			const ti = resolvePropertyTypeWithOrigin(
				subject.key,
				ctx.effectiveConfig.propertyTypes,
				ctx.frontmatterTypes,
			);
			return {
				kindTitle: 'Property',
				phrase: `the ${formatInlineCode(`.${subject.rawKey}`)} property`,
				originNote: formatPropertyTypeOriginPhrase(ti, inferredTargetType),
				propType:
					ti.origin === 'default' && inferredTargetType ? inferredTargetType : ti.type,
				isUserProperty: true,
			};
		}
		case 'classifier': {
			ctx.concepts.add('epistemic-4vl');
			ctx.concepts.add('property-coercion');
			ctx.concepts.add('classifier-selectors');
			const sel = compileClassifierSelector(subject.rawClassifier);
			const ti =
				sel.ok && !sel.selector.hasWildcardKey && sel.selector.literalKeys.length > 0
					? resolvePropertyTypeWithOrigin(
							sel.selector.literalKeys[0]!.lowerKey,
							ctx.effectiveConfig.propertyTypes,
							ctx.frontmatterTypes,
						)
					: { type: 'text' as const, origin: 'default' as const, originLabel: 'default' };
			return {
				kindTitle: 'Contextual property',
				phrase: describeClassifierPhrase(subject.rawClassifier),
				originNote: formatPropertyTypeOriginPhrase(ti, inferredTargetType),
				propType:
					ti.origin === 'default' && inferredTargetType ? inferredTargetType : ti.type,
				isUserProperty: true,
			};
		}
		case 'file_field': {
			const ft = FILE_SCALAR_FIELD_TYPES[subject.field];
			return {
				kindTitle: 'Built-in field',
				phrase: formatInlineCode(subject.rawPath),
				originNote: `built-in \`${ft}\` field`,
				propType: ft,
				isUserProperty: false,
			};
		}
		case 'collection_field': {
			const ct =
				OBJECT_COLLECTION_SCHEMAS[subject.collection]?.[subject.field]?.propertyType ??
				'text';
			return {
				kindTitle: 'Built-in collection field',
				phrase: formatInlineCode(subject.rawPath),
				originNote: `built-in \`${ct}\` field`,
				propType: ct,
				isUserProperty: false,
			};
		}
		case 'item_field': {
			const it = collectionCtx
				? (OBJECT_COLLECTION_SCHEMAS[collectionCtx]?.[subject.field]?.propertyType ??
					'text')
				: 'text';
			const phrase = collectionCtx
				? `${formatInlineCode(subject.field)} on that \`${collectionCtx}\` item`
				: formatInlineCode(subject.field);
			return {
				kindTitle: 'Item field',
				phrase,
				originNote: `built-in \`${it}\` field`,
				propType: it,
				isUserProperty: false,
			};
		}
		case 'string_collection':
		case 'object_collection':
			return {
				kindTitle: 'Built-in collection',
				phrase: formatInlineCode(subject.collection),
				originNote: 'built-in note collection',
				propType: 'text',
				isUserProperty: false,
			};
	}
}

export function tryFoldStaticInterval(
	expr: QueryScalarExpr,
	propType: ObsidianPropertyType,
	ctx: AstExplainTreeContext,
): DateInterval | null {
	if (!ctx.validRefTime) return null;
	const isYearNum =
		(propType === 'date' || propType === 'datetime') &&
		expr.kind === 'number' &&
		/^\d{4}$/.test(expr.raw);
	if (expr.kind === 'temporal' || isYearNum) {
		const p = parseTemporalExpr(expr.raw, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone: ctx.effectiveConfig.timeZone,
			referenceTimeMs: ctx.referenceTimeMs,
		});
		if (p.ok) return p.interval;
	}
	if (expr.kind === 'binary' || expr.kind === 'range' || expr.kind === 'this') {
		try {
			const c = compileScalarExpr(
				expr,
				null,
				ctx.effectiveConfig,
				ctx.referenceTimeMs,
				ctx.hostDoc,
				null,
			);
			if (c.tier === 1 && c.singleInterval !== null) {
				return { ...c.singleInterval, raw: formatRhsOperandDisplay(expr) };
			}
		} catch {
			/* ignore */
		}
	}
	return null;
}

export function describeEpistemicState(state: EpistemicStateKeyword, negated: boolean): string {
	const table: Record<EpistemicStateKeyword, readonly [string, string]> = {
		missing: [
			'has no value or only empty values (`null`, `""`, or `[]`)',
			'has at least one non-empty value',
		],
		present: [
			'has at least one non-empty value',
			'has no value or only empty values (`null`, `""`, or `[]`)',
		],
		null: [
			'is explicitly set to an empty value (`null`, `""`, or `[]`)',
			'is absent or has a non-empty value',
		],
		valid: [
			'has a value that can be read cleanly as its expected type',
			'is missing, empty, or could not be read as its expected type',
		],
		invalid: [
			'has a value that could not be read as its expected type',
			'is missing, empty, or can be read cleanly as its expected type',
		],
	};
	return table[state][negated ? 1 : 0];
}

export function describeScalarExpr(
	expr: QueryScalarExpr,
	collectionCtx: ObjectCollectionName | null,
	ctx: AstExplainTreeContext,
): string {
	if (expr.kind === 'subject')
		return resolveSubjectDetails(expr.subject, collectionCtx, ctx).phrase;
	if (expr.kind === 'this') {
		const code = formatInlineCode(expr.raw);
		if (ctx.hostDoc === undefined) return `host value ${code}`;
		const res = resolveThisReference(ctx.hostDoc, expr.segments);
		if (!res.resolved) return `${code} (currently missing or empty on \`this\`)`;
		return `${res.values.map((v) => formatInlineCode(String(v))).join(' | ')} (from ${code})`;
	}
	if (expr.kind === 'query') {
		ctx.concepts.add('cross-query-waves');
		return `values from ${formatInlineCode(expr.raw)}`;
	}
	if (expr.kind === 'binary') {
		const rawCode = formatInlineCode(formatRhsOperandDisplay(expr));
		if (ctx.validRefTime) {
			try {
				const c = compileScalarExpr(
					expr,
					null,
					ctx.effectiveConfig,
					ctx.referenceTimeMs,
					ctx.hostDoc,
					null,
				);
				if (c.tier === 1 && c.singleNumber !== null) {
					return `${rawCode} (\`= ${String(c.singleNumber)}\`)`;
				}
			} catch {
				/* ignore */
			}
		}
		return rawCode;
	}
	return formatInlineCode(expr.kind === 'string' ? expr.value : formatRhsOperandDisplay(expr));
}

export function describeRhsCondition(
	operator: QueryComparisonOperator,
	rhs: QueryScalarExpr,
	lhsPropType: ObsidianPropertyType,
	collectionCtx: ObjectCollectionName | null,
	ctx: AstExplainTreeContext,
): string {
	const parsedOp = parseComparisonOperator(operator);
	const baseOp = parsedOp?.baseOp ?? '==';
	if (parsedOp && (parsedOp.lhsNullable || parsedOp.rhsNullable))
		ctx.concepts.add('epistemic-4vl');
	const rhsNullNote = parsedOp?.rhsNullable
		? ' (or passes when right-hand is missing/empty)'
		: '';
	if (rhs.kind === 'regex') {
		return `matches pattern [${formatInlineCode(rhs.raw)}](${buildRegex101Url(rhs.pattern, rhs.flags)})`;
	}
	const foldedInterval = tryFoldStaticInterval(rhs, lhsPropType, ctx);
	if (foldedInterval !== null && baseOp !== 'matches') {
		ctx.concepts.add('temporal-intervals');
		const win = formatDateIntervalWindow(foldedInterval, baseOp, ctx.effectiveConfig.timeZone);
		return win.plainEnglish + rhsNullNote;
	}
	if (rhs.kind === 'this' && ctx.hostDoc !== undefined) {
		const res = resolveThisReference(ctx.hostDoc, rhs.segments);
		if (!res.resolved) {
			return parsedOp?.rhsNullable
				? `passes because ${formatInlineCode(rhs.raw)} is missing or empty on \`this\` (guarded by \`?\`)`
				: `cannot match because ${formatInlineCode(rhs.raw)} is missing or empty on \`this\``;
		}
	}
	const rhsInline = describeScalarExpr(rhs, collectionCtx, ctx);
	if (baseOp === 'in') return `is in ${rhsInline}${rhsNullNote}`;
	if (baseOp === 'contains') return `contains ${rhsInline}${rhsNullNote}`;
	if (baseOp === 'overlaps') return `overlaps ${rhsInline}${rhsNullNote}`;
	if (baseOp === '==') return `equals ${rhsInline}${rhsNullNote}`;
	if (baseOp === '!=') return `does not equal ${rhsInline}${rhsNullNote}`;
	const rawRhs = rhs.kind === 'string' ? JSON.stringify(rhs.value) : formatRhsOperandDisplay(rhs);
	const extra =
		rhs.kind === 'binary' || rhs.kind === 'range' || rhs.kind === 'this' || rhs.kind === 'query'
			? ` (${rhsInline})`
			: '';
	return `is ${formatInlineCode(`${baseOp} ${rawRhs}`)}${extra}${rhsNullNote}`;
}
