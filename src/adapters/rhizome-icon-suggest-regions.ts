import { Text } from '@codemirror/state';
import type { Editor, EditorPosition } from 'obsidian';
import { resolveEditorZone } from './codemirror/rhizome-editor-zone';
import {
	getCachedClassifiedMarkdownLines,
	getCachedInlineEditorDoc,
} from './codemirror/rhizome-inline-doc-cache';

export type ActiveIconRegion =
	| {
			readonly kind: 'liquid';
			readonly slice: string;
			readonly sliceStartOffset: number;
			readonly unescapePipes: boolean;
			readonly inScript: boolean;
	  }
	| {
			readonly kind: 'prose';
			readonly isTableRow: boolean;
	  }
	| { readonly kind: 'blocked' };

const BOUNDED_FALLBACK_SCAN_LINES = 512;
const FENCE_OR_BLOCK_MARKER_RE = /(?:^ {0,3}(?:`{3,}|~{3,}|---)|%%|<!--|\$\$|\|)/;

/**
 * Resolves the underlying CodeMirror 6 `Text` rope from an Obsidian `Editor` in O(1),
 * falling back to a bounded single-line/windowed `Text` copy on headless test mocks.
 */
export function getEditorTextDoc(editor: Editor, cursorLine?: number): Text {
	const cm = (editor as unknown as { cm?: { state?: { doc?: unknown } } }).cm;
	const doc = cm?.state?.doc;
	if (doc instanceof Text) return doc;
	if (typeof cursorLine === 'number' && typeof editor.lineCount === 'function') {
		const count = editor.lineCount();
		if (cursorLine >= 0 && cursorLine < count && count > 1) {
			const scanStart = Math.max(0, cursorLine - BOUNDED_FALLBACK_SCAN_LINES);
			let hasMultiLineConstruct = false;
			for (let i = scanStart; i <= cursorLine; i++) {
				if (FENCE_OR_BLOCK_MARKER_RE.test(editor.getLine(i))) {
					hasMultiLineConstruct = true;
					break;
				}
			}
			if (!hasMultiLineConstruct) {
				const lines = new Array<string>(cursorLine + 1).fill('');
				lines[cursorLine] = editor.getLine(cursorLine);
				return Text.of(lines);
			}
		}
	}
	return Text.of(editor.getValue().split('\n'));
}

export function offsetToEditorPos(doc: Text, offset: number): EditorPosition {
	const clamped = Math.max(0, Math.min(doc.length, offset));
	const line = doc.lineAt(clamped);
	return { line: line.number - 1, ch: clamped - line.from };
}

/**
 * Resolves the active `RhizomeIconSuggest` expression or prose region by delegating to the shared
 * 4-zone `resolveEditorZone` classifier (`Chunk 5.6a`).
 */
export function resolveActiveIconRegion(
	doc: Text,
	cursorOffset: number,
	cursorLine: number,
	_cursorCh: number,
): ActiveIconRegion {
	const resolved = resolveEditorZone(doc, cursorOffset);

	if (resolved.zone === 'fence-info' || resolved.zone === 'query-body') {
		return { kind: 'blocked' };
	}

	if (resolved.zone === 'rhizome-script') {
		return {
			kind: 'liquid',
			slice: resolved.lineSlice,
			sliceStartOffset: resolved.lineStartOffset,
			unescapePipes: false,
			inScript: true,
		};
	}

	if (resolved.zone === 'template-outer') {
		const delim = resolved.delimiter;
		if (!delim) {
			return { kind: 'blocked' };
		}
		if (
			delim.kind === 'tag' &&
			(delim.tagName === '#' || delim.tagName === 'query' || delim.tagName === 'endquery')
		) {
			return { kind: 'blocked' };
		}
		return {
			kind: 'liquid',
			slice: delim.slice,
			sliceStartOffset: delim.from,
			unescapePipes: false,
			inScript: false,
		};
	}

	if (resolved.zone === 'inline-lozenge') {
		if (!/^\s*\u25CA[\s\u00A0]+/.test(resolved.rawInterior)) {
			return { kind: 'blocked' };
		}
		return {
			kind: 'liquid',
			slice: resolved.rawInterior,
			sliceStartOffset: resolved.interiorFrom,
			unescapePipes: resolved.isTableRow,
			inScript: false,
		};
	}

	if (resolved.zone === 'inline-property') {
		if (
			resolved.carrier === 'single' ||
			resolved.carrier === 'pair' ||
			resolved.carrier === 'position-marker'
		) {
			return { kind: 'blocked' };
		}
	}

	if (resolved.zone === 'inert') {
		if (resolved.enclosingBlock !== null || resolved.inComment || resolved.inRawBlock) {
			return { kind: 'blocked' };
		}
	}

	const clampedLine0 = Math.max(0, Math.min(doc.lines - 1, cursorLine));
	const target = getCachedClassifiedMarkdownLines(doc)[clampedLine0];
	if (target?.skipLine) {
		return { kind: 'blocked' };
	}
	const cached = getCachedInlineEditorDoc(doc);
	for (const hm of cached.htmlAndMathRanges) {
		if (cursorOffset > hm.from && cursorOffset < hm.to) {
			return { kind: 'blocked' };
		}
	}
	return { kind: 'prose', isTableRow: Boolean(target?.isTableRow) };
}
