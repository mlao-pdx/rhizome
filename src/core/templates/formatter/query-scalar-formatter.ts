import type { CstElement, CstNode, IToken } from 'chevrotain';
import { LIQUID_INLINE_COMMENT_PATTERN } from '@core/search';
import { splitUncertainInterior } from '@core/uncertain';
import {
	DOC_HARDLINE,
	DOC_LINE,
	DOC_SOFTLINE,
	docConcat,
	docGroup,
	docIndent,
	docJoin,
	formatCanonicalClassifierInner,
	formatQueryQuotedLiteral,
	type FormatDoc,
} from './doc-printer';

export interface QueryCommentItem {
	readonly startOffset: number;
	readonly endOffset: number;
	readonly formatted: string;
	readonly blankLineBefore: boolean;
}

export interface QueryPrintEnv {
	readonly rawBody: string;
	readonly comments: readonly QueryCommentItem[];
	commentCursor: number;
}

export function countNewlinesBetween(
	rawBody: string,
	fromOffset: number,
	toOffset: number,
): number {
	let n = 0;
	for (let i = fromOffset; i < toOffset && i < rawBody.length; i++) {
		if (rawBody[i] === '\n') n++;
	}
	return n;
}

export function extractQueryComments(
	rawBody: string,
	indentSpaces: number,
): readonly QueryCommentItem[] {
	const items: QueryCommentItem[] = [];
	const re = new RegExp(LIQUID_INLINE_COMMENT_PATTERN.source, 'g');
	let m: RegExpExecArray | null;
	let prevEnd = 0;
	while ((m = re.exec(rawBody)) !== null) {
		const rawComment = m[0];
		const innerMatch = /^\{%(-?)\s*#([\s\S]*?)(-?)%\}$/.exec(rawComment);
		let formatted = rawComment;
		if (innerMatch) {
			const [, lTrim, body, rTrim] = innerMatch;
			if (!body!.includes('\n')) formatted = `{%${lTrim} # ${body!.trim()} ${rTrim}%}`;
			else {
				const pad = ' '.repeat(indentSpaces);
				const lines = body!
					.split(/\r?\n/)
					.map((ln, idx) => (idx === 0 ? ln.trimEnd() : `${pad}${ln.trim()}`));
				formatted = `{%${lTrim} #${lines.join('\n')}${rTrim}%}`;
			}
		}
		items.push({
			startOffset: m.index,
			endOffset: m.index + m[0].length,
			formatted,
			blankLineBefore: prevEnd > 0 && countNewlinesBetween(rawBody, prevEnd, m.index) >= 2,
		});
		prevEnd = m.index + m[0].length;
	}
	return items;
}

export function drainCommentsInRange(
	env: QueryPrintEnv,
	targetOffset: number,
	maxOffset: number,
	afterPrevEnd: number,
): { readonly docs: FormatDoc[]; readonly sawBlankLine: boolean } {
	const docs: FormatDoc[] = [];
	let prevEnd = afterPrevEnd;
	while (
		env.commentCursor < env.comments.length &&
		env.comments[env.commentCursor]!.startOffset < targetOffset &&
		env.comments[env.commentCursor]!.startOffset < maxOffset
	) {
		const c = env.comments[env.commentCursor++]!;
		if (prevEnd > 0 && countNewlinesBetween(env.rawBody, prevEnd, c.startOffset) >= 2) {
			docs.push(DOC_HARDLINE);
		}
		docs.push(c.formatted, DOC_HARDLINE);
		prevEnd = c.endOffset;
	}
	const sawBlankLine =
		prevEnd > 0 && countNewlinesBetween(env.rawBody, prevEnd, targetOffset) >= 2;
	return { docs, sawBlankLine };
}

function isCstToken(el: CstElement): el is IToken {
	return 'image' in el && !('children' in el);
}

export function asCstNodes(elems: readonly CstElement[] | undefined): CstNode[] {
	return elems ? elems.filter((el): el is CstNode => !isCstToken(el)) : [];
}

export function asCstTokens(elems: readonly CstElement[] | undefined): IToken[] {
	return elems ? elems.filter(isCstToken) : [];
}

export function firstStartOffset(node: CstNode): number {
	let min = Number.POSITIVE_INFINITY;
	for (const list of Object.values(node.children)) {
		for (const el of list) {
			const v = isCstToken(el) ? el.startOffset : firstStartOffset(el);
			if (v < min) min = v;
		}
	}
	return min;
}

export function lastEndOffset(node: CstNode): number {
	let max = 0;
	for (const list of Object.values(node.children)) {
		for (const el of list) {
			const v = isCstToken(el) ? (el.endOffset ?? el.startOffset) + 1 : lastEndOffset(el);
			if (v > max) max = v;
		}
	}
	return max;
}

function formatQueryUncertainImage(raw: string): string {
	const split = splitUncertainInterior(raw.slice(1, -1));
	if (!split.ok) return raw;
	const s = split.structure;
	if (s.arity === 1) return `~${s.lowRaw.trim()}~`;
	const lowPart = s.minRaw !== null ? `${s.minRaw.trim()}|${s.lowRaw.trim()}` : s.lowRaw.trim();
	const highPart =
		s.maxRaw !== null ? `${s.highRaw.trim()}|${s.maxRaw.trim()}` : s.highRaw.trim();
	return s.arity === 3 && s.likelyRaw !== null
		? `~${lowPart}, ${s.likelyRaw.trim()}, ${highPart}~`
		: `~${lowPart}, ${highPart}~`;
}

export function formatQueryDotPathImage(raw: string): string {
	const clsIdx = raw.indexOf('.(');
	if (clsIdx === -1 || !raw.endsWith(')')) return raw;
	return `${raw.slice(0, clsIdx)}.(${formatCanonicalClassifierInner(raw.slice(clsIdx + 2, -1))})`;
}

function formatSubjectCst(node: CstNode): string {
	const dotSel = asCstTokens(node.children.DotSelector)[0];
	if (dotSel) return formatQueryDotPathImage(dotSel.image);
	const dotPath = asCstTokens(node.children.DottedPath)[0];
	if (dotPath) return formatQueryDotPathImage(dotPath.image);
	return asCstTokens(node.children.Identifier)[0]?.image ?? '';
}

export function formatSearchArgCst(node: CstNode): string {
	const phrase = asCstTokens(node.children.phrase)[0];
	if (phrase) return formatQueryQuotedLiteral(phrase.image);
	const tag = asCstTokens(node.children.tag)[0];
	if (tag) return tag.image;
	const kwName = asCstTokens(node.children.kwName)[0]!;
	if (!asCstTokens(node.children.Colon)[0]) return kwName.image;
	const minus = asCstTokens(node.children.kwMinus)[0]?.image ?? '';
	const valTok =
		asCstTokens(node.children.kwBool)[0] ??
		asCstTokens(node.children.kwNumber)[0] ??
		asCstTokens(node.children.kwInvalidVal)[0];
	const valStr = valTok
		? valTok.image.startsWith('"') || valTok.image.startsWith("'")
			? formatQueryQuotedLiteral(valTok.image)
			: valTok.image
		: '';
	return `${kwName.image}: ${minus}${valStr}`;
}

export function formatAdditiveExprWith(
	node: CstNode,
	formatOrParen: (orNode: CstNode, maxOffset: number) => FormatDoc,
): FormatDoc {
	const formatScalarAtom = (atomNode: CstNode): FormatDoc => {
		const ch = atomNode.children;
		const paren = asCstNodes(ch.parenthesized)[0];
		if (paren) {
			const rparen = asCstTokens(paren.children.RParen)[0]!;
			const innerDoc = formatOrParen(
				asCstNodes(paren.children.orExpression)[0]!,
				rparen.startOffset,
			);
			return docGroup(
				docConcat(['(', docIndent(docConcat([DOC_SOFTLINE, innerDoc])), DOC_SOFTLINE, ')']),
			);
		}
		const arr = asCstNodes(ch.arrayLiteral)[0];
		if (arr) {
			const elems = [
				...asCstNodes(arr.children.firstElem),
				...asCstNodes(arr.children.restElems),
			];
			if (elems.length === 0) return '[]';
			const elemDocs = elems.map((el) => formatAdditiveExprWith(el, formatOrParen));
			return docGroup(
				docConcat([
					'[',
					docIndent(
						docConcat([DOC_SOFTLINE, docJoin(docConcat([',', DOC_LINE]), elemDocs)]),
					),
					DOC_SOFTLINE,
					']',
				]),
			);
		}
		const subj = asCstNodes(ch.subject)[0];
		if (subj) return formatSubjectCst(subj);
		const quoted = asCstTokens(ch.QuotedString)[0];
		if (quoted) return formatQueryQuotedLiteral(quoted.image);
		const unc = asCstTokens(ch.UncertainLiteral)[0];
		if (unc) return formatQueryUncertainImage(unc.image);
		const thisRef = asCstTokens(ch.ThisReference)[0];
		if (thisRef) return formatQueryDotPathImage(thisRef.image);
		const queryRef = asCstTokens(ch.QueryReference)[0];
		if (queryRef) return formatQueryDotPathImage(queryRef.image);

		const singleTok =
			asCstTokens(ch.NullKw)[0] ??
			asCstTokens(ch.BooleanLiteral)[0] ??
			asCstTokens(ch.DurationLiteral)[0] ??
			asCstTokens(ch.PercentLiteral)[0] ??
			asCstTokens(ch.NumberLiteral)[0] ??
			asCstTokens(ch.DateTimeLiteral)[0] ??
			asCstTokens(ch.RegexLiteral)[0] ??
			asCstTokens(ch.WikiLinkValue)[0] ??
			asCstTokens(ch.ImportReference)[0];
		return singleTok ? singleTok.image : '';
	};

	const formatUnary = (uNode: CstNode): FormatDoc => {
		const sign = asCstTokens(uNode.children.sign)[0];
		return sign
			? docConcat([sign.image, formatUnary(asCstNodes(uNode.children.operand)[0]!)])
			: formatScalarAtom(asCstNodes(uNode.children.atom)[0]!);
	};

	const formatRange = (rNode: CstNode): FormatDoc => {
		const lhs = formatUnary(asCstNodes(rNode.children.lhs)[0]!);
		if (!asCstTokens(rNode.children.DotDot)[0]) return lhs;
		return docConcat([lhs, '..', formatUnary(asCstNodes(rNode.children.rhs)[0]!)]);
	};

	const formatMult = (mNode: CstNode): FormatDoc => {
		const first = formatRange(asCstNodes(mNode.children.first)[0]!);
		const ops = asCstTokens(mNode.children.ops).sort((a, b) => a.startOffset - b.startOffset);
		const rest = asCstNodes(mNode.children.rest);
		if (ops.length === 0) return first;
		const parts: FormatDoc[] = [first];
		for (let i = 0; i < ops.length; i++) {
			parts.push(` ${ops[i]!.image} `, formatRange(rest[i]!));
		}
		return docConcat(parts);
	};

	const first = formatMult(asCstNodes(node.children.first)[0]!);
	const ops = asCstTokens(node.children.ops).sort((a, b) => a.startOffset - b.startOffset);
	const rest = asCstNodes(node.children.rest);
	if (ops.length === 0) return first;
	const parts: FormatDoc[] = [first];
	for (let i = 0; i < ops.length; i++) {
		parts.push(` ${ops[i]!.image} `, formatMult(rest[i]!));
	}
	return docConcat(parts);
}
