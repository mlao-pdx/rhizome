import type { CstNode } from 'chevrotain';
import { SearchLexer, SearchParser } from '@core/search';
import {
	DOC_HARDLINE,
	DOC_LINE,
	DOC_SOFTLINE,
	docConcat,
	docGroup,
	docIndent,
	docJoin,
	printFormatDoc,
	type FormatDoc,
} from './doc-printer';
import {
	asCstNodes,
	asCstTokens,
	countNewlinesBetween,
	drainCommentsInRange,
	extractQueryComments,
	firstStartOffset,
	formatAdditiveExprWith,
	formatQueryDotPathImage,
	formatSearchArgCst,
	lastEndOffset,
	type QueryPrintEnv,
} from './query-scalar-formatter';

const queryFormatParser = new SearchParser();

function countBooleanAtomsInOr(orNode: CstNode): number {
	const ands = [...asCstNodes(orNode.children.lhs), ...asCstNodes(orNode.children.rhs)];
	let count = 0;
	for (const a of ands) {
		count += asCstNodes(a.children.lhs).length + asCstNodes(a.children.rhs).length;
	}
	return count;
}

function hasStructuralBlockInOr(orNode: CstNode): boolean {
	for (const a of [...asCstNodes(orNode.children.lhs), ...asCstNodes(orNode.children.rhs)]) {
		for (const n of [...asCstNodes(a.children.lhs), ...asCstNodes(a.children.rhs)]) {
			let cur = n;
			while (asCstTokens(cur.children.Not).length > 0) {
				cur = asCstNodes(cur.children.operand)[0]!;
			}
			const prim = asCstNodes(cur.children.primary)[0]!;
			if (asCstNodes(prim.children.searchClause)[0]) return true;
			const clause = asCstNodes(prim.children.clauseExpression)[0];
			if (
				clause &&
				(asCstTokens(clause.children.GraphArrow)[0] ||
					asCstNodes(clause.children.collectionBlock)[0])
			) {
				return true;
			}
		}
	}
	return false;
}

function formatSubqueryCst(node: CstNode, env: QueryPrintEnv): FormatDoc {
	const rbrace = asCstTokens(node.children.RBrace)[0]!;
	const innerOr = asCstNodes(node.children.orExpression)[0];
	if (!innerOr) return '{}';
	const innerDoc = formatOrExpressionCst(innerOr, env, false, rbrace.startOffset);
	const forceBreak = countBooleanAtomsInOr(innerOr) >= 3 || hasStructuralBlockInOr(innerOr);
	return docGroup(
		docConcat(['{', docIndent(docConcat([DOC_LINE, innerDoc])), DOC_LINE, '}']),
		forceBreak,
	);
}

