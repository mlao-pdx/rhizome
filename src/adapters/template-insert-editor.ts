import { ChangeSet, EditorSelection, Transaction } from '@codemirror/state';
import type { Editor, TFile } from 'obsidian';
import { EMPTY_FROZEN_ARRAY } from '@core/search';
import {
	applyPositionMarkerEditsToExistingNote,
	computeDocumentBodyStartOffset,
	type CursorSelectionRange,
} from '@core/templates';
import type RhizomePlugin from '../main';
import type { StagedTargetNote } from './template-create-committer';
import {
	applyMockEditorOffsets,
	buildCmEditorSelection,
	getCmEditorView,
	replaceEditorSelectionWithCursors,
} from './template-cursor-selections';
import { type CapturedEditorSelection, readEditorDocumentText } from './template-editor-selections';
import { flushOpenMarkdownViewsForFile } from './template-session';
import { readVaultNoteText } from './template-target-resolver';

export interface RenderedSelectionReplacement {
	readonly markdown: string;
	readonly cursorSelections: readonly CursorSelectionRange[];
}

/** Flushes any unsaved live editor text for `hostFile` to disk prior to commit I/O. */
export async function flushActiveEditorBufferToDisk(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile,
): Promise<void> {
	const liveEditorText = readEditorDocumentText(editor);
	await flushOpenMarkdownViewsForFile(plugin, hostFile);
	if (
		liveEditorText !== null &&
		typeof plugin.app.vault.process === 'function' &&
		(await readVaultNoteText(plugin.app, hostFile)) !== liveEditorText
	) {
		await plugin.app.vault.process(hostFile, () => liveEditorText);
	}
}

/**
 * Syncs `editor` with post-CreateBlock / post-`processFrontMatter` disk text for `hostFile`
 * (without adding an extra Undo step) and maps trigger `selections` across all body and YAML shifts.
 */
export async function syncHostEditorAndMapSelections(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile,
	preCommitDocText: string | null,
	selections: readonly CapturedEditorSelection[],
	hostStaged: StagedTargetNote | undefined,
): Promise<readonly CapturedEditorSelection[]> {
	const diskText = await readVaultNoteText(plugin.app, hostFile);
	const baseText = preCommitDocText ?? diskText;

	let cur = baseText;
	let composed = ChangeSet.empty(baseText.length);
	if (hostStaged && hostStaged.existedOnDisk && hostStaged.editSteps.length > 0) {
		for (const step of hostStaged.editSteps) {
			if (step.rendered.length === 0) continue;
			const res = applyPositionMarkerEditsToExistingNote(
				cur,
				step.rendered,
				step.mode,
				step.markers,
			);
			if (res.edits.length > 0) {
				const stepCs = ChangeSet.of(
					res.edits.map((e) => ({ from: e.from, to: e.to, insert: e.insert })),
					cur.length,
				);
				composed = composed.compose(stepCs);
			}
			cur = res.markdown;
		}
	}

	const curBodyStart = computeDocumentBodyStartOffset(cur);
	const diskBodyStart = computeDocumentBodyStartOffset(diskText);
	if (cur !== diskText && cur.slice(curBodyStart) === diskText.slice(diskBodyStart)) {
		const yamlCs = ChangeSet.of(
			[{ from: 0, to: curBodyStart, insert: diskText.slice(0, diskBodyStart) }],
			cur.length,
		);
		composed = composed.compose(yamlCs);
		cur = diskText;
	}

	const cm = getCmEditorView(editor);
	if (cm !== null) {
		const cmText = cm.state.doc.toString();
		if (cmText !== diskText) {
			if (cmText === baseText && cur === diskText && !composed.empty) {
				cm.dispatch({
					changes: composed,
					annotations: Transaction.addToHistory.of(false),
				});
			} else {
				const cmBodyStart = computeDocumentBodyStartOffset(cmText);
				if (cmText.slice(cmBodyStart) === diskText.slice(diskBodyStart)) {
					cm.dispatch({
						changes: {
							from: 0,
							to: cmBodyStart,
							insert: diskText.slice(0, diskBodyStart),
						},
						annotations: Transaction.addToHistory.of(false),
					});
				} else {
					cm.dispatch({
						changes: { from: 0, to: cmText.length, insert: diskText },
						annotations: Transaction.addToHistory.of(false),
					});
				}
			}
		}
	} else if (typeof editor.getValue === 'function' && typeof editor.setValue === 'function') {
		if (editor.getValue() !== diskText) {
			editor.setValue(diskText);
		}
	}

	if (preCommitDocText === null || composed.empty) {
		const yamlOnlyDelta = diskBodyStart - computeDocumentBodyStartOffset(baseText);
		if (yamlOnlyDelta === 0) return selections;
		const clamp = (n: number): number => Math.max(0, Math.min(diskText.length, n));
		return selections.map((s) => ({
			...s,
			anchor: clamp(s.anchor + yamlOnlyDelta),
			head: clamp(s.head + yamlOnlyDelta),
			from: clamp(s.from + yamlOnlyDelta),
			to: clamp(s.to + yamlOnlyDelta),
		}));
	}

	const hasAppendAtEnd =
		hostStaged?.editSteps.some(
			(step) =>
				step.mode.kind === 'edit' &&
				step.mode.append &&
				!step.mode.prepend &&
				step.markers === null,
		) ?? false;
	return selections.map((s) => {
		let from: number;
		let to: number;
		if (s.from < s.to) {
			from = composed.mapPos(s.from, 1);
			to = composed.mapPos(s.to, -1);
			if (to < from) to = from;
		} else {
			const assoc = hasAppendAtEnd && s.from === baseText.length ? -1 : 1;
			from = composed.mapPos(s.from, assoc);
			to = from;
		}
		const reversed = s.anchor > s.head;
		return {
			anchor: reversed ? to : from,
			head: reversed ? from : to,
			from,
			to,
			text: s.text,
			startLineZeroBased: s.startLineZeroBased,
		};
	});
}

