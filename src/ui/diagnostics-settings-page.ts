import type { App, SettingDefinitionPage } from 'obsidian';
import { trackDevPromise } from '../adapters/dev-quiescence';
import type RhizomePlugin from '../main';
import { DEFAULT_SETTINGS, type RhizomeSettings } from '../settings';

/**
 * Diagnostics sub-page definition: local, developer-facing logging only.
 * There is no usage analytics or telemetry, per this project's own policy.
 * Nothing is written until "Write diagnostic logs to vault" is turned on.
 */
export function buildDiagnosticsPageDefinition(
	app: App,
	plugin: RhizomePlugin,
): SettingDefinitionPage<keyof RhizomeSettings> {
	return {
		type: 'page',
		name: 'Diagnostics',
		desc: 'Configure local diagnostic logging for troubleshooting and bug reports.',
		displayValue: () => (plugin.settings.loggingEnabled ? 'On' : 'Off'),
		status: () => (plugin.settings.loggingEnabled ? 'warning' : null),
		items: [
			{
				name: 'Write diagnostic logs to vault',
				desc:
					'Writes shape-redacted log segments to <Rhizome folder>/logs/<epoch>.md for bug reports ' +
					'and shows a floating bar to record step markers or stop logging.',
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
						`Opens ${plugin.loggerAdapter.logsFolderPath} in Notebook Navigator (when active) or Obsidian\u2019s file explorer.`,
					);
					setting.addButton((button) =>
						button.setButtonText('Reveal log folder').onClick(() => {
							void plugin.loggerAdapter.revealLogFolder();
						}),
					);
				},
			},
			{
				name: 'Clear logs',
				desc: 'Deletes all diagnostic log files in the logs folder and removes the folder if empty.',
				render: (setting) => {
					setting.setDesc(
						`Deletes all diagnostic log files in ${plugin.loggerAdapter.logsFolderPath} and removes the folder if empty.`,
					);
					setting.addButton((button) =>
						button
							.setDestructive()
							.setButtonText('Clear logs')
							.onClick(() => {
								const clearPromise = plugin.loggerAdapter.clearLogs();
								return __DEV__
									? trackDevPromise(app, clearPromise, 'settings.clearLogs')
									: clearPromise;
							}),
					);
				},
			},
		],
	};
}
