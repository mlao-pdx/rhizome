import { Text } from '@codemirror/state';
import { offsetToLineChPosition } from '@core/scanner';
import type { Editor, MarkdownFileInfo, MarkdownView } from 'obsidian';
import type RhizomePlugin from '../main';
import { computeToggleBlockCommentEdit } from './block-authoring-comment';
import {
	computeFormatRhizomeCodeblockPlan,
	type FormatBlockTransactionPlan,
} from './codemirror/rhizome-codeblock-auto-format';
import type { FencedRhizomeBlock } from './codemirror/rhizome-code-blocks';
import { resolveEditorZone, type TemplateDelimiterSpan } from './codemirror/rhizome-editor-zone';
import { getCmEditorView } from './template-cursor-selections';

export { computeFormatRhizomeCodeblockPlan, computeToggleBlockCommentEdit };

export interface AtomicBlockCommandEdit {
	readonly from: number;
	readonly to: number;
	readonly insert: string;
	readonly selAnchor: number;
	readonly selHead: number;
}

function readDocAndSelection(
	editor: Editor,
): { readonly doc: Text; readonly selFrom: number; readonly selTo: number } | null {
	const cmView = getCmEditorView(editor);
	if (cmView) {
		const ranges = cmView.state.selection.ranges;
		if (ranges && ranges.length !== 1) return null;
		const main = cmView.state.selection.main;
		return { doc: cmView.state.doc, selFrom: main.from, selTo: main.to };
	}
	const raw = editor.getValue();
	const selFrom = editor.posToOffset(editor.getCursor('from'));
	const selTo = editor.posToOffset(editor.getCursor('to'));
	return { doc: Text.of(raw.split('\n')), selFrom, selTo };
}

function applyFallbackEditorChanges(
	editor: Editor,
	changes: readonly { readonly from: number; readonly to: number; readonly insert: string }[],
	anchor: number,
	head: number,
): void {
	const before = editor.getValue();
	let updated = '';
	let cur = 0;
	for (const ch of changes) {
		updated += before.slice(cur, ch.from) + ch.insert;
		cur = ch.to;
	}
	updated += before.slice(cur);
	editor.transaction({
		changes: changes.map((c) => ({
			from: editor.offsetToPos(c.from),
			to: editor.offsetToPos(c.to),
			text: c.insert,
		})),
		selection: {
			from: offsetToLineChPosition(updated, anchor),
			to: offsetToLineChPosition(updated, head),
		},
	});
}

function dispatchAtomicBlockEdit(editor: Editor, edit: AtomicBlockCommandEdit): void {
	const cmView = getCmEditorView(editor);
	if (cmView) {
		cmView.dispatch({
			changes: { from: edit.from, to: edit.to, insert: edit.insert },
			selection: { anchor: edit.selAnchor, head: edit.selHead },
		});
		return;
	}
	applyFallbackEditorChanges(editor, [edit], edit.selAnchor, edit.selHead);
}

function findActiveTemplateDelimiter(
	doc: Text,
	pos: number,
	configDir?: string | null,
): TemplateDelimiterSpan | null {
	const direct = resolveEditorZone(doc, pos, configDir);
	const cand =
		direct.zone === 'template-outer'
			? (direct.delimiter ?? direct.touchingDelimiter)
			: direct.zone === 'inert'
				? direct.touchingDelimiter
				: null;
	if (cand?.closed && cand.tagName !== '#') {
		return cand;
	}
	if (pos >= 2) {
		const prev2 = doc.sliceString(pos - 2, pos);
		if (prev2 === '}}' || prev2 === '%}') {
			const back = resolveEditorZone(doc, pos - 1, configDir);
			const backCand =
				back.zone === 'template-outer'
					? (back.delimiter ?? back.touchingDelimiter)
					: back.zone === 'inert'
						? back.touchingDelimiter
						: null;
			if (backCand?.closed && backCand.to === pos && backCand.tagName !== '#') {
				return backCand;
			}
		}
	}
	return null;
}

