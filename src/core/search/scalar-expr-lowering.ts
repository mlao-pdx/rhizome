import type { CstNode } from 'chevrotain';
import type { ObjectCollectionName } from './collection-schema';
import { decodeQuotedString, decodeRegexLiteral } from './literals';
import { lowerAdditiveExprCst, lowerArrayLiteralCst } from './scalar-expr-precedence-lowering';
import {
	lowerImportRefAtom,
	lowerQueryRefAtom,
	lowerThisRefAtom,
	lowerWikiLinkAtom,
} from './scalar-ref-lowering';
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
	QueryScalarExpr,
	QuerySubjectAST,
	SearchAST,
	SearchDiagnostic,
	SourceSpan,
} from './types';
import { lowerUncertainLiteralToken } from './uncertain-literal-lowering';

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
	nextUncertainOrdinal(): number;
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

	const arrayNode = asCstNodes(ch.arrayLiteral)[0];
	if (arrayNode) {
		return lowerArrayLiteralCst(arrayNode, ctx, lowerAdditiveExpr);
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

	const uncTok = asCstTokens(ch.UncertainLiteral)[0];
	if (uncTok) {
		return lowerUncertainLiteralToken(uncTok, tokenToSpan(uncTok), ctx);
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

	const pctTok = asCstTokens(ch.PercentLiteral)[0];
	if (pctTok) {
		const span = tokenToSpan(pctTok);
		const numPart = Number(pctTok.image.slice(0, -1));
		if (!Number.isFinite(numPart)) {
			diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Percent literal "${pctTok.image}" is out of range.`,
				hint: null,
				span,
			});
		}
		const scaled = Number.isFinite(numPart) ? numPart / 100 : 0;
		return {
			form: 'scalar',
			expr: {
				kind: 'number',
				value: scaled === 0 ? 0 : scaled,
				isPercent: true,
				raw: pctTok.image,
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
	if (wikiTok) return lowerWikiLinkAtom(wikiTok, ctx);

	const thisTok = asCstTokens(ch.ThisReference)[0];
	if (thisTok) return lowerThisRefAtom(thisTok, ctx);

	const importTok = asCstTokens(ch.ImportReference)[0];
	if (importTok) return lowerImportRefAtom(importTok, ctx);

	return lowerQueryRefAtom(asCstTokens(ch.QueryReference)[0]!, ctx);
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
				...(innerExpr.isPercent ? { isPercent: true } : {}),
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

export function lowerAdditiveExpr(
	addNode: CstNode,
	role: SubjectUsageRole,
	ctx: ScalarLoweringContext,
): LoweredExprValue {
	return lowerAdditiveExprCst(addNode, role, ctx, lowerUnaryScalarExpr);
}
