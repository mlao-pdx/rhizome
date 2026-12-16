import type { Editor, EditorPosition, TFile } from 'obsidian';
import { scanUnifiedMarkdown } from '@core/scanner';
import {
	EMPTY_FROZEN_ARRAY,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';
import {
	buildStagedNormalizedDocument,
	checkFilterOutputSize,
	detectMarkdownHeadings,
	extractLiquidErrorDiagnostic,
	type HostHeadingCacheLike,
	INTERACTIVE_RENDER_BUDGET,
	type ParsedRhizomeTemplate,
	type TemplateDiagnostic,
	type TopLevelRhizomeBlock,
} from '@core/templates';
import type RhizomePlugin from '../main';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import { markSensitive } from './logger-format';
import { buildLineStarts, getCmEditorView } from './template-cursor-selections';
import { type LoadedDiskTargetNote, loadExistingDiskTargetNote } from './template-target-resolver';

export interface CapturedEditorSelection {
	readonly anchor: number;
	readonly head: number;
	readonly from: number;
	readonly to: number;
	readonly text: string;
	readonly startLineZeroBased: number;
}

function lineIndexAtOffset(lineStarts: readonly number[], offset: number): number {
	let lo = 0;
	let hi = lineStarts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (lineStarts[mid]! <= offset) lo = mid;
		else hi = mid - 1;
	}
	return lo;
}

/** Captures all selection ranges from `editor` sorted in ascending document order. */
export function captureEditorSelections(
	editor: Editor | null | undefined,
): readonly CapturedEditorSelection[] {
	if (!editor) return EMPTY_FROZEN_ARRAY;
	const cm = getCmEditorView(editor);
	if (cm !== null) {
		const doc = cm.state.doc;
		const docText = typeof doc.sliceString === 'function' ? null : doc.toString();
		const lineStarts =
			typeof doc.lineAt === 'function' ? null : buildLineStarts(docText ?? doc.toString());
		const rawRanges = cm.state.selection.ranges ?? [
			{
				anchor: cm.state.selection.main.from,
				head: cm.state.selection.main.to,
				from: cm.state.selection.main.from,
				to: cm.state.selection.main.to,
			},
		];
		const clamp = (n: number): number => Math.max(0, Math.min(doc.length, Math.trunc(n)));
		const mapped: CapturedEditorSelection[] = rawRanges.map((r) => {
			const anchor = clamp(r.anchor);
			const head = clamp(r.head);
			const from = Math.min(anchor, head);
			const to = Math.max(anchor, head);
			const text =
				typeof doc.sliceString === 'function'
					? doc.sliceString(from, to)
					: (docText ?? '').slice(from, to);
			const startLineZeroBased =
				typeof doc.lineAt === 'function'
					? Math.max(0, doc.lineAt(from).number - 1)
					: lineIndexAtOffset(lineStarts!, from);
			return { anchor, head, from, to, text, startLineZeroBased };
		});
		mapped.sort((a, b) => a.from - b.from || a.to - b.to);
		return mapped.length > 0
			? Object.freeze(mapped)
			: Object.freeze([
					{ anchor: 0, head: 0, from: 0, to: 0, text: '', startLineZeroBased: 0 },
				]);
	}

	const docText = typeof editor.getValue === 'function' ? editor.getValue() : null;
	const lineStarts = docText !== null ? buildLineStarts(docText) : null;
	const posToOff = (pos: EditorPosition): number => {
		if (typeof editor.posToOffset === 'function') return editor.posToOffset(pos);
		if (lineStarts !== null && docText !== null) {
			const idx = Math.max(0, Math.min(lineStarts.length - 1, pos.line));
			return Math.max(0, Math.min(docText.length, lineStarts[idx]! + Math.max(0, pos.ch)));
		}
		return 0;
	};

	if (typeof editor.listSelections === 'function') {
		const rawList = editor.listSelections();
		if (Array.isArray(rawList) && rawList.length > 0) {
			const mapped: CapturedEditorSelection[] = rawList.map((sel) => {
				const headPos = sel.head ?? sel.anchor;
				const anchor = posToOff(sel.anchor);
				const head = posToOff(headPos);
				const from = Math.min(anchor, head);
				const to = Math.max(anchor, head);
				const startPos = anchor <= head ? sel.anchor : headPos;
				const text =
					docText !== null
						? docText.slice(from, to)
						: rawList.length === 1 && typeof editor.getSelection === 'function'
							? editor.getSelection()
							: '';
				return {
					anchor,
					head,
					from,
					to,
					text,
					startLineZeroBased: Math.max(0, startPos.line),
				};
			});
			mapped.sort((a, b) => a.from - b.from || a.to - b.to);
			return Object.freeze(mapped);
		}
	}

	const fromPos =
		typeof editor.getCursor === 'function'
			? (editor.getCursor('from') ?? { line: 0, ch: 0 })
			: { line: 0, ch: 0 };
	const toPos =
		typeof editor.getCursor === 'function' ? (editor.getCursor('to') ?? fromPos) : fromPos;
	const fromOff = posToOff(fromPos);
	const toOff = posToOff(toPos);
	const from = Math.min(fromOff, toOff);
	let to = Math.max(fromOff, toOff);
	const selText =
		typeof editor.getSelection === 'function'
			? editor.getSelection()
			: docText !== null
				? docText.slice(from, to)
				: '';
	if (docText === null && selText.length > 0 && to === from) {
		to = from + selText.length;
	}
	return Object.freeze([
		{
			anchor: from,
			head: to,
			from,
			to,
			text: selText,
			startLineZeroBased: Math.max(0, Math.min(fromPos.line, toPos.line)),
		},
	]);
}