/**
 * Cycles symmetric whitespace trimming (`{{ expr }}` and `{{- expr -}}`, or `{% tag %}` and
 * `{%- tag -%}`) while preserving relative caret offset.
 */
export function computeToggleWhitespaceTrimmingEdit(
	doc: Text,
	selFrom: number,
	selTo: number,
	configDir?: string | null,
): AtomicBlockCommandEdit | null {
	if (selFrom !== selTo) return null;
	const d = findActiveTemplateDelimiter(doc, selFrom, configDir);
	if (!d) return null;

	const rawTag = doc.sliceString(d.from, d.to);
	const openLen = d.leftTrim ? 3 : 2;
	const closeLen = d.rightTrim ? 3 : 2;
	const rawBody = rawTag.slice(openLen, rawTag.length - closeLen);
	const removeTrim = d.leftTrim && d.rightTrim;

	const nextOpen = d.kind === 'output' ? (removeTrim ? '{{' : '{{-') : removeTrim ? '{%' : '{%-';
	const nextClose = d.kind === 'output' ? (removeTrim ? '}}' : '-}}') : removeTrim ? '%}' : '-%}';
	const needsLeadSpace =
		rawBody.length > 0 && rawBody[0] !== ' ' && rawBody[0] !== '\t' && rawBody[0] !== '\n';
	const needsTrailSpace =
		rawBody.length > 0 &&
		rawBody[rawBody.length - 1] !== ' ' &&
		rawBody[rawBody.length - 1] !== '\t' &&
		rawBody[rawBody.length - 1] !== '\n';
	const normalizedBody = `${needsLeadSpace ? ' ' : ''}${rawBody}${needsTrailSpace ? ' ' : ''}`;
	const insert = `${nextOpen}${normalizedBody}${nextClose}`;

	const relCaret = selFrom - d.from;
	let nextRelCaret: number;
	if (relCaret <= openLen) {
		nextRelCaret = Math.min(nextOpen.length, relCaret);
	} else if (relCaret >= rawTag.length - closeLen) {
		const distFromEnd = rawTag.length - relCaret;
		nextRelCaret = Math.max(nextOpen.length, insert.length - distFromEnd);
	} else {
		const bodyOffset = relCaret - openLen + (needsLeadSpace ? 1 : 0);
		nextRelCaret = nextOpen.length + bodyOffset;
	}
	const clampedAnchor = d.from + Math.max(0, Math.min(insert.length, nextRelCaret));
	return {
		from: d.from,
		to: d.to,
		insert,
		selAnchor: clampedAnchor,
		selHead: clampedAnchor,
	};
}

function resolveEnclosingCompleteBlock(
	doc: Text,
	pos: number,
	configDir?: string | null,
): FencedRhizomeBlock | null {
	const resolved = resolveEditorZone(doc, pos, configDir);
	if (
		resolved.zone === 'fence-info' ||
		resolved.zone === 'template-outer' ||
		resolved.zone === 'rhizome-script' ||
		resolved.zone === 'query-body' ||
		resolved.zone === 'inert'
	) {
		return resolved.enclosingBlock;
	}
	return null;
}

/**
 * Flips the enclosing codeblock's opening fence flavor (`rhizome` and `rhizome-sample`) while
 * preserving fence arguments and adjusting selection offsets.
 */
