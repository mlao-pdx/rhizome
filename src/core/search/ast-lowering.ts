import type { CstNode } from 'chevrotain';
import { OBJECT_COLLECTION_SCHEMAS, type ObjectCollectionName } from './collection-schema';
import { isEpistemicStateKeyword } from './epistemic-4vl';
import { lowerGraphArrowClause } from './graph-clause-lowering';
import {
	coerceLoweredToScalar,
	lowerAdditiveExpr,
	type LoweredExprValue,
	type ScalarLoweringContext,
} from './scalar-expr-lowering';
import { lowerSearchClauseCst } from './search-clause-lowering';
import {
	asCstNodes,
	asCstTokens,
	endOfInputSpan,
	mergeSpans,
	tokenToSpan,
	type SubjectUsageRole,
} from './subject-lowering';
import type {
	PredicateNode,
	QueryComparisonOperator,
	QueryThresholdOperator,
	SearchAST,
	SearchDiagnostic,
	SourceSpan,
} from './types';

export { endOfInputSpan, mergeSpans, tokenToSpan };

export interface LoweredQueryResult {
	readonly ast: SearchAST;
	readonly diagnostics: SearchDiagnostic[];
	readonly invalidPredicateNodes: ReadonlySet<PredicateNode>;
}

const THRESHOLD_OPS: ReadonlySet<string> = new Set(['==', '!=', '<', '<=', '>', '>=']);

