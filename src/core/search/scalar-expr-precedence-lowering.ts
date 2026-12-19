import type { CstNode } from 'chevrotain';
import {
	coerceLoweredToScalar,
	type LoweredExprValue,
	type ScalarLoweringContext,
} from './scalar-expr-lowering';
import {
	asCstNodes,
	asCstTokens,
	mergeSpans,
	tokenToSpan,
	type SubjectUsageRole,
} from './subject-lowering';
import type { QueryArithmeticOperator, QueryScalarExpr } from './types';

export function lowerArrayLiteralCst(
	arrayNode: CstNode,
	ctx: ScalarLoweringContext,
	lowerElemFn: (
		addNode: CstNode,
		role: SubjectUsageRole,
		ctx: ScalarLoweringContext,
	) => LoweredExprValue,
): LoweredExprValue {
	const lbrack = asCstTokens(arrayNode.children.LBracket)[0]!;
	const rbrack = asCstTokens(arrayNode.children.RBracket)[0]!;
	const span = mergeSpans(tokenToSpan(lbrack), tokenToSpan(rbrack));
	const elemNodes = [
		...asCstNodes(arrayNode.children.firstElem),
		...asCstNodes(arrayNode.children.restElems),
	];
	const elements: QueryScalarExpr[] = [];
	for (const elemNode of elemNodes) {
		const loweredElem = lowerElemFn(elemNode, 'scalar_operand', ctx);
		const { expr: elemExpr, span: elemSpan } = coerceLoweredToScalar(loweredElem, ctx);
		if (elemExpr.kind === 'array') {
			ctx.diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: 'Nested "[...]" array literals are not supported in queries.',
				hint: 'Flatten elements into a single "[...]" list (or wrap wikilinks directly as "[[Note]]").',
				span: elemSpan,
			});
		}
		elements.push(elemExpr);
	}
	const raw = ctx.input.slice(span.startOffset, span.endOffset).trim();
	return {
		form: 'scalar',
		expr: { kind: 'array', elements, raw, span },
		bareSubject: null,
		span,
	};
}

export function lowerRangeAtomCst(
	rangeNode: CstNode,
	role: SubjectUsageRole,
	ctx: ScalarLoweringContext,
	lowerUnaryFn: (
		unaryNode: CstNode,
		role: SubjectUsageRole,
		ctx: ScalarLoweringContext,
	) => LoweredExprValue,
): LoweredExprValue {
	const dotDotTok = asCstTokens(rangeNode.children.DotDot)[0];
	const lhsRole: SubjectUsageRole = dotDotTok ? 'scalar_operand' : role;
	const lhsLowered = lowerUnaryFn(asCstNodes(rangeNode.children.lhs)[0]!, lhsRole, ctx);
	if (!dotDotTok) return lhsLowered;

	const dotDotSpan = tokenToSpan(dotDotTok);
	const rhsLowered = lowerUnaryFn(asCstNodes(rangeNode.children.rhs)[0]!, 'scalar_operand', ctx);
	const { expr: lhsExpr, span: lhsSpan } = coerceLoweredToScalar(lhsLowered, ctx);
	const { expr: rhsExpr, span: rhsSpan } = coerceLoweredToScalar(rhsLowered, ctx);
	const fullSpan = mergeSpans(lhsSpan, rhsSpan);

	if (dotDotSpan.startOffset > lhsSpan.endOffset || rhsSpan.startOffset > dotDotSpan.endOffset) {
		const lhsSlice = ctx.input.slice(lhsSpan.startOffset, lhsSpan.endOffset).trim();
		const rhsSlice = ctx.input.slice(rhsSpan.startOffset, rhsSpan.endOffset).trim();
		ctx.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: 'Range operator ".." cannot have surrounding spaces.',
			hint: `Remove spaces around ".." (e.g. "${lhsSlice}..${rhsSlice}").`,
			span: fullSpan,
		});
	}

	const raw = ctx.input.slice(fullSpan.startOffset, fullSpan.endOffset).trim();
	return {
		form: 'scalar',
		expr: { kind: 'range', lhs: lhsExpr, rhs: rhsExpr, raw, span: fullSpan },
		bareSubject: null,
		span: fullSpan,
	};
}

