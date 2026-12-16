import type { App } from 'obsidian';
import { findScenarioLeafForPath, markScenarioLeaf } from './bdd-probe-helpers';
import {
	type BddSettingsModalSnapshot,
	type BddSettingsUiAction,
	captureSettingsUiSnapshot,
	getEditorSuggestManager,
	tryExecuteSettingsUiAction,
} from './bdd-settings-ui-helpers';
import { defineProbe, ProbeError, requireDevRhizomePlugin } from './probe-harness';

export type { BddSettingsModalSnapshot };

/** Recognized modal kinds surfaced by `bdd-ui-overlays`. */
export type BddModalKind =
	| 'templatePicker'
	| 'templateError'
	| 'diagnosticsLogging'
	| 'prompt'
	| 'suggestSingle'
	| 'suggestMultiple'
	| 'unknown';

/** Snapshot of a rendered `PromptModal` field row. */
export interface BddPromptFieldSnapshot {
	readonly path: string;
	readonly label: string;
	readonly type: string;
	readonly value: string;
	readonly error: string | null;
}

/** Snapshot of a rendered `SuggestSingleModal` or `SuggestMultipleModal` candidate row. */
export interface BddSuggestItemSnapshot {
	readonly title: string;
	readonly folder: string | null;
	readonly checked: boolean;
	readonly selected: boolean;
}

/** Snapshot of the topmost open non-Settings Obsidian modal. */
export interface BddModalSnapshot {
	readonly kind: BddModalKind;
	readonly title: string | null;
	readonly placeholder: string | null;
	readonly query: string | null;
	readonly pickerItems: readonly {
		readonly title: string;
		readonly folder: string | null;
		readonly badge: string | null;
	}[];
	readonly promptFields: readonly BddPromptFieldSnapshot[];
	readonly suggestItems: readonly BddSuggestItemSnapshot[];
	readonly errorSummary: string | null;
	readonly diagnosticCodes: readonly string[];
	readonly issues: readonly string[];
	readonly locations: readonly string[];
	readonly selectedDropdownValue: string | null;
	readonly buttons: readonly string[];
}

/** Snapshot of any active `EditorSuggest` popup. */
export interface BddSuggestSnapshot {
	readonly isOpen: boolean;
	readonly items: readonly string[];
	readonly selectedIndex: number;
}

/** Combined snapshot returned after every `bdd-ui-overlays` call. */
export interface BddUiOverlaysSnapshot {
	readonly modal: BddModalSnapshot | null;
	readonly settings: BddSettingsModalSnapshot;
	readonly suggest: BddSuggestSnapshot;
	readonly menuItems: readonly string[];
	readonly notices: readonly string[];
	readonly checkedCommandAvailable?: boolean | undefined;
}

/** Discriminated input union for `bdd-ui-overlays` inspection and actions. */
export type BddUiOverlaysInput =
	| { readonly action: 'inspect' }
	| { readonly action: 'checkCommand'; readonly commandId: string }
	| BddSettingsUiAction
	| { readonly action: 'filterModalPicker'; readonly query: string }
	| { readonly action: 'chooseModalItem'; readonly title?: string; readonly index?: number }
	| { readonly action: 'setPromptField'; readonly field: string; readonly value: string }
	| { readonly action: 'filterSuggestModal'; readonly query: string }
	| { readonly action: 'chooseSuggestSingleItem'; readonly title: string }
	| { readonly action: 'toggleSuggestMultiItem'; readonly title: string }
	| { readonly action: 'setModalDropdown'; readonly value: string }
	| { readonly action: 'clickModalButton'; readonly buttonText: string }
	| { readonly action: 'dismissModal' }
	| { readonly action: 'acceptSuggestion'; readonly index?: number }
	| { readonly action: 'closeSuggestion' }
	| { readonly action: 'openEditorContextMenu'; readonly path: string }
	| { readonly action: 'clickContextMenuItem'; readonly title: string }
	| { readonly action: 'dismissContextMenu' };