function formatPrimaryCst(node: CstNode, env: QueryPrintEnv): FormatDoc {
	const tag = asCstNodes(node.children.tagShorthand)[0];
	if (tag) return asCstTokens(tag.children.TagLiteral)[0]!.image;
	const search = asCstNodes(node.children.searchClause)[0];
	if (search) {
		const args = [
			...asCstNodes(search.children.firstArg),
			...asCstNodes(search.children.restArgs),
		].map(formatSearchArgCst);
		return docGroup(
			docConcat([
				'search(',
				docIndent(docConcat([DOC_SOFTLINE, docJoin(docConcat([',', DOC_LINE]), args)])),
				DOC_SOFTLINE,
				')',
			]),
		);
	}

	const clause = asCstNodes(node.children.clauseExpression)[0]!;
	const ch = clause.children;
	const formatAdd = (n: CstNode) =>
		formatAdditiveExprWith(n, (orN, maxOff) => formatOrExpressionCst(orN, env, true, maxOff));
	const lhs = formatAdd(asCstNodes(ch.lhs)[0]!);

	const arrow = asCstTokens(ch.GraphArrow)[0];
	if (arrow) {
		const target = asCstNodes(ch.graphTarget)[0]!;
		const sub = asCstNodes(target.children.subquery)[0];
		if (sub) return docConcat([lhs, ` ${arrow.image} `, formatSubqueryCst(sub, env)]);
		const ref =
			asCstTokens(target.children.QueryReference)[0] ??
			asCstTokens(target.children.ThisReference)[0];
		return docConcat([lhs, ` ${arrow.image} `, ref ? formatQueryDotPathImage(ref.image) : '']);
	}

	const collBlock = asCstNodes(ch.collectionBlock)[0];
	if (collBlock) return docConcat([lhs, ' ', formatSubqueryCst(collBlock, env)]);

	const ep = asCstNodes(ch.epistemicTail)[0];
	if (ep) {
		const notTok = asCstTokens(ep.children.Not)[0];
		const stateTok =
			asCstTokens(ep.children.NullKw)[0] ?? asCstTokens(ep.children.stateWord)[0];
		return docConcat([lhs, notTok ? ' is not ' : ' is ', stateTok ? stateTok.image : '']);
	}

	const comp = asCstNodes(ch.comparisonTail)[0];
	if (comp) {
		const opTok =
			asCstTokens(comp.children.CompOp)[0] ??
			asCstTokens(comp.children.InKw)[0] ??
			asCstTokens(comp.children.ContainsKw)[0] ??
			asCstTokens(comp.children.OverlapsKw)[0] ??
			asCstTokens(comp.children.MatchesKw)[0];
		return docConcat([
			lhs,
			` ${opTok ? opTok.image : ''} `,
			formatAdd(asCstNodes(comp.children.rhs)[0]!),
		]);
	}

	return lhs;
}

function formatNotExpressionCst(node: CstNode, env: QueryPrintEnv): FormatDoc {
	if (asCstTokens(node.children.Not).length > 0) {
		return docConcat([
			'not ',
			formatNotExpressionCst(asCstNodes(node.children.operand)[0]!, env),
		]);
	}
	return formatPrimaryCst(asCstNodes(node.children.primary)[0]!, env);
}

