import { normalizePath, Notice, type TFile, type WorkspaceLeaf } from 'obsidian';
import type { NormalizedDocument } from '@core/search';
import {
	type CursorSelectionRange,
	TaggedTemplateDiagnosticError,
	type TargetPathClaimRegistry,
	type TemplateDiagnostic,
	type TemplateTargetTabMode,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { openModalWithUnloadSignal } from '../ui/modal-lifecycle';
import { type TemplateBlockErrorGroup, TemplateErrorModal } from '../ui/template-error-modal';
import { markSensitive } from './logger-format';
import { applyCommittedLeafCursorSelections } from './template-cursor-selections';
import {
	commitEditsToExistingTargetFile,
	findOpenMarkdownLeafForPath,
	isDoNotIndexOrQueryFile,
	lookupTargetMarkdownFile,
	type StagedEditStep,
} from './template-target-resolver';
import { ensureVaultParentFolders } from './vault-target-tree';

export interface ActiveTargetFocusTarget {
	readonly leaf: WorkspaceLeaf;
	readonly file: TFile;
	readonly staged: StagedTargetNote;
}

export interface CreateRunnerOutcome {
	readonly ok: boolean;
	readonly cancelled?: boolean | undefined;
	readonly createdFiles: readonly TFile[];
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
	readonly targetActiveStaged?: ActiveTargetFocusTarget | null | undefined;
	readonly openedBackgroundTab?: boolean | undefined;
}

export interface CommitStagedNotesOptions {
	readonly trigger?: 'newNote' | 'atCursor' | undefined;
	readonly errorModalTitle?: string | undefined;
	readonly deferActiveLeafFocus?: boolean | undefined;
}

export interface StagedTargetNote {
	targetPath: string;
	existedOnDisk: boolean;
	existingFile: TFile | null;
	readonly existingDiskDoc: NormalizedDocument | null;
	readonly initialModeKind: 'create' | 'if_missing' | 'edit';
	readonly firstBlockIndex: number;
	markdown: string;
	readonly editSteps: StagedEditStep[];
	readonly frontmatter: Record<string, unknown>;
	hasFrontmatterMutations: boolean;
	tabMode: TemplateTargetTabMode;
	lastActiveOrder: number;
	bodyCursorSelections: readonly CursorSelectionRange[];
	defaultCaretBodyOffset: number;
	normalizedDoc: NormalizedDocument;
}

/**
 * Commits preflight-staged `TargetNotes` in order via `ensureVaultParentFolders`, `vault.create()`,
 * `vault.process()` / active `Editor`, and `fileManager.processFrontMatter()`, routing any
 * unexpected commit I/O failure through `LoggerPort` and {@link TemplateErrorModal}.
 */
export async function commitStagedTargetNotes(
	plugin: RhizomePlugin,
	templateFile: TFile,
	claimRegistry: TargetPathClaimRegistry,
	stagedOrder: readonly StagedTargetNote[],
	options?: CommitStagedNotesOptions,
): Promise<CreateRunnerOutcome> {
	const trigger = options?.trigger ?? 'newNote';
	const deferFocus = options?.deferActiveLeafFocus === true;
	claimRegistry.resetLoadedDirectories();
	const committedFiles: TFile[] = [];
	let newlyCreatedCount = 0;
	let updatedCount = 0;

	let maxActiveOrder = -1;
	for (const s of stagedOrder) {
		if (s.tabMode === 'active' && s.lastActiveOrder > maxActiveOrder) {
			maxActiveOrder = s.lastActiveOrder;
		}
	}

	const priorActiveLeaf = plugin.app.workspace.getMostRecentLeaf();
	let targetActiveLeaf: WorkspaceLeaf | null = null;
	let targetActiveStaged: ActiveTargetFocusTarget | null = null;
	let openedBackgroundTab = false;
	let activeStaged: StagedTargetNote | undefined;

	try {
		for (const staged of stagedOrder) {
			activeStaged = staged;
			let committedFile: TFile;
			if (!staged.existedOnDisk) {
				if (staged.initialModeKind === 'create') {
					const reverified = normalizePath(
						claimRegistry.reverifyClaim(staged.firstBlockIndex, staged.targetPath),
					);
					const finalPath = await ensureVaultParentFolders(plugin.app, reverified);
					committedFile = await plugin.app.vault.create(finalPath, staged.markdown);
					claimRegistry.addExistingPath(finalPath);
					newlyCreatedCount++;
				} else {
					const appeared = claimRegistry.findExistingOnDisk(staged.targetPath);
					if (appeared !== null && staged.initialModeKind === 'if_missing') {
						continue;
					}
					const racedFile =
						appeared !== null ? lookupTargetMarkdownFile(plugin.app, appeared) : null;
					if (racedFile !== null && isDoNotIndexOrQueryFile(plugin.app, racedFile)) {
						continue;
					}
					if (racedFile !== null && staged.initialModeKind === 'edit') {
						const applied = await commitEditsToExistingTargetFile(
							plugin.app,
							racedFile,
							staged.editSteps,
						);
						if (applied !== null) {
							staged.bodyCursorSelections = applied.bodyCursorSelections;
							staged.defaultCaretBodyOffset = applied.defaultCaretBodyOffset;
						}
						committedFile = racedFile;
						updatedCount++;
					} else {
						const finalPath = await ensureVaultParentFolders(
							plugin.app,
							normalizePath(staged.targetPath),
						);
						committedFile = await plugin.app.vault.create(finalPath, staged.markdown);
						claimRegistry.addExistingPath(finalPath);
						newlyCreatedCount++;
					}
				}
			} else {
				committedFile = staged.existingFile!;
				const applied = await commitEditsToExistingTargetFile(
					plugin.app,
					committedFile,
					staged.editSteps,
				);
				if (applied !== null) {
					staged.bodyCursorSelections = applied.bodyCursorSelections;
					staged.defaultCaretBodyOffset = applied.defaultCaretBodyOffset;
				}
				updatedCount++;
			}

			if (staged.hasFrontmatterMutations && Object.keys(staged.frontmatter).length > 0) {
				await plugin.app.fileManager.processFrontMatter(
					committedFile,
					(fm: Record<string, unknown>) => {
						for (const [k, v] of Object.entries(staged.frontmatter)) {
							fm[k] = v;
						}
					},
				);
			}

			committedFiles.push(committedFile);

			if (staged.tabMode !== 'closed') {
				const shouldActivate =
					staged.tabMode === 'active' && staged.lastActiveOrder === maxActiveOrder;
				const existingLeaf = findOpenMarkdownLeafForPath(plugin.app, committedFile.path);
				if (existingLeaf !== null) {
					if (shouldActivate) {
						if (!deferFocus) {
							plugin.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
						}
						targetActiveLeaf = existingLeaf;
						targetActiveStaged = { leaf: existingLeaf, file: committedFile, staged };
					}
				} else {
					const leaf = plugin.app.workspace.getLeaf('tab');
					await leaf.openFile(committedFile, { active: shouldActivate && !deferFocus });
					if (shouldActivate) {
						targetActiveLeaf = leaf;
						targetActiveStaged = { leaf, file: committedFile, staged };
						if (deferFocus) openedBackgroundTab = true;
					} else {
						openedBackgroundTab = true;
					}
				}
			}
		}
	} catch (err: unknown) {
		const failedPath = activeStaged?.targetPath ?? templateFile.path;
		const rawErrMsg = err instanceof Error ? err.message : String(err);
		plugin.loggerAdapter?.log(
			'error',
			`Failed to save target note ${markSensitive(failedPath)} from template ${markSensitive(templateFile.path)}`,
			{
				source: 'template.commit',
				trigger,
				error: markSensitive(rawErrMsg),
			},
		);
		const diag: TemplateDiagnostic =
			err instanceof TaggedTemplateDiagnosticError
				? err.templateDiagnostic
				: Object.freeze({
						code: 'TEMPLATE_RENDER_ERROR',
						severity: 'error',
						issue: `Could not save "${failedPath}": ${rawErrMsg}`,
						hint: 'Verify that the destination folder and note path are writable and not blocked by another file.',
						span: null,
						file: null,
					});
		const errorGroups: readonly TemplateBlockErrorGroup[] = Object.freeze([
			{
				blockIndex: activeStaged?.firstBlockIndex ?? 0,
				blockCount: Math.max(1, stagedOrder.length),
				fenceStartLine: 1,
				bodyStartLine: 1,
				source: '',
				diagnostics: Object.freeze([diag]),
			},
		]);
		const summaryText =
			committedFiles.length === 0
				? `"${templateFile.path}" could not save notes. No changes were made to your vault.`
				: `"${templateFile.path}" encountered an error after saving ${committedFiles.length} note(s).`;
		openModalWithUnloadSignal(
			new TemplateErrorModal(plugin.app, {
				title: options?.errorModalTitle ?? 'Cannot create note from template',
				templateFile,
				errorGroups,
				summaryText,
			}),
			plugin.unloadSignal,
		);
		return { ok: false, createdFiles: committedFiles, errorGroups };
	}

	if (!deferFocus) {
		const desiredLeaf = targetActiveLeaf ?? priorActiveLeaf;
		if (openedBackgroundTab && desiredLeaf !== null) {
			plugin.app.workspace.setActiveLeaf(desiredLeaf, { focus: targetActiveLeaf !== null });
		}
		if (targetActiveStaged !== null) {
			await applyCommittedLeafCursorSelections(
				plugin.app,
				targetActiveStaged.leaf,
				targetActiveStaged.file,
				targetActiveStaged.staged.bodyCursorSelections,
				targetActiveStaged.staged.defaultCaretBodyOffset,
				targetActiveStaged.staged.hasFrontmatterMutations,
			);
		}
	}

	plugin.loggerAdapter?.log(
		'debug',
		`Applied ${committedFiles.length} note(s) from template ${markSensitive(templateFile.path)}`,
		{
			source: 'template.run',
			trigger,
			created: newlyCreatedCount,
			updated: updatedCount,
		},
	);

	if (committedFiles.length === 1) {
		const verb = updatedCount === 1 ? 'Updated' : 'Created';
		new Notice(`${verb} "${committedFiles[0]!.path}".`);
	} else if (committedFiles.length > 1) {
		const noun = updatedCount === 0 ? 'Created' : 'Applied';
		new Notice(`${noun} ${committedFiles.length} notes from "${templateFile.basename}".`);
	}

	return {
		ok: true,
		createdFiles: committedFiles,
		errorGroups: [],
		targetActiveStaged,
		openedBackgroundTab,
	};
}
