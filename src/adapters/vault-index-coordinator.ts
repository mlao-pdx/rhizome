import { type CachedMetadata, getLanguage, type TFile } from 'obsidian';
import type RhizomePlugin from '../main';
import { AuthoringCapabilityStore } from './codeblock-capability-store';
import { wireDevPluginQuiescence } from './dev-plugin-quiescence';
import { clearAllDevPendingMetadataParses, trackDevPromise } from './dev-quiescence';
import { handleExternalSettingsSync } from './external-settings-sync';
import type { MentionIndex } from './mention-index';
import { NotebookNavigatorOrderAdapter } from './notebook-navigator-order-adapter';
import {
	createVaultMentionIndex,
	propagateBodyExportsChangeEvent,
	propagateBodyTasksChangeEvent,
	propagateProseChangedEvent,
	propagateTreeOrderChangedEvent,
	registerTreeOrderVaultListeners,
} from './task-reactive-helpers';
import { VaultTreeOrderIndex } from './vault-tree-order-index';
import { TemplateCommandRegistrar } from './template-command-registrar';
import {
	checkIndexExcluded,
	checkPathIgnoredForIndexing,
	createDebouncedTimer,
	getAbstractFileCache,
	handleVaultMetadataChanged,
	handleVaultMetadataDeleted,
	handleVaultMetadataResolve,
	handleVaultRename,
	runFolderExclusionReconcile,
	type VaultIndexEventContext,
} from './vault-index-events';

const REACTIVE_QUERY_DEBOUNCE_MS = 500;

/** Owns vault readiness pre-hydration, event invalidation, folder exclusions, and index rebuilds. */
export class VaultIndexCoordinator {
	private vaultReady = false;
	private hydratingBodyCache = false;
	private readonly vaultReadyWaiters = new Set<() => void>();
	private markReadyPromise: Promise<void> | null = null;
	private signal: AbortSignal | null = null;
	private readonly refreshDebounce = createDebouncedTimer(REACTIVE_QUERY_DEBOUNCE_MS, () => {
		this.plugin.activeQueryRoster.clearRefreshScheduled();
		if (this.plugin.activeQueryRoster.size > 0) {
			void this.plugin.activeQueryRoster.nudge(Date.now(), { onlyIfChanged: true });
		}
	});
	private readonly resetDebounce = createDebouncedTimer(REACTIVE_QUERY_DEBOUNCE_MS, () => {
		this.plugin.activeQueryRoster.resetAll();
	});
	private readonly propertyTypeDebounce = createDebouncedTimer(REACTIVE_QUERY_DEBOUNCE_MS, () => {
		const check = this.plugin.propertyTypeStore.ensureFresh();
		if (__DEV__) void trackDevPromise(this.plugin.app, check, 'propertyTypeStore.ensureFresh');
	});
	private readonly eventCtx: VaultIndexEventContext;
	readonly capabilityStore: AuthoringCapabilityStore;
	readonly templateCommandRegistrar: TemplateCommandRegistrar;
	readonly treeOrderAdapter: NotebookNavigatorOrderAdapter;
	readonly treeOrderIndex: VaultTreeOrderIndex;
	readonly mentionIndex: MentionIndex;

	constructor(private readonly plugin: RhizomePlugin) {
		this.capabilityStore = new AuthoringCapabilityStore(
			plugin.app,
			() => plugin.getTemplateFolderConfig(),
			() => plugin.handleEditorAppearanceSettingsChanged(),
		);
		this.templateCommandRegistrar = new TemplateCommandRegistrar(plugin);
		this.treeOrderAdapter = new NotebookNavigatorOrderAdapter(plugin.app, (f) =>
			this.isIgnoredNote(f),
		);
		this.treeOrderIndex = new VaultTreeOrderIndex(this.treeOrderAdapter, {
			onOrderChanged: () =>
				propagateTreeOrderChangedEvent(
					plugin,
					this.vaultReady && !this.hydratingBodyCache,
					() => this.scheduleRefresh(),
				),
		});
		const resolveLocale = () => (typeof getLanguage === 'function' ? getLanguage() : 'en');
		this.mentionIndex = createVaultMentionIndex(
			plugin,
			(p) => this.isIndexExcluded(p),
			resolveLocale,
		);
		plugin.activeQueryRoster.setTreeOrderIndex(this.treeOrderIndex);
		plugin.inlineHostResolver.setTreeOrderIndex(this.treeOrderIndex);
		this.eventCtx = {
			plugin,
			isVaultReady: () => this.vaultReady,
			isPathIgnoredForIndexing: (p) => this.isPathIgnoredForIndexing(p),
			isIndexExcluded: (p, c) => this.isIndexExcluded(p, c),
			isIgnoredNote: (f) => this.isIgnoredNote(f),
			scheduleRefresh: () => this.scheduleRefresh(),
			scheduleTemplateReset: () => this.scheduleTemplateReset(),
			schedulePropertyTypeCheck: () => this.propertyTypeDebounce.schedule(),
		};
	}

