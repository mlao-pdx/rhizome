import { type Editor, normalizePath, Notice, type TFile } from 'obsidian';
import { isParsedBlockCreateBlock, parseRhizomeTemplatePass1Async } from '@core/templates';
import type RhizomePlugin from '../main';
import { type TemplateBlockErrorGroup, TemplateErrorModal } from '../ui/template-error-modal';
import type { DevTrackedCycle } from './dev-quiescence';
import { markSensitive } from './logger-format';
import { commitStagedTargetNotes, type CreateRunnerOutcome } from './template-create-committer';
import { applyCommittedLeafCursorSelections, getCmEditorView } from './template-cursor-selections';
import { captureEditorSelections, readEditorDocumentText } from './template-editor-selections';
import {
	applyMultiSelectionInsertions,
	flushActiveEditorBufferToDisk,
	syncHostEditorAndMapSelections,
} from './template-insert-editor';
import {
	type ParsedInsertTemplateBlock,
	preflightInsertTemplateAtSelections,
} from './template-insert-preflight';
import type { TemplatePreflightSessionInput } from './template-preflight';
import {
	buildFenceInfoDiagnostic,
	prepareTemplateSessionOutcome,
	readPartialOrLayoutFile,
} from './template-session';
import { findOpenMarkdownLeafForPath } from './template-target-resolver';

export interface InsertFromTemplateOutcome {
	readonly ok: boolean;
	readonly cancelled?: boolean | undefined;
	readonly insertedMarkdown: string;
	readonly createdFiles?: readonly TFile[] | undefined;
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

function abortInsertWithErrorModal(
	plugin: RhizomePlugin,
	templateFile: TFile,
	errorGroups: readonly TemplateBlockErrorGroup[],
): InsertFromTemplateOutcome {
	plugin.loggerAdapter?.log(
		'warn',
		`Aborted insert-from-template execution due to preflight errors: ${markSensitive(templateFile.path)}`,
		{
			source: 'template.run',
			trigger: 'atCursor',
			errorBlocks: errorGroups.length,
		},
	);
	new TemplateErrorModal(plugin.app, {
		title: 'Cannot insert from template',
		templateFile,
		errorGroups,
	}).open();
	return { ok: false, insertedMarkdown: '', createdFiles: [], errorGroups };
}

async function parseInsertTemplateBlocks(session: TemplatePreflightSessionInput): Promise<{
	readonly parsedEntries: readonly ParsedInsertTemplateBlock[];
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}> {
	const errorGroups: TemplateBlockErrorGroup[] = [];
	const parsedEntries: ParsedInsertTemplateBlock[] = [];
	for (let i = 0; i < session.blocks.length; i++) {
		const block = session.blocks[i]!;
		const fenceDiag = buildFenceInfoDiagnostic(block);
		if (fenceDiag !== null) {
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: Object.freeze([fenceDiag]),
			});
			continue;
		}
		const parsed = await parseRhizomeTemplatePass1Async(
			block.source,
			session.folderConfig,
			(relPath) => session.readPartialOrLayoutFile(relPath),
			block.fromPath !== null ? { fromPath: block.fromPath } : undefined,
		);
		const isCreateBlock = isParsedBlockCreateBlock(parsed, block.source);
		if (
			parsed.templates === null ||
			parsed.env.diagnostics.some((d) => d.severity === 'error')
		) {
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: Object.freeze([...parsed.env.diagnostics]),
				fileLineOffsets: parsed.env.fileLineOffsets,
			});
			continue;
		}
		parsedEntries.push({ blockIndex: i, block, parsed, isCreateBlock });
	}
	if (errorGroups.length === 0 && !parsedEntries.some((e) => !e.isCreateBlock)) {
		const first = session.blocks[0]!;
		errorGroups.push({
			blockIndex: 0,
			blockCount: session.blocks.length,
			fenceStartLine: first.fenceStartLine,
			bodyStartLine: first.bodyStartLine,
			source: first.source,
			diagnostics: Object.freeze([
				Object.freeze({
					code: 'TEMPLATE_SYNTAX_ERROR',
					severity: 'error',
					issue: 'Every codeblock in this template uses "{% target %}" to create notes; "Insert from template" requires at least one block without "{% target %}".',
					hint: 'Run "Create new note from template" instead, or add a codeblock without "{% target %}" to insert text into the active note.',
					span: null,
					file: null,
				}),
			]),
		});
	}
	return { parsedEntries, errorGroups };
}

