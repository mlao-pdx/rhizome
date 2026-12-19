import type { EditorView } from '@codemirror/view';
import { ItemView, MarkdownView, type TAbstractFile, TFile, type WorkspaceLeaf } from 'obsidian';
import { getCachedInlineEditorDoc } from '../adapters/codemirror/rhizome-inline-doc-cache';
import { trackDevPromise } from '../adapters/dev-quiescence';
import type RhizomePlugin from '../main';
import {
	InlinePropertiesSidebarDom,
	parseRowIndexFromTarget,
} from './inline-properties-sidebar-dom';
import {
	getSidebarEditorCmView,
	jumpMarkdownViewToOffset,
	readCaretLineFromCm,
	readMarkdownViewRowsAndCaret,
} from './inline-properties-sidebar-editor';
import { extractInlinePropertySidebarRows } from './inline-properties-sidebar-model';

/** Registered workspace view type for the read-only Inline Properties Sidebar. */
export const INLINE_PROPERTIES_VIEW_TYPE = 'rhizome-inline-properties';

/** Callback signature invoked by the CM6 editor extension on document or selection updates. */
export type SidebarEditorUpdateListener = (
	view: EditorView,
	docChanged: boolean,
	selectionSet: boolean,
) => void;

const pluginSidebarListeners = new WeakMap<RhizomePlugin, Set<SidebarEditorUpdateListener>>();

function getOrCreateSidebarListenerSet(plugin: RhizomePlugin): Set<SidebarEditorUpdateListener> {
	let set = pluginSidebarListeners.get(plugin);
	if (!set) {
		set = new Set<SidebarEditorUpdateListener>();
		pluginSidebarListeners.set(plugin, set);
	}
	return set;
}

function isMarkdownFile(file: TAbstractFile | null | undefined): file is TFile {
	return file instanceof TFile && file.extension.toLowerCase() === 'md';
}

function isLiveMarkdownLeaf(
	plugin: RhizomePlugin,
	leaf: WorkspaceLeaf | null,
): leaf is WorkspaceLeaf & { readonly view: MarkdownView & { readonly file: TFile } } {
	return (
		leaf !== null &&
		leaf.view instanceof MarkdownView &&
		isMarkdownFile(leaf.view.file) &&
		plugin.app.workspace.getLeavesOfType('markdown').includes(leaf)
	);
}

/**
 * Read-only sidebar `ItemView` listing the tracked Markdown note's live parsed inline data
 * properties (`Line`, `Key`, `Contexts`, `Value`), syncing with the primary caret line and jumping
 * into the property on row activation.
 */
export class InlinePropertiesSidebarView extends ItemView {
	override navigation = false;
	override icon = 'list-tree';

	private readonly plugin: RhizomePlugin;
	private readonly dom = new InlinePropertiesSidebarDom();
	private trackedLeaf: WorkspaceLeaf | null = null;
	private trackedPath: string | null = null;
	private pausedOnEmptyTab = false;
	private unsubscribeEditorUpdates: (() => void) | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: RhizomePlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	override getViewType(): string {
		return INLINE_PROPERTIES_VIEW_TYPE;
	}

	override getDisplayText(): string {
		return 'Inline properties';
	}

	override getIcon(): string {
		return 'list-tree';
	}

	/** Pins `leaf` as the tracked Markdown leaf when valid and refreshes the sidebar view. */
	pinTrackedLeaf(leaf: WorkspaceLeaf | null): void {
		if (isLiveMarkdownLeaf(this.plugin, leaf)) {
			this.pausedOnEmptyTab = false;
			this.trackedLeaf = leaf;
			this.refreshFromTrackedLeaf();
		}
	}

