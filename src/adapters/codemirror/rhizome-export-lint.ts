import type { Diagnostic } from '@codemirror/lint';
import type { Text } from '@codemirror/state';
import { type ScannedExportPathDecl, scanRhizomeCodeblockExportsAndImports } from '@core/scanner';
import { isStrictExportPathPrefix } from '@core/search';
import {
	type CodeBlockDiagnosticSpan,
	hasDoNotIndexFrontmatterText,
	isContainedInVaultFolder,
	resolveTemplateFolders,
	type TemplateFolderConfig,
} from '@core/templates';
import { type ExportGraph, formatNoteWikilink } from '../export-graph';
import type { FencedRhizomeBlock } from './rhizome-code-blocks';
import { renderRhizomeLintTooltipDom } from './rhizome-inline-property-lint';

const MAX_FRONTMATTER_SLICE_CHARS = 32_768;

function isTemplateOrInternalFolderPath(
	hostPath: string,
	folderConfig?: TemplateFolderConfig,
): boolean {
	const f = resolveTemplateFolders(folderConfig);
	return (
		isContainedInVaultFolder(f.templatesFolder, hostPath, f.configDir, f.logsFolder) ||
		isContainedInVaultFolder(f.partialsFolder, hostPath, f.configDir, f.logsFolder) ||
		isContainedInVaultFolder(f.layoutsFolder, hostPath, f.configDir, f.logsFolder) ||
		isContainedInVaultFolder(f.logsFolder, hostPath, f.configDir, f.logsFolder)
	);
}

function docHasDoNotIndexFrontmatter(doc: Text): boolean {
	if (doc.lines < 3 || doc.line(1).text.trimEnd() !== '---') return false;
	const sliceLen = Math.min(doc.length, MAX_FRONTMATTER_SLICE_CHARS);
	return hasDoNotIndexFrontmatterText(doc.sliceString(0, sliceLen));
}

interface LiveScannedBlock {
	readonly blockOrdinal: number;
	readonly exports: readonly ScannedExportPathDecl[];
}

function findClashForDecl(
	decl: ScannedExportPathDecl,
	myOrdinal: number,
	liveBlocks: readonly LiveScannedBlock[],
	hostPath: string | null,
	exportGraph: ExportGraph,
): { readonly issue: string; readonly hint: string } | null {
	const defaultHint = 'Rename one export path so each export has a single owner.';
	const prefixHint =
		'Rename one export path so a scalar export never collides with a namespace prefix.';
	const selfLabel = hostPath ? formatNoteWikilink(hostPath) : 'this note';

	// 1. Live intra-note clashes across sibling `rhizome` blocks in the open document
	for (const otherBlock of liveBlocks) {
		if (otherBlock.blockOrdinal === myOrdinal) continue;
		for (const otherDecl of otherBlock.exports) {
			if (otherDecl.canonicalPath === decl.canonicalPath) {
				return {
					issue: `Export '${decl.canonicalPath}' clashes with ${selfLabel} (line ${String(otherDecl.line)}). Rename one export path so each export has a single owner.`,
					hint: defaultHint,
				};
			}
			if (isStrictExportPathPrefix(decl.segments, otherDecl.segments)) {
				return {
					issue: `Export '${decl.canonicalPath}' clashes with '${otherDecl.canonicalPath}' in ${selfLabel} (line ${String(otherDecl.line)}). Rename one export path so each export has a single owner.`,
					hint: prefixHint,
				};
			}
			if (isStrictExportPathPrefix(otherDecl.segments, decl.segments)) {
				return {
					issue: `Export '${decl.canonicalPath}' clashes with scalar export '${otherDecl.canonicalPath}' in ${selfLabel} (line ${String(otherDecl.line)}). Rename one export path so each export has a single owner.`,
					hint: prefixHint,
				};
			}
		}
	}

	// 2. Cross-note exact clashes (`owner.notePath !== hostPath`)
	for (const owner of exportGraph.getOwnersForPath(decl.canonicalPath)) {
		if (owner.notePath !== hostPath) {
			return {
				issue: `Export '${decl.canonicalPath}' clashes with ${formatNoteWikilink(owner.notePath)} (line ${String(owner.line)}). Rename one export path so each export has a single owner.`,
				hint: defaultHint,
			};
		}
	}

	// 3. Cross-note scalar/namespace prefix clashes across ALL owners in other notes
	for (const bucket of exportGraph.getAllOwnersByPath().values()) {
		for (const owner of bucket) {
			if (owner.notePath === hostPath) continue;
			if (isStrictExportPathPrefix(decl.segments, owner.segments)) {
				return {
					issue: `Export '${decl.canonicalPath}' clashes with '${owner.canonicalPath}' in ${formatNoteWikilink(owner.notePath)} (line ${String(owner.line)}). Rename one export path so each export has a single owner.`,
					hint: prefixHint,
				};
			}
			if (isStrictExportPathPrefix(owner.segments, decl.segments)) {
				return {
					issue: `Export '${decl.canonicalPath}' clashes with scalar export '${owner.canonicalPath}' in ${formatNoteWikilink(owner.notePath)} (line ${String(owner.line)}). Rename one export path so each export has a single owner.`,
					hint: prefixHint,
				};
			}
		}
	}

	return null;
}

