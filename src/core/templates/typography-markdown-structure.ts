import { scanHtmlAndMathRanges, scanUnifiedMarkdown } from '@core/scanner';

const THEMATIC_BREAK_LINE_RE = /^[ \t]{0,3}(?:(\*[ \t]*){3,}|(-[ \t]*){3,}|(_[ \t]*){3,})$/;
const ATX_HEADING_LINE_RE = /^[ \t]{0,3}#{1,6}(?:[ \t]+|$)/;
const GFM_TABLE_LINE_RE = /^[ \t]{0,3}\|.*\|[ \t]*$/;
const BLOCKQUOTE_LINE_RE = /^[ \t]{0,3}>/;
const LIST_ITEM_LINE_RE = /^[ \t]*([-*+]|\d+[.)])[ \t]+/;

type BlockLineKind =
	| 'blank'
	| 'frontmatter'
	| 'protected'
	| 'dinkus'
	| 'heading'
	| 'table'
	| 'blockquote'
	| 'list'
	| 'prose';

interface ClassifiedLine {
	readonly kind: BlockLineKind;
	readonly raw: string;
}

export function isStandaloneLineSpan(text: string, from: number, to: number): boolean {
	let b = from - 1;
	while (b >= 0 && (text[b] === ' ' || text[b] === '\t')) b--;
	if (b >= 0 && text[b] !== '\n' && text[b] !== '\r') return false;
	let a = to;
	while (a < text.length && (text[a] === ' ' || text[a] === '\t')) a++;
	return a >= text.length || text[a] === '\n' || text[a] === '\r';
}

function classifyUnprotectedLines(gap: string, out: ClassifiedLine[]): void {
	const lines = gap.replace(/\r\n|\r/g, '\n').split('\n');
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		if (line.trim().length === 0) {
			out.push({ kind: 'blank', raw: '' });
			continue;
		}
		const prevKind = out.length > 0 ? out[out.length - 1]!.kind : 'blank';
		const isSetextUnderline = prevKind === 'prose' && /^[ \t]{0,3}(?:=+|-+)[ \t]*$/.test(line);
		if (!isSetextUnderline && THEMATIC_BREAK_LINE_RE.test(line)) {
			out.push({ kind: 'dinkus', raw: '* * *' });
		} else if (ATX_HEADING_LINE_RE.test(line)) {
			out.push({ kind: 'heading', raw: line });
		} else if (GFM_TABLE_LINE_RE.test(line)) {
			out.push({ kind: 'table', raw: line });
		} else if (BLOCKQUOTE_LINE_RE.test(line)) {
			out.push({ kind: 'blockquote', raw: line });
		} else if (LIST_ITEM_LINE_RE.test(line)) {
			out.push({ kind: 'list', raw: line });
		} else {
			out.push({ kind: 'prose', raw: line });
		}
	}
}

/**
 * Normalizes standalone thematic breaks to `* * *` (stripping BOF, EOF, and heading-adjacent
 * orphans), inserts single blank lines around block structures (including fenced code blocks),
 * and preserves protected YAML/code/comment/math blocks byte-for-byte (including CRLF).
 */
