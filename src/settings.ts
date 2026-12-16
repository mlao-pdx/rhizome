import {
	App,
	Modal,
	PluginSettingTab,
	Setting,
	type SettingDefinitionItem,
	type SettingDefinitionPage,
} from 'obsidian';
import {
	DEFAULT_RHIZOME_FOLDER,
	isNewNoteDefaultFolderRung,
	NEW_NOTE_DEFAULT_FOLDER_RUNGS,
	type NewNoteDefaultFolderRung,
	type TemplateFolderMapping,
	validateRhizomeFolderPath,
} from '@core/templates';
import { trackDevPromise } from './adapters/dev-quiescence';
import { mergeSettings } from './adapters/plugin-data-store';
import RhizomePlugin from './main';
import {
	buildExcludedFoldersSettingItems,
	buildFallbackFolderSettingItem,
} from './ui/excluded-folders-setting';
import { buildTemplateMappingsSettingItems } from './ui/template-mappings-setting';

export { isNewNoteDefaultFolderRung, NEW_NOTE_DEFAULT_FOLDER_RUNGS, type NewNoteDefaultFolderRung };

export interface RhizomeSettings {
	/** Vault-relative root folder owning `/templates`, `/partials`, `/layouts`, and `/logs`. */
	rhizomeFolder: string;
	/** Starting rung on the graceful-degradation folder ladder for `template.folders.default`. */
	newNoteDefaultFolderRung: NewNoteDefaultFolderRung;
	/** Terminal fallback folder on `template.folders.fallback` (`""` denotes vault root). */
	newNoteFallbackFolder: string;
	/** Folder-to-template mappings (`template` relative to `<rhizomeFolder>/templates` without `.md`). */
	templateMappings: readonly TemplateFolderMapping[];
	/** Vault-relative folder prefixes excluded from indexing and queries. */
	excludedFolders: readonly string[];
	/** Diagnostics: write debug/warn/error logs to the vault. Off by default. */
	loggingEnabled: boolean;
}

export const DEFAULT_SETTINGS: RhizomeSettings = {
	rhizomeFolder: DEFAULT_RHIZOME_FOLDER,
	newNoteDefaultFolderRung: 'notebookNavigator',
	newNoteFallbackFolder: '',
	templateMappings: Object.freeze([]),
	excludedFolders: Object.freeze([]),
	loggingEnabled: false,
};

/**
 * Startup modal shown via `workspace.onLayoutReady` when diagnostic logging
 * is still enabled from a previous session, preventing silent disk usage.
 */
export class DiagnosticsLoggingModal extends Modal {
	constructor(
		app: App,
		private readonly plugin: RhizomePlugin,
	) {
		super(app);
	}

	override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();

		this.setTitle('Diagnostic logging is enabled');

		contentEl.createEl('p', {
			text:
				`Rhizome is currently writing diagnostic logs to ${this.plugin.loggerAdapter.logsFolderPath}/. ` +
				'Turn logging off when you are not actively troubleshooting so log files do not accumulate on disk.',
		});

		new Setting(contentEl)
			.addButton((button) =>
				button
					.setCta()
					.setButtonText('Turn off logging')
					.onClick(() => {
						const savePromise = (async () => {
							this.plugin.settings.loggingEnabled = false;
							await this.plugin.saveSettings();
							await this.plugin.loggerAdapter?.recordLoggingStateChange(false);
							this.close();
						})();
						return __DEV__
							? trackDevPromise(this.app, savePromise, 'diagnosticsModal.turnOff')
							: savePromise;
					}),
			)
			.addButton((button) =>
				button.setButtonText('Continue logging').onClick(() => {
					const savePromise = (async () => {
						this.plugin.settings.loggingEnabled = true;
						await this.plugin.saveSettings();
						await this.plugin.loggerAdapter?.ensureLogsDirectory();
						this.close();
					})();
					return __DEV__
						? trackDevPromise(this.app, savePromise, 'diagnosticsModal.continue')
						: savePromise;
				}),
			);
	}

	override onClose(): void {
		this.contentEl.empty();
	}
}

export class RhizomeSettingTab extends PluginSettingTab {
	plugin: RhizomePlugin;

