import { type App, normalizePath, type TFile } from 'obsidian';
import {
	type ClassifiedInternalLinkTarget,
	normalizeAndValidateTargetPath,
	type TemplateFolderConfig,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { resolveTemplateFolderLadder } from './template-folder-ladder';
import { inspectVaultTargetPath } from './vault-target-tree';

interface ResolveUnresolvedLinkTargetParams {
	readonly resolvedLinkpath: string;
	readonly isPathQualified: boolean;
	readonly hasInvalidTraversal?: boolean | undefined;
	readonly defaultFolder: string;
	readonly configDir?: string | null | undefined;
	readonly rhizomeFolder?: string | null | undefined;
}

export type UnresolvedLinkObstructionReason =
	'invalid_path' | 'ancestor_file' | 'leaf_folder' | 'leaf_non_markdown';

export type UnresolvedLinkTargetResolution =
	| {
			readonly kind: 'create';
			readonly targetPath: string;
			readonly parentFolder: string;
	  }
	| {
			readonly kind: 'openExistingNote';
			readonly existingPath: string;
	  }
	| {
			readonly kind: 'obstructed';
			readonly reason: UnresolvedLinkObstructionReason;
			readonly message: string;
			readonly obstructingPath?: string | undefined;
	  };

/**
 * Resolves and verifies the `.md` `TargetNote` path for `NewNoteFromUnresolvedLink` (Steps 1–2):
 * - Combines bare link targets with `defaultFolder` (`FolderLadder.default`, including uncreated
 *   `newNoteFallbackFolder`) while keeping path-qualified targets vault-relative.
 * - Validates path legality via `normalizeAndValidateTargetPath`.
 * - Walks ancestor segments top-down via `inspectVaultTargetPath` to canonicalize existing
 *   on-disk `TFolder` prefixes case-insensitively and detect `TFile` ancestor obstructions.
 * - Inspects the leaf target without numeric `" 1"` suffixing, distinguishing `'create'`,
 *   `'openExistingNote'`, and `'obstructed'` (`'leaf_folder'` / `'leaf_non_markdown'`).
 */
export function resolveAndVerifyUnresolvedLinkTarget(
	app: App,
	params: ResolveUnresolvedLinkTargetParams,
): UnresolvedLinkTargetResolution {
	if (params.hasInvalidTraversal === true) {
		return {
			kind: 'obstructed',
			reason: 'invalid_path',
			message: `Cannot create note for "${params.resolvedLinkpath}": link path cannot point outside your vault.`,
		};
	}

	const cleanDefault = params.defaultFolder.trim().replace(/^\/+|\/+$/g, '');
	const rawCandidate = params.isPathQualified
		? params.resolvedLinkpath
		: cleanDefault.length > 0
			? `${cleanDefault}/${params.resolvedLinkpath}`
			: params.resolvedLinkpath;

	const validated = normalizeAndValidateTargetPath(rawCandidate, {
		configDir: params.configDir,
		rhizomeFolder: params.rhizomeFolder,
	});
	if (!validated.ok) {
		return {
			kind: 'obstructed',
			reason: 'invalid_path',
			message: validated.diagnostic.issue,
		};
	}

	const segments = validated.path.split('/');
	const leafFileName = segments[segments.length - 1]!;
	let canonicalParent = '';

	for (let i = 0; i < segments.length - 1; i++) {
		const seg = segments[i]!;
		const probePrefix = normalizePath(i === 0 ? seg : `${canonicalParent}/${seg}`);
		const inspected = inspectVaultTargetPath(app, probePrefix);
		if (inspected !== null) {
			if (inspected.kind === 'file') {
				return {
					kind: 'obstructed',
					reason: 'ancestor_file',
					obstructingPath: inspected.canonicalPath,
					message: `Cannot create "${validated.path}" because "${inspected.canonicalPath}" is already a file in your vault.`,
				};
			}
			canonicalParent = inspected.canonicalPath;
		} else {
			canonicalParent = probePrefix;
		}
	}

	const canonicalTargetPath = normalizePath(
		canonicalParent.length > 0 ? `${canonicalParent}/${leafFileName}` : leafFileName,
	);
	const leafInspected = inspectVaultTargetPath(app, canonicalTargetPath);
	if (leafInspected !== null) {
		if (leafInspected.kind === 'folder') {
			return {
				kind: 'obstructed',
				reason: 'leaf_folder',
				obstructingPath: leafInspected.canonicalPath,
				message: `Cannot create "${canonicalTargetPath}" because a folder already exists at "${leafInspected.canonicalPath}".`,
			};
		}
		if (!leafInspected.canonicalPath.toLowerCase().endsWith('.md')) {
			return {
				kind: 'obstructed',
				reason: 'leaf_non_markdown',
				obstructingPath: leafInspected.canonicalPath,
				message: `Cannot create "${canonicalTargetPath}" because "${leafInspected.canonicalPath}" is already a non-Markdown file.`,
			};
		}
		return {
			kind: 'openExistingNote',
			existingPath: leafInspected.canonicalPath,
		};
	}

	return {
		kind: 'create',
		targetPath: canonicalTargetPath,
		parentFolder: canonicalParent,
	};
}

/**
 * Resolves `FolderLadder.default` for `sourceFile` and runs `resolveAndVerifyUnresolvedLinkTarget`
 * using `plugin`'s active folder and exclusion settings.
 */
export function resolveUnresolvedLinkTargetForFile(
	plugin: RhizomePlugin,
	sourceFile: TFile,
	target: Extract<ClassifiedInternalLinkTarget, { readonly kind: 'note' }>,
): {
	readonly folderConfig: TemplateFolderConfig;
	readonly resolution: UnresolvedLinkTargetResolution;
} {
	const folderConfig: TemplateFolderConfig = {
		rhizomeFolder: plugin.settings.rhizomeFolder,
		configDir: plugin.app.vault.configDir,
	};
	const ladder = resolveTemplateFolderLadder(
		plugin.app,
		folderConfig,
		plugin.settings.newNoteDefaultFolderRung,
		sourceFile,
		plugin.settings.newNoteFallbackFolder,
	);
	const resolution = resolveAndVerifyUnresolvedLinkTarget(plugin.app, {
		resolvedLinkpath: target.resolvedLinkpath,
		isPathQualified: target.isPathQualified,
		hasInvalidTraversal: target.hasInvalidTraversal,
		defaultFolder: ladder.default,
		configDir: plugin.app.vault.configDir,
		rhizomeFolder: plugin.settings.rhizomeFolder,
	});
	return { folderConfig, resolution };
}
