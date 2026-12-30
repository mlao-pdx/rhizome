import { Text } from '@codemirror/state';
import { offsetToLineChPosition } from '@core/scanner';
import {
	createEmptyUncertainBuilderDraft,
	findUncertainLiteralSpanAtOffset,
	formatUncertainInsertionForContext,
	type UncertainBuilderDraft,
} from '@core/uncertain';
import { type Editor, Notice } from 'obsidian';
import type RhizomePlugin from '../main';
import { openModalWithUnloadSignal } from '../ui/modal-lifecycle';
import { UncertainCalibrationModal } from '../ui/uncertain-calibration-modal';
import { UncertainRangeModal } from '../ui/uncertain-range-modal';
import {
	createDefaultCalibrationNoteInVault,
	loadVaultCalibrationCatalog,
} from './calibration-deck-loader';
import { trackDevPromise } from './dev-quiescence';
import { resolveEditorZone } from './codemirror/rhizome-editor-zone';
import {
	getCachedClassifiedMarkdownLines,
	getCachedInlineEditorDoc,
	isRangeExcludedForProseInline,
} from './codemirror/rhizome-inline-doc-cache';
import { getCmEditorView } from './template-cursor-selections';
import { resolveDefaultTimeZone } from './vault-property-type-store';

export interface UncertainCursorTargetPlan {
	readonly allowed: boolean;
	readonly replaceFrom: number;
	readonly replaceTo: number;
	readonly wrapInLozenge: boolean;
	readonly isTableRow: boolean;
	readonly isEditingExisting: boolean;
	readonly initialDraft: UncertainBuilderDraft;
}

function disallowedPlan(selFrom: number, selTo: number): UncertainCursorTargetPlan {
	return {
		allowed: false,
		replaceFrom: selFrom,
		replaceTo: selTo,
		wrapInLozenge: false,
		isTableRow: false,
		isEditingExisting: false,
		initialDraft: createEmptyUncertainBuilderDraft('number'),
	};
}

function isOffsetInsideFrontmatterValue(doc: Text, pos: number): boolean {
	const cached = getCachedInlineEditorDoc(doc);
	for (const ex of cached.inlineDoc.scan.excludedRanges) {
		if (ex.kind !== 'frontmatter') continue;
		if (pos <= ex.from || pos >= ex.to) return false;
		const line = doc.lineAt(pos);
		if (/^(?:---|\.\.\.)[ \t]*$/.test(line.text)) return false;
		const colonIdx = line.text.indexOf(':');
		if (colonIdx >= 0 && pos >= line.from + colonIdx + 1) return true;
		if (/^[ \t]*-[ \t]+/.test(line.text)) return true;
		return false;
	}
	return false;
}

function isOffsetInsideRhizomeInlinePropertyValue(doc: Text, pos: number): boolean {
	const cached = getCachedInlineEditorDoc(doc);
	for (const prop of cached.inlineDoc.properties) {
		if (prop.source !== 'rhizome') continue;
		if (pos >= prop.contentRange.from && pos <= prop.contentRange.to) {
			return true;
		}
	}
	return false;
}

export function resolveUncertainCursorTargetPlan(
	doc: Text,
	selFrom: number,
	selTo: number,
	options?: { readonly configDir?: string | null; readonly timeZone?: string },
): UncertainCursorTargetPlan {
	const line = doc.lineAt(selFrom);
	if (doc.lineAt(selTo).number !== line.number) {
		return disallowedPlan(selFrom, selTo);
	}

	const resolved = resolveEditorZone(doc, selFrom, options?.configDir);
	if (resolved.zone === 'fence-info') {
		return disallowedPlan(selFrom, selTo);
	}

	const classified = getCachedClassifiedMarkdownLines(doc)[line.number - 1];
	const inFrontmatterVal = isOffsetInsideFrontmatterValue(doc, selFrom);
	const inInlinePropVal = isOffsetInsideRhizomeInlinePropertyValue(doc, selFrom);

	if (resolved.zone === 'inert' && !inFrontmatterVal && !inInlinePropVal) {
		if (resolved.inRawBlock || resolved.inComment || resolved.onClosingFence) {
			return disallowedPlan(selFrom, selTo);
		}
		if (resolved.enclosingBlock === null && classified?.skipLine === true) {
			return disallowedPlan(selFrom, selTo);
		}
		if (
			resolved.enclosingBlock === null &&
			isRangeExcludedForProseInline(getCachedInlineEditorDoc(doc), selFrom, selTo)
		) {
			return disallowedPlan(selFrom, selTo);
		}
	}

	const inDirectUncertainSlot =
		inFrontmatterVal ||
		inInlinePropVal ||
		resolved.zone === 'template-outer' ||
		resolved.zone === 'rhizome-script' ||
		resolved.zone === 'query-body' ||
		resolved.zone === 'inline-lozenge' ||
		(resolved.zone === 'inline-property' &&
			resolved.colonColonOffset !== null &&
			selFrom >= resolved.colonColonOffset + 2);

	const wrapInLozenge = !inDirectUncertainSlot;

	// GFM table pipe escaping (`\|`) applies strictly to inline `◊ ...` lozenges on GFM table rows,
	// where GFM cell splitting occurs and `unescapeTablePipes` normalizes `\|` back to `|` on read.
	// Rhizome `%%...%%` inline properties are read raw by `parseInlineDocument` and masked by Obsidian.
	const isLozengeOnTableRow =
		resolved.zone === 'inline-lozenge'
			? resolved.isTableRow
			: wrapInLozenge && Boolean(classified?.isTableRow);

	if (inDirectUncertainSlot && selFrom === selTo) {
		const timeZone = options?.timeZone ?? resolveDefaultTimeZone();
		const hit = findUncertainLiteralSpanAtOffset(
			line.text,
			selFrom - line.from,
			isLozengeOnTableRow,
			timeZone,
		);
		if (hit !== null) {
			return {
				allowed: true,
				replaceFrom: line.from + hit.from,
				replaceTo: line.from + hit.to,
				wrapInLozenge: false,
				isTableRow: isLozengeOnTableRow,
				isEditingExisting: true,
				initialDraft: hit.draft,
			};
		}
	}

	return {
		allowed: true,
		replaceFrom: selFrom,
		replaceTo: selTo,
		wrapInLozenge,
		isTableRow: isLozengeOnTableRow,
		isEditingExisting: false,
		initialDraft: createEmptyUncertainBuilderDraft('number'),
	};
}