/** Applies all `K` replacements in a single-Undo CM6 `changeByRange` transaction and maps cursors. */
export function applyMultiSelectionInsertions(
	editor: Editor,
	selections: readonly CapturedEditorSelection[],
	replacements: readonly RenderedSelectionReplacement[],
): readonly CursorSelectionRange[] {
	const cm = getCmEditorView(editor);
	if (cm !== null && typeof cm.state.changeByRange === 'function') {
		const clamp = (n: number): number => Math.max(0, Math.min(cm.state.doc.length, n));
		const effectiveSels = selections.map((s) => ({
			anchor: clamp(s.anchor),
			head: clamp(s.head),
			from: clamp(s.from),
			to: clamp(s.to),
		}));
		const rangesMatchCurrent =
			(cm.state.selection.ranges?.length ?? 0) === replacements.length &&
			effectiveSels.every((s, idx) => {
				const r = cm.state.selection.ranges![idx]!;
				return r.from === s.from && r.to === s.to;
			});
		const targetState = rangesMatchCurrent
			? cm.state
			: typeof cm.state.update === 'function'
				? cm.state.update({
						selection: buildCmEditorSelection(cm, effectiveSels, cm.state.doc.length),
					}).state
				: cm.state;
		let idx = 0;
		const byRange = targetState.changeByRange!((range) => {
			const rep = replacements[idx++] ?? {
				markdown: '',
				cursorSelections: EMPTY_FROZEN_ARRAY,
			};
			return {
				changes: { from: range.from, to: range.to, insert: rep.markdown },
				range: EditorSelection.cursor(range.from),
			};
		});
		const allFinalRanges: CursorSelectionRange[] = [];
		let cumDelta = 0;
		for (let j = 0; j < replacements.length; j++) {
			const sel = effectiveSels[j]!;
			const rep = replacements[j]!;
			const postFrom = sel.from + cumDelta;
			const postTo = postFrom + rep.markdown.length;
			cumDelta += rep.markdown.length - (sel.to - sel.from);
			if (rep.cursorSelections.length > 0) {
				for (const r of rep.cursorSelections) {
					allFinalRanges.push({ anchor: postFrom + r.anchor, head: postFrom + r.head });
				}
			} else {
				allFinalRanges.push({ anchor: postTo, head: postTo });
			}
		}
		const nextDocLen = cm.state.doc.length + cumDelta;
		cm.dispatch({
			changes: byRange.changes,
			selection: buildCmEditorSelection(cm, allFinalRanges, nextDocLen),
			scrollIntoView: true,
			userEvent: 'input',
		});
		return allFinalRanges;
	}

	if (replacements.length === 1 && typeof editor.getValue !== 'function') {
		const single = replacements[0]!;
		replaceEditorSelectionWithCursors(editor, single.markdown, single.cursorSelections);
		return single.cursorSelections.length > 0
			? single.cursorSelections
			: [{ anchor: single.markdown.length, head: single.markdown.length }];
	}

	const baseText = typeof editor.getValue === 'function' ? editor.getValue() : '';
	const clamp = (n: number): number => Math.max(0, Math.min(baseText.length, n));
	const allFinalRanges: CursorSelectionRange[] = [];
	const ascendingSpecs: Array<{ from: number; to: number; insert: string }> = [];
	let spliced = '';
	let readPos = 0;
	let cumDelta = 0;
	for (let j = 0; j < replacements.length; j++) {
		const sel = selections[j]!;
		const selFrom = clamp(sel.from);
		const selTo = Math.max(selFrom, clamp(sel.to));
		const rep = replacements[j]!;
		spliced += baseText.slice(readPos, selFrom) + rep.markdown;
		readPos = selTo;
		ascendingSpecs.push({ from: selFrom, to: selTo, insert: rep.markdown });
		const postFrom = selFrom + cumDelta;
		const postTo = postFrom + rep.markdown.length;
		cumDelta += rep.markdown.length - (selTo - selFrom);
		if (rep.cursorSelections.length > 0) {
			for (const r of rep.cursorSelections) {
				allFinalRanges.push({ anchor: postFrom + r.anchor, head: postFrom + r.head });
			}
		} else {
			allFinalRanges.push({ anchor: postTo, head: postTo });
		}
	}
	spliced += baseText.slice(readPos);

	if (typeof editor.transaction === 'function' && typeof editor.offsetToPos === 'function') {
		editor.transaction({
			changes: ascendingSpecs.map((s) => ({
				from: editor.offsetToPos(s.from),
				to: editor.offsetToPos(s.to),
				text: s.insert,
			})),
		});
	} else if (typeof editor.setValue === 'function') {
		editor.setValue(spliced);
	} else if (typeof editor.replaceSelection === 'function') {
		editor.replaceSelection(replacements.map((r) => r.markdown).join('\n\n'));
	}
	applyMockEditorOffsets(editor, spliced, allFinalRanges);
	return allFinalRanges;
}
