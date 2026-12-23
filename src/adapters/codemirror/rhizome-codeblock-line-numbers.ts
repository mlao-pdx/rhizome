import type { Range, Text } from '@codemirror/state';
import { Decoration } from '@codemirror/view';
import type { CodeBlockDiagnosticSpan, TemplateFolderConfig } from '@core/templates';
import type { ExportGraph } from '../export-graph';
import { type FencedRhizomeBlock, findRhizomeCodeBlocks } from './rhizome-code-blocks';
import { collectLiveExportGraphLintDiagnostics } from './rhizome-export-lint';

type CodeBlockLineNumberSeverity = 'error' | 'warning' | null;

/**
 * Options for resolving live export-graph clash/cycle warning tints on codeblock line numbers.
 */
export interface CodeBlockLineNumberHostOptions {
	readonly hostPath?: string | null | undefined;
	readonly folderConfig?: TemplateFolderConfig | undefined;
	readonly exportGraph?: ExportGraph | undefined;
	readonly isIgnoredHost?: boolean | undefined;
}

interface CachedExportWarningLines {
	readonly hostPath: string | null;
	readonly rhizomeFolder: string;
	readonly configDir: string;
	readonly isIgnoredHost: boolean;
	readonly exportGraph: ExportGraph;
	readonly graphRevision: number;
	readonly warningLines: ReadonlySet<number>;
}

const exportWarningLinesCache = new WeakMap<Text, CachedExportWarningLines>();

function normalizeHostPath(rawPath: string | null | undefined): string | null {
	return typeof rawPath === 'string' && rawPath.trim().length > 0 ? rawPath.trim() : null;
}

function getCachedExportWarningLines(
	doc: Text,
	hostOptions?: CodeBlockLineNumberHostOptions,
): ReadonlySet<number> | null {
	const exportGraph = hostOptions?.exportGraph;
	if (!exportGraph || hostOptions?.isIgnoredHost === true) {
		return null;
	}
	const hostPath = normalizeHostPath(hostOptions?.hostPath);
	const rhizomeFolder = hostOptions?.folderConfig?.rhizomeFolder ?? '';
	const configDir = hostOptions?.folderConfig?.configDir ?? '';
	const graphRevision = exportGraph.graphRevision;

	const cached = exportWarningLinesCache.get(doc);
	if (
		cached !== undefined &&
		cached.hostPath === hostPath &&
		cached.rhizomeFolder === rhizomeFolder &&
		cached.configDir === configDir &&
		cached.isIgnoredHost === false &&
		cached.exportGraph === exportGraph &&
		cached.graphRevision === graphRevision
	) {
		return cached.warningLines;
	}

	const fullBlocks = findRhizomeCodeBlocks(
		doc,
		0,
		doc.length,
		configDir.length > 0 ? configDir : undefined,
	);
	const warnings = collectLiveExportGraphLintDiagnostics(doc, fullBlocks, hostPath, exportGraph, {
		folderConfig: hostOptions?.folderConfig,
		isIgnoredHost: false,
	});
	const warningLines = new Set<number>();
	for (const warn of warnings) {
		warningLines.add(doc.lineAt(Math.max(0, Math.min(doc.length, warn.from))).number);
	}
	exportWarningLinesCache.set(doc, {
		hostPath,
		rhizomeFolder,
		configDir,
		isIgnoredHost: false,
		exportGraph,
		graphRevision,
		warningLines,
	});
	return warningLines;
}

function mergeLineSeverity(
	current: CodeBlockLineNumberSeverity,
	incoming: 'error' | 'warning' | 'hint',
): 'error' | 'warning' {
	if (current === 'error' || incoming === 'error') {
		return 'error';
	}
	return 'warning';
}

function recordSpanSeverity(
	severitiesByDocLine: Map<number, 'error' | 'warning'>,
	doc: Text,
	fromOffset: number,
	toOffset: number,
	firstBodyDocLine: number,
	lastBodyDocLine: number,
	severity: 'error' | 'warning' | 'hint',
): void {
	const clampedFrom = Math.max(0, Math.min(doc.length, fromOffset));
	const clampedTo = Math.max(clampedFrom, Math.min(doc.length, toOffset));
	const startLine = Math.max(firstBodyDocLine, doc.lineAt(clampedFrom).number);
	const effectiveEndOffset = clampedTo > clampedFrom ? clampedTo - 1 : clampedFrom;
	const endLine = Math.min(lastBodyDocLine, doc.lineAt(effectiveEndOffset).number);

	for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
		const prev = severitiesByDocLine.get(lineNo) ?? null;
		severitiesByDocLine.set(lineNo, mergeLineSeverity(prev, severity));
	}
}