	get isReady(): boolean {
		return this.vaultReady;
	}
	isPathIgnoredForIndexing(path: unknown): boolean {
		return checkPathIgnoredForIndexing(
			path,
			this.plugin.getTemplateFolderConfig(),
			this.plugin.settings.excludedFolders,
		);
	}
	isIndexExcluded(path: string, cacheOverride?: CachedMetadata | null): boolean {
		return checkIndexExcluded(
			this.plugin.app,
			path,
			this.plugin.getTemplateFolderConfig(),
			this.plugin.settings.excludedFolders,
			cacheOverride,
		);
	}
	isIgnoredNote(file: TFile): boolean {
		return this.isIndexExcluded(file.path, getAbstractFileCache(this.plugin.app, file));
	}

	register(signal: AbortSignal): void {
		const p = this.plugin;
		this.signal = signal;
		const isLive = () => this.vaultReady && !this.hydratingBodyCache;
		const schedRefresh = () => this.scheduleRefresh();
		p.bodyScanCache.setOnProseChanged((paths) =>
			propagateProseChangedEvent(p, isLive(), schedRefresh, paths),
		);
		p.bodyScanCache.setOnTasksChanged((evt) =>
			propagateBodyTasksChangeEvent(p, evt, isLive(), schedRefresh),
		);
		p.bodyScanCache.setOnExportsChanged((evt) =>
			propagateBodyExportsChangeEvent(p, evt, isLive(), schedRefresh),
		);
		p.propertyTypeStore.subscribe(() => {
			p.documentCache.clear();
			p.codeBlockRenderCache.clear();
			p.exportValueCache?.clear();
			p.inlineHostResolver.notifyPropertyTypesChanged();
			p.inlineImportCoordinator?.notifyAll();
			p.activeQueryRoster.markVaultDirty();
			p.activeQueryRoster.resetAll();
		}, signal);

		const schedPropCheck = () => this.propertyTypeDebounce.schedule();
		p.register(() => this.dispose());
		p.registerDomEvent(window, 'focus', schedPropCheck);
		p.registerEvent(p.app.workspace.on('active-leaf-change', schedPropCheck));
		p.registerEvent(
			p.app.workspace.on('window-open', (_w, win) =>
				p.registerDomEvent(win, 'focus', schedPropCheck),
			),
		);
		p.registerEvent(
			p.app.metadataCache.on('resolved', () => void this.requestMarkVaultReady()),
		);
		p.registerEvent(
			p.app.metadataCache.on('changed', (f, d, c) =>
				handleVaultMetadataChanged(this.eventCtx, f, d, c),
			),
		);
		p.registerEvent(
			p.app.metadataCache.on('deleted', (f, c) =>
				handleVaultMetadataDeleted(this.eventCtx, f, c),
			),
		);
		p.registerEvent(p.app.vault.on('rename', (f, o) => handleVaultRename(this.eventCtx, f, o)));
		registerTreeOrderVaultListeners(p, this.treeOrderAdapter, this.treeOrderIndex);
		this.templateCommandRegistrar.register();
		p.registerEvent(
			p.app.metadataCache.on('resolve', (f) => handleVaultMetadataResolve(this.eventCtx, f)),
		);

		if (__DEV__) {
			wireDevPluginQuiescence(p, {
				isVaultReady: () => this.vaultReady,
				flushResetTimer: () => this.resetDebounce.flush(),
				flushRefreshTimer: () => this.refreshDebounce.flush(),
				flushPropertyTypeTimer: () => this.propertyTypeDebounce.flush(),
			});
		}
	}

	requestMarkVaultReady(): Promise<void> {
		if (this.vaultReady || this.signal?.aborted) return Promise.resolve();
		if (this.plugin.propertyTypeStore.isHydrated) {
			this.completeMarkVaultReady();
			return Promise.resolve();
		}
		if (this.markReadyPromise !== null) return this.markReadyPromise;
		const run = (async () => {
			try {
				await this.plugin.propertyTypeStore.ensureFresh();
			} catch {
				// Best-effort hydration; store retains empty registry on failure
			}
			this.completeMarkVaultReady();
		})().finally(() => {
			this.markReadyPromise = null;
		});
		this.markReadyPromise = run;
		return __DEV__ ? trackDevPromise(this.plugin.app, run, 'startup.markVaultReady') : run;
	}

	waitForVaultReady(signal?: AbortSignal): Promise<void> {
		if (this.vaultReady || signal?.aborted) return Promise.resolve();
		return new Promise<void>((resolve) => {
			const settle = (): void => {
				this.vaultReadyWaiters.delete(settle);
				signal?.removeEventListener('abort', settle);
				resolve();
			};
			this.vaultReadyWaiters.add(settle);
			signal?.addEventListener('abort', settle, { once: true });
		});
	}

