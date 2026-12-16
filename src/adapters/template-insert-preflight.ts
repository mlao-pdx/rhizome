import { type Editor, normalizePath, type TFile } from 'obsidian';
import { EMPTY_FROZEN_ARRAY, type ResolveLinkPathFn } from '@core/search';
import {
	type CursorSelectionRange,
	type HeadingContextState,
	INTERACTIVE_RENDER_BUDGET,
	joinRenderedBlocksWithCursors,
	measureSerializedFrontmatterCharsBounded,
	parsedTemplateReferencesClipboard,
	resolveCodeBlockHeadingLevel,
	serializeFrontmatterValue,
	TargetPathClaimRegistry,
	TemplateInputState,
	type VaultQueryMatch,
} from '@core/templates';
import type RhizomePlugin from '../main';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import { resolveObsidianPlatformFlags } from './codeblock-lifecycle';
import type { DevTrackedCycle } from './dev-quiescence';
import { createObsidianContentPort } from './obsidian-content-adapter';
import type { StagedTargetNote } from './template-create-committer';
import {
	buildHostHeadingList,
	type CapturedEditorSelection,
	makeInsertBlockErrorGroup,
	type ParsedInsertTemplateBlock,
	readSystemClipboardText,
	resolveLiveHostTargetNote,
	verifyCumulativeInsertBudget,
} from './template-editor-selections';
import type { RenderedSelectionReplacement } from './template-insert-editor';
import type { TemplatePreflightSessionInput } from './template-preflight';
import { renderPreflightTemplateBlock } from './template-preflight-render';
import { createSessionInputPort } from './template-session';
import {
	type LoadedDiskTargetNote,
	loadExistingDiskTargetNote,
	lookupTargetMarkdownFile,
} from './template-target-resolver';
import { stageRenderedTargetBlock } from './template-target-staging';
import {
	createVaultDirectoryChildrenLookup,
	createVaultTargetPathInspector,
} from './vault-target-tree';

export type { ParsedInsertTemplateBlock };

export type InsertMultiSelectionPreflightOutcome =
	| {
			readonly kind: 'ready';
			readonly claimRegistry: TargetPathClaimRegistry;
			readonly stagedOrder: readonly StagedTargetNote[];
			readonly replacements: readonly RenderedSelectionReplacement[];
			readonly stagedActiveFrontmatter: Readonly<Record<string, unknown>>;
			readonly hasStagedActiveFrontmatter: boolean;
	  }
	| { readonly kind: 'cancelled' }
	| {
			readonly kind: 'failed';
			readonly errorGroups: readonly TemplateBlockErrorGroup[];
	  };

/**
 * Runs the ascending per-`Selection` preflight loop (`CreateBlocks` + concatenated `InsertBlocks`)
 * in memory under `InteractiveRenderBudget` with zero vault or editor mutations.
 */
