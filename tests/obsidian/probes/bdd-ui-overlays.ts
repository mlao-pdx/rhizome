import type { App } from 'obsidian';
import { markScenarioLeaf } from './bdd-probe-helpers';
import {
	type BddSettingsModalSnapshot,
	type BddSettingsUiAction,
	captureSettingsUiSnapshot,
	getEditorSuggestManager,
	getSettingManager,
	tryExecuteSettingsUiAction,
} from './bdd-settings-ui-helpers';
import { defineProbe, ProbeError, requireDevRhizomePlugin } from './probe-harness';

export type { BddSettingsModalSnapshot, BddSettingsUiAction };

/** Item row displayed inside `TemplatePickerModal`. */
export interface BddPickerModalItem {
	readonly title: string;
	readonly subfolder: string | null;
	readonly badge: string | null;
	readonly selected: boolean;
}

/** Snapshot of the topmost non-Settings `.modal-container` modal when open. */
export interface BddModalSnapshot {
	readonly kind: 'templatePicker' | 'templateError' | 'diagnosticsLogging' | 'other';
	readonly title: string;
	readonly placeholder: string | null;
	readonly query: string | null;
	readonly pickerItems: readonly BddPickerModalItem[];
	readonly errorSummary: string | null;
	readonly diagnosticCodes: readonly string[];
	readonly issues: readonly string[];
	readonly locations: readonly string[];
	readonly selectedDropdownValue: string | null;
	readonly buttons: readonly string[];
}

/** Snapshot of Obsidian's `.suggestion-container` `EditorSuggest` popup. */
export interface BddEditorSuggestSnapshot {
	readonly isOpen: boolean;
	readonly items: readonly string[];
	readonly selectedIndex: number;
}

/** Combined snapshot returned by `bdd-ui-overlays`. */
export interface BddUiOverlaysSnapshot {
	readonly modal: BddModalSnapshot | null;
	readonly settings: BddSettingsModalSnapshot;
	readonly suggest: BddEditorSuggestSnapshot;
}

/** Discriminated input union for `bdd-ui-overlays`. */
export type BddUiOverlaysInput =
	| { readonly action: 'inspect' }
	| { readonly action: 'filterModalPicker'; readonly query: string }
	| {
			readonly action: 'chooseModalItem';
			readonly title?: string | undefined;
			readonly index?: number | undefined;
	  }
	| { readonly action: 'setModalDropdown'; readonly value: string }
	| { readonly action: 'clickModalButton'; readonly buttonText: string }
	| { readonly action: 'dismissModal' }
	| { readonly action: 'acceptSuggestion'; readonly index?: number | undefined }
	| { readonly action: 'closeSuggestion' }
	| BddSettingsUiAction;

