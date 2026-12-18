import type { Text } from '@codemirror/state';
import type { Editor, EditorPosition } from 'obsidian';
import {
	computeVisibilityCycleEdit,
	guardCloserBoundary,
	type VisibilityCycleEdit,
} from '@core/scanner';
import type RhizomePlugin from '../main';
import {
	type CachedInlineEditorDoc,
	getCachedInlineEditorDoc,
	isRangeExcludedForProseInline,
} from './codemirror/rhizome-inline-doc-cache';
import { trackDevPromise } from './dev-quiescence';
import { getCmEditorView } from './template-cursor-selections';
import { revealInlinePropertiesSidebar } from '../ui/inline-properties-sidebar-view';

function offsetToEditorPos(markdown: string, offset: number): EditorPosition {
	let line = 0;
	let lineStart = 0;
	const clamped = Math.max(0, Math.min(offset, markdown.length));
	for (let i = 0; i < clamped; i++) {
		if (markdown.charCodeAt(i) === 0x0a) {
			line++;
			lineStart = i + 1;
		}
	}
	return { line, ch: clamped - lineStart };
}

function editorPosToOffset(markdown: string, pos: EditorPosition): number {
	let line = 0;
	let idx = 0;
	while (idx < markdown.length && line < pos.line) {
		if (markdown.charCodeAt(idx) === 0x0a) {
			line++;
		}
		idx++;
	}
	return Math.min(markdown.length, idx + Math.max(0, pos.ch));
}

interface EditorSnapshotAndSelection {
	readonly cached: CachedInlineEditorDoc;
	readonly selFrom: number;
	readonly selTo: number;
}

function readSingleEditorSelection(editor: Editor): EditorSnapshotAndSelection | null {
	const cmView = getCmEditorView(editor);
	if (cmView) {
		const ranges = cmView.state.selection.ranges;
		if (ranges && ranges.length !== 1) return null;
		const main = cmView.state.selection.main;
		const doc = cmView.state.doc as unknown as Text;
		const cached = getCachedInlineEditorDoc(doc);
		return { cached, selFrom: main.from, selTo: main.to };
	}

	const rawText = editor.getValue();
	const fromPos = editor.getCursor('from');
	const toPos = editor.getCursor('to');
	const selFrom =
		typeof editor.posToOffset === 'function'
			? editor.posToOffset(fromPos)
			: editorPosToOffset(rawText, fromPos);
	const selTo =
		typeof editor.posToOffset === 'function'
			? editor.posToOffset(toPos)
			: editorPosToOffset(rawText, toPos);
	const fakeDoc = {
		toString: () => rawText,
	} as unknown as Text;
	return { cached: getCachedInlineEditorDoc(fakeDoc), selFrom, selTo };
}

function dispatchSingleAtomicEditorEdit(editor: Editor, edit: VisibilityCycleEdit): void {
	const cmView = getCmEditorView(editor);
	if (cmView) {
		cmView.dispatch({
			changes: { from: edit.from, to: edit.to, insert: edit.insert },
			selection: { anchor: edit.cursorOffset },
		});
		return;
	}

	const before = editor.getValue();
	const fromPos =
		typeof editor.offsetToPos === 'function'
			? editor.offsetToPos(edit.from)
			: offsetToEditorPos(before, edit.from);
	const toPos =
		typeof editor.offsetToPos === 'function'
			? editor.offsetToPos(edit.to)
			: offsetToEditorPos(before, edit.to);
	const updated = before.slice(0, edit.from) + edit.insert + before.slice(edit.to);
	const cursorPos = offsetToEditorPos(updated, edit.cursorOffset);

	if (typeof editor.transaction === 'function') {
		editor.transaction({
			changes: [{ from: fromPos, to: toPos, text: edit.insert }],
			selection: { from: cursorPos },
		});
	} else {
		editor.replaceRange(edit.insert, fromPos, toPos);
		editor.setCursor(cursorPos);
	}
}

function findLineBounds(
	rawText: string,
	offset: number,
): { readonly from: number; readonly to: number } {
	let from = offset;
	while (
		from > 0 &&
		rawText.charCodeAt(from - 1) !== 0x0a &&
		rawText.charCodeAt(from - 1) !== 0x0d
	) {
		from--;
	}
	let to = offset;
	while (
		to < rawText.length &&
		rawText.charCodeAt(to) !== 0x0a &&
		rawText.charCodeAt(to) !== 0x0d
	) {
		to++;
	}
	return { from, to };
}

/**
 * Computes the single-Undo edit for **Wrap selection as inline property** (`%%~^::%%<sel>%%%%` on
 * non-empty single-line prose selections, or `%%.^%%` at an empty prose cursor), or `null` when
 * `[selFrom, selTo]` is ineligible.
 */