function readEditorDocAndSelection(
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

export function applyVerifiedUncertainEditorReplace(
	editor: Editor,
	from: number,
	to: number,
	expectedSlice: string,
	insert: string,
): boolean {
	const cursorAfter = from + insert.length;
	const cmView = getCmEditorView(editor);
	if (cmView) {
		const doc = cmView.state.doc;
		if (from < 0 || to > doc.length || doc.sliceString(from, to) !== expectedSlice) {
			return false;
		}
		cmView.dispatch({
			changes: { from, to, insert },
			selection: { anchor: cursorAfter, head: cursorAfter },
		});
		cmView.focus?.();
		return true;
	}
	const before = editor.getValue();
	if (from < 0 || to > before.length || before.slice(from, to) !== expectedSlice) {
		return false;
	}
	const fromPos = editor.offsetToPos(from);
	const toPos = editor.offsetToPos(to);
	const updated = before.slice(0, from) + insert + before.slice(to);
	const endPos = offsetToLineChPosition(updated, cursorAfter);
	editor.transaction({
		changes: [{ from: fromPos, to: toPos, text: insert }],
		selection: { from: endPos, to: endPos },
	});
	return true;
}

export async function openCalibrationTrainerModal(plugin: RhizomePlugin): Promise<void> {
	const signal = plugin.unloadSignal;
	if (signal?.aborted) return;
	await plugin.waitForVaultReady(signal ?? undefined);
	if (signal?.aborted) return;

	const getFolderConfig = () => plugin.getTemplateFolderConfig();
	const catalog = await loadVaultCalibrationCatalog(
		plugin.app,
		getFolderConfig(),
		plugin.loggerAdapter,
		signal,
	);
	if (signal?.aborted) return;

	openModalWithUnloadSignal(
		new UncertainCalibrationModal(plugin.app, {
			catalog,
			onCreateDefaultDeck: () =>
				createDefaultCalibrationNoteInVault(
					plugin.app,
					getFolderConfig(),
					plugin.loggerAdapter,
					plugin.unloadSignal,
				),
		}),
		signal,
	);
}

/**
 * Registers **Insert uncertain range** and **Calibrate 90% range estimation** with zero default hotkeys.
 */
export function registerUncertainCommands(plugin: RhizomePlugin): void {
	let cachedTimeZone: string | null = null;
	const getTimeZone = (): string => {
		cachedTimeZone ??= resolveDefaultTimeZone();
		return cachedTimeZone;
	};

	plugin.addCommand({
		id: 'insert-uncertain-range',
		name: 'Insert uncertain range',
		editorCheckCallback: (checking, editor, ctx) => {
			const file = ctx.file;
			if (
				!file ||
				typeof file.extension !== 'string' ||
				file.extension.toLowerCase() !== 'md'
			) {
				return false;
			}
			const snap = readEditorDocAndSelection(editor);
			if (!snap) return false;
			const timeZone = getTimeZone();
			const plan = resolveUncertainCursorTargetPlan(snap.doc, snap.selFrom, snap.selTo, {
				configDir: plugin.app.vault.configDir,
				timeZone,
			});
			if (!plan.allowed) return false;
			if (!checking) {
				const expectedSlice = snap.doc.sliceString(plan.replaceFrom, plan.replaceTo);
				openModalWithUnloadSignal(
					new UncertainRangeModal(plugin.app, {
						initialDraft: plan.initialDraft,
						isEditingExisting: plan.isEditingExisting,
						wrapInLozenge: plan.wrapInLozenge,
						isTableRow: plan.isTableRow,
						timeZone,
						onSubmit: (literal) => {
							const formatted = formatUncertainInsertionForContext(literal, {
								wrapInLozenge: plan.wrapInLozenge,
								isTableRow: plan.isTableRow,
							});
							const applied = applyVerifiedUncertainEditorReplace(
								editor,
								plan.replaceFrom,
								plan.replaceTo,
								expectedSlice,
								formatted,
							);
							if (!applied) {
								new Notice(
									'Could not insert uncertain range because the note changed while the dialog was open.',
								);
							}
						},
						onOpenCalibrationTrainer: () => {
							const p = openCalibrationTrainerModal(plugin);
							if (__DEV__) {
								void trackDevPromise(plugin.app, p, 'calibration.openModal');
							}
						},
					}),
					plugin.unloadSignal,
				);
			}
			return true;
		},
	});

	plugin.addCommand({
		id: 'calibrate-uncertain-estimation',
		name: 'Calibrate 90% range estimation',
		callback: () => {
			const p = openCalibrationTrainerModal(plugin);
			if (__DEV__) {
				void trackDevPromise(plugin.app, p, 'calibration.openModal');
			}
		},
	});
}