export function computeToggleSampleWorkbenchEdit(
	doc: Text,
	selFrom: number,
	selTo: number,
	configDir?: string | null,
): AtomicBlockCommandEdit | null {
	const block = resolveEnclosingCompleteBlock(doc, selFrom, configDir);
	if (!block) return null;
	if (
		selTo > selFrom &&
		resolveEnclosingCompleteBlock(doc, selTo, configDir)?.fenceStartLine !==
			block.fenceStartLine
	) {
		return null;
	}

	const fenceLine = doc.line(block.fenceStartLine);
	const m = /^( {0,3}(?:`{3,}|~{3,})[ \t]*)(rhizome(?:-sample)?)(?![a-zA-Z0-9_-])/i.exec(
		fenceLine.text,
	);
	if (!m) return null;

	const flavorStart = fenceLine.from + m[1]!.length;
	const oldFlavor = m[2]!;
	const flavorEnd = flavorStart + oldFlavor.length;
	const newFlavor = oldFlavor.toLowerCase() === 'rhizome-sample' ? 'rhizome' : 'rhizome-sample';
	const delta = newFlavor.length - oldFlavor.length;

	const mapOffset = (off: number): number => {
		if (off <= flavorStart) return off;
		if (off <= flavorEnd) return flavorStart + newFlavor.length;
		return off + delta;
	};

	return {
		from: flavorStart,
		to: flavorEnd,
		insert: newFlavor,
		selAnchor: mapOffset(selFrom),
		selHead: mapOffset(selTo),
	};
}

/**
 * Registers the 3 zero-default-hotkey Stage 5.6 block authoring commands.
 */
export function registerBlockAuthoringCommands(plugin: RhizomePlugin): void {
	const configDir = () => plugin.app.vault.configDir;

	plugin.addCommand({
		id: 'toggle-whitespace-trimming',
		name: 'Toggle template whitespace trimming',
		editorCheckCallback: (checking, editor) => {
			const snap = readDocAndSelection(editor);
			if (!snap) return false;
			const edit = computeToggleWhitespaceTrimmingEdit(
				snap.doc,
				snap.selFrom,
				snap.selTo,
				configDir(),
			);
			if (edit === null) return false;
			if (!checking) dispatchAtomicBlockEdit(editor, edit);
			return true;
		},
	});

	plugin.addCommand({
		id: 'toggle-sample-workbench',
		name: 'Toggle sample workbench',
		editorCheckCallback: (checking, editor) => {
			const snap = readDocAndSelection(editor);
			if (!snap) return false;
			const edit = computeToggleSampleWorkbenchEdit(
				snap.doc,
				snap.selFrom,
				snap.selTo,
				configDir(),
			);
			if (edit === null) return false;
			if (!checking) dispatchAtomicBlockEdit(editor, edit);
			return true;
		},
	});

	plugin.addCommand({
		id: 'toggle-block-comment',
		name: 'Toggle block comment',
		editorCheckCallback: (checking, editor) => {
			const snap = readDocAndSelection(editor);
			if (!snap) return false;
			const edit = computeToggleBlockCommentEdit(
				snap.doc,
				snap.selFrom,
				snap.selTo,
				configDir(),
			);
			if (edit === null) return false;
			if (!checking) dispatchAtomicBlockEdit(editor, edit);
			return true;
		},
	});

	plugin.addCommand({
		id: 'format-rhizome-codeblock',
		name: 'Format codeblock',
		editorCheckCallback: (checking, editor, ctx: MarkdownView | MarkdownFileInfo) => {
			const snap = readDocAndSelection(editor);
			if (!snap) return false;
			const plan: FormatBlockTransactionPlan | null = computeFormatRhizomeCodeblockPlan(
				snap.doc,
				snap.selFrom,
				snap.selTo,
				{
					sourcePath: ctx.file?.path ?? null,
					folders: plugin.getTemplateFolderConfig(),
				},
			);
			if (!plan || !plan.ok) return false;
			if (!checking && plan.changed && plan.changes.length > 0) {
				const cmView = getCmEditorView(editor);
				if (cmView) {
					cmView.dispatch({
						changes: plan.changes,
						selection: { anchor: plan.mappedAnchor, head: plan.mappedHead },
						userEvent: 'rhizome.format.command',
					});
				} else {
					applyFallbackEditorChanges(
						editor,
						plan.changes,
						plan.mappedAnchor,
						plan.mappedHead,
					);
				}
			}
			return true;
		},
	});
}