export function readEditorDocumentText(editor: Editor | null | undefined): string | null {
	if (!editor) return null;
	const cm = getCmEditorView(editor);
	if (cm !== null) return cm.state.doc.toString();
	return typeof editor.getValue === 'function' ? editor.getValue() : null;
}

export function buildHostHeadingList(
	plugin: RhizomePlugin,
	editor: Editor,
	hostFile: TFile,
	liveTextOverride?: string | null,
): readonly HostHeadingCacheLike[] {
	const liveText =
		liveTextOverride !== undefined ? liveTextOverride : readEditorDocumentText(editor);
	if (liveText !== null) {
		const detected = detectMarkdownHeadings(liveText, scanUnifiedMarkdown(liveText));
		return detected.map((h) => ({
			level: h.level,
			position: { start: { line: h.endLineIndex } },
		}));
	}
	return plugin.app.metadataCache.getFileCache(hostFile)?.headings ?? EMPTY_FROZEN_ARRAY;
}

/**
 * Loads `ActiveNote` from disk and, when `liveEditorText` differs from on-disk text, re-normalizes
 * inline properties, tags, links, tasks, and headings from the live editor buffer while preserving
 * frontmatter, `file.order`, and `backlinks`.
 */
export async function resolveLiveHostTargetNote(
	plugin: RhizomePlugin,
	resolvedConfig: ResolvedEngineConfig,
	hostFile: TFile,
	liveEditorText: string | null,
	referenceTimeMs: number,
	resolveLinkPath: ResolveLinkPathFn,
): Promise<LoadedDiskTargetNote | null> {
	const diskLoaded = await loadExistingDiskTargetNote(plugin, resolvedConfig, hostFile.path);
	if (!diskLoaded || liveEditorText === null || liveEditorText === diskLoaded.text) {
		return diskLoaded;
	}
	const cacheFm = plugin.app.metadataCache.getFileCache(hostFile)?.frontmatter;
	const fmRecord: Record<string, unknown> = {};
	if (cacheFm && typeof cacheFm === 'object') {
		for (const [k, v] of Object.entries(cacheFm)) {
			if (k !== 'position') fmRecord[k] = v;
		}
	}
	const liveDoc = buildStagedNormalizedDocument({
		targetPath: hostFile.path,
		markdown: liveEditorText,
		frontmatter: fmRecord,
		referenceTimeMs,
		resolvedConfig,
		existingDoc: diskLoaded.doc,
		resolveLinkPath,
	});
	return { file: hostFile, text: liveEditorText, doc: liveDoc };
}

export interface ParsedInsertTemplateBlock {
	readonly blockIndex: number;
	readonly block: TopLevelRhizomeBlock;
	readonly parsed: ParsedRhizomeTemplate;
	readonly isCreateBlock: boolean;
}

export function makeInsertBlockErrorGroup(
	blockIndex: number,
	blockCount: number,
	block: TopLevelRhizomeBlock,
	diagnostics: readonly TemplateDiagnostic[],
	fileLineOffsets?: ReadonlyMap<string, number>,
): readonly TemplateBlockErrorGroup[] {
	return Object.freeze([
		{
			blockIndex,
			blockCount,
			fenceStartLine: block.fenceStartLine,
			bodyStartLine: block.bodyStartLine,
			source: block.source,
			diagnostics,
			fileLineOffsets,
		},
	]);
}

export function verifyCumulativeInsertBudget(
	totalChars: number,
	entry: ParsedInsertTemplateBlock,
	blockCount: number,
): readonly TemplateBlockErrorGroup[] | null {
	try {
		checkFilterOutputSize(totalChars, INTERACTIVE_RENDER_BUDGET.maxOutputChars);
		return null;
	} catch (err: unknown) {
		const diag = extractLiquidErrorDiagnostic(
			entry.block.source,
			err,
			'TEMPLATE_RENDER_ERROR',
			'Reduce the combined output size across template blocks and selections.',
			entry.parsed.env.fileSources,
			null,
			INTERACTIVE_RENDER_BUDGET,
		);
		return makeInsertBlockErrorGroup(
			entry.blockIndex,
			blockCount,
			entry.block,
			Object.freeze([diag]),
			entry.parsed.env.fileLineOffsets,
		);
	}
}

/** Reads `navigator.clipboard.readText()` once lazily, falling back to `""` on error. */
export async function readSystemClipboardText(plugin: RhizomePlugin): Promise<string> {
	try {
		const clip =
			typeof navigator !== 'undefined' && navigator.clipboard
				? (navigator.clipboard as { readText?: () => Promise<string> })
				: null;
		if (!clip || typeof clip.readText !== 'function') return '';
		const text = await clip.readText();
		return typeof text === 'string' ? text : '';
	} catch (err: unknown) {
		plugin.loggerAdapter?.log(
			'warn',
			'Could not read system clipboard for @clipboard; falling back to empty string',
			{
				source: 'template.run',
				error: markSensitive(err instanceof Error ? err.message : String(err)),
			},
		);
		return '';
	}
}
