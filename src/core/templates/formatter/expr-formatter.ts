import { Expression, Tokenizer, TokenKind, TypeGuards, type ValueToken } from 'liquidjs';
import { EpistemicSpecToken, RegexLiteralValueToken } from '../liquid-4vl-tokens';
import {
	EMPTY_PARSED_ARG_LIST,
	parseArgListFromString,
	type ParsedArgList,
	type ParsedTargetPath,
	RHIZOME_PARSED_ARGS_SYMBOL,
} from '../rhizome-arg-parser';
import { ArrayLiteralToken } from '../rhizome-array-literal';
import { DurationLiteralToken, IsoDateLiteralToken } from '../rhizome-operators';
import {
	getRangeEvaluationCarrier,
	installTemporalTokenizerExtensions,
} from '../temporal-range-tokenizer';
import { PercentLiteralToken, UncertainLiteralToken } from '../uncertain-liquid-tokens';
import {
	DOC_LINE,
	DOC_SOFTLINE,
	docConcat,
	docGroup,
	docIndent,
	docJoin,
	formatLiquidQuotedToken,
	printFormatDoc,
	type FormatDoc,
} from './doc-printer';
import {
	formatInfixExpressionWith,
	formatPropertyAccessWith,
	formatTargetPathWith,
	formatUncertainLiteralWith,
	isGroupedParenthesizedToken,
	readExpressionInfixTokens,
} from './expr-atom-formatter';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

const SHAPING_PROJECTION_CONSTRUCTS: ReadonlySet<string> = new Set([
	'group',
	'cumulative',
	'pivot',
	'pick',
	'table',
	'list',
	'content',
	'frontmatter',
	'render',
	'layout',
]);

export function formatTargetPathText(tp: ParsedTargetPath): string {
	return formatTargetPathWith(tp, formatValueTokenFlat);
}

function formatArrayLiteralDoc(tok: ArrayLiteralToken): FormatDoc {
	if (tok.elements.length === 0) return '[]';
	const elemDocs = tok.elements.map((el) => formatValueTokenDoc(el, { nestedInParen: true }));
	return docGroup(
		docConcat([
			'[',
			docIndent(docConcat([DOC_SOFTLINE, docJoin(docConcat([',', DOC_LINE]), elemDocs)])),
			DOC_SOFTLINE,
			']',
		]),
	);
}

function formatInfixExpressionDoc(expr: Expression): FormatDoc {
	return formatInfixExpressionWith(expr, (sub, nested) =>
		formatValueTokenDoc(sub, { nestedInParen: nested }),
	);
}

function formatArgListDoc(
	args: ParsedArgList,
	constructName: string,
	inlinePrefix: string,
): FormatDoc {
	const totalCount = args.positional.length + args.named.length;
	if (totalCount === 0) return '';

	const itemDocs: FormatDoc[] = [];
	let projectionOrNamedCount = 0;

	for (const pos of args.positional) {
		const exprDoc = formatValueTokenDoc(pos.expr, { nestedInParen: false });
		const dirPart = pos.direction ? ` ${pos.direction}` : '';
		const asPart = pos.targetPath ? ` as ${formatTargetPathText(pos.targetPath)}` : '';
		if (pos.targetPath) projectionOrNamedCount++;
		itemDocs.push(docConcat([exprDoc, dirPart, asPart]));
	}
	for (const nam of args.named) {
		const exprDoc = formatValueTokenDoc(nam.expr, { nestedInParen: false });
		const asPart = nam.targetPath ? ` as ${formatTargetPathText(nam.targetPath)}` : '';
		projectionOrNamedCount++;
		itemDocs.push(docConcat([`${nam.key}: `, exprDoc, asPart]));
	}

	let forceArgBreak = false;
	if (
		SHAPING_PROJECTION_CONSTRUCTS.has(constructName) &&
		totalCount >= 2 &&
		projectionOrNamedCount >= 1
	) {
		const flatProbe = printFormatDoc(docJoin(', ', itemDocs), 1000, 0, 0);
		if (flatProbe.includes('\n') || flatProbe.length + inlinePrefix.length > 42) {
			forceArgBreak = true;
		}
	}

	if (totalCount === 1 && !forceArgBreak) {
		return docConcat([inlinePrefix === ':' ? ': ' : ' ', itemDocs[0]!]);
	}
	if (inlinePrefix === ':') {
		return docGroup(
			docConcat([
				':',
				docIndent(docConcat([DOC_LINE, docJoin(docConcat([',', DOC_LINE]), itemDocs)])),
			]),
			forceArgBreak,
		);
	}
	return docGroup(
		docIndent(docConcat([DOC_LINE, docJoin(docConcat([',', DOC_LINE]), itemDocs)])),
		forceArgBreak,
	);
}

