import { normalizePath } from 'obsidian';
import { extractProseHierarchy } from '@core/scanner';
import {
	EMPTY_FROZEN_ARRAY,
	type NormalizedDocument,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';
import {
	applyPositionMarkerEditsToExistingNote,
	buildStagedNormalizedDocument,
	DEFAULT_TARGET_MODE,
	finalizeCreatedNoteWithPositionMarkersDetailed,
	mergeEditStepBodyCursors,
	mergeFrontmatterOnlyFromDocument,
	normalizeCreatedNoteBodyCursors,
	type NormalizedTargetMode,
	type TemplateRenderResult,
} from '@core/templates';
import type { StagedTargetNote } from './template-create-committer';
import { type LoadedDiskTargetNote, mergeTargetTabModes } from './template-target-resolver';
import { toVaultQueryMatch, type VaultQueryMatch } from './vault-query-runner';

function buildMergedFrontmatterForDoc(
	existingDiskDoc: NormalizedDocument | null,
	stagedFrontmatter: Readonly<Record<string, unknown>>,
	propertyTypes: ResolvedEngineConfig['propertyTypes'],
): Record<string, unknown> {
	const merged: Record<string, unknown> = {};
	if (existingDiskDoc !== null) {
		mergeFrontmatterOnlyFromDocument(merged, new Set(), existingDiskDoc, propertyTypes);
	}
	for (const [k, v] of Object.entries(stagedFrontmatter)) merged[k] = v;
	return merged;
}

export interface StageRenderedTargetParams {
	readonly blockIndex: number;
	readonly res: TemplateRenderResult;
	readonly referenceTimeMs: number;
	readonly resolvedConfig: ResolvedEngineConfig;
	readonly resolveLinkPath: ResolveLinkPathFn;
	readonly stagedByLower: Map<string, StagedTargetNote>;
	readonly stagedOrder: StagedTargetNote[];
	readonly getDiskNote: (targetPath: string) => Promise<LoadedDiskTargetNote | null>;
	readonly nextActiveOrder: () => number;
}

/**
 * Stages a rendered `CreateBlock` (or promoted `InsertBlock`) into `stagedByLower` / `stagedOrder`
 * and returns `{ lowerPath, match }` for `{{ @created }}` tracking.
 */
export async function stageRenderedTargetBlock(params: StageRenderedTargetParams): Promise<{
	readonly lowerPath: string;
	readonly match: VaultQueryMatch;
	readonly isNewKey: boolean;
}> {
	const {
		blockIndex,
		res,
		referenceTimeMs,
		resolvedConfig,
		resolveLinkPath,
		stagedByLower,
		stagedOrder,
		getDiskNote,
		nextActiveOrder,
	} = params;

	const mode: NormalizedTargetMode = res.targetMode ?? DEFAULT_TARGET_MODE;
	const markers = res.targetMarkers ?? null;
	const targetPath = res.targetPath ?? 'untitled.md';
	const lowerPath = normalizePath(targetPath).toLowerCase();
	const tabMode = res.tabMode ?? 'background';
	const blockFm = res.frontmatter ?? Object.freeze({});
	const blockHasFm = res.hasFrontmatterMutations === true;
	const blockCursors = res.cursorSelections ?? EMPTY_FROZEN_ARRAY;
	const activeOrd = tabMode === 'active' ? nextActiveOrder() : -1;

	const prior = stagedByLower.get(lowerPath);
	if (prior !== undefined) {
		const preEditMarkdown = prior.markdown;
		const editRes = applyPositionMarkerEditsToExistingNote(
			preEditMarkdown,
			res.markdown,
			mode,
			markers,
		);
		const nextCursorState = mergeEditStepBodyCursors(
			preEditMarkdown,
			prior.bodyCursorSelections,
			prior.defaultCaretBodyOffset,
			editRes,
			blockCursors,
		);
		prior.markdown = editRes.markdown;
		prior.bodyCursorSelections = nextCursorState.bodyCursorSelections;
		prior.defaultCaretBodyOffset = nextCursorState.defaultCaretBodyOffset;
		prior.editSteps.push({
			rendered: res.markdown,
			mode,
			markers,
			rawCursors: blockCursors,
		});
		if (blockHasFm) {
			for (const [k, v] of Object.entries(blockFm)) prior.frontmatter[k] = v;
			prior.hasFrontmatterMutations = true;
		}
		prior.tabMode = mergeTargetTabModes(prior.tabMode, tabMode);
		if (activeOrd > prior.lastActiveOrder) prior.lastActiveOrder = activeOrd;
		prior.normalizedDoc = buildStagedNormalizedDocument({
			targetPath: prior.targetPath,
			markdown: prior.markdown,
			frontmatter: buildMergedFrontmatterForDoc(
				prior.existingDiskDoc,
				prior.frontmatter,
				resolvedConfig.propertyTypes,
			),
			referenceTimeMs,
			resolvedConfig,
			existingDoc: prior.existingDiskDoc,
			resolveLinkPath,
		});
		return {
			lowerPath,
			match: toVaultQueryMatch(
				prior.normalizedDoc,
				undefined,
				null,
				extractProseHierarchy(prior.markdown),
				EMPTY_FROZEN_ARRAY,
			),
			isNewKey: false,
		};
	}

	const diskNote = mode.kind === 'edit' ? await getDiskNote(targetPath) : null;
	const stagedFm: Record<string, unknown> = blockHasFm ? { ...blockFm } : {};
	const existedOnDisk = diskNote !== null;
	const effectivePath = diskNote ? diskNote.file.path : targetPath;
	let nextMarkdown: string;
	let initialCursors: {
		readonly bodyCursorSelections: typeof blockCursors;
		readonly defaultCaretBodyOffset: number;
	};
	if (diskNote !== null) {
		const editRes = applyPositionMarkerEditsToExistingNote(
			diskNote.text,
			res.markdown,
			mode,
			markers,
		);
		nextMarkdown = editRes.markdown;
		initialCursors = mergeEditStepBodyCursors(
			diskNote.text,
			EMPTY_FROZEN_ARRAY,
			null,
			editRes,
			blockCursors,
		);
	} else {
		const finalized = finalizeCreatedNoteWithPositionMarkersDetailed(
			res.markdown,
			mode,
			markers,
		);
		nextMarkdown = finalized.markdown;
		initialCursors = normalizeCreatedNoteBodyCursors(
			finalized.markdown,
			finalized.prefixLength,
			blockCursors,
		);
	}

	const staged: StagedTargetNote = {
		targetPath: effectivePath,
		existedOnDisk,
		existingFile: diskNote?.file ?? null,
		existingDiskDoc: diskNote?.doc ?? null,
		initialModeKind: existedOnDisk ? 'edit' : mode.kind,
		firstBlockIndex: blockIndex,
		markdown: nextMarkdown,
		editSteps:
			existedOnDisk || mode.kind === 'edit'
				? [{ rendered: res.markdown, mode, markers, rawCursors: blockCursors }]
				: [],
		frontmatter: stagedFm,
		hasFrontmatterMutations: blockHasFm,
		tabMode,
		lastActiveOrder: activeOrd,
		bodyCursorSelections: initialCursors.bodyCursorSelections,
		defaultCaretBodyOffset: initialCursors.defaultCaretBodyOffset,
		normalizedDoc: buildStagedNormalizedDocument({
			targetPath: effectivePath,
			markdown: nextMarkdown,
			frontmatter: buildMergedFrontmatterForDoc(
				diskNote?.doc ?? null,
				stagedFm,
				resolvedConfig.propertyTypes,
			),
			referenceTimeMs,
			resolvedConfig,
			existingDoc: diskNote?.doc ?? null,
			resolveLinkPath,
		}),
	};
	stagedByLower.set(lowerPath, staged);
	stagedOrder.push(staged);
	return {
		lowerPath,
		match: toVaultQueryMatch(
			staged.normalizedDoc,
			undefined,
			null,
			extractProseHierarchy(nextMarkdown),
			EMPTY_FROZEN_ARRAY,
		),
		isNewKey: true,
	};
}
