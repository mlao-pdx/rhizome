import { ChangeSet } from '@codemirror/state';
import { type App, type Editor, normalizePath, TFile, TFolder, type WorkspaceLeaf } from 'obsidian';
import { deepFreeze } from '@core/cache/deep-freeze';
import { scanNoteBody } from '@core/scanner';
import {
	EMPTY_FROZEN_ARRAY,
	hasInternalRhizomeFlag,
	INTERNAL_RHIZOME_CODES,
	normalizeObsidianMetadata,
	type NormalizedDocument,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';
import {
	applyPositionMarkerEditsToExistingNote,
	type CursorSelectionRange,
	mergeEditStepBodyCursors,
	TaggedTemplateDiagnosticError,
	type NormalizedTargetMode,
	type TemplateTargetTabMode,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { copyWithBacklinks } from './backlink-index';
import { createVaultDirectoryChildrenLookup } from './template-folder-ladder';
import { resolveHostDocument } from './vault-query-runner';

export interface LoadedDiskTargetNote {
	readonly file: TFile;
	readonly text: string;
	readonly doc: NormalizedDocument;
}

export interface StagedEditStep {
	readonly rendered: string;
	readonly mode: NormalizedTargetMode;
	readonly markers: readonly string[] | null;
	readonly rawCursors?: readonly CursorSelectionRange[] | undefined;
}

export interface AppliedTargetEditsCursorState {
	readonly bodyCursorSelections: readonly CursorSelectionRange[];
	readonly defaultCaretBodyOffset: number;
}

function isFolderObject(entry: unknown): boolean {
	if (!entry || typeof entry !== 'object') {
		return false;
	}
	return entry instanceof TFolder || Array.isArray((entry as { children?: unknown }).children);
}

/**
 * Looks up a vault `.md` file at `targetPath` (exact first, then case-insensitive),
 * optionally throwing a `TaggedTemplateDiagnosticError` (`INVALID_TARGET_PATH`) if a
 * vault folder obstructs `targetPath`.
 */
export function lookupTargetMarkdownFile(
	app: App,
	targetPath: string,
	options?: { readonly throwOnObstructingFolder?: boolean | undefined },
): TFile | null {
	const norm = normalizePath(targetPath);
	const lower = norm.toLowerCase();

	const exactAbstract = app.vault.getAbstractFileByPath(norm);
	if (exactAbstract && isFolderObject(exactAbstract)) {
		if (options?.throwOnObstructingFolder) {
			throw new TaggedTemplateDiagnosticError(
				Object.freeze({
					code: 'INVALID_TARGET_PATH',
					severity: 'error',
					issue: `Target path '${targetPath}' is obstructed by an existing vault folder ('${norm}').`,
					hint: 'Choose a note filename that does not collide with an existing folder.',
					span: null,
					file: null,
				}),
			);
		}
		return null;
	}

	const exactFile = app.vault.getFileByPath(norm);
	if (exactFile) {
		return exactFile;
	}
	if (exactAbstract instanceof TFile) {
		return exactAbstract;
	}

	const slashIdx = norm.lastIndexOf('/');
	const parentDir = slashIdx === -1 ? '' : norm.slice(0, slashIdx);
	for (const childPath of createVaultDirectoryChildrenLookup(app)(parentDir)) {
		if (childPath.toLowerCase() !== lower) {
			continue;
		}
		const found = app.vault.getAbstractFileByPath(childPath);
		if (found && isFolderObject(found)) {
			if (options?.throwOnObstructingFolder) {
				throw new TaggedTemplateDiagnosticError(
					Object.freeze({
						code: 'INVALID_TARGET_PATH',
						severity: 'error',
						issue: `Target path '${targetPath}' is obstructed by an existing vault folder ('${childPath}').`,
						hint: 'Choose a note filename that does not collide with an existing folder.',
						span: null,
						file: null,
					}),
				);
			}
			return null;
		}
		if (found instanceof TFile) {
			return found;
		}
	}

	return null;
}

export function isDoNotIndexOrQueryFile(app: App, file: TFile): boolean {
	const cache = app.metadataCache.getFileCache(file);
	return hasInternalRhizomeFlag(cache?.frontmatter, INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY);
}

export async function readVaultNoteText(app: App, file: TFile): Promise<string> {
	if (typeof app.vault.read === 'function') {
		return app.vault.read(file);
	}
	return app.vault.cachedRead(file);
}

/**
 * Loads and normalizes an existing vault `TargetNote` for `prepend`/`append` `ThisNote` binding,
 * using `resolveHostDocument` when indexed and falling back to ephemeral `scanNoteBody` +
 * `normalizeObsidianMetadata` (without polluting `NormalizedDocumentCache`) when the note
 * resides in `excludedFolders` or has unscanned inline properties.
 */
export async function loadExistingDiskTargetNote(
	plugin: RhizomePlugin,
	resolvedConfig: ResolvedEngineConfig,
	targetPath: string,
	options?: {
		readonly throwOnObstructingFolder?: boolean | undefined;
		readonly cachedReadOnly?: boolean | undefined;
	},
): Promise<LoadedDiskTargetNote | null> {
	const file = lookupTargetMarkdownFile(plugin.app, targetPath, options);
	if (!file || (file as { deleted?: boolean }).deleted) {
		return null;
	}

	if (isDoNotIndexOrQueryFile(plugin.app, file)) {
		if (options?.throwOnObstructingFolder) {
			throw new TaggedTemplateDiagnosticError(
				Object.freeze({
					code: 'INVALID_TARGET_PATH',
					severity: 'error',
					issue: `Target note '${file.path}' is excluded via '◊Rhizome.${INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY}' and cannot be modified by '{% target %}'.`,
					hint: `Choose a different target path or remove '${INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY}' from '${file.path}'.`,
					span: null,
					file: null,
				}),
			);
		}
		return null;
	}
	const cache = plugin.app.metadataCache.getFileCache(file);

	const text = options?.cachedReadOnly
		? await plugin.app.vault.cachedRead(file)
		: await readVaultNoteText(plugin.app, file);

	if (plugin.backlinkIndex && !plugin.backlinkIndex.isBuilt) {
		plugin.backlinkIndex.reconcile();
	}
	const backlinks = plugin.backlinkIndex?.snapshot();
	const isIgnored = (f: TFile): boolean => plugin.isIgnoredNote(f);
	const scanned = scanNoteBody(text, cache);

	const canUseIndexedHost =
		!isIgnored(file) &&
		(scanned.inlineProperties.length === 0 ||
			(plugin.bodyScanCache?.getInlineProperties(file.path).length ?? 0) > 0) &&
		(scanned.tasks.length === 0 || (plugin.bodyScanCache?.getTasks(file.path).length ?? 0) > 0);

	if (canUseIndexedHost) {
		const indexedDoc = resolveHostDocument(
			plugin.app,
			file.path,
			resolvedConfig,
			undefined,
			plugin.loggerAdapter,
			backlinks,
			isIgnored,
			plugin.documentCache,
		);
		if (indexedDoc) {
			return { file, text, doc: indexedDoc };
		}
	}

	const resolveLinkPath: ResolveLinkPathFn = (rawTarget, linkSourcePath) =>
		plugin.app.metadataCache.getFirstLinkpathDest?.(rawTarget, linkSourcePath)?.path ?? null;
	const baseDoc = normalizeObsidianMetadata(
		file,
		cache,
		resolvedConfig,
		scanned.inlineProperties,
		resolveLinkPath,
		scanned.tasks,
	);
	const withBacklinks =
		backlinks !== undefined
			? copyWithBacklinks(baseDoc, backlinks, file, isIgnored)
			: deepFreeze(baseDoc);
	return { file, text, doc: withBacklinks };
}

/**
 * Commits staged `PositionMarker` edits onto an existing `TFile` via the open Markdown `Editor`
 * (+ `view.save()`) when `file` is open in a workspace leaf, or atomically via
 * `app.vault.process(file, ...)` otherwise, returning body-relative cursor state derived from
 * the exact live text that received the edits. Never calls `Vault.modify()`.
 */
export async function commitEditsToExistingTargetFile(
	app: App,
	file: TFile,
	editSteps: readonly StagedEditStep[],
): Promise<AppliedTargetEditsCursorState | null> {
	if (editSteps.length === 0) {
		return null;
	}

	type OpenEditorOwner = {
		readonly file?: TFile | null;
		readonly editor?: Editor | null;
		save?: () => Promise<void> | void;
	};
	const activeEditorOwner = (app.workspace as { activeEditor?: OpenEditorOwner | null })
		.activeEditor;
	const openLeafOwner =
		activeEditorOwner?.file?.path === file.path && activeEditorOwner.editor
			? activeEditorOwner
			: ((findOpenMarkdownLeafForPath(app, file.path)?.view as OpenEditorOwner | undefined) ??
				null);

	let bodyCursorSelections: readonly CursorSelectionRange[] = EMPTY_FROZEN_ARRAY;
	let defaultCaretBodyOffset: number | null = null;

	const recordStepCursors = (
		preText: string,
		res: ReturnType<typeof applyPositionMarkerEditsToExistingNote>,
		step: StagedEditStep,
	): void => {
		const next = mergeEditStepBodyCursors(
			preText,
			bodyCursorSelections,
			defaultCaretBodyOffset,
			res,
			step.rawCursors ?? EMPTY_FROZEN_ARRAY,
		);
		bodyCursorSelections = next.bodyCursorSelections;
		defaultCaretBodyOffset = next.defaultCaretBodyOffset;
	};

	const composeFlatEdits = (
		initialText: string,
	): {
		readonly finalText: string;
		readonly flatChanges: ReadonlyArray<{
			readonly from: number;
			readonly to: number;
			readonly insert: string;
		}>;
	} => {
		let cur = initialText;
		let composed = ChangeSet.empty(initialText.length);
		for (const step of editSteps) {
			const res = applyPositionMarkerEditsToExistingNote(
				cur,
				step.rendered,
				step.mode,
				step.markers,
			);
			recordStepCursors(cur, res, step);
			if (res.edits.length > 0) {
				const stepChanges = ChangeSet.of(
					res.edits.map((e) => ({ from: e.from, to: e.to, insert: e.insert })),
					cur.length,
				);
				composed = composed.compose(stepChanges);
			}
			cur = res.markdown;
		}
		const flatChanges: Array<{ from: number; to: number; insert: string }> = [];
		composed.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
			flatChanges.push({ from: fromA, to: toA, insert: inserted.toString() });
		});
		return { finalText: cur, flatChanges };
	};

	if (openLeafOwner?.editor) {
		const editor = openLeafOwner.editor;
		const rawCm = (
			editor as unknown as {
				readonly cm?: {
					readonly state?: { readonly doc?: { toString(): string } };
					dispatch?: (spec: Record<string, unknown>) => void;
				};
			}
		).cm;

		// Primary path: single CodeMirror 6 transaction so all disjoint marker replacements
		// and multi-block edits collapse into ONE undo history entry!
		if (rawCm?.state?.doc && typeof rawCm.dispatch === 'function') {
			const { flatChanges } = composeFlatEdits(rawCm.state.doc.toString());
			if (flatChanges.length > 0) {
				rawCm.dispatch({ changes: flatChanges });
			}
			if (typeof openLeafOwner.save === 'function') {
				await openLeafOwner.save();
			} else {
				const synced = rawCm.state.doc.toString();
				await app.vault.process(file, () => synced);
			}
			return { bodyCursorSelections, defaultCaretBodyOffset: defaultCaretBodyOffset ?? 0 };
		}

		// Secondary fallback when `editor.cm` is unavailable: single atomic Obsidian `editor.transaction`
		const canRunEditorTransaction =
			typeof editor.getValue === 'function' &&
			typeof editor.transaction === 'function' &&
			typeof editor.offsetToPos === 'function';
		if (canRunEditorTransaction) {
			const { flatChanges } = composeFlatEdits(editor.getValue());
			if (flatChanges.length > 0) {
				editor.transaction({
					changes: flatChanges.map((e) => ({
						from: editor.offsetToPos(e.from),
						to: editor.offsetToPos(e.to),
						text: e.insert,
					})),
				});
			}
			if (typeof openLeafOwner.save === 'function') {
				await openLeafOwner.save();
			}
			return { bodyCursorSelections, defaultCaretBodyOffset: defaultCaretBodyOffset ?? 0 };
		}

		if (typeof editor.getValue === 'function' && typeof editor.setValue === 'function') {
			const { finalText } = composeFlatEdits(editor.getValue());
			editor.setValue(finalText);
			if (typeof openLeafOwner.save === 'function') {
				await openLeafOwner.save();
			}
			return { bodyCursorSelections, defaultCaretBodyOffset: defaultCaretBodyOffset ?? 0 };
		}
	}

	await app.vault.process(file, (liveData) => {
		bodyCursorSelections = EMPTY_FROZEN_ARRAY;
		defaultCaretBodyOffset = null;
		let cur = liveData;
		for (const step of editSteps) {
			const res = applyPositionMarkerEditsToExistingNote(
				cur,
				step.rendered,
				step.mode,
				step.markers,
			);
			recordStepCursors(cur, res, step);
			cur = res.markdown;
		}
		return cur;
	});

	return { bodyCursorSelections, defaultCaretBodyOffset: defaultCaretBodyOffset ?? 0 };
}

/**
 * Finds an already-open Markdown `WorkspaceLeaf` displaying `filePath`, if any.
 */
export function findOpenMarkdownLeafForPath(app: App, filePath: string): WorkspaceLeaf | null {
	for (const leaf of app.workspace.getLeavesOfType('markdown')) {
		const viewFile = (leaf.view as { file?: { path?: string } | null } | undefined)?.file;
		if (viewFile?.path === filePath) {
			return leaf;
		}
	}
	return null;
}

/**
 * Merges two `TemplateTargetTabMode` values across sibling blocks targeting the same note
 * (`active` wins if any block requests `active`; `background` wins over `closed`).
 */
export function mergeTargetTabModes(
	prev: TemplateTargetTabMode,
	next: TemplateTargetTabMode,
): TemplateTargetTabMode {
	if (prev === 'active' || next === 'active') return 'active';
	if (prev === 'background' || next === 'background') return 'background';
	return 'closed';
}
