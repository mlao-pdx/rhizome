import type { CstNode } from 'chevrotain';
import type { ObjectCollectionName } from './collection-schema';
import {
	decodeQueryReference,
	decodeQuotedString,
	decodeRegexLiteral,
	decodeThisReference,
	decodeWikiLinkValue,
} from './literals';
import {
	asCstNodes,
	asCstTokens,
	lowerSubjectNode,
	mergeSpans,
	tokenToSpan,
	type SubjectUsageRole,
} from './subject-lowering';
import { parseDurationLiteral } from './temporal-shift';
import type {
	QueryArithmeticOperator,
	QueryScalarExpr,
	QuerySubjectAST,
	SearchAST,
	SearchDiagnostic,
	SourceSpan,
} from './types';

export type LoweredExprValue =
	| {
			readonly form: 'boolean';
			readonly ast: SearchAST;
			readonly span: SourceSpan;
	  }
	| {
			readonly form: 'scalar';
			readonly expr: QueryScalarExpr;
			readonly bareSubject: QuerySubjectAST | null;
			readonly span: SourceSpan;
	  };

export interface ScalarLoweringContext {
	readonly input: string;
	readonly diagnostics: SearchDiagnostic[];
	getActiveCollection(): ObjectCollectionName | null;
	lowerParenthesizedOr(orNode: CstNode, parenSpan: SourceSpan): LoweredExprValue;
}

export function coerceLoweredToScalar(
	val: LoweredExprValue,
	ctx: ScalarLoweringContext,
): { expr: QueryScalarExpr; span: SourceSpan } {
	if (val.form === 'scalar') {
		return { expr: val.expr, span: val.span };
	}
	ctx.diagnostics.push({
		code: 'SYNTAX_ERROR',
		severity: 'error',
		issue: 'Boolean filter expression cannot be used inside arithmetic or value comparisons.',
		hint: 'Move boolean "and", "or", "not", "#tag", or comparison clauses outside scalar expressions.',
		span: val.span,
	});
	return { expr: { kind: 'null', span: val.span }, span: val.span };
}

