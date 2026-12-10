import type { Text } from '@codemirror/state';
import type { Editor, EditorPosition } from 'obsidian';
import {
	getEditorTextDoc,
	offsetToEditorPos,
	resolveActiveIconRegion,
} from './rhizome-icon-suggest-regions';
import { isEligibleInlineSuggestPosition } from './rhizome-inline-suggest';

export type IconSuggestMode = 'lucide' | 'color';
export type IconSuggestContextKind = 'prose' | 'expr-start' | 'string-literal' | 'color-option';

export interface IconSuggestTriggerMatch {
	readonly mode: IconSuggestMode;
	readonly contextKind: IconSuggestContextKind;
	readonly start: EditorPosition;
	readonly end: EditorPosition;
	readonly query: string;
	readonly replaceFrom: EditorPosition;
	readonly replaceTo: EditorPosition;
	readonly unescapePipes: boolean;
	readonly needsLeadingSpace: boolean;
	readonly cursorOffsetAfterInsert: number;
}

const FAST_LINE_PREFILTER_RE = /`ic|\bicon\b|\bcolor\s*:/;
const PROSE_TRIGGER_SUFFIX_RE = /`(?:ic|ico|icon(?:[ \t]+([a-zA-Z0-9_ -]*))?)$/;
const EXPR_START_ICON_RE = /(?:^|[^a-zA-Z0-9_@.-])(icon(?:[ \t]+([a-zA-Z0-9_ -]*))?)$/;

export function stripLucideQueryPrefix(raw: string): string {
	const trimmed = raw.trim();
	return trimmed.toLowerCase().startsWith('lucide-') ? trimmed.slice(7).trimStart() : trimmed;
}

function makeColorTrigger(
	doc: Text,
	base: number,
	startOff: number,
	endOff: number,
	repFrom: number,
	repTo: number,
	query: string,
	unescapePipes: boolean,
	needsLeadingSpace = false,
): IconSuggestTriggerMatch {
	return {
		mode: 'color',
		contextKind: 'color-option',
		start: offsetToEditorPos(doc, base + startOff),
		end: offsetToEditorPos(doc, base + endOff),
		query,
		replaceFrom: offsetToEditorPos(doc, base + repFrom),
		replaceTo: offsetToEditorPos(doc, base + repTo),
		unescapePipes,
		needsLeadingSpace,
		cursorOffsetAfterInsert: 0,
	};
}

