import {
	readUndelimitedLiquidTagName,
	scanRhizomeScriptCommentSpansInRange,
	scanRhizomeScriptQuerySpansInRange,
} from '@core/templates';
import type { FencedRhizomeBlock } from './rhizome-code-blocks';
import type { ResolvedEditorZone, TemplateDelimiterSpan } from './rhizome-editor-zone';

export const PAIRED_OUTER_BLOCK_TAGS: ReadonlySet<string> = new Set([
	'query',
	'if',
	'for',
	'capture',
	'heading',
	'callout',
	'block',
	'raw',
]);

export function makeInertZone(
	overrides?: Partial<Extract<ResolvedEditorZone, { readonly zone: 'inert' }>>,
): ResolvedEditorZone {
	return {
		zone: 'inert',
		enclosingBlock: null,
		touchingDelimiter: null,
		inRawBlock: false,
		inComment: false,
		inRhizomeScript: false,
		onClosingFence: false,
		...overrides,
	};
}

function isHashCommentTagAt(src: string, open: number): boolean {
	if (src[open] !== '{' || src[open + 1] !== '%') return false;
	let i = open + 2;
	if (src[i] === '-') i++;
	while (
		i < src.length &&
		(src[i] === ' ' || src[i] === '\t' || src[i] === '\n' || src[i] === '\r')
	) {
		i++;
	}
	return src[i] === '#';
}

export function scanLiquidDelimiter(
	src: string,
	open: number,
	closePair: '}}' | '%}',
	stopAtNextOpen: boolean,
): { readonly outerEnd: number; readonly innerEnd: number; readonly closed: boolean } {
	// LiquidJS `{% # ... %}` comments run unconditionally to the first `%}` without quote or nested-opener tracking.
	if (closePair === '%}' && isHashCommentTagAt(src, open)) {
		const closeIdx = src.indexOf('%}', open + 2);
		if (closeIdx !== -1) {
			return { outerEnd: closeIdx + 2, innerEnd: closeIdx, closed: true };
		}
		return { outerEnd: src.length, innerEnd: src.length, closed: false };
	}

	let quote: '"' | "'" | null = null;
	const c0 = closePair[0]!;
	const c1 = closePair[1]!;
	for (let i = open + 2; i < src.length; i++) {
		const ch = src[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === c0 && src[i + 1] === c1) {
			return { outerEnd: i + 2, innerEnd: i, closed: true };
		} else if (stopAtNextOpen && ch === '{' && (src[i + 1] === '{' || src[i + 1] === '%')) {
			return { outerEnd: i, innerEnd: i, closed: false };
		}
	}
	return { outerEnd: src.length, innerEnd: src.length, closed: false };
}

export function buildDelimiterSpan(
	src: string,
	blockBodyFrom: number,
	open: number,
	isTag: boolean,
	stopAtNextOpen: boolean,
): TemplateDelimiterSpan {
	const isHashComment = isTag && isHashCommentTagAt(src, open);
	const { outerEnd, innerEnd, closed } = scanLiquidDelimiter(
		src,
		open,
		isTag ? '%}' : '}}',
		stopAtNextOpen,
	);
	const leftTrim = src[open + 2] === '-';
	const rightTrim = closed && innerEnd > open + 2 && src[innerEnd - 1] === '-';
	const tagName = isHashComment
		? '#'
		: isTag
			? readUndelimitedLiquidTagName(src, open + 2, innerEnd) || null
			: null;
	return {
		kind: isTag ? 'tag' : 'output',
		tagName,
		from: blockBodyFrom + open,
		to: blockBodyFrom + outerEnd,
		innerFrom: blockBodyFrom + open + 2,
		innerTo: blockBodyFrom + innerEnd,
		closed,
		leftTrim,
		rightTrim,
		slice: src.slice(open, innerEnd),
	};
}

export function isRestOfBlockLineBlank(src: string, rel: number): boolean {
	for (let i = rel; i < src.length; i++) {
		const ch = src[i]!;
		if (ch === '\n' || ch === '\r') return true;
		if (ch !== ' ' && ch !== '\t') return false;
	}
	return true;
}

function isInsideQueryInlineComment(src: string, from: number, to: number, rel: number): boolean {
	let pos = from;
	while (pos < to) {
		const open = src.indexOf('{%', pos);
		if (open === -1 || open >= to) return false;
		const { outerEnd, innerEnd } = scanLiquidDelimiter(src, open, '%}', true);
		const tagName = isHashCommentTagAt(src, open)
			? '#'
			: readUndelimitedLiquidTagName(src, open + 2, innerEnd);
		if (tagName === '#' && rel > open && rel < Math.min(to, outerEnd)) {
			return true;
		}
		pos = Math.max(open + 2, outerEnd);
	}
	return false;
}