export function normalizeTypographyMarkdownStructure(input: string): string {
	if (input.length === 0) return input;
	const lastNonEmptyLine = input.trimEnd().split(/\r?\n/).pop() ?? '';
	const hasTrailingNewline =
		/\r?\n$/.test(input) && !THEMATIC_BREAK_LINE_RE.test(lastNonEmptyLine);

	const scan = scanUnifiedMarkdown(input);
	const htmlMath = scanHtmlAndMathRanges(input, scan.excludedRanges);
	const protBlocks: Array<{
		readonly from: number;
		readonly to: number;
		readonly kind: 'frontmatter' | 'protected';
	}> = [];
	for (const ex of scan.excludedRanges) {
		if (ex.kind === 'frontmatter') {
			protBlocks.push({ from: ex.from, to: ex.to, kind: 'frontmatter' });
		} else if (ex.kind !== 'inline-code') {
			protBlocks.push({ from: ex.from, to: ex.to, kind: 'protected' });
		}
	}
	for (const hm of htmlMath) {
		const raw = input.slice(hm.from, hm.to);
		if (raw.includes('\n') && isStandaloneLineSpan(input, hm.from, hm.to)) {
			protBlocks.push({ from: hm.from, to: hm.to, kind: 'protected' });
		}
	}
	protBlocks.sort((a, b) => a.from - b.from);

	const classified: ClassifiedLine[] = [];
	let cursor = 0;
	for (const pb of protBlocks) {
		if (pb.from < cursor) continue;
		if (pb.from > cursor) {
			let gap = input.slice(cursor, pb.from);
			if (gap.endsWith('\r\n')) gap = gap.slice(0, -2);
			else if (gap.endsWith('\n') || gap.endsWith('\r')) gap = gap.slice(0, -1);
			if (gap.length > 0 || cursor > 0) classifyUnprotectedLines(gap, classified);
		}
		let rawBlock = input.slice(pb.from, pb.to);
		if (rawBlock.endsWith('\r\n')) rawBlock = rawBlock.slice(0, -2);
		else if (rawBlock.endsWith('\n') || rawBlock.endsWith('\r'))
			rawBlock = rawBlock.slice(0, -1);
		classified.push({ kind: pb.kind, raw: rawBlock });
		cursor = pb.to;
		if (input[cursor] === '\r' && input[cursor + 1] === '\n') cursor += 2;
		else if (input[cursor] === '\n' || input[cursor] === '\r') cursor += 1;
	}
	if (cursor < input.length) {
		classifyUnprotectedLines(input.slice(cursor), classified);
	}

	const withoutBlankRuns: ClassifiedLine[] = [];
	for (const item of classified) {
		if (item.kind === 'blank') {
			if (withoutBlankRuns.length === 0) continue;
			if (withoutBlankRuns[withoutBlankRuns.length - 1]!.kind === 'blank') continue;
		}
		if (item.kind === 'dinkus') {
			let prevNonBlank: BlockLineKind | null = null;
			for (let k = withoutBlankRuns.length - 1; k >= 0; k--) {
				if (withoutBlankRuns[k]!.kind !== 'blank') {
					prevNonBlank = withoutBlankRuns[k]!.kind;
					break;
				}
			}
			if (
				prevNonBlank === null ||
				prevNonBlank === 'frontmatter' ||
				prevNonBlank === 'dinkus' ||
				prevNonBlank === 'heading'
			) {
				continue;
			}
		}
		if (item.kind === 'heading') {
			let idx = withoutBlankRuns.length - 1;
			while (idx >= 0 && withoutBlankRuns[idx]!.kind === 'blank') idx--;
			if (idx >= 0 && withoutBlankRuns[idx]!.kind === 'dinkus') {
				withoutBlankRuns.length = idx;
				while (
					withoutBlankRuns.length > 0 &&
					withoutBlankRuns[withoutBlankRuns.length - 1]!.kind === 'blank'
				) {
					withoutBlankRuns.pop();
				}
				if (withoutBlankRuns.length > 0) {
					withoutBlankRuns.push({ kind: 'blank', raw: '' });
				}
			}
		}
		withoutBlankRuns.push(item);
	}

	while (withoutBlankRuns.length > 0) {
		const tail = withoutBlankRuns[withoutBlankRuns.length - 1]!.kind;
		if (tail === 'blank' || tail === 'dinkus') withoutBlankRuns.pop();
		else break;
	}

	const outLines: string[] = [];
	let prevEmittedKind: BlockLineKind | null = null;
	for (let i = 0; i < withoutBlankRuns.length; i++) {
		const cur = withoutBlankRuns[i]!;
		if (cur.kind === 'blank') {
			if (outLines.length > 0 && outLines[outLines.length - 1] !== '') {
				outLines.push('');
				prevEmittedKind = 'blank';
			}
			continue;
		}
		const needsBlankBefore =
			prevEmittedKind !== null &&
			prevEmittedKind !== 'blank' &&
			prevEmittedKind !== 'frontmatter' &&
			(cur.kind === 'heading' ||
				cur.kind === 'dinkus' ||
				cur.kind === 'protected' ||
				prevEmittedKind === 'heading' ||
				prevEmittedKind === 'dinkus' ||
				prevEmittedKind === 'protected' ||
				(cur.kind === 'table' && prevEmittedKind !== 'table') ||
				(prevEmittedKind === 'table' && cur.kind !== 'table') ||
				(cur.kind === 'blockquote' && prevEmittedKind !== 'blockquote') ||
				(prevEmittedKind === 'blockquote' && cur.kind !== 'blockquote') ||
				(cur.kind === 'list' && prevEmittedKind === 'prose') ||
				(cur.kind === 'prose' && prevEmittedKind === 'list'));

		if (needsBlankBefore && outLines[outLines.length - 1] !== '') {
			outLines.push('');
		}
		outLines.push(cur.raw);
		prevEmittedKind = cur.kind;
	}

	const joined = outLines.join('\n');
	return hasTrailingNewline && joined.length > 0 ? `${joined}\n` : joined;
}
