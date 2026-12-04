import type { App } from 'obsidian';
import { getEditorSuggestManager, getSettingManager } from './bdd-settings-ui-helpers';
import { ProbeError } from './probe-harness';

const BENIGN_STARTUP_MODAL_TITLE_RE =
	/^(?:what['\u2019]s new\b|release notes\b|changelog\b|about(?:\s+obsidian)?\b|obsidian\s+v?\d+\.\d+|updated to\b)/i;

function norm(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

/** Auto-dismisses benign version/Settings/Rhizome startup overlays and fails fast on unknown dialogs. */
export function dismissBenignStartupOverlays(app: App): string[] {
	const dismissed: string[] = [];
	const blocking: string[] = [];
	const es = getEditorSuggestManager(app);
	es?.currentSuggest?.close?.();
	for (const s of es?.suggests ?? []) s.close?.();

	const setting = getSettingManager(app);
	const settingEl = setting?.containerEl ?? null;
	if (setting?.isOpen) {
		const tabId = setting.activeTab?.id ?? 'settings';
		setting.close();
		dismissed.push(`Settings (${tabId})`);
	}

	if (typeof document !== 'undefined') {
		for (const el of Array.from(
			document.querySelectorAll<HTMLElement>('.suggestion-container'),
		)) {
			el.remove();
		}
		const containers = Array.from(
			document.querySelectorAll<HTMLElement>('.modal-container'),
		).filter((el) => el !== settingEl && !el.classList.contains('mod-settings'));

		for (const c of containers) {
			const title = norm(c.querySelector('.modal-title')?.textContent);
			const hasWarn = c.querySelector('button.mod-warning') !== null;
			const isPicker =
				c.querySelector('.rhizome-template-picker-row') !== null ||
				(c.querySelector('.prompt-input')?.getAttribute('placeholder') ?? '').includes(
					'Select a template',
				);
			const isErr =
				c.querySelector('.rhizome-template-error-summary, .rhizome-template-error-list') !==
				null;
			const isDiag = title === 'Diagnostic logging is enabled';
			const isBenignSys =
				!hasWarn &&
				(BENIGN_STARTUP_MODAL_TITLE_RE.test(title) ||
					c.querySelector('.release-notes-view, .changelog-view, .about-obsidian') !==
						null);

			if (isPicker || isErr || isDiag || isBenignSys) {
				const closeBtn = c.querySelector<HTMLElement>('.modal-close-button');
				const bgEl = c.querySelector<HTMLElement>('.modal-bg');
				if (closeBtn) closeBtn.click();
				else if (bgEl) bgEl.click();
				if (c.isConnected) c.remove();
				dismissed.push(title || (isPicker ? 'TemplatePickerModal' : 'BenignModal'));
			} else {
				blocking.push(
					title || norm(c.querySelector('.modal')?.className) || 'Untitled modal',
				);
			}
		}
	}

	if (blocking.length > 0) {
		throw new ProbeError(
			'BLOCKING_MODAL_OPEN',
			`Unrecognized modal open before suite setup (${blocking.join(', ')}) — dismiss or resolve it first.`,
		);
	}
	return dismissed;
}
