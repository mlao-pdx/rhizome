import type { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { WorkspaceLeaf } from 'obsidian';
import {
	type BddInlinePropertyDecorationInfo,
	extractInlinePropertyDecorations,
} from './bdd-inline-decorations-helpers';
import { type ProbeCmBridge, ProbeError } from './probe-harness';

export type { BddInlinePropertyDecorationInfo };

/** Zero-based `{ line, ch }` editor position or UTF-16 character offset. */
export type BddEditorPosition = { readonly line: number; readonly ch: number } | number;

/** Input specification for a single CodeMirror 6 selection range. */
export interface BddSelectionRangeSpec {
	readonly anchor: BddEditorPosition;
	readonly head?: BddEditorPosition | undefined;
}

/** Resolved selection range in both UTF-16 offsets and zero-based `{ line, ch }` coordinates. */
export interface BddResolvedRange {
	readonly anchor: number;
	readonly head: number;
	readonly from: number;
	readonly to: number;
	readonly anchorPos: { readonly line: number; readonly ch: number };
	readonly headPos: { readonly line: number; readonly ch: number };
	readonly selectedText: string;
}

/** Structured snapshot of a `@codemirror/lint` diagnostic active on an open editor. */
export interface BddLintDiagnosticSnapshot {
	readonly from: number;
	readonly to: number;
	readonly line: number;
	readonly severity: string;
	readonly source: string | null;
	readonly message: string;
	readonly code: string | null;
	readonly badge: string | null;
	readonly hint: string | null;
	readonly actions: readonly string[];
}

/** Mounted Live Preview `InlineRhizomeWidget` replacement decoration inside CM6 state. */
export interface BddCm6InlineWidgetInfo {
	readonly expr: string;
	readonly from: number;
	readonly to: number;
	readonly line: number;
	readonly kind: 'output' | 'empty' | 'error';
	readonly markdown: string;
	readonly diagnosticCode: string | null;
}

/** Structured CodeMirror 6 editor, selection, lint, and Live Preview widget snapshot. */
export interface BddCm6Snapshot {
	readonly value: string;
	readonly lineCount: number;
	readonly cursor: { readonly line: number; readonly ch: number; readonly offset: number };
	readonly selections: readonly BddResolvedRange[];
	readonly diagnostics: readonly BddLintDiagnosticSnapshot[];
	readonly replacedInlineWidgets: readonly BddCm6InlineWidgetInfo[];
	readonly inlinePropertyDecorations: readonly BddInlinePropertyDecorationInfo[];
	readonly revealedInlineSources: readonly string[];
	readonly compositionFrozen: boolean;
}

/** Extracts the active CodeMirror 6 `EditorView` from a scenario `WorkspaceLeaf`. */
export function getLeafCmView(leaf: WorkspaceLeaf, path: string): EditorView {
	const cm = (leaf.view as { editor?: { cm?: EditorView } }).editor?.cm;
	if (!cm || !cm.state) {
		throw new ProbeError(
			'PROBE_RUNTIME_ERROR',
			`Scenario leaf for "${path}" does not expose an active CodeMirror 6 EditorView.`,
		);
	}
	return cm;
}

/** Resolves a `{ line, ch }` or numeric `BddEditorPosition` into a clamped UTF-16 offset. */
export function resolveEditorOffset(view: EditorView, pos: BddEditorPosition): number {
	const doc = view.state.doc;
	if (typeof pos === 'number') return Math.max(0, Math.min(doc.length, Math.trunc(pos)));
	const lineNum = Math.max(1, Math.min(doc.lines, Math.trunc(pos.line) + 1));
	const lineInfo = doc.line(lineNum);
	return lineInfo.from + Math.max(0, Math.min(lineInfo.length, Math.trunc(pos.ch)));
}

/** Converts a UTF-16 offset into zero-based `{ line, ch }` coordinates. */
export function offsetToLineCh(
	view: EditorView,
	offset: number,
): { readonly line: number; readonly ch: number } {
	const clamped = Math.max(0, Math.min(view.state.doc.length, Math.trunc(offset)));
	const lineInfo = view.state.doc.lineAt(clamped);
	return { line: lineInfo.number - 1, ch: clamped - lineInfo.from };
}

/** Dispatches one or more `EditorSelection` ranges onto `view` using Obsidian's singleton CM6 state. */
export function setCmSelections(
	view: EditorView,
	cmBridge: ProbeCmBridge | undefined,
	ranges: readonly BddSelectionRangeSpec[],
	mainIndex: number = 0,
): void {
	if (ranges.length === 0) {
		throw new ProbeError('INVALID_INPUT', 'At least one selection range is required.');
	}
	const resolved = ranges.map((r) => ({
		anchor: resolveEditorOffset(view, r.anchor),
		head:
			r.head !== undefined
				? resolveEditorOffset(view, r.head)
				: resolveEditorOffset(view, r.anchor),
	}));
	const safeMain = Math.max(0, Math.min(resolved.length - 1, Math.trunc(mainIndex)));
	const Ctor = view.state.selection.constructor as typeof EditorSelection;
	const selection = cmBridge
		? cmBridge.createSelection(view.state, resolved, safeMain)
		: Ctor.create(
				resolved.map((r) => Ctor.range(r.anchor, r.head)),
				safeMain,
			);
	view.dispatch({ selection, scrollIntoView: true });
}

/** Places a single collapsed cursor at `pos` on `view`. */
export function setCmCursor(
	view: EditorView,
	cmBridge: ProbeCmBridge | undefined,
	pos: BddEditorPosition,
): void {
	setCmSelections(view, cmBridge, [{ anchor: pos }], 0);
}

function norm(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

/** Forces idle `@codemirror/lint` sources on `view`, yields one macrotask, and collects diagnostics. */
export async function inspectCmLintDiagnostics(
	view: EditorView,
	cmBridge: ProbeCmBridge | undefined,
): Promise<BddLintDiagnosticSnapshot[]> {
	if (cmBridge) {
		cmBridge.forceLinting(view);
	} else {
		const plugins = (view as unknown as { plugins?: ReadonlyArray<{ value?: unknown }> })
			.plugins;
		for (const p of plugins ?? []) {
			const val = p.value as { force?: () => void; lintTime?: unknown } | undefined;
			if (val && typeof val.force === 'function' && 'lintTime' in val) {
				val.force();
				break;
			}
		}
	}
	await new Promise<void>((resolve) => setTimeout(resolve, 0));

	const items: BddLintDiagnosticSnapshot[] = [];
	if (cmBridge) {
		cmBridge.forEachDiagnostic(view.state, (diag, from, to) => {
			let code: string | null = null;
			let badge: string | null = null;
			let hint: string | null = null;
			if (typeof diag.renderMessage === 'function') {
				try {
					const el = diag.renderMessage(view) as HTMLElement;
					code =
						norm(el?.querySelector?.('.cm-rhizome-tooltip-code')?.textContent) || null;
					badge =
						norm(el?.querySelector?.('.cm-rhizome-tooltip-badge')?.textContent) || null;
					hint =
						norm(el?.querySelector?.('.cm-rhizome-tooltip-hint')?.textContent) || null;
				} catch {
					// Ignore synthetic mock renderMessage errors.
				}
			}
			items.push({
				from,
				to,
				line: offsetToLineCh(view, from).line,
				severity: diag.severity,
				source: diag.source ?? null,
				message: diag.message,
				code,
				badge,
				hint,
				actions: (diag.actions ?? []).map((a) => a.name),
			});
		});
	}
	return items;
}

interface DecoSetLike {
	between(
		from: number,
		to: number,
		cb: (from: number, to: number, val: { spec?: { widget?: unknown } }) => void,
	): void;
}

/** Captures cursor/selections, forced `@codemirror/lint` diagnostics, and Live Preview widget state. */
export async function inspectCm6Snapshot(
	view: EditorView,
	cmBridge: ProbeCmBridge | undefined,
): Promise<BddCm6Snapshot> {
	const diagnostics = await inspectCmLintDiagnostics(view, cmBridge);
	const doc = view.state.doc;
	const main = view.state.selection.main;
	const mainPos = offsetToLineCh(view, main.head);
	const selections: BddResolvedRange[] = view.state.selection.ranges.map((r) => ({
		anchor: r.anchor,
		head: r.head,
		from: r.from,
		to: r.to,
		anchorPos: offsetToLineCh(view, r.anchor),
		headPos: offsetToLineCh(view, r.head),
		selectedText: doc.sliceString(r.from, r.to),
	}));

	const replacedInlineWidgets: BddCm6InlineWidgetInfo[] = [];
	const stateValues = (view.state as unknown as { values?: readonly unknown[] }).values ?? [];
	let compositionFrozen = false;
	for (const fieldVal of stateValues) {
		if (!fieldVal || typeof fieldVal !== 'object' || !('compositionFrozen' in fieldVal))
			continue;
		if ((fieldVal as { compositionFrozen?: unknown }).compositionFrozen === true) {
			compositionFrozen = true;
		}
		const decoSet = (fieldVal as { decorations?: DecoSetLike }).decorations;
		if (!decoSet || typeof decoSet.between !== 'function') continue;
		decoSet.between(0, doc.length, (from, to, deco) => {
			const w = deco.spec?.widget as
				| {
						expr?: unknown;
						result?:
							| { readonly ok: true; readonly markdown: string }
							| {
									readonly ok: false;
									readonly diagnostic: { readonly code: string };
							  };
				  }
				| undefined;
			if (!w || typeof w.expr !== 'string' || !w.result) return;
			replacedInlineWidgets.push({
				expr: w.expr,
				from,
				to,
				line: offsetToLineCh(view, from).line,
				kind: !w.result.ok
					? 'error'
					: w.result.markdown.trim().length === 0
						? 'empty'
						: 'output',
				markdown: w.result.ok ? w.result.markdown : '',
				diagnosticCode: w.result.ok ? null : w.result.diagnostic.code,
			});
		});
	}

	const contentDom = (view as { contentDOM?: HTMLElement }).contentDOM;
	const revealedInlineSources = contentDom
		? Array.from(contentDom.querySelectorAll<HTMLElement>('.cm-inline-code'))
				.map((el) => norm(el.textContent))
				.filter((t) => t.includes('◊'))
		: [];

	return {
		value: doc.toString(),
		lineCount: doc.lines,
		cursor: { line: mainPos.line, ch: mainPos.ch, offset: main.head },
		selections,
		diagnostics,
		replacedInlineWidgets,
		inlinePropertyDecorations: extractInlinePropertyDecorations(view),
		revealedInlineSources,
		compositionFrozen,
	};
}