/**
 * Produces live `@codemirror/lint` warning diagnostics for cross-note / cross-codeblock export
 * clashes and `ExportGraph` cycles on `rhizome` blocks in `doc` (suppressing cross-note clashes
 * when editing index-ignored notes such as `TemplateDirectory`, `excludedFolders`, or `RhizomeDoNotIndex: true`).
 */
export function collectLiveExportGraphLintDiagnostics(
	doc: Text,
	blocks: readonly FencedRhizomeBlock[],
	hostPath: string | null,
	exportGraph: ExportGraph | undefined,
	options?: {
		readonly folderConfig?: TemplateFolderConfig | undefined;
		readonly isIgnoredHost?: boolean | undefined;
	},
): Diagnostic[] {
	if (!exportGraph || options?.isIgnoredHost === true) return [];
	if (!blocks.some((b) => b.flavor === 'rhizome' && /\bexport\b/.test(b.source))) {
		return [];
	}
	if (hostPath && isTemplateOrInternalFolderPath(hostPath, options?.folderConfig)) return [];
	if (docHasDoNotIndexFrontmatter(doc)) return [];

	const liveBlocks: LiveScannedBlock[] = [];
	let rhizomeOrdinal = 0;
	for (const block of blocks) {
		if (block.flavor !== 'rhizome') continue;
		const myOrdinal = rhizomeOrdinal++;
		if (!/\bexport\b/.test(block.source)) continue;
		const bodyStartLine = doc.lineAt(block.bodyFrom).number;
		const scanned = scanRhizomeCodeblockExportsAndImports(block.source, bodyStartLine);
		if (scanned.exports.length > 0) {
			liveBlocks.push({ blockOrdinal: myOrdinal, exports: scanned.exports });
		}
	}
	if (liveBlocks.length === 0) return [];

	const cycleIssues = hostPath
		? exportGraph.getIssuesForNote(hostPath).filter((iss) => iss.kind === 'cycle')
		: [];
	const out: Diagnostic[] = [];

	for (const liveBlock of liveBlocks) {
		for (const decl of liveBlock.exports) {
			const clash = findClashForDecl(
				decl,
				liveBlock.blockOrdinal,
				liveBlocks,
				hostPath,
				exportGraph,
			);
			const cycle =
				clash === null
					? cycleIssues.find((iss) => iss.canonicalPath === decl.canonicalPath)
					: undefined;
			const resolved = clash ?? (cycle ? { issue: cycle.issue, hint: cycle.hint } : null);
			if (!resolved || decl.line < 1 || decl.line > doc.lines) continue;

			const lineObj = doc.line(decl.line);
			const from = lineObj.from + (lineObj.text.length - lineObj.text.trimStart().length);
			const to = Math.max(from + 1, lineObj.to);
			const synthDiag: CodeBlockDiagnosticSpan = {
				startOffset: from,
				endOffset: to,
				code: 'EXPORT_CONFLICT_WARNING',
				severity: 'warning',
				issue: resolved.issue,
				hint: resolved.hint,
				span: {
					startOffset: from,
					endOffset: to,
					startLine: decl.line,
					startColumn: 1,
				},
			};
			out.push({
				from,
				to,
				severity: 'warning',
				source: 'rhizome',
				message: resolved.issue,
				renderMessage: () => renderRhizomeLintTooltipDom(synthDiag),
			});
		}
	}

	return out;
}
