import type { CstNode } from 'chevrotain';
import { parseSearchQueryPhrase } from '../scanner/prose-stopwords';
import { OBJECT_COLLECTION_SCHEMAS, type ObjectCollectionName } from './collection-schema';
import { isEpistemicStateKeyword } from './epistemic-4vl';
import { isGraphScopeCanonicalName, parseGraphArrow } from './graph-dag';
import { decodeQueryReference, decodeQuotedString } from './literals';
import {
	coerceLoweredToScalar,
	lowerAdditiveExpr,
	type LoweredExprValue,
	type ScalarLoweringContext,
} from './scalar-expr-lowering';
import {
	asCstNodes,
	asCstTokens,
	endOfInputSpan,
	mergeSpans,
	tokenToSpan,
	type SubjectUsageRole,
} from './subject-lowering';
import type {
	GraphTargetAST,
	PredicateNode,
	QueryComparisonOperator,
	SearchAST,
	SearchDiagnostic,
	SearchProseItemAST,
	SourceSpan,
} from './types';

export { endOfInputSpan, mergeSpans, tokenToSpan };

export interface LoweredQueryResult {
	readonly ast: SearchAST;
	readonly diagnostics: SearchDiagnostic[];
	readonly invalidPredicateNodes: ReadonlySet<PredicateNode>;
}

/**
 * Lowers a Chevrotain `query` CST into a `SearchAST` and collects lowering-time diagnostics.
 */
