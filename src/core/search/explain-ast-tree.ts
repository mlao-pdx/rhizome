import type { ExplainListItem } from '../templates/explain/list-formatter';
import { walkScalarExpr } from './ast-utils';
import type { ObjectCollectionName } from './collection-schema';
import { parseComparisonOperator } from './comparison-operator';
import { describeClassifierPhrase } from './explain-concepts';
import {
	describeHopBounds,
	extractAstSlice,
	formatDateIntervalWindow,
	formatInlineCode,
	formatRhsOperandDisplay,
} from './explain-helpers';
import { buildProseSearchExplainItem } from './explain-prose-search';
import {
	type AstExplainTreeContext,
	describeEpistemicState,
	describeRhsCondition,
	describeScalarExpr,
	inferOperandExpectedType,
	resolveSubjectDetails,
	tryFoldStaticInterval,
} from './explain-scalar-expr';
import type {
	GraphTargetAST,
	PredicateNode,
	QueryScalarExpr,
	SearchAST,
	SearchDiagnostic,
	SourceSpan,
} from './types';

function formatDiagBadges(
	span: SourceSpan | undefined,
	diagnostics: readonly SearchDiagnostic[],
): string {
	if (!span) return '';
	const hits = diagnostics.filter(
		(d) =>
			d.span !== null &&
			d.span.startOffset === span.startOffset &&
			d.span.endOffset === span.endOffset,
	);
	if (hits.length === 0) return '';
	return ' ' + hits.map((d) => `*(${d.severity} \`${d.code}\`)*`).join(' ');
}

function subtreeHasNonEpistemicUserProperty(node: SearchAST): boolean {
	if (node.type === 'NOT') return subtreeHasNonEpistemicUserProperty(node.child);
	if (node.type === 'LOGICAL') return node.children.some(subtreeHasNonEpistemicUserProperty);
	if (node.type !== 'PREDICATE' || node.predicate.kind === 'epistemic') return false;
	if (node.predicate.kind === 'bare') {
		return (
			node.predicate.subject.kind === 'property' ||
			node.predicate.subject.kind === 'classifier'
		);
	}
	let found = false;
	const check = (e: QueryScalarExpr): void => {
		if (
			e.kind === 'subject' &&
			(e.subject.kind === 'property' || e.subject.kind === 'classifier')
		) {
			found = true;
		}
	};
	walkScalarExpr(node.predicate.lhs, check);
	walkScalarExpr(node.predicate.rhs, check);
	return found;
}

