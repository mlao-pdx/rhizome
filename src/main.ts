import { Plugin, type TFile } from 'obsidian';
import type { TemplateFolderConfig } from '@core/templates';
import { ActiveQueryRoster } from './adapters/active-query-roster';
import { BacklinkIndex } from './adapters/backlink-index';
import { BodyScanCache } from './adapters/body-scan-cache';
import { CodeBlockRenderCache } from './adapters/codeblock-render-cache';
import { type FlushAndSettleOptions, trackDevPromise } from './adapters/dev-quiescence';
import { ExportGraph } from './adapters/export-graph';
import { ExportValueCache } from './adapters/export-value-cache';
import { InlineHostResolver } from './adapters/inline-host-resolver';
import { InlineImportCoordinator } from './adapters/inline-import-coordinator';
import { NormalizedDocumentCache } from './adapters/normalized-document-cache';
import { ObsidianIconAdapter } from './adapters/obsidian-icon-adapter';
import { ObsidianLoggerAdapter } from './adapters/obsidian-logger-adapter';
import { PluginDataStore } from './adapters/plugin-data-store';
import { registerRhizomeSurfaceHandlers } from './adapters/plugin-surface-registrar';
import { RenderSentinelStore } from './adapters/render-sentinel-store';
import { TemplatePreviewInputStore } from './adapters/template-preview-input-store';
import { VaultIndexCoordinator } from './adapters/vault-index-coordinator';
import { VaultPropertyTypeStore } from './adapters/vault-property-type-store';
import {
	runVaultQuery,
	type VaultQueryCallback,
	type VaultQueryOptions,
	type VaultQueryResult,
} from './adapters/vault-query-runner';
import { DEFAULT_SETTINGS, type RhizomeSettings, type RhizomeSettingTab } from './settings';
import { DiagnosticsLoggingPanel } from './ui/diagnostics-logging-panel';

export default class RhizomePlugin extends Plugin {
	declare settings: RhizomeSettings;
	declare devFlushAndSettle?: (options?: FlushAndSettleOptions) => Promise<void>;
	declare devHoldStandby?: () => void;
	declare devReleaseStandby?: () => void;
	declare devParseYaml?: (yaml: string) => unknown;
	settingTab!: RhizomeSettingTab;
	loggerAdapter!: ObsidianLoggerAdapter;
	diagnosticsPanel!: DiagnosticsLoggingPanel;
	iconAdapter!: ObsidianIconAdapter;
	dataStore!: PluginDataStore;
	propertyTypeStore!: VaultPropertyTypeStore;
	indexCoordinator!: VaultIndexCoordinator;
	activeQueryRoster!: ActiveQueryRoster;
	inlineHostResolver!: InlineHostResolver;
	backlinkIndex!: BacklinkIndex;
	bodyScanCache!: BodyScanCache;
	documentCache!: NormalizedDocumentCache;
	codeBlockRenderCache!: CodeBlockRenderCache;
	exportGraph!: ExportGraph;
	exportValueCache!: ExportValueCache;
	inlineImportCoordinator!: InlineImportCoordinator;
	renderSentinelStore!: RenderSentinelStore;
	previewInputStore!: TemplatePreviewInputStore;
	private unloadAbortController: AbortController | null = null;
	private refreshEditorAppearance: (() => void) | null = null;

	get unloadSignal(): AbortSignal | null {
		return this.unloadAbortController?.signal ?? null;
	}
	get capabilityStore() {
		return this.indexCoordinator?.capabilityStore;
	}
	get taskBlockIndex() {
		return this.documentCache.taskBlockIndex;
	}
	get treeOrderIndex() {
		return this.indexCoordinator.treeOrderIndex;
	}
	get mentionIndex() {
		return this.indexCoordinator?.mentionIndex;
	}
	get isUnloaded(): boolean {
		return this.unloadAbortController?.signal.aborted === true;
	}