export function lowerQueryCst(cst: CstNode, input = ''): LoweredQueryResult {
	const diagnostics: SearchDiagnostic[] = [];
	const invalidPredicateNodes = new Set<PredicateNode>();
	let activeCollection: ObjectCollectionName | null = null;

	const scalarCtx: ScalarLoweringContext = {
		input,
		diagnostics,
		getActiveCollection: () => activeCollection,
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
										inner.expr.kind === 'binary'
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

	function lowerGraphTarget(gtNode: CstNode): { target: GraphTargetAST; span: SourceSpan } {
		const subNode = asCstNodes(gtNode.children.subquery)[0];
		if (subNode) {
			const lowered = lowerSubquery(subNode, null);
			return {
				target: { kind: 'subquery', ast: lowered.ast, span: lowered.span },
				span: lowered.span,
			};
		}
		const queryTok = asCstTokens(gtNode.children.QueryReference)[0];
		if (queryTok) {
			const span = tokenToSpan(queryTok);
			const decoded = decodeQueryReference(queryTok.image);
			if (!decoded.ok) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: decoded.issue,
					hint: decoded.hint,
					span,
				});
				return {
					target: { kind: 'query_ref', raw: queryTok.image, queryName: '', span },
					span,
				};
			}
			if (decoded.segments.length > 0) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Graph target "${queryTok.image}" must reference "@query.${decoded.queryName}" without a field path.`,
					hint: `Use "@query.${decoded.queryName}" to traverse links to matched notes.`,
					span,
				});
			}
			return {
				target: {
					kind: 'query_ref',
					raw: queryTok.image,
					queryName: decoded.queryName,
					span,
				},
				span,
			};
		}
		const thisTok = asCstTokens(gtNode.children.ThisReference)[0]!;
		const span = tokenToSpan(thisTok);
		if (thisTok.image !== '@this') {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Graph target "${thisTok.image}" must be bare "@this" without a field path.`,
				hint: 'Use "@this" to traverse links to the hosting note.',
				span,
			});
		}
		return { target: { kind: 'this_ref', raw: thisTok.image, span }, span };
	}

	function lowerSearchClause(node: CstNode): SearchAST {
		const searchTok = asCstTokens(node.children.SearchKw)[0]!;
		const rparenTok = asCstTokens(node.children.RParen)[0]!;
		const span = mergeSpans(tokenToSpan(searchTok), tokenToSpan(rparenTok));
		if (activeCollection !== null) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `"search(...)" cannot be used inside "${activeCollection} { ... }".`,
				hint: 'Place "search(...)" at the note level outside the collection block.',
				span,
			});
		}

		const argNodes = [
			...asCstNodes(node.children.firstArg),
			...asCstNodes(node.children.restArgs),
		];
		const items: SearchProseItemAST[] = [];
		let near: number | null = null;
		let fuzzy: 0 | 1 | 2 = 0;
		let sawNear = false;
		let sawFuzzy = false;
		let sawKwarg = false;
		let phraseCount = 0;
		let totalParsedTokens = 0;
		let allTokensPrefix = true;

		for (const arg of argNodes) {
			const ach = arg.children;
			const kwNameTok = asCstTokens(ach.kwName)[0];
			if (kwNameTok) {
				sawKwarg = true;
				const kwMinusTok = asCstTokens(ach.kwMinus)[0];
				const kwNumTok = asCstTokens(ach.kwNumber)[0];
				const kwValTok = kwNumTok ?? asCstTokens(ach.kwInvalidVal)[0]!;
				const kwSpan = mergeSpans(tokenToSpan(kwNameTok), tokenToSpan(kwValTok));
				const kw = kwNameTok.image;
				const rawValStr = kwNumTok
					? `${kwMinusTok ? '-' : ''}${kwNumTok.image}`
					: kwValTok.image;
				const numVal = kwNumTok ? Number(rawValStr) : NaN;

				if (kw === 'near') {
					if (sawNear) {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: 'Duplicate "near:" option in "search(...)".',
							hint: null,
							span: kwSpan,
						});
					}
					sawNear = true;
					if (!Number.isSafeInteger(numVal) || numVal < 1 || numVal > 65535) {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `"near:" expects an integer >= 1 (got "${rawValStr}").`,
							hint: 'Use a positive word distance such as "near: 8".',
							span: kwSpan,
						});
					} else {
						near = numVal;
					}
				} else if (kw === 'fuzzy') {
					if (sawFuzzy) {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: 'Duplicate "fuzzy:" option in "search(...)".',
							hint: null,
							span: kwSpan,
						});
					}
					sawFuzzy = true;
					if (numVal !== 0 && numVal !== 1 && numVal !== 2) {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `"fuzzy:" expects 0, 1, or 2 (got "${rawValStr}").`,
							hint: 'Use "fuzzy: 1" or "fuzzy: 2" for bounded Levenshtein typo tolerance.',
							span: kwSpan,
						});
					} else {
						fuzzy = numVal;
					}
				} else {
					diagnostics.push({
						code: 'SYNTAX_ERROR',
						severity: 'error',
						issue: `Unknown option "${kw}:" in "search(...)".`,
						hint: 'Supported options are "near: <PositiveInt>" and "fuzzy: <0 | 1 | 2>".',
						span: kwSpan,
					});
				}
				continue;
			}

			if (sawKwarg) {
				const posTok = (asCstTokens(ach.phrase)[0] ?? asCstTokens(ach.tag)[0])!;
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: 'Positional search items must appear before keyword options ("near:", "fuzzy:").',
					hint: null,
					span: tokenToSpan(posTok),
				});
			}

			const phraseTok = asCstTokens(ach.phrase)[0];
			if (phraseTok) {
				phraseCount++;
				const pSpan = tokenToSpan(phraseTok);
				const decoded = decodeQuotedString(phraseTok.image);
				const parsedPhrase = parseSearchQueryPhrase(decoded);
				for (const d of parsedPhrase.diagnostics) {
					if (d.kind === 'REDUNDANT_PREFIX_WILDCARD') {
						diagnostics.push({
							code: 'HINT_REDUNDANT_PREFIX_WILDCARD',
							severity: 'hint',
							issue: `Redundant "*" in "${d.rawFragment}" collapsed to "${d.collapsedStem}".`,
							hint: 'A single trailing "*" matches any prefix; also check for pasted Markdown "**bold**".',
							span: pSpan,
						});
					} else if (d.kind === 'LEADING_WILDCARD') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `Leading "*" wildcard in "${d.rawFragment}" is not supported.`,
							hint: 'Only trailing prefix wildcards (e.g. "stem*") are supported; if pasting Markdown "*italics*" or "**bold**", remove the asterisks.',
							span: pSpan,
						});
					} else if (d.kind === 'INTERIOR_WILDCARD') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `Interior "*" wildcard in "${d.rawFragment}" is not supported.`,
							hint: 'Move "*" to the end of a stem of 2+ characters (e.g. "consolidat*").',
							span: pSpan,
						});
					} else if (d.kind === 'SHORT_PREFIX_STEM') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `Prefix wildcard "${d.rawFragment}" requires at least 2 word characters before "*".`,
							hint: 'Provide at least 2 characters before "*" (e.g. "co*").',
							span: pSpan,
						});
					} else if (d.kind === 'LONG_PREFIX_STEM') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: `Prefix stem "${d.rawFragment}" exceeds the 32-character token limit.`,
							hint: 'Shorten the prefix stem to 32 characters or fewer.',
							span: pSpan,
						});
					} else if (d.kind === 'EMPTY_PHRASE') {
						diagnostics.push({
							code: 'SYNTAX_ERROR',
							severity: 'error',
							issue: 'Search string in "search(...)" cannot be empty.',
							hint: 'Provide at least one search word inside quotes.',
							span: pSpan,
						});
					}
				}
				for (const tok of parsedPhrase.tokens) {
					totalParsedTokens++;
					if (!tok.prefix) allTokensPrefix = false;
				}
				items.push({ kind: 'phrase', value: decoded, raw: phraseTok.image, span: pSpan });
				continue;
			}

			const tagTok = asCstTokens(ach.tag)[0]!;
			const tSpan = tokenToSpan(tagTok);
			items.push({
				kind: 'tag',
				tag: tagTok.image.slice(1).toLowerCase(),
				raw: tagTok.image,
				span: tSpan,
			});
		}

		if (phraseCount === 0) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: '"search(...)" requires at least one quoted search string.',
				hint: 'Add a quoted word or phrase, e.g. \'search("synaptic plasticity")\'.',
				span,
			});
		} else if (fuzzy > 0 && totalParsedTokens > 0 && allTokensPrefix) {
			diagnostics.push({
				code: 'WARN_FUZZY_ON_PREFIX_ONLY',
				severity: 'warning',
				issue: `"fuzzy: ${fuzzy}" has no effect because all prose search terms use trailing "*" prefix wildcards.`,
				hint: 'Remove "fuzzy:" or remove trailing "*" to enable Levenshtein typo matching on whole words.',
				span,
			});
		}
		return { type: 'SEARCH_PROSE', items, near, fuzzy, span };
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
			const parsedArrow = parseGraphArrow(graphArrowTok.image);
			if (!parsedArrow.ok) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: parsedArrow.issue,
					hint: parsedArrow.hint,
					span: tokenToSpan(graphArrowTok),
				});
			}
			const gt = lowerGraphTarget(asCstNodes(ch.graphTarget)[0]!);
			const span = mergeSpans(loweredLhs.span, gt.span);

			if (activeCollection !== null) {
				diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Graph arrow "${graphArrowTok.image}" is not valid inside "${activeCollection} { ... }".`,
					hint: 'Move graph traversal to the note level.',
					span,
				});
			}
			const subj = loweredLhs.form === 'scalar' ? loweredLhs.bareSubject : null;
			if (subj?.kind === 'object_collection' && isGraphScopeCanonicalName(subj.collection)) {
				return {
					type: 'SCOPE_GRAPH_FILTER',
					scope: subj.collection,
					rawScope: subj.collection,
					direction: parsedArrow.direction,
					hops: parsedArrow.hops,
					target: gt.target,
					span,
				};
			}
			if (subj?.kind === 'property') {
				return {
					type: 'PROPERTY_GRAPH_FILTER',
					selector: { kind: 'key', key: subj.key, rawKey: subj.rawKey },
					direction: parsedArrow.direction,
					hops: parsedArrow.hops,
					target: gt.target,
					span,
				};
			}
			if (subj?.kind === 'classifier') {
				return {
					type: 'PROPERTY_GRAPH_FILTER',
					selector: { kind: 'classifier', rawClassifier: subj.rawClassifier },
					direction: parsedArrow.direction,
					hops: parsedArrow.hops,
					target: gt.target,
					span,
				};
			}
			diagnostics.push({
				code: 'ERROR_INVALID_OPERATOR_FOR_TYPE',
				severity: 'error',
				issue: `Graph arrow "${graphArrowTok.image}" applies only to "links", "embeds", "backlinks", or property selectors (".prop", ".(Classifier)").`,
				hint: null,
				span,
			});
			return {
				type: 'SCOPE_GRAPH_FILTER',
				scope: 'links',
				rawScope: 'links',
				direction: parsedArrow.direction,
				hops: parsedArrow.hops,
				target: gt.target,
				span,
			};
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
				asCstTokens(cch.ContainsKw)[0] ??
				asCstTokens(cch.MatchesKw)[0])!;
			const operator = opTok.image as QueryComparisonOperator;
			const opSpan = tokenToSpan(opTok);
			const lhsScalar = coerceLoweredToScalar(loweredLhs, scalarCtx);
			const rhsLowered = lowerAdditiveExpr(
				asCstNodes(cch.rhs)[0]!,
				'scalar_operand',
				scalarCtx,
			);
			const rhsScalar = coerceLoweredToScalar(rhsLowered, scalarCtx);
			const span = mergeSpans(lhsScalar.span, rhsScalar.span);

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
			return lowerSearchClause(searchNode);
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
