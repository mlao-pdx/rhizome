import type { Editor, TFile } from 'obsidian';
import {
	type CursorSelectionRange,
	formatTemplateDiagnosticsMarkdown,
	joinRenderedBlocksWithCursors,
	renderRhizomeTemplate,
	resolveCodeBlockHeadingLevel,
	TemplateInputState,
} from '@core/templates';
import type RhizomePlugin from '../main';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import { resolveObsidianPlatformFlags } from './codeblock-lifecycle';
import { type DevTrackedCycle, startDevTrackedCycle } from './dev-quiescence';
import { markSensitive } from './logger-format';
import { createObsidianContentPort } from './obsidian-content-adapter';
import { runCreateNoteFromTemplateSession } from './template-create-runner';
import { replaceEditorSelectionWithCursors } from './template-cursor-selections';
import {
	buildFenceInfoDiagnostic,
	createSessionInputPort,
	prepareTemplateSession,
	readPartialOrLayoutFile,
	resolveVaultHostMatch,
} from './template-session';

export interface CreateNoteFromTemplateResult {
	readonly ok: boolean;
	readonly cancelled?: boolean | undefined;
	readonly createdFiles: readonly TFile[];
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

export interface InsertFromTemplateResult {
	readonly ok: boolean;
	readonly cancelled?: boolean | undefined;
	readonly insertedMarkdown: string;
	readonly errorGroups: readonly TemplateBlockErrorGroup[];
}

async function executeCreateNoteFromTemplateImpl(
	plugin: RhizomePlugin,
	templateFile: TFile,
	activeFileOverride: TFile | null | undefined,
	devCycle: DevTrackedCycle | null,
): Promise<CreateNoteFromTemplateResult> {
	const session = await prepareTemplateSession(plugin, templateFile, activeFileOverride);
	if (!session) {
		return { ok: false, createdFiles: [], errorGroups: [] };
	}
	return runCreateNoteFromTemplateSession(
		plugin,
		templateFile,
		{
			...session,
			readPartialOrLayoutFile: (relPath) => readPartialOrLayoutFile(plugin.app, relPath),
			buildFenceInfoDiagnostic,
		},
		{
			inputPort: createSessionInputPort(plugin, devCycle),
			inputState: new TemplateInputState(),
		},
	);
}

/**
 * Executes `"newNote"` mode on `templateFile` under `LongFormRenderBudget` with interactive
 * `PromptModal` and `SuggestModal` prompts enabled, aborting with zero writes on error or `Escape`.
 */
export function executeCreateNoteFromTemplate(
	plugin: RhizomePlugin,
	templateFile: TFile,
	activeFileOverride?: TFile | null,
): Promise<CreateNoteFromTemplateResult> {
	if (__DEV__) {
		return (async () => {
			const dc = startDevTrackedCycle(plugin.app, 'template.createNote');
			try {
				return await executeCreateNoteFromTemplateImpl(
					plugin,
					templateFile,
					activeFileOverride,
					dc,
				);
			} finally {
				dc.finish();
			}
		})();
	}
	return executeCreateNoteFromTemplateImpl(plugin, templateFile, activeFileOverride, null);
}

async function executeInsertFromTemplateImpl(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile | null,
	templateFile: TFile,
	devCycle: DevTrackedCycle | null,
): Promise<InsertFromTemplateResult> {
	const session = await prepareTemplateSession(plugin, templateFile, hostFile);
	if (!session) {
		return { ok: false, insertedMarkdown: '', errorGroups: [] };
	}

	let cursorHeadingLevel = 0;
	if (hostFile) {
		const cursorLineZeroBased = editor.getCursor('from')?.line ?? 0;
		const hostCache = plugin.app.metadataCache.getFileCache(hostFile);
		cursorHeadingLevel = resolveCodeBlockHeadingLevel(hostCache?.headings, cursorLineZeroBased);
	}

	const inputPort = createSessionInputPort(plugin, devCycle);
	const inputState = new TemplateInputState();
	const contentPort = createObsidianContentPort(plugin, session.resolvedConfig);
	const errorGroups: TemplateBlockErrorGroup[] = [];
	const renderedBlocks: Array<{
		readonly markdown: string;
		readonly cursorSelections?: readonly CursorSelectionRange[] | undefined;
	}> = [];
	const hostPath = hostFile?.path ?? '';

	for (let i = 0; i < session.blocks.length; i++) {
		const block = session.blocks[i]!;
		const fenceDiag = buildFenceInfoDiagnostic(block);
		if (fenceDiag !== null) {
			const frozenDiags = Object.freeze([fenceDiag]);
			renderedBlocks.push({
				markdown: formatTemplateDiagnosticsMarkdown(block.source, frozenDiags),
			});
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: frozenDiags,
			});
			continue;
		}
		const effectiveHostPath = block.fromPath ?? hostPath;
		const res = await renderRhizomeTemplate(block.source, {
			folders: session.folderConfig,
			fromPath: block.fromPath,
			readTemplateFile: (relPath) => readPartialOrLayoutFile(plugin.app, relPath),
			resolveHost: (sp) => resolveVaultHostMatch(plugin, session.resolvedConfig, sp),
			runQueries: (qMap) =>
				plugin.query(qMap, {
					timeZone: session.timeZone,
					referenceTimeMs: session.referenceTimeMs,
					...(hostPath.length > 0 ? { sourcePath: hostPath } : {}),
					...(block.fromPath !== null ? { pinnedFromPath: block.fromPath } : {}),
				}),
			runtimeContext: {
				sourcePath: effectiveHostPath,
				referenceTimeMs: session.referenceTimeMs,
				timeZone: session.timeZone,
				vault: session.vaultName,
				language: session.language,
				platform: resolveObsidianPlatformFlags(plugin.app),
				headingLevel: cursorHeadingLevel,
				trigger: 'atCursor',
				isReactive: false,
				renderBudget: 'interactive',
				tabMode: block.tabMode,
				template: session.templateMeta,
				activeNote: session.activeNote,
				blockIndex: i,
				resolvedConfig: session.resolvedConfig,
				configDir: plugin.app.vault.configDir,
				rhizomeFolder: plugin.settings.rhizomeFolder,
				hostPinned: block.fromPath !== null,
				...(plugin.iconAdapter !== undefined ? { iconPort: plugin.iconAdapter } : {}),
				inputPort,
				inputState,
				contentPort,
			},
		});