function norm(text: string | null | undefined): string {
	return (text ?? '').replace(/\s+/g, ' ').trim();
}

function getTopNonSettingsModal(app: App): HTMLElement | null {
	if (typeof document === 'undefined') return null;
	const settingRoot = (app as { setting?: { containerEl?: HTMLElement } }).setting?.containerEl;
	const containers = Array.from(document.querySelectorAll<HTMLElement>('.modal-container'));
	for (let i = containers.length - 1; i >= 0; i--) {
		const c = containers[i]!;
		if (settingRoot && (c === settingRoot || c.contains(settingRoot))) continue;
		if (c.querySelector('.vertical-tab-header')) continue;
		return c;
	}
	return null;
}

function markAnyOpenedTestLeaves(app: App): void {
	app.workspace.iterateAllLeaves((leaf) => {
		const path = (leaf.view as { file?: { path?: string } | null })?.file?.path;
		if (typeof path === 'string' && path.startsWith('Test/')) {
			markScenarioLeaf(leaf);
		}
	});
}

function detectModalKind(modalContainer: HTMLElement, title: string | null): BddModalKind {
	if (modalContainer.querySelector('[data-rhizome-suggest-mode="single"]')) {
		return 'suggestSingle';
	}
	if (
		modalContainer.querySelector('[data-rhizome-suggest-mode="multiple"]') ||
		modalContainer.querySelector('.rhizome-suggest-multi')
	) {
		return 'suggestMultiple';
	}
	if (modalContainer.querySelector('.rhizome-prompt-form')) return 'prompt';
	const promptInput = modalContainer.querySelector<HTMLInputElement>('.prompt-input');
	if (promptInput && modalContainer.querySelector('.prompt-results')) return 'templatePicker';
	if (
		modalContainer.querySelector(
			'.rhizome-template-error-summary, .rhizome-template-error-block',
		)
	) {
		return 'templateError';
	}
	if (title === 'Diagnostic logging is enabled') return 'diagnosticsLogging';
	return 'unknown';
}

function capturePromptFields(modalContainer: HTMLElement): BddPromptFieldSnapshot[] {
	return Array.from(modalContainer.querySelectorAll<HTMLElement>('.rhizome-prompt-row')).map(
		(row) => {
			const type = row.getAttribute('data-rhizome-prompt-type') ?? 'text';
			let value = '';
			if (type === 'checkbox') {
				value = String(
					Boolean(
						row.querySelector('.checkbox-container')?.classList.contains('is-enabled'),
					),
				);
			} else if (type === 'multiline') {
				value = row.querySelector<HTMLTextAreaElement>('textarea')?.value ?? '';
			} else {
				value = row.querySelector<HTMLInputElement>('input')?.value ?? '';
			}
			const errEl = row.querySelector<HTMLElement>('.rhizome-prompt-field-error');
			return {
				path: row.getAttribute('data-rhizome-prompt-path') ?? '',
				label:
					row.getAttribute('data-rhizome-prompt-label') ??
					norm(row.querySelector('.setting-item-name')?.textContent),
				type,
				value,
				error: errEl ? norm(errEl.textContent) : null,
			};
		},
	);
}

function captureSuggestItems(
	modalContainer: HTMLElement,
	kind: BddModalKind,
): BddSuggestItemSnapshot[] {
	const selector =
		kind === 'suggestMultiple'
			? '.rhizome-suggest-multi-item'
			: '.prompt-results .suggestion-item';
	return Array.from(modalContainer.querySelectorAll<HTMLElement>(selector)).map((el) => {
		const titleEl = el.querySelector<HTMLElement>('.rhizome-suggest-title');
		const folderEl = el.querySelector<HTMLElement>('.rhizome-suggest-folder');
		return {
			title: titleEl ? norm(titleEl.textContent) : norm(el.textContent),
			folder: folderEl ? norm(folderEl.textContent) : null,
			checked: el.getAttribute('data-checked') === 'true',
			selected: el.classList.contains('is-selected'),
		};
	});
}

