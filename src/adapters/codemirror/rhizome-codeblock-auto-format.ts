import { ChangeSet, type Text, Transaction } from '@codemirror/state';
import { type EditorView, type PluginValue, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import {
	formatRhizomeCodeblock,
	type CodeblockFormatEdit,
	type FormatRhizomeOptions,
	type TemplateFolderConfig,
} from '@core/templates';
import { resolveEditorHostFile } from './rhizome-analysis-cache';
import { findRhizomeCodeBlocks, type FencedRhizomeBlock } from './rhizome-code-blocks';
import { resolveEditorZone } from './rhizome-editor-zone';
import { isInlinePropertyCompositionFrozen } from './rhizome-inline-property-live-preview';
import { isEditorSuggestPopupOpen } from './rhizome-prose-navigation-keys';

const RHIZOME_AUTO_FORMAT_USER_EVENT = 'rhizome.format.auto';

export interface FormatBlockTransactionPlan {
	readonly ok: boolean;
	readonly changed: boolean;
	readonly changes: readonly {
		readonly from: number;
		readonly to: number;
		readonly insert: string;
	}[];
	readonly mappedAnchor: number;
	readonly mappedHead: number;
}

/**
 * Computes surgical document-level replacements (`changes`) and mapped selection offsets for
 * formatting the enclosing closed `rhizome` / `rhizome-sample` codeblock at `[selFrom, selTo]`.
 * Returns `null` when `[selFrom, selTo]` is not inside a closed top-level `rhizome[-sample]` block
 * or when Pass-1 validation fails.
 */
export function computeFormatRhizomeCodeblockPlan(
	doc: Text,
	selFrom: number,
	selTo: number,
	options?: {
		readonly sourcePath?: string | null | undefined;
		readonly folders?: TemplateFolderConfig | undefined;
	},
): FormatBlockTransactionPlan | null {
	const resolvedStart = resolveEditorZone(doc, selFrom, options?.folders?.configDir);
	const block =
		resolvedStart.zone === 'fence-info' ||
		resolvedStart.zone === 'template-outer' ||
		resolvedStart.zone === 'rhizome-script' ||
		resolvedStart.zone === 'query-body' ||
		resolvedStart.zone === 'inert'
			? resolvedStart.enclosingBlock
			: null;
	if (!block) return null;

	if (selTo > selFrom) {
		const resolvedEnd = resolveEditorZone(doc, selTo, options?.folders?.configDir);
		const endBlock =
			resolvedEnd.zone === 'fence-info' ||
			resolvedEnd.zone === 'template-outer' ||
			resolvedEnd.zone === 'rhizome-script' ||
			resolvedEnd.zone === 'query-body' ||
			resolvedEnd.zone === 'inert'
				? resolvedEnd.enclosingBlock
				: null;
		if (endBlock?.fenceStartLine !== block.fenceStartLine) return null;
	}

	return buildBlockFormatPlanForBlock(doc, block, selFrom, selTo, options);
}

function buildBlockFormatPlanForBlock(
	doc: Text,
	block: FencedRhizomeBlock,
	selFrom: number,
	selTo: number,
	options?: {
		readonly sourcePath?: string | null | undefined;
		readonly folders?: TemplateFolderConfig | undefined;
		readonly onlyBlockRelativeRange?:
			{ readonly from: number; readonly to: number } | undefined;
	},
): FormatBlockTransactionPlan | null {
	const fmtOpts: FormatRhizomeOptions = {
		...(options?.sourcePath ? { sourcePath: options.sourcePath } : {}),
		...(options?.folders ? { folderConfig: options.folders } : {}),
		...(options?.onlyBlockRelativeRange ? { onlyRange: options.onlyBlockRelativeRange } : {}),
	};

	const result = formatRhizomeCodeblock(block.source, fmtOpts);
	if (!result.ok) return null;
	if (!result.changed || result.edits.length === 0) {
		return {
			ok: true,
			changed: false,
			changes: [],
			mappedAnchor: selFrom,
			mappedHead: selTo,
		};
	}

	const docChanges = result.edits.map((ed: CodeblockFormatEdit) => ({
		from: block.bodyFrom + ed.from,
		to: block.bodyFrom + ed.to,
		insert: ed.insert,
	}));
	const cs = ChangeSet.of(docChanges, doc.length);
	return {
		ok: true,
		changed: true,
		changes: docChanges,
		mappedAnchor: cs.mapPos(selFrom, 1),
		mappedHead: cs.mapPos(selTo, 1),
	};
}

function isUndoOrRedoTransaction(tr: Transaction): boolean {
	return tr.isUserEvent('undo') || tr.isUserEvent('redo');
}

function isLocalUserEditTransaction(tr: Transaction): boolean {
	if (tr.isUserEvent(RHIZOME_AUTO_FORMAT_USER_EVENT)) return false;
	if (isUndoOrRedoTransaction(tr)) return false;
	return (
		tr.isUserEvent('input') ||
		tr.isUserEvent('delete') ||
		tr.isUserEvent('move') ||
		tr.isUserEvent('rhizome.quickfix') ||
		tr.isUserEvent('rhizome.suggest')
	);
}

function findClosedBlockContaining(doc: Text, pos: number): FencedRhizomeBlock | null {
	for (const b of findRhizomeCodeBlocks(doc)) {
		const fenceLineFrom = doc.line(b.fenceStartLine).from;
		const closeLineTo =
			b.bodyTo < doc.length ? doc.lineAt(Math.min(doc.length, b.bodyTo + 1)).to : b.bodyTo;
		if (pos >= fenceLineFrom && pos <= closeLineTo) {
			return b;
		}
	}
	return null;
}

export interface RhizomeAutoFormatExtensionOptions {
	readonly isAutoFormatEnabled: () => boolean;
	readonly getTemplateFolderConfig: () => TemplateFolderConfig;
	readonly isSuggestOpen?: (() => boolean) | undefined;
}

export function createRhizomeAutoFormatController(
	options: RhizomeAutoFormatExtensionOptions,
): PluginValue {
	let dirtyBlockStartLine: number | null = null;
	let dirtyDelimiter: {
		readonly blockStartLine: number;
		readonly from: number;
		readonly to: number;
	} | null = null;
	let pendingGeneration = 0;

	const scheduleFormatPass = (
		view: EditorView,
		fenceStartLine: number,
		onlyBlockRelativeRange: { readonly from: number; readonly to: number } | null,
	): void => {
		const gen = ++pendingGeneration;
		queueMicrotask(() => {
			if (gen !== pendingGeneration) return;
			if ((view as unknown as { destroyed?: boolean }).destroyed === true) return;
			if (!options.isAutoFormatEnabled()) return;
			if (
				view.composing ||
				isInlinePropertyCompositionFrozen(view.state) ||
				isEditorSuggestPopupOpen(view, options.isSuggestOpen)
			) {
				return;
			}
			const sel = view.state.selection;
			if (sel.ranges.length !== 1 || !sel.main.empty) return;

			const targetBlock = findRhizomeCodeBlocks(view.state.doc).find(
				(b) => b.fenceStartLine === fenceStartLine,
			);
			if (!targetBlock) return;

			const hostPath = resolveEditorHostFile(view)?.path ?? null;
			const plan = buildBlockFormatPlanForBlock(
				view.state.doc,
				targetBlock,
				sel.main.anchor,
				sel.main.head,
				{
					sourcePath: hostPath,
					folders: options.getTemplateFolderConfig(),
					...(onlyBlockRelativeRange ? { onlyBlockRelativeRange } : {}),
				},
			);
			if (!plan || !plan.changed || plan.changes.length === 0) return;

			try {
				view.dispatch({
					changes: plan.changes,
					annotations: [Transaction.userEvent.of(RHIZOME_AUTO_FORMAT_USER_EVENT)],
				});
			} catch {
				// Ignore if view closed concurrently
			}
		});
	};

	return {
		update(update: ViewUpdate): void {
			if (update.transactions.some(isUndoOrRedoTransaction)) {
				dirtyBlockStartLine = null;
				dirtyDelimiter = null;
				pendingGeneration++;
				return;
			}

			if (!options.isAutoFormatEnabled()) {
				dirtyBlockStartLine = null;
				dirtyDelimiter = null;
				return;
			}

			if (
				update.transactions.length > 0 &&
				update.transactions.every((tr) => tr.isUserEvent(RHIZOME_AUTO_FORMAT_USER_EVENT))
			) {
				return;
			}

			const doc = update.state.doc;
			const sel = update.state.selection;
			const hasSingleCollapsedCursor = sel.ranges.length === 1 && sel.main.empty;
			const head = sel.main.head;
			const configDir = options.getTemplateFolderConfig().configDir;

			if (update.docChanged && update.transactions.some(isLocalUserEditTransaction)) {
				const activeBlock = findClosedBlockContaining(doc, head);
				if (activeBlock) {
					dirtyBlockStartLine = activeBlock.fenceStartLine;
					const zone = resolveEditorZone(doc, head, configDir);
					if (zone.zone === 'template-outer' && zone.delimiter?.closed) {
						dirtyDelimiter = {
							blockStartLine: activeBlock.fenceStartLine,
							from: zone.delimiter.from,
							to: zone.delimiter.to,
						};
					} else if (zone.zone === 'rhizome-script' && zone.closed) {
						dirtyDelimiter = {
							blockStartLine: activeBlock.fenceStartLine,
							from: zone.tagFrom,
							to: zone.tagTo,
						};
					} else if (zone.zone === 'query-body' && !zone.inScript) {
						dirtyDelimiter = {
							blockStartLine: activeBlock.fenceStartLine,
							from: zone.bodyFrom,
							to: zone.bodyTo,
						};
					} else {
						dirtyDelimiter = null;
					}
				}
			} else if (update.docChanged && !update.transactions.some(isLocalUserEditTransaction)) {
				dirtyBlockStartLine = null;
				dirtyDelimiter = null;
				return;
			}

			if (dirtyBlockStartLine === null) return;

			if (
				update.view.composing ||
				isInlinePropertyCompositionFrozen(update.state) ||
				isEditorSuggestPopupOpen(update.view, options.isSuggestOpen) ||
				!hasSingleCollapsedCursor
			) {
				return;
			}

			const currentBlock = findClosedBlockContaining(doc, head);
			const blurred = update.focusChanged && !update.view.hasFocus;
			const exitedBlock =
				currentBlock === null || currentBlock.fenceStartLine !== dirtyBlockStartLine;
			if (blurred || exitedBlock) {
				const targetFenceLine = dirtyBlockStartLine;
				dirtyBlockStartLine = null;
				dirtyDelimiter = null;
				scheduleFormatPass(update.view, targetFenceLine, null);
				return;
			}

			if (
				dirtyDelimiter &&
				dirtyDelimiter.blockStartLine === currentBlock.fenceStartLine &&
				(head < dirtyDelimiter.from || head >= dirtyDelimiter.to)
			) {
				const relRange = {
					from: Math.max(0, dirtyDelimiter.from - currentBlock.bodyFrom),
					to: Math.max(0, dirtyDelimiter.to - currentBlock.bodyFrom),
				};
				dirtyDelimiter = null;
				scheduleFormatPass(update.view, currentBlock.fenceStartLine, relRange);
			}
		},
		destroy(): void {
			pendingGeneration++;
			dirtyBlockStartLine = null;
			dirtyDelimiter = null;
		},
	};
}

/**
 * Creates the two-tier scope-exit auto-formatting CodeMirror 6 `ViewPlugin`.
 */
export function createRhizomeAutoFormatExtension(
	options: RhizomeAutoFormatExtensionOptions,
): ViewPlugin<PluginValue> {
	return ViewPlugin.define(() => createRhizomeAutoFormatController(options));
}