export async function preflightInsertTemplateAtSelections(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile,
	templateFile: TFile,
	session: TemplatePreflightSessionInput,
	parsedEntries: readonly ParsedInsertTemplateBlock[],
	selections: readonly CapturedEditorSelection[],
	preCommitDocText: string | null,
	devCycle: DevTrackedCycle | null,
): Promise<InsertMultiSelectionPreflightOutcome> {
	const insertEntries = parsedEntries.filter((e) => !e.isCreateBlock);
	const needsClipboard = parsedEntries.some((e) =>
		parsedTemplateReferencesClipboard(e.parsed, e.block.source),
	);
	const resolvedClipboard = needsClipboard ? await readSystemClipboardText(plugin) : '';
	const selectionTexts = Object.freeze(selections.map((s) => s.text));
	const hostHeadings = buildHostHeadingList(plugin, editor, hostFile, preCommitDocText);
	const resolveLinkPath: ResolveLinkPathFn = (rawTarget, linkSourcePath) =>
		plugin.app.metadataCache.getFirstLinkpathDest?.(rawTarget, linkSourcePath)?.path ?? null;
	const hostLoaded = await resolveLiveHostTargetNote(
		plugin,
		session.resolvedConfig,
		hostFile,
		preCommitDocText,
		session.referenceTimeMs,
		resolveLinkPath,
	);
	const activeBaseDoc = hostLoaded?.doc ?? null;

	const claimRegistry = new TargetPathClaimRegistry(
		createVaultDirectoryChildrenLookup(plugin.app),
		{ inspectVaultPath: createVaultTargetPathInspector(plugin.app) },
	);
	const stagedByLower = new Map<string, StagedTargetNote>();
	const stagedOrder: StagedTargetNote[] = [];
	const diskCache = new Map<string, LoadedDiskTargetNote | null>();
	diskCache.set(normalizePath(hostFile.path).toLowerCase(), hostLoaded);
	const diskLookupOpts = { throwOnObstructingFolder: true };
	const getDiskNote = async (targetPath: string): Promise<LoadedDiskTargetNote | null> => {
		const key = normalizePath(targetPath).toLowerCase();
		if (diskCache.has(key)) {
			const cached = diskCache.get(key) ?? null;
			if (cached === null) lookupTargetMarkdownFile(plugin.app, targetPath, diskLookupOpts);
			return cached;
		}
		const loaded = await loadExistingDiskTargetNote(
			plugin,
			session.resolvedConfig,
			targetPath,
			diskLookupOpts,
		);
		diskCache.set(key, loaded);
		return loaded;
	};

	const inputPort = createSessionInputPort(plugin, devCycle);
	const contentPort = createObsidianContentPort(plugin, session.resolvedConfig);
	const platformFlags = resolveObsidianPlatformFlags(plugin.app);
	const sharedOptions = { mode: 'create', renderBudget: 'interactive', inputPort } as const;

	let activeStepCounter = 0;
	let stagedActiveFrontmatter: Record<string, unknown> = {};
	let hasStagedActiveFrontmatter = false;
	let cumulativeOutputChars = 0;
	const replacements: RenderedSelectionReplacement[] = [];

	for (let selIdx = 0; selIdx < selections.length; selIdx++) {
		const sel = selections[selIdx]!;
		const selectionInputState = new TemplateInputState();
		const selectionCreatedByLower = new Map<string, VaultQueryMatch>();
		const selectionCreatedKeys: string[] = [];

		const baseRenderParams = {
			plugin,
			templateFile,
			session,
			options: sharedOptions,
			claimRegistry,
			inputState: selectionInputState,
			contentPort,
			platformFlags,
			renderBudget: 'interactive' as const,
			hasPriorErrors: false,
			trigger: 'atCursor' as const,
			selections: selectionTexts,
			selection: sel.text,
			clipboard: resolvedClipboard,
		};

		for (const entry of parsedEntries) {
			if (!entry.isCreateBlock) continue;
			const claimSlotIndex = selIdx * session.blocks.length + entry.blockIndex;
			const createdSnapshot =
				selectionCreatedKeys.length === 0
					? EMPTY_FROZEN_ARRAY
					: Object.freeze(
							selectionCreatedKeys.map((k) => selectionCreatedByLower.get(k)!),
						);
			const res = await renderPreflightTemplateBlock({
				...baseRenderParams,
				blockIndex: claimSlotIndex,
				block: entry.block,
				parsed: entry.parsed,
				createdNotes: createdSnapshot,
				enableTargetStaging: true,
				resolveTargetDocument: async (targetPath) => {
					const staged = stagedByLower.get(normalizePath(targetPath).toLowerCase());
					return staged !== undefined
						? staged.normalizedDoc
						: ((await getDiskNote(targetPath))?.doc ?? null);
				},
			});

			if (res.cancelled === true) {
				claimRegistry.release(claimSlotIndex);
				return { kind: 'cancelled' };
			}
			if (!res.ok) {
				claimRegistry.release(claimSlotIndex);
				return {
					kind: 'failed',
					errorGroups: makeInsertBlockErrorGroup(
						entry.blockIndex,
						session.blocks.length,
						entry.block,
						res.diagnostics,
						entry.parsed.env.fileLineOffsets,
					),
				};
			}
			if (!res.targetReached || res.targetSkipped === true) {
				claimRegistry.release(claimSlotIndex);
				continue;
			}

			cumulativeOutputChars += res.markdown.length;
			if (res.hasFrontmatterMutations === true && res.frontmatter !== undefined) {
				cumulativeOutputChars += measureSerializedFrontmatterCharsBounded(
					res.frontmatter,
					INTERACTIVE_RENDER_BUDGET.maxOutputChars,
				);
			}
			const createBudgetErr = verifyCumulativeInsertBudget(
				cumulativeOutputChars,
				entry,
				session.blocks.length,
			);
			if (createBudgetErr !== null) {
				claimRegistry.release(claimSlotIndex);
				return { kind: 'failed', errorGroups: createBudgetErr };
			}

			const stagedRes = await stageRenderedTargetBlock({
				blockIndex: claimSlotIndex,
				res,
				referenceTimeMs: session.referenceTimeMs,
				resolvedConfig: session.resolvedConfig,
				resolveLinkPath,
				stagedByLower,
				stagedOrder,
				getDiskNote,
				nextActiveOrder: () => ++activeStepCounter,
			});
			selectionCreatedByLower.set(stagedRes.lowerPath, stagedRes.match);
			if (stagedRes.isNewKey) selectionCreatedKeys.push(stagedRes.lowerPath);
		}

		const selHeadingLevel = resolveCodeBlockHeadingLevel(hostHeadings, sel.startLineZeroBased);
		const headingState: HeadingContextState = {
			level: selHeadingLevel,
			initialLevel: selHeadingLevel,
		};
		const finalSelectionCreated =
			selectionCreatedKeys.length === 0
				? EMPTY_FROZEN_ARRAY
				: Object.freeze(selectionCreatedKeys.map((k) => selectionCreatedByLower.get(k)!));
		const renderedInsertBlocks: Array<{
			readonly markdown: string;
			readonly cursorSelections?: readonly CursorSelectionRange[] | undefined;
		}> = [];

		for (const entry of insertEntries) {
			const claimSlotIndex = selIdx * session.blocks.length + entry.blockIndex;
			const res = await renderPreflightTemplateBlock({
				...baseRenderParams,
				blockIndex: claimSlotIndex,
				block: entry.block,
				parsed: entry.parsed,
				createdNotes: finalSelectionCreated,
				sourcePath: entry.block.fromPath ?? hostFile.path,
				headingLevel: selHeadingLevel,
				headingState,
				enableTargetStaging: false,
				activeBaseDoc,
				initialFrontmatter: stagedActiveFrontmatter,
				hasInitialFrontmatterMutations: hasStagedActiveFrontmatter,
			});

			if (res.cancelled === true) return { kind: 'cancelled' };
			if (!res.ok) {
				return {
					kind: 'failed',
					errorGroups: makeInsertBlockErrorGroup(
						entry.blockIndex,
						session.blocks.length,
						entry.block,
						res.diagnostics,
						entry.parsed.env.fileLineOffsets,
					),
				};
			}
			renderedInsertBlocks.push({
				markdown: res.markdown,
				cursorSelections: res.cursorSelections,
			});
			if (res.hasFrontmatterMutations === true && res.frontmatter !== undefined) {
				stagedActiveFrontmatter = serializeFrontmatterValue(res.frontmatter) as Record<
					string,
					unknown
				>;
				hasStagedActiveFrontmatter = true;
			}
		}

		const joined = joinRenderedBlocksWithCursors(renderedInsertBlocks);
		cumulativeOutputChars += joined.markdown.length;
		const effectiveTotalChars = hasStagedActiveFrontmatter
			? cumulativeOutputChars +
				measureSerializedFrontmatterCharsBounded(
					stagedActiveFrontmatter,
					INTERACTIVE_RENDER_BUDGET.maxOutputChars,
				)
			: cumulativeOutputChars;
		const insertBudgetErr = verifyCumulativeInsertBudget(
			effectiveTotalChars,
			insertEntries[insertEntries.length - 1]!,
			session.blocks.length,
		);
		if (insertBudgetErr !== null) {
			return { kind: 'failed', errorGroups: insertBudgetErr };
		}
		replacements.push({
			markdown: joined.markdown,
			cursorSelections: joined.cursorSelections,
		});
	}

	return {
		kind: 'ready',
		claimRegistry,
		stagedOrder,
		replacements,
		stagedActiveFrontmatter,
		hasStagedActiveFrontmatter,
	};
}
