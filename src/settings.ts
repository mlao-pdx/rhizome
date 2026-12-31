import { App, PluginSettingTab, type SettingDefinitionItem } from 'obsidian';
import {
	DEFAULT_RHIZOME_FOLDER,
	type NewNoteDefaultFolderRung,
	type TemplateFolderMapping,
} from '@core/templates';
import { trackDevPromise } from './adapters/dev-quiescence';
import { mergeSettings } from './adapters/plugin-data-store';
import {
	ensureRhizomeAuthoringFolders,
	finalizeRhizomeFolderOnboarding,
} from './adapters/rhizome-folder-provisioner';
import RhizomePlugin from './main';
import { buildDiagnosticsPageDefinition } from './ui/diagnostics-settings-page';
import {
	buildExcludedFoldersSettingItems,
	buildFallbackFolderSettingItem,
} from './ui/excluded-folders-setting';
import { buildRhizomeFolderSettingItem } from './ui/rhizome-folder-setting';
import { buildTemplateMappingsSettingItems } from './ui/template-mappings-setting';

export { type NewNoteDefaultFolderRung };

export interface RhizomeSettings {
	/** Vault-relative root folder owning `/templates`, `/partials`, `/layouts`, and `/logs`. */
	rhizomeFolder: string;
	/** Whether the user has confirmed `rhizomeFolder` (false on fresh installs before onboarding). */
	rhizomeFolderInitialized?: boolean;
	/** Starting rung on the graceful-degradation folder ladder for `template.folders.default`. */
	newNoteDefaultFolderRung: NewNoteDefaultFolderRung;
	/** Terminal fallback folder on `template.folders.fallback` (`""` denotes vault root). */
	newNoteFallbackFolder: string;
	/** Folder-to-template mappings (`template` relative to `<rhizomeFolder>/templates` without `.md`). */
	templateMappings: readonly TemplateFolderMapping[];
	/** Rename-surviving 8-char `[a-z0-9]` surrogate command IDs keyed by template `<displayPath>`. */
	templateCommandIds: Readonly<Record<string, string>>;
	/** Vault-relative folder prefixes excluded from indexing and queries. */
	excludedFolders: readonly string[];
	/** Editor: collapse non-property single-line `%% ... %%` comments in Live Preview. Off by default. */
	collapsePlainComments: boolean;
	/** Editor: auto-format Rhizome codeblocks on delimiter/block exit. Off by default. */
	autoFormatCodeBlocks: boolean;
	/** Diagnostics: write debug/warn/error logs to the vault. Off by default. */
	loggingEnabled: boolean;
}

export const DEFAULT_SETTINGS: RhizomeSettings = {
	rhizomeFolder: DEFAULT_RHIZOME_FOLDER,
	rhizomeFolderInitialized: false,
	newNoteDefaultFolderRung: 'notebookNavigator',
	newNoteFallbackFolder: '',
	templateMappings: Object.freeze([]),
	templateCommandIds: Object.freeze({}),
	excludedFolders: Object.freeze([]),
	collapsePlainComments: false,
	autoFormatCodeBlocks: false,
	loggingEnabled: false,
};

export class RhizomeSettingTab extends PluginSettingTab {
	plugin: RhizomePlugin;
	private onboardingPulseActive = false;
	private flushRhizomeFolderInput: (() => Promise<void>) | undefined;

