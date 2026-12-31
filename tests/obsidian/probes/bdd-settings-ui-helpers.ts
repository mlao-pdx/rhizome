import type { App } from 'obsidian';
import {
	validateFallbackFolderPath,
	validateRhizomeFolderPath,
} from '@core/templates/folder-paths';
import type RhizomePlugin from '../../../src/main';
import {
	type BddTemplateMappingsUiAction,
	type BddTemplateMappingUiRow,
	captureTemplateMappingsUiState,
	tryExecuteTemplateMappingsUiAction,
} from './bdd-template-mappings-ui-helpers';
import { assertTestMutationPath, ProbeError } from './probe-harness';

export type { BddTemplateMappingUiRow };

/** Snapshot of Obsidian's Settings modal (`app.setting`) and `RhizomeSettingTab`. */
export interface BddSettingsModalSnapshot {
	readonly isOpen: boolean;
	readonly activeTabId: string | null;
	readonly activeSubPageTitle: string | null;
	readonly rhizomeFolderInputValue: string | null;
	readonly rhizomeFolderPlaceholder: string | null;
	readonly rhizomeFolderSavedValue: string;
	readonly rhizomeFolderValidationError: string | null;
	readonly defaultFolderRungValue: string | null;
	readonly fallbackFolderInputValue: string | null;
	readonly fallbackFolderValidationError: string | null;
	readonly templateMappingsUiRows: readonly BddTemplateMappingUiRow[];
	readonly templateMappingsValidationError: string | null;
	readonly excludedFoldersUiRows: readonly string[];
	readonly excludedFoldersValidationError: string | null;
	readonly collapsePlainCommentsChecked: boolean | null;
	readonly loggingToggleChecked: boolean | null;
}

/** Settings UI actions delegated by `bdd-ui-overlays`. */
export type BddSettingsUiAction =
	| BddTemplateMappingsUiAction
	| { readonly action: 'openSettingsTab'; readonly tabId?: string | undefined }
	| { readonly action: 'closeSettings' }
	| { readonly action: 'openDiagnosticsSubPage' }
	| { readonly action: 'navigateSettingsBack' }
	| { readonly action: 'setRhizomeFolderUi'; readonly value: string }
	| { readonly action: 'setDefaultFolderRungUi'; readonly value: string }
	| { readonly action: 'setFallbackFolderUi'; readonly value: string }
	| { readonly action: 'focusFallbackFolderSuggestUi'; readonly query?: string | undefined }
	| { readonly action: 'addExcludedFolderUi'; readonly value: string }
	| { readonly action: 'removeExcludedFolderUi'; readonly folder: string }
	| { readonly action: 'clickSettingsButton'; readonly buttonText: string }
	| { readonly action: 'toggleCollapsePlainCommentsUi' }
	| { readonly action: 'toggleDiagnosticsLoggingUi' };

interface InternalSettingManager {
	readonly isOpen?: boolean;
	readonly containerEl?: HTMLElement;
	readonly activeTab?: { readonly id?: string; readonly containerEl?: HTMLElement } | null;
	readonly tabContentContainer?: HTMLElement;
	readonly pageStack?: readonly unknown[];
	readonly titleTextEl?: HTMLElement;
	readonly backButtonEl?: HTMLElement;
	getCurrentPageEl?: () => HTMLElement | null;
	closePage?: () => void;
	open(): void;
	openTabById(id: string): unknown;
	close(): void;
}

interface InternalEditorSuggestManager {
	readonly isShowingSuggestion?: () => boolean;
	readonly currentSuggest?: { readonly isOpen?: boolean; close?: () => void } | null;
	readonly suggests?: ReadonlyArray<{ close?: () => void }>;
}