function lowerScalarAtom(
	atomNode: CstNode,
	role: SubjectUsageRole,
	ctx: ScalarLoweringContext,
): LoweredExprValue {
	const { diagnostics } = ctx;
	const ch = atomNode.children;

	const parenNode = asCstNodes(ch.parenthesized)[0];
	if (parenNode) {
		const lparen = asCstTokens(parenNode.children.LParen)[0]!;
		const rparen = asCstTokens(parenNode.children.RParen)[0]!;
		const span = mergeSpans(tokenToSpan(lparen), tokenToSpan(rparen));
		return ctx.lowerParenthesizedOr(asCstNodes(parenNode.children.orExpression)[0]!, span);
	}

	const subjNode = asCstNodes(ch.subject)[0];
	if (subjNode) {
		const idTok = asCstTokens(subjNode.children.Identifier)[0];
		if (idTok && idTok.image === 'nil') {
			const span = tokenToSpan(idTok);
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: '"nil" is not supported in Rhizome.',
				hint: 'Use "null" instead of "nil".',
				span,
			});
			return { form: 'scalar', expr: { kind: 'null', span }, bareSubject: null, span };
		}
		const lowered = lowerSubjectNode(subjNode, role, ctx.getActiveCollection(), diagnostics);
		return {
			form: 'scalar',
			expr: { kind: 'subject', subject: lowered.subject, span: lowered.span },
			bareSubject: lowered.subject,
			span: lowered.span,
		};
	}

	const nullTok = asCstTokens(ch.NullKw)[0];
	if (nullTok) {
		const span = tokenToSpan(nullTok);
		return { form: 'scalar', expr: { kind: 'null', span }, bareSubject: null, span };
	}

	const boolTok = asCstTokens(ch.BooleanLiteral)[0];
	if (boolTok) {
		const span = tokenToSpan(boolTok);
		return {
			form: 'scalar',
			expr: { kind: 'boolean', value: boolTok.image === 'true', raw: boolTok.image, span },
			bareSubject: null,
			span,
		};
	}

	const durTok = asCstTokens(ch.DurationLiteral)[0];
	if (durTok) {
		const span = tokenToSpan(durTok);
		const parsed = parseDurationLiteral(durTok.image);
		if (!parsed) {
			diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Duration literal "${durTok.image}" is out of range or malformed.`,
				hint: 'Use an integer duration with unit y, q, mo, w, d, h, min, s, or ms (e.g. "7d", "30min").',
				span,
			});
			return {
				form: 'scalar',
				expr: { kind: 'duration', amount: 0, unit: 'd', raw: durTok.image, span },
				bareSubject: null,
				span,
			};
		}
		return {
			form: 'scalar',
			expr: {
				kind: 'duration',
				amount: parsed.amount,
				unit: parsed.unit,
				raw: durTok.image,
				span,
			},
			bareSubject: null,
			span,
		};
	}

	const numTok = asCstTokens(ch.NumberLiteral)[0];
	if (numTok) {
		const span = tokenToSpan(numTok);
		const val = Number(numTok.image);
		if (!Number.isFinite(val)) {
			diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Numeric literal "${numTok.image}" is out of range.`,
				hint: null,
				span,
			});
		}
		return {
			form: 'scalar',
			expr: {
				kind: 'number',
				value: Number.isFinite(val) ? (val === 0 ? 0 : val) : 0,
				raw: numTok.image,
				span,
			},
			bareSubject: null,
			span,
		};
	}

	const dtTok = asCstTokens(ch.DateTimeLiteral)[0];
	if (dtTok) {
		const span = tokenToSpan(dtTok);
		return {
			form: 'scalar',
			expr: { kind: 'temporal', raw: dtTok.image, span },
			bareSubject: null,
			span,
		};
	}

	const strTok = asCstTokens(ch.QuotedString)[0];
	if (strTok) {
		const span = tokenToSpan(strTok);
		return {
			form: 'scalar',
			expr: {
				kind: 'string',
				value: decodeQuotedString(strTok.image),
				quoted: true,
				raw: strTok.image,
				span,
			},
			bareSubject: null,
			span,
		};
	}

	const rxTok = asCstTokens(ch.RegexLiteral)[0];
	if (rxTok) {
		const span = tokenToSpan(rxTok);
		const { pattern, flags } = decodeRegexLiteral(rxTok.image);
		return {
			form: 'scalar',
			expr: { kind: 'regex', pattern, flags, raw: rxTok.image, span },
			bareSubject: null,
			span,
		};
	}

	const wikiTok = asCstTokens(ch.WikiLinkValue)[0];
	if (wikiTok) {
		const span = tokenToSpan(wikiTok);
		const target = decodeWikiLinkValue(wikiTok.image);
		if (target.length === 0) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: 'Wikilink value cannot have an empty target.',
				hint: null,
				span,
			});
		} else {
			diagnostics.push({
				code: 'HINT_WIKILINK_BRACKETS_IN_SCOPE',
				severity: 'hint',
				issue: 'Wikilink brackets "[[...]]" are not needed.',
				hint: 'Stripped "[[...]]" automatically.',
				span,
			});
		}
		return {
			form: 'scalar',
			expr: { kind: 'wikilink', target, raw: wikiTok.image, span },
			bareSubject: null,
			span,
		};
	}

	const thisTok = asCstTokens(ch.ThisReference)[0];
	if (thisTok) {
		const span = tokenToSpan(thisTok);
		const decoded = decodeThisReference(thisTok.image);
		if (!decoded.ok) {
			diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: decoded.issue,
				hint: decoded.hint,
				span,
			});
			return {
				form: 'scalar',
				expr: { kind: 'this', raw: thisTok.image, segments: [], span },
				bareSubject: null,
				span,
			};
		}
		return {
			form: 'scalar',
			expr: { kind: 'this', raw: thisTok.image, segments: decoded.segments, span },
			bareSubject: null,
			span,
		};
	}

	const queryTok = asCstTokens(ch.QueryReference)[0]!;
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
			form: 'scalar',
			expr: { kind: 'query', raw: queryTok.image, queryName: '', segments: [], span },
			bareSubject: null,
			span,
		};
	}
	if (decoded.segments.length === 0) {
		diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: `Query reference "${queryTok.image}" requires a field path when used as a scalar value (e.g. "${queryTok.image}.file.basename").`,
			hint: `Specify a field path such as "${queryTok.image}.file.basename", or use a graph arrow ("links -> ${queryTok.image}").`,
			span,
		});
	}
	return {
		form: 'scalar',
		expr: {
			kind: 'query',
			raw: queryTok.image,
			queryName: decoded.queryName,
			segments: decoded.segments,
			span,
		},
		bareSubject: null,
		span,
	};
}

