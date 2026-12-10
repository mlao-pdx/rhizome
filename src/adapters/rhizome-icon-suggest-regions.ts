import { Text } from '@codemirror/state';
import type { Editor, EditorPosition } from 'obsidian';
import {
	maskQueryBlockBodies,
	readUndelimitedLiquidTagName,
	scanLiquidRawBlockEnd,
	scanRhizomeScriptCommentSpansInRange,
} from '@core/templates';
import { findRhizomeCodeBlocks } from './codemirror/rhizome-code-blocks';
import { getCachedRhizomeInlineSpans } from './codemirror/rhizome-inline-spans';
import { classifyMarkdownLines, splitTableCellRanges } from './codemirror/rhizome-markdown-context';

export type ActiveIconRegion =
	| { readonly kind: 'blocked' }
	| { readonly kind: 'prose'; readonly isTableRow: boolean }
	| {
			readonly kind: 'liquid';
			readonly slice: string;
			readonly sliceStartOffset: number;
			readonly unescapePipes: boolean;
			readonly inScript: boolean;
	  };

export function getEditorTextDoc(editor: Editor, cursorLine: number): Text {
	const cmDoc = (
		editor as unknown as { readonly cm?: { readonly state?: { readonly doc?: Text } } }
	).cm?.state?.doc;
	if (cmDoc !== undefined) {
		return cmDoc;
	}
	const count =
		typeof editor.lineCount === 'function'
			? editor.lineCount()
			: editor.getValue().split('\n').length;
	const cap = Math.min(count, Math.max(cursorLine + 64, 200));
	const rawLines: string[] = new Array<string>(cap);
	for (let i = 0; i < cap; i++) rawLines[i] = editor.getLine(i) ?? '';
	return Text.of(rawLines);
}

function readDocPrefixLines(doc: Text, limit: number): string[] {
	const n = Math.min(doc.lines, limit);
	const out: string[] = new Array<string>(n);
	for (let i = 0; i < n; i++) {
		out[i] = doc.line(i + 1).text;
	}
	return out;
}

export function offsetToEditorPos(doc: Text, offset: number): EditorPosition {
	const clamped = Math.max(0, Math.min(doc.length, offset));
	const lineObj = doc.lineAt(clamped);
	return { line: lineObj.number - 1, ch: clamped - lineObj.from };
}

function skipLiquidDelimitedEnd(text: string, open: number, closePair: '}}' | '%}'): number {
	let quote: '"' | "'" | null = null;
	const c0 = closePair[0]!;
	const c1 = closePair[1]!;
	for (let i = open + 2; i < text.length; i++) {
		const ch = text[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === c0 && text[i + 1] === c1) return i + 2;
	}
	return text.length;
}

