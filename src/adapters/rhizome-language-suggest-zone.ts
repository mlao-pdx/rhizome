import { Text } from '@codemirror/state';
import {
	type LanguageCatalogProvider,
	type LanguageCompletionCandidate,
	type LanguageCompletionResult,
	resolveAuthoringFolderRole,
	resolveStaticLanguageCompletions,
} from '@core/templates';
import type { Editor, EditorPosition, SearchResult } from 'obsidian';
import { resolveEditorZone } from './codemirror/rhizome-editor-zone';

export function renderLanguageSuggestionRow(
	candidate: LanguageCompletionCandidate,
	fuzzyResult: SearchResult | null,
	el: HTMLElement,
	domFns: {
		readonly setIcon: (parent: HTMLElement, iconId: string) => void;
		readonly renderResults: (el: HTMLElement, text: string, result: SearchResult) => void;
	},
): void {
	el.classList.add('mod-complex');
	const iconWrap = el.createDiv({ cls: 'suggestion-icon' });
	const flair = iconWrap.createSpan({ cls: 'suggestion-flair' });
	if (candidate.isEmojiIcon) {
		flair.textContent = candidate.icon;
	} else {
		domFns.setIcon(flair, candidate.icon);
	}

	const content = el.createDiv({ cls: 'suggestion-content' });
	const title = content.createDiv({ cls: 'suggestion-title' });
	if (fuzzyResult && fuzzyResult.matches.length > 0) {
		domFns.renderResults(title, candidate.label, fuzzyResult);
	} else {
		title.textContent = candidate.label;
	}
	if (candidate.detail) {
		content.createDiv({ cls: 'suggestion-note', text: candidate.detail });
	}

	const aux = el.createDiv({ cls: 'suggestion-aux' });
	aux.createSpan({ cls: 'suggestion-note', text: candidate.categoryBadge });
}

export interface RebasedZoneCompletion {
	readonly result: LanguageCompletionResult;
	readonly isTableRow: boolean;
}

export function buildCmTextFromEditor(editor: Editor): Text {
	const count = editor.lineCount();
	const lines: string[] = [];
	for (let i = 0; i < count; i++) {
		lines.push(editor.getLine(i));
	}
	return Text.of(lines);
}

export function docPosToEditorPos(doc: Text, offset: number): EditorPosition {
	const clamped = Math.max(0, Math.min(doc.length, offset));
	const line = doc.lineAt(clamped);
	return { line: line.number - 1, ch: clamped - line.from };
}

export function editorPosToDocOffset(doc: Text, pos: EditorPosition): number {
	const lineNum = Math.max(1, Math.min(doc.lines, pos.line + 1));
	const line = doc.line(lineNum);
	return Math.min(line.to, line.from + Math.max(0, pos.ch));
}

export function escapeUnescapedTablePipes(text: string): {
	escaped: string;
	addedBefore: (idx: number) => number;
} {
	let escaped = '';
	const addedAt: number[] = [];
	let added = 0;
	let backslashRun = 0;
	for (let i = 0; i < text.length; i++) {
		addedAt.push(added);
		const ch = text[i]!;
		if (ch === '|' && backslashRun % 2 === 0) {
			escaped += '\\|';
			added++;
			backslashRun = 0;
		} else {
			escaped += ch;
			backslashRun = ch === '\\' ? backslashRun + 1 : 0;
		}
	}
	addedAt.push(added);
	return {
		escaped,
		addedBefore: (idx) => addedAt[Math.min(Math.max(0, idx), addedAt.length - 1)]!,
	};
}

function shiftResultOffsets(
	res: LanguageCompletionResult,
	delta: number,
): LanguageCompletionResult {
	return {
		...res,
		triggerFrom: res.triggerFrom + delta,
		triggerTo: res.triggerTo + delta,
		replaceFrom: res.replaceFrom + delta,
		replaceTo: res.replaceTo + delta,
	};
}

/**
 * Resolves `resolveEditorZone` at `cursorOffset` without allocating full-note strings and maps
 * the active zone slice into `resolveStaticLanguageCompletions`.
 */