export function resolveOuterQueryCursor(
	block: FencedRhizomeBlock,
	src: string,
	open: number,
	q: {
		readonly headerStart: number;
		readonly headerEnd: number;
		readonly bodyStart: number;
		readonly bodyEnd: number;
		readonly closeStart: number | null;
	},
	rel: number,
): ResolvedEditorZone | 'advance' {
	const headerDelim = buildDelimiterSpan(src, block.bodyFrom, open, true, true);
	if (rel >= open + 2 && rel <= headerDelim.innerTo - block.bodyFrom) {
		return {
			zone: 'template-outer',
			enclosingBlock: block,
			delimiter: headerDelim,
			touchingDelimiter: headerDelim,
		};
	}
	if (q.closeStart === null && rel === q.headerEnd && isRestOfBlockLineBlank(src, rel)) {
		return {
			zone: 'template-outer',
			enclosingBlock: block,
			delimiter: null,
			touchingDelimiter: headerDelim,
		};
	}
	if (q.closeStart !== null && rel >= q.closeStart) {
		const closeDelim = buildDelimiterSpan(src, block.bodyFrom, q.closeStart, true, true);
		if (rel >= q.closeStart + 2 && rel <= closeDelim.innerTo - block.bodyFrom) {
			return {
				zone: 'template-outer',
				enclosingBlock: block,
				delimiter: closeDelim,
				touchingDelimiter: closeDelim,
			};
		}
		if (rel < closeDelim.to - block.bodyFrom) {
			return makeInertZone({ enclosingBlock: block, touchingDelimiter: closeDelim });
		}
		return 'advance';
	}
	if (rel >= q.bodyStart && rel <= q.bodyEnd) {
		if (isInsideQueryInlineComment(src, q.bodyStart, q.bodyEnd, rel)) {
			return makeInertZone({ enclosingBlock: block, inComment: true });
		}
		return {
			zone: 'query-body',
			enclosingBlock: block,
			inScript: false,
			bodyFrom: block.bodyFrom + q.bodyStart,
			bodyTo: block.bodyFrom + q.bodyEnd,
			slice: src.slice(q.bodyStart, rel),
			sliceStartOffset: block.bodyFrom + q.bodyStart,
		};
	}
	return makeInertZone({ enclosingBlock: block, touchingDelimiter: headerDelim });
}

export function resolveScriptTagCursor(
	block: FencedRhizomeBlock,
	src: string,
	open: number,
	prefixLen: number,
	rel: number,
): ResolvedEditorZone | 'advance' {
	const scriptDelim = buildDelimiterSpan(src, block.bodyFrom, open, true, false);
	const relOuterEnd = scriptDelim.to - block.bodyFrom;
	const relInnerEnd = scriptDelim.innerTo - block.bodyFrom;
	const prefixEndRel = open + prefixLen;
	const scriptBodyEnd = relInnerEnd - (scriptDelim.rightTrim ? 1 : 0);
	const bodyTail = src.slice(prefixEndRel, scriptBodyEnd);
	const isSingleLineHeaderOnly = !bodyTail.includes('\n') && bodyTail.trim().length === 0;

	if (
		rel >= open + 2 &&
		(rel <= prefixEndRel || (isSingleLineHeaderOnly && rel <= relInnerEnd))
	) {
		return {
			zone: 'template-outer',
			enclosingBlock: block,
			delimiter: scriptDelim,
			touchingDelimiter: scriptDelim,
		};
	}
	if (rel < open + 2 || (scriptDelim.closed && rel > relInnerEnd)) {
		if (scriptDelim.closed && rel === relOuterEnd) return 'advance';
		return makeInertZone({ enclosingBlock: block, touchingDelimiter: scriptDelim });
	}
	for (const sq of scanRhizomeScriptQuerySpansInRange(src, prefixEndRel, scriptBodyEnd)) {
		let queryBodyEnd = sq.bodyEnd;
		if (sq.closeStart !== null) {
			const nlBeforeClose = src.lastIndexOf('\n', sq.closeStart);
			if (nlBeforeClose > sq.headerEnd) {
				queryBodyEnd = src[nlBeforeClose - 1] === '\r' ? nlBeforeClose - 1 : nlBeforeClose;
			}
		}
		if (rel > sq.headerEnd && rel <= queryBodyEnd) {
			return {
				zone: 'query-body',
				enclosingBlock: block,
				inScript: true,
				bodyFrom: block.bodyFrom + sq.bodyStart,
				bodyTo: block.bodyFrom + queryBodyEnd,
				slice: src.slice(sq.bodyStart, rel),
				sliceStartOffset: block.bodyFrom + sq.bodyStart,
			};
		}
	}
	for (const [cs, ce] of scanRhizomeScriptCommentSpansInRange(src, prefixEndRel, scriptBodyEnd, {
		includeHashLines: true,
	})) {
		if (rel >= cs && rel <= ce) {
			return makeInertZone({
				enclosingBlock: block,
				inComment: true,
				inRhizomeScript: true,
			});
		}
	}
	const lastNl = src.lastIndexOf('\n', Math.max(prefixEndRel, rel - 1));
	const lineStart = lastNl === -1 || lastNl < prefixEndRel ? prefixEndRel : lastNl + 1;
	const nextNl = src.indexOf('\n', rel);
	const lineEnd =
		nextNl === -1 || nextNl > scriptBodyEnd
			? scriptBodyEnd
			: src[nextNl - 1] === '\r'
				? nextNl - 1
				: nextNl;
	return {
		zone: 'rhizome-script',
		enclosingBlock: block,
		tagFrom: scriptDelim.from,
		tagTo: scriptDelim.to,
		scriptBodyFrom: block.bodyFrom + prefixEndRel,
		scriptBodyTo: block.bodyFrom + scriptBodyEnd,
		closed: scriptDelim.closed,
		leftTrim: scriptDelim.leftTrim,
		rightTrim: scriptDelim.rightTrim,
		lineSlice: src.slice(lineStart, Math.max(lineStart, lineEnd)),
		lineStartOffset: block.bodyFrom + lineStart,
	};
}