function buildPredicateExplainItem(
	node: PredicateNode,
	collectionCtx: ObjectCollectionName | null,
	ctx: AstExplainTreeContext,
	diagBadge: string,
): ExplainListItem {
	const sliceCode = formatInlineCode(extractAstSlice(ctx.input, node));
	const { predicate } = node;

	if (predicate.kind === 'bare') {
		const info = resolveSubjectDetails(predicate.subject, collectionCtx, ctx);
		const suffix = info.isUserProperty
			? 'Reads ' +
				`${info.phrase} (${info.originNote}) and matches when at least one value is non-empty and not \`false\`. Notes where this property is missing or unusable do not match.`
			: `Matches when ${info.phrase} (${info.originNote}) is non-empty and not \`false\`.`;
		return { lead: `**${info.kindTitle} ${sliceCode}**: ${suffix}${diagBadge}` };
	}

	if (predicate.kind === 'epistemic') {
		ctx.concepts.add('epistemic-4vl');
		const info = resolveSubjectDetails(predicate.subject, collectionCtx, ctx);
		const checkLit = formatInlineCode(
			`is ${predicate.negated ? 'not ' : ''}${predicate.state}`,
		);
		return {
			lead: `**State check ${sliceCode}**: Checks ${checkLit} on ${info.phrase} (${info.originNote}) — matches notes where it ${describeEpistemicState(predicate.state, predicate.negated)}.${diagBadge}`,
		};
	}

	for (const [fSide, sSide] of [
		[predicate.lhs, predicate.rhs] as const,
		[predicate.rhs, predicate.lhs] as const,
	]) {
		if (
			fSide.kind === 'subject' &&
			fSide.subject.kind === 'file_field' &&
			(fSide.subject.field === 'path' || fSide.subject.field === 'parent') &&
			sSide.kind === 'string' &&
			sSide.value.length > 0
		) {
			ctx.pathFilterLiterals.push(sSide.value);
		}
	}

	let hasUserProp = false;
	let hasDivOrMod = false;
	let lhsHasSubj = false;
	let rhsHasSubj = false;
	const scanSide =
		(side: 'lhs' | 'rhs') =>
		(e: QueryScalarExpr): void => {
			if (e.kind === 'subject') {
				if (side === 'lhs') lhsHasSubj = true;
				else rhsHasSubj = true;
				if (resolveSubjectDetails(e.subject, collectionCtx, ctx).isUserProperty) {
					hasUserProp = true;
				}
			} else if (e.kind === 'temporal' || e.kind === 'duration') {
				ctx.concepts.add('temporal-intervals');
			} else if (e.kind === 'uncertain') {
				ctx.concepts.add('uncertain-ranges');
				ctx.concepts.add('uncertain-thresholds');
			} else if (e.kind === 'query') {
				ctx.concepts.add('cross-query-waves');
			} else if (e.kind === 'binary' && (e.operator === '/' || e.operator === '%')) {
				hasDivOrMod = true;
			}
		};
	walkScalarExpr(predicate.lhs, scanSide('lhs'));
	walkScalarExpr(predicate.rhs, scanSide('rhs'));

	const divSkipNote = hasDivOrMod ? ' (division or modulo by `0` also skips matching)' : '';

	const parsedOp = parseComparisonOperator(predicate.operator);

	if (predicate.lhs.kind === 'subject' && !rhsHasSubj) {
		const inferred = inferOperandExpectedType(predicate.rhs, ctx);
		const info = resolveSubjectDetails(predicate.lhs.subject, collectionCtx, ctx, inferred);
		const cond = describeRhsCondition(
			predicate.operator,
			predicate.rhs,
			info.propType,
			collectionCtx,
			ctx,
		);
		const missingSentence = parsedOp?.lhsNullable
			? `Notes where this property is missing or empty also match because of left-side \`?\` (unusable values${divSkipNote} still do not match).`
			: `Notes where this property is missing or unusable${divSkipNote} do not match.`;
		return {
			lead: info.isUserProperty
				? `**${info.kindTitle} ${sliceCode}**: Reads ${info.phrase} (${info.originNote}) and matches when at least one value ${cond}. ${missingSentence}${diagBadge}`
				: `**${info.kindTitle} ${sliceCode}**: Checks ${info.phrase} (${info.originNote}) and matches when it ${cond}.${diagBadge}`,
		};
	}

	if (
		!lhsHasSubj &&
		rhsHasSubj &&
		(parsedOp?.baseOp === 'in' || parsedOp?.baseOp === '==' || parsedOp?.baseOp === '!=')
	) {
		const lhsInterval = tryFoldStaticInterval(predicate.lhs, 'date', ctx);
		let lhsDesc = describeScalarExpr(predicate.lhs, collectionCtx, ctx);
		if (lhsInterval !== null) {
			ctx.concepts.add('temporal-intervals');
			const win = formatDateIntervalWindow(
				lhsInterval,
				parsedOp.baseOp === 'in' ? 'in' : '==',
				ctx.effectiveConfig.timeZone,
			).localWindow;
			lhsDesc = `${formatInlineCode(formatRhsOperandDisplay(predicate.lhs))} (${win})`;
		}
		const rhsDesc = describeScalarExpr(predicate.rhs, collectionCtx, ctx);
		const verb =
			parsedOp.baseOp === 'in'
				? 'falls inside'
				: parsedOp.baseOp === '=='
					? 'matches'
					: 'does not match';
		const tail = hasUserProp
			? parsedOp.rhsNullable
				? ' Notes where the right-hand property is missing or empty also match because of right-side `?`.'
				: ' Notes with missing or unusable values do not match.'
			: '';
		return {
			lead: `**Window containment ${sliceCode}**: Matches when ${lhsDesc} ${verb} ${rhsDesc}.${tail}${diagBadge}`,
		};
	}

	const lhsDesc = describeScalarExpr(predicate.lhs, collectionCtx, ctx);
	const rhsDesc = describeRhsCondition(
		predicate.operator,
		predicate.rhs,
		'text',
		collectionCtx,
		ctx,
	);
	const sameScopeTitle =
		lhsHasSubj && rhsHasSubj
			? collectionCtx !== null
				? `Same-\`${collectionCtx}\`-item comparison`
				: 'Same-note comparison'
			: 'Calculated comparison';
	const skipTail = hasUserProp
		? ` Notes where a referenced property is missing or unusable${divSkipNote} do not match.`
		: hasDivOrMod
			? ' Division or modulo by `0` skips matching.'
			: '';
	return {
		lead: `**${sameScopeTitle} ${sliceCode}**: Evaluates ${lhsDesc} and matches when it ${rhsDesc}.${skipTail}${diagBadge}`,
	};
}

function describeGraphTargetProse(target: GraphTargetAST): string {
	if (target.kind === 'this_ref') return 'the current `this` note.';
	if (target.kind === 'query_ref') return `any note matched by ${formatInlineCode(target.raw)}.`;
	return 'a note matching:';
}

