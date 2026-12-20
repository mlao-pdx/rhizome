import type { CstNode } from 'chevrotain';
import type { ObjectCollectionName } from './collection-schema';
import { isGraphScopeCanonicalName, parseGraphArrow } from './graph-dag';
import { decodeQueryReference } from './literals';
import type { LoweredExprValue } from './scalar-expr-lowering';
import { asCstNodes, asCstTokens, mergeSpans, tokenToSpan } from './subject-lowering';
import type { GraphTargetAST, SearchAST, SearchDiagnostic, SourceSpan } from './types';

export function lowerGraphTargetCst(
	gtNode: CstNode,
	lowerSubquery: (
		subNode: CstNode,
		collectionCtx: ObjectCollectionName | null,
	) => { ast: SearchAST; span: SourceSpan },
	diagnostics: SearchDiagnostic[],
): { target: GraphTargetAST; span: SourceSpan } {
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
				issue: `Graph target "${queryTok.image}" must reference "query.${decoded.queryName}" without a field path.`,
				hint: `Use "query.${decoded.queryName}" to traverse links to matched notes.`,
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
	if (thisTok.image !== 'this') {
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Graph target "${thisTok.image}" must be bare "this" without a field path.`,
			hint: 'Use "this" to traverse links to the hosting note.',
			span,
		});
	}
	return { target: { kind: 'this_ref', raw: thisTok.image, span }, span };
}

export function lowerGraphArrowClause(params: {
	readonly graphArrowImage: string;
	readonly graphArrowSpan: SourceSpan;
	readonly gtNode: CstNode;
	readonly loweredLhs: LoweredExprValue;
	readonly activeCollection: ObjectCollectionName | null;
	readonly lowerSubquery: (
		subNode: CstNode,
		collectionCtx: ObjectCollectionName | null,
	) => { ast: SearchAST; span: SourceSpan };
	readonly diagnostics: SearchDiagnostic[];
}): SearchAST {
	const {
		graphArrowImage,
		graphArrowSpan,
		gtNode,
		loweredLhs,
		activeCollection,
		lowerSubquery,
		diagnostics,
	} = params;

	const parsedArrow = parseGraphArrow(graphArrowImage);
	if (!parsedArrow.ok) {
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: parsedArrow.issue,
			hint: parsedArrow.hint,
			span: graphArrowSpan,
		});
	}
	const gt = lowerGraphTargetCst(gtNode, lowerSubquery, diagnostics);
	const span = mergeSpans(loweredLhs.span, gt.span);

	if (activeCollection !== null) {
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Graph arrow "${graphArrowImage}" is not valid inside "${activeCollection} { ... }".`,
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
		issue: `Graph arrow "${graphArrowImage}" applies only to "links", "embeds", "backlinks", or property selectors (".prop", ".(Classifier)").`,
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