function checkObsidianCommandAvailable(app: App, commandId: string): boolean {
	const commandsMap = (
		app as unknown as {
			commands?: {
				commands?: Record<
					string,
					{
						checkCallback?: (checking: boolean) => boolean | void;
						editorCheckCallback?: (
							checking: boolean,
							ed: unknown,
							ctx: unknown,
						) => boolean | void;
						editorCallback?: unknown;
						callback?: unknown;
					}
				>;
			};
		}
	).commands?.commands;
	const cmd = commandsMap?.[commandId];
	if (!cmd) return false;
	if (typeof cmd.checkCallback === 'function') {
		return Boolean(cmd.checkCallback(true));
	}
	return typeof cmd.callback === 'function' || typeof cmd.editorCallback === 'function';
}

function captureUiOverlaysSnapshot(
	app: App,
	savedRhizomeFolder: string,
	checkedCommandAvailable?: boolean,
): BddUiOverlaysSnapshot {
	const modalContainer = getTopNonSettingsModal(app);
	let modal: BddModalSnapshot | null = null;

	if (modalContainer) {
		const titleEl = modalContainer.querySelector<HTMLElement>('.modal-title');
		const title = titleEl ? norm(titleEl.textContent) || null : null;
		const promptInput = modalContainer.querySelector<HTMLInputElement>(
			'.prompt-input, .rhizome-suggest-multi-filter',
		);
		const kind = detectModalKind(modalContainer, title);

		const pickerItems = Array.from(
			modalContainer.querySelectorAll<HTMLElement>('.prompt-results .suggestion-item'),
		).map((itemEl) => {
			const t = itemEl.querySelector<HTMLElement>('.rhizome-template-picker-title');
			const f = itemEl.querySelector<HTMLElement>('.rhizome-template-picker-folder');
			const b = itemEl.querySelector<HTMLElement>('.rhizome-template-picker-badge');
			return {
				title: t ? norm(t.textContent) : norm(itemEl.textContent),
				folder: f ? norm(f.textContent) : null,
				badge: b ? norm(b.textContent) : null,
			};
		});

		const errSummaryEl = modalContainer.querySelector<HTMLElement>(
			'.rhizome-template-error-summary',
		);
		const selectEl = modalContainer.querySelector<HTMLSelectElement>(
			'select.dropdown:not(.is-measuring), select:not(.is-measuring)',
		);
		modal = {
			kind,
			title,
			placeholder: promptInput ? promptInput.placeholder : null,
			query: promptInput ? promptInput.value : null,
			pickerItems,
			promptFields: kind === 'prompt' ? capturePromptFields(modalContainer) : [],
			suggestItems:
				kind === 'suggestSingle' || kind === 'suggestMultiple'
					? captureSuggestItems(modalContainer, kind)
					: [],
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

	const editorSuggestOpen = es
		? typeof es.isShowingSuggestion === 'function'
			? Boolean(es.isShowingSuggestion())
			: Boolean(es.currentSuggest?.isOpen)
		: false;
	const suggestOpen = editorSuggestOpen || suggestItemEls.length > 0;

	const menuItems =
		typeof document !== 'undefined'
			? Array.from(document.querySelectorAll<HTMLElement>('.menu .menu-item'))
					.map((el) =>
						norm(el.querySelector('.menu-item-title')?.textContent ?? el.textContent),
					)
					.filter((t) => t.length > 0)
			: [];

	const notices =
		typeof document !== 'undefined'
			? Array.from(document.querySelectorAll<HTMLElement>('.notice'))
					.map((el) => norm(el.textContent))
					.filter((t) => t.length > 0)
			: [];

	return {
		modal,
		settings: captureSettingsUiSnapshot(app, savedRhizomeFolder),
		suggest: {
			isOpen: suggestOpen,
			items: suggestOpen ? suggestItemEls.map((el) => norm(el.textContent)) : [],
			selectedIndex: suggestOpen
				? suggestItemEls.findIndex((el) => el.classList.contains('is-selected'))
				: -1,
		},
		menuItems,
		notices,
		...(checkedCommandAvailable !== undefined ? { checkedCommandAvailable } : {}),
	};
}

export default defineProbe<BddUiOverlaysInput, BddUiOverlaysSnapshot>(async ({ app, input }) => {
	const plugin = requireDevRhizomePlugin(app);
	let checkedCommandAvailable: boolean | undefined;

	if (await tryExecuteSettingsUiAction(app, plugin, input)) {
		// Handled by settings UI helper.
	} else if (input.action === 'checkCommand') {
		checkedCommandAvailable = checkObsidianCommandAvailable(app, input.commandId);
	} else if (input.action === 'filterModalPicker' || input.action === 'filterSuggestModal') {
		const filterInput = getTopNonSettingsModal(app)?.querySelector<HTMLInputElement>(
			'.prompt-input, .rhizome-suggest-multi-filter',
		);
		if (!filterInput) {
			throw new ProbeError('OVERLAY_NOT_OPEN', 'Modal filter input is not currently open.');
		}
		filterInput.value = input.query;
		filterInput.dispatchEvent(new Event('input', { bubbles: true }));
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
									el.querySelector('.rhizome-suggest-title')?.textContent ??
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
	} else if (input.action === 'setPromptField') {
		const modal = getTopNonSettingsModal(app);
		const rows = modal
			? Array.from(modal.querySelectorAll<HTMLElement>('.rhizome-prompt-row'))
			: [];
		const row = rows.find(
			(r) =>
				r.getAttribute('data-rhizome-prompt-path') === input.field ||
				r.getAttribute('data-rhizome-prompt-label') === input.field,
		);
		if (!row) {
			throw new ProbeError('INVALID_INPUT', `Prompt field "${input.field}" not found.`);
		}
		const type = row.getAttribute('data-rhizome-prompt-type') ?? 'text';
		if (type === 'checkbox') {
			const toggleEl = row.querySelector<HTMLElement>('.checkbox-container');
			if (!toggleEl) throw new ProbeError('INVALID_INPUT', 'Checkbox toggle not found.');
			const desired = input.value === 'true';
			const current = toggleEl.classList.contains('is-enabled');
			if (desired !== current) toggleEl.click();
		} else if (type === 'multiline') {
			const ta = row.querySelector<HTMLTextAreaElement>('textarea');
			if (!ta) throw new ProbeError('INVALID_INPUT', 'Multiline textarea not found.');
			ta.value = input.value;
			ta.dispatchEvent(new Event('input', { bubbles: true }));
		} else {
			const inp = row.querySelector<HTMLInputElement>('input');
			if (!inp) throw new ProbeError('INVALID_INPUT', 'Prompt input not found.');
			inp.value = input.value;
			inp.dispatchEvent(new Event('input', { bubbles: true }));
		}
	} else if (input.action === 'chooseSuggestSingleItem') {
		const modal = getTopNonSettingsModal(app);
		const items = modal
			? Array.from(modal.querySelectorAll<HTMLElement>('.prompt-results .suggestion-item'))
			: [];
		const target = items.find(
			(el) =>
				norm(el.querySelector('.rhizome-suggest-title')?.textContent ?? el.textContent) ===
				input.title,
		);
		if (!target) {
			throw new ProbeError(
				'INVALID_INPUT',
				`Suggest item "${input.title}" not found in single-select modal.`,
			);
		}
		target.click();
	} else if (input.action === 'toggleSuggestMultiItem') {
		const modal = getTopNonSettingsModal(app);
		const items = modal
			? Array.from(modal.querySelectorAll<HTMLElement>('.rhizome-suggest-multi-item'))
			: [];
		const target = items.find(
			(el) =>
				norm(el.querySelector('.rhizome-suggest-title')?.textContent ?? el.textContent) ===
				input.title,
		);
		if (!target) {
			throw new ProbeError(
				'INVALID_INPUT',
				`Suggest item "${input.title}" not found in multi-select modal.`,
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
		if (typeof document !== 'undefined') {
			(document.activeElement as HTMLElement | null)?.blur?.();
			for (const el of Array.from(
				document.querySelectorAll<HTMLElement>('.suggestion-container'),
			)) {
				el.remove();
			}
		}
	} else if (input.action === 'openEditorContextMenu') {
		if (typeof document !== 'undefined') {
			for (const el of Array.from(document.querySelectorAll<HTMLElement>('.menu'))) {
				el.remove();
			}
		}
		const leaf = findScenarioLeafForPath(app, input.path);
		const view = leaf?.view as {
			editor?: unknown;
			containerEl?: HTMLElement;
		} | null;
		const cmContent = view?.containerEl?.querySelector<HTMLElement>('.cm-content');
		if (!leaf || !view?.editor || !cmContent) {
			throw new ProbeError(
				'INVALID_INPUT',
				`No open Markdown editor for scenario path "${input.path}".`,
			);
		}
		const cfgVault = app.vault as unknown as {
			getConfig?: (k: string) => unknown;
			setConfig?: (k: string, v: unknown) => void;
		};
		const prevNative = cfgVault.getConfig?.('nativeMenus');
		cfgVault.setConfig?.('nativeMenus', false);
		try {
			const cm = (
				view.editor as {
					cm?: {
						state?: { selection?: { main?: { head?: number } } };
						coordsAtPos?: (
							pos: number,
						) => { left: number; right: number; top: number; bottom: number } | null;
					};
				}
			).cm;
			const head = cm?.state?.selection?.main?.head ?? 0;
			const coords = cm?.coordsAtPos?.(head) ?? null;
			const rect = cmContent.getBoundingClientRect();
			const cx = coords
				? Math.round((coords.left + coords.right) / 2)
				: Math.round(rect.left + 12);
			const cy = coords
				? Math.round((coords.top + coords.bottom) / 2)
				: Math.round(rect.top + 12);
			cmContent.dispatchEvent(
				new MouseEvent('contextmenu', {
					bubbles: true,
					cancelable: true,
					button: 2,
					buttons: 2,
					clientX: cx,
					clientY: cy,
				}),
			);
		} finally {
			cfgVault.setConfig?.('nativeMenus', prevNative);
		}
	} else if (input.action === 'clickContextMenuItem') {
		const items =
			typeof document !== 'undefined'
				? Array.from(document.querySelectorAll<HTMLElement>('.menu .menu-item'))
				: [];
		const match = items.find(
			(el) =>
				norm(el.querySelector('.menu-item-title')?.textContent ?? el.textContent) ===
				input.title,
		);
		if (!match) {
			throw new ProbeError(
				'OVERLAY_NOT_OPEN',
				`Context menu item "${input.title}" not found.`,
			);
		}
		match.click();
	} else if (input.action === 'dismissContextMenu') {
		if (typeof document !== 'undefined') {
			for (const el of Array.from(document.querySelectorAll<HTMLElement>('.menu'))) {
				el.remove();
			}
		}
	} else if (input.action !== 'inspect') {
		throw new ProbeError(
			'INVALID_INPUT',
			`Unsupported overlay action: ${JSON.stringify(input)}`,
		);
	}

	if (
		typeof window !== 'undefined' &&
		input.action !== 'inspect' &&
		input.action !== 'checkCommand'
	) {
		await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
	}
	await plugin.devFlushAndSettle();
	markAnyOpenedTestLeaves(app);

	return captureUiOverlaysSnapshot(app, plugin.settings.rhizomeFolder, checkedCommandAvailable);
});
