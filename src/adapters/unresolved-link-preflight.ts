import { Notice, type TFile } from 'obsidian';
import { EMPTY_FROZEN_ARRAY } from '@core/search';
import {
	checkFilterOutputSize,
	classifyUnresolvedLinkTemplateBlocks,
	type CursorSelectionRange,
	extractLiquidErrorDiagnostic,
	type HeadingContextState,
	joinRenderedBlocksWithCursors,
	measureSerializedFrontmatterCharsBounded,
	parsedTemplateReferencesClipboard,
	resolveTemplateRenderBudget,
	serializeFrontmatterValue,
	TargetPathClaimRegistry,
	type TemplateDiagnostic,
	TemplateInputState,
	type TemplateTargetTabMode,
	type TopLevelRhizomeBlock,
} from '@core/templates';
import type RhizomePlugin from '../main';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import { resolveObsidianPlatformFlags } from './codeblock-lifecycle';
import { type DevTrackedCycle, startDevTrackedCycle } from './dev-quiescence';
import { markSensitive } from './logger-format';
import { createObsidianContentPort } from './obsidian-content-adapter';
import { readSystemClipboardText } from './template-editor-selections';
import type { TemplatePreflightOptions, TemplatePreflightSessionInput } from './template-preflight';
import { parsePreflightBlockEntries } from './template-preflight-blocks';
import { renderPreflightTemplateBlock } from './template-preflight-render';
import {
	buildFenceInfoDiagnostic,
	createSessionInputPort,
	prepareTemplateSession,
	readPartialOrLayoutFile,
} from './template-session';
import { mergeTargetTabModes } from './template-target-resolver';
import {
	commitUnresolvedLinkNote,
	showUnresolvedLinkPreflightErrorModal as showPreflightErrorModal,
	type UnresolvedLinkExecutionContext,
	type UnresolvedLinkTemplateOutcome,
} from './unresolved-link-committer';
import {
	createVaultDirectoryChildrenLookup,
	createVaultTargetPathInspector,
} from './vault-target-tree';

export type { UnresolvedLinkExecutionContext, UnresolvedLinkTemplateOutcome };