export function resolveActiveIconRegion(
	doc: Text,
	cursorOffset: number,
	cursorLine: number,
	cursorCh: number,
): ActiveIconRegion {
	for (const b of findRhizomeCodeBlocks(doc, cursorOffset, cursorOffset)) {
		if (cursorOffset < b.bodyFrom || cursorOffset > b.bodyTo) continue;
		const rel = cursorOffset - b.bodyFrom;
		const masked = maskQueryBlockBodies(b.source);
		let pos = 0;
		while (pos < masked.length) {
			const nextOut = masked.indexOf('{{', pos);
			const nextTag = masked.indexOf('{%', pos);
			if (nextOut === -1 && nextTag === -1) break;
			if (nextOut !== -1 && (nextTag === -1 || nextOut < nextTag)) {
				const outerEnd = skipLiquidDelimitedEnd(masked, nextOut, '}}');
				const innerEnd = masked.endsWith('}}', outerEnd) ? outerEnd - 2 : outerEnd;
				if (rel >= nextOut + 2 && rel <= innerEnd) {
					return {
						kind: 'liquid',
						slice: masked.slice(nextOut, outerEnd),
						sliceStartOffset: b.bodyFrom + nextOut,
						unescapePipes: false,
						inScript: false,
					};
				}
				pos = outerEnd;
				continue;
			}
			const open = nextTag;
			const outerEnd = skipLiquidDelimitedEnd(masked, open, '%}');
			const innerEnd = masked.endsWith('%}', outerEnd) ? outerEnd - 2 : outerEnd;
			const tagName = readUndelimitedLiquidTagName(masked, open + 2, innerEnd);
			if (tagName === 'raw') {
				const rawEnd = scanLiquidRawBlockEnd(masked, open) ?? masked.length;
				if (rel >= open && rel <= rawEnd) return { kind: 'blocked' };
				pos = rawEnd;
				continue;
			}
			if (tagName === '#' || tagName === 'query' || tagName === 'endquery') {
				if (rel >= open && rel <= outerEnd) return { kind: 'blocked' };
				pos = outerEnd;
				continue;
			}
			if (tagName === 'rhizome') {
				const hdr = /^\{%-?\s*rhizome/.exec(masked.slice(open, innerEnd));
				const inlineInnerStart = open + (hdr ? hdr[0].length : 2);
				const inlineInnerEnd = masked[innerEnd - 1] === '-' ? innerEnd - 1 : innerEnd;
				const isBlockForm =
					masked.slice(inlineInnerStart, inlineInnerEnd).trim().length === 0;
				let bodyStart = inlineInnerStart;
				let bodyEnd = inlineInnerEnd;
				let advanceTo = outerEnd;
				if (isBlockForm) {
					const endTagMatch = /\{%-?\s*endrhizome\b[\s\S]*?%\}/.exec(
						masked.slice(outerEnd),
					);
					bodyStart = outerEnd;
					bodyEnd = endTagMatch ? outerEnd + endTagMatch.index : masked.length;
					advanceTo = endTagMatch
						? outerEnd + endTagMatch.index + endTagMatch[0].length
						: masked.length;
				}
				if (rel >= open && rel <= advanceTo) {
					if (rel < bodyStart || rel > bodyEnd) return { kind: 'blocked' };
					const comments = scanRhizomeScriptCommentSpansInRange(
						masked,
						bodyStart,
						bodyEnd,
						{ includeHashLines: true },
					);
					if (comments.some(([s, e]) => rel >= s && rel <= e)) {
						return { kind: 'blocked' };
					}
					const chars = masked.slice(bodyStart, bodyEnd).split('');
					for (const [s, e] of comments) {
						for (let k = Math.max(bodyStart, s); k < Math.min(bodyEnd, e); k++) {
							if (chars[k - bodyStart] !== '\n' && chars[k - bodyStart] !== '\r') {
								chars[k - bodyStart] = ' ';
							}
						}
					}
					const fullBody = chars.join('');
					const relBody = rel - bodyStart;
					const lineStart = fullBody.lastIndexOf('\n', relBody - 1) + 1;
					const nextNl = fullBody.indexOf('\n', relBody);
					const lineEnd = nextNl === -1 ? fullBody.length : nextNl;
					return {
						kind: 'liquid',
						slice: fullBody.slice(lineStart, lineEnd),
						sliceStartOffset: b.bodyFrom + bodyStart + lineStart,
						unescapePipes: false,
						inScript: true,
					};
				}
				pos = advanceTo;
				continue;
			}
			if (rel >= open + 2 && rel <= innerEnd) {
				return {
					kind: 'liquid',
					slice: masked.slice(open, outerEnd),
					sliceStartOffset: b.bodyFrom + open,
					unescapePipes: false,
					inScript: false,
				};
			}
			pos = outerEnd;
		}
		return { kind: 'blocked' };
	}

	for (const span of getCachedRhizomeInlineSpans(doc)) {
		if (cursorOffset >= span.interiorFrom && cursorOffset <= span.spanTo - span.backtickCount) {
			return {
				kind: 'liquid',
				slice: span.rawInterior,
				sliceStartOffset: span.interiorFrom,
				unescapePipes: span.unescapeTablePipes,
				inScript: false,
			};
		}
	}

	const scanLimit = Math.min(doc.lines, Math.max(cursorLine + 1, 200));
	const classified = classifyMarkdownLines(readDocPrefixLines(doc, scanLimit));
	const target = classified[cursorLine];
	if (target?.skipLine) {
		return { kind: 'blocked' };
	}
	if (target && cursorCh >= target.quotePrefixLen) {
		const lineFrom = doc.line(cursorLine + 1).from;
		const checkSeg = (
			segRaw: string,
			segMasked: string,
			segOffset: number,
			isTable: boolean,
		): ActiveIconRegion | null => {
			const localCh = cursorOffset - segOffset;
			if (localCh < 0 || localCh > segRaw.length) return null;
			const openTick = segMasked.lastIndexOf('`', localCh - 1);
			if (openTick !== -1 && !segMasked.slice(openTick + 1, localCh).includes('`')) {
				const interior = segRaw.slice(openTick + 1);
				if (/^\s*\u25CA[\s\u00A0]+/.test(interior)) {
					return {
						kind: 'liquid',
						slice: interior,
						sliceStartOffset: segOffset + openTick + 1,
						unescapePipes: isTable,
						inScript: false,
					};
				}
			}
			return null;
		};
		if (target.isTableRow) {
			const restRaw = target.rawText.slice(target.quotePrefixLen);
			const restMasked = target.maskedText.slice(target.quotePrefixLen);
			for (const cell of splitTableCellRanges(restRaw)) {
				const hit = checkSeg(
					restRaw.slice(cell.start, cell.end),
					restMasked.slice(cell.start, cell.end),
					lineFrom + target.quotePrefixLen + cell.start,
					true,
				);
				if (hit) return hit;
			}
		} else {
			const hit = checkSeg(target.rawText, target.maskedText, lineFrom, false);
			if (hit) return hit;
		}
	}
	return { kind: 'prose', isTableRow: Boolean(target?.isTableRow) };
}
