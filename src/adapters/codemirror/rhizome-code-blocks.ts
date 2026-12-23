import type { Text } from '@codemirror/state';
import {
	createFenceScanState,
	type FenceInfoError,
	findYamlFrontmatterEndLine,
	type RhizomeCodeBlockFlavor,
	stepFenceScanLine,
} from '@core/templates/template-blocks';
import type { TemplateTargetTabMode } from '@core/templates';

/**
 * Location, flavor, tab mode, and content slice of a fenced `rhizome` or `rhizome-sample` codeblock in a CodeMirror document.
 */
export interface FencedRhizomeBlock {
	readonly flavor: RhizomeCodeBlockFlavor;
	readonly tabMode: TemplateTargetTabMode;
	readonly fromPath: string | null;
	readonly fenceInfoError: FenceInfoError | null;
	readonly fenceStartLine: number;
	readonly bodyStartLine: number;
	readonly bodyFrom: number;
	readonly bodyTo: number;
	readonly closed: boolean;
	readonly source: string;
}

/**
 * Finds fenced `rhizome` and `rhizome-sample` codeblocks within `doc` that intersect `[windowFrom, windowTo]`.
 */
export function findRhizomeCodeBlocks(
	doc: Text,
	windowFrom: number = 0,
	windowTo: number = doc.length,
	configDir?: string | null,
): FencedRhizomeBlock[] {
	const blocks: FencedRhizomeBlock[] = [];
	const totalLines = doc.lines;
	if (totalLines === 0) {
		return blocks;
	}

	const yamlEndLineZeroBased = findYamlFrontmatterEndLine(
		(idx) => doc.line(idx + 1).text,
		totalLines,
	);
	const startLineNo = yamlEndLineZeroBased + 2;
	const state = createFenceScanState();
	const parseOpts = configDir !== undefined ? { configDir } : undefined;

	for (let lineNo = startLineNo; lineNo <= totalLines; lineNo++) {
		const line = doc.line(lineNo);
		if (!state.inFence && line.from > windowTo) {
			break;
		}
		const closed = stepFenceScanLine(
			state,
			line.text,
			lineNo,
			line.from,
			Math.min(doc.length, line.to + 1),
			parseOpts,
		);
		if (closed !== null) {
			const effectiveStart = closed.fenceInfoError
				? Math.min(closed.fenceInfoError.from, closed.bodyFrom)
				: closed.bodyFrom;
			if (closed.bodyTo >= windowFrom && effectiveStart <= windowTo) {
				blocks.push({
					flavor: closed.flavor,
					tabMode: closed.tabMode,
					fromPath: closed.fromPath,
					fenceInfoError: closed.fenceInfoError,
					fenceStartLine: closed.fenceStartLine,
					bodyStartLine: closed.bodyStartLine,
					bodyFrom: closed.bodyFrom,
					bodyTo: closed.bodyTo,
					closed: true,
					source: doc.sliceString(closed.bodyFrom, closed.bodyTo),
				});
			}
		}
	}

	if (state.inFence && state.isRhizomeFence && state.flavor !== null) {
		const bodyFrom = state.bodyFrom;
		const bodyTo = doc.length;
		const effectiveStart = state.fenceInfoError
			? Math.min(state.fenceInfoError.from, bodyFrom)
			: bodyFrom;
		if (bodyTo >= windowFrom && effectiveStart <= windowTo) {
			blocks.push({
				flavor: state.flavor,
				tabMode: state.tabMode,
				fromPath: state.fromPath,
				fenceInfoError: state.fenceInfoError,
				fenceStartLine: state.fenceStartLine,
				bodyStartLine: state.bodyStartLine,
				bodyFrom,
				bodyTo,
				closed: false,
				source: doc.sliceString(bodyFrom, bodyTo),
			});
		}
	}

	return blocks;
}
