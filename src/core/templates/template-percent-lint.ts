import { buildPercentAdditionWarningCopy } from '@core/search';
import { TypeGuards, type TagToken, type Token } from 'liquidjs';
import { offsetRangeToSourceSpan, type QueryTagEnvironment } from './query-tag';
import { BRACKET_ORIG_INPUT_SYMBOL } from './target-path-dynamic';
import type { CodeBlockDiagnosticSpan } from './template-analyzer';
import { getExprPostfix } from './template-expr-operand-info';
import { PERCENT_TOKEN_SYMBOL, UncertainLiteralToken } from './uncertain-liquid-tokens';

export function resolveTagArgsSliceBaseOffset(
	tagToken: TagToken | undefined,
	sliceInput: string,
	sourceLength: number,
	argObj?: unknown,
): number {
	const origInput =
		argObj && typeof argObj === 'object'
			? ((argObj as Record<PropertyKey, unknown>)[BRACKET_ORIG_INPUT_SYMBOL] as
					string | undefined)
			: undefined;
	const effectiveSlice = typeof origInput === 'string' ? origInput : sliceInput;
	if (!tagToken || effectiveSlice.length === sourceLength) return 0;
	const rawTag = tagToken.input.slice(tagToken.begin, tagToken.end);
	const rel = rawTag.indexOf(effectiveSlice);
	return rel >= 0 ? tagToken.begin + rel : tagToken.begin;
}

function unwrapUnfilteredLeaf(tok: Token): Token {
	let cur = tok;
	while (TypeGuards.isFilteredValueToken(cur) && cur.filters.length === 0) {
		const pf = getExprPostfix(cur);
		if (pf.length !== 1 || pf[0] === cur) break;
		cur = pf[0]!;
	}
	return cur;
}

export function emitPercentAdditionStaticLint(
	opTok: Token,
	opStr: '+' | '-',
	lhsTok: Token,
	rhsTok: Token,
	source: string,
	out: CodeBlockDiagnosticSpan[],
	baseOffset = 0,
): void {
	const uL = unwrapUnfilteredLeaf(lhsTok);
	const uR = unwrapUnfilteredLeaf(rhsTok);
	const isPct = (u: Token): boolean =>
		(u as unknown as Record<PropertyKey, unknown>)[PERCENT_TOKEN_SYMBOL] === true ||
		(u instanceof UncertainLiteralToken && u.isPercentLiteral);
	const asLargeNum = (u: Token): string | null => {
		if (
			(u as unknown as Record<PropertyKey, unknown>)[PERCENT_TOKEN_SYMBOL] === true ||
			u instanceof UncertainLiteralToken
		) {
			return null;
		}
		const raw = u.getText().trim();
		if (!/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) return null;
		const val = Number(raw);
		return Number.isFinite(val) && Math.abs(val) > 1 ? raw : null;
	};
	const lNum = asLargeNum(uL);
	const rNum = asLargeNum(uR);
	const lPct = isPct(uL);
	const rPct = isPct(uR);
	if (!((lNum !== null && rPct) || (lPct && rNum !== null))) return;
	const numRaw = (lNum ?? rNum)!;
	const pctRaw = (lPct ? lhsTok : rhsTok).getText().trim();
	const fullRaw = `${lhsTok.getText().trim()} ${opStr} ${rhsTok.getText().trim()}`;
	const copy = buildPercentAdditionWarningCopy({
		fullRaw,
		numRaw,
		pctRaw,
		op: opStr,
		numOnLeft: lNum !== null,
	});
	const shift = baseOffset > 0 ? baseOffset : 0;
	const fullSpan = offsetRangeToSourceSpan(
		source,
		shift + Math.min(lhsTok.begin, opTok.begin),
		shift + Math.max(rhsTok.end, opTok.end),
	);
	out.push(
		Object.freeze({
			startOffset: fullSpan.startOffset,
			endOffset: fullSpan.endOffset,
			code: 'WARN_PERCENT_ADDITION',
			severity: 'warning',
			issue: copy.issue,
			hint: copy.hint,
			span: fullSpan,
		}),
	);
}

export function appendPercentAdditionWarningsFromSpans(
	spans: readonly CodeBlockDiagnosticSpan[],
	env: QueryTagEnvironment,
	file: string | null,
): void {
	for (const d of spans) {
		if (d.code !== 'WARN_PERCENT_ADDITION') continue;
		const dup = env.diagnostics.some(
			(existing) =>
				existing.code === d.code &&
				existing.file === file &&
				existing.span?.startOffset === d.span.startOffset,
		);
		if (dup) continue;
		env.diagnostics.push(
			Object.freeze({
				code: d.code,
				severity: d.severity,
				issue: d.issue,
				hint: d.hint,
				span: d.span,
				file,
			}),
		);
	}
}
