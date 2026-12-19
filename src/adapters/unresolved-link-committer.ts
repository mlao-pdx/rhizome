import { normalizePath, Notice, type TFile, type WorkspaceLeaf } from 'obsidian';
import { EMPTY_FROZEN_ARRAY } from '@core/search';
import {
	type CursorSelectionRange,
	normalizeCreatedNoteBodyCursors,
	TaggedTemplateDiagnosticError,
	type TemplateDiagnostic,
	type TemplateTargetTabMode,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { openModalWithUnloadSignal } from '../ui/modal-lifecycle';
import { type TemplateBlockErrorGroup, TemplateErrorModal } from '../ui/template-error-modal';
import { markSensitive } from './logger-format';
import { applyCommittedLeafCursorSelections } from './template-cursor-selections';
import { findOpenMarkdownLeafForPath } from './template-target-resolver';
import {
	ensureVaultParentFolders,
	resolveAndVerifyUnresolvedLinkTarget,
} from './vault-target-tree';

export interface UnresolvedLinkExecutionContext {
	readonly sourceFile: TFile;
	readonly sourceLeaf?: WorkspaceLeaf | null | undefined;
	readonly targetPath: string;
	readonly subpath: string;
}

export interface UnresolvedLinkTemplateOutcome {
	readonly ok: boolean;
	readonly cancelled?: boolean | undefined;
	readonly createdFile: TFile | null;
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

interface StagedUnresolvedLinkNote {
	readonly markdown: string;
	readonly tabMode: TemplateTargetTabMode;
	readonly rawCursors: readonly CursorSelectionRange[];
	readonly frontmatter: Readonly<Record<string, unknown>>;
	readonly hasFrontmatterMutations: boolean;
	readonly blockCount: number;
}

export function showUnresolvedLinkPreflightErrorModal(
	plugin: RhizomePlugin,
	templateFile: TFile,
	errorGroups: readonly TemplateBlockErrorGroup[],
): UnresolvedLinkTemplateOutcome {
	plugin.loggerAdapter?.log(
		'warn',
		`Aborted unresolved-link template execution due to preflight errors: ${markSensitive(templateFile.path)}`,
		{
			source: 'template.run',
			trigger: 'unresolvedLink',
			errorBlocks: errorGroups.length,
		},
	);
	openModalWithUnloadSignal(
		new TemplateErrorModal(plugin.app, {
			title: 'Cannot create note from template',
			templateFile,
			errorGroups,
		}),
		plugin.unloadSignal,
	);
	return { ok: false, createdFile: null, errorGroups };
}

async function applyPostCommitTabAndFocus(
	plugin: RhizomePlugin,
	createdFile: TFile,
	tabMode: TemplateTargetTabMode,
	subpath: string,
	priorLeaf: WorkspaceLeaf | null,
	bodyCursorSelections: readonly CursorSelectionRange[],
	defaultCaretBodyOffset: number,
	hasFrontmatterMutations: boolean,
): Promise<void> {
	if (tabMode === 'closed') {
		return;
	}
	const existingLeaf = findOpenMarkdownLeafForPath(plugin.app, createdFile.path);
	const hasExplicitCursors = bodyCursorSelections.length > 0;
	const subpathState = subpath.length > 0 ? { eState: { subpath } } : {};

	if (tabMode === 'background') {
		if (existingLeaf === null) {
			const bgLeaf = plugin.app.workspace.getLeaf('tab');
			await bgLeaf.openFile(createdFile, { active: false, ...subpathState });
			if (priorLeaf !== null) {
				plugin.app.workspace.setActiveLeaf(priorLeaf, { focus: true });
			}
		}
		return;
	}

	const activeLeaf = existingLeaf ?? plugin.app.workspace.getLeaf('tab');
	await activeLeaf.openFile(createdFile, {
		active: true,
		...(!hasExplicitCursors ? subpathState : {}),
	});
	plugin.app.workspace.setActiveLeaf(activeLeaf, { focus: true });
	if (hasExplicitCursors || subpath.length === 0) {
		await applyCommittedLeafCursorSelections(
			plugin.app,
			activeLeaf,
			createdFile,
			bodyCursorSelections,
			defaultCaretBodyOffset,
			hasFrontmatterMutations,
		);
	}
}

/**
 * Re-verifies the target path against concurrent vault races, commits the newly created `.md`
 * `TargetNote` + staged `{% frontmatter %}`, and applies `TabMode` (`closed`, `background`, `active`)
 * and `{% cursor %}` selections.
 */
export async function commitUnresolvedLinkNote(
	plugin: RhizomePlugin,
	templateFile: TFile,
	execCtx: UnresolvedLinkExecutionContext,
	staged: StagedUnresolvedLinkNote,
): Promise<UnresolvedLinkTemplateOutcome> {
	const priorLeaf = execCtx.sourceLeaf ?? plugin.app.workspace.getMostRecentLeaf();
	const recheck = resolveAndVerifyUnresolvedLinkTarget(plugin.app, {
		resolvedLinkpath: execCtx.targetPath,
		isPathQualified: true,
		defaultFolder: '',
		configDir: plugin.app.vault.configDir,
		rhizomeFolder: plugin.settings.rhizomeFolder,
	});
	if (recheck.kind === 'openExistingNote') {
		await plugin.app.workspace.openLinkText(
			`${recheck.existingPath}${execCtx.subpath}`,
			execCtx.sourceFile.path,
			false,
		);
		return {
			ok: true,
			createdFile: plugin.app.vault.getFileByPath(recheck.existingPath),
			errorGroups: EMPTY_FROZEN_ARRAY,
		};
	}
	if (recheck.kind === 'obstructed') {
		plugin.loggerAdapter?.log(
			'error',
			`Aborted unresolved-link commit due to path obstruction on ${markSensitive(execCtx.targetPath)} (${recheck.reason})`,
			{ source: 'template.commit', trigger: 'unresolvedLink', reason: recheck.reason },
		);
		new Notice(recheck.message);
		return { ok: false, createdFile: null, errorGroups: EMPTY_FROZEN_ARRAY };
	}

	let createdFile: TFile;
	try {
		const finalPath = await ensureVaultParentFolders(
			plugin.app,
			normalizePath(recheck.targetPath),
		);
		createdFile = await plugin.app.vault.create(finalPath, staged.markdown);
		if (staged.hasFrontmatterMutations && Object.keys(staged.frontmatter).length > 0) {
			await plugin.app.fileManager.processFrontMatter(
				createdFile,
				(fm: Record<string, unknown>) => {
					for (const [k, v] of Object.entries(staged.frontmatter)) {
						fm[k] = v;
					}
				},
			);
		}
	} catch (err: unknown) {
		const rawErrMsg = err instanceof Error ? err.message : String(err);
		plugin.loggerAdapter?.log(
			'error',
			`Failed to save unresolved-link target note ${markSensitive(recheck.targetPath)} from template ${markSensitive(templateFile.path)}`,
			{
				source: 'template.commit',
				trigger: 'unresolvedLink',
				error: markSensitive(rawErrMsg),
			},
		);
		const diag: TemplateDiagnostic =
			err instanceof TaggedTemplateDiagnosticError
				? err.templateDiagnostic
				: Object.freeze({
						code: 'TEMPLATE_RENDER_ERROR',
						severity: 'error',
						issue: `Could not save "${recheck.targetPath}": ${rawErrMsg}`,
						hint: 'Verify that the destination folder and note path are writable and not blocked by another file.',
						span: null,
						file: null,
					});
		const commitErrGroups: readonly TemplateBlockErrorGroup[] = Object.freeze([
			{
				blockIndex: 0,
				blockCount: Math.max(1, staged.blockCount),
				fenceStartLine: 1,
				bodyStartLine: 1,
				source: '',
				diagnostics: Object.freeze([diag]),
			},
		]);
		openModalWithUnloadSignal(
			new TemplateErrorModal(plugin.app, {
				title: 'Cannot create note from template',
				templateFile,
				errorGroups: commitErrGroups,
				summaryText: `"${templateFile.path}" could not save "${recheck.targetPath}".`,
			}),
			plugin.unloadSignal,
		);
		return { ok: false, createdFile: null, errorGroups: commitErrGroups };
	}

	const normalizedCursors = normalizeCreatedNoteBodyCursors(
		staged.markdown,
		0,
		staged.rawCursors,
	);
	await applyPostCommitTabAndFocus(
		plugin,
		createdFile,
		staged.tabMode,
		execCtx.subpath,
		priorLeaf,
		normalizedCursors.bodyCursorSelections,
		normalizedCursors.defaultCaretBodyOffset,
		staged.hasFrontmatterMutations,
	);
	plugin.loggerAdapter?.log(
		'debug',
		`Created unresolved-link target note ${markSensitive(createdFile.path)} from template ${markSensitive(templateFile.path)}`,
		{ source: 'template.run', trigger: 'unresolvedLink', tabMode: staged.tabMode },
	);
	new Notice(`Created "${createdFile.path}".`);
	return { ok: true, createdFile, errorGroups: EMPTY_FROZEN_ARRAY };
}
