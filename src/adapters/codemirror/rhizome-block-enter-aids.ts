import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
	isPathInPartialsOrLayoutsFolder,
	readUndelimitedLiquidTagName,
	scanLiquidRawBlockEnd,
	type TemplateFolderConfig,
} from '@core/templates';
import { resolveEditorZone } from './rhizome-editor-zone';
import { PAIRED_OUTER_BLOCK_TAGS, scanLiquidDelimiter } from './rhizome-editor-zone-delims';
import { isEditorSuggestPopupOpen } from './rhizome-prose-navigation-keys';

const SCRIPT_PAIRED_TAGS: ReadonlySet<string> = new Set(
	[...PAIRED_OUTER_BLOCK_TAGS].filter((t) => t !== 'raw'),
);

const OUTER_TAG_ALT = [...PAIRED_OUTER_BLOCK_TAGS].join('|');
const SCRIPT_TAG_ALT = [...SCRIPT_PAIRED_TAGS].join('|');

const SINGLE_LINE_RHIZOME_BEFORE_RE = /^([ \t]*)\{%(-?)[ \t]*rhizome[ \t]*$/;
const TRAILING_TAG_CLOSE_RE = /^[ \t]*(-?)%\}[ \t]*$/;
const OUTER_BLOCK_OPENER_LINE_RE = new RegExp(
	`^([ \\t]*)(?:.*?)\\{%(-?)\\s*(${OUTER_TAG_ALT})(?![a-zA-Z0-9_-])(?:[^%]*?)(-?)%\\}[ \\t]*$`,
);
const SCRIPT_BLOCK_OPENER_LINE_RE = new RegExp(
	`^([ \\t]*)(${SCRIPT_TAG_ALT})(?:\\s+\\S[\\s\\S]*|[ \\t]*)$`,
);

function hasUnclosedOuterTagInBlock(blockSource: string, tagName: string): boolean {
	const endTagName = `end${tagName}`;
	let openCount = 0;
	let closeCount = 0;
	let pos = 0;
	while (pos < blockSource.length) {
		const open = blockSource.indexOf('{%', pos);
		if (open === -1) break;
		const { outerEnd, innerEnd } = scanLiquidDelimiter(blockSource, open, '%}', false);
		const name = readUndelimitedLiquidTagName(blockSource, open + 2, innerEnd);
		if (name === 'raw') {
			const rawEnd = scanLiquidRawBlockEnd(blockSource, open);
			if (tagName === 'raw') {
				if (rawEnd === null) return true;
			}
			pos = rawEnd ?? blockSource.length;
			continue;
		}
		if (name === '#') {
			pos = Math.max(open + 2, outerEnd);
			continue;
		}
		if (name === tagName) openCount++;
		else if (name === endTagName) closeCount++;
		pos = Math.max(open + 2, outerEnd);
	}
	return openCount > closeCount;
}

function hasUnclosedScriptTag(scriptBody: string, tagName: string): boolean {
	const endTagName = `end${tagName}`;
	let openCount = 0;
	let closeCount = 0;
	for (const rawLine of scriptBody.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
		const m = /^([a-zA-Z_][a-zA-Z0-9_-]*)(?![a-zA-Z0-9_-])/.exec(trimmed);
		if (!m) continue;
		if (m[1] === tagName) openCount++;
		else if (m[1] === endTagName) closeCount++;
	}
	return openCount > closeCount;
}

export interface BlockEnterContext {
	readonly hostPath?: string | null | undefined;
	readonly folderConfig?: TemplateFolderConfig | undefined;
}