function norm(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

function getTopNonSettingsModal(app: App): HTMLElement | null {
	if (typeof document === 'undefined') return null;
	const settingEl = getSettingManager(app)?.containerEl ?? null;
	const modals = Array.from(document.querySelectorAll<HTMLElement>('.modal-container')).filter(
		(el) => el !== settingEl && !el.classList.contains('mod-settings'),
	);
	return modals.length > 0 ? modals[modals.length - 1]! : null;
}

function markAnyOpenedTestLeaves(app: App): void {
	app.workspace.iterateAllLeaves((leaf) => {
		const path = (leaf.view as { file?: { path?: string } | null }).file?.path;
		if (typeof path === 'string' && path.startsWith('Test/')) {
			markScenarioLeaf(leaf);
		}
	});
}

/** Captures a structured snapshot of modals, Obsidian Settings, and `EditorSuggest` popups. */
export function captureUiOverlaysSnapshot(
	app: App,
	savedRhizomeFolder: string,
): BddUiOverlaysSnapshot {
	const modalContainer = getTopNonSettingsModal(app);
	let modal: BddModalSnapshot | null = null;

	if (modalContainer) {
		const title = norm(modalContainer.querySelector('.modal-title')?.textContent);
		const promptInput = modalContainer.querySelector<HTMLInputElement>('.prompt-input');
		const errSummaryEl = modalContainer.querySelector<HTMLElement>(
			'.rhizome-template-error-summary',
		);
		const isPicker =
			promptInput !== null &&
			(modalContainer.querySelector('.rhizome-template-picker-row') !== null ||
				(promptInput.placeholder ?? '').includes('Select a template'));
		const kind: BddModalSnapshot['kind'] = isPicker
			? 'templatePicker'
			: errSummaryEl !== null
				? 'templateError'
				: title === 'Diagnostic logging is enabled'
					? 'diagnosticsLogging'
					: 'other';

		const pickerItems: BddPickerModalItem[] = Array.from(
			modalContainer.querySelectorAll<HTMLElement>('.prompt-results .suggestion-item'),
		).map((itemEl) => ({
			title: norm(
				itemEl.querySelector('.rhizome-template-picker-title')?.textContent ??
					itemEl.textContent,
			),
			subfolder:
				norm(itemEl.querySelector('.rhizome-template-picker-folder')?.textContent) || null,
			badge:
				norm(itemEl.querySelector('.rhizome-template-picker-badge')?.textContent) || null,
			selected: itemEl.classList.contains('is-selected'),
		}));

		const selectEl = modalContainer.querySelector<HTMLSelectElement>(
			'select.dropdown:not(.is-measuring), select:not(.is-measuring)',
		);
		modal = {
			kind,
			title,
			placeholder: promptInput ? promptInput.placeholder : null,
			query: promptInput ? promptInput.value : null,
			pickerItems,
			errorSummary: errSummaryEl ? norm(errSummaryEl.textContent) : null,
			diagnosticCodes: Array.from(
				modalContainer.querySelectorAll<HTMLElement>('.cm-rhizome-tooltip-code'),
			).map((el) => norm(el.textContent)),
			issues: Array.from(
				modalContainer.querySelectorAll<HTMLElement>('.cm-rhizome-tooltip-issue'),
			).map((el) => norm(el.textContent)),
			locations: Array.from(
				modalContainer.querySelectorAll<HTMLElement>('.rhizome-template-error-location'),
			).map((el) => norm(el.textContent)),
			selectedDropdownValue: selectEl ? selectEl.value : null,
			buttons: Array.from(modalContainer.querySelectorAll<HTMLButtonElement>('button')).map(
				(b) => norm(b.textContent),
			),
		};
	}

	const es = getEditorSuggestManager(app);
	const suggestContainers =
		typeof document !== 'undefined'
			? Array.from(document.querySelectorAll<HTMLElement>('.suggestion-container'))
			: [];
	const suggestContainer =
		suggestContainers.length > 0 ? suggestContainers[suggestContainers.length - 1]! : null;
	const suggestItemEls = suggestContainer
		? Array.from(suggestContainer.querySelectorAll<HTMLElement>('.suggestion-item'))
		: [];

	const suggestOpen = es
		? typeof es.isShowingSuggestion === 'function'
			? Boolean(es.isShowingSuggestion())
			: Boolean(es.currentSuggest?.isOpen)
		: suggestItemEls.length > 0;

	return {
		modal,
		settings: captureSettingsUiSnapshot(app, pluginFolderSafe(savedRhizomeFolder)),
		suggest: {
			isOpen: suggestOpen,
			items: suggestOpen ? suggestItemEls.map((el) => norm(el.textContent)) : [],
			selectedIndex: suggestOpen
				? suggestItemEls.findIndex((el) => el.classList.contains('is-selected'))
				: -1,
		},
	};
}

function pluginFolderSafe(val: string): string {
	return val;
}

export default defineProbe<BddUiOverlaysInput, BddUiOverlaysSnapshot>(async ({ app, input }) => {
	const plugin = requireDevRhizomePlugin(app);

	if (tryExecuteSettingsUiAction(app, plugin, input)) {
		// Handled by settings UI helper.
	} else if (input.action === 'filterModalPicker') {
		const promptInput =
			getTopNonSettingsModal(app)?.querySelector<HTMLInputElement>('.prompt-input');
		if (!promptInput) {
			throw new ProbeError('OVERLAY_NOT_OPEN', 'TemplatePickerModal is not currently open.');
		}
		promptInput.value = input.query;
		promptInput.dispatchEvent(new Event('input', { bubbles: true }));
	} else if (input.action === 'chooseModalItem') {
		const modal = getTopNonSettingsModal(app);
		const items = modal
			? Array.from(modal.querySelectorAll<HTMLElement>('.prompt-results .suggestion-item'))
			: [];
		if (!modal || items.length === 0) {
			throw new ProbeError('OVERLAY_NOT_OPEN', 'No selectable items in open modal picker.');
		}
		const target =
			input.title !== undefined
				? items.find(
						(el) =>
							norm(
								el.querySelector('.rhizome-template-picker-title')?.textContent ??
									el.textContent,
							) === input.title,
					)
				: items[input.index ?? 0];
		if (!target) {
			throw new ProbeError(
				'INVALID_INPUT',
				`Modal item not found (${JSON.stringify(input)}).`,
			);
		}
		target.click();
	} else if (input.action === 'setModalDropdown') {
		const selectEl = getTopNonSettingsModal(app)?.querySelector<HTMLSelectElement>(
			'select.dropdown:not(.is-measuring), select:not(.is-measuring)',
		);
		if (!selectEl) throw new ProbeError('OVERLAY_NOT_OPEN', 'Modal has no dropdown control.');
		selectEl.value = input.value;
		selectEl.dispatchEvent(new Event('change', { bubbles: true }));
	} else if (input.action === 'clickModalButton') {
		const modal = getTopNonSettingsModal(app);
		const btn = modal
			? Array.from(modal.querySelectorAll<HTMLButtonElement>('button')).find(
					(b) => norm(b.textContent) === input.buttonText,
				)
			: undefined;
		if (!btn)
			throw new ProbeError('OVERLAY_NOT_OPEN', `Button "${input.buttonText}" not found.`);
		btn.click();
	} else if (input.action === 'dismissModal') {
		const modal = getTopNonSettingsModal(app);
		if (!modal) throw new ProbeError('OVERLAY_NOT_OPEN', 'No open modal to dismiss.');
		const closeBtn = modal.querySelector<HTMLElement>('.modal-close-button');
		const bgEl = modal.querySelector<HTMLElement>('.modal-bg');
		if (closeBtn) closeBtn.click();
		else if (bgEl) bgEl.click();
		else modal.remove();
	} else if (input.action === 'acceptSuggestion') {
		const container =
			typeof document !== 'undefined'
				? document.querySelector<HTMLElement>('.suggestion-container')
				: null;
		const item = container?.querySelectorAll<HTMLElement>('.suggestion-item')[input.index ?? 0];
		if (!item) throw new ProbeError('OVERLAY_NOT_OPEN', 'EditorSuggest popup is not open.');
		item.click();
	} else if (input.action === 'closeSuggestion') {
		const es = getEditorSuggestManager(app);
		es?.currentSuggest?.close?.();
		for (const s of es?.suggests ?? []) s.close?.();
	} else if (input.action !== 'inspect') {
		throw new ProbeError(
			'INVALID_INPUT',
			`Unsupported overlay action: ${JSON.stringify(input)}`,
		);
	}

	if (typeof window !== 'undefined' && input.action !== 'inspect') {
		await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
	}
	await plugin.devFlushAndSettle();
	markAnyOpenedTestLeaves(app);

	return captureUiOverlaysSnapshot(app, plugin.settings.rhizomeFolder);
});