function norm(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

/** Accesses Obsidian's internal `app.setting` controller when available. */
export function getSettingManager(app: App): InternalSettingManager | null {
	return (app as { setting?: InternalSettingManager }).setting ?? null;
}

/** Accesses Obsidian's internal `app.workspace.editorSuggest` controller when available. */
export function getEditorSuggestManager(app: App): InternalEditorSuggestManager | null {
	return (
		(app.workspace as { editorSuggest?: InternalEditorSuggestManager }).editorSuggest ?? null
	);
}

function getActiveSettingsPageRoot(setting: InternalSettingManager): HTMLElement | null {
	if (typeof setting.getCurrentPageEl === 'function') {
		const current = setting.getCurrentPageEl();
		if (current) return current;
	}
	const pages = setting.tabContentContainer
		? Array.from(
				setting.tabContentContainer.querySelectorAll<HTMLElement>('.vertical-tab-content'),
			)
		: [];
	return pages.length > 0 ? pages[pages.length - 1]! : (setting.activeTab?.containerEl ?? null);
}

function findSettingItemByName(root: HTMLElement | null, name: string): HTMLElement | null {
	if (!root) return null;
	return (
		Array.from(root.querySelectorAll<HTMLElement>('.setting-item')).find(
			(el) => norm(el.querySelector('.setting-item-name')?.textContent) === name,
		) ?? null
	);
}

/** Captures the current Obsidian Settings modal / `RhizomeSettingTab` UI state. */
export function captureSettingsUiSnapshot(
	app: App,
	savedRhizomeFolder: string,
): BddSettingsModalSnapshot {
	const setting = getSettingManager(app);
	const settingsOpen = Boolean(setting?.isOpen);
	const pageRoot = settingsOpen && setting ? getActiveSettingsPageRoot(setting) : null;
	const hasSubPage = Boolean(settingsOpen && (setting?.pageStack?.length ?? 0) > 0);
	const folderItem = findSettingItemByName(pageRoot, 'Rhizome folder');
	const folderInput = folderItem?.querySelector<HTMLInputElement>('input[type="text"]') ?? null;
	const rawFolderVal = folderInput ? folderInput.value : null;
	const domFolderErr = norm(
		folderItem?.querySelector(
			'.rhizome-setting-validation-error, .setting-item-validation-error',
		)?.textContent,
	);
	const computedFolderErr =
		rawFolderVal !== null && rawFolderVal !== savedRhizomeFolder
			? (validateRhizomeFolderPath(rawFolderVal, app.vault.configDir) ?? null)
			: null;

	const rungSelect =
		findSettingItemByName(
			pageRoot,
			'Default new-note folder',
		)?.querySelector<HTMLSelectElement>('select') ?? null;
	const fallbackItem = findSettingItemByName(pageRoot, 'Fallback new-note folder');
	const fallbackInput =
		fallbackItem?.querySelector<HTMLInputElement>('input[type="text"]') ?? null;
	const fallbackErrEl = fallbackItem?.querySelector<HTMLElement>(
		'.rhizome-setting-validation-error, .setting-item-validation-error',
	);

	const excludedErrEl = pageRoot?.querySelector<HTMLElement>(
		'.rhizome-excluded-folders-add-setting .rhizome-setting-validation-error',
	);
	const excludedRows = pageRoot
		? Array.from(
				pageRoot.querySelectorAll<HTMLElement>(
					'.rhizome-excluded-folder-row .setting-item-name',
				),
			).map((el) => norm(el.textContent))
		: [];

	const plainCollapseItem = findSettingItemByName(
		pageRoot,
		'Collapse plain comments in Live Preview',
	);
	const plainCollapseContainer =
		plainCollapseItem?.querySelector<HTMLElement>('.checkbox-container') ?? null;
	const plainCollapseCheckbox =
		plainCollapseItem?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? null;

	const toggleItem = findSettingItemByName(pageRoot, 'Write diagnostic logs to vault');
	const toggleContainer = toggleItem?.querySelector<HTMLElement>('.checkbox-container') ?? null;
	const toggleCheckbox =
		toggleItem?.querySelector<HTMLInputElement>('input[type="checkbox"]') ?? null;
	const mappingsState = captureTemplateMappingsUiState(pageRoot);

	return {
		isOpen: settingsOpen,
		activeTabId: settingsOpen ? (setting?.activeTab?.id ?? null) : null,
		activeSubPageTitle: hasSubPage ? norm(setting?.titleTextEl?.textContent) || null : null,
		rhizomeFolderInputValue: rawFolderVal,
		rhizomeFolderPlaceholder: folderInput ? folderInput.placeholder : null,
		rhizomeFolderSavedValue: savedRhizomeFolder,
		rhizomeFolderValidationError: domFolderErr || computedFolderErr,
		defaultFolderRungValue: rungSelect ? rungSelect.value : null,
		fallbackFolderInputValue: fallbackInput ? fallbackInput.value : null,
		fallbackFolderValidationError: fallbackErrEl ? norm(fallbackErrEl.textContent) : null,
		templateMappingsUiRows: mappingsState.templateMappingsUiRows,
		templateMappingsValidationError: mappingsState.templateMappingsValidationError,
		excludedFoldersUiRows: excludedRows,
		excludedFoldersValidationError: excludedErrEl ? norm(excludedErrEl.textContent) : null,
		collapsePlainCommentsChecked: plainCollapseContainer
			? plainCollapseContainer.classList.contains('is-enabled') ||
				Boolean(plainCollapseCheckbox?.checked)
			: null,
		loggingToggleChecked: toggleContainer
			? toggleContainer.classList.contains('is-enabled') || Boolean(toggleCheckbox?.checked)
			: null,
	};
}

function requireTextInput(root: HTMLElement | null, name: string): HTMLInputElement {
	const inp = findSettingItemByName(root, name)?.querySelector<HTMLInputElement>(
		'input[type="text"]',
	);
	if (!inp) throw new ProbeError('OVERLAY_NOT_OPEN', `${name} input is not open.`);
	return inp;
}

/** Executes a Settings modal UI interaction if `input.action` belongs to `BddSettingsUiAction`. */
export async function tryExecuteSettingsUiAction(
	app: App,
	plugin: RhizomePlugin,
	input: { readonly action: string },
): Promise<boolean> {
	const setting = getSettingManager(app);
	const root = setting ? getActiveSettingsPageRoot(setting) : null;
	if (await tryExecuteTemplateMappingsUiAction(app, plugin, root, input)) {
		return true;
	}
	const act = input as BddSettingsUiAction;
	if (act.action === 'openSettingsTab') {
		if (!setting) throw new ProbeError('PROBE_RUNTIME_ERROR', 'app.setting is unavailable.');
		setting.open();
		setting.openTabById(act.tabId ?? 'rhizome');
		return true;
	}
	if (act.action === 'closeSettings') {
		setting?.close();
		return true;
	}
	if (act.action === 'openDiagnosticsSubPage') {
		const row = findSettingItemByName(root, 'Diagnostics');
		if (!row)
			throw new ProbeError('OVERLAY_NOT_OPEN', 'Diagnostics row not found in Settings.');
		row.click();
		return true;
	}
	if (act.action === 'navigateSettingsBack') {
		if (typeof setting?.closePage === 'function') setting.closePage();
		else setting?.backButtonEl?.click();
		return true;
	}
	if (act.action === 'setRhizomeFolderUi') {
		if (validateRhizomeFolderPath(act.value, app.vault.configDir) === undefined) {
			assertTestMutationPath(act.value, app.vault.configDir);
		}
		const inp = requireTextInput(root, 'Rhizome folder');
		inp.value = act.value;
		inp.dispatchEvent(new Event('input', { bubbles: true }));
		inp.dispatchEvent(new Event('change', { bubbles: true }));
		inp.dispatchEvent(new Event('blur', { bubbles: true }));
		return true;
	}
	if (act.action === 'setDefaultFolderRungUi') {
		const sel = findSettingItemByName(
			root,
			'Default new-note folder',
		)?.querySelector<HTMLSelectElement>('select');
		if (!sel)
			throw new ProbeError('OVERLAY_NOT_OPEN', 'Default new-note folder select not open.');
		sel.value = act.value;
		sel.dispatchEvent(new Event('change', { bubbles: true }));
		return true;
	}
	if (act.action === 'setFallbackFolderUi') {
		const valid =
			validateFallbackFolderPath(
				act.value,
				plugin.settings.rhizomeFolder,
				app.vault.configDir,
			) === undefined;
		if (valid && act.value.trim() !== '' && act.value.trim() !== '/') {
			assertTestMutationPath(act.value, app.vault.configDir);
		}
		const inp = requireTextInput(root, 'Fallback new-note folder');
		inp.value = act.value;
		inp.dispatchEvent(new Event('input', { bubbles: true }));
		inp.dispatchEvent(new Event('change', { bubbles: true }));
		return true;
	}
	if (act.action === 'focusFallbackFolderSuggestUi') {
		if (
			act.query !== undefined &&
			act.query.trim() !== '' &&
			act.query.trim() !== '/' &&
			validateFallbackFolderPath(
				act.query,
				plugin.settings.rhizomeFolder,
				app.vault.configDir,
			) === undefined
		) {
			assertTestMutationPath(act.query, app.vault.configDir);
		}
		const inp = requireTextInput(root, 'Fallback new-note folder');
		inp.focus();
		if (act.query !== undefined) inp.value = act.query;
		inp.dispatchEvent(new Event('input', { bubbles: true }));
		return true;
	}
	if (act.action === 'addExcludedFolderUi') {
		const row = root?.querySelector<HTMLElement>('.rhizome-excluded-folders-add-setting');
		const inp = row?.querySelector<HTMLInputElement>('input[type="text"]');
		const btn = row
			? Array.from(row.querySelectorAll<HTMLButtonElement>('button')).find(
					(b) => norm(b.textContent) === 'Add',
				)
			: undefined;
		if (!inp || !btn)
			throw new ProbeError('OVERLAY_NOT_OPEN', 'Excluded folders Add not open.');
		inp.value = act.value;
		inp.dispatchEvent(new Event('input', { bubbles: true }));
		btn.click();
		return true;
	}
	if (act.action === 'removeExcludedFolderUi') {
		const row = root
			? Array.from(root.querySelectorAll<HTMLElement>('.rhizome-excluded-folder-row')).find(
					(el) =>
						norm(el.querySelector('.setting-item-name')?.textContent) === act.folder,
				)
			: undefined;
		const btn = row?.querySelector<HTMLElement>('.clickable-icon, button');
		if (!btn) throw new ProbeError('INVALID_INPUT', `Excluded row "${act.folder}" not found.`);
		btn.click();
		return true;
	}
	if (act.action === 'clickSettingsButton') {
		if (act.buttonText === 'Clear logs') {
			assertTestMutationPath(plugin.settings.rhizomeFolder, app.vault.configDir);
		}
		const btn = root
			? Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find(
					(b) => norm(b.textContent) === act.buttonText,
				)
			: undefined;
		if (!btn) throw new ProbeError('OVERLAY_NOT_OPEN', `Button "${act.buttonText}" not found.`);
		btn.click();
		return true;
	}
	if (act.action === 'toggleCollapsePlainCommentsUi') {
		const toggleEl = findSettingItemByName(
			root,
			'Collapse plain comments in Live Preview',
		)?.querySelector<HTMLElement>('.checkbox-container');
		if (!toggleEl)
			throw new ProbeError(
				'OVERLAY_NOT_OPEN',
				'Collapse plain comments in Live Preview toggle is not open.',
			);
		toggleEl.click();
		return true;
	}
	if (act.action === 'toggleDiagnosticsLoggingUi') {
		if (!plugin.settings.loggingEnabled) {
			assertTestMutationPath(plugin.settings.rhizomeFolder, app.vault.configDir);
		}
		const toggleEl = findSettingItemByName(
			root,
			'Write diagnostic logs to vault',
		)?.querySelector<HTMLElement>('.checkbox-container');
		if (!toggleEl) throw new ProbeError('OVERLAY_NOT_OPEN', 'Diagnostics toggle is not open.');
		toggleEl.click();
		return true;
	}
	return false;
}