function matchColorStageTrigger(
	doc: Text,
	slice: string,
	base: number,
	relCursor: number,
	stageStart: number,
	stageEnd: number,
	enclosingQuote: {
		readonly q: '"' | "'";
		readonly start: number;
		readonly end: number | null;
	} | null,
	unescapePipes: boolean,
): { readonly insideIconArgs: boolean; readonly trigger: IconSuggestTriggerMatch | null } {
	const iconColon = /^\s*icon\s*:/.exec(slice.slice(stageStart, stageEnd));
	if (!iconColon) return { insideIconArgs: false, trigger: null };
	const argsFrom = stageStart + iconColon[0].length;
	if (relCursor < argsFrom) return { insideIconArgs: false, trigger: null };

	let argStart = argsFrom;
	let argEnd = stageEnd;
	let q: '"' | "'" | null = null;
	let d = 0;
	for (let i = argsFrom; i < stageEnd; i++) {
		const ch = slice[i]!;
		if (q !== null) {
			if (ch === '\\') i++;
			else if (ch === q) q = null;
			continue;
		}
		if (ch === '"' || ch === "'") q = ch;
		else if (ch === '(' || ch === '[') d++;
		else if (ch === ')' || ch === ']') d = Math.max(0, d - 1);
		else if (ch === ',' && d === 0) {
			if (i < relCursor) argStart = i + 1;
			else {
				argEnd = i;
				break;
			}
		}
	}

	const colorKey = /^\s*color\s*:/.exec(slice.slice(argStart, argEnd));
	if (!colorKey) return { insideIconArgs: true, trigger: null };
	const afterColon = argStart + colorKey[0].length;
	if (relCursor < afterColon) return { insideIconArgs: true, trigger: null };

	let valStart = afterColon;
	while (valStart < argEnd && (slice[valStart] === ' ' || slice[valStart] === '\t')) valStart++;
	if (relCursor <= valStart) {
		let tokEnd = valStart;
		const qCh = slice[valStart];
		if ((qCh === '"' || qCh === "'") && slice[valStart + 1] === qCh) tokEnd = valStart + 2;
		else while (tokEnd < argEnd && /[a-zA-Z0-9_#-]/.test(slice[tokEnd]!)) tokEnd++;
		return {
			insideIconArgs: true,
			trigger: makeColorTrigger(
				doc,
				base,
				relCursor,
				relCursor,
				relCursor,
				Math.max(relCursor, tokEnd),
				'',
				unescapePipes,
				relCursor === afterColon,
			),
		};
	}

	if (slice[valStart] === '"' || slice[valStart] === "'") {
		const closeIdx = enclosingQuote?.start === valStart ? enclosingQuote.end : null;
		if (closeIdx !== null && relCursor >= valStart + 1 && relCursor <= closeIdx) {
			return {
				insideIconArgs: true,
				trigger: makeColorTrigger(
					doc,
					base,
					valStart + 1,
					relCursor,
					valStart,
					closeIdx + 1,
					slice.slice(valStart + 1, relCursor).trim(),
					unescapePipes,
				),
			};
		}
		if (closeIdx === null && !slice.slice(valStart + 1, relCursor).includes('\n')) {
			let tokEnd = relCursor;
			while (tokEnd < argEnd && /[a-zA-Z0-9_#-]/.test(slice[tokEnd]!)) tokEnd++;
			return {
				insideIconArgs: true,
				trigger: makeColorTrigger(
					doc,
					base,
					valStart + 1,
					relCursor,
					valStart,
					tokEnd,
					slice.slice(valStart + 1, relCursor).trim(),
					unescapePipes,
				),
			};
		}
		return { insideIconArgs: true, trigger: null };
	}

	const typed = slice.slice(valStart, relCursor);
	if (!/^[a-zA-Z0-9_#-]*$/.test(typed)) return { insideIconArgs: true, trigger: null };
	let tokEnd = relCursor;
	while (tokEnd < argEnd && /[a-zA-Z0-9_#-]/.test(slice[tokEnd]!)) tokEnd++;
	return {
		insideIconArgs: true,
		trigger: makeColorTrigger(
			doc,
			base,
			valStart,
			relCursor,
			valStart,
			tokEnd,
			typed.trim(),
			unescapePipes,
		),
	};
}

function matchLiquidTrigger(
	doc: Text,
	slice: string,
	base: number,
	relCursor: number,
	unescapePipes: boolean,
	inScript: boolean,
): IconSuggestTriggerMatch | null {
	let quote: '"' | "'" | null = null;
	let quoteStart = -1;
	let enclosingQuote: {
		readonly q: '"' | "'";
		readonly start: number;
		readonly end: number | null;
	} | null = null;
	let depth = 0;
	const pipes: Array<{ readonly pipeStart: number; readonly pipeEnd: number }> = [];

	for (let i = 0; i < slice.length; i++) {
		const ch = slice[i]!;
		if (quote !== null) {
			if (ch === '\\') i++;
			else if (ch === quote) {
				if (relCursor > quoteStart && relCursor <= i) {
					enclosingQuote = { q: quote, start: quoteStart, end: i };
				}
				quote = null;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			quoteStart = i;
		} else if (ch === '(' || ch === '[') depth++;
		else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
		else if (depth === 0) {
			if (unescapePipes && ch === '\\' && slice[i + 1] === '|') {
				pipes.push({ pipeStart: i, pipeEnd: i + 2 });
				i++;
			} else if (ch === '|' && slice[i + 1] !== '|') {
				pipes.push({ pipeStart: i, pipeEnd: i + 1 });
			}
		}
	}
	if (quote !== null && relCursor > quoteStart) {
		enclosingQuote = { q: quote, start: quoteStart, end: null };
	}

	let stageStart = -1;
	let stageEnd = slice.length;
	if (slice.endsWith('}}') || slice.endsWith('%}')) {
		stageEnd -= slice[stageEnd - 3] === '-' ? 3 : 2;
	}
	for (let p = 0; p < pipes.length; p++) {
		if (pipes[p]!.pipeEnd <= relCursor) {
			stageStart = pipes[p]!.pipeEnd;
			stageEnd = p + 1 < pipes.length ? pipes[p + 1]!.pipeStart : stageEnd;
		}
	}
	if (stageStart !== -1 && relCursor <= stageEnd) {
		const c4 = matchColorStageTrigger(
			doc,
			slice,
			base,
			relCursor,
			stageStart,
			stageEnd,
			enclosingQuote,
			unescapePipes,
		);
		if (c4.trigger !== null) return c4.trigger;
		if (c4.insideIconArgs) return null;
	}

	if (enclosingQuote !== null) {
		if (
			enclosingQuote.end !== null &&
			!slice.slice(enclosingQuote.start, enclosingQuote.end + 1).includes('\n')
		) {
			const afterQuote = slice.slice(enclosingQuote.end + 1);
			const pipeRe = unescapePipes
				? /^\s*(?:\\\||\|)(?!\|)\s*icon(?![a-zA-Z0-9_-])/
				: /^\s*\|(?!\|)\s*icon(?![a-zA-Z0-9_-])/;
			if (pipeRe.test(afterQuote)) {
				return {
					mode: 'lucide',
					contextKind: 'string-literal',
					start: offsetToEditorPos(doc, base + enclosingQuote.start + 1),
					end: offsetToEditorPos(doc, base + relCursor),
					query: stripLucideQueryPrefix(slice.slice(enclosingQuote.start + 1, relCursor)),
					replaceFrom: offsetToEditorPos(doc, base + enclosingQuote.start + 1),
					replaceTo: offsetToEditorPos(doc, base + enclosingQuote.end),
					unescapePipes,
					needsLeadingSpace: false,
					cursorOffsetAfterInsert: 1,
				};
			}
		}
		return null;
	}

	if (relCursor < slice.length && /[a-zA-Z0-9_-]/.test(slice[relCursor]!)) return null;
	const exprMatch = EXPR_START_ICON_RE.exec(slice.slice(0, relCursor));
	if (!exprMatch) return null;
	const iconOffset = relCursor - exprMatch[1]!.length;
	const before = slice.slice(0, iconOffset);
	const beforeTrim = before.replace(/[ \t\r\n\u00A0]+$/, '');
	const hadSpace = beforeTrim.length < before.length;
	const isExprStart =
		(beforeTrim.endsWith('\u25CA') && hadSpace) ||
		beforeTrim.endsWith('{{') ||
		beforeTrim.endsWith('{{-') ||
		(/\{%-?\s*echo$/.test(beforeTrim) && hadSpace) ||
		(inScript && /(?:^|[\r\n])[ \t]*echo$/.test(beforeTrim) && hadSpace) ||
		beforeTrim.endsWith('(') ||
		beforeTrim.endsWith('[') ||
		beforeTrim.endsWith(',') ||
		(beforeTrim.endsWith(':') && !beforeTrim.endsWith('::'));
	if (!isExprStart) return null;
	const posFrom = offsetToEditorPos(doc, base + iconOffset);
	const posTo = offsetToEditorPos(doc, base + relCursor);
	return {
		mode: 'lucide',
		contextKind: 'expr-start',
		start: posFrom,
		end: posTo,
		query: stripLucideQueryPrefix(exprMatch[2] ?? ''),
		replaceFrom: posFrom,
		replaceTo: posTo,
		unescapePipes,
		needsLeadingSpace: false,
		cursorOffsetAfterInsert: 0,
	};
}

export function detectIconSuggestTrigger(
	editor: Editor,
	cursor: EditorPosition,
): IconSuggestTriggerMatch | null {
	const fullLine = editor.getLine(cursor.line) ?? '';
	if (!FAST_LINE_PREFILTER_RE.test(fullLine)) return null;

	const doc = getEditorTextDoc(editor, cursor.line);
	if (cursor.line < 0 || cursor.line >= doc.lines) return null;
	const cursorOffset = doc.line(cursor.line + 1).from + Math.min(cursor.ch, fullLine.length);
	const region = resolveActiveIconRegion(doc, cursorOffset, cursor.line, cursor.ch);
	if (region.kind === 'blocked') return null;
	if (region.kind === 'liquid') {
		return matchLiquidTrigger(
			doc,
			region.slice,
			region.sliceStartOffset,
			cursorOffset - region.sliceStartOffset,
			region.unescapePipes,
			region.inScript,
		);
	}

	const proseMatch = PROSE_TRIGGER_SUFFIX_RE.exec(fullLine.slice(0, cursor.ch));
	if (!proseMatch) return null;
	const matchStartCh = cursor.ch - proseMatch[0].length;
	if (!isEligibleInlineSuggestPosition(editor, cursor.line, matchStartCh)) return null;

	const isTableCell = region.isTableRow;
	const afterEnd = fullLine.slice(cursor.ch);
	const hasPairedTick = afterEnd.startsWith('`') && !afterEnd.startsWith('``');
	const start: EditorPosition = { line: cursor.line, ch: matchStartCh };
	const end: EditorPosition = { line: cursor.line, ch: cursor.ch };
	return {
		mode: 'lucide',
		contextKind: 'prose',
		start,
		end,
		query: stripLucideQueryPrefix(proseMatch[1] ?? ''),
		replaceFrom: start,
		replaceTo: hasPairedTick ? { line: cursor.line, ch: cursor.ch + 1 } : end,
		unescapePipes: isTableCell,
		needsLeadingSpace: false,
		cursorOffsetAfterInsert: 0,
	};
}

export function buildIconSuggestReplacement(
	trigger: IconSuggestTriggerMatch,
	selectedValue: string,
): { readonly text: string; readonly cursor: EditorPosition } {
	const text =
		trigger.contextKind === 'color-option'
			? `${trigger.needsLeadingSpace ? ' ' : ''}"${selectedValue}"`
			: trigger.contextKind === 'string-literal'
				? selectedValue
				: trigger.contextKind === 'expr-start'
					? trigger.unescapePipes
						? `"${selectedValue}" \\| icon`
						: `"${selectedValue}" | icon`
					: trigger.unescapePipes
						? `\`\u25CA "${selectedValue}" \\| icon\``
						: `\`\u25CA "${selectedValue}" | icon\``;
	return {
		text,
		cursor: {
			line: trigger.replaceFrom.line,
			ch: trigger.replaceFrom.ch + text.length + trigger.cursorOffsetAfterInsert,
		},
	};
}
