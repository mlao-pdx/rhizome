import { compileClassifierSelector } from '../scanner/classifier-selector';
import {
	FILE_SCALAR_FIELD_TYPES,
	OBJECT_COLLECTION_SCHEMAS,
	type ObjectCollectionName,
} from './collection-schema';
import { parseComparisonOperator } from './comparison-operator';
import {
	describeClassifierPhrase,
	type ExplainConceptKey,
	formatPropertyTypeOriginPhrase,
} from './explain-concepts';
import {
	buildRegex101Url,
	describeEpistemicState,
	formatDateIntervalWindow,
	formatInlineCode,
	formatRhsOperandDisplay,
	resolvePropertyTypeWithOrigin,
} from './explain-helpers';
import {
	describeImportScalarExpr,
	inferOperandExpectedType,
	lookupImportBindingOrConflict,
	tryFoldStaticInterval,
} from './explain-import-helper';
import { resolveThisReference } from './host-reference';
import type { QueryImportsMap } from './import-reference';

export { describeEpistemicState, inferOperandExpectedType, tryFoldStaticInterval };
import { segmentsReferenceMentions, segmentsReferenceProse } from './prose-mentions-usage';
import { compileScalarExpr } from './scalar-expr-plan';
import { segmentsReferenceTreeOrder } from './tree-order-usage';
import type {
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
	readonly imports?: QueryImportsMap | undefined;
	readonly getTreeOrderRank?: ((path: string) => number | null) | undefined;
	readonly diagnostics: readonly SearchDiagnostic[];
	readonly concepts: Set<ExplainConceptKey>;
	readonly pathFilterLiterals: string[];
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
			if (subject.field === 'nnOrder') {
				ctx.concepts.add('tree-order');
				return {
					kindTitle: 'Built-in field',
					phrase: formatInlineCode(subject.rawPath),
					originNote:
						'built-in `number` field — custom note order from Notebook Navigator (`null` when Notebook Navigator is disabled)',
					propType: ft,
					isUserProperty: false,
				};
			}
			return {
				kindTitle: 'Built-in field',
				phrase: formatInlineCode(subject.rawPath),
				originNote: `built-in \`${ft}\` field`,
				propType: ft,
				isUserProperty: false,
			};
		}
		case 'prose_field': {
			ctx.concepts.add('prose-hierarchy');
			const note =
				subject.field === 'sentenceWords'
					? 'built-in `number[]` list — word count of each non-empty prose sentence'
					: `built-in \`number\` field — total prose ${subject.field}`;
			return {
				kindTitle: 'Built-in prose field',
				phrase: formatInlineCode(subject.rawPath),
				originNote: note,
				propType: 'number',
				isUserProperty: false,
			};
		}
		case 'collection_field': {
			if (subject.collection === 'mentions') ctx.concepts.add('unlinked-mentions');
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
			if (subject.kind === 'object_collection' && subject.collection === 'mentions')
				ctx.concepts.add('unlinked-mentions');
			return {
				kindTitle: 'Built-in collection',
				phrase: formatInlineCode(subject.collection),
				originNote: 'built-in note collection',
				propType: 'text',
				isUserProperty: false,
			};
	}
}

export function describeScalarExpr(
	expr: QueryScalarExpr,
	collectionCtx: ObjectCollectionName | null,
	ctx: AstExplainTreeContext,
): string {
	if (expr.kind === 'subject')
		return resolveSubjectDetails(expr.subject, collectionCtx, ctx).phrase;
	if (expr.kind === 'this') {
		if (segmentsReferenceTreeOrder(expr.segments)) ctx.concepts.add('tree-order');
		if (segmentsReferenceProse(expr.segments)) ctx.concepts.add('prose-hierarchy');
		if (segmentsReferenceMentions(expr.segments)) ctx.concepts.add('unlinked-mentions');
		const code = formatInlineCode(expr.raw);
		if (ctx.hostDoc === undefined) return `host value ${code}`;
		if (segmentsReferenceProse(expr.segments) || segmentsReferenceMentions(expr.segments)) {
			return `host value ${code}`;
		}
		const res = resolveThisReference(ctx.hostDoc, expr.segments, ctx.getTreeOrderRank);
		if (!res.resolved) return `${code} (currently missing or empty on \`this\`)`;
		return `${res.values.map((v) => formatInlineCode(typeof v === 'object' ? '~...~' : String(v))).join(' | ')} (from ${code})`;
	}
	if (expr.kind === 'uncertain') {
		ctx.concepts.add('uncertain-ranges');
		return `uncertain range ${formatInlineCode(expr.raw)}`;
	}
	if (expr.kind === 'query') {
		ctx.concepts.add('cross-query-waves');
		if (segmentsReferenceTreeOrder(expr.segments)) ctx.concepts.add('tree-order');
		if (segmentsReferenceProse(expr.segments)) ctx.concepts.add('prose-hierarchy');
		if (segmentsReferenceMentions(expr.segments)) ctx.concepts.add('unlinked-mentions');
		return `values from ${formatInlineCode(expr.raw)}`;
	}
	if (expr.kind === 'import') {
		ctx.concepts.add('cross-codeblock-exports');
		return describeImportScalarExpr(expr.raw, expr.segments, ctx.imports);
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
					undefined,
					ctx.imports,
				);
				if (c.tier === 1 && c.singleNumber !== null)
					return `${rawCode} (\`= ${String(c.singleNumber)}\`)`;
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
		if (segmentsReferenceTreeOrder(rhs.segments)) ctx.concepts.add('tree-order');
		const res = resolveThisReference(ctx.hostDoc, rhs.segments, ctx.getTreeOrderRank);
		if (!res.resolved) {
			return parsedOp?.rhsNullable
				? `passes because ${formatInlineCode(rhs.raw)} is missing or empty on \`this\` (guarded by \`?\`)`
				: `cannot match because ${formatInlineCode(rhs.raw)} is missing or empty on \`this\``;
		}
	}
	if (rhs.kind === 'import' && ctx.imports !== undefined) {
		ctx.concepts.add('cross-codeblock-exports');
		const impStat = lookupImportBindingOrConflict(rhs.segments, ctx.imports);
		if (impStat.kind === 'conflict') {
			return `cannot match because ${formatInlineCode(rhs.raw)} is unusable (${impStat.issue})`;
		}
		if (impStat.kind === 'missing') {
			return parsedOp?.rhsNullable
				? `passes because ${formatInlineCode(rhs.raw)} is unresolved (guarded by \`?\`)`
				: `cannot match because ${formatInlineCode(rhs.raw)} has no owner in the vault`;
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
		rhs.kind === 'binary' ||
		rhs.kind === 'range' ||
		rhs.kind === 'this' ||
		rhs.kind === 'query' ||
		rhs.kind === 'import'
			? ` (${rhsInline})`
			: '';
	return `is ${formatInlineCode(`${baseOp} ${rawRhs}`)}${extra}${rhsNullNote}`;
}