function buildLineDecorationClass(
	severity: CodeBlockLineNumberSeverity,
	isWideBlock: boolean,
): string {
	let cls = 'cm-rhizome-codeblock-line';
	if (isWideBlock) {
		cls += ' cm-rhizome-codeblock-line-wide';
	}
	if (severity === 'error') {
		cls += ' cm-rhizome-codeblock-line-error';
	} else if (severity === 'warning') {
		cls += ' cm-rhizome-codeblock-line-warning';
	}
	return cls;
}

/**
 * Appends `Decoration.line` items numbering each visible body line of `blocks` (`1..N` relative to
 * the opening `rhizome` / `rhizome-sample` fence) and tinting lines that carry `error`, `warning`,
 * or `hint` diagnostics.
 */
export function appendCodeBlockLineNumberDecorations(
	doc: Text,
	blocks: readonly FencedRhizomeBlock[],
	diagnosticsByBlock: ReadonlyArray<readonly CodeBlockDiagnosticSpan[]>,
	visibleRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>,
	outRanges: Array<Range<Decoration>>,
	hostOptions?: CodeBlockLineNumberHostOptions,
): void {
	if (blocks.length === 0 || doc.lines === 0) {
		return;
	}

	const severitiesByDocLine = new Map<number, 'error' | 'warning'>();
	const exportWarningLines = getCachedExportWarningLines(doc, hostOptions);
	if (exportWarningLines !== null) {
		for (const lineNo of exportWarningLines) {
			severitiesByDocLine.set(lineNo, 'warning');
		}
	}

	const effectiveVisible =
		visibleRanges.length > 0 ? visibleRanges : [{ from: 0, to: doc.length }];

	for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
		const block = blocks[bIdx]!;
		const firstBodyDocLine = block.bodyStartLine;
		const lastBodyDocLine = block.closed ? doc.lineAt(block.bodyTo).number - 1 : doc.lines;
		if (firstBodyDocLine > doc.lines || lastBodyDocLine < firstBodyDocLine) {
			continue;
		}

		const blockDiags = diagnosticsByBlock[bIdx] ?? [];
		for (const diag of blockDiags) {
			const from = block.bodyFrom + diag.startOffset;
			const to = Math.min(doc.length, Math.max(from + 1, block.bodyFrom + diag.endOffset));
			if (to > from) {
				recordSpanSeverity(
					severitiesByDocLine,
					doc,
					from,
					to,
					firstBodyDocLine,
					lastBodyDocLine,
					diag.severity,
				);
			}
		}

		const totalBodyLines = lastBodyDocLine - firstBodyDocLine + 1;
		const isWideBlock = totalBodyLines >= 100;
		let nextLineToEmit = firstBodyDocLine;

		for (const vr of effectiveVisible) {
			const visStartLine = Math.max(
				nextLineToEmit,
				doc.lineAt(Math.max(0, Math.min(doc.length, vr.from))).number,
			);
			const visEndLine = Math.min(
				lastBodyDocLine,
				doc.lineAt(Math.max(0, Math.min(doc.length, vr.to))).number,
			);
			if (visEndLine < visStartLine) {
				continue;
			}
			for (let lineNo = visStartLine; lineNo <= visEndLine; lineNo++) {
				const line = doc.line(lineNo);
				const relativeLineNo = lineNo - firstBodyDocLine + 1;
				const severity = severitiesByDocLine.get(lineNo) ?? null;
				outRanges.push(
					Decoration.line({
						class: buildLineDecorationClass(severity, isWideBlock),
						attributes: {
							'data-rhizome-line': String(relativeLineNo),
						},
					}).range(line.from),
				);
			}
			nextLineToEmit = visEndLine + 1;
			if (nextLineToEmit > lastBodyDocLine) {
				break;
			}
		}
	}
}
