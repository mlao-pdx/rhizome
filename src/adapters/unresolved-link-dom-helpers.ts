import {
	type App,
	type Editor,
	editorLivePreviewField,
	Keymap,
	MarkdownView,
	type PaneType,
	Platform,
	type TFile,
	type WorkspaceLeaf,
} from 'obsidian';
import {
	type ClassifiedInternalLinkTarget,
	type ExtractedInternalLink,
	extractInternalLinkAtOffset,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { getCmEditorView } from './template-cursor-selections';
import {
	resolveUnresolvedLinkTargetForFile,
	type UnresolvedLinkTargetResolution,
} from './vault-target-tree';

export interface CmDomViewLike {
	readonly composing?: boolean;
	readonly state: {
		readonly doc: {
			readonly length: number;
			toString(): string;
			lineAt?(pos: number): { readonly text: string };
		};
		readonly selection: {
			readonly main: { readonly from: number; readonly to: number; readonly head: number };
			readonly ranges?: ReadonlyArray<{ readonly from: number; readonly to: number }>;
		};
		field?(field: unknown, required?: boolean): unknown;
	};
	posAtCoords?(coords: { readonly x: number; readonly y: number }): number | null;
	posAtDOM?(node: Node, offset?: number): number;
}

export function isValidMarkdownFile(file: TFile | null | undefined): file is TFile {
	return Boolean(
		file &&
		typeof file.path === 'string' &&
		!(file as { deleted?: boolean }).deleted &&
		file.path.toLowerCase().endsWith('.md'),
	);
}

export function getCmDomView(editor: unknown): CmDomViewLike | null {
	const cm = getCmEditorView(editor);
	return cm ? (cm as unknown as CmDomViewLike) : null;
}

export function isLivePreviewState(cm: CmDomViewLike): boolean {
	if (typeof cm.state.field === 'function') {
		return cm.state.field(editorLivePreviewField, false) === true;
	}
	return false;
}

export function rangesOverlap(
	ranges: ReadonlyArray<{ readonly from: number; readonly to: number }>,
	from: number,
	to: number,
): boolean {
	for (const r of ranges) {
		if (r.from <= to && r.to >= from) return true;
	}
	return false;
}

export function resolveModNewLeaf(evt: MouseEvent): PaneType | boolean | null {
	if (evt.button !== 0) return null;
	if (typeof Keymap?.isModEvent === 'function') {
		const mod = Keymap.isModEvent(evt);
		if (mod !== false) return mod;
	}
	const fallbackMod = Platform?.isMacOS ? evt.metaKey : evt.ctrlKey;
	return fallbackMod ? 'tab' : null;
}

/** Returns `true` when Obsidian's `metadataCache` already resolves `target` from `sourcePath`. */
export function isInternalLinkAlreadyResolved(
	app: App,
	target: Extract<ClassifiedInternalLinkTarget, { readonly kind: 'note' }>,
	sourcePath: string,
): boolean {
	if (app.metadataCache.getFirstLinkpathDest(target.linkpath, sourcePath) !== null) {
		return true;
	}
	if (
		target.resolvedLinkpath !== target.linkpath &&
		target.resolvedLinkpath.length > 0 &&
		app.metadataCache.getFirstLinkpathDest(target.resolvedLinkpath, sourcePath) !== null
	) {
		return true;
	}
	if (target.resolvedLinkpath.toLowerCase().endsWith('.md')) {
		const stem = target.resolvedLinkpath.slice(0, -3);
		if (stem.length > 0 && app.metadataCache.getFirstLinkpathDest(stem, sourcePath) !== null) {
			return true;
		}
	}
	return false;
}

function activeLineMayContainLink(
	cm: CmDomViewLike | null,
	editor: Editor,
	primaryOffset: number,
): boolean {
	if (cm && typeof cm.state.doc.lineAt === 'function') {
		const clamped = Math.max(0, Math.min(primaryOffset, cm.state.doc.length));
		return cm.state.doc.lineAt(clamped).text.includes('[');
	}
	const edWithLine = editor as {
		getCursor?: () => { line: number };
		getLine?: (line: number) => string;
	};
	if (typeof edWithLine.getLine === 'function' && typeof edWithLine.getCursor === 'function') {
		return edWithLine.getLine(edWithLine.getCursor().line).includes('[');
	}
	return true;
}

/**
 * Inspects `editor`'s primary cursor (or optional right-click `fallbackOffset`) for an enclosing
 * unresolved non-embed internal `.md` link. Shared by `editor-menu` and `create-note-from-unresolved-link`.
 */
export function findUnresolvedInternalLinkAtEditorCursor(
	plugin: RhizomePlugin,
	editor: Editor,
	file: TFile | null | undefined,
	fallbackOffset?: number | null,
): {
	readonly link: ExtractedInternalLink;
	readonly resolution: Exclude<
		UnresolvedLinkTargetResolution,
		{ readonly kind: 'openExistingNote' }
	>;
} | null {
	if (!isValidMarkdownFile(file)) return null;
	const cm = getCmDomView(editor);
	const primaryOffset = cm
		? cm.state.selection.main.head
		: editor.posToOffset(editor.getCursor());
	if (
		typeof fallbackOffset !== 'number' &&
		!activeLineMayContainLink(cm, editor, primaryOffset)
	) {
		return null;
	}

	const docText = cm ? cm.state.doc.toString() : editor.getValue();
	const link =
		extractInternalLinkAtOffset(docText, primaryOffset, file.path) ??
		(typeof fallbackOffset === 'number'
			? extractInternalLinkAtOffset(docText, fallbackOffset, file.path)
			: null);
	if (!link) return null;
	if (isInternalLinkAlreadyResolved(plugin.app, link.target, file.path)) return null;

	const { resolution } = resolveUnresolvedLinkTargetForFile(plugin, file, link.target);
	if (resolution.kind === 'openExistingNote') return null;
	return { link, resolution };
}

export function findOwningMarkdownLeaf(
	plugin: RhizomePlugin,
	targetEl: Element,
): { readonly leaf: WorkspaceLeaf; readonly view: MarkdownView; readonly file: TFile } | null {
	for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
		const view = leaf.view;
		if (!(view instanceof MarkdownView)) continue;
		const containerEl = (view as { containerEl?: Element | null }).containerEl;
		if (containerEl && containerEl.contains(targetEl) && isValidMarkdownFile(view.file)) {
			return { leaf, view, file: view.file };
		}
	}
	return null;
}

export function resolveCmClickOffset(
	cm: CmDomViewLike,
	evt: MouseEvent,
	targetEl: Element,
): number | null {
	if (typeof cm.posAtCoords === 'function' && (evt.clientX !== 0 || evt.clientY !== 0)) {
		const byCoords = cm.posAtCoords({ x: evt.clientX, y: evt.clientY });
		if (typeof byCoords === 'number') return byCoords;
	}
	if (typeof cm.posAtDOM === 'function') {
		try {
			const tokenEl =
				targetEl.closest('.cm-hmd-internal-link, .cm-link, .cm-url') ?? targetEl;
			return cm.posAtDOM(tokenEl);
		} catch {
			return null;
		}
	}
	return null;
}
