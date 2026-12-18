import { App, Modal, Setting } from 'obsidian';
import { trackDevPromise } from '../adapters/dev-quiescence';
import type RhizomePlugin from '../main';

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
