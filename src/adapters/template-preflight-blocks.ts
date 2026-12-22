import { isParsedBlockCreateBlock, parseRhizomeTemplatePass1Async } from '@core/templates';
import type { TemplateBlockErrorGroup } from '../ui/template-error-modal';
import type { ParsedInsertTemplateBlock } from './template-editor-selections';
import type { TemplatePreflightSessionInput } from './template-preflight';
import { buildFenceInfoDiagnostic } from './template-session';

/**
 * Pass-1 parses all top-level `rhizome` blocks in `session`, returning parsed block entries
 * alongside any syntax/fence diagnostics (including `atCursor` eligibility when `requireInsertBlock` is set).
 */
export async function parsePreflightBlockEntries(
	session: TemplatePreflightSessionInput,
	options?: { readonly requireInsertBlock?: boolean | undefined },
): Promise<{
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
			{
				...(block.fromPath !== null ? { fromPath: block.fromPath } : {}),
				sourcePath: session.templateMeta.file.path,
				folderConfig: session.folderConfig,
			},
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
	if (
		options?.requireInsertBlock === true &&
		errorGroups.length === 0 &&
		!parsedEntries.some((e) => !e.isCreateBlock)
	) {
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