function formatOrExpressionCst(
	orNode: CstNode,
	env: QueryPrintEnv,
	nestedInParen: boolean,
	maxOffset = Number.POSITIVE_INFINITY,
): FormatDoc {
	const andNodes = [...asCstNodes(orNode.children.lhs), ...asCstNodes(orNode.children.rhs)];
	const totalAtoms = countBooleanAtomsInOr(orNode);
	const hasMixedOrAnd =
		andNodes.length > 1 && andNodes.some((a) => asCstNodes(a.children.rhs).length > 0);
	const orStart = firstStartOffset(orNode);
	const hasCommentsInScope = env.comments.some(
		(c, idx) =>
			idx >= env.commentCursor && c.startOffset >= orStart && c.startOffset < maxOffset,
	);
	const forceBreak =
		(!nestedInParen && (totalAtoms >= 3 || hasMixedOrAnd || hasStructuralBlockInOr(orNode))) ||
		hasCommentsInScope;

	const steps: Array<{
		readonly op: 'and' | 'or' | null;
		readonly node: CstNode;
		readonly implicitAnd: boolean;
	}> = [];
	for (let ai = 0; ai < andNodes.length; ai++) {
		const aNode = andNodes[ai]!;
		const lhsNot = asCstNodes(aNode.children.lhs)[0]!;
		const rhsNots = asCstNodes(aNode.children.rhs);
		const explicitAndToks = asCstTokens(aNode.children.And);
		steps.push({ op: ai === 0 ? null : 'or', node: lhsNot, implicitAnd: false });
		for (let ri = 0; ri < rhsNots.length; ri++) {
			const rNode = rhsNots[ri]!;
			const rStart = firstStartOffset(rNode);
			const prevEnd = ri === 0 ? lastEndOffset(lhsNot) : lastEndOffset(rhsNots[ri - 1]!);
			const hasExplicitAnd = explicitAndToks.some(
				(t) => t.startOffset >= prevEnd && t.startOffset < rStart,
			);
			steps.push({ op: 'and', node: rNode, implicitAnd: !hasExplicitAnd });
		}
	}

	const parts: FormatDoc[] = [];
	let prevEnd = 0;

	for (let i = 0; i < steps.length; i++) {
		const step = steps[i]!;
		const stepStart = firstStartOffset(step.node);
		const stepEnd = lastEndOffset(step.node);
		const drained = drainCommentsInRange(env, stepStart, maxOffset, prevEnd);
		const hadUserBlank =
			prevEnd > 0 && countNewlinesBetween(env.rawBody, prevEnd, stepStart) >= 2;

		if (i === 0) {
			parts.push(...drained.docs, formatNotExpressionCst(step.node, env));
		} else {
			const opPrefix = step.op === 'or' ? 'or ' : step.implicitAnd ? '' : 'and ';
			if (drained.docs.length > 0) {
				parts.push(DOC_HARDLINE);
				if (drained.docs[0] !== DOC_HARDLINE && hadUserBlank) parts.push(DOC_HARDLINE);
				const commentDocs =
					drained.docs[0] === DOC_HARDLINE
						? [DOC_HARDLINE, ...drained.docs.slice(1)]
						: drained.docs;
				parts.push(...commentDocs, opPrefix, formatNotExpressionCst(step.node, env));
			} else if (hadUserBlank || drained.sawBlankLine) {
				parts.push(
					DOC_HARDLINE,
					DOC_HARDLINE,
					opPrefix,
					formatNotExpressionCst(step.node, env),
				);
			} else {
				parts.push(DOC_LINE, opPrefix, formatNotExpressionCst(step.node, env));
			}
		}
		prevEnd = stepEnd;
	}

	while (
		env.commentCursor < env.comments.length &&
		env.comments[env.commentCursor]!.startOffset < maxOffset
	) {
		const c = env.comments[env.commentCursor++]!;
		if (prevEnd > 0 && countNewlinesBetween(env.rawBody, prevEnd, c.startOffset) >= 2) {
			parts.push(DOC_HARDLINE, DOC_HARDLINE);
		} else {
			parts.push(DOC_HARDLINE);
		}
		parts.push(c.formatted);
		prevEnd = c.endOffset;
	}

	return docGroup(docConcat(parts), forceBreak);
}

/**
 * Formats the interior body of a `{% query %}...{% endquery %}` block indented at `bodyIndentSpaces`.
 */
export function formatQueryBodyString(
	rawBody: string,
	bodyIndentSpaces: number,
	printWidth = 70,
): string | null {
	const comments = extractQueryComments(rawBody, bodyIndentSpaces);
	const lexResult = SearchLexer.tokenize(rawBody);
	if (lexResult.errors.length > 0) return null;

	if (lexResult.tokens.length === 0) {
		if (comments.length === 0) return '';
		const pad = ' '.repeat(bodyIndentSpaces);
		const out: string[] = [];
		for (const c of comments) {
			if (c.blankLineBefore && out.length > 0) out.push('');
			out.push(`${pad}${c.formatted}`);
		}
		return out.join('\n');
	}

	queryFormatParser.input = lexResult.tokens;
	const cst = queryFormatParser.query();
	if (queryFormatParser.errors.length > 0) return null;

	const orNode = asCstNodes(cst.children.orExpression)[0];
	if (!orNode) return '';

	const env: QueryPrintEnv = { rawBody, comments, commentCursor: 0 };
	const printed = printFormatDoc(
		formatOrExpressionCst(orNode, env, false),
		printWidth,
		bodyIndentSpaces,
		bodyIndentSpaces,
	);
	return `${' '.repeat(bodyIndentSpaces)}${printed}`;
}
