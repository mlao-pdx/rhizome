import { Notice } from 'obsidian';
import { trackDevPromise } from '../adapters/dev-quiescence';
import type RhizomePlugin from '../main';

/**
 * Non-modal floating diagnostics recorder mounted inside `app.workspace.containerEl`
 * whenever `settings.loggingEnabled` is `true`, and unmounted immediately when logging
 * is turned off or the plugin unloads.
 *
 * Replaces the startup-only modal so users have a persistent visual reminder that
 * logging is active, can insert verbatim step markers (`source: 'user.note'`) while
 * interacting freely with the editor, and can reveal or stop logging in one click.
 */
export class DiagnosticsLoggingPanel {
	private rootEl: HTMLElement | null = null;
	private pathEl: HTMLElement | null = null;
	private inputEl: HTMLInputElement | null = null;
	private disposed = false;

	constructor(private readonly plugin: RhizomePlugin) {}

	/** Whether the floating diagnostics bar is currently mounted in the workspace DOM. */
	get isVisible(): boolean {
		return this.rootEl !== null;
	}

	/** Mounts, updates, or unmounts the floating bar to match `plugin.settings.loggingEnabled`. */
	sync(): void {
		if (this.disposed || this.plugin.isUnloaded || !this.plugin.settings.loggingEnabled) {
			this.unmount();
			return;
		}
		if (!this.plugin.app.workspace.layoutReady) {
			return;
		}
		if (this.rootEl) {
			this.refreshPathLabel();
			return;
		}
		const container = this.plugin.app.workspace.containerEl;
		if (!container) {
			return;
		}
		this.mountInto(container);
	}

	/** Permanently removes the floating bar on plugin unload. */
	dispose(): void {
		this.disposed = true;
		this.unmount();
	}

	private refreshPathLabel(): void {
		if (!this.pathEl) {
			return;
		}
		this.pathEl.textContent = `${this.plugin.loggerAdapter.logsFolderPath}/`;
	}

	private mountInto(container: HTMLElement): void {
		const root = container.createDiv({
			cls: 'rhizome-log-panel',
			attr: {
				role: 'region',
				'aria-label': 'Rhizome diagnostic logging',
			},
		});

		const header = root.createDiv({ cls: 'rhizome-log-panel-header' });
		const titleWrap = header.createDiv({ cls: 'rhizome-log-panel-title-wrap' });
		titleWrap.createSpan({ cls: 'rhizome-log-panel-dot', attr: { 'aria-hidden': 'true' } });
		titleWrap.createSpan({
			cls: 'rhizome-log-panel-title',
			text: 'Diagnostic logging on',
		});
		this.pathEl = titleWrap.createSpan({
			cls: 'rhizome-log-panel-path',
			text: `${this.plugin.loggerAdapter.logsFolderPath}/`,
		});

		const actions = header.createDiv({ cls: 'rhizome-log-panel-actions' });
		const revealBtn = actions.createEl('button', {
			cls: 'rhizome-log-panel-btn',
			text: 'Reveal logs',
			attr: { type: 'button' },
		});
		revealBtn.addEventListener('click', () => {
			const p = this.plugin.loggerAdapter.revealLogFolder().catch((err: unknown) => {
				console.error('[Rhizome] Failed to reveal diagnostic logs folder:', err);
			});
			if (__DEV__) {
				void trackDevPromise(this.plugin.app, p, 'diagnosticsPanel.revealLogs');
			}
		});

		const stopBtn = actions.createEl('button', {
			cls: ['rhizome-log-panel-btn', 'mod-cta'],
			text: 'Turn off logging',
			attr: { type: 'button' },
		});
		stopBtn.addEventListener('click', () => {
			const stopPromise = this.handleStopLogging().catch((err: unknown) => {
				console.error('[Rhizome] Failed to turn off diagnostic logging:', err);
				new Notice('Could not save diagnostic logging setting.');
				this.sync();
			});
			if (__DEV__) {
				void trackDevPromise(this.plugin.app, stopPromise, 'diagnosticsPanel.turnOff');
			}
		});

		const markerRow = root.createDiv({ cls: 'rhizome-log-panel-marker-row' });
		const input = markerRow.createEl('input', {
			cls: 'rhizome-log-panel-input',
			attr: {
				type: 'text',
				placeholder: 'Add step marker to log (written verbatim)…',
				'aria-label': 'Diagnostic log step marker',
			},
		});
		this.inputEl = input;

		const addBtn = markerRow.createEl('button', {
			cls: 'rhizome-log-panel-btn',
			text: 'Add note',
			attr: { type: 'button' },
		});

		const submitMarker = (): void => {
			const markerPromise = this.handleSubmitMarker().catch((err: unknown) => {
				console.error('[Rhizome] Failed to record step marker:', err);
			});
			if (__DEV__) {
				void trackDevPromise(this.plugin.app, markerPromise, 'diagnosticsPanel.addMarker');
			}
		};

		input.addEventListener('keydown', (evt: KeyboardEvent) => {
			if (evt.key === 'Enter' && !evt.isComposing) {
				evt.preventDefault();
				evt.stopPropagation();
				submitMarker();
			}
		});
		addBtn.addEventListener('click', () => {
			submitMarker();
		});

		this.rootEl = root;
	}

	private async handleSubmitMarker(): Promise<void> {
		if (!this.inputEl || !this.plugin.settings.loggingEnabled) {
			return;
		}
		const raw = this.inputEl.value.trim();
		if (raw.length === 0) {
			return;
		}
		this.inputEl.value = '';
		await this.plugin.loggerAdapter.recordUserMarker(raw);
		new Notice('Added step marker to diagnostic log.');
	}

	private async handleStopLogging(): Promise<void> {
		if (this.disposed || !this.plugin.settings.loggingEnabled) {
			this.unmount();
			return;
		}
		if (this.plugin.settingTab) {
			await this.plugin.settingTab.setControlValue('loggingEnabled', false);
			return;
		}
		const prev = this.plugin.settings;
		this.plugin.settings = { ...prev, loggingEnabled: false };
		try {
			await this.plugin.saveSettings();
		} catch (err: unknown) {
			this.plugin.settings = prev;
			throw err;
		}
		this.unmount();
		await this.plugin.loggerAdapter.recordLoggingStateChange(false);
	}

	private unmount(): void {
		if (this.rootEl) {
			this.rootEl.remove();
			this.rootEl = null;
		}
		this.pathEl = null;
		this.inputEl = null;
	}
}
