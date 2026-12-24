import type { TFile } from 'obsidian';
import { extractProseHierarchy } from '@core/scanner';
import { EMPTY_FROZEN_ARRAY, type ResolveLinkPathFn } from '@core/search';
import {
	buildStagedNormalizedDocument,
	checkFilterOutputSize,
	type CursorSelectionRange,
	extractLiquidErrorDiagnostic,
	type HeadingContextState,
	joinRenderedBlocksWithCursors,
	measureSerializedFrontmatterCharsBounded,
	normalizeCreatedNoteBodyCursors,
	type ParsedRhizomeTemplate,
	type RenderBudgetKind,
	resolveInitialNewNoteTargetPath,
	resolveTemplateRenderBudget,
	serializeFrontmatterValue,
	TaggedTemplateDiagnosticError,
	type TargetPathClaimRegistry,
	type TemplateDiagnostic,
	type TemplateInputState,
	type TemplateTargetTabMode,
	type TopLevelRhizomeBlock,
} from '@core/templates';
import type RhizomePlugin from '../main';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import { resolveObsidianPlatformFlags } from './codeblock-lifecycle';
import { createObsidianContentPort } from './obsidian-content-adapter';
import type { StagedTargetNote } from './template-create-committer';
import type {
	TemplatePreflightOptions,
	TemplatePreflightOutcome,
	TemplatePreflightSessionInput,
} from './template-preflight';
import { renderPreflightTemplateBlock } from './template-preflight-render';
import { mergeTargetTabModes } from './template-target-resolver';
import { toVaultQueryMatch } from './vault-query-runner';

export interface ParsedInsertBlockEntry {
	readonly blockIndex: number;
	readonly block: TopLevelRhizomeBlock;
	readonly parsed: ParsedRhizomeTemplate | null;
}

/**
 * Preflights concatenated `InsertBlocks` (`0` `CreateBlocks`) for `NewNoteFromTemplate`:
 * claims a single collision-free `.md` `TargetPath`, carries `HeadingContextState` and staged
 * `{% frontmatter %}` across blocks in document order, folds `TabMode`, joins outputs with
 * `"\n\n"`, shifts `{% cursor %}` offsets, and enforces `LongFormRenderBudget`.
 */
