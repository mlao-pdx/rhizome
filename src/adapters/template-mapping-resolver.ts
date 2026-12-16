import { type App, normalizePath, TFile } from 'obsidian';
import {
	classifyUnresolvedLinkTemplateBlocks,
	extractTemplateDisplayPath,
	extractTopLevelRhizomeBlocks,
	hasDoNotIndexFrontmatterText,
	isParsedBlockCreateBlock,
	isPathInTemplatesFolder,
	parseRhizomeTemplatePass1Async,
	resolveTemplateFolders,
	type TemplateFolderConfig,
	type UnresolvedLinkTemplateEligibility,
} from '@core/templates';
import { isDoNotIndexOrQueryFile } from './template-target-resolver';
import { inspectVaultTargetPath } from './vault-target-tree';

/**
 * Lists `.md` `TFile`s inside `<rhizomeFolder>/templates` by walking only the `templates`
 * `TFolder` subtree (`O(|templates|)`), falling back to `vault.getMarkdownFiles()` only when
 * lightweight test mocks omit a `TFolder` tree.
 */
export function collectMarkdownFilesInTemplatesFolder(
	app: App,
	folderConfig: TemplateFolderConfig,
): readonly TFile[] {
	const resolved = resolveTemplateFolders(folderConfig);
	const directFolder =
		typeof app.vault.getFolderByPath === 'function'
			? app.vault.getFolderByPath(resolved.templatesFolder)
			: null;
	let folderNode: { children?: unknown[] } | null =
		directFolder && Array.isArray(directFolder.children) ? directFolder : null;

	if (!folderNode) {
		const inspected = inspectVaultTargetPath(app, resolved.templatesFolder);
		if (inspected?.kind === 'folder') {
			const candidate =
				(typeof app.vault.getFolderByPath === 'function'
					? app.vault.getFolderByPath(inspected.canonicalPath)
					: null) ?? app.vault.getAbstractFileByPath(inspected.canonicalPath);
			if (candidate && Array.isArray((candidate as { children?: unknown }).children)) {
				folderNode = candidate as unknown as { children: unknown[] };
			}
		} else if (inspected === null) {
			const rootChildren = (app.vault.getRoot?.() as { children?: unknown } | undefined)
				?.children;
			if (Array.isArray(rootChildren) && rootChildren.length > 0) {
				return [];
			}
		}
	}

	if (folderNode && Array.isArray(folderNode.children)) {
		const out: TFile[] = [];
		const stack: unknown[] = [...folderNode.children];
		while (stack.length > 0) {
			const cur = stack.pop();
			if (!cur || typeof cur !== 'object') continue;
			if (cur instanceof TFile) {
				if (
					!(cur as { deleted?: boolean }).deleted &&
					cur.path.toLowerCase().endsWith('.md') &&
					isPathInTemplatesFolder(cur.path, folderConfig)
				) {
					out.push(cur);
				}
			} else if (Array.isArray((cur as { children?: unknown }).children)) {
				stack.push(...((cur as { children: unknown[] }).children ?? []));
			}
		}
		return out;
	}

	const rawFiles = app.vault.getMarkdownFiles();
	if (!Array.isArray(rawFiles)) return [];
	return rawFiles.filter(
		(file) =>
			Boolean(file) &&
			typeof file.path === 'string' &&
			!(file as { deleted?: boolean }).deleted &&
			file.path.toLowerCase().endsWith('.md') &&
			isPathInTemplatesFolder(file.path, folderConfig),
	);
}

export type MappedTemplateLookupResult =
	| {
			readonly ok: true;
			readonly file: TFile;
			readonly displayPath: string;
	  }
	| {
			readonly ok: false;
			readonly reason: 'missing' | 'excluded' | 'no_blocks';
			readonly message: string;
	  };

/**
 * Resolves a normalized relative `templateId` (without `.md`) under `<rhizomeFolder>/templates`
 * (exact match first, then case-insensitive within `templatesFolder`) and verifies that it is
 * not excluded via `◊Rhizome.001` and contains `>= 1` top-level fenced `rhizome[-sample]` block.
 */
export async function resolveExecutableMappedTemplateFile(
	app: App,
	templateId: string,
	folderConfig: TemplateFolderConfig,
): Promise<MappedTemplateLookupResult> {
	const resolved = resolveTemplateFolders(folderConfig);
	const expectedPath = normalizePath(`${resolved.templatesFolder}/${templateId}.md`);
	const inspected = inspectVaultTargetPath(app, expectedPath);
	if (inspected === null || inspected.kind !== 'file') {
		return {
			ok: false,
			reason: 'missing',
			message: `Template "${templateId}" was not found in "${resolved.templatesFolder}".`,
		};
	}

	const foundFile =
		app.vault.getFileByPath(inspected.canonicalPath) ??
		(() => {
			const abs = app.vault.getAbstractFileByPath(inspected.canonicalPath);
			return abs instanceof TFile ? abs : null;
		})();

	if (
		!foundFile ||
		(foundFile as { deleted?: boolean }).deleted ||
		!foundFile.path.toLowerCase().endsWith('.md') ||
		!isPathInTemplatesFolder(foundFile.path, folderConfig)
	) {
		return {
			ok: false,
			reason: 'missing',
			message: `Template "${templateId}" was not found in "${resolved.templatesFolder}".`,
		};
	}

	let text: string;
	try {
		text = await app.vault.cachedRead(foundFile);
	} catch {
		return {
			ok: false,
			reason: 'missing',
			message: `Template "${templateId}" could not be read from "${resolved.templatesFolder}".`,
		};
	}

	if (isDoNotIndexOrQueryFile(app, foundFile) || hasDoNotIndexFrontmatterText(text)) {
		return {
			ok: false,
			reason: 'excluded',
			message: `Template "${templateId}" is marked do-not-index and cannot be used.`,
		};
	}

	if (extractTopLevelRhizomeBlocks(text).length === 0) {
		return {
			ok: false,
			reason: 'no_blocks',
			message: `Template "${templateId}" does not contain a fenced rhizome codeblock.`,
		};
	}

	const displayPath = extractTemplateDisplayPath(foundFile.path, resolved.templatesFolder);

	return { ok: true, file: foundFile, displayPath };
}

/**
 * Evaluates whether `templateFile` meets the single-note block-composition rules of
 * `NewNoteFromUnresolvedLink` (`0` `CreateBlocks` + `>= 1` `InsertBlock` or `1` `CreateBlock` + `0` `InsertBlocks`).
 */
export async function evaluateTemplateSingleNoteEligibility(
	app: App,
	templateFile: TFile,
	folderConfig: TemplateFolderConfig,
	readTemplateFile: (vaultRelativePath: string) => Promise<string | null>,
): Promise<UnresolvedLinkTemplateEligibility> {
	let text: string;
	try {
		text = await app.vault.cachedRead(templateFile);
	} catch {
		return classifyUnresolvedLinkTemplateBlocks([]);
	}
	const blocks = extractTopLevelRhizomeBlocks(text, { configDir: folderConfig.configDir });
	const flags: boolean[] = [];
	for (const block of blocks) {
		const parsed = await parseRhizomeTemplatePass1Async(
			block.source,
			folderConfig,
			readTemplateFile,
			block.fromPath !== null ? { fromPath: block.fromPath } : undefined,
		);
		flags.push(isParsedBlockCreateBlock(parsed, block.source));
	}
	return classifyUnresolvedLinkTemplateBlocks(flags);
}
