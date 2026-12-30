import { EditorSelection, type Text } from '@codemirror/state';
import {
	type App,
	type Editor,
	type EditorPosition,
	type TFile,
	type WorkspaceLeaf,
} from 'obsidian';
import { extractProseHierarchy } from '@core/scanner';
import { type ResolvedEngineConfig } from '@core/search';
import {
	computeDocumentBodyStartOffset,
	type CursorSelectionRange,
	type VaultQueryMatch,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { loadExistingDiskTargetNote, readVaultNoteText } from './template-target-resolver';
import { toVaultQueryMatch } from './vault-query-runner';

export interface CmSelectionRangeLike {
	readonly anchor: number;
	readonly head: number;
	readonly from: number;
	readonly to: number;
}

export interface CmSelectionLike {
	readonly main: { readonly from: number; readonly to: number };
	readonly ranges?: readonly CmSelectionRangeLike[];
	readonly constructor: unknown;
}

export interface CmEditorViewLike {
	readonly state: {
		readonly doc: Text;
		readonly selection: CmSelectionLike;
		changeByRange?(
			f: (range: CmSelectionRangeLike) => {
				readonly changes?: {
					readonly from: number;
					readonly to: number;
					readonly insert: string;
				};
				readonly range: unknown;
			},
		): { readonly changes: unknown };
		update?(spec: Record<string, unknown>): { readonly state: CmEditorViewLike['state'] };
	};
	dispatch(spec: Record<string, unknown>): void;
	focus?(): void;
}

export function getCmEditorView(editor: unknown): CmEditorViewLike | null {
	if (!editor || typeof editor !== 'object') {
		return null;
	}
	const cm = (editor as { readonly cm?: unknown }).cm;
	if (
		cm &&
		typeof cm === 'object' &&
		typeof (cm as { dispatch?: unknown }).dispatch === 'function' &&
		(cm as { state?: { doc?: unknown; selection?: unknown } }).state?.doc !== undefined
	) {
		return cm as CmEditorViewLike;
	}
	return null;
}

export function buildCmEditorSelection(
	cm: CmEditorViewLike,
	ranges: readonly CursorSelectionRange[],
	docLength: number,
): EditorSelection {
	const clamp = (n: number): number => Math.max(0, Math.min(docLength, Math.trunc(n)));
	const candidateCtor = cm.state.selection.constructor as typeof EditorSelection | undefined;
	const Ctor =
		candidateCtor &&
		typeof candidateCtor.create === 'function' &&
		typeof candidateCtor.range === 'function'
			? candidateCtor
			: EditorSelection;
	return Ctor.create(
		ranges.map((r) => Ctor.range(clamp(r.anchor), clamp(r.head))),
		0,
	);
}

function buildBodyAbsoluteRanges(
	postFmBodyStart: number,
	bodyCursorSelections: readonly CursorSelectionRange[],
	defaultCaretBodyOffset: number,
): readonly CursorSelectionRange[] {
	if (bodyCursorSelections.length > 0) {
		return bodyCursorSelections.map((r) => ({
			anchor: postFmBodyStart + r.anchor,
			head: postFmBodyStart + r.head,
		}));
	}
	const caret = postFmBodyStart + defaultCaretBodyOffset;
	return [{ anchor: caret, head: caret }];
}

export function buildLineStarts(docText: string): readonly number[] {
	const starts: number[] = [0];
	for (let i = 0; i < docText.length; i++) {
		if (docText.charCodeAt(i) === 0x0a) {
			starts.push(i + 1);
		}
	}
	return starts;
}

export function applyMockEditorOffsets(
	editor: Editor,
	docText: string,
	absRanges: readonly CursorSelectionRange[],
): void {
	if (absRanges.length === 0) {
		return;
	}
	const toPos = (rawOff: number): EditorPosition => {
		const clamped = Math.max(0, Math.min(docText.length, Math.trunc(rawOff)));
		return editor.offsetToPos(clamped);
	};
	editor.setSelections(absRanges.map((r) => ({ anchor: toPos(r.anchor), head: toPos(r.head) })));
}

/**
 * Replaces the active selection in `editor` with `markdown` and places `cursorSelections`
 * in a single atomic CodeMirror 6 transaction when `cursorSelections.length > 0`.
 */
export function replaceEditorSelectionWithCursors(
	editor: Editor,
	markdown: string,
	cursorSelections: readonly CursorSelectionRange[],
): void {
	if (cursorSelections.length === 0) {
		editor.replaceSelection(markdown);
		return;
	}
	const cm = getCmEditorView(editor);
	if (cm !== null) {
		const { from, to } = cm.state.selection.main;
		const nextDocLen = cm.state.doc.length - (to - from) + markdown.length;
		const shifted = cursorSelections.map((r) => ({
			anchor: from + r.anchor,
			head: from + r.head,
		}));
		const selection = buildCmEditorSelection(cm, shifted, nextDocLen);
		cm.dispatch({
			changes: { from, to, insert: markdown },
			selection,
			scrollIntoView: true,
			userEvent: 'input',
		});
		return;
	}

	const startOffset = editor.posToOffset(editor.getCursor('from'));
	editor.replaceSelection(markdown);
	const postText = editor.getValue();
	applyMockEditorOffsets(
		editor,
		postText,
		cursorSelections.map((r) => ({
			anchor: startOffset + r.anchor,
			head: startOffset + r.head,
		})),
	);
}

/**
 * Syncs any post-`processFrontMatter` YAML prefix into `leaf`'s Markdown editor without
 * overwriting unsaved body edits, then dispatches `bodyCursorSelections` (or `defaultCaretBodyOffset`).
 */
export async function applyCommittedLeafCursorSelections(
	app: App,
	leaf: WorkspaceLeaf,
	file: TFile,
	bodyCursorSelections: readonly CursorSelectionRange[],
	defaultCaretBodyOffset: number,
	hasFrontmatterMutations: boolean,
): Promise<void> {
	const editor = (leaf.view as { readonly editor?: Editor } | undefined)?.editor;
	if (!editor) {
		return;
	}
	const cm = getCmEditorView(editor);
	const needsDiskRead = hasFrontmatterMutations;

	let diskText: string | null = null;
	if (needsDiskRead) {
		try {
			diskText = await readVaultNoteText(app, file);
		} catch {
			diskText = null;
		}
	}

	if (cm !== null) {
		const currentDocText = cm.state.doc.toString();
		const currentBodyStart = computeDocumentBodyStartOffset(currentDocText);
		if (diskText !== null && currentDocText !== diskText) {
			const diskBodyStart = computeDocumentBodyStartOffset(diskText);
			if (currentDocText.slice(currentBodyStart) === diskText.slice(diskBodyStart)) {
				const absRanges = buildBodyAbsoluteRanges(
					diskBodyStart,
					bodyCursorSelections,
					defaultCaretBodyOffset,
				);
				const selection = buildCmEditorSelection(cm, absRanges, diskText.length);
				cm.dispatch({
					changes: {
						from: 0,
						to: currentBodyStart,
						insert: diskText.slice(0, diskBodyStart),
					},
					selection,
					scrollIntoView: true,
				});
				cm.focus?.();
				return;
			}
		}
		const absRanges = buildBodyAbsoluteRanges(
			currentBodyStart,
			bodyCursorSelections,
			defaultCaretBodyOffset,
		);
		const selection = buildCmEditorSelection(cm, absRanges, currentDocText.length);
		cm.dispatch({ selection, scrollIntoView: true });
		cm.focus?.();
		return;
	}

	const currentEditorText = editor.getValue();
	let effectiveText = currentEditorText;
	if (diskText !== null && currentEditorText !== diskText) {
		const curBodyStart = computeDocumentBodyStartOffset(currentEditorText);
		const dBodyStart = computeDocumentBodyStartOffset(diskText);
		if (currentEditorText.slice(curBodyStart) === diskText.slice(dBodyStart)) {
			editor.setValue(diskText);
			effectiveText = diskText;
		}
	}
	const postFmBodyStart = computeDocumentBodyStartOffset(effectiveText);
	const absRanges = buildBodyAbsoluteRanges(
		postFmBodyStart,
		bodyCursorSelections,
		defaultCaretBodyOffset,
	);
	applyMockEditorOffsets(editor, effectiveText, absRanges);
}

/**
 * Resolves the normalized `VaultQueryMatch` for `activeFile` captured at trigger start (`null` when
 * no `.md` note is focused or when opted out via `RhizomeDoNotIndex: true`), without polluting `documentCache`.
 */
export async function resolveTriggerActiveNote(
	plugin: RhizomePlugin,
	resolvedConfig: ResolvedEngineConfig,
	activeFile: TFile | null | undefined,
): Promise<VaultQueryMatch | null> {
	if (!activeFile || (activeFile as { deleted?: boolean }).deleted) {
		return null;
	}
	if (activeFile.extension.toLowerCase() !== 'md') {
		return null;
	}
	const loaded = await loadExistingDiskTargetNote(plugin, resolvedConfig, activeFile.path);
	if (!loaded) return null;
	const prose = plugin.isIgnoredNote(loaded.file)
		? extractProseHierarchy(loaded.text, plugin.app.metadataCache.getFileCache(loaded.file))
		: (plugin.bodyScanCache?.getProseStats(loaded.doc.file.path) ??
			extractProseHierarchy(loaded.text, plugin.app.metadataCache.getFileCache(loaded.file)));
	const mentions = plugin.isIgnoredNote(loaded.file)
		? []
		: plugin.mentionIndex?.getMentionsForTarget(loaded.doc);
	return toVaultQueryMatch(
		loaded.doc,
		undefined,
		plugin.treeOrderIndex?.getRank(loaded.doc.file.path) ?? null,
		prose,
		mentions,
	);
}
