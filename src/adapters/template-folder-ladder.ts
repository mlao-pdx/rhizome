import { type App, normalizePath, TFile } from 'obsidian';
import { extractProseHierarchy, scanNoteBody } from '@core/scanner';
import {
	normalizeObsidianMetadata,
	registerMatchDocument,
	type ResolvedEngineConfig,
	type ResolveLinkPathFn,
} from '@core/search';
import {
	isPathInRhizomeFolder,
	normalizeFallbackFolderPath,
	NULL_MATCH_PROTO,
	type TemplateFolderConfig,
	type TemplateFolderLadder,
	type TemplateMetadataObject,
} from '@core/templates';
import type { NewNoteDefaultFolderRung } from '../settings';
import { type BacklinkSnapshot, copyWithBacklinks } from './backlink-index';
import { toVaultQueryMatch } from './vault-query-runner';

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const WINDOWS_DRIVE_RE = /^[a-zA-Z]:[\\/]/;
const ILLEGAL_FOLDER_CHAR_RE = /[:*?"<>|]/;

interface NotebookNavigatorPluginCandidate {
	readonly selectedFolder?: unknown;
	readonly api?: {
		readonly selectedFolder?: unknown;
		readonly getSelectedFolder?: () => unknown;
		readonly selection?: {
			readonly selectedFolder?: unknown;
			readonly getSelectedFolder?: () => unknown;
		};
		readonly navigation?: {
			readonly selectedFolder?: unknown;
			readonly getSelectedFolder?: () => unknown;
		};
	};
}

interface AppWithNotebookNavigator {
	readonly plugins?: {
		readonly enabledPlugins?: ReadonlySet<string>;
		readonly plugins?: Readonly<Record<string, NotebookNavigatorPluginCandidate | undefined>>;
	};
}

function hasControlChars(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

function extractFolderPathCandidate(raw: unknown): string | null {
	if (typeof raw === 'string') return raw;
	if (raw && typeof raw === 'object' && 'path' in raw) {
		const p = (raw as { path?: unknown }).path;
		if (typeof p === 'string') return p;
	}
	return null;
}

/**
 * Normalizes a candidate folder path to a clean vault-relative folder string (`""` for vault root,
 * no leading/trailing `/`) or returns `null` when the candidate is invalid or points inside
 * `rhizomeFolder` (including `/templates`, `/partials`, `/layouts`, `/logs`), `configDir`, or dot-directories.
 */
export function sanitizeLadderFolderCandidate(
	rawCandidate: unknown,
	folderConfig: TemplateFolderConfig,
): string | null {
	const extracted = extractFolderPathCandidate(rawCandidate);
	if (extracted === null || hasControlChars(extracted)) return null;
	const trimmed = extracted.replace(/[\u00A0\u202F]/g, ' ').trim();
	if (trimmed === '' || trimmed === '/') return '';
	if (
		trimmed === '.' ||
		trimmed === '..' ||
		URL_SCHEME_RE.test(trimmed) ||
		WINDOWS_DRIVE_RE.test(trimmed) ||
		ILLEGAL_FOLDER_CHAR_RE.test(trimmed)
	) {
		return null;
	}
	const normalized = normalizePath(trimmed.replace(/\\/g, '/')).replace(/^\/+|\/+$/g, '');
	if (normalized === '' || normalized === '.') return null;
	for (const seg of normalized.split('/')) {
		const cleanSeg = seg.trim();
		if (
			cleanSeg.length === 0 ||
			cleanSeg === '.' ||
			cleanSeg === '..' ||
			cleanSeg.startsWith('.') ||
			cleanSeg.endsWith('.')
		) {
			return null;
		}
	}
	const lower = normalized.toLowerCase();
	const normConfigDir =
		typeof folderConfig.configDir === 'string'
			? folderConfig.configDir
					.trim()
					.replace(/\\/g, '/')
					.replace(/^\/+|\/+$/g, '')
					.toLowerCase()
			: '';
	if (
		normConfigDir.length > 0 &&
		(lower === normConfigDir || lower.startsWith(`${normConfigDir}/`))
	) {
		return null;
	}
	return isPathInRhizomeFolder(normalized, folderConfig) ? null : normalized;
}

function probeNotebookNavigatorFolder(app: App, folderConfig: TemplateFolderConfig): string | null {
	try {
		const pluginsHolder = (app as unknown as AppWithNotebookNavigator).plugins;
		if (
			pluginsHolder?.enabledPlugins instanceof Set &&
			!pluginsHolder.enabledPlugins.has('notebook-navigator')
		) {
			return null;
		}
		const plugin = pluginsHolder?.plugins?.['notebook-navigator'];
		if (!plugin) {
			return null;
		}
		const candidates: Array<() => unknown> = [
			() => plugin.api?.selection?.getSelectedFolder?.(),
			() => plugin.api?.navigation?.getSelectedFolder?.(),
			() => plugin.api?.getSelectedFolder?.(),
			() => plugin.api?.selection?.selectedFolder,
			() => plugin.api?.navigation?.selectedFolder,
			() => plugin.api?.selectedFolder,
			() => plugin.selectedFolder,
		];
		for (const readCandidate of candidates) {
			let raw: unknown;
			try {
				raw = readCandidate();
			} catch {
				continue;
			}
			if (raw !== undefined && raw !== null) {
				const sanitized = sanitizeLadderFolderCandidate(raw, folderConfig);
				if (sanitized !== null) {
					return sanitized;
				}
			}
		}
	} catch {
		// Defensive plugin boundary: fall back down the ladder if Notebook Navigator changes shape.
	}
	return null;
}

function resolveActiveNoteParentFolder(
	app: App,
	folderConfig: TemplateFolderConfig,
	activeFileOverride?: Pick<TFile, 'path' | 'parent'> | null,
): string | null {
	const workspaceWithActive = app.workspace as {
		getActiveFile?: () => TFile | null;
	};
	const activeFile =
		activeFileOverride !== undefined
			? activeFileOverride
			: typeof workspaceWithActive?.getActiveFile === 'function'
				? workspaceWithActive.getActiveFile()
				: null;
	if (!activeFile || typeof activeFile.path !== 'string' || activeFile.path.length === 0) {
		return null;
	}
	if (isPathInRhizomeFolder(activeFile.path, folderConfig)) {
		return null;
	}
	const rawParent =
		activeFile.parent?.path && activeFile.parent.path !== '/'
			? activeFile.parent.path
			: activeFile.path.includes('/')
				? activeFile.path.slice(0, activeFile.path.lastIndexOf('/'))
				: '';
	return sanitizeLadderFolderCandidate(rawParent, folderConfig);
}

function probeObsidianFilesSettingFolder(
	app: App,
	folderConfig: TemplateFolderConfig,
	rawActiveNoteFolder: string | null,
): string | null {
	const vaultWithConfig = app.vault as {
		getConfig?: (key: string) => unknown;
	};
	if (typeof vaultWithConfig.getConfig !== 'function') {
		return null;
	}
	try {
		const locationMode = vaultWithConfig.getConfig('newFileLocation');
		if (locationMode === 'current') {
			return rawActiveNoteFolder;
		}
		if (locationMode === 'folder') {
			const configuredPath = vaultWithConfig.getConfig('newFileFolderPath');
			const sanitized = sanitizeLadderFolderCandidate(configuredPath, folderConfig);
			return sanitized !== null && sanitized.length > 0 ? sanitized : null;
		}
	} catch {
		// Fall back down the ladder if getConfig throws.
	}
	return null;
}

/**
 * Resolves all five `template.folders.*` rungs via graceful degradation:
 * `notebookNavigator -> obsidianFiles -> activeNote -> fallback` (`""` = vault root),
 * skipping any folder inside `rhizomeFolder`, `configDir`, or dot-folders.
 */
export function resolveTemplateFolderLadder(
	app: App,
	folderConfig: TemplateFolderConfig,
	startingRung: NewNoteDefaultFolderRung = 'notebookNavigator',
	activeFileOverride?: Pick<TFile, 'path' | 'parent'> | null,
	fallbackFolder: string = '',
): TemplateFolderLadder {
	const rawActiveNote = resolveActiveNoteParentFolder(app, folderConfig, activeFileOverride);
	const rawObsidianFiles = probeObsidianFilesSettingFolder(app, folderConfig, rawActiveNote);
	const rawNotebookNavigator = probeNotebookNavigatorFolder(app, folderConfig);

	const normalizedFallback = normalizeFallbackFolderPath(
		fallbackFolder,
		folderConfig.rhizomeFolder,
		folderConfig.configDir,
	);
	const fallback = sanitizeLadderFolderCandidate(normalizedFallback, folderConfig) ?? '';
	const activeNote = rawActiveNote ?? fallback;
	const obsidianFiles = rawObsidianFiles ?? activeNote;
	const notebookNavigator = rawNotebookNavigator ?? obsidianFiles;

	let defaultFolder: string;
	switch (startingRung) {
		case 'notebookNavigator':
			defaultFolder = notebookNavigator;
			break;
		case 'obsidianFiles':
			defaultFolder = obsidianFiles;
			break;
		case 'activeNote':
			defaultFolder = activeNote;
			break;
		case 'fallback':
			defaultFolder = fallback;
			break;
	}

	return Object.freeze({
		notebookNavigator,
		obsidianFiles,
		activeNote,
		fallback,
		default: defaultFolder,
	});
}

/**
 * Ephemerally scans and normalizes a template `TFile` (without inserting it into `BodyScanCache`
 * or `NormalizedDocumentCache`) to construct the frozen `template` context object (`TemplateMetadataObject`).
 */
export async function buildTemplateMetadataSnapshot(
	app: App,
	templateFile: TFile,
	folderConfig: TemplateFolderConfig,
	startingRung: NewNoteDefaultFolderRung,
	resolvedConfig: ResolvedEngineConfig,
	options?: {
		readonly templateText?: string | undefined;
		readonly backlinks?: BacklinkSnapshot | undefined;
		readonly isIgnoredFile?: ((file: TFile) => boolean) | undefined;
		readonly activeFileOverride?: Pick<TFile, 'path' | 'parent'> | null | undefined;
		readonly fallbackFolder?: string | undefined;
	},
): Promise<TemplateMetadataObject> {
	const cache = app.metadataCache.getFileCache(templateFile);
	let text = options?.templateText;
	if (typeof text !== 'string') {
		try {
			text = await app.vault.cachedRead(templateFile);
		} catch {
			text = '';
		}
	}

	const scanned = scanNoteBody(text, cache);
	const resolveLinkPath: ResolveLinkPathFn = (rawTarget, linkSourcePath) =>
		app.metadataCache.getFirstLinkpathDest?.(rawTarget, linkSourcePath)?.path ?? null;

	const baseDoc = normalizeObsidianMetadata(
		templateFile,
		cache,
		resolvedConfig,
		scanned.inlineProperties,
		resolveLinkPath,
		scanned.tasks,
	);

	const docWithBacklinks =
		options?.backlinks !== undefined && options?.isIgnoredFile !== undefined
			? copyWithBacklinks(baseDoc, options.backlinks, templateFile, options.isIgnoredFile)
			: baseDoc;
	const match = toVaultQueryMatch(
		docWithBacklinks,
		undefined,
		null,
		extractProseHierarchy(text, cache),
		[],
	);
	const folders = resolveTemplateFolderLadder(
		app,
		folderConfig,
		startingRung,
		options?.activeFileOverride,
		options?.fallbackFolder ?? '',
	);

	const tplObj = Object.assign(Object.create(NULL_MATCH_PROTO) as Record<string, unknown>, {
		file: match.file,
		aliases: match.aliases,
		tags: match.tags,
		cssclasses: match.cssclasses,
		headings: match.headings,
		links: match.links,
		embeds: match.embeds,
		blocks: match.blocks,
		tasks: match.tasks,
		properties: match.properties,
		backlinks: match.backlinks,
		prose: match.prose,
		mentions: match.mentions,
		folders,
	}) as unknown as TemplateMetadataObject;
	registerMatchDocument(tplObj, docWithBacklinks);
	return Object.freeze(tplObj);
}