	rebuildIndex(): Promise<void> {
		const p = this.plugin;
		const run = async (): Promise<void> => {
			const startMs = performance.now();
			await p.propertyTypeStore.forceReload();
			await p.bodyScanCache.clearAll();
			await p.renderSentinelStore.clearAll();
			this.capabilityStore.clear();
			await this.capabilityStore.hydrateAll(this.signal ?? undefined);
			p.codeBlockRenderCache.clear();
			p.documentCache.clear();
			this.mentionIndex.clear();
			p.backlinkIndex.dispose();
			p.activeQueryRoster.markVaultDirty();
			this.hydratingBodyCache = true;
			let scanned = 0;
			try {
				scanned = (
					await p.bodyScanCache.reconcileVaultBodies(() =>
						p.activeQueryRoster.markVaultDirty(),
					)
				).scanned;
			} finally {
				this.hydratingBodyCache = false;
			}
			this.refreshDebounce.cancel();
			this.treeOrderIndex.reconcileNow();
			this.templateCommandRegistrar.reconcileAll({ pruneMissingFiles: true });
			p.activeQueryRoster.resetAll();
			p.inlineHostResolver.notifyIndexRebuilt();
			p.loggerAdapter?.log('debug', 'Rebuilt metadata index', {
				source: 'lifecycle',
				durationMs: Math.round(performance.now() - startMs),
				count: scanned,
			});
		};
		const promise = run();
		return __DEV__ ? trackDevPromise(p.app, promise, 'plugin.rebuildIndex') : promise;
	}

	handleExcludedFoldersChanged(): Promise<void> {
		return runFolderExclusionReconcile(this.eventCtx, 'plugin.handleExcludedFoldersChanged');
	}
	handleExternalSettingsChange(): Promise<void> {
		return handleExternalSettingsSync(this.plugin, this, this.eventCtx, this.signal);
	}
	handleRhizomeFolderChanged(): void {
		this.plugin.previewInputStore?.pruneOutsideTemplateFolders(
			this.plugin.getTemplateFolderConfig(),
		);
		this.capabilityStore.handleFolderConfigChanged(this.signal ?? undefined);
		this.templateCommandRegistrar.reconcileForFolderChange();
		void runFolderExclusionReconcile(this.eventCtx, 'plugin.handleRhizomeFolderChanged');
	}

	private completeMarkVaultReady(): void {
		const p = this.plugin;
		if (this.vaultReady || this.signal?.aborted) return;
		this.vaultReady = true;
		if (__DEV__) clearAllDevPendingMetadataParses(p.app);
		p.documentCache.setReady(true);
		this.treeOrderIndex.reconcileNow();
		p.backlinkIndex.dispose();
		p.activeQueryRoster.markVaultDirty();
		p.inlineHostResolver.notifyIndexRebuilt();
		for (const wake of [...this.vaultReadyWaiters]) wake();
		this.vaultReadyWaiters.clear();
		if (p.activeQueryRoster.size > 0) this.scheduleRefresh();
		const startupReconcile = this.runStartupReconcile();
		if (__DEV__) void trackDevPromise(p.app, startupReconcile, 'startup.reconcile');
	}

	private async runStartupReconcile(): Promise<void> {
		const p = this.plugin;
		try {
			if (this.signal?.aborted) return;
			await this.capabilityStore.hydrateAll(this.signal ?? undefined);
			if (this.signal?.aborted) return;
			this.hydratingBodyCache = true;
			let hydrated = 0;
			try {
				hydrated = await p.bodyScanCache.hydrateFromIndexedDB();
			} finally {
				this.hydratingBodyCache = false;
			}
			if (this.signal?.aborted) return;
			if (hydrated > 0) {
				p.activeQueryRoster.markVaultDirty();
				p.inlineHostResolver.notifyIndexRebuilt();
				p.inlineImportCoordinator?.notifyAll();
				p.handleEditorAppearanceSettingsChanged();
				if (p.activeQueryRoster.size > 0) this.scheduleRefresh();
			}
			let bodiesReconciled = false;
			await p.bodyScanCache.reconcileVaultBodies(() => {
				if (this.signal?.aborted) return;
				bodiesReconciled = true;
				this.scheduleRefresh();
			});
			if (this.signal?.aborted) return;
			if (bodiesReconciled) p.inlineHostResolver.notifyIndexRebuilt();
		} catch (err: unknown) {
			if (this.signal?.aborted) return;
			p.loggerAdapter?.log('error', 'Startup vault reconciliation failed', {
				source: 'lifecycle',
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	private scheduleRefresh(): void {
		this.plugin.activeQueryRoster.notifyRefreshScheduled();
		this.refreshDebounce.schedule();
	}
	private scheduleTemplateReset(): void {
		this.plugin.activeQueryRoster.markVaultDirty();
		if (this.plugin.activeQueryRoster.size === 0) this.plugin.activeQueryRoster.resetAll();
		else this.resetDebounce.schedule();
	}
	private dispose(): void {
		this.refreshDebounce.cancel();
		this.resetDebounce.cancel();
		this.propertyTypeDebounce.cancel();
		this.capabilityStore.clear();
		this.templateCommandRegistrar.dispose();
		this.treeOrderIndex.dispose();
		this.mentionIndex.clear();
		for (const wake of [...this.vaultReadyWaiters]) wake();
		this.vaultReadyWaiters.clear();
	}
}