function formatSingleFilterStageDoc(filter: LiquidFilterToken): {
	readonly doc: FormatDoc;
	readonly hasMultiArgShaping: boolean;
} {
	const args: ParsedArgList =
		(filter as LiquidFilterToken & { [RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList })[
			RHIZOME_PARSED_ARGS_SYMBOL
		] ?? EMPTY_PARSED_ARG_LIST;
	const isColonlessSort = Boolean((args as { colonless?: boolean }).colonless);
	const totalArgs = args.positional.length + args.named.length;
	const hasMultiArgShaping = SHAPING_PROJECTION_CONSTRUCTS.has(filter.name) && totalArgs >= 2;

	if (totalArgs === 0) return { doc: `| ${filter.name}`, hasMultiArgShaping: false };
	const sep = isColonlessSort ? ' ' : ':';
	return {
		doc: docConcat([`| ${filter.name}`, formatArgListDoc(args, filter.name, sep)]),
		hasMultiArgShaping,
	};
}

function formatFilteredPipelineBodyDoc(
	initial: Expression,
	filters: readonly LiquidFilterToken[],
	nestedInParen: boolean,
): { readonly doc: FormatDoc; readonly forceOuterBreak: boolean } {
	const headDoc = formatInfixExpressionDoc(initial);
	if (filters.length === 0) return { doc: headDoc, forceOuterBreak: false };

	const stageInfos = filters.map(formatSingleFilterStageDoc);
	const anyShaping = stageInfos.some((s) => s.hasMultiArgShaping);
	const headHasBinaryOp = readExpressionInfixTokens(initial).some(TypeGuards.isOperatorToken);

	let forceBreak = filters.length >= 3 || anyShaping;
	if (!forceBreak && nestedInParen && filters.length >= 2) {
		const flatCandidate = printFormatDoc(
			docConcat([
				headDoc,
				' ',
				docJoin(
					' ',
					stageInfos.map((s) => s.doc),
				),
			]),
			1000,
			0,
			0,
		);
		if (headHasBinaryOp || flatCandidate.includes('\n') || flatCandidate.length > 30) {
			forceBreak = true;
		}
	}

	const stagesDoc = docConcat(stageInfos.flatMap((s) => [DOC_LINE, s.doc]));
	const bodyDoc = nestedInParen
		? docConcat([headDoc, stagesDoc])
		: docConcat([headDoc, docIndent(stagesDoc)]);

	return { doc: docGroup(bodyDoc, forceBreak), forceOuterBreak: forceBreak };
}

export function formatValueTokenDoc(
	tok: ValueToken,
	ctx: { readonly nestedInParen: boolean } = { nestedInParen: false },
): FormatDoc {
	const rangeCarrier = getRangeEvaluationCarrier(tok);
	if (rangeCarrier) {
		const inner = docConcat([
			formatValueTokenDoc(rangeCarrier.lhsToken as ValueToken, { nestedInParen: true }),
			'..',
			formatValueTokenDoc(rangeCarrier.rhsToken as ValueToken, { nestedInParen: true }),
		]);
		return rangeCarrier.isParenthesized ? docConcat(['(', inner, ')']) : inner;
	}
	if (tok instanceof ArrayLiteralToken) return formatArrayLiteralDoc(tok);
	if (tok instanceof UncertainLiteralToken) {
		return formatUncertainLiteralWith(tok, formatValueTokenFlat);
	}
	if (tok instanceof IsoDateLiteralToken) return tok.rawIso.trim();
	if (
		tok instanceof DurationLiteralToken ||
		tok instanceof PercentLiteralToken ||
		tok instanceof RegexLiteralValueToken
	) {
		return tok.getText().trim();
	}
	if (tok instanceof EpistemicSpecToken) return tok.spec.state;
	if (TypeGuards.isQuotedToken(tok)) return formatLiquidQuotedToken(tok);
	if (TypeGuards.isNumberToken(tok) || TypeGuards.isLiteralToken(tok)) {
		return tok.getText().trim();
	}
	if (TypeGuards.isRangeToken(tok)) {
		return docConcat([
			'(',
			formatValueTokenDoc(tok.lhs, { nestedInParen: true }),
			'..',
			formatValueTokenDoc(tok.rhs, { nestedInParen: true }),
			')',
		]);
	}
	if (TypeGuards.isPropertyAccessToken(tok)) {
		return formatPropertyAccessWith(tok, (sub, nested) =>
			formatValueTokenDoc(sub, { nestedInParen: nested }),
		);
	}
	if (tok.kind === TokenKind.Word) {
		return tok.getText().trim();
	}

	const fv = tok as ValueToken & {
		readonly initial?: Expression;
		readonly filters?: readonly LiquidFilterToken[];
	};
	if (!fv.initial) {
		return tok.getText().trim();
	}
	if (isGroupedParenthesizedToken(tok) && (!fv.filters || fv.filters.length === 0)) {
		const infixToks = readExpressionInfixTokens(fv.initial);
		if (
			infixToks.length === 1 &&
			(getRangeEvaluationCarrier(infixToks[0])?.isParenthesized ||
				(infixToks[0] !== tok && isGroupedParenthesizedToken(infixToks[0] as ValueToken)))
		) {
			return formatValueTokenDoc(infixToks[0] as ValueToken, { nestedInParen: true });
		}
		const { doc: innerDoc, forceOuterBreak } = formatFilteredPipelineBodyDoc(
			fv.initial,
			[],
			true,
		);
		return docGroup(
			docConcat(['(', docIndent(docConcat([DOC_SOFTLINE, innerDoc])), DOC_SOFTLINE, ')']),
			forceOuterBreak,
		);
	}
	if (isGroupedParenthesizedToken(tok) && fv.filters && fv.filters.length > 0) {
		const lastFilter = fv.filters[fv.filters.length - 1]! as unknown as { end?: number };
		if (typeof lastFilter.end === 'number' && lastFilter.end < tok.end) {
			const { doc: innerDoc, forceOuterBreak } = formatFilteredPipelineBodyDoc(
				fv.initial,
				fv.filters,
				true,
			);
			return docGroup(
				docConcat(['(', docIndent(docConcat([DOC_SOFTLINE, innerDoc])), DOC_SOFTLINE, ')']),
				forceOuterBreak,
			);
		}
	}

	return formatFilteredPipelineBodyDoc(fv.initial, fv.filters ?? [], ctx.nestedInParen).doc;
}

function formatValueTokenFlat(tok: ValueToken): string {
	return printFormatDoc(formatValueTokenDoc(tok, { nestedInParen: true }), 10_000, 0, 0);
}

export function formatFilteredExprStringDoc(
	rawExpr: string,
	options?: { readonly nestedInParen?: boolean; readonly file?: string },
): { readonly doc: FormatDoc; readonly forceOuterBreak: boolean } {
	installTemporalTokenizerExtensions();
	const tok = new Tokenizer(rawExpr, {}, options?.file).readFilteredValue() as ValueToken & {
		readonly initial: Expression;
		readonly filters: readonly LiquidFilterToken[];
	};
	if (isGroupedParenthesizedToken(tok)) {
		const lastFilter =
			tok.filters && tok.filters.length > 0
				? (tok.filters[tok.filters.length - 1] as unknown as { end?: number })
				: null;
		const wrappedWholeExpr =
			!lastFilter || (typeof lastFilter.end === 'number' && lastFilter.end < tok.end);
		if (wrappedWholeExpr) {
			return {
				doc: formatValueTokenDoc(tok, { nestedInParen: Boolean(options?.nestedInParen) }),
				forceOuterBreak: false,
			};
		}
	}
	return formatFilteredPipelineBodyDoc(
		tok.initial,
		tok.filters ?? [],
		Boolean(options?.nestedInParen),
	);
}

export function formatTagArgListStringDoc(
	rawArgs: string,
	tagName: string,
	file?: string,
): FormatDoc {
	return formatArgListDoc(parseArgListFromString(rawArgs, file), tagName, ' ');
}
