import { type App, type CachedMetadata, normalizePath, type TAbstractFile, TFile } from 'obsidian';
import { hasInternalRhizomeFlag, INTERNAL_RHIZOME_CODES } from '@core/search';
import {
	isPathInExcludedFolders,
	isPathInRhizomeFolder,
	isPathInTemplateFolders,
	type TemplateFolderConfig,
} from '@core/templates';
import type RhizomePlugin from '../main';
import { clearDevPendingMetadataParse, trackDevPromise } from './dev-quiescence';

export function isMarkdownPath(path: unknown): boolean {
	return typeof path === 'string' && path.toLowerCase().endsWith('.md');
}

export function isDoNotIndexFrontmatter(cache: CachedMetadata | null | undefined): boolean {
	return hasInternalRhizomeFlag(cache?.frontmatter, INTERNAL_RHIZOME_CODES.DO_NOT_INDEX_OR_QUERY);
}

export function getAbstractFileCache(
	app: App,
	file: TAbstractFile | null | undefined,
): CachedMetadata | null {
	if (!file) {
		return null;
	}
	if (file instanceof TFile) {
		return app.metadataCache.getFileCache(file);
	}
	if (typeof file.path === 'string' && typeof app.metadataCache.getCache === 'function') {
		return app.metadataCache.getCache(file.path);
	}
	return null;
}

export function lookupMetadataCacheByPath(app: App, path: string): CachedMetadata | null {
	const norm = normalizePath(path);
	const file = app.vault.getAbstractFileByPath(norm);
	if (file) {
		return getAbstractFileCache(app, file);
	}
	return typeof app.metadataCache.getCache === 'function'
		? app.metadataCache.getCache(norm)
		: null;
}

export function checkPathIgnoredForIndexing(
	path: unknown,
	folderCfg: TemplateFolderConfig,
	excludedFolders: readonly string[],
): boolean {
	return (
		isMarkdownPath(path) &&
		(isPathInRhizomeFolder(path, folderCfg) || isPathInExcludedFolders(path, excludedFolders))
	);
}

export function checkIndexExcluded(
	app: App,
	path: string,
	folderCfg: TemplateFolderConfig,
	excludedFolders: readonly string[],
	cacheOverride?: CachedMetadata | null,
): boolean {
	if (typeof path !== 'string' || path.length === 0) {
		return true;
	}
	const rawCfg = typeof app.vault.configDir === 'string' ? app.vault.configDir.trim() : '';
	const cfgLower = rawCfg.length > 0 ? normalizePath(rawCfg).toLowerCase() : '';
	const normLower = normalizePath(path).toLowerCase();
	if (cfgLower.length > 0 && (normLower === cfgLower || normLower.startsWith(`${cfgLower}/`))) {
		return true;
	}
	if (isPathInRhizomeFolder(path, folderCfg) || isPathInExcludedFolders(path, excludedFolders)) {
		return true;
	}
	const cache =
		cacheOverride !== undefined ? cacheOverride : lookupMetadataCacheByPath(app, path);
	return isDoNotIndexFrontmatter(cache);
}

export interface DebouncedTimer {
	schedule(): void;
	flush(): boolean;
	cancel(): void;
}

export function createDebouncedTimer(delayMs: number, run: () => void): DebouncedTimer {
	let timer: number | null = null;
	return {
		schedule(): void {
			if (timer !== null) window.clearTimeout(timer);
			timer = window.setTimeout(() => {
				timer = null;
				run();
			}, delayMs);
		},
		flush(): boolean {
			if (timer === null) return false;
			window.clearTimeout(timer);
			timer = null;
			run();
			return true;
		},
		cancel(): void {
			if (timer !== null) {
				window.clearTimeout(timer);
				timer = null;
			}
		},
	};
}

export interface VaultIndexEventContext {
	readonly plugin: RhizomePlugin;
	readonly isVaultReady: () => boolean;
	readonly isPathIgnoredForIndexing: (path: unknown) => boolean;
	readonly isIndexExcluded: (path: string, cacheOverride?: CachedMetadata | null) => boolean;
	readonly isIgnoredNote: (file: TFile) => boolean;
	readonly scheduleRefresh: () => void;
	readonly scheduleTemplateReset: () => void;
	readonly schedulePropertyTypeCheck: () => void;
}

function isTemplateFolderNote(ctx: VaultIndexEventContext, path: unknown): boolean {
	return (
		isMarkdownPath(path) && isPathInTemplateFolders(path, ctx.plugin.getTemplateFolderConfig())
	);
}