		if (res.cancelled === true) {
			return { ok: false, cancelled: true, insertedMarkdown: '', errorGroups: [] };
		}

		renderedBlocks.push({
			markdown: res.markdown,
			cursorSelections: res.cursorSelections,
		});
		if (!res.ok) {
			errorGroups.push({
				blockIndex: i,
				blockCount: session.blocks.length,
				fenceStartLine: block.fenceStartLine,
				bodyStartLine: block.bodyStartLine,
				source: block.source,
				diagnostics: res.diagnostics,
			});
		}
	}

	const joined = joinRenderedBlocksWithCursors(renderedBlocks);
	replaceEditorSelectionWithCursors(editor, joined.markdown, joined.cursorSelections);

	if (errorGroups.length > 0) {
		plugin.loggerAdapter?.log(
			'warn',
			`Inserted template with inline error callouts from ${markSensitive(templateFile.path)}`,
			{
				source: 'template.run',
				trigger: 'atCursor',
				count: renderedBlocks.length,
				errorBlocks: errorGroups.length,
			},
		);
		return { ok: false, insertedMarkdown: joined.markdown, errorGroups };
	}

	plugin.loggerAdapter?.log(
		'debug',
		`Inserted ${renderedBlocks.length} block(s) from template ${markSensitive(templateFile.path)}`,
		{ source: 'template.run', trigger: 'atCursor', count: renderedBlocks.length },
	);
	return { ok: true, insertedMarkdown: joined.markdown, errorGroups: [] };
}

/**
 * Executes `"atCursor"` mode on `templateFile` under `InteractiveRenderBudget` with shared
 * `@input` state across blocks, aborting silently with zero editor writes on `Escape`.
 */
export function executeInsertFromTemplate(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile | null,
	templateFile: TFile,
): Promise<InsertFromTemplateResult> {
	if (__DEV__) {
		return (async () => {
			const dc = startDevTrackedCycle(plugin.app, 'template.insertAtCursor');
			try {
				return await executeInsertFromTemplateImpl(
					plugin,
					editor,
					hostFile,
					templateFile,
					dc,
				);
			} finally {
				dc.finish();
			}
		})();
	}
	return executeInsertFromTemplateImpl(plugin, editor, hostFile, templateFile, null);
}

export {
	openCreateNoteFromTemplatePicker,
	openInsertFromTemplatePicker,
	runNewNoteFromTemplateCommand,
} from './template-picker-runner';