export function resolveLanguageZoneCompletionAt(
	doc: Text,
	cursorOffset: number,
	filePath: string | null,
	rhizomeFolder: string | null,
	configDir: string | null,
	hasUncertainProperty: (propertyName: string) => boolean,
	createCatalog?: (fenceFromPath: string | null) => LanguageCatalogProvider | undefined,
): RebasedZoneCompletion | null {
	const resolved = resolveEditorZone(doc, cursorOffset, configDir);
	if (resolved.zone === 'inert' || resolved.zone === 'task-line') {
		return null;
	}

	const folderRole = resolveAuthoringFolderRole(filePath, rhizomeFolder);

	if (resolved.zone === 'fence-info') {
		const base = resolved.fenceFrom;
		const fenceLine = doc.sliceString(base, resolved.fenceTo);
		const markerEnd = fenceLine.length - resolved.infoText.length;
		const catalog = createCatalog?.(resolved.enclosingBlock?.fromPath ?? null);
		const res = resolveStaticLanguageCompletions({
			zone: 'fence-info',
			docText: fenceLine,
			cursorOffset: cursorOffset - base,
			folderRole,
			fenceLineFrom: 0,
			fenceMarkerEndOffset: markerEnd,
			fenceInfoText: resolved.infoText,
			catalog,
		});
		return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
	}

	if (resolved.zone === 'query-body') {
		const base = resolved.bodyFrom;
		const qSlice = doc.sliceString(resolved.bodyFrom, resolved.bodyTo);
		const blockBase = resolved.enclosingBlock.bodyFrom;
		const blockSource = doc.sliceString(blockBase, resolved.enclosingBlock.bodyTo);
		const headWindow = doc.sliceString(
			Math.max(blockBase, resolved.bodyFrom - 96),
			resolved.bodyFrom,
		);
		const qNameMatch = /query\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:%\}|[\r\n])?\s*$/.exec(
			headWindow,
		);
		const catalog = createCatalog?.(resolved.enclosingBlock.fromPath);
		const res = resolveStaticLanguageCompletions({
			zone: 'query-body',
			docText: qSlice,
			cursorOffset: cursorOffset - base,
			folderRole,
			activeSlice: qSlice,
			activeSliceFrom: 0,
			blockSource,
			blockBodyFrom: blockBase - base,
			enclosingQueryName: qNameMatch?.[1] ?? null,
			hasUncertainProperty,
			catalog,
		});
		return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
	}

	if (resolved.zone === 'template-outer' || resolved.zone === 'rhizome-script') {
		const base = resolved.enclosingBlock.bodyFrom;
		const blockSource = doc.sliceString(base, resolved.enclosingBlock.bodyTo);
		const relCursor = cursorOffset - base;
		const catalog = createCatalog?.(resolved.enclosingBlock.fromPath);

		if (resolved.zone === 'template-outer') {
			const d = resolved.delimiter;
			if (!d) return null;
			const res = resolveStaticLanguageCompletions({
				zone: 'template-outer',
				docText: blockSource,
				cursorOffset: relCursor,
				folderRole,
				blockSource,
				blockBodyFrom: 0,
				delimiter: {
					kind: d.kind,
					tagName: d.tagName,
					from: d.from - base,
					to: d.to - base,
					innerFrom: d.innerFrom - base + (d.leftTrim ? 1 : 0),
					innerTo: d.innerTo - base - (d.rightTrim ? 1 : 0),
					closed: d.closed,
				},
				hasUncertainProperty,
				catalog,
			});
			return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
		}

		const res = resolveStaticLanguageCompletions({
			zone: 'rhizome-script',
			docText: blockSource,
			cursorOffset: relCursor,
			folderRole,
			blockSource,
			blockBodyFrom: 0,
			scriptBodyFrom: resolved.scriptBodyFrom - base,
			scriptBodyTo: resolved.scriptBodyTo - base,
			activeSlice: resolved.lineSlice,
			activeSliceFrom: resolved.lineStartOffset - base,
			hasUncertainProperty,
			catalog,
		});
		return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
	}

	if (resolved.zone === 'inline-lozenge') {
		const base = resolved.interiorFrom;
		const slice = resolved.rawInterior;
		const catalog = createCatalog?.(null);
		const res = resolveStaticLanguageCompletions({
			zone: 'inline-lozenge',
			docText: slice,
			cursorOffset: cursorOffset - base,
			folderRole,
			activeSlice: slice,
			activeSliceFrom: 0,
			isTableRow: resolved.isTableRow,
			hasUncertainProperty,
			catalog,
		});
		return res
			? { result: shiftResultOffsets(res, base), isTableRow: resolved.isTableRow }
			: null;
	}

	const base = resolved.from;
	const slice = doc.sliceString(base, resolved.to);
	const catalog = createCatalog?.(null);
	const res = resolveStaticLanguageCompletions({
		zone: 'inline-property',
		docText: slice,
		cursorOffset: cursorOffset - base,
		folderRole,
		activeSlice: slice,
		activeSliceFrom: 0,
		inlineCarrier: resolved.carrier,
		inlineColonColonOffset:
			resolved.colonColonOffset !== null ? resolved.colonColonOffset - base : null,
		catalog,
	});
	return res ? { result: shiftResultOffsets(res, base), isTableRow: false } : null;
}