function isLogsFolderPath(ctx: VaultIndexEventContext, path: string): boolean {
	const rawLogs = ctx.plugin.loggerAdapter?.logsFolderPath ?? '';
	const logs = rawLogs.length > 0 ? normalizePath(rawLogs).toLowerCase() : '';
	const norm = normalizePath(path).toLowerCase();
	return logs.length > 0 && (norm === logs || norm.startsWith(`${logs}/`));
}

function isTrackedByIndexOrConsumers(ctx: VaultIndexEventContext, path: string): boolean {
	if (isLogsFolderPath(ctx, path)) return false;
	return (
		ctx.plugin.documentCache.get(path) !== undefined ||
		ctx.plugin.backlinkIndex.hasSource(path) ||
		ctx.plugin.inlineHostResolver.hasActivePath(path) ||
		ctx.plugin.activeQueryRoster.hasExtraHashSubscriber()
	);
}

export function handleVaultMetadataChanged(
	ctx: VaultIndexEventContext,
	file: TFile,
	data: string,
	cache: CachedMetadata | null | undefined,
): void {
	const { plugin } = ctx;
	if (__DEV__ && typeof file?.path === 'string') {
		clearDevPendingMetadataParse(plugin.app, file.path);
	}
	ctx.schedulePropertyTypeCheck();
	if (typeof file?.path === 'string' && file.path.length > 0) {
		plugin.capabilityStore?.ingestChangedFile(file, data);
	}
	if (isTemplateFolderNote(ctx, file?.path)) {
		ctx.scheduleTemplateReset();
	}
	if (typeof file?.path !== 'string' || file.path.length === 0) {
		return;
	}
	if (!isMarkdownPath(file.path)) {
		ctx.scheduleRefresh();
		return;
	}
	const nextCache = cache ?? plugin.app.metadataCache.getFileCache(file);
	const excluded = ctx.isIndexExcluded(file.path, nextCache);
	if (excluded) {
		plugin.bodyScanCache.delete(file.path);
	} else if (typeof data === 'string') {
		plugin.bodyScanCache.ingestFromText(file, data, nextCache);
	}
	plugin.mentionIndex?.evictPath(file.path);
	if (excluded && !isTrackedByIndexOrConsumers(ctx, file.path)) {
		return;
	}
	plugin.treeOrderIndex.scheduleRecompute();
	const staleExportPaths = plugin.exportValueCache?.invalidateStaleEvaluatedProducers();
	if (staleExportPaths && staleExportPaths.size > 0) {
		plugin.inlineImportCoordinator?.notifyChangedPaths(staleExportPaths);
	}
	plugin.inlineHostResolver.notifyMetadataChanged(file.path);
	ctx.scheduleRefresh();
}

export function handleVaultMetadataDeleted(
	ctx: VaultIndexEventContext,
	file: TFile,
	prevCache?: CachedMetadata | null,
): void {
	const { plugin } = ctx;
	if (__DEV__ && typeof file?.path === 'string') {
		clearDevPendingMetadataParse(plugin.app, file.path);
	}
	if (typeof file?.path === 'string' && file.path.length > 0) {
		plugin.capabilityStore?.deleteFile(file.path);
	}
	if (isTemplateFolderNote(ctx, file?.path)) {
		ctx.scheduleTemplateReset();
	}
	if (typeof file?.path !== 'string' || file.path.length === 0) {
		return;
	}
	if (!isMarkdownPath(file.path)) {
		ctx.scheduleRefresh();
		return;
	}
	const wasTracked = isTrackedByIndexOrConsumers(ctx, file.path);
	plugin.documentCache.delete(file.path);
	plugin.bodyScanCache.delete(file.path);
	plugin.mentionIndex?.evictPath(file.path);
	const lastCache = prevCache ?? plugin.app.metadataCache.getFileCache(file);
	if (ctx.isIndexExcluded(file.path, lastCache) && !wasTracked) {
		return;
	}
	plugin.treeOrderIndex.scheduleRecompute();
	const staleDeletedExportPaths = plugin.exportValueCache?.invalidateStaleEvaluatedProducers();
	if (staleDeletedExportPaths && staleDeletedExportPaths.size > 0) {
		plugin.inlineImportCoordinator?.notifyChangedPaths(staleDeletedExportPaths);
	}
	plugin.inlineHostResolver.notifyMetadataChanged(file.path);
	ctx.scheduleRefresh();
}