async function runUnresolvedLinkTemplateImpl(
	plugin: RhizomePlugin,
	templateFile: TFile,
	execCtx: UnresolvedLinkExecutionContext,
	devCycle: DevTrackedCycle | null,
): Promise<UnresolvedLinkTemplateOutcome> {
	if (plugin.isUnloaded) {
		return {
			ok: false,
			cancelled: true,
			createdFile: null,
			errorGroups: EMPTY_FROZEN_ARRAY,
		};
	}
	const rawSession = await prepareTemplateSession(plugin, templateFile, execCtx.sourceFile);
	if (!rawSession || plugin.isUnloaded) {
		return {
			ok: false,
			cancelled: plugin.isUnloaded,
			createdFile: null,
			errorGroups: EMPTY_FROZEN_ARRAY,
		};
	}

	const session: TemplatePreflightSessionInput = {
		...rawSession,
		readPartialOrLayoutFile: (relPath) => readPartialOrLayoutFile(plugin.app, relPath),
		buildFenceInfoDiagnostic,
	};
	const { parsedEntries, errorGroups: initialErrorGroups } =
		await parsePreflightBlockEntries(session);
	if (plugin.isUnloaded) {
		return {
			ok: false,
			cancelled: true,
			createdFile: null,
			errorGroups: EMPTY_FROZEN_ARRAY,
		};
	}
	if (initialErrorGroups.length > 0) {
		return showPreflightErrorModal(plugin, templateFile, initialErrorGroups);
	}
	const errorGroups: TemplateBlockErrorGroup[] = [];
	const pushErrorGroup = (
		i: number,
		block: TopLevelRhizomeBlock,
		diagnostics: readonly TemplateDiagnostic[],
		fileLineOffsets?: ReadonlyMap<string, number>,
	): void => {
		errorGroups.push({
			blockIndex: i,
			blockCount: session.blocks.length,
			fenceStartLine: block.fenceStartLine,
			bodyStartLine: block.bodyStartLine,
			source: block.source,
			diagnostics,
			fileLineOffsets,
		});
	};

	const eligibility = classifyUnresolvedLinkTemplateBlocks(
		parsedEntries.map((e) => e.isCreateBlock),
	);
	if (!eligibility.eligible) {
		plugin.loggerAdapter?.log(
			'warn',
			`Rejected ineligible multi-note template ${markSensitive(templateFile.path)} for unresolved link (${eligibility.reason})`,
			{ source: 'template.run', trigger: 'unresolvedLink', reason: eligibility.reason },
		);
		new Notice(
			`Template "${templateFile.basename}" creates multiple notes and cannot be used for an unresolved link.`,
		);
		return { ok: false, createdFile: null, errorGroups: EMPTY_FROZEN_ARRAY };
	}

	const needsClipboard = parsedEntries.some((e) =>
		parsedTemplateReferencesClipboard(e.parsed, e.block.source),
	);
	const clipboard = needsClipboard ? await readSystemClipboardText(plugin) : '';
	if (plugin.isUnloaded) {
		return {
			ok: false,
			cancelled: true,
			createdFile: null,
			errorGroups: EMPTY_FROZEN_ARRAY,
		};
	}
	const claimRegistry = new TargetPathClaimRegistry(
		createVaultDirectoryChildrenLookup(plugin.app),
		{ inspectVaultPath: createVaultTargetPathInspector(plugin.app) },
	);
	const inputState = new TemplateInputState();
	const preflightOpts: TemplatePreflightOptions = {
		mode: 'create',
		renderBudget: 'interactive',
		inputPort: createSessionInputPort(plugin, devCycle),
		inputState,
	};
	const contentPort = createObsidianContentPort(plugin, session.resolvedConfig);
	const platformFlags = resolveObsidianPlatformFlags(plugin.app);

	let finalMarkdown = '';
	let finalTabMode: TemplateTargetTabMode = 'background';
	let rawCursors: readonly CursorSelectionRange[] = EMPTY_FROZEN_ARRAY;
	let mergedFrontmatter: Record<string, unknown> = {};
	let hasMergedFrontmatter = false;

	const sharedRenderParams = {
		plugin,
		templateFile,
		session,
		options: preflightOpts,
		claimRegistry,
		inputState,
		contentPort,
		platformFlags,
		renderBudget: 'interactive' as const,
		createdNotes: EMPTY_FROZEN_ARRAY,
		selections: session.selections,
		selection: session.selection,
		clipboard,
		initialTargetPath: execCtx.targetPath,
	};

	if (eligibility.kind === 'singleCreateBlock') {
		const entry = parsedEntries[0]!;
		const res = await renderPreflightTemplateBlock({
			...sharedRenderParams,
			blockIndex: entry.blockIndex,
			block: entry.block,
			parsed: entry.parsed,
			hasPriorErrors: false,
			lockTargetPath: true,
		});
		if (plugin.isUnloaded || res.cancelled === true) {
			return {
				ok: false,
				cancelled: true,
				createdFile: null,
				errorGroups: EMPTY_FROZEN_ARRAY,
			};
		}
		if (!res.ok) {
			pushErrorGroup(
				entry.blockIndex,
				entry.block,
				res.diagnostics,
				entry.parsed.env.fileLineOffsets,
			);
			return showPreflightErrorModal(plugin, templateFile, errorGroups);
		}
		finalMarkdown = res.markdown;
		finalTabMode = entry.block.tabMode;
		rawCursors = res.cursorSelections ?? EMPTY_FROZEN_ARRAY;
		if (res.hasFrontmatterMutations === true && res.frontmatter !== undefined) {
			mergedFrontmatter = serializeFrontmatterValue(res.frontmatter) as Record<
				string,
				unknown
			>;
			hasMergedFrontmatter = true;
		}
	} else {
		const headingState: HeadingContextState = { level: 0, initialLevel: 0 };
		const renderedBlocks: Array<{
			readonly markdown: string;
			readonly cursorSelections?: readonly CursorSelectionRange[] | undefined;
		}> = [];
		for (const entry of parsedEntries) {
			const res = await renderPreflightTemplateBlock({
				...sharedRenderParams,
				blockIndex: entry.blockIndex,
				block: entry.block,
				parsed: entry.parsed,
				hasPriorErrors: errorGroups.length > 0,
				headingState,
				initialFrontmatter: mergedFrontmatter,
				hasInitialFrontmatterMutations: hasMergedFrontmatter,
			});
			if (plugin.isUnloaded || res.cancelled === true) {
				return {
					ok: false,
					cancelled: true,
					createdFile: null,
					errorGroups: EMPTY_FROZEN_ARRAY,
				};
			}
			if (!res.ok) {
				pushErrorGroup(
					entry.blockIndex,
					entry.block,
					res.diagnostics,
					entry.parsed.env.fileLineOffsets,
				);
				continue;
			}
			renderedBlocks.push({ markdown: res.markdown, cursorSelections: res.cursorSelections });
			if (res.hasFrontmatterMutations === true && res.frontmatter !== undefined) {
				mergedFrontmatter = serializeFrontmatterValue(res.frontmatter) as Record<
					string,
					unknown
				>;
				hasMergedFrontmatter = true;
			}
		}
		if (errorGroups.length > 0) {
			return showPreflightErrorModal(plugin, templateFile, errorGroups);
		}
		finalTabMode = parsedEntries[0]!.block.tabMode;
		for (let k = 1; k < parsedEntries.length; k++) {
			finalTabMode = mergeTargetTabModes(finalTabMode, parsedEntries[k]!.block.tabMode);
		}
		const joined = joinRenderedBlocksWithCursors(renderedBlocks);
		const activeBudget = resolveTemplateRenderBudget({
			trigger: 'newNote',
			isReactive: false,
			renderBudget: 'interactive',
			platform: platformFlags,
		});
		try {
			checkFilterOutputSize(joined.markdown.length, activeBudget.maxOutputChars);
			if (hasMergedFrontmatter) {
				const fmChars = measureSerializedFrontmatterCharsBounded(
					mergedFrontmatter,
					activeBudget.maxOutputChars,
				);
				checkFilterOutputSize(
					joined.markdown.length + fmChars,
					activeBudget.maxOutputChars,
				);
			}
		} catch (err: unknown) {
			const last = parsedEntries[parsedEntries.length - 1]!;
			const diag = extractLiquidErrorDiagnostic(
				last.block.source,
				err,
				'TEMPLATE_RENDER_ERROR',
				'Reduce the combined output size across template blocks.',
				last.parsed.env.fileSources,
				null,
				activeBudget,
			);
			pushErrorGroup(
				last.blockIndex,
				last.block,
				Object.freeze([diag]),
				last.parsed.env.fileLineOffsets,
			);
			return showPreflightErrorModal(plugin, templateFile, errorGroups);
		}
		finalMarkdown = joined.markdown;
		rawCursors = joined.cursorSelections;
	}

	return commitUnresolvedLinkNote(plugin, templateFile, execCtx, {
		markdown: finalMarkdown,
		tabMode: finalTabMode,
		rawCursors,
		frontmatter: mergedFrontmatter,
		hasFrontmatterMutations: hasMergedFrontmatter,
		blockCount: parsedEntries.length,
	});
}

/**
 * Preflights and commits a single-note `ActiveTemplate` for `NewNoteFromUnresolvedLink`
 * under `InteractiveRenderBudget` (`lockTargetPath: true` on single `CreateBlock`).
 */
export function executeNewNoteFromUnresolvedLinkTemplate(
	plugin: RhizomePlugin,
	templateFile: TFile,
	execCtx: UnresolvedLinkExecutionContext,
): Promise<UnresolvedLinkTemplateOutcome> {
	if (__DEV__) {
		return (async () => {
			const dc = startDevTrackedCycle(plugin.app, 'template.unresolvedLink');
			try {
				return await runUnresolvedLinkTemplateImpl(plugin, templateFile, execCtx, dc);
			} finally {
				dc.finish();
			}
		})();
	}
	return runUnresolvedLinkTemplateImpl(plugin, templateFile, execCtx, null);
}
