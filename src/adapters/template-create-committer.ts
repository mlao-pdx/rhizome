import { type App, normalizePath, Notice, type TFile, type WorkspaceLeaf } from 'obsidian';
import type { NormalizedDocument } from '@core/search';
import type {
	CursorSelectionRange,
	TargetPathClaimRegistry,
	TemplateTargetTabMode,
} from '@core/templates';
import type RhizomePlugin from '../main';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import { markSensitive } from './logger-format';
import { applyCommittedLeafCursorSelections } from './template-cursor-selections';
import {
	commitEditsToExistingTargetFile,
	findOpenMarkdownLeafForPath,
	isDoNotIndexOrQueryFile,
	lookupTargetMarkdownFile,
	type StagedEditStep,
} from './template-target-resolver';

export interface CreateRunnerOutcome {
	readonly ok: boolean;
	readonly createdFiles: readonly TFile[];
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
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

async function ensureParentFolders(app: App, normalizedFilePath: string): Promise<void> {
	const slashIdx = normalizedFilePath.lastIndexOf('/');
	if (slashIdx <= 0) {
		return;
	}
	const dirSegments = normalizedFilePath.slice(0, slashIdx).split('/');
	let currentPrefix = '';
	for (const seg of dirSegments) {
		currentPrefix = currentPrefix.length === 0 ? seg : `${currentPrefix}/${seg}`;
		const normFolder = normalizePath(currentPrefix);
		if (!app.vault.getAbstractFileByPath(normFolder)) {
			try {
				await app.vault.createFolder(normFolder);
			} catch (err: unknown) {
				if (!app.vault.getAbstractFileByPath(normFolder)) {
					throw err;
				}
			}
		}
	}
}

/**
 * Commits preflight-staged `TargetNotes` in order via `vault.create()`, `vault.process()` /
 * active `Editor`, and `fileManager.processFrontMatter()`, deduplicating already-open tabs.
 */
export async function commitStagedTargetNotes(
	plugin: RhizomePlugin,
	templateFile: TFile,
	claimRegistry: TargetPathClaimRegistry,
	stagedOrder: readonly StagedTargetNote[],
): Promise<CreateRunnerOutcome> {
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

	const workspaceWithTabs = plugin.app.workspace as {
		getMostRecentLeaf?: () => WorkspaceLeaf | null;
		setActiveLeaf?: (leaf: WorkspaceLeaf, params?: { focus?: boolean }) => void;
		getLeaf?: (newLeaf?: boolean | 'tab') => WorkspaceLeaf;
	};
	const priorActiveLeaf =
		typeof workspaceWithTabs.getMostRecentLeaf === 'function'
			? workspaceWithTabs.getMostRecentLeaf()
			: null;
	let targetActiveLeaf: WorkspaceLeaf | null = null;
	let targetActiveStaged: {
		readonly leaf: WorkspaceLeaf;
		readonly file: TFile;
		readonly staged: StagedTargetNote;
	} | null = null;
	let openedBackgroundTab = false;

	for (const staged of stagedOrder) {
		let committedFile: TFile;
		if (!staged.existedOnDisk) {
			if (staged.initialModeKind === 'create') {
				const finalPath = normalizePath(
					claimRegistry.reverifyClaim(staged.firstBlockIndex, staged.targetPath),
				);
				await ensureParentFolders(plugin.app, finalPath);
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
					const finalPath = normalizePath(staged.targetPath);
					await ensureParentFolders(plugin.app, finalPath);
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
					if (typeof workspaceWithTabs.setActiveLeaf === 'function') {
						workspaceWithTabs.setActiveLeaf(existingLeaf, { focus: true });
					}
					targetActiveLeaf = existingLeaf;
					targetActiveStaged = { leaf: existingLeaf, file: committedFile, staged };
				}
			} else if (typeof workspaceWithTabs.getLeaf === 'function') {
				const leaf = workspaceWithTabs.getLeaf('tab');
				await leaf.openFile(committedFile, { active: shouldActivate });
				if (shouldActivate) {
					targetActiveLeaf = leaf;
					targetActiveStaged = { leaf, file: committedFile, staged };
				} else {
					openedBackgroundTab = true;
				}
			}
		}
	}

	const desiredLeaf = targetActiveLeaf ?? priorActiveLeaf;
	if (
		openedBackgroundTab &&
		desiredLeaf !== null &&
		typeof workspaceWithTabs.setActiveLeaf === 'function'
	) {
		workspaceWithTabs.setActiveLeaf(desiredLeaf, { focus: targetActiveLeaf !== null });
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

	plugin.loggerAdapter?.log(
		'debug',
		`Applied ${committedFiles.length} note(s) from template ${markSensitive(templateFile.path)}`,
		{
			source: 'template.run',
			trigger: 'newNote',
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

	return { ok: true, createdFiles: committedFiles, errorGroups: [] };
}
