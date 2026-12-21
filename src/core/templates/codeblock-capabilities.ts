/**
 * Pure capability classification and transitive `{% target %}` inspection for `rhizome` and
 * `rhizome-sample` codeblocks inside `<Rhizome folder>/{templates,partials,layouts}`.
 */

import { resolveTemplateFolders } from './folder-paths';
import { readUndelimitedLiquidTagName } from './liquid-raw-scanner';
import {
	extractSinglePartialOrLayoutBlock,
	hasDoNotIndexFrontmatterText,
	type PartialOrLayoutKind,
	resolvePartialOrLayoutKind,
} from './partial-layout-block';
import { extractTopLevelRhizomeBlocks } from './template-blocks';
import { stripLiquidRawAndComments } from './template-source-inspection';
import type { TemplateFolderConfig } from './types';
import { isPathInTemplatesFolder, normalizeTemplateLookupPath } from './vault-liquid-fs';

export type CodeBlockAuthoringFolderKind = 'template' | PartialOrLayoutKind | 'note';

export type CodeBlockCapabilityIconId =
	| 'file-plus-2'
	| 'clipboard-paste'
	| 'link-2'
	| 'scissors-square-dashed-bottom'
	| 'file-stack'
	| 'blocks';

export type CodeBlockCapabilityColor = 'success' | 'warning' | 'error';

export interface CodeBlockCapabilityBadge {
	readonly icon: CodeBlockCapabilityIconId;
	readonly color: CodeBlockCapabilityColor;
	readonly tooltip: string;
}

export interface ResolvedDocumentBlockCapabilityEntry {
	readonly fenceStartLine: number;
	readonly badges: readonly CodeBlockCapabilityBadge[];
}