export function lowerQueryCst(cst: CstNode, input = ''): LoweredQueryResult {
	const diagnostics: SearchDiagnostic[] = [];
	const invalidPredicateNodes = new Set<PredicateNode>();
	let activeCollection: ObjectCollectionName | null = null;
	let nextUncertainOrdinal = 0;

	const scalarCtx: ScalarLoweringContext = {
		input,
		diagnostics,
		getActiveCollection: () => activeCollection,
		nextUncertainOrdinal: () => nextUncertainOrdinal++,
		lowerParenthesizedOr(orNode: CstNode, parenSpan: SourceSpan): LoweredExprValue {
			const andNodes = [
				...asCstNodes(orNode.children.lhs),
				...asCstNodes(orNode.children.rhs),
			];
			if (andNodes.length === 1) {
				const andNode = andNodes[0]!;
				const notNodes = [
					...asCstNodes(andNode.children.lhs),
					...asCstNodes(andNode.children.rhs),
				];
				if (notNodes.length === 1) {
					const notNode = notNodes[0]!;
					if (asCstTokens(notNode.children.Not).length === 0) {
						const prim = asCstNodes(notNode.children.primary)[0]!;
						const clause = asCstNodes(prim.children.clauseExpression)[0];
						if (clause) {
							const cch = clause.children;
							const hasClauseTail = Boolean(
								asCstTokens(cch.GraphArrow)[0] ||
								asCstNodes(cch.collectionBlock)[0] ||
								asCstNodes(cch.epistemicTail)[0] ||
								asCstNodes(cch.comparisonTail)[0],
							);
							if (!hasClauseTail) {
								const inner = lowerAdditiveExpr(
									asCstNodes(cch.lhs)[0]!,
									'standalone',
									scalarCtx,
								);
								if (inner.form === 'scalar') {
									const wrappedExpr =
										inner.expr.kind === 'binary' || inner.expr.kind === 'range'
											? {
													...inner.expr,
													parenthesized: true,
													span: parenSpan,
												}
											: { ...inner.expr, span: parenSpan };
									return {
										form: 'scalar',
										expr: wrappedExpr,
										bareSubject: inner.bareSubject,
										span: parenSpan,
									};
								}
								return { ...inner, span: parenSpan };
							}
						}
					}
				}
			}
			const innerAst = lowerOrExpression(orNode);
			if (innerAst.type === 'MATCH_ALL') {
				return { form: 'boolean', ast: innerAst, span: parenSpan };
			}
			const wrappedAst: SearchAST =
				innerAst.type === 'LOGICAL'
					? { ...innerAst, parenthesized: true, span: parenSpan }
					: { ...innerAst, span: parenSpan };
			return { form: 'boolean', ast: wrappedAst, span: parenSpan };
		},
	};

	function lowerSubquery(
		subNode: CstNode,
		collectionCtx: ObjectCollectionName | null,
	): { ast: SearchAST; span: SourceSpan } {
		const lbrace = asCstTokens(subNode.children.LBrace)[0]!;
		const rbrace = asCstTokens(subNode.children.RBrace)[0]!;
		const span = mergeSpans(tokenToSpan(lbrace), tokenToSpan(rbrace));
		const prevCtx = activeCollection;
		activeCollection = collectionCtx;
		try {
			const innerOr = asCstNodes(subNode.children.orExpression)[0];
			const ast: SearchAST = innerOr ? lowerOrExpression(innerOr) : { type: 'MATCH_ALL' };
			return { ast, span };
		} finally {
			activeCollection = prevCtx;
		}
	}

	function lowerClauseExpression(node: CstNode): SearchAST {
		const ch = node.children;
		const diagBefore = diagnostics.length;
		const graphArrowTok = asCstTokens(ch.GraphArrow)[0];
		const collBlockNode = asCstNodes(ch.collectionBlock)[0];
		const epistemicNode = asCstNodes(ch.epistemicTail)[0];
		const compNode = asCstNodes(ch.comparisonTail)[0];
		const hasTail = Boolean(graphArrowTok || collBlockNode || epistemicNode || compNode);

		const lhsRole: SubjectUsageRole = compNode
			? 'scalar_operand'
			: hasTail
				? 'lhs_tail'
				: 'standalone';
		const loweredLhs = lowerAdditiveExpr(asCstNodes(ch.lhs)[0]!, lhsRole, scalarCtx);

		if (graphArrowTok) {
			return lowerGraphArrowClause({
				graphArrowImage: graphArrowTok.image,
				graphArrowSpan: tokenToSpan(graphArrowTok),
				gtNode: asCstNodes(ch.graphTarget)[0]!,
				loweredLhs,
				activeCollection,
				lowerSubquery,
				diagnostics,
			});
		}

		if (collBlockNode) {
			const subj = loweredLhs.form === 'scalar' ? loweredLhs.bareSubject : null;
			if (subj?.kind !== 'object_collection') {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: 'Correlated "{ ... }" blocks apply only to object collections (headings, tasks, links, embeds, blocks, backlinks).',
					hint: 'Use "->" before "{ ... }" for property/link graph traversal, or use an object collection such as "tasks { status == \\"open\\" }".',
					span: loweredLhs.span,
				});
				const dummy = lowerSubquery(collBlockNode, null);
				return {
					type: 'COLLECTION_BLOCK',
					collection: 'tasks',
					rawCollection: 'tasks',
					filter: dummy.ast,
					span: mergeSpans(loweredLhs.span, dummy.span),
				};
			}
			const loweredBlock = lowerSubquery(collBlockNode, subj.collection);
			return {
				type: 'COLLECTION_BLOCK',
				collection: subj.collection,
				rawCollection: subj.collection,
				filter: loweredBlock.ast,
				span: mergeSpans(loweredLhs.span, loweredBlock.span),
			};
		}

		if (epistemicNode) {
			const ech = epistemicNode.children;
			const negated = asCstTokens(ech.Not).length > 0;
			const nullTok = asCstTokens(ech.NullKw)[0];
			const wordTok = asCstTokens(ech.stateWord)[0];
			const endTok = (nullTok ?? wordTok)!;
			const span = mergeSpans(loweredLhs.span, tokenToSpan(endTok));

			let stateKw = nullTok ? 'null' : wordTok!.image;
			if (stateKw === 'nil') {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: '"nil" is not supported in Rhizome.',
					hint: `Use "is ${negated ? 'not ' : ''}null" instead.`,
					span: tokenToSpan(endTok),
				});
				stateKw = 'null';
			} else if (!isEpistemicStateKeyword(stateKw)) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Unknown epistemic check "is ${negated ? 'not ' : ''}${stateKw}".`,
					hint: 'Supported epistemic checks: is [not] null, present, missing, valid, invalid.',
					span: tokenToSpan(endTok),
				});
				stateKw = 'null';
			}

			const subj = loweredLhs.form === 'scalar' ? loweredLhs.bareSubject : null;
			if (!subj) {
				diagnostics.push({
					code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
					severity: 'error',
					issue: 'Epistemic check "is ..." requires a property or document field subject (e.g. ".score is not null").',
					hint: null,
					span,
				});
				const fallbackNode: PredicateNode = {
					type: 'PREDICATE',
					predicate: {
						kind: 'epistemic',
						subject: {
							kind: 'property',
							key: '',
							rawKey: '',
							explicitNamespace: false,
						},
						state: isEpistemicStateKeyword(stateKw) ? stateKw : 'null',
						negated,
					},
					span,
				};
				invalidPredicateNodes.add(fallbackNode);
				return fallbackNode;
			}

			const predNode: PredicateNode = {
				type: 'PREDICATE',
				predicate: {
					kind: 'epistemic',
					subject: subj,
					state: isEpistemicStateKeyword(stateKw) ? stateKw : 'null',
					negated,
				},
				span,
			};
			if (diagnostics.length > diagBefore) invalidPredicateNodes.add(predNode);
			return predNode;
		}

		if (compNode) {
			const cch = compNode.children;
			const opTok = (asCstTokens(cch.CompOp)[0] ??
				asCstTokens(cch.InKw)[0] ??
				asCstTokens(cch.ContainsKw)[0] ??
				asCstTokens(cch.OverlapsKw)[0] ??
				asCstTokens(cch.MatchesKw)[0])!;
			const operator = opTok.image as QueryComparisonOperator;
			const opSpan = tokenToSpan(opTok);
			const rhsLowered = lowerAdditiveExpr(
				asCstNodes(cch.rhs)[0]!,
				'scalar_operand',
				scalarCtx,
			);

			// Confidence threshold comparison: `(.finish <= 2027-03-15) >= 90%` or `90% <= (.finish <= 2027-03-15)`
			if (loweredLhs.form === 'boolean' || rhsLowered.form === 'boolean') {
				const span = mergeSpans(loweredLhs.span, rhsLowered.span);
				if (loweredLhs.form === 'boolean' && rhsLowered.form === 'boolean') {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Cannot compare two boolean filter clauses with "${operator}".`,
						hint: 'Compare one parenthesized condition against a percentage threshold (e.g. "(.finish <= 2027-03-15) >= 90%").',
						span,
					});
					return loweredLhs.ast;
				}
				if (!THRESHOLD_OPS.has(operator)) {
					diagnostics.push({
						code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
						severity: 'error',
						issue: `Confidence threshold operator "${operator}" is not supported on a boolean condition.`,
						hint: 'Use ">=", ">", "<=", "<", "==", or "!=" with a percentage threshold such as "90%".',
						span: opSpan,
					});
					return loweredLhs.form === 'boolean'
						? loweredLhs.ast
						: (rhsLowered as Extract<LoweredExprValue, { form: 'boolean' }>).ast;
				}
				const condSide = loweredLhs.form === 'boolean' ? loweredLhs : rhsLowered;
				const scalarSide = loweredLhs.form === 'boolean' ? rhsLowered : loweredLhs;
				const threshScalar = coerceLoweredToScalar(scalarSide, scalarCtx);
				return {
					type: 'THRESHOLD_COMPARE',
					condition: (condSide as Extract<LoweredExprValue, { form: 'boolean' }>).ast,
					operator: operator as QueryThresholdOperator,
					threshold: threshScalar.expr,
					conditionOnLeft: loweredLhs.form === 'boolean',
					opSpan,
					span,
				};
			}

			const lhsScalar = coerceLoweredToScalar(loweredLhs, scalarCtx);
			const rhsScalar = coerceLoweredToScalar(rhsLowered, scalarCtx);
			const span = mergeSpans(lhsScalar.span, rhsScalar.span);

			const isNullableOp = operator.startsWith('?') || operator.endsWith('?');
			if (
				isNullableOp &&
				(lhsScalar.expr.kind === 'null' || rhsScalar.expr.kind === 'null')
			) {
				const otherSide = lhsScalar.expr.kind === 'null' ? rhsScalar.expr : lhsScalar.expr;
				const otherSlice = otherSide.span
					? input.slice(otherSide.span.startOffset, otherSide.span.endOffset).trim()
					: '.prop';
				const useNotNull = operator.includes('!=');
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Nullable comparison operator "${operator}" cannot be paired with "null".`,
					hint: `Use '${otherSlice} is ${useNotNull ? 'not ' : ''}null' instead.`,
					span,
				});
			}

			for (const exprSide of [lhsScalar.expr, rhsScalar.expr]) {
				if (exprSide.kind === 'subject' && exprSide.subject.kind === 'object_collection') {
					const coll = exprSide.subject.collection;
					const fields = Object.keys(OBJECT_COLLECTION_SCHEMAS[coll]);
					diagnostics.push({
						code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
						severity: 'error',
						issue: `Object collection "${coll}" cannot be compared directly with "${operator}".`,
						hint: `Specify a sub-field such as "${coll}.${fields[0]} ${operator} ..." or use "${coll} { ... }" or "${coll} is not null".`,
						span,
					});
				}
			}

			const predNode: PredicateNode = {
				type: 'PREDICATE',
				predicate: {
					kind: 'compare',
					lhs: lhsScalar.expr,
					operator,
					rhs: rhsScalar.expr,
					opSpan,
				},
				span,
			};
			if (diagnostics.length > diagBefore) invalidPredicateNodes.add(predNode);
			return predNode;
		}

		if (loweredLhs.form === 'boolean') {
			return loweredLhs.ast;
		}
		if (loweredLhs.bareSubject !== null) {
			const predNode: PredicateNode = {
				type: 'PREDICATE',
				predicate: { kind: 'bare', subject: loweredLhs.bareSubject },
				span: loweredLhs.span,
			};
			if (diagnostics.length > diagBefore) invalidPredicateNodes.add(predNode);
			return predNode;
		}

		if (loweredLhs.expr.kind === 'uncertain' && loweredLhs.expr.isPercentEvent) {
			const predNode: PredicateNode = {
				type: 'PREDICATE',
				predicate: {
					kind: 'compare',
					lhs: loweredLhs.expr,
					operator: '==',
					rhs: { kind: 'boolean', value: true, raw: 'true', span: loweredLhs.span },
					opSpan: loweredLhs.span,
				},
				span: loweredLhs.span,
			};
			return predNode;
		}

		const rawSlice = input.slice(loweredLhs.span.startOffset, loweredLhs.span.endOffset).trim();
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Standalone value or arithmetic expression "${rawSlice}" is not a filter predicate.`,
			hint: `Add a comparison operator (e.g. '${rawSlice} == ...' or '${rawSlice} >= ...'), or filter by a property, "#tag", or "search(...)".`,
			span: loweredLhs.span,
		});
		const dummyPred: PredicateNode = {
			type: 'PREDICATE',
			predicate: {
				kind: 'bare',
				subject: { kind: 'property', key: '', rawKey: '', explicitNamespace: false },
			},
			span: loweredLhs.span,
		};
		invalidPredicateNodes.add(dummyPred);
		return dummyPred;
	}

	function lowerPrimary(node: CstNode): SearchAST {
		const ch = node.children;
		const tagShort = asCstNodes(ch.tagShorthand)[0];
		if (tagShort) {
			const tagTok = asCstTokens(tagShort.children.TagLiteral)[0]!;
			const span = tokenToSpan(tagTok);
			if (activeCollection !== null && activeCollection !== 'tasks') {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Tag shorthand "${tagTok.image}" is not valid inside "${activeCollection} { ... }".`,
					hint: 'Only note-level queries and "tasks { ... }" blocks support "#tag" filters.',
					span,
				});
			}
			return {
				type: 'TAG_FILTER',
				tag: tagTok.image.slice(1).toLowerCase(),
				rawTag: tagTok.image,
				span,
			};
		}
		const searchNode = asCstNodes(ch.searchClause)[0];
		if (searchNode) {
			return lowerSearchClauseCst(searchNode, activeCollection, diagnostics);
		}
		return lowerClauseExpression(asCstNodes(ch.clauseExpression)[0]!);
	}

	function lowerNotExpression(node: CstNode): SearchAST {
		const notTok = asCstTokens(node.children.Not)[0];
		if (notTok) {
			const child = lowerNotExpression(asCstNodes(node.children.operand)[0]!);
			const childSpan = 'span' in child && child.span ? child.span : tokenToSpan(notTok);
			return {
				type: 'NOT',
				child,
				span: mergeSpans(tokenToSpan(notTok), childSpan),
			};
		}
		return lowerPrimary(asCstNodes(node.children.primary)[0]!);
	}

	function lowerAndExpression(node: CstNode): SearchAST {
		const subNodes = [...asCstNodes(node.children.lhs), ...asCstNodes(node.children.rhs)];
		const andTokens = asCstTokens(node.children.And);
		const children = subNodes.map(lowerNotExpression);
		if (children.length === 1) return children[0]!;
		const first = children[0]!;
		const last = children[children.length - 1]!;
		const span =
			'span' in first && first.span && 'span' in last && last.span
				? mergeSpans(first.span, last.span)
				: undefined;
		return {
			type: 'LOGICAL',
			operator: 'AND',
			implicit: andTokens.length < children.length - 1,
			children,
			...(span ? { span } : {}),
		};
	}

	function lowerOrExpression(node: CstNode): SearchAST {
		const subNodes = [...asCstNodes(node.children.lhs), ...asCstNodes(node.children.rhs)];
		const children = subNodes.map(lowerAndExpression);
		if (children.length === 1) return children[0]!;
		const first = children[0]!;
		const last = children[children.length - 1]!;
		const span =
			'span' in first && first.span && 'span' in last && last.span
				? mergeSpans(first.span, last.span)
				: undefined;
		return {
			type: 'LOGICAL',
			operator: 'OR',
			children,
			...(span ? { span } : {}),
		};
	}

	const rootOr = asCstNodes(cst.children.orExpression)[0];
	const ast: SearchAST = rootOr ? lowerOrExpression(rootOr) : { type: 'MATCH_ALL' };
	return { ast, diagnostics, invalidPredicateNodes };
}