/**
 * Executes `InsertTemplateAtSelections` (`docs/spec/One-time Templates.md` §§177–193).
 */
export async function runInsertTemplateAtSelections(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile | null,
	templateFile: TFile,
	devCycle: DevTrackedCycle | null,
): Promise<InsertFromTemplateOutcome> {
	if (!hostFile || hostFile.extension.toLowerCase() !== 'md') {
		plugin.loggerAdapter?.log(
			'warn',
			`Insert from template requires an active Markdown note (${markSensitive(templateFile.path)})`,
			{ source: 'template.run', trigger: 'atCursor' },
		);
		new Notice('Open a Markdown note in an active editor before inserting from a template.');
		return { ok: false, insertedMarkdown: '', createdFiles: [], errorGroups: [] };
	}

	const priorActiveLeaf = plugin.app.workspace.getMostRecentLeaf();
	const preCommitDocText = readEditorDocumentText(editor);
	const selections = captureEditorSelections(editor);

	const sessionOutcome = await prepareTemplateSessionOutcome(plugin, templateFile, {
		activeFileOverride: hostFile,
	});
	if (sessionOutcome.kind !== 'ready') {
		const groups = sessionOutcome.kind === 'validationFailed' ? sessionOutcome.errorGroups : [];
		return groups.length > 0
			? abortInsertWithErrorModal(plugin, templateFile, groups)
			: { ok: false, insertedMarkdown: '', createdFiles: [], errorGroups: [] };
	}

	const session: TemplatePreflightSessionInput = {
		...sessionOutcome.session,
		readPartialOrLayoutFile: (relPath) => readPartialOrLayoutFile(plugin.app, relPath),
		buildFenceInfoDiagnostic,
	};

	const { parsedEntries, errorGroups: pass1Errors } = await parseInsertTemplateBlocks(session);
	if (pass1Errors.length > 0) {
		return abortInsertWithErrorModal(plugin, templateFile, pass1Errors);
	}

	const preflight = await preflightInsertTemplateAtSelections(
		plugin,
		editor,
		hostFile,
		templateFile,
		session,
		parsedEntries,
		selections,
		preCommitDocText,
		devCycle,
	);
	if (preflight.kind === 'cancelled') {
		return {
			ok: false,
			cancelled: true,
			insertedMarkdown: '',
			createdFiles: [],
			errorGroups: [],
		};
	}
	if (preflight.kind === 'failed') {
		return abortInsertWithErrorModal(plugin, templateFile, preflight.errorGroups);
	}

	const hostPathLower = normalizePath(hostFile.path).toLowerCase();
	const hostStaged = preflight.stagedOrder.find(
		(s) => normalizePath(s.targetPath).toLowerCase() === hostPathLower,
	);
	const needsActiveFmCommit =
		preflight.hasStagedActiveFrontmatter &&
		Object.keys(preflight.stagedActiveFrontmatter).length > 0;

	if (hostStaged !== undefined || needsActiveFmCommit) {
		await flushActiveEditorBufferToDisk(plugin, editor, hostFile);
	}

	let commitRes: CreateRunnerOutcome | null = null;
	if (preflight.stagedOrder.length > 0) {
		commitRes = await commitStagedTargetNotes(
			plugin,
			templateFile,
			preflight.claimRegistry,
			preflight.stagedOrder,
			{
				trigger: 'atCursor',
				errorModalTitle: 'Cannot insert from template',
				deferActiveLeafFocus: true,
			},
		);
		if (!commitRes.ok) {
			return {
				ok: false,
				insertedMarkdown: '',
				createdFiles: commitRes.createdFiles,
				errorGroups: commitRes.errorGroups,
			};
		}
	}

	if (needsActiveFmCommit) {
		try {
			await plugin.app.fileManager.processFrontMatter(
				hostFile,
				(fm: Record<string, unknown>) => {
					for (const [k, v] of Object.entries(preflight.stagedActiveFrontmatter)) {
						fm[k] = v;
					}
				},
			);
		} catch (err: unknown) {
			const rawMsg = err instanceof Error ? err.message : String(err);
			plugin.loggerAdapter?.log(
				'error',
				`Failed to update frontmatter on active note ${markSensitive(hostFile.path)} from template ${markSensitive(templateFile.path)}`,
				{
					source: 'template.commit',
					trigger: 'atCursor',
					error: markSensitive(rawMsg),
				},
			);
			const errGroups: readonly TemplateBlockErrorGroup[] = Object.freeze([
				{
					blockIndex: 0,
					blockCount: session.blocks.length,
					fenceStartLine: 1,
					bodyStartLine: 1,
					source: '',
					diagnostics: Object.freeze([
						Object.freeze({
							code: 'TEMPLATE_RENDER_ERROR',
							severity: 'error',
							issue: `Could not update frontmatter on "${hostFile.path}": ${rawMsg}`,
							hint: 'Check that the active note has valid YAML frontmatter.',
							span: null,
							file: null,
						}),
					]),
				},
			]);
			new TemplateErrorModal(plugin.app, {
				title: 'Cannot insert from template',
				templateFile,
				errorGroups: errGroups,
			}).open();
			return {
				ok: false,
				insertedMarkdown: '',
				createdFiles: commitRes?.createdFiles ?? [],
				errorGroups: errGroups,
			};
		}
	}

	const mappedSelections =
		hostStaged !== undefined || needsActiveFmCommit
			? await syncHostEditorAndMapSelections(
					plugin,
					editor,
					hostFile,
					preCommitDocText,
					selections,
					hostStaged,
				)
			: selections;

	applyMultiSelectionInsertions(editor, mappedSelections, preflight.replacements);

	if (commitRes?.targetActiveStaged) {
		plugin.app.workspace.setActiveLeaf(commitRes.targetActiveStaged.leaf, { focus: true });
		await applyCommittedLeafCursorSelections(
			plugin.app,
			commitRes.targetActiveStaged.leaf,
			commitRes.targetActiveStaged.file,
			commitRes.targetActiveStaged.staged.bodyCursorSelections,
			commitRes.targetActiveStaged.staged.defaultCaretBodyOffset,
			commitRes.targetActiveStaged.staged.hasFrontmatterMutations,
		);
	} else {
		const hostLeaf = findOpenMarkdownLeafForPath(plugin.app, hostFile.path) ?? priorActiveLeaf;
		if (commitRes?.openedBackgroundTab && hostLeaf !== null) {
			plugin.app.workspace.setActiveLeaf(hostLeaf, { focus: true });
		}
		getCmEditorView(editor)?.focus?.();
	}

	const createdFiles = commitRes?.createdFiles ?? [];
	const combinedInserted = preflight.replacements.map((r) => r.markdown).join('\n\n');
	plugin.loggerAdapter?.log(
		'debug',
		`Inserted template across ${preflight.replacements.length} selection(s) from ${markSensitive(templateFile.path)}`,
		{
			source: 'template.run',
			trigger: 'atCursor',
			selections: preflight.replacements.length,
			created: createdFiles.length,
		},
	);
	return { ok: true, insertedMarkdown: combinedInserted, createdFiles, errorGroups: [] };
}
