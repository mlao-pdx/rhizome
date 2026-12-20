import type { CstNode, IToken } from 'chevrotain';
import { splitUncertainInterior } from '../uncertain/uncertain-syntax';
import { formatLexError, formatParseError, offsetToSpan } from './parser-diagnostics';
import { SearchParser } from './parser';
import {
	coerceLoweredToScalar,
	lowerAdditiveExpr,
	type LoweredExprValue,
	type ScalarLoweringContext,
} from './scalar-expr-lowering';
import { SearchLexer } from './tokens';
import type { QueryScalarExpr, QueryUncertainExpr, SourceSpan } from './types';

const innerEndpointParser = new SearchParser();

function shiftSpan(
	span: SourceSpan | null | undefined,
	baseOffset: number,
	fullInput: string,
): SourceSpan | null {
	if (!span) return null;
	return offsetToSpan(
		fullInput,
		baseOffset + span.startOffset,
		Math.max(1, span.endOffset - span.startOffset),
	);
}

function shiftScalarExprSpans(
	expr: QueryScalarExpr,
	baseOffset: number,
	fullInput: string,
): QueryScalarExpr {
	const shifted = expr.span
		? (shiftSpan(expr.span, baseOffset, fullInput) ?? expr.span)
		: undefined;
	switch (expr.kind) {
		case 'binary':
			return {
				...expr,
				lhs: shiftScalarExprSpans(expr.lhs, baseOffset, fullInput),
				rhs: shiftScalarExprSpans(expr.rhs, baseOffset, fullInput),
				...(shifted ? { span: shifted } : {}),
			};
		case 'range':
			return {
				...expr,
				lhs: shiftScalarExprSpans(expr.lhs, baseOffset, fullInput),
				rhs: shiftScalarExprSpans(expr.rhs, baseOffset, fullInput),
				...(shifted ? { span: shifted } : {}),
			};
		case 'array':
			return {
				...expr,
				elements: expr.elements.map((e) => shiftScalarExprSpans(e, baseOffset, fullInput)),
				...(shifted ? { span: shifted } : {}),
			};
		case 'uncertain':
			return {
				...expr,
				minExpr: expr.minExpr
					? shiftScalarExprSpans(expr.minExpr, baseOffset, fullInput)
					: null,
				lowExpr: shiftScalarExprSpans(expr.lowExpr, baseOffset, fullInput),
				likelyExpr: expr.likelyExpr
					? shiftScalarExprSpans(expr.likelyExpr, baseOffset, fullInput)
					: null,
				highExpr: shiftScalarExprSpans(expr.highExpr, baseOffset, fullInput),
				maxExpr: expr.maxExpr
					? shiftScalarExprSpans(expr.maxExpr, baseOffset, fullInput)
					: null,
				...(shifted ? { span: shifted } : {}),
			};
		default:
			return shifted ? { ...expr, span: shifted } : expr;
	}
}