	constructor(app: App, plugin: RhizomePlugin) {
		super(app, plugin);
		this.plugin = plugin;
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
			const prevFallback = this.plugin.settings.newNoteFallbackFolder;
			const prevExcluded = this.plugin.settings.excludedFolders;
			const prevLoggingEnabled = this.plugin.settings.loggingEnabled;
			this.plugin.settings = mergeSettings(
				DEFAULT_SETTINGS,
				{
					...this.plugin.settings,
					[key]: value,
				},
				this.app.vault.configDir,
			);
			await this.plugin.saveSettings();
			if (key === 'rhizomeFolder') {
				this.plugin.handleRhizomeFolderChanged?.();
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
			} else if (key === 'excludedFolders') {
				this.update();
				const nextExcluded = this.plugin.settings.excludedFolders;
				const excludedChanged =
					nextExcluded.length !== prevExcluded.length ||
					nextExcluded.some((folder, idx) => folder !== prevExcluded[idx]);
				if (excludedChanged) {
					await this.plugin.handleExcludedFoldersChanged?.();
				}
			}
			if (key === 'loggingEnabled') {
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
			{
				name: 'Rhizome folder',
				desc: 'Vault-relative root folder where Rhizome stores templates, partials, layouts, and logs.',
				control: {
					type: 'text',
					key: 'rhizomeFolder',
					defaultValue: DEFAULT_RHIZOME_FOLDER,
					placeholder: DEFAULT_RHIZOME_FOLDER,
					validate: (value) => validateRhizomeFolderPath(value, this.app.vault.configDir),
				},
			},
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
			// Ordering invariant: the Diagnostics sub-page entry bar must always
			// remain the last item in `getSettingDefinitions()` at the bottom of
			// the opening settings page. Add new setting groups above this line.
			this.getDiagnosticsPageDefinition(),
		];
	}

	/**
	 * Diagnostics sub-page definition: local, developer-facing logging only.
	 * There is no usage analytics or telemetry, per this project's own policy.
	 * Nothing is written until "Write diagnostic logs to vault" is turned on.
	 */
	private getDiagnosticsPageDefinition(): SettingDefinitionPage<keyof RhizomeSettings> {
		return {
			type: 'page',
			name: 'Diagnostics',
			desc: 'Configure local diagnostic logging for troubleshooting and bug reports.',
			displayValue: () => (this.plugin.settings.loggingEnabled ? 'On' : 'Off'),
			status: () => (this.plugin.settings.loggingEnabled ? 'warning' : null),
			items: [
				{
					name: 'Write diagnostic logs to vault',
					desc:
						'Writes log segments to <Rhizome folder>/logs/<epoch>.md for bug reports. ' +
						'Off by default; nothing is written until enabled. Sensitive vault content is redacted in the ' +
						'Description column and exposed in the ‼️Description‼️ column — decide which sensitive data to ' +
						'delete before sharing a log file.',
					control: {
						type: 'toggle',
						key: 'loggingEnabled',
						defaultValue: DEFAULT_SETTINGS.loggingEnabled,
					},
				},
				{
					name: 'Reveal log folder',
					desc: 'Opens the diagnostic logs folder in Notebook Navigator (when active) or Obsidian\u2019s file explorer.',
					render: (setting) => {
						setting.setDesc(
							`Opens ${this.plugin.loggerAdapter.logsFolderPath} in Notebook Navigator (when active) or Obsidian\u2019s file explorer.`,
						);
						setting.addButton((button) =>
							button.setButtonText('Reveal log folder').onClick(() => {
								void this.plugin.loggerAdapter.revealLogFolder();
							}),
						);
					},
				},
				{
					name: 'Clear logs',
					desc: 'Deletes all diagnostic log files in the logs folder and removes the folder if empty.',
					render: (setting) => {
						setting.setDesc(
							`Deletes all diagnostic log files in ${this.plugin.loggerAdapter.logsFolderPath} and removes the folder if empty.`,
						);
						setting.addButton((button) =>
							button
								.setDestructive()
								.setButtonText('Clear logs')
								.onClick(() => {
									const clearPromise = this.plugin.loggerAdapter.clearLogs();
									return __DEV__
										? trackDevPromise(
												this.app,
												clearPromise,
												'settings.clearLogs',
											)
										: clearPromise;
								}),
						);
					},
				},
			],
		};
	}
}