	override async onload() {
		this.unloadAbortController?.abort();
		const unloadAbortController = new AbortController();
		this.unloadAbortController = unloadAbortController;
		this.register(() => unloadAbortController.abort());
		this.settings = { ...DEFAULT_SETTINGS };
		this.loggerAdapter = new ObsidianLoggerAdapter(
			this.app,
			() => this.settings,
			this.manifest.name,
		);
		this.diagnosticsPanel = new DiagnosticsLoggingPanel(this);
		this.iconAdapter = new ObsidianIconAdapter();
		this.propertyTypeStore = new VaultPropertyTypeStore(this.app, this.loggerAdapter);
		const bootTypesLoad = this.propertyTypeStore.ensureFresh();
		if (__DEV__) void trackDevPromise(this.app, bootTypesLoad, 'startup.propertyTypes');
		this.dataStore = new PluginDataStore(
			() => this.loadData(),
			(data) => this.saveData(data),
			DEFAULT_SETTINGS,
			this.loggerAdapter,
			this.app.vault.configDir,
		);
		await this.loadSettings();
		if (this.settings.loggingEnabled) void this.loggerAdapter.ensureLogsDirectory();
		this.loggerAdapter.log('debug', `${this.manifest.name} loaded`, {
			source: 'lifecycle',
			version: this.manifest.version,
		});
		const isIgnored = (file: TFile) => this.isIgnoredNote(file);
		this.backlinkIndex = new BacklinkIndex(this.app, isIgnored, this.loggerAdapter);
		this.bodyScanCache = new BodyScanCache(
			this.app,
			this.loggerAdapter,
			undefined,
			undefined,
			(path) => this.isPathIgnoredForIndexing(path),
		);
		this.documentCache = new NormalizedDocumentCache(
			this.app,
			this.loggerAdapter,
			this.bodyScanCache,
			isIgnored,
		);
		this.documentCache.setReady(false);
		this.codeBlockRenderCache = new CodeBlockRenderCache();
		this.exportGraph = new ExportGraph();
		this.exportValueCache = new ExportValueCache(this, this.exportGraph);
		this.inlineImportCoordinator = new InlineImportCoordinator(this.exportGraph);
		this.renderSentinelStore = new RenderSentinelStore(this.app, this.loggerAdapter);
		this.previewInputStore = new TemplatePreviewInputStore();
		this.previewInputStore.register(this);
		void this.renderSentinelStore.hydrate();
		this.activeQueryRoster = new ActiveQueryRoster(
			this.app,
			this.loggerAdapter,
			this.backlinkIndex,
			this.documentCache,
			isIgnored,
			this.propertyTypeStore,
			this.exportValueCache,
		);
		this.inlineHostResolver = new InlineHostResolver(
			this.app,
			this.loggerAdapter,
			this.backlinkIndex,
			this.documentCache,
			isIgnored,
			this.iconAdapter,
			this.propertyTypeStore,
		);
		this.indexCoordinator = new VaultIndexCoordinator(this);
		this.register(() => {
			this.refreshEditorAppearance = null;
			this.diagnosticsPanel.dispose();
			this.propertyTypeStore.dispose();
			this.iconAdapter.clear();
			this.activeQueryRoster.clear();
			this.inlineHostResolver.dispose();
			this.inlineImportCoordinator.dispose();
			this.exportValueCache.dispose();
			this.exportGraph.clear();
			this.backlinkIndex.dispose();
			this.bodyScanCache.dispose();
			this.documentCache.clear();
			this.codeBlockRenderCache.clear();
			this.renderSentinelStore.dispose();
			this.disposeLoggerOnUnload();
		});
		this.indexCoordinator.register(unloadAbortController.signal);
		registerRhizomeSurfaceHandlers(this, {
			isIgnored,
			unloadSignal: unloadAbortController.signal,
			onRegisterEditorAppearanceRefresh: (fn) => {
				this.refreshEditorAppearance = fn;
			},
		});
		this.app.workspace.onLayoutReady(() => {
			if (this.isUnloaded) return;
			void this.indexCoordinator.requestMarkVaultReady();
			this.diagnosticsPanel.sync();
		});
	}
	waitForVaultReady(signal?: AbortSignal): Promise<void> {
		return this.indexCoordinator.waitForVaultReady(signal);
	}
	rebuildIndex(): Promise<void> {
		return this.indexCoordinator.rebuildIndex();
	}
	override onunload() {
		this.unloadAbortController?.abort();
		this.diagnosticsPanel?.dispose();
		this.disposeLoggerOnUnload();
	}
	private disposeLoggerOnUnload(): void {
		if (!this.loggerAdapter || this.loggerAdapter.isDisposed) return;
		this.loggerAdapter.log('debug', `${this.manifest.name} unloaded`, { source: 'lifecycle' });
		void this.loggerAdapter.dispose();
	}
	async loadSettings() {
		this.settings = await this.dataStore.loadSettings();
	}
	async saveSettings() {
		await this.dataStore.saveSettings(this.settings);
	}
	override onExternalSettingsChange(): Promise<void> {
		return this.indexCoordinator?.handleExternalSettingsChange() ?? Promise.resolve();
	}
	isPathIgnoredForIndexing(path: unknown): boolean {
		return this.indexCoordinator.isPathIgnoredForIndexing(path);
	}
	isIgnoredNote(file: TFile): boolean {
		return this.indexCoordinator.isIgnoredNote(file);
	}
	handleExcludedFoldersChanged(): Promise<void> {
		return this.indexCoordinator.handleExcludedFoldersChanged();
	}
	handleRhizomeFolderChanged(): void {
		this.indexCoordinator.handleRhizomeFolderChanged();
	}
	handleEditorAppearanceSettingsChanged(): void {
		this.refreshEditorAppearance?.();
	}
	getTemplateFolderConfig(): TemplateFolderConfig {
		return { rhizomeFolder: this.settings.rhizomeFolder, configDir: this.app.vault.configDir };
	}
	async query(
		queries: Readonly<Record<string, string>> = {},
		options?: VaultQueryOptions,
		onUpdate?: VaultQueryCallback,
	): Promise<VaultQueryResult> {
		const enriched: VaultQueryOptions = {
			...options,
			cache: this.documentCache,
			backlinkIndex: this.backlinkIndex,
			propertyTypeStore: this.propertyTypeStore,
			exportValueCache: this.exportValueCache,
			treeOrderIndex: this.treeOrderIndex,
			mentionIndex: this.mentionIndex,
			isIgnoredFile: (f) => this.isIgnoredNote(f),
		};
		const result = await runVaultQuery(this.app, queries, enriched, this.loggerAdapter);
		if (onUpdate || typeof options?.onReset === 'function')
			this.activeQueryRoster?.register(queries, enriched, result, onUpdate);
		return result;
	}
}