export function lowerMultiplicativeExprCst(
	mulNode: CstNode,
	role: SubjectUsageRole,
	ctx: ScalarLoweringContext,
	lowerUnaryFn: (
		unaryNode: CstNode,
		role: SubjectUsageRole,
		ctx: ScalarLoweringContext,
	) => LoweredExprValue,
): LoweredExprValue {
	const opTokens = asCstTokens(mulNode.children.ops);
	const firstRole: SubjectUsageRole = opTokens.length > 0 ? 'scalar_operand' : role;
	const firstLowered = lowerRangeAtomCst(
		asCstNodes(mulNode.children.first)[0]!,
		firstRole,
		ctx,
		lowerUnaryFn,
	);
	if (opTokens.length === 0) return firstLowered;

	const restNodes = asCstNodes(mulNode.children.rest);
	let { expr: accExpr, span: accSpan } = coerceLoweredToScalar(firstLowered, ctx);
	for (let i = 0; i < opTokens.length; i++) {
		const rhsLowered = lowerRangeAtomCst(restNodes[i]!, 'scalar_operand', ctx, lowerUnaryFn);
		const { expr: rhsExpr, span: rhsSpan } = coerceLoweredToScalar(rhsLowered, ctx);
		accSpan = mergeSpans(accSpan, rhsSpan);
		accExpr = {
			kind: 'binary',
			operator: opTokens[i]!.image as QueryArithmeticOperator,
			lhs: accExpr,
			rhs: rhsExpr,
			span: accSpan,
		};
	}
	return { form: 'scalar', expr: accExpr, bareSubject: null, span: accSpan };
}

export function lowerAdditiveExprCst(
	addNode: CstNode,
	role: SubjectUsageRole,
	ctx: ScalarLoweringContext,
	lowerUnaryFn: (
		unaryNode: CstNode,
		role: SubjectUsageRole,
		ctx: ScalarLoweringContext,
	) => LoweredExprValue,
): LoweredExprValue {
	const opTokens = asCstTokens(addNode.children.ops);
	const firstRole: SubjectUsageRole = opTokens.length > 0 ? 'scalar_operand' : role;
	const firstLowered = lowerMultiplicativeExprCst(
		asCstNodes(addNode.children.first)[0]!,
		firstRole,
		ctx,
		lowerUnaryFn,
	);
	if (opTokens.length === 0) return firstLowered;

	const restNodes = asCstNodes(addNode.children.rest);
	let { expr: accExpr, span: accSpan } = coerceLoweredToScalar(firstLowered, ctx);
	for (let i = 0; i < opTokens.length; i++) {
		const opTok = opTokens[i]!;
		const opSpan = tokenToSpan(opTok);
		const rhsLowered = lowerMultiplicativeExprCst(
			restNodes[i]!,
			'scalar_operand',
			ctx,
			lowerUnaryFn,
		);
		const { expr: rhsExpr, span: rhsSpan } = coerceLoweredToScalar(rhsLowered, ctx);

		if (opTok.image === '-' || opTok.image === '+') {
			const hasSpaceBefore = opSpan.startOffset > accSpan.endOffset;
			const hasSpaceAfter = rhsSpan.startOffset > opSpan.endOffset;
			if (!hasSpaceBefore || !hasSpaceAfter) {
				const lhsSlice = ctx.input.slice(accSpan.startOffset, accSpan.endOffset).trim();
				const rhsSlice = ctx.input.slice(rhsSpan.startOffset, rhsSpan.endOffset).trim();
				const fullSpan = mergeSpans(accSpan, rhsSpan);
				let hint = `Surround binary "${opTok.image}" with spaces (e.g. "${lhsSlice} ${opTok.image} ${rhsSlice}").`;
				if (accExpr.kind === 'range') {
					const lAtom = ctx.input
						.slice(
							accExpr.lhs.span?.startOffset ?? accSpan.startOffset,
							accExpr.lhs.span?.endOffset ?? accSpan.endOffset,
						)
						.trim();
					const rAtom = ctx.input
						.slice(
							accExpr.rhs.span?.startOffset ?? accSpan.startOffset,
							accExpr.rhs.span?.endOffset ?? accSpan.endOffset,
						)
						.trim();
					hint = `Wrap shifted range endpoints in parentheses: "${lAtom}..(${rAtom} ${opTok.image} ${rhsSlice})".`;
				} else if (rhsExpr.kind === 'range') {
					const lAtom = ctx.input
						.slice(
							rhsExpr.lhs.span?.startOffset ?? rhsSpan.startOffset,
							rhsExpr.lhs.span?.endOffset ?? rhsSpan.endOffset,
						)
						.trim();
					const rAtom = ctx.input
						.slice(
							rhsExpr.rhs.span?.startOffset ?? rhsSpan.startOffset,
							rhsExpr.rhs.span?.endOffset ?? rhsSpan.endOffset,
						)
						.trim();
					hint = `Wrap shifted range endpoints in parentheses: "(${lhsSlice} ${opTok.image} ${lAtom})..${rAtom}".`;
				}
				ctx.diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: `Binary "${opTok.image}" requires surrounding spaces.`,
					hint,
					span: fullSpan,
				});
			}
		}

		accSpan = mergeSpans(accSpan, rhsSpan);
		accExpr = {
			kind: 'binary',
			operator: opTok.image as QueryArithmeticOperator,
			lhs: accExpr,
			rhs: rhsExpr,
			span: accSpan,
		};
	}
	return { form: 'scalar', expr: accExpr, bareSubject: null, span: accSpan };
}
