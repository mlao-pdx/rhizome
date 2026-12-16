import { EditorSelection } from '@codemirror/state';
import {
	type App,
	type Editor,
	type EditorPosition,
	type TFile,
	type WorkspaceLeaf,
} from 'obsidian';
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
		readonly doc: {
			readonly length: number;
			toString(): string;
			sliceString?(from: number, to?: number): string;
			lineAt?(pos: number): { readonly number: number };
		};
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

function offsetToLineCh(
	lineStarts: readonly number[],
	docLen: number,
	rawOff: number,
): EditorPosition {
	const clamped = Math.max(0, Math.min(docLen, Math.trunc(rawOff)));
	let lo = 0;
	let hi = lineStarts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (lineStarts[mid]! <= clamped) {
			lo = mid;
		} else {
			hi = mid - 1;
		}
	}
	return { line: lo, ch: clamped - lineStarts[lo]! };
}

export function applyMockEditorOffsets(
	editor: unknown,
	docText: string,
	absRanges: readonly CursorSelectionRange[],
): void {
	if (!editor || typeof editor !== 'object' || absRanges.length === 0) {
		return;
	}
	const ed = editor as {
		offsetToPos?: (offset: number) => EditorPosition;
		setSelections?: (ranges: Array<{ anchor: EditorPosition; head?: EditorPosition }>) => void;
		setSelection?: (anchor: EditorPosition, head?: EditorPosition) => void;
		setCursor?: (pos: EditorPosition) => void;
	};
	const hasOffsetToPos = typeof ed.offsetToPos === 'function';
	const lineStarts = hasOffsetToPos ? null : buildLineStarts(docText);
	const toPos = (rawOff: number): EditorPosition => {
		const clamped = Math.max(0, Math.min(docText.length, Math.trunc(rawOff)));
		return hasOffsetToPos
			? ed.offsetToPos!(clamped)
			: offsetToLineCh(lineStarts!, docText.length, clamped);
	};
	if (typeof ed.setSelections === 'function') {
		ed.setSelections(absRanges.map((r) => ({ anchor: toPos(r.anchor), head: toPos(r.head) })));
	} else {
		const first = absRanges[0]!;
		if (first.anchor !== first.head && typeof ed.setSelection === 'function') {
			ed.setSelection(toPos(first.anchor), toPos(first.head));
		} else if (typeof ed.setCursor === 'function') {
			ed.setCursor(toPos(first.head));
		}
	}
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

	const startOffset =
		typeof editor.getCursor === 'function' && typeof editor.posToOffset === 'function'
			? editor.posToOffset(editor.getCursor('from'))
			: 0;
	editor.replaceSelection(markdown);
	const postText = typeof editor.getValue === 'function' ? editor.getValue() : markdown;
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
	const editor = (leaf.view as { readonly editor?: unknown } | undefined)?.editor;
	if (!editor) {
		return;
	}
	const cm = getCmEditorView(editor);
	const edWithVal = editor as { getValue?: () => string; setValue?: (v: string) => void };
	const needsDiskRead =
		hasFrontmatterMutations || (cm === null && typeof edWithVal.getValue !== 'function');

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

	const currentEditorText =
		typeof edWithVal.getValue === 'function' ? edWithVal.getValue() : null;
	let effectiveText = currentEditorText ?? diskText ?? '';
	if (
		diskText !== null &&
		currentEditorText !== null &&
		currentEditorText !== diskText &&
		typeof edWithVal.setValue === 'function'
	) {
		const curBodyStart = computeDocumentBodyStartOffset(currentEditorText);
		const dBodyStart = computeDocumentBodyStartOffset(diskText);
		if (currentEditorText.slice(curBodyStart) === diskText.slice(dBodyStart)) {
			edWithVal.setValue(diskText);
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
 * no `.md` note is focused or when excluded via `◊Rhizome.001`), without polluting `documentCache`.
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
	return loaded ? toVaultQueryMatch(loaded.doc) : null;
}