export async function runConcatenatedInsertBlocksPreflight(
	plugin: RhizomePlugin,
	templateFile: TFile,
	session: TemplatePreflightSessionInput,
	options: TemplatePreflightOptions,
	claimRegistry: TargetPathClaimRegistry,
	inputState: TemplateInputState,
	parsedEntries: readonly ParsedInsertBlockEntry[],
	pushErrorGroup: (
		i: number,
		block: TopLevelRhizomeBlock,
		diagnostics: readonly TemplateDiagnostic[],
		fileLineOffsets?: ReadonlyMap<string, number>,
	) => void,
	errorGroups: TemplateBlockErrorGroup[],
	clipboard: string = '',
): Promise<TemplatePreflightOutcome> {
	if (parsedEntries.length === 0) {
		return {
			ok: true,
			cancelled: false,
			claimRegistry,
			inputState,
			stagedOrder: EMPTY_FROZEN_ARRAY,
			stagedPreviewBlocks: EMPTY_FROZEN_ARRAY,
			finalCreated: EMPTY_FROZEN_ARRAY,
			errorGroups: EMPTY_FROZEN_ARRAY,
		};
	}

	let sharedTargetPath: string;
	try {
		sharedTargetPath = resolveInitialNewNoteTargetPath(
			session.templateMeta.folders.default,
			0,
			claimRegistry,
			plugin.app.vault.configDir,
			plugin.settings.rhizomeFolder,
		);
	} catch (err: unknown) {
		const firstEntry = parsedEntries[0]!;
		const diag: TemplateDiagnostic =
			err instanceof TaggedTemplateDiagnosticError
				? err.templateDiagnostic
				: Object.freeze({
						code: 'INVALID_TARGET_PATH',
						severity: 'error',
						issue: err instanceof Error ? err.message : String(err),
						hint: 'Choose a valid destination folder for the new note.',
						span: null,
						file: null,
					});
		pushErrorGroup(firstEntry.blockIndex, firstEntry.block, Object.freeze([diag]));
		return {
			ok: false,
			cancelled: false,
			claimRegistry,
			inputState,
			stagedOrder: EMPTY_FROZEN_ARRAY,
			stagedPreviewBlocks: EMPTY_FROZEN_ARRAY,
			finalCreated: EMPTY_FROZEN_ARRAY,
			errorGroups,
		};
	}

	const effectiveBudgetKind: RenderBudgetKind = options.renderBudget ?? 'longForm';
	const platformFlags = resolveObsidianPlatformFlags(plugin.app);
	const contentPort = createObsidianContentPort(plugin, session.resolvedConfig);
	const headingState: HeadingContextState = { level: 0, initialLevel: 0 };
	let mergedFrontmatter: Record<string, unknown> = {};
	let hasMergedFrontmatter = false;
	const renderedBlocks: Array<{
		readonly markdown: string;
		readonly cursorSelections?: readonly CursorSelectionRange[] | undefined;
	}> = [];

	for (const entry of parsedEntries) {
		if (entry.parsed === null) continue;
		const { blockIndex: i, block, parsed } = entry;
		const res = await renderPreflightTemplateBlock({
			plugin,
			templateFile,
			session,
			options,
			claimRegistry,
			inputState,
			contentPort,
			platformFlags,
			renderBudget: effectiveBudgetKind,
			blockIndex: i,
			block,
			parsed,
			hasPriorErrors: errorGroups.length > 0,
			createdNotes: EMPTY_FROZEN_ARRAY,
			selections: session.selections ?? EMPTY_FROZEN_ARRAY,
			selection: session.selection ?? '',
			clipboard,
			initialTargetPath: sharedTargetPath,
			headingState,
			initialFrontmatter: mergedFrontmatter,
			hasInitialFrontmatterMutations: hasMergedFrontmatter,
		});

		if (res.cancelled === true) {
			claimRegistry.release(0);
			return {
				ok: false,
				cancelled: true,
				claimRegistry,
				inputState,
				stagedOrder: EMPTY_FROZEN_ARRAY,
				stagedPreviewBlocks: EMPTY_FROZEN_ARRAY,
				finalCreated: EMPTY_FROZEN_ARRAY,
				errorGroups: EMPTY_FROZEN_ARRAY,
			};
		}

		if (!res.ok) {
			pushErrorGroup(i, block, res.diagnostics, parsed.env.fileLineOffsets);
			continue;
		}

		renderedBlocks.push({
			markdown: res.markdown,
			cursorSelections: res.cursorSelections,
		});
		if (res.hasFrontmatterMutations === true && res.frontmatter !== undefined) {
			mergedFrontmatter = serializeFrontmatterValue(res.frontmatter) as Record<
				string,
				unknown
			>;
			hasMergedFrontmatter = true;
		}
	}

	if (errorGroups.length > 0) {
		claimRegistry.release(0);
		return {
			ok: false,
			cancelled: false,
			claimRegistry,
			inputState,
			stagedOrder: EMPTY_FROZEN_ARRAY,
			stagedPreviewBlocks: EMPTY_FROZEN_ARRAY,
			finalCreated: EMPTY_FROZEN_ARRAY,
			errorGroups,
		};
	}

	let combinedTabMode: TemplateTargetTabMode = parsedEntries[0]!.block.tabMode;
	for (let k = 1; k < parsedEntries.length; k++) {
		combinedTabMode = mergeTargetTabModes(combinedTabMode, parsedEntries[k]!.block.tabMode);
	}

	const joined = joinRenderedBlocksWithCursors(renderedBlocks);
	const activeBudget = resolveTemplateRenderBudget({
		trigger: 'newNote',
		isReactive: false,
		renderBudget: effectiveBudgetKind,
		platform: platformFlags,
	});
	try {
		checkFilterOutputSize(joined.markdown.length, activeBudget.maxOutputChars);
		if (hasMergedFrontmatter) {
			const fmChars = measureSerializedFrontmatterCharsBounded(
				mergedFrontmatter,
				activeBudget.maxOutputChars,
			);
			checkFilterOutputSize(joined.markdown.length + fmChars, activeBudget.maxOutputChars);
		}
	} catch (err: unknown) {
		claimRegistry.release(0);
		const lastEntry = parsedEntries[parsedEntries.length - 1]!;
		const diag = extractLiquidErrorDiagnostic(
			lastEntry.block.source,
			err,
			'TEMPLATE_RENDER_ERROR',
			'Reduce the combined output size across template blocks.',
			lastEntry.parsed?.env.fileSources,
			null,
			activeBudget,
		);
		pushErrorGroup(
			lastEntry.blockIndex,
			lastEntry.block,
			Object.freeze([diag]),
			lastEntry.parsed?.env.fileLineOffsets,
		);
		return {
			ok: false,
			cancelled: false,
			claimRegistry,
			inputState,
			stagedOrder: EMPTY_FROZEN_ARRAY,
			stagedPreviewBlocks: EMPTY_FROZEN_ARRAY,
			finalCreated: EMPTY_FROZEN_ARRAY,
			errorGroups,
		};
	}

	const normalizedCursors = normalizeCreatedNoteBodyCursors(
		joined.markdown,
		0,
		joined.cursorSelections,
	);
	const resolveLinkPath: ResolveLinkPathFn = (rawTarget, linkSourcePath) =>
		plugin.app.metadataCache.getFirstLinkpathDest?.(rawTarget, linkSourcePath)?.path ?? null;
	const normalizedDoc = buildStagedNormalizedDocument({
		targetPath: sharedTargetPath,
		markdown: joined.markdown,
		frontmatter: mergedFrontmatter,
		referenceTimeMs: session.referenceTimeMs,
		resolvedConfig: session.resolvedConfig,
		existingDoc: null,
		resolveLinkPath,
	});
	const staged: StagedTargetNote = {
		targetPath: sharedTargetPath,
		existedOnDisk: false,
		existingFile: null,
		existingDiskDoc: null,
		initialModeKind: 'create',
		firstBlockIndex: 0,
		markdown: joined.markdown,
		editSteps: [],
		frontmatter: mergedFrontmatter,
		hasFrontmatterMutations: hasMergedFrontmatter,
		tabMode: combinedTabMode,
		lastActiveOrder: combinedTabMode === 'active' ? 1 : -1,
		bodyCursorSelections: normalizedCursors.bodyCursorSelections,
		defaultCaretBodyOffset: normalizedCursors.defaultCaretBodyOffset,
		normalizedDoc,
	};

	return {
		ok: true,
		cancelled: false,
		claimRegistry,
		inputState,
		stagedOrder: [staged],
		stagedPreviewBlocks: EMPTY_FROZEN_ARRAY,
		finalCreated: Object.freeze([
			toVaultQueryMatch(
				normalizedDoc,
				undefined,
				null,
				extractProseHierarchy(joined.markdown),
				EMPTY_FROZEN_ARRAY,
			),
		]),
		errorGroups: EMPTY_FROZEN_ARRAY,
	};
}