export function buildQueryAstExplainItems(
	rootAst: SearchAST,
	ctx: AstExplainTreeContext,
): ExplainListItem[] {
	const renderNode = (
		node: SearchAST,
		collectionCtx: ObjectCollectionName | null,
	): ExplainListItem => {
		const sliceCode = formatInlineCode(extractAstSlice(ctx.input, node));
		const badges = formatDiagBadges(
			'span' in node ? (node as { span?: SourceSpan }).span : undefined,
			ctx.diagnostics,
		);

		switch (node.type) {
			case 'MATCH_ALL':
				return {
					lead: '**All notes**: Empty query — matches every indexed note in the vault.',
				};
			case 'NOT': {
				const touchesUserProp = subtreeHasNonEpistemicUserProperty(node.child);
				if (touchesUserProp) ctx.concepts.add('epistemic-4vl');
				const missingNote = touchesUserProp
					? ' — keeps notes where the inner check is false (notes where a user property is missing or unusable still do not match)'
					: '';
				return {
					lead: `**Must not match (\`not\`)**${missingNote}:${badges}`,
					blocks: [
						{ kind: 'ordered-list', items: [renderNode(node.child, collectionCtx)] },
					],
				};
			}
			case 'LOGICAL':
				return {
					lead:
						node.operator === 'AND'
							? `**All of these must match (\`and\`)**:${badges}`
							: `**At least one of these must match (\`or\`)**:${badges}`,
					blocks: [
						{
							kind: 'ordered-list',
							items: node.children.map((c) => renderNode(c, collectionCtx)),
						},
					],
				};
			case 'TAG_FILTER':
				return {
					lead: `**Tag ${formatInlineCode(`#${node.tag}`)}**: Note has ${formatInlineCode(`#${node.tag}`)} or any nested subtag ${formatInlineCode(`#${node.tag}/...`)} (case-insensitive).${badges}`,
				};
			case 'SEARCH_PROSE':
				ctx.concepts.add('prose-search');
				return buildProseSearchExplainItem(ctx.input, node, badges);
			case 'COLLECTION_BLOCK':
				return {
					lead: `**Collection ${formatInlineCode(`${node.collection} { ... }`)}**: Matches when at least \`1\` item in ${formatInlineCode(node.collection)} satisfies:${badges}`,
					blocks: [
						{ kind: 'ordered-list', items: [renderNode(node.filter, node.collection)] },
					],
				};
			case 'SCOPE_GRAPH_FILTER': {
				ctx.concepts.add('graph-traversal');
				if (node.target.kind === 'query_ref') ctx.concepts.add('cross-query-waves');
				const dir = node.direction === 'outgoing' ? 'outgoing' : 'incoming';
				return {
					lead: `**Note links ${sliceCode}**: Follows ${dir} ${formatInlineCode(node.scope)} ${describeHopBounds(node.hops)} to ${describeGraphTargetProse(node.target)}${badges}`,
					...(node.target.kind === 'subquery'
						? {
								blocks: [
									{
										kind: 'ordered-list',
										items: [renderNode(node.target.ast, null)],
									},
								],
							}
						: {}),
				};
			}
			case 'PROPERTY_GRAPH_FILTER': {
				ctx.concepts.add('graph-traversal');
				if (node.selector.kind === 'classifier') ctx.concepts.add('classifier-selectors');
				if (node.target.kind === 'query_ref') ctx.concepts.add('cross-query-waves');
				const dir = node.direction === 'outgoing' ? 'outgoing' : 'incoming';
				const selDesc =
					node.selector.kind === 'key'
						? `the ${formatInlineCode(`.${node.selector.rawKey}`)} property`
						: describeClassifierPhrase(node.selector.rawClassifier);
				return {
					lead: `**Property links ${sliceCode}**: Follows ${dir} wikilinks in ${selDesc} ${describeHopBounds(node.hops)} to ${describeGraphTargetProse(node.target)}${badges}`,
					...(node.target.kind === 'subquery'
						? {
								blocks: [
									{
										kind: 'ordered-list',
										items: [renderNode(node.target.ast, null)],
									},
								],
							}
						: {}),
				};
			}
			case 'PREDICATE':
				return buildPredicateExplainItem(node, collectionCtx, ctx, badges);
			case 'THRESHOLD_COMPARE': {
				ctx.concepts.add('uncertain-thresholds');
				const threshStr = formatInlineCode(formatRhsOperandDisplay(node.threshold));
				return {
					lead: `**Confidence threshold ${sliceCode}**: Evaluates the inner condition across scenarios and matches notes whose odds satisfy ${formatInlineCode(node.operator)} ${threshStr}:${badges}`,
					blocks: [
						{
							kind: 'ordered-list',
							items: [renderNode(node.condition, collectionCtx)],
						},
					],
				};
			}
		}
	};

	return [renderNode(rootAst, null)];
}
