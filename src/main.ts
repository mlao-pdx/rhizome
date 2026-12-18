import { Plugin, type TFile } from 'obsidian';
import type { TemplateFolderConfig } from '@core/templates';
import { ActiveQueryRoster } from './adapters/active-query-roster';
import { BacklinkIndex } from './adapters/backlink-index';
import { BodyScanCache } from './adapters/body-scan-cache';
import { CodeBlockRenderCache } from './adapters/codeblock-render-cache';
import { createRhizomeEditorExtension } from './adapters/codemirror/rhizome-editor-extension';
import { type FlushAndSettleOptions, trackDevPromise } from './adapters/dev-quiescence';
import { InlineHostResolver } from './adapters/inline-host-resolver';
import { NormalizedDocumentCache } from './adapters/normalized-document-cache';
import { ObsidianIconAdapter } from './adapters/obsidian-icon-adapter';
import { ObsidianLoggerAdapter } from './adapters/obsidian-logger-adapter';
import { PluginDataStore } from './adapters/plugin-data-store';
import { RenderSentinelStore } from './adapters/render-sentinel-store';
import { processRhizomeCodeBlock } from './adapters/rhizome-codeblock';
import { RhizomeIconSuggest } from './adapters/rhizome-icon-suggest';
import { processRhizomeInlineSpans } from './adapters/rhizome-inline-postprocessor';
import { RhizomeInlineSuggest } from './adapters/rhizome-inline-suggest';
import { registerRhizomeCommands } from './adapters/template-commands';
import { TemplatePreviewInputStore } from './adapters/template-preview-input-store';
import { registerUnresolvedLinkAdapter } from './adapters/unresolved-link-adapter';
import { VaultIndexCoordinator } from './adapters/vault-index-coordinator';
import { VaultPropertyTypeStore } from './adapters/vault-property-type-store';
import {
	runVaultQuery,
	type VaultQueryCallback,
	type VaultQueryOptions,
	type VaultQueryResult,
} from './adapters/vault-query-runner';
import {
	DEFAULT_SETTINGS,
	DiagnosticsLoggingModal,
	type RhizomeSettings,
	RhizomeSettingTab,
} from './settings';
import { registerInlinePropertiesSidebar } from './ui/inline-properties-sidebar-view';

export default class RhizomePlugin extends Plugin {
	declare settings: RhizomeSettings;
	declare devFlushAndSettle?: (options?: FlushAndSettleOptions) => Promise<void>;
	declare devHoldStandby?: () => void;
	declare devReleaseStandby?: () => void;
	declare devParseYaml?: (yaml: string) => unknown;
	settingTab!: RhizomeSettingTab;
	loggerAdapter!: ObsidianLoggerAdapter;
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
	renderSentinelStore!: RenderSentinelStore;
	previewInputStore!: TemplatePreviewInputStore;
	private unloadAbortController: AbortController | null = null;
	private refreshEditorAppearance: (() => void) | null = null;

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
			this.propertyTypeStore.dispose();
			this.iconAdapter.clear();
			this.activeQueryRoster.clear();
			this.inlineHostResolver.dispose();
			this.backlinkIndex.dispose();
			this.bodyScanCache.dispose();
			this.documentCache.clear();
			this.codeBlockRenderCache.clear();
			this.renderSentinelStore.dispose();
			this.disposeLoggerOnUnload();
		});
		this.indexCoordinator.register(unloadAbortController.signal);

		this.settingTab = new RhizomeSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		this.registerMarkdownCodeBlockProcessor('rhizome', (s, el, ctx) =>
			processRhizomeCodeBlock(s, el, ctx, this, 'rhizome'),
		);
		this.registerMarkdownCodeBlockProcessor('rhizome-sample', (s, el, ctx) =>
			processRhizomeCodeBlock(s, el, ctx, this, 'rhizome-sample'),
		);
		this.registerMarkdownPostProcessor((el, ctx) => processRhizomeInlineSpans(el, ctx, this));
		this.registerEditorSuggest(new RhizomeInlineSuggest(this.app));
		this.registerEditorSuggest(new RhizomeIconSuggest(this.app));
		const onEditorUpdate = registerInlinePropertiesSidebar(this);
		registerRhizomeCommands(this);
		registerUnresolvedLinkAdapter(this);
		this.registerEditorExtension(
			createRhizomeEditorExtension(
				this.app,
				this.loggerAdapter,
				this.backlinkIndex,
				this.documentCache,
				this.inlineHostResolver,
				(sig) => this.waitForVaultReady(sig),
				isIgnored,
				this.propertyTypeStore,
				unloadAbortController.signal,
				() => this.getTemplateFolderConfig(),
				{
					getCollapsePlainComments: () => this.settings.collapsePlainComments,
					onRegisterRefresh: (fn) => {
						this.refreshEditorAppearance = fn;
					},
					onEditorUpdate,
				},
			),
		);
		this.app.workspace.onLayoutReady(() => {
			void this.indexCoordinator.requestMarkVaultReady();
			if (this.settings.loggingEnabled) new DiagnosticsLoggingModal(this.app, this).open();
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
		const result = await runVaultQuery(
			this.app,
			queries,
			{
				...options,
				cache: this.documentCache,
				backlinkIndex: this.backlinkIndex,
				propertyTypeStore: this.propertyTypeStore,
				isIgnoredFile: (file) => this.isIgnoredNote(file),
			},
			this.loggerAdapter,
		);
		if (onUpdate || typeof options?.onReset === 'function') {
			this.activeQueryRoster?.register(queries, options, result, onUpdate);
		}
		return result;
	}
}