const TARGET_TAG_OPEN_RE = /\{%-?\s*target(?:\s|-?%\}|$)/;
const RHIZOME_TARGET_STMT_RE = /(?:^|[\r\n;])\s*target(?:\s|$)/;
const EXTERNAL_FILE_LIQUID_TAG_RE =
	/\{%-?\s*(render|layout)\s+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g;
const EXTERNAL_FILE_SCRIPT_STMT_RE =
	/(?:^|[\r\n;])\s*(render|layout)\s+(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g;

function unescapeLiquidStringLiteral(raw: string): string {
	return raw.includes('\\') ? raw.replace(/\\(.)/g, '$1') : raw;
}

function collectRhizomeScriptBodies(cleaned: string): readonly string[] {
	const bodies: string[] = [];
	let cursor = 0;
	while (cursor < cleaned.length) {
		const tagOpen = cleaned.indexOf('{%', cursor);
		if (tagOpen === -1) break;
		const tagClose = cleaned.indexOf('%}', tagOpen + 2);
		const closeBound = tagClose === -1 ? cleaned.length : tagClose;
		const tagName = readUndelimitedLiquidTagName(cleaned, tagOpen + 2, closeBound);
		if (tagName === 'rhizome') {
			const openPrefix = /^\{%-?\s*rhizome/.exec(cleaned.slice(tagOpen, closeBound));
			const scriptStart = openPrefix ? tagOpen + openPrefix[0].length : tagOpen + 2;
			bodies.push(cleaned.slice(scriptStart, closeBound));
		}
		cursor = tagClose === -1 ? cleaned.length : tagClose + 2;
	}
	return bodies;
}

/**
 * Resolves which authoring folder `vaultPath` belongs to (`'template'`, `'partial'`, `'layout'`,
 * or `'note'`).
 */
export function resolveCodeBlockAuthoringFolderKind(
	vaultPath: unknown,
	config?: TemplateFolderConfig,
): CodeBlockAuthoringFolderKind {
	if (typeof vaultPath !== 'string' || vaultPath.length === 0) return 'note';
	if (isPathInTemplatesFolder(vaultPath, config)) return 'template';
	return resolvePartialOrLayoutKind(vaultPath, config) ?? 'note';
}

/**
 * Checks whether `rawSource` directly contains a `{% target %}` tag (or `target` statement inside
 * `{% rhizome %}`) outside `{% raw %}` and Liquid comments, even if surrounding Liquid tags are
 * temporarily unclosed while the user is typing.
 */
export function sourceDirectlyContainsTargetTag(rawSource: string): boolean {
	if (!rawSource.includes('target')) return false;
	const cleaned = stripLiquidRawAndComments(rawSource);
	if (TARGET_TAG_OPEN_RE.test(cleaned)) return true;
	for (const body of collectRhizomeScriptBodies(cleaned)) {
		if (RHIZOME_TARGET_STMT_RE.test(body)) return true;
	}
	return false;
}

/**
 * Extracts static quoted `{% render "..." %}` and `{% layout "..." %}` vault-relative `.md` paths
 * referenced in `rawSource` (including inside `{% rhizome %}` script blocks) outside `{% raw %}`
 * and comments, without matching Markdown prose outside Liquid tags.
 */
export function extractReferencedPartialAndLayoutPaths(
	rawSource: string,
	folderConfig?: TemplateFolderConfig,
): readonly string[] {
	if (!rawSource.includes('render') && !rawSource.includes('layout')) return [];
	const folders = resolveTemplateFolders(folderConfig);
	const cleaned = stripLiquidRawAndComments(rawSource);
	const seen = new Set<string>();
	const paths: string[] = [];
	const addMatches = (re: RegExp, text: string): void => {
		re.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = re.exec(text)) !== null) {
			const kind = match[1];
			const rawName = unescapeLiquidStringLiteral(match[2] ?? match[3] ?? '');
			const dir = kind === 'layout' ? folders.layoutsFolder : folders.partialsFolder;
			const resolved = normalizeTemplateLookupPath(dir, rawName, '.md');
			if (!resolved.startsWith('__rhizome_') && !seen.has(resolved)) {
				seen.add(resolved);
				paths.push(resolved);
			}
		}
	};
	addMatches(EXTERNAL_FILE_LIQUID_TAG_RE, cleaned);
	for (const body of collectRhizomeScriptBodies(cleaned)) {
		addMatches(EXTERNAL_FILE_SCRIPT_STMT_RE, body);
	}
	return paths;
}

/**
 * Checks whether `rawSource` or any transitively referenced `{% render %}` / `{% layout %}` file
 * (resolved synchronously via `readFileSync`) contains `{% target %}` with cycle protection.
 */
export function blockTransitivelyHasTargetTagSync(
	rawSource: string,
	folderConfig?: TemplateFolderConfig,
	readFileSync?: (vaultRelativePath: string) => string | null,
): boolean {
	if (sourceDirectlyContainsTargetTag(rawSource)) return true;
	if (!readFileSync) return false;

	const visited = new Set<string>();
	const queue = [...extractReferencedPartialAndLayoutPaths(rawSource, folderConfig)];
	while (queue.length > 0) {
		const relPath = queue.shift()!;
		if (visited.has(relPath)) continue;
		visited.add(relPath);
		const rawChild = readFileSync(relPath);
		if (typeof rawChild !== 'string' || hasDoNotIndexFrontmatterText(rawChild)) continue;
		const extracted = extractSinglePartialOrLayoutBlock(rawChild, {
			filepath: relPath,
			folderConfig,
		});
		if (!extracted.ok) continue;
		if (sourceDirectlyContainsTargetTag(extracted.block.source)) return true;
		for (const next of extractReferencedPartialAndLayoutPaths(
			extracted.block.source,
			folderConfig,
		)) {
			if (!visited.has(next)) queue.push(next);
		}
	}
	return false;
}

function buildPartialOrLayoutExcessBlockBadges(
	folderKind: PartialOrLayoutKind,
	totalCount: number,
): readonly CodeBlockCapabilityBadge[] {
	if (totalCount <= 1) return Object.freeze([]);
	const lowerNoun = folderKind === 'layout' ? 'layout' : 'partial';
	return Object.freeze([
		Object.freeze({
			icon: 'blocks' as const,
			color: 'error' as const,
			tooltip: `Too many codeblocks (${String(totalCount)} found): ${lowerNoun} notes allow only one Rhizome codeblock per file.`,
		}),
	]);
}

function classifySingleTemplateBlock(params: {
	readonly isCreateBlock: boolean;
	readonly createCount: number;
	readonly insertCount: number;
	readonly insertOrdinal: number;
}): readonly CodeBlockCapabilityBadge[] {
	const { isCreateBlock, createCount, insertCount, insertOrdinal } = params;
	const isMixedCompanion = createCount >= 1 && insertCount >= 1;
	const badges: CodeBlockCapabilityBadge[] = [];

	if (isCreateBlock || createCount === 0) {
		badges.push(
			Object.freeze({
				icon: 'file-plus-2',
				color: 'success',
				tooltip: isCreateBlock
					? 'Runs in Create new note from template: creates or updates this {% target %} note.'
					: insertCount > 1
						? 'Runs in Create new note from template: combines with the other codeblocks into one new note.'
						: 'Runs in Create new note from template: creates a new note.',
			}),
		);
	}

	if (insertCount >= 1) {
		badges.push(
			Object.freeze({
				icon: 'clipboard-paste',
				color: 'success',
				tooltip: isCreateBlock
					? 'Runs in Insert from template: creates or updates this {% target %} note and adds it to @created before inserting at each cursor.'
					: 'Runs in Insert from template: inserts rendered text at each cursor or selection.',
			}),
		);
	}

	if ((createCount === 0 && insertCount >= 1) || (createCount === 1 && insertCount === 0)) {
		badges.push(
			Object.freeze({
				icon: 'link-2',
				color: 'success',
				tooltip: isCreateBlock
					? 'Runs in Create new note from unresolved link: creates the missing note at the link path ({% target %} is ignored so the link resolves).'
					: 'Runs in Create new note from unresolved link: creates the missing note at the link path.',
			}),
		);
	}

	if (isMixedCompanion) {
		badges.push(
			Object.freeze({
				icon: 'scissors-square-dashed-bottom',
				color: 'success',
				tooltip: isCreateBlock
					? 'Companion extract workflow: extracts or updates this {% target %} note while sibling blocks leave text or a link behind at the cursor.'
					: 'Companion extract workflow: leaves text or a link (via @created) behind at the cursor after {% target %} blocks run (skipped by Create new note from template).',
			}),
		);
	}

	if (!isCreateBlock && insertOrdinal >= 1) {
		badges.push(
			Object.freeze({
				icon: 'file-stack',
				color: 'warning',
				tooltip:
					createCount === 0
						? 'Combined block: joins onto the preceding codeblock separated by a blank line instead of creating a separate note.'
						: 'Combined block: joins onto the preceding non-target codeblock separated by a blank line when inserting at each cursor.',
			}),
		);
	}

	return Object.freeze(badges);
}

/**
 * Computes the ordered capability icon pills for every top-level `rhizome` / `rhizome-sample`
 * codeblock in a document given its `folderKind` and per-block `isCreateBlockFlags`.
 */
export function classifyDocumentCodeBlockCapabilities(
	folderKind: CodeBlockAuthoringFolderKind,
	isCreateBlockFlags: readonly boolean[],
): ReadonlyArray<readonly CodeBlockCapabilityBadge[]> {
	const total = isCreateBlockFlags.length;
	if (total === 0 || folderKind === 'note') {
		return Object.freeze(isCreateBlockFlags.map(() => Object.freeze([])));
	}
	if (folderKind === 'partial' || folderKind === 'layout') {
		const shared = buildPartialOrLayoutExcessBlockBadges(folderKind, total);
		return Object.freeze(isCreateBlockFlags.map(() => shared));
	}

	let createCount = 0;
	let insertCount = 0;
	for (const flag of isCreateBlockFlags) {
		if (flag) createCount++;
		else insertCount++;
	}

	let seenInserts = 0;
	const perBlock: Array<readonly CodeBlockCapabilityBadge[]> = [];
	for (const isCreateBlock of isCreateBlockFlags) {
		const insertOrdinal = isCreateBlock ? -1 : seenInserts++;
		perBlock.push(
			classifySingleTemplateBlock({
				isCreateBlock,
				createCount,
				insertCount,
				insertOrdinal,
			}),
		);
	}
	return Object.freeze(perBlock);
}

/**
 * Extracts all top-level Rhizome codeblocks in `docText` and resolves their `{ fenceStartLine, badges }`
 * entries for `folderKind` using optional `readFileSync` for transitive `{% target %}` resolution.
 */
export function resolveDocumentCodeBlockCapabilities(
	folderKind: CodeBlockAuthoringFolderKind,
	docText: string,
	folderConfig?: TemplateFolderConfig,
	readFileSync?: (vaultRelativePath: string) => string | null,
): readonly ResolvedDocumentBlockCapabilityEntry[] {
	if (folderKind === 'note' || docText.length === 0) return Object.freeze([]);
	const blocks = extractTopLevelRhizomeBlocks(docText, {
		configDir: folderConfig?.configDir,
	});
	if (blocks.length === 0) return Object.freeze([]);
	const isCreateFlags =
		folderKind === 'template'
			? blocks.map((b) =>
					blockTransitivelyHasTargetTagSync(b.source, folderConfig, readFileSync),
				)
			: blocks.map(() => false);
	const classified = classifyDocumentCodeBlockCapabilities(folderKind, isCreateFlags);
	return Object.freeze(
		blocks.map((b, idx) =>
			Object.freeze({
				fenceStartLine: b.fenceStartLine,
				badges: classified[idx] ?? Object.freeze([]),
			}),
		),
	);
}