export function handleVaultRename(
	ctx: VaultIndexEventContext,
	file: TAbstractFile,
	oldPath: string,
): void {
	const { plugin } = ctx;
	if (__DEV__) {
		if (typeof oldPath === 'string') clearDevPendingMetadataParse(plugin.app, oldPath);
		if (typeof file?.path === 'string') clearDevPendingMetadataParse(plugin.app, file.path);
	}
	if (typeof oldPath === 'string' && typeof file?.path === 'string') {
		plugin.capabilityStore?.renameFile(oldPath, file.path, file);
		const wasTrackedBeforeRename =
			isTrackedByIndexOrConsumers(ctx, oldPath) ||
			isTrackedByIndexOrConsumers(ctx, file.path);
		const movedOutOfIgnored =
			ctx.isPathIgnoredForIndexing(oldPath) && !ctx.isPathIgnoredForIndexing(file.path);
		const renamedCache = getAbstractFileCache(plugin.app, file);
		const newIsExcluded =
			isMarkdownPath(file.path) && ctx.isIndexExcluded(file.path, renamedCache);
		plugin.documentCache.rename(oldPath, file.path);
		if (ctx.isPathIgnoredForIndexing(file.path) || newIsExcluded) {
			plugin.documentCache.delete(file.path);
		}
		plugin.bodyScanCache.rename(oldPath, file.path);
		plugin.mentionIndex?.rename(oldPath, file.path);
		if (newIsExcluded) {
			plugin.bodyScanCache.delete(file.path);
		} else if (movedOutOfIgnored && ctx.isVaultReady()) {
			const rec = plugin.bodyScanCache.reconcileVaultBodies(() => {
				plugin.inlineHostResolver.notifyIndexRebuilt();
				ctx.scheduleRefresh();
			});
			if (__DEV__) void trackDevPromise(plugin.app, rec, 'rename.reconcile');
		}
		const untrackedExcluded = newIsExcluded && !wasTrackedBeforeRename;
		if (!untrackedExcluded) {
			plugin.backlinkIndex.notifyRename();
		}
		plugin.treeOrderIndex.scheduleRecompute();
		plugin.activeQueryRoster.handleFileRename(oldPath, file.path, !untrackedExcluded);
		if (!untrackedExcluded) {
			ctx.scheduleRefresh();
		}
		plugin.inlineHostResolver.notifyFileRename(oldPath, file.path);
	}
	if (isTemplateFolderNote(ctx, file?.path) || isTemplateFolderNote(ctx, oldPath)) {
		ctx.scheduleTemplateReset();
	}
}

export function handleVaultMetadataResolve(ctx: VaultIndexEventContext, file: TFile): void {
	const { plugin } = ctx;
	if (typeof file?.path !== 'string' || file.path.length === 0) {
		return;
	}
	const excluded = isMarkdownPath(file.path) && ctx.isIgnoredNote(file);
	if (excluded && !isTrackedByIndexOrConsumers(ctx, file.path)) {
		return;
	}
	const watchedConsumer =
		excluded &&
		(plugin.inlineHostResolver.hasActivePath(file.path) ||
			plugin.activeQueryRoster.hasExtraHashSubscriber());
	if (
		!watchedConsumer &&
		plugin.backlinkIndex.isBuilt &&
		!plugin.backlinkIndex.hasSourceChanged(file.path) &&
		!plugin.documentCache.hasLinkResolutionChanged(file)
	) {
		return;
	}
	plugin.inlineHostResolver.notifyLinksResolved();
	ctx.scheduleRefresh();
}

export function runFolderExclusionReconcile(
	ctx: VaultIndexEventContext,
	devLabel: string,
): Promise<void> {
	const { plugin } = ctx;
	const run = async (): Promise<void> => {
		for (const cachedPath of [...plugin.documentCache.keys()]) {
			if (ctx.isPathIgnoredForIndexing(cachedPath)) {
				plugin.documentCache.delete(cachedPath);
			}
		}
		plugin.codeBlockRenderCache.clear();
		plugin.backlinkIndex.dispose();
		plugin.mentionIndex?.clear();
		plugin.treeOrderIndex.reconcileNow();
		plugin.activeQueryRoster.markVaultDirty();
		plugin.activeQueryRoster.resetAll();
		plugin.inlineHostResolver.notifyIndexRebuilt();

		if (ctx.isVaultReady()) {
			let callbackFired = false;
			const stats = await plugin.bodyScanCache.reconcileVaultBodies(() => {
				callbackFired = true;
				plugin.activeQueryRoster.markVaultDirty();
			});
			if (stats.changed > 0 || callbackFired) {
				plugin.codeBlockRenderCache.clear();
				plugin.activeQueryRoster.markVaultDirty();
				plugin.activeQueryRoster.resetAll();
				plugin.inlineHostResolver.notifyIndexRebuilt();
			}
		}
	};
	const promise = run();
	return __DEV__ ? trackDevPromise(plugin.app, promise, devLabel) : promise;
}
