import { MarkdownView } from 'obsidian';
import {
	classifyInternalLinkTarget,
	extractInternalLinkAtOffset,
	resolveMappedTemplateForFolder,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { findOpenMarkdownLeafForPath } from './template-target-resolver';
import {
	findOwningMarkdownLeaf,
	findUnresolvedInternalLinkAtEditorCursor,
	getCmDomView,
	isInternalLinkAlreadyResolved,
	isLivePreviewState,
	isValidMarkdownFile,
	rangesOverlap,
	resolveCmClickOffset,
	resolveModNewLeaf,
} from './unresolved-link-dom-helpers';
import { triggerNewNoteFromUnresolvedLink } from './unresolved-link-runner';

export { findUnresolvedInternalLinkAtEditorCursor };

interface PrePointerSnapshot {
	readonly hadCollapsedLinkAnchor: boolean;
	readonly selectionRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>;
	readonly at: number;
}

function asEventElement(target: EventTarget | null): Element | null {
	if (!target) return null;
	const candidate = target as Node;
	if (typeof candidate.instanceOf === 'function') {
		return candidate.instanceOf(Element) ? candidate : null;
	}
	return typeof (candidate as Element).closest === 'function' ? (candidate as Element) : null;
}

/**
 * Registers capture-phase unresolved-link activation listeners (Reading View, collapsed Live Preview,
 * Source / expanded `Mod+Click`, Mobile tap, and popout windows) plus `editor-menu` items on `plugin`.
 */
export function registerUnresolvedLinkAdapter(plugin: RhizomePlugin): void {
	let unloaded = false;
	plugin.register(() => {
		unloaded = true;
	});

	const prePointerByView = new WeakMap<object, PrePointerSnapshot>();
	const lastContextOffsetByView = new WeakMap<
		object,
		{ readonly offset: number; readonly at: number }
	>();
	const attachedDocs = new WeakSet<Document>();

	const onPointerDownCapture = (evt: MouseEvent): void => {
		if (unloaded || evt.button !== 0) return;
		const targetEl = asEventElement(evt.target);
		if (!targetEl) return;
		const owner = findOwningMarkdownLeaf(plugin, targetEl);
		if (!owner || owner.view.getMode() !== 'source') return;
		const cm = getCmDomView(owner.view.editor);
		if (!cm) return;
		const ranges = cm.state.selection.ranges ?? [cm.state.selection.main];
		prePointerByView.set(owner.view, {
			hadCollapsedLinkAnchor: targetEl.closest('a.cm-underline, .cm-underline') !== null,
			selectionRanges: ranges.map((r) => ({ from: r.from, to: r.to })),
			at: Date.now(),
		});
	};

	const onContextMenuCapture = (evt: MouseEvent): void => {
		if (unloaded) return;
		const targetEl = asEventElement(evt.target);
		if (!targetEl) return;
		const owner = findOwningMarkdownLeaf(plugin, targetEl);
		if (!owner || owner.view.getMode() !== 'source') return;
		const cm = getCmDomView(owner.view.editor);
		if (!cm) return;
		const off = resolveCmClickOffset(cm, evt, targetEl);
		if (off !== null) {
			lastContextOffsetByView.set(owner.view, { offset: off, at: Date.now() });
		}
	};

	const onClickCapture = (evt: MouseEvent): void => {
		if (
			unloaded ||
			evt.defaultPrevented ||
			evt.button !== 0 ||
			(evt as { isComposing?: boolean }).isComposing === true
		) {
			return;
		}
		const targetEl = asEventElement(evt.target);
		if (!targetEl || targetEl.closest('.internal-embed, .cm-embed-block')) {
			return;
		}
		const owner = findOwningMarkdownLeaf(plugin, targetEl);
		if (!owner) return;

		const modLeaf = resolveModNewLeaf(evt);
		const viewMode = owner.view.getMode();

		if (viewMode === 'preview') {
			const anchorEl = targetEl.closest('a.internal-link');
			if (!anchorEl) return;
			const hasDataHref = anchorEl.hasAttribute('data-href');
			const rawHref =
				(hasDataHref
					? anchorEl.getAttribute('data-href')
					: anchorEl.getAttribute('href')) ?? '';
			const classified = classifyInternalLinkTarget(rawHref, {
				sourcePath: owner.file.path,
				decodePercentEncoding: !hasDataHref,
			});
			if (classified.kind !== 'note') return;
			if (isInternalLinkAlreadyResolved(plugin.app, classified, owner.file.path)) return;

			evt.preventDefault();
			evt.stopPropagation();
			evt.stopImmediatePropagation();
			void triggerNewNoteFromUnresolvedLink(plugin, {
				sourceFile: owner.file,
				sourceLeaf: owner.leaf,
				target: classified,
				invocation: 'click',
				mode: 'default',
				newLeaf: modLeaf ?? false,
			});
			return;
		}

		if (viewMode !== 'source') return;
		const cm = getCmDomView(owner.view.editor);
		if (!cm || cm.composing === true) return;

		const isModClick = modLeaf !== null;
		const livePreview = isLivePreviewState(cm);
		if (!isModClick && !livePreview) return;

		const preSnap = prePointerByView.get(owner.view);
		const freshPreSnap = preSnap && Date.now() - preSnap.at < 2_000 ? preSnap : null;
		if (!isModClick) {
			const hitLinkToken =
				targetEl.closest('.cm-hmd-internal-link, .cm-link') !== null ||
				freshPreSnap?.hadCollapsedLinkAnchor === true;
			if (!hitLinkToken) return;
		}

		const docText = cm.state.doc.toString();
		const primaryOffset = resolveCmClickOffset(cm, evt, targetEl);
		let extracted =
			primaryOffset !== null
				? extractInternalLinkAtOffset(docText, primaryOffset, owner.file.path)
				: null;
		if (!extracted && typeof cm.posAtDOM === 'function') {
			const fallbackEl = targetEl.closest('.cm-hmd-internal-link, .cm-link, .cm-url');
			if (fallbackEl) {
				try {
					const domOff = cm.posAtDOM(fallbackEl);
					extracted = extractInternalLinkAtOffset(docText, domOff, owner.file.path);
				} catch {
					extracted = null;
				}
			}
		}
		if (!extracted) return;

		if (!isModClick) {
			const hadUnderline =
				freshPreSnap?.hadCollapsedLinkAnchor === true ||
				targetEl.closest('a.cm-underline, .cm-underline') !== null;
			if (!hadUnderline) {
				const checkRanges = freshPreSnap?.selectionRanges ??
					cm.state.selection.ranges ?? [cm.state.selection.main];
				if (
					rangesOverlap(checkRanges, extracted.from, extracted.to) ||
					targetEl.closest(
						'.cm-formatting-link, .cm-formatting-link-start, .cm-formatting-link-end',
					) !== null
				) {
					return;
				}
			}
		}

		if (isInternalLinkAlreadyResolved(plugin.app, extracted.target, owner.file.path)) return;

		evt.preventDefault();
		evt.stopPropagation();
		evt.stopImmediatePropagation();
		void triggerNewNoteFromUnresolvedLink(plugin, {
			sourceFile: owner.file,
			sourceLeaf: owner.leaf,
			target: extracted.target,
			invocation: 'click',
			mode: 'default',
			newLeaf: modLeaf ?? false,
		});
	};

	const attachToDocument = (doc: Document | null | undefined): void => {
		if (!doc || attachedDocs.has(doc)) return;
		attachedDocs.add(doc);
		plugin.registerDomEvent(doc, 'mousedown', onPointerDownCapture, { capture: true });
		plugin.registerDomEvent(doc, 'contextmenu', onContextMenuCapture, { capture: true });
		plugin.registerDomEvent(doc, 'click', onClickCapture, { capture: true });
	};

	const attachAllKnownDocuments = (): void => {
		const rootContainer = (plugin.app.workspace as { containerEl?: Element | null })
			.containerEl;
		attachToDocument(rootContainer?.ownerDocument);
		if (typeof activeDocument !== 'undefined') {
			attachToDocument(activeDocument);
		}
		for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
			const viewContainer = (leaf.view as { containerEl?: Element | null } | undefined)
				?.containerEl;
			attachToDocument(viewContainer?.ownerDocument);
		}
	};

	attachAllKnownDocuments();
	plugin.app.workspace.onLayoutReady(attachAllKnownDocuments);
	plugin.registerEvent(plugin.app.workspace.on('layout-change', attachAllKnownDocuments));
	plugin.registerEvent(
		plugin.app.workspace.on('window-open', (_win, winObj) => {
			attachToDocument(winObj?.document);
		}),
	);

	plugin.registerEvent(
		plugin.app.workspace.on('editor-menu', (menu, editor, info) => {
			if (unloaded || !isValidMarkdownFile(info.file)) return;
			const file = info.file;
			const recentCtx =
				info instanceof MarkdownView ? lastContextOffsetByView.get(info) : undefined;
			const fallbackOffset =
				recentCtx && Date.now() - recentCtx.at < 500 ? recentCtx.offset : null;
			const found = findUnresolvedInternalLinkAtEditorCursor(
				plugin,
				editor,
				file,
				fallbackOffset,
			);
			if (!found) return;

			const sourceLeaf =
				info instanceof MarkdownView
					? info.leaf
					: findOpenMarkdownLeafForPath(plugin.app, file.path);

			menu.addItem((item) => {
				item.setTitle('Create new note from unresolved link')
					.setIcon('file-plus')
					.onClick(() => {
						void triggerNewNoteFromUnresolvedLink(plugin, {
							sourceFile: file,
							sourceLeaf,
							target: found.link.target,
							invocation: 'menu',
							mode: 'default',
						});
					});
			});

			if (found.resolution.kind === 'create') {
				const mapped = resolveMappedTemplateForFolder(
					found.resolution.parentFolder,
					plugin.settings.templateMappings,
					plugin.getTemplateFolderConfig(),
				);
				if (mapped !== null) {
					menu.addItem((item) => {
						item.setTitle('Create new note from unresolved link with chosen template')
							.setIcon('files')
							.onClick(() => {
								void triggerNewNoteFromUnresolvedLink(plugin, {
									sourceFile: file,
									sourceLeaf,
									target: found.link.target,
									invocation: 'menu',
									mode: 'picker',
								});
							});
					});
				}
			}
		}),
	);
}
