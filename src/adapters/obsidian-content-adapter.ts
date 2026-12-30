import { type App, normalizePath, type TFile } from 'obsidian';
import { XxHash64Accumulator } from '@core/hash/xxhash64';
import { EMPTY_PROSE_HIERARCHY_STATS } from '@core/scanner';
import {
	hasRhizomeDoNotIndexFlag,
	initEngineConfig,
	type ResolvedEngineConfig,
} from '@core/search';
import {
	isPathInLogsFolder,
	projectVaultQueryMatch,
	type TemplateFolderConfig,
} from '@core/templates';
import type { ContentPort, ResolvedVaultLinkTarget } from '@ports/content-port';
import type RhizomePlugin from '../main';
import { lookupVaultMarkdownFile } from './codeblock-lifecycle';
import { resolveDefaultTimeZone, resolveHostDocument } from './vault-query-runner';

function hasUnsafePathSegments(rawPath: string, configDir: string | null | undefined): boolean {
	if (typeof rawPath !== 'string') return true;
	const trimmed = rawPath.trim();
	if (
		trimmed.length === 0 ||
		trimmed.startsWith('/') ||
		trimmed.startsWith('\\') ||
		trimmed.includes('\0')
	) {
		return true;
	}
	const rawSegs = trimmed.replace(/\\/g, '/').split('/');
	for (const seg of rawSegs) {
		if (seg === '.' || seg === '..') {
			return true;
		}
	}
	if (typeof configDir === 'string' && configDir.trim().length > 0) {
		const cleanCfg = normalizePath(configDir.trim()).toLowerCase();
		const normalizedLower = normalizePath(trimmed).toLowerCase();
		if (normalizedLower === cleanCfg || normalizedLower.startsWith(`${cleanCfg}/`)) {
			return true;
		}
	}
	return false;
}

function isDoNotIndexFile(app: App, file: TFile): boolean {
	const cache = app.metadataCache.getFileCache(file);
	return hasRhizomeDoNotIndexFlag(cache?.frontmatter);
}

function getPluginFolderConfig(plugin: RhizomePlugin): TemplateFolderConfig {
	if (typeof plugin.getTemplateFolderConfig === 'function') {
		return plugin.getTemplateFolderConfig();
	}
	return {
		rhizomeFolder: plugin.settings?.rhizomeFolder,
		configDir: plugin.app.vault.configDir,
	};
}

function lookupAnyVaultFile(app: App, normalizedPath: string): TFile | null {
	const direct = app.vault.getFileByPath(normalizedPath);
	if (direct) {
		return direct;
	}
	const candidate = app.vault.getAbstractFileByPath(normalizedPath) as
		(TFile & { readonly extension?: unknown; readonly stat?: unknown }) | null;
	if (candidate && typeof candidate.extension === 'string' && candidate.stat) {
		return candidate;
	}
	return app.vault.getMarkdownFiles().find((f) => f.path === normalizedPath) ?? null;
}

/**
 * Computes a deterministic 64-bit xxHash hex digest across the live `(exists, mtime, size)`
 * vault state of `paths` so `ActiveQueryRoster` and `CodeBlockRenderCache` invalidate when
 * any note read or transcluded by `| content` is created, edited, or deleted.
 */
export function computeContentReadPathsHash(
	app: App,
	paths: readonly string[] | undefined,
	folderConfig?: TemplateFolderConfig,
): string | undefined {
	if (!paths || paths.length === 0) {
		return undefined;
	}
	const sorted = [...new Set(paths)].sort();
	const acc = new XxHash64Accumulator();
	acc.updateTag(0x50, sorted.length);
	const configDir = app.vault.configDir;
	for (const rawPath of sorted) {
		acc.updateString(rawPath);
		if (
			hasUnsafePathSegments(rawPath, configDir) ||
			isPathInLogsFolder(rawPath, folderConfig)
		) {
			acc.updateU32(0);
			continue;
		}
		const normalized = normalizePath(rawPath);
		if (isPathInLogsFolder(normalized, folderConfig)) {
			acc.updateU32(0);
			continue;
		}
		const file = lookupAnyVaultFile(app, normalized);
		if (
			!file ||
			(file as { deleted?: boolean }).deleted ||
			file.extension.toLowerCase() !== 'md' ||
			isPathInLogsFolder(file.path, folderConfig) ||
			isDoNotIndexFile(app, file)
		) {
			acc.updateU32(0);
			continue;
		}
		acc.updateU32(1);
		acc.updateNumber(Math.trunc(file.stat.mtime));
		acc.updateNumber(Math.trunc(file.stat.size));
	}
	return acc.digest().hex;
}

/**
 * Creates a per-render Obsidian {@link ContentPort} enforcing vault path boundaries,
 * `<rhizomeFolder>/logs/**` and `RhizomeDoNotIndex: true` exclusion, shortest-path wikilink
 * resolution, and per-source `VaultQueryMatch` resolution for embedded inline `◊` expressions.
 */
