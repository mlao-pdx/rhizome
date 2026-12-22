import type { SourceSpan } from '@core/search';
import {
	isContainedInVaultFolder,
	type ResolvedTemplateFolders,
	resolveTemplateFolders,
} from './folder-paths';
import {
	extractTopLevelRhizomeBlocks,
	findYamlFrontmatterEndLine,
	type TopLevelRhizomeBlock,
} from './template-blocks';
import type { TemplateDiagnostic, TemplateFolderConfig } from './types';

/** Builds a 0-based line-start offset table for `O(log L)` span lookups across `source`. */
export function buildSourceLineStarts(source: string): readonly number[] {
	const starts = [0];
	for (let i = 0; i < source.length; i++) {
		const ch = source.charCodeAt(i);
		if (ch === 13) {
			if (i + 1 < source.length && source.charCodeAt(i + 1) === 10) i++;
			starts.push(i + 1);
		} else if (ch === 10) {
			starts.push(i + 1);
		}
	}
	return starts;
}

/** Resolves a 1-based `SourceSpan` in `O(log L)` using a prebuilt `lineStarts` table. */
export function offsetRangeFromLineStarts(
	sourceLength: number,
	lineStarts: readonly number[],
	startOffset: number,
	endOffset: number,
): SourceSpan {
	const clampedStart = Math.max(0, Math.min(sourceLength, startOffset));
	const clampedEnd = Math.max(clampedStart, Math.min(sourceLength, endOffset));
	let lo = 0;
	let hi = lineStarts.length - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (lineStarts[mid]! <= clampedStart) lo = mid;
		else hi = mid - 1;
	}
	return Object.freeze({
		startOffset: clampedStart,
		endOffset: clampedEnd,
		startLine: lo + 1,
		startColumn: clampedStart - lineStarts[lo]! + 1,
	});
}

/** Computes a 1-based `SourceSpan` from 0-based `[startOffset, endOffset)` character offsets in `source`. */
export function offsetRangeToSourceSpan(
	source: string,
	startOffset: number,
	endOffset: number,
): SourceSpan {
	const clampedStart = Math.max(0, Math.min(source.length, startOffset));
	const clampedEnd = Math.max(clampedStart, Math.min(source.length, endOffset));
	let line = 1;
	let lastLineStart = 0;
	for (let i = 0; i < clampedStart; i++) {
		const ch = source.charCodeAt(i);
		if (ch === 13) {
			if (i + 1 < clampedStart && source.charCodeAt(i + 1) === 10) i++;
			line++;
			lastLineStart = i + 1;
		} else if (ch === 10) {
			line++;
			lastLineStart = i + 1;
		}
	}
	return Object.freeze({
		startOffset: clampedStart,
		endOffset: clampedEnd,
		startLine: line,
		startColumn: clampedStart - lastLineStart + 1,
	});
}

export function disallowedPartialOrLayoutQueryDiagnostic(
	headerSpan: SourceSpan,
	file: string | null = null,
): TemplateDiagnostic {
	return Object.freeze({
		code: 'TEMPLATE_SYNTAX_ERROR',
		severity: 'error',
		issue: "'{% query %}' is not allowed inside partials or layouts; partials and layouts are presentation-only.",
		hint: "Declare '{% query <name> %}' in the root note or template and pass 'query.<name>' via '{% render %}' / '{% layout %}', or publish shared vault results with '{% export %}' and read '@import.<path>'.",
		span: headerSpan,
		file,
	});
}

export type PartialOrLayoutKind = 'partial' | 'layout';
export type PartialOrLayoutBlockFailureReason =
	'zero-blocks' | 'multiple-blocks' | 'unclosed-fence' | 'fence-info-error';

export type PartialOrLayoutBlockExtractionResult =
	| { readonly ok: true; readonly block: TopLevelRhizomeBlock }
	| {
			readonly ok: false;
			readonly reason: PartialOrLayoutBlockFailureReason;
			readonly diagnostic: TemplateDiagnostic;
	  };

export interface ExtractSinglePartialOrLayoutBlockOptions {
	readonly filepath?: string | null | undefined;
	readonly kind?: PartialOrLayoutKind | null | undefined;
	readonly configDir?: string | null | undefined;
	readonly folderConfig?: TemplateFolderConfig | ResolvedTemplateFolders | undefined;
}

const FRONTMATTER_DO_NOT_INDEX_RE =
	/(?:^|\r?\n)["']?◊Rhizome["']?\s*:\s*(?:\r?\n[ \t]+["']?001["']?\s*:|\{[^\r\n}]*["']?001["']?\s*:)/;

export function hasDoNotIndexFrontmatterText(raw: string): boolean {
	if (!raw.includes('◊Rhizome')) return false;
	const lines = raw.split(/\r\n|\r|\n/);
	const yamlEnd = findYamlFrontmatterEndLine((i) => lines[i] ?? '', lines.length);
	if (yamlEnd < 2) return false;
	return FRONTMATTER_DO_NOT_INDEX_RE.test(lines.slice(1, yamlEnd).join('\n'));
}

