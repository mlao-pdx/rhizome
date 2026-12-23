import type { Range } from '@codemirror/state';
import { Decoration, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view';
import {
	analyzeInlineRhizomeSpan,
	type CodeBlockDiagnosticSpan,
	type CodeBlockTokenKind,
	type TemplateFolderConfig,
} from '@core/templates';
import type { ExportGraph } from '../export-graph';
import { type RhizomeAnalysisCache, resolveEditorHostFile } from './rhizome-analysis-cache';
import { findRhizomeCodeBlocks } from './rhizome-code-blocks';
import { appendCodeBlockLineNumberDecorations } from './rhizome-codeblock-line-numbers';
import { getInlineLivePreviewDecorations } from './rhizome-inline-live-preview';
import { findRhizomeInlineSpans } from './rhizome-inline-spans';

const TOKEN_DECORATIONS: Readonly<Record<CodeBlockTokenKind, Decoration>> = {
	'liquid-delimiter': Decoration.mark({ class: 'cm-rhizome-tok-liquid-delimiter' }),
	'liquid-keyword': Decoration.mark({ class: 'cm-rhizome-tok-liquid-keyword' }),
	'liquid-filter': Decoration.mark({ class: 'cm-rhizome-tok-liquid-filter' }),
	'liquid-variable': Decoration.mark({ class: 'cm-rhizome-tok-liquid-variable' }),
	'liquid-string': Decoration.mark({ class: 'cm-rhizome-tok-liquid-string' }),
	'liquid-number': Decoration.mark({ class: 'cm-rhizome-tok-liquid-number' }),
	comment: Decoration.mark({ class: 'cm-rhizome-tok-comment' }),
	'query-scope': Decoration.mark({ class: 'cm-rhizome-tok-query-scope' }),
	'query-property': Decoration.mark({ class: 'cm-rhizome-tok-query-property' }),
	'query-keyword': Decoration.mark({ class: 'cm-rhizome-tok-query-keyword' }),
	'query-operator': Decoration.mark({ class: 'cm-rhizome-tok-query-operator' }),
	'query-date': Decoration.mark({ class: 'cm-rhizome-tok-query-date' }),
	'query-regex': Decoration.mark({ class: 'cm-rhizome-tok-query-regex' }),
	'query-string': Decoration.mark({ class: 'cm-rhizome-tok-query-string' }),
	'query-tag': Decoration.mark({ class: 'cm-rhizome-tok-query-tag' }),
	'query-wikilink': Decoration.mark({ class: 'cm-rhizome-tok-query-wikilink' }),
	'query-identifier': Decoration.mark({ class: 'cm-rhizome-tok-query-identifier' }),
	'query-paren': Decoration.mark({ class: 'cm-rhizome-tok-query-paren' }),
};

interface ComputeEditorHighlightOptions {
	readonly analysisCache: RhizomeAnalysisCache;
	readonly defaultConfigDir?: string | null | undefined;
	readonly getTemplateFolderConfig?: (() => TemplateFolderConfig) | undefined;
	readonly exportGraph?: ExportGraph | undefined;
	readonly isIgnoredHostFile?: ((path: string) => boolean) | undefined;
}

/**
 * Computes syntax-highlight `Decoration.mark` spans across visible `rhizome` / `rhizome-sample`
 * codeblocks and un-collapsed `◊ ...` inline expressions, alongside 1-based line-number
 * `Decoration.line` items inside visible Rhizome codeblocks.
 */
export function computeRhizomeHighlightDecorations(
	view: EditorView,
	options: ComputeEditorHighlightOptions,
): DecorationSet {
	const visible = view.visibleRanges;
	const winFrom = visible.length > 0 ? visible[0]!.from : 0;
	const winTo = visible.length > 0 ? visible[visible.length - 1]!.to : view.state.doc.length;
	const folderConfig = options.getTemplateFolderConfig?.() ?? {
		...(typeof options.defaultConfigDir === 'string'
			? { configDir: options.defaultConfigDir }
			: {}),
	};
	const blocks = findRhizomeCodeBlocks(
		view.state.doc,
		winFrom,
		winTo,
		folderConfig.configDir ?? options.defaultConfigDir,
	);
	const inlineSpans = findRhizomeInlineSpans(view.state.doc, winFrom, winTo);
	if (blocks.length === 0 && inlineSpans.length === 0) {
		return Decoration.none;
	}

	const ranges: Array<Range<Decoration>> = [];
	const diagnosticsByBlock: Array<readonly CodeBlockDiagnosticSpan[]> = [];

	for (const block of blocks) {
		const analysis = options.analysisCache.getCachedAnalysis(
			block.source,
			view,
			block.fromPath,
		);
		diagnosticsByBlock.push(analysis.diagnostics);

		for (const tok of analysis.tokens) {
			const from = block.bodyFrom + tok.startOffset;
			const to = block.bodyFrom + tok.endOffset;
			if (to > from && to <= view.state.doc.length) {
				ranges.push(TOKEN_DECORATIONS[tok.kind].range(from, to));
			}
		}
	}

	if (blocks.length > 0) {
		const hostFile = resolveEditorHostFile(view);
		appendCodeBlockLineNumberDecorations(
			view.state.doc,
			blocks,
			diagnosticsByBlock,
			visible,
			ranges,
			{
				hostPath: hostFile?.path ?? null,
				folderConfig,
				exportGraph: options.exportGraph,
				isIgnoredHost: hostFile
					? (options.isIgnoredHostFile?.(hostFile.path) ?? false)
					: false,
			},
		);
	}

	if (inlineSpans.length > 0) {
		const replacedDecos = getInlineLivePreviewDecorations(view.state);
		for (const span of inlineSpans) {
			let isReplaced = false;
			replacedDecos.between(span.spanFrom, span.spanTo, (from, to) => {
				if (from <= span.spanFrom && to >= span.spanTo) {
					isReplaced = true;
					return false;
				}
				return undefined;
			});
			if (isReplaced) {
				continue;
			}
			const inlineAnalysis = analyzeInlineRhizomeSpan(span.rawInterior, {
				unescapeTablePipes: span.unescapeTablePipes,
			});
			for (const tok of inlineAnalysis.tokens) {
				const from = span.interiorFrom + tok.startOffset;
				const to = span.interiorFrom + tok.endOffset;
				if (to > from && to <= view.state.doc.length) {
					ranges.push(TOKEN_DECORATIONS[tok.kind].range(from, to));
				}
			}
		}
	}

	return ranges.length === 0 ? Decoration.none : Decoration.set(ranges, true);
}

/**
 * Returns `true` when `update` changed inline Live Preview replacement decorations.
 */
export function didInlineLivePreviewDecorationsChange(update: ViewUpdate): boolean {
	return (
		getInlineLivePreviewDecorations(update.startState) !==
		getInlineLivePreviewDecorations(update.state)
	);
}