	protected override onOpen(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.classList.add('rhizome-inline-properties-view');

		const listeners = getOrCreateSidebarListenerSet(this.plugin);
		const onEditorUpdate: SidebarEditorUpdateListener = (cmView, docChanged, selectionSet) => {
			this.handleCmEditorUpdate(cmView, docChanged, selectionSet);
		};
		listeners.add(onEditorUpdate);
		this.unsubscribeEditorUpdates = () => {
			listeners.delete(onEditorUpdate);
		};
		this.register(() => {
			this.unsubscribeEditorUpdates?.();
			this.unsubscribeEditorUpdates = null;
		});

		this.registerDomEvent(this.contentEl, 'click', (evt: MouseEvent) => {
			const idx = evt.button === 0 ? parseRowIndexFromTarget(evt.target) : null;
			if (idx !== null) void this.activateRow(idx);
		});
		this.registerDomEvent(this.contentEl, 'keydown', (evt: KeyboardEvent) => {
			const idx =
				evt.key === 'Enter' || evt.key === ' ' ? parseRowIndexFromTarget(evt.target) : null;
			if (idx !== null) {
				evt.preventDefault();
				void this.activateRow(idx);
			}
		});

		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => {
				if (isLiveMarkdownLeaf(this.plugin, leaf)) {
					this.pinTrackedLeaf(leaf);
					return;
				}
				if (leaf?.getViewState().type === 'empty') {
					this.pausedOnEmptyTab = true;
					this.trackedLeaf = null;
					this.refreshFromTrackedLeaf();
					return;
				}
				this.reconcileTrackedLeaf();
			}),
		);
		this.registerEvent(
			this.app.workspace.on('file-open', () => {
				const activeMd = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (activeMd && isLiveMarkdownLeaf(this.plugin, activeMd.leaf)) {
					this.pinTrackedLeaf(activeMd.leaf);
				} else {
					this.reconcileTrackedLeaf();
				}
			}),
		);
		this.registerEvent(
			this.app.workspace.on('layout-change', () => this.reconcileTrackedLeaf()),
		);
		this.registerEvent(
			this.app.vault.on('rename', (file) => {
				if (
					this.trackedLeaf?.view instanceof MarkdownView &&
					this.trackedLeaf.view.file === file
				) {
					this.refreshFromTrackedLeaf();
				}
			}),
		);

		this.reconcileTrackedLeaf();
		return Promise.resolve();
	}

	protected override onClose(): Promise<void> {
		this.unsubscribeEditorUpdates?.();
		this.unsubscribeEditorUpdates = null;
		this.trackedLeaf = null;
		this.trackedPath = null;
		this.pausedOnEmptyTab = false;
		this.dom.reset(this.contentEl);
		return Promise.resolve();
	}

	private resolveFallbackMarkdownLeaf(): WorkspaceLeaf | null {
		if (this.pausedOnEmptyTab) return null;
		const activeMd = this.app.workspace.getActiveViewOfType(MarkdownView);
		if (activeMd && isLiveMarkdownLeaf(this.plugin, activeMd.leaf)) return activeMd.leaf;
		const recent = this.app.workspace.getMostRecentLeaf();
		if (recent?.getViewState().type === 'empty') return null;
		if (isLiveMarkdownLeaf(this.plugin, recent)) return recent;
		for (const candidate of this.app.workspace.getLeavesOfType('markdown')) {
			if (isLiveMarkdownLeaf(this.plugin, candidate)) return candidate;
		}
		return null;
	}

	private reconcileTrackedLeaf(): void {
		if (!isLiveMarkdownLeaf(this.plugin, this.trackedLeaf)) {
			this.trackedLeaf = this.resolveFallbackMarkdownLeaf();
		}
		this.refreshFromTrackedLeaf();
	}

	private refreshFromTrackedLeaf(): void {
		if (!isLiveMarkdownLeaf(this.plugin, this.trackedLeaf)) {
			this.trackedPath = null;
			this.dom.renderNoNoteState(this.contentEl);
			return;
		}
		const mdView = this.trackedLeaf.view;
		const file = mdView.file;
		const { rows, caretLine } = readMarkdownViewRowsAndCaret(mdView);
		const switchedNote = this.trackedPath !== file.path;
		this.trackedPath = file.path;
		this.dom.applyRowsAndCaret(this.contentEl, file, rows, caretLine, switchedNote);
	}

	private handleCmEditorUpdate(
		cmView: EditorView,
		docChanged: boolean,
		selectionSet: boolean,
	): void {
		const mdView = this.trackedLeaf?.view;
		if (!(mdView instanceof MarkdownView) || !isMarkdownFile(mdView.file)) return;
		const file = mdView.file;
		if (mdView.getMode() === 'preview' || getSidebarEditorCmView(mdView.editor) !== cmView) {
			return;
		}

		const caretLine = readCaretLineFromCm(cmView);
		if (!docChanged) {
			if (selectionSet) this.dom.updateActiveRows(caretLine, true);
			return;
		}

		const cached = getCachedInlineEditorDoc(cmView.state.doc);
		const nextRows = extractInlinePropertySidebarRows(
			cached.rawText,
			cached.inlineDoc,
			cached.htmlAndMathRanges,
		);
		this.dom.applyRowsAndCaret(this.contentEl, file, nextRows, caretLine, false);
	}

	private activateRow(rowIndex: number): Promise<void> {
		const run = async (): Promise<void> => {
			if (this.plugin.isUnloaded) return;
			const row = this.dom.getRows()[rowIndex];
			const leaf = this.trackedLeaf;
			if (!row || !isLiveMarkdownLeaf(this.plugin, leaf)) return;

			if (leaf.view.getMode() === 'preview') {
				const vs = leaf.getViewState();
				await leaf.setViewState({ ...vs, state: { ...(vs.state ?? {}), mode: 'source' } });
				if (this.plugin.isUnloaded) return;
			}
			this.app.workspace.setActiveLeaf(leaf, { focus: true });
			if (!(leaf.view instanceof MarkdownView)) return;

			const line = jumpMarkdownViewToOffset(leaf.view, row.jumpOffset);
			this.dom.updateActiveRows(line, false);
		};
		const promise = run();
		return __DEV__ ? trackDevPromise(this.app, promise, 'sidebar.activateRow') : promise;
	}
}