function computeBlockEnterInsertion(
	state: EditorState,
	ctx?: BlockEnterContext,
): {
	readonly from: number;
	readonly to: number;
	readonly insert: string;
	readonly anchor: number;
} | null {
	const main = state.selection.main;
	if (!main.empty || state.selection.ranges.length !== 1) return null;

	const pos = main.head;
	const doc = state.doc;
	const line = doc.lineAt(pos);
	const beforeLine = doc.sliceString(line.from, pos);
	const afterLine = doc.sliceString(pos, line.to);
	const resolved = resolveEditorZone(doc, pos, ctx?.folderConfig?.configDir);
	const inPartialOrLayout = isPathInPartialsOrLayoutsFolder(ctx?.hostPath, ctx?.folderConfig);

	// 1. Single-tag `{% rhizome^ %}` or unclosed `{% rhizome^` multi-line expansion
	if (
		(resolved.zone === 'template-outer' ||
			(resolved.zone === 'inert' &&
				resolved.enclosingBlock !== null &&
				!resolved.inRawBlock &&
				!resolved.inComment)) &&
		SINGLE_LINE_RHIZOME_BEFORE_RE.test(beforeLine)
	) {
		const mBefore = SINGLE_LINE_RHIZOME_BEFORE_RE.exec(beforeLine)!;
		const indent = mBefore[1]!;
		const leftDash = mBefore[2] === '-';
		if (/^[ \t]*$/.test(afterLine)) {
			const block = resolved.enclosingBlock!;
			const relPos = pos - block.bodyFrom;
			const restBlock = block.source.slice(relPos);
			const nextTagOpen = restBlock.indexOf('{%');
			const nextClose = restBlock.indexOf('%}');
			if (nextClose === -1 || (nextTagOpen !== -1 && nextTagOpen < nextClose)) {
				const closer = leftDash ? '-%}' : '%}';
				const mid = `\n${indent}\t`;
				const insert = `${mid}\n${indent}${closer}`;
				return { from: pos, to: line.to, insert, anchor: pos + mid.length };
			}
		}
		const mClose = TRAILING_TAG_CLOSE_RE.exec(afterLine);
		if (mClose) {
			const rightDash = leftDash || mClose[1] === '-';
			const closer = rightDash ? '-%}' : '%}';
			const mid = `\n${indent}\t`;
			const insert = `${mid}\n${indent}${closer}`;
			return { from: pos, to: line.to, insert, anchor: pos + mid.length };
		}
	}

	// 2. Outer `8` paired `{% end<tag> %}` block tags
	if (
		(resolved.zone === 'template-outer' ||
			(resolved.zone === 'inert' &&
				resolved.enclosingBlock !== null &&
				!resolved.inRawBlock &&
				!resolved.inComment)) &&
		/^[ \t]*$/.test(afterLine)
	) {
		const mOuter = OUTER_BLOCK_OPENER_LINE_RE.exec(beforeLine);
		if (mOuter) {
			const [, indent, lTrim, tagName, rTrim] = mOuter;
			if (
				PAIRED_OUTER_BLOCK_TAGS.has(tagName!) &&
				!(tagName === 'query' && inPartialOrLayout)
			) {
				const block = resolved.enclosingBlock!;
				if (hasUnclosedOuterTagInBlock(block.source, tagName!)) {
					const openDelim = lTrim === '-' ? '{%-' : '{%';
					const closeDelim = rTrim === '-' ? '-%}' : '%}';
					const mid = `\n${indent}\t`;
					const insert = `${mid}\n${indent}${openDelim} end${tagName} ${closeDelim}`;
					return { from: pos, to: line.to, insert, anchor: pos + mid.length };
				}
			}
		}
	}

	// 3. Delimiter-free `rhizome-script` `7`-tag subset
	if (resolved.zone === 'rhizome-script' && /^[ \t]*$/.test(afterLine)) {
		const mScript = SCRIPT_BLOCK_OPENER_LINE_RE.exec(beforeLine);
		if (mScript) {
			const [, indent, tagName] = mScript;
			if (SCRIPT_PAIRED_TAGS.has(tagName!) && !(tagName === 'query' && inPartialOrLayout)) {
				const scriptBody = doc.sliceString(resolved.scriptBodyFrom, resolved.scriptBodyTo);
				if (hasUnclosedScriptTag(scriptBody, tagName!)) {
					const mid = `\n${indent}\t`;
					const insert = `${mid}\n${indent}end${tagName}`;
					return { from: pos, to: line.to, insert, anchor: pos + mid.length };
				}
			}
		}
	}

	return null;
}

export function handleRhizomeBlockEnterKey(
	view: EditorView,
	isComposingOrFrozen: (v: EditorView) => boolean,
	isSuggestOpen?: () => boolean,
	resolveContext?: (view: EditorView) => BlockEnterContext,
): boolean {
	if (isComposingOrFrozen(view) || isEditorSuggestPopupOpen(view, isSuggestOpen)) {
		return false;
	}
	const spec = computeBlockEnterInsertion(view.state, resolveContext?.(view));
	if (!spec) return false;
	view.dispatch({
		changes: { from: spec.from, to: spec.to, insert: spec.insert },
		selection: { anchor: spec.anchor },
		scrollIntoView: true,
	});
	return true;
}