export function resolvePartialOrLayoutKind(
	vaultPath: unknown,
	config?: TemplateFolderConfig | ResolvedTemplateFolders,
): PartialOrLayoutKind | null {
	if (typeof vaultPath !== 'string' || vaultPath.length === 0) return null;
	const f =
		config && 'partialsFolder' in config && 'layoutsFolder' in config
			? config
			: resolveTemplateFolders(config);
	if (isContainedInVaultFolder(f.partialsFolder, vaultPath, f.configDir, f.logsFolder)) {
		return 'partial';
	}
	if (isContainedInVaultFolder(f.layoutsFolder, vaultPath, f.configDir, f.logsFolder)) {
		return 'layout';
	}
	return null;
}

export function isPathInPartialsOrLayoutsFolder(
	vaultPath: unknown,
	config?: TemplateFolderConfig | ResolvedTemplateFolders,
): boolean {
	return resolvePartialOrLayoutKind(vaultPath, config) !== null;
}

function buildLineSpan(raw: string, oneBasedLine: number, afterFrontmatter: boolean): SourceSpan {
	const lines: Array<{ text: string; from: number }> = [];
	const re = /\r\n|\r|\n/g;
	let start = 0;
	for (let m = re.exec(raw); m !== null; m = re.exec(raw)) {
		lines.push({ text: raw.slice(start, m.index), from: start });
		start = m.index + m[0].length;
	}
	lines.push({ text: raw.slice(start), from: start });
	let idx = Math.max(0, oneBasedLine - 1);
	if (afterFrontmatter) {
		const yamlEnd = findYamlFrontmatterEndLine((i) => lines[i]?.text ?? '', lines.length);
		const found = lines.findIndex((l, i) => i > yamlEnd && l.text.trim().length > 0);
		idx = found >= 0 ? found : 0;
	}
	const entry = lines[idx] ?? { text: '', from: 0 };
	const endOffset =
		entry.text.length > 0
			? entry.from + entry.text.length
			: Math.min(raw.length, entry.from + 1);
	return Object.freeze({
		startOffset: entry.from,
		endOffset,
		startLine: idx + 1,
		startColumn: 1,
	});
}

export function extractSinglePartialOrLayoutBlock(
	rawContent: string,
	options?: ExtractSinglePartialOrLayoutBlockOptions,
): PartialOrLayoutBlockExtractionResult {
	const file =
		typeof options?.filepath === 'string' && options.filepath.trim().length > 0
			? options.filepath.trim()
			: null;
	const kind =
		options?.kind ??
		(file !== null ? resolvePartialOrLayoutKind(file, options?.folderConfig) : null);
	const noun =
		kind === 'layout' ? 'Layout' : kind === 'partial' ? 'Partial' : 'Partial or layout';
	const lowerNoun = noun.toLowerCase();
	const configDir =
		options?.configDir ??
		(options?.folderConfig && 'configDir' in options.folderConfig
			? options.folderConfig.configDir
			: undefined);
	const blocks = extractTopLevelRhizomeBlocks(rawContent, { configDir });
	const fail = (
		reason: PartialOrLayoutBlockFailureReason,
		issue: string,
		hint: string,
		span: SourceSpan | null,
	): PartialOrLayoutBlockExtractionResult => ({
		ok: false,
		reason,
		diagnostic: Object.freeze({
			code: 'TEMPLATE_SYNTAX_ERROR',
			severity: 'error',
			issue,
			hint,
			span,
			file,
		}),
	});

	if (blocks.length === 0) {
		return fail(
			'zero-blocks',
			`${noun} note must contain one fenced '\`\`\`rhizome' (or '\`\`\`rhizome-sample') codeblock.`,
			`Wrap the ${lowerNoun} template body in a single closed '\`\`\`rhizome' ... '\`\`\`' codeblock.`,
			rawContent.length > 0 ? buildLineSpan(rawContent, 1, true) : null,
		);
	}
	if (blocks.length > 1) {
		return fail(
			'multiple-blocks',
			`${noun} note contains ${blocks.length} Rhizome codeblocks, but only one is allowed per ${lowerNoun} file.`,
			`Keep a single '\`\`\`rhizome' (or '\`\`\`rhizome-sample') codeblock in this note—use '\`\`\`liquid' or '\`\`\`markdown' for documentation examples, or split extra blocks into separate files.`,
			buildLineSpan(rawContent, blocks[1]!.fenceStartLine, false),
		);
	}
	const block = blocks[0]!;
	if (block.bodyTo === rawContent.length) {
		return fail(
			'unclosed-fence',
			`Unclosed '\`\`\`${block.flavor}' codeblock in ${lowerNoun} note.`,
			`Add a matching closing fence ('\`\`\`' or '~~~') on its own line at the end of the codeblock.`,
			buildLineSpan(rawContent, block.fenceStartLine, false),
		);
	}
	if (block.fenceInfoError !== null) {
		const err = block.fenceInfoError;
		return fail(
			'fence-info-error',
			err.issue,
			err.hint,
			offsetRangeToSourceSpan(rawContent, err.from, Math.max(err.from + 1, err.to)),
		);
	}
	return { ok: true, block };
}