export function computeWrapSelectionInlinePropertyEdit(
	cached: CachedInlineEditorDoc,
	selFrom: number,
	selTo: number,
): VisibilityCycleEdit | null {
	if (selFrom > selTo) return null;
	const { rawText, inlineDoc } = cached;
	const selected = rawText.slice(selFrom, selTo);
	if (selected.includes('\n') || selected.includes('\r') || selected.includes('%%')) {
		return null;
	}

	if (selFrom === selTo && selFrom >= 2 && rawText.slice(selFrom - 2, selFrom + 2) === '%%%%') {
		const autoPaired = inlineDoc.scan.inlineComments.find(
			(c) => c.from === selFrom - 2 && c.to === selFrom + 2,
		);
		if (autoPaired && !isRangeExcludedForProseInline(cached, autoPaired.from, autoPaired.to)) {
			return {
				from: autoPaired.from,
				to: autoPaired.to,
				insert: '%%.%%',
				cursorOffset: autoPaired.from + 3,
			};
		}
	}

	if (selFrom === selTo && selFrom >= 2 && rawText.slice(selFrom - 2, selFrom) === '%%') {
		const stray = inlineDoc.scan.strays.find((s) => s.from === selFrom - 2);
		if (stray && !isRangeExcludedForProseInline(cached, stray.from, selFrom, stray.from)) {
			return {
				from: stray.from,
				to: selFrom,
				insert: '%%.%%',
				cursorOffset: stray.from + 3,
			};
		}
	}

	if (isRangeExcludedForProseInline(cached, selFrom, selTo)) {
		return null;
	}

	for (const marker of inlineDoc.positionMarkers) {
		if (selFrom <= marker.lineRange.to && selTo >= marker.lineRange.from) {
			return null;
		}
	}

	for (const comment of inlineDoc.scan.inlineComments) {
		if (selFrom < comment.to && selTo > comment.from) return null;
		if (selFrom === selTo && selFrom > comment.from && selFrom < comment.to) return null;
	}

	const lineBounds = findLineBounds(rawText, selFrom);
	for (const prop of inlineDoc.properties) {
		if (prop.carrier === 'bare') {
			if (prop.range.from >= lineBounds.from && prop.range.to <= lineBounds.to) {
				return null;
			}
			continue;
		}
		if (selFrom < prop.range.to && selTo > prop.range.from) return null;
		if (selFrom === selTo && selFrom > prop.range.from && selFrom < prop.range.to) return null;
	}

	if (selFrom < selTo) {
		const guardedSelection = guardCloserBoundary(selected);
		return {
			from: selFrom,
			to: selTo,
			insert: `%%~::%%${guardedSelection}%%%%`,
			cursorOffset: selFrom + 3,
		};
	}

	return {
		from: selFrom,
		to: selTo,
		insert: '%%.%%',
		cursorOffset: selFrom + 3,
	};
}

/**
 * Executes or checks **Wrap selection as inline property** on `editor`.
 */
export function runOrCheckWrapSelectionInlineProperty(checking: boolean, editor: Editor): boolean {
	const snap = readSingleEditorSelection(editor);
	if (!snap) return false;
	const edit = computeWrapSelectionInlinePropertyEdit(snap.cached, snap.selFrom, snap.selTo);
	if (!edit) return false;
	if (!checking) {
		dispatchSingleAtomicEditorEdit(editor, edit);
	}
	return true;
}

/**
 * Executes or checks **Cycle inline visibility mode** on `editor`.
 */
export function runOrCheckCycleInlineVisibilityMode(checking: boolean, editor: Editor): boolean {
	const snap = readSingleEditorSelection(editor);
	if (!snap) return false;
	const edit = computeVisibilityCycleEdit(
		snap.cached.rawText,
		snap.cached.inlineDoc,
		snap.selFrom,
		snap.selTo,
	);
	if (!edit) return false;
	if (!checking) {
		dispatchSingleAtomicEditorEdit(editor, edit);
	}
	return true;
}

/**
 * Toggles `plugin.settings.collapsePlainComments`, persists `data.json`, refreshes open CM6
 * editors, and synchronizes `RhizomeSettingTab` when open.
 */
export function runTogglePlainCommentCollapse(plugin: RhizomePlugin): Promise<void> {
	const next = !plugin.settings.collapsePlainComments;
	const tab = plugin.settingTab;
	const run = async (): Promise<void> => {
		if (tab && typeof tab.setControlValue === 'function') {
			await tab.setControlValue('collapsePlainComments', next);
		} else {
			plugin.settings = { ...plugin.settings, collapsePlainComments: next };
			await plugin.saveSettings();
			plugin.handleEditorAppearanceSettingsChanged?.();
		}
		if (tab && typeof tab.refreshDomState === 'function') {
			tab.refreshDomState();
		} else {
			tab?.update?.();
		}
	};
	const promise = run();
	return __DEV__ && plugin.app
		? trackDevPromise(plugin.app, promise, 'command.togglePlainCommentCollapse')
		: promise;
}

/**
 * Registers Rhizome's prose inline property authoring commands (`wrap-selection-inline-property`,
 * `cycle-inline-visibility-mode`, and `toggle-plain-comment-collapse`) with zero default hotkeys.
 */
export function registerProseInlineCommands(plugin: RhizomePlugin): void {
	plugin.addCommand({
		id: 'wrap-selection-inline-property',
		name: 'Wrap selection as inline property',
		editorCheckCallback: (checking, editor, ctx) => {
			const file = ctx.file;
			if (
				!file ||
				typeof file.extension !== 'string' ||
				file.extension.toLowerCase() !== 'md'
			) {
				return false;
			}
			return runOrCheckWrapSelectionInlineProperty(checking, editor);
		},
	});

	plugin.addCommand({
		id: 'cycle-inline-visibility-mode',
		name: 'Cycle inline visibility mode',
		editorCheckCallback: (checking, editor, ctx) => {
			const file = ctx.file;
			if (
				!file ||
				typeof file.extension !== 'string' ||
				file.extension.toLowerCase() !== 'md'
			) {
				return false;
			}
			return runOrCheckCycleInlineVisibilityMode(checking, editor);
		},
	});

	plugin.addCommand({
		id: 'toggle-plain-comment-collapse',
		name: 'Toggle plain comment collapsing in Live Preview',
		callback: () => {
			void runTogglePlainCommentCollapse(plugin);
		},
	});

	plugin.addCommand({
		id: 'show-inline-properties',
		name: 'Show inline properties',
		callback: () => {
			void revealInlinePropertiesSidebar(plugin);
		},
	});
}