/** Registers `INLINE_PROPERTIES_VIEW_TYPE` on `plugin` and returns the CM6 `onEditorUpdate` bridge. */
export function registerInlinePropertiesSidebar(
	plugin: RhizomePlugin,
): SidebarEditorUpdateListener {
	const listeners = getOrCreateSidebarListenerSet(plugin);
	plugin.register(() => listeners.clear());
	plugin.registerView(
		INLINE_PROPERTIES_VIEW_TYPE,
		(leaf) => new InlinePropertiesSidebarView(leaf, plugin),
	);
	return (view, docChanged, selectionSet) => {
		for (const listener of listeners) listener(view, docChanged, selectionSet);
	};
}

/** Reveals an existing Inline Properties Sidebar leaf or opens one in the right sidebar. */
export function revealInlinePropertiesSidebar(plugin: RhizomePlugin): Promise<void> {
	const priorMdView = plugin.app.workspace.getActiveViewOfType(MarkdownView);
	const priorLeaf =
		priorMdView && isLiveMarkdownLeaf(plugin, priorMdView.leaf) ? priorMdView.leaf : null;
	const run = async (): Promise<void> => {
		if (plugin.isUnloaded) return;
		const existing = plugin.app.workspace.getLeavesOfType(INLINE_PROPERTIES_VIEW_TYPE)[0];
		const leaf = existing ?? plugin.app.workspace.getRightLeaf(false);
		if (!leaf) return;
		if (!existing) {
			await leaf.setViewState({ type: INLINE_PROPERTIES_VIEW_TYPE, active: true });
			if (plugin.isUnloaded) return;
		}
		await plugin.app.workspace.revealLeaf(leaf);
		if (plugin.isUnloaded) return;
		if (priorLeaf && leaf.view instanceof InlinePropertiesSidebarView) {
			leaf.view.pinTrackedLeaf(priorLeaf);
		}
	};
	const promise = run();
	return __DEV__ ? trackDevPromise(plugin.app, promise, 'sidebar.reveal') : promise;
}