function lowerUnaryScalarExpr(
	unaryNode: CstNode,
	role: SubjectUsageRole,
	ctx: ScalarLoweringContext,
): LoweredExprValue {
	const signTok = asCstTokens(unaryNode.children.sign)[0];
	if (!signTok) {
		return lowerScalarAtom(asCstNodes(unaryNode.children.atom)[0]!, role, ctx);
	}
	const signSpan = tokenToSpan(signTok);
	const inner = lowerUnaryScalarExpr(
		asCstNodes(unaryNode.children.operand)[0]!,
		'scalar_operand',
		ctx,
	);
	const { expr: innerExpr } = coerceLoweredToScalar(inner, ctx);
	const fullSpan = mergeSpans(signSpan, inner.span);
	const isNeg = signTok.image === '-';

	if (innerExpr.kind === 'number') {
		const signed = isNeg ? -innerExpr.value : innerExpr.value;
		return {
			form: 'scalar',
			expr: {
				kind: 'number',
				value: signed === 0 ? 0 : signed,
				raw: `${signTok.image}${innerExpr.raw}`,
				span: fullSpan,
			},
			bareSubject: null,
			span: fullSpan,
		};
	}
	if (innerExpr.kind === 'duration') {
		const signedAmount = isNeg ? -innerExpr.amount : innerExpr.amount;
		if (!Number.isSafeInteger(signedAmount)) {
			ctx.diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Signed duration "${signTok.image}${innerExpr.raw}" is out of range.`,
				hint: null,
				span: fullSpan,
			});
		}
		return {
			form: 'scalar',
			expr: {
				kind: 'duration',
				amount: Number.isSafeInteger(signedAmount) ? signedAmount : 0,
				unit: innerExpr.unit,
				raw: `${signTok.image}${innerExpr.raw}`,
				span: fullSpan,
			},
			bareSubject: null,
			span: fullSpan,
		};
	}
	return {
		form: 'scalar',
		expr: {
			kind: 'binary',
			operator: isNeg ? '-' : '+',
			lhs: { kind: 'number', value: 0, raw: '0', span: signSpan },
			rhs: innerExpr,
			span: fullSpan,
		},
		bareSubject: null,
		span: fullSpan,
	};
}

function lowerMultiplicativeExpr(
	mulNode: CstNode,
	role: SubjectUsageRole,
	ctx: ScalarLoweringContext,
): LoweredExprValue {
	const opTokens = asCstTokens(mulNode.children.ops);
	const firstRole: SubjectUsageRole = opTokens.length > 0 ? 'scalar_operand' : role;
	const firstLowered = lowerUnaryScalarExpr(
		asCstNodes(mulNode.children.first)[0]!,
		firstRole,
		ctx,
	);
	if (opTokens.length === 0) return firstLowered;

	const restNodes = asCstNodes(mulNode.children.rest);
	let { expr: accExpr, span: accSpan } = coerceLoweredToScalar(firstLowered, ctx);
	for (let i = 0; i < opTokens.length; i++) {
		const rhsLowered = lowerUnaryScalarExpr(restNodes[i]!, 'scalar_operand', ctx);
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

export function lowerAdditiveExpr(
	addNode: CstNode,
	role: SubjectUsageRole,
	ctx: ScalarLoweringContext,
): LoweredExprValue {
	const opTokens = asCstTokens(addNode.children.ops);
	const firstRole: SubjectUsageRole = opTokens.length > 0 ? 'scalar_operand' : role;
	const firstLowered = lowerMultiplicativeExpr(
		asCstNodes(addNode.children.first)[0]!,
		firstRole,
		ctx,
	);
	if (opTokens.length === 0) return firstLowered;

	const restNodes = asCstNodes(addNode.children.rest);
	let { expr: accExpr, span: accSpan } = coerceLoweredToScalar(firstLowered, ctx);
	for (let i = 0; i < opTokens.length; i++) {
		const opTok = opTokens[i]!;
		const opSpan = tokenToSpan(opTok);
		const rhsLowered = lowerMultiplicativeExpr(restNodes[i]!, 'scalar_operand', ctx);
		const { expr: rhsExpr, span: rhsSpan } = coerceLoweredToScalar(rhsLowered, ctx);

		if (opTok.image === '-') {
			const hasSpaceBefore = opSpan.startOffset > accSpan.endOffset;
			const hasSpaceAfter = rhsSpan.startOffset > opSpan.endOffset;
			if (!hasSpaceBefore || !hasSpaceAfter) {
				const lhsSlice = ctx.input.slice(accSpan.startOffset, accSpan.endOffset).trim();
				const rhsSlice = ctx.input.slice(rhsSpan.startOffset, rhsSpan.endOffset).trim();
				ctx.diagnostics.push({
					code: 'SYNTAX_ERROR',
					severity: 'error',
					issue: 'Binary "-" requires surrounding spaces.',
					hint: `Surround binary "-" with spaces (e.g. "${lhsSlice} - ${rhsSlice}").`,
					span: mergeSpans(accSpan, rhsSpan),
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
