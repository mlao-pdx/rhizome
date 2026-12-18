import { EditorView } from '@codemirror/view';
import type { MarkdownView } from 'obsidian';
import { getCachedInlineEditorDoc } from '../adapters/codemirror/rhizome-inline-doc-cache';
import {
	extractInlinePropertySidebarRows,
	type InlinePropertySidebarRow,
	offsetToLineChPosition,
} from './inline-properties-sidebar-model';

/** Extracts the underlying CM6 `EditorView` from an Obsidian `MarkdownView.editor` when present. */
export function getSidebarEditorCmView(editor: unknown): EditorView | null {
	if (!editor || typeof editor !== 'object') return null;
	const cm = (editor as { cm?: EditorView | null }).cm;
	return cm && typeof cm === 'object' && cm.state?.doc && typeof cm.dispatch === 'function'
		? cm
		: null;
}

/** Returns the 1-based line number of `cmView`'s primary selection head. */
export function readCaretLineFromCm(cmView: EditorView): number {
	const head = Math.max(0, Math.min(cmView.state.doc.length, cmView.state.selection.main.head));
	return cmView.state.doc.lineAt(head).number;
}

/** Extracts live sidebar rows and primary-caret line (or `null` in Reading mode) from `mdView`. */
export function readMarkdownViewRowsAndCaret(mdView: MarkdownView): {
	readonly rows: readonly InlinePropertySidebarRow[];
	readonly caretLine: number | null;
} {
	if (mdView.getMode() === 'preview') {
		const raw =
			typeof mdView.getViewData === 'function'
				? mdView.getViewData()
				: mdView.editor.getValue();
		return { rows: extractInlinePropertySidebarRows(raw), caretLine: null };
	}
	const cmView = getSidebarEditorCmView(mdView.editor);
	if (cmView) {
		const cached = getCachedInlineEditorDoc(cmView.state.doc);
		return {
			rows: extractInlinePropertySidebarRows(
				cached.rawText,
				cached.inlineDoc,
				cached.htmlAndMathRanges,
			),
			caretLine: readCaretLineFromCm(cmView),
		};
	}
	const raw =
		typeof mdView.editor.getValue === 'function'
			? mdView.editor.getValue()
			: mdView.getViewData();
	const pos =
		typeof mdView.editor.getCursor === 'function' ? mdView.editor.getCursor('head') : null;
	return {
		rows: extractInlinePropertySidebarRows(raw),
		caretLine: pos ? pos.line + 1 : null,
	};
}

/** Places the caret at `jumpOffset` in `mdView`, scrolls it into view, focuses, and returns the 1-based line. */
export function jumpMarkdownViewToOffset(mdView: MarkdownView, jumpOffset: number): number {
	const cmView = getSidebarEditorCmView(mdView.editor);
	if (cmView) {
		const clamped = Math.max(0, Math.min(cmView.state.doc.length, jumpOffset));
		cmView.dispatch({
			selection: { anchor: clamped },
			effects: EditorView.scrollIntoView(clamped, { y: 'center' }),
		});
		if (typeof cmView.focus === 'function') cmView.focus();
		return cmView.state.doc.lineAt(clamped).number;
	}

	const rawText =
		typeof mdView.editor.getValue === 'function'
			? mdView.editor.getValue()
			: mdView.getViewData();
	const clamped = Math.max(0, Math.min(rawText.length, jumpOffset));
	const pos = mdView.editor.offsetToPos
		? mdView.editor.offsetToPos(clamped)
		: offsetToLineChPosition(rawText, clamped);
	mdView.editor.setCursor(pos);
	mdView.editor.focus();
	return pos.line + 1;
}