function parseInnerEndpointExpr(
	rawEndpoint: string,
	endpointBaseOffset: number,
	outerSpan: SourceSpan,
	ctx: ScalarLoweringContext,
): QueryScalarExpr | null {
	const lex = SearchLexer.tokenize(rawEndpoint);
	if (lex.errors.length > 0) {
		for (const e of lex.errors) {
			const diag = formatLexError(rawEndpoint, e);
			ctx.diagnostics.push({
				...diag,
				span: shiftSpan(diag.span, endpointBaseOffset, ctx.input) ?? outerSpan,
			});
		}
		return null;
	}
	if (lex.tokens.length === 0) {
		ctx.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: 'Empty endpoint in uncertain range.',
			hint: "Provide values for every bound in '~low, high~'.",
			span: outerSpan,
		});
		return null;
	}

	innerEndpointParser.input = lex.tokens;
	const addCst: CstNode = innerEndpointParser.additiveExpr();
	if (innerEndpointParser.errors.length > 0) {
		for (const e of innerEndpointParser.errors) {
			const diag = formatParseError(e, lex.tokens, rawEndpoint);
			ctx.diagnostics.push({
				...diag,
				span: shiftSpan(diag.span, endpointBaseOffset, ctx.input) ?? outerSpan,
			});
		}
		return null;
	}
	if (lex.tokens.length > 0) {
		// Ensure all tokens were consumed by additiveExpr
		let maxConsumedEnd = -1;
		const collectMaxEnd = (node: CstNode): void => {
			for (const elems of Object.values(node.children)) {
				for (const el of elems) {
					if ('children' in el) collectMaxEnd(el);
					else {
						const end = el.endOffset ?? el.startOffset;
						if (end > maxConsumedEnd) maxConsumedEnd = end;
					}
				}
			}
		};
		collectMaxEnd(addCst);
		const lastTok = lex.tokens[lex.tokens.length - 1]!;
		if ((lastTok.endOffset ?? lastTok.startOffset) > maxConsumedEnd) {
			ctx.diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Invalid endpoint expression "${rawEndpoint}" inside uncertain literal.`,
				hint: 'Endpoints must be scalar numbers, percentages, durations, dates, or parenthesized arithmetic expressions.',
				span: outerSpan,
			});
			return null;
		}
	}

	const innerDiags: typeof ctx.diagnostics = [];
	const innerCtx: ScalarLoweringContext = {
		input: rawEndpoint,
		diagnostics: innerDiags,
		getActiveCollection: () => ctx.getActiveCollection(),
		nextUncertainOrdinal: () => ctx.nextUncertainOrdinal(),
		lowerParenthesizedOr: (orNode, pSpan) => {
			// Re-parse inner `( ... )` as additive scalar expression
			const innerSlice = rawEndpoint.slice(pSpan.startOffset + 1, pSpan.endOffset - 1);
			const sub = parseInnerEndpointExpr(
				innerSlice,
				endpointBaseOffset + pSpan.startOffset + 1,
				outerSpan,
				ctx,
			);
			if (!sub) {
				return {
					form: 'scalar',
					expr: { kind: 'null', span: pSpan },
					bareSubject: null,
					span: pSpan,
				};
			}
			void orNode;
			return { form: 'scalar', expr: sub, bareSubject: null, span: pSpan };
		},
	};

	const lowered = lowerAdditiveExpr(addCst, 'scalar_operand', innerCtx);
	for (const d of innerDiags) {
		ctx.diagnostics.push({
			...d,
			span: shiftSpan(d.span, endpointBaseOffset, ctx.input) ?? outerSpan,
		});
	}
	const coerced = coerceLoweredToScalar(lowered, innerCtx);
	if (innerDiags.length > innerCtx.diagnostics.length) {
		// unreachable
	}
	for (const d of innerCtx.diagnostics.slice(innerDiags.length)) {
		ctx.diagnostics.push({
			...d,
			span: shiftSpan(d.span, endpointBaseOffset, ctx.input) ?? outerSpan,
		});
	}
	return shiftScalarExprSpans(coerced.expr, endpointBaseOffset, ctx.input);
}

/**
 * Lowers an `UncertainLiteral` token (`~...~`) into a `QueryUncertainExpr` AST node,
 * validating outer structure, single-item `%` event rules, and inner endpoint expressions.
 */
export function lowerUncertainLiteralToken(
	uncTok: IToken,
	outerSpan: SourceSpan,
	ctx: ScalarLoweringContext,
): LoweredExprValue {
	const raw = uncTok.image;
	const interior = raw.slice(1, -1);
	const exprOrdinal = ctx.nextUncertainOrdinal();
	const split = splitUncertainInterior(interior);
	if (!split.ok) {
		ctx.diagnostics.push({
			code: 'SYNTAX_ERROR',
			severity: 'error',
			issue: split.message,
			hint: split.hint,
			span: outerSpan,
		});
		return {
			form: 'scalar',
			expr: { kind: 'null', span: outerSpan },
			bareSubject: null,
			span: outerSpan,
		};
	}

	const { structure } = split;
	const interiorStartOffset = uncTok.startOffset + 1;

	const locateSubOffset = (sub: string, searchFrom: number): number => {
		const idx = interior.indexOf(sub, searchFrom);
		return interiorStartOffset + (idx >= 0 ? idx : 0);
	};

	if (structure.arity === 1) {
		const subOff = locateSubOffset(structure.lowRaw, 0);
		const lowExpr = parseInnerEndpointExpr(structure.lowRaw, subOff, outerSpan, ctx);
		if (!lowExpr) {
			return {
				form: 'scalar',
				expr: { kind: 'null', span: outerSpan },
				bareSubject: null,
				span: outerSpan,
			};
		}
		if (lowExpr.kind !== 'number' || !lowExpr.isPercent) {
			ctx.diagnostics.push({
				code: 'SYNTAX_ERROR',
				severity: 'error',
				issue: `Single-value uncertain literal "${raw}" requires a percentage ('~42%~') or a range ('~low, high~').`,
				hint: "Write '~42%~' for a percentage probability, or '~low, high~' / '~low, likely, high~' for a 90% calibrated range.",
				span: outerSpan,
			});
			return {
				form: 'scalar',
				expr: { kind: 'null', span: outerSpan },
				bareSubject: null,
				span: outerSpan,
			};
		}
		if (lowExpr.value < 0 || lowExpr.value > 1) {
			ctx.diagnostics.push({
				code: 'ERROR_TYPE_MISMATCH',
				severity: 'error',
				issue: `Probability "${structure.lowRaw}" in "${raw}" must be between 0% and 100%.`,
				hint: "Write a percentage between '~0%~' and '~100%~'.",
				span: outerSpan,
			});
		}
		const node: QueryUncertainExpr = {
			kind: 'uncertain',
			arity: 1,
			isPercentEvent: true,
			minExpr: null,
			lowExpr,
			likelyExpr: null,
			highExpr: lowExpr,
			maxExpr: null,
			exprOrdinal,
			raw,
			span: outerSpan,
		};
		return { form: 'scalar', expr: node, bareSubject: null, span: outerSpan };
	}

	let cursor = 0;
	const parseOptional = (rawPart: string | null): QueryScalarExpr | null => {
		if (rawPart === null) return null;
		const idx = interior.indexOf(rawPart, cursor);
		if (idx >= 0) cursor = idx + rawPart.length;
		return parseInnerEndpointExpr(
			rawPart,
			interiorStartOffset + Math.max(0, idx),
			outerSpan,
			ctx,
		);
	};

	const minExpr = parseOptional(structure.minRaw);
	const lowExpr = parseOptional(structure.lowRaw) ?? { kind: 'null', span: outerSpan };
	const likelyExpr = parseOptional(structure.likelyRaw);
	const highExpr = parseOptional(structure.highRaw) ?? { kind: 'null', span: outerSpan };
	const maxExpr = parseOptional(structure.maxRaw);

	const allParts = [minExpr, lowExpr, likelyExpr, highExpr, maxExpr].filter(
		(e): e is QueryScalarExpr => e !== null,
	);
	if (allParts.some((e) => e.kind === 'uncertain' || e.kind === 'range' || e.kind === 'array')) {
		ctx.diagnostics.push({
			code: 'ERROR_TYPE_MISMATCH',
			severity: 'error',
			issue: `Endpoints inside "${raw}" must be scalar expressions, not nested ranges or arrays.`,
			hint: 'Use scalar numbers, percentages, durations, or dates for uncertain endpoints.',
			span: outerSpan,
		});
	}

	const node: QueryUncertainExpr = {
		kind: 'uncertain',
		arity: structure.arity,
		isPercentEvent: false,
		minExpr,
		lowExpr,
		likelyExpr,
		highExpr,
		maxExpr,
		exprOrdinal,
		raw,
		span: outerSpan,
	};
	return { form: 'scalar', expr: node, bareSubject: null, span: outerSpan };
}