	constructor(app: App, plugin: RhizomePlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	/** Activates the first-use accent-border pulse on the `Rhizome folder` setting input. */
	beginRhizomeFolderOnboarding(): void {
		this.onboardingPulseActive = true;
	}

	/** Whether the `Rhizome folder` setting input is currently pulsing for first-use onboarding. */
	get isRhizomeFolderOnboardingActive(): boolean {
		return this.onboardingPulseActive;
	}

	override hide(): void {
		const pendingFlush = this.flushRhizomeFolderInput;
		super.hide();
		if (
			pendingFlush !== undefined ||
			this.onboardingPulseActive ||
			!this.plugin.settings.rhizomeFolderInitialized
		) {
			const done = (async (): Promise<void> => {
				await pendingFlush?.();
				if (this.onboardingPulseActive || !this.plugin.settings.rhizomeFolderInitialized) {
					const finalized = await finalizeRhizomeFolderOnboarding(this.plugin);
					if (finalized) {
						this.onboardingPulseActive = false;
					}
				}
			})();
			if (__DEV__) {
				void trackDevPromise(this.app, done, 'settings.hide.finalizeOnboarding');
			}
		}
	}

	/** Reads the current value for a declarative setting control key from `this.plugin.settings`. */
	override getControlValue(key: keyof RhizomeSettings): unknown {
		return this.plugin.settings[key];
	}

	/**
	 * Mutates `this.plugin.settings` (normalizing folder paths) and persists via `PluginDataStore`.
	 *
	 * @remarks
	 * (obsidian-idiom, 2026-10-30) Routes declarative `control` bindings through `saveSettings()`.
	 */
	override setControlValue(key: keyof RhizomeSettings, value: unknown): Promise<void> {
		const run = async (): Promise<void> => {
			const prevSettings = this.plugin.settings;
			const prevFallback = prevSettings.newNoteFallbackFolder;
			const prevExcluded = prevSettings.excludedFolders;
			const prevLoggingEnabled = prevSettings.loggingEnabled;
			const candidateRaw: Partial<Record<keyof RhizomeSettings, unknown>> = {
				...prevSettings,
				[key]: value,
			};
			if (key === 'rhizomeFolder') {
				candidateRaw.rhizomeFolderInitialized = true;
			}
			const nextSettings = mergeSettings(
				DEFAULT_SETTINGS,
				candidateRaw,
				this.app.vault.configDir,
			);
			this.plugin.settings = nextSettings;
			try {
				await this.plugin.saveSettings();
			} catch (err: unknown) {
				if (this.plugin.settings === nextSettings) {
					this.plugin.settings = prevSettings;
				}
				throw err;
			}
			if (key === 'rhizomeFolder') {
				this.onboardingPulseActive = false;
				await ensureRhizomeAuthoringFolders(
					this.app,
					this.plugin.getTemplateFolderConfig(),
					this.plugin.loggerAdapter,
					this.plugin.unloadSignal,
				);
				this.plugin.handleRhizomeFolderChanged?.();
				this.plugin.diagnosticsPanel?.sync();
				if (this.plugin.settings.loggingEnabled) {
					await this.plugin.loggerAdapter?.ensureLogsDirectory();
				}
				if (this.plugin.settings.newNoteFallbackFolder !== prevFallback) {
					this.plugin.codeBlockRenderCache?.clear();
					this.plugin.activeQueryRoster?.resetAll();
					this.update();
				}
			} else if (key === 'newNoteDefaultFolderRung' || key === 'newNoteFallbackFolder') {
				this.plugin.codeBlockRenderCache?.clear();
				this.plugin.activeQueryRoster?.resetAll();
			} else if (key === 'templateMappings') {
				this.update();
			} else if (key === 'templateCommandIds') {
				this.plugin.indexCoordinator?.templateCommandRegistrar.reconcileAll({
					pruneMissingFiles: false,
				});
			} else if (key === 'excludedFolders') {
				this.update();
				const nextExcluded = this.plugin.settings.excludedFolders;
				const excludedChanged =
					nextExcluded.length !== prevExcluded.length ||
					nextExcluded.some((folder, idx) => folder !== prevExcluded[idx]);
				if (excludedChanged) {
					await this.plugin.handleExcludedFoldersChanged?.();
				}
			} else if (key === 'collapsePlainComments') {
				this.plugin.handleEditorAppearanceSettingsChanged?.();
			}
			if (key === 'loggingEnabled') {
				this.plugin.diagnosticsPanel?.sync();
				if (this.plugin.settings.loggingEnabled !== prevLoggingEnabled) {
					await this.plugin.loggerAdapter?.recordLoggingStateChange(
						this.plugin.settings.loggingEnabled,
					);
				}
				this.update();
			}
		};
		const promise = run();
		return __DEV__
			? trackDevPromise(this.app, promise, `settings.setControlValue:${key}`)
			: promise;
	}

	/**
	 * Returns the declarative settings definition tree (Obsidian 1.13+).
	 *
	 * @remarks
	 * (obsidian-idiom, 2026-10-30) Uses Obsidian's declarative settings API
	 * with a navigable `type: 'page'` sub-page for Diagnostics. The
	 * Diagnostics sub-page entry bar MUST always remain the final item in the
	 * returned array so it stays anchored at the bottom of the opening
	 * settings page; insert all new top-level settings and groups above it.
	 */
	override getSettingDefinitions(): SettingDefinitionItem<keyof RhizomeSettings>[] {
		return [
			buildRhizomeFolderSettingItem({
				app: this.app,
				getValue: () => this.plugin.settings.rhizomeFolder,
				isOnboardingActive: () => this.onboardingPulseActive,
				getTemplateCommandIds: () => this.plugin.settings.templateCommandIds,
				getFallbackFolder: () => this.plugin.settings.newNoteFallbackFolder,
				getTemplateMappings: () => this.plugin.settings.templateMappings,
				registerFlushHandler: (flush) => {
					this.flushRhizomeFolderInput = flush;
				},
				onCommit: async (nextFolder) => {
					await this.setControlValue('rhizomeFolder', nextFolder);
				},
			}),
			{
				type: 'group',
				heading: 'Templates',
				items: [
					{
						name: 'Default new-note folder',
						desc: 'Highest-priority folder source used for new notes created from templates.',
						control: {
							type: 'dropdown',
							key: 'newNoteDefaultFolderRung',
							defaultValue: DEFAULT_SETTINGS.newNoteDefaultFolderRung,
							options: {
								notebookNavigator: 'Notebook Navigator selection',
								obsidianFiles: 'Obsidian Files setting',
								activeNote: 'Active note folder',
								fallback: 'Fallback folder',
							},
						},
					},
					buildFallbackFolderSettingItem({
						app: this.app,
						getValue: () => this.plugin.settings.newNoteFallbackFolder,
						getRhizomeFolder: () => this.plugin.settings.rhizomeFolder,
						onChange: async (next) => {
							await this.setControlValue('newNoteFallbackFolder', next);
						},
					}),
					...buildTemplateMappingsSettingItems({
						app: this.app,
						getRhizomeFolder: () => this.plugin.settings.rhizomeFolder,
						getTemplateMappings: () => this.plugin.settings.templateMappings,
						onChange: async (next) => {
							await this.setControlValue('templateMappings', next);
						},
					}),
				],
			},
			{
				type: 'group',
				heading: 'Indexing',
				items: [
					...buildExcludedFoldersSettingItems({
						app: this.app,
						getExcludedFolders: () => this.plugin.settings.excludedFolders,
						onChange: async (next) => {
							await this.setControlValue('excludedFolders', next);
						},
					}),
					{
						name: 'Rebuild index',
						desc: 'Clears the cached metadata index and re-scans all notes in the vault.',
						render: (setting) => {
							setting.addButton((button) =>
								button.setButtonText('Rebuild index').onClick(async () => {
									await this.plugin.rebuildIndex();
								}),
							);
						},
					},
				],
			},
			{
				type: 'group',
				heading: 'Editor',
				items: [
					{
						name: 'Collapse plain comments in Live Preview',
						desc: 'Replaces single-line Markdown comments with a compact badge and hover preview while editing.',
						control: {
							type: 'toggle',
							key: 'collapsePlainComments',
							defaultValue: DEFAULT_SETTINGS.collapsePlainComments,
						},
					},
					{
						name: 'Auto-format codeblocks',
						desc: 'Formats expressions, script blocks, and queries automatically when the cursor exits a delimiter or codeblock.',
						control: {
							type: 'toggle',
							key: 'autoFormatCodeBlocks',
							defaultValue: DEFAULT_SETTINGS.autoFormatCodeBlocks,
						},
					},
				],
			},
			// Ordering invariant: the Diagnostics sub-page entry bar must always
			// remain the last item in `getSettingDefinitions()` at the bottom of
			// the opening settings page. Add new setting groups above this line.
			buildDiagnosticsPageDefinition(this.app, this.plugin),
		];
	}
}