export function createObsidianContentPort(
	plugin: RhizomePlugin,
	resolvedConfig?: ResolvedEngineConfig,
	timeZoneOverride?: string,
): ContentPort {
	const app = plugin.app;
	const configDir = app.vault.configDir;
	let fallbackConfig: ResolvedEngineConfig | null = resolvedConfig ?? null;

	const getEngineConfig = (): ResolvedEngineConfig => {
		if (fallbackConfig !== null) return fallbackConfig;
		const tz = timeZoneOverride ?? resolveDefaultTimeZone();
		if (plugin.propertyTypeStore) {
			return plugin.propertyTypeStore.getEngineConfig(tz);
		}
		const res = initEngineConfig({ timeZone: tz, propertyTypes: {} });
		if (res.ok) {
			fallbackConfig = res.config;
			return res.config;
		}
		const utc = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!utc.ok) {
			throw new Error('Failed to initialize fallback UTC engine config.');
		}
		fallbackConfig = utc.config;
		return utc.config;
	};

	return {
		async readNoteContent(vaultPath: string): Promise<string | null> {
			const folderConfig = getPluginFolderConfig(plugin);
			if (
				hasUnsafePathSegments(vaultPath, configDir) ||
				isPathInLogsFolder(vaultPath, folderConfig)
			) {
				return null;
			}
			if (
				fallbackConfig === null &&
				plugin.propertyTypeStore &&
				!plugin.propertyTypeStore.isHydrated
			) {
				await plugin.propertyTypeStore.ensureFresh();
			}
			const normalized = normalizePath(vaultPath);
			if (
				!normalized.toLowerCase().endsWith('.md') ||
				isPathInLogsFolder(normalized, folderConfig)
			) {
				return null;
			}
			const matchedFile = lookupVaultMarkdownFile(plugin, normalized);
			if (
				!matchedFile ||
				(matchedFile as { deleted?: boolean }).deleted ||
				isPathInLogsFolder(matchedFile.path, folderConfig)
			) {
				return null;
			}
			if (isDoNotIndexFile(app, matchedFile)) {
				return null;
			}
			try {
				if (typeof app.vault.cachedRead === 'function') {
					return await app.vault.cachedRead(matchedFile);
				}
				return await app.vault.read(matchedFile);
			} catch {
				return null;
			}
		},

		resolveMarkdownLink(
			rawLinkpath: string,
			fromSourcePath: string,
		): ResolvedVaultLinkTarget | null {
			const trimmed = rawLinkpath.trim();
			const folderConfig = getPluginFolderConfig(plugin);
			if (
				hasUnsafePathSegments(trimmed, configDir) ||
				isPathInLogsFolder(trimmed, folderConfig)
			) {
				return null;
			}
			const dest = app.metadataCache.getFirstLinkpathDest?.(trimmed, fromSourcePath) ?? null;
			if (dest && !(dest as { deleted?: boolean }).deleted) {
				if (
					hasUnsafePathSegments(dest.path, configDir) ||
					isPathInLogsFolder(dest.path, folderConfig)
				) {
					return null;
				}
				if (dest.extension.toLowerCase() !== 'md') {
					return Object.freeze({ path: dest.path, isNonMarkdownAsset: true });
				}
				if (isDoNotIndexFile(app, dest)) {
					return null;
				}
				return Object.freeze({ path: dest.path });
			}
			const normalized = normalizePath(trimmed);
			if (isPathInLogsFolder(normalized, folderConfig)) {
				return null;
			}
			const direct = lookupAnyVaultFile(app, normalized);
			if (direct && !(direct as { deleted?: boolean }).deleted) {
				if (
					hasUnsafePathSegments(direct.path, configDir) ||
					isPathInLogsFolder(direct.path, folderConfig)
				) {
					return null;
				}
				if (direct.extension.toLowerCase() !== 'md') {
					return Object.freeze({ path: direct.path, isNonMarkdownAsset: true });
				}
				return isDoNotIndexFile(app, direct) ? null : Object.freeze({ path: direct.path });
			}
			if (!normalized.toLowerCase().endsWith('.md')) {
				const withMd = lookupVaultMarkdownFile(plugin, `${normalized}.md`);
				if (
					withMd &&
					!(withMd as { deleted?: boolean }).deleted &&
					!hasUnsafePathSegments(withMd.path, configDir) &&
					!isPathInLogsFolder(withMd.path, folderConfig) &&
					!isDoNotIndexFile(app, withMd)
				) {
					return Object.freeze({ path: withMd.path });
				}
			}
			return null;
		},

		resolveNoteHostMatch(vaultPath: string): object | null {
			const folderConfig = getPluginFolderConfig(plugin);
			if (
				hasUnsafePathSegments(vaultPath, configDir) ||
				isPathInLogsFolder(vaultPath, folderConfig)
			) {
				return null;
			}
			const normalized = normalizePath(vaultPath);
			if (
				!normalized.toLowerCase().endsWith('.md') ||
				isPathInLogsFolder(normalized, folderConfig)
			) {
				return null;
			}
			if (plugin.backlinkIndex && !plugin.backlinkIndex.isBuilt) {
				plugin.backlinkIndex.reconcile();
			}
			const doc = resolveHostDocument(
				app,
				normalized,
				getEngineConfig(),
				undefined,
				plugin.loggerAdapter,
				plugin.backlinkIndex?.snapshot(),
				(f) => isDoNotIndexFile(app, f),
				plugin.documentCache,
			);
			if (!doc) {
				return null;
			}
			const rank = plugin.treeOrderIndex?.getRank(doc.file.path) ?? null;
			const prose =
				plugin.bodyScanCache?.getProseStats(doc.file.path) ?? EMPTY_PROSE_HIERARCHY_STATS;
			const mentions = plugin.mentionIndex?.getMentionsForTarget(doc);
			return projectVaultQueryMatch(doc, doc.backlinks, rank, prose, mentions);
		},
	};
}
