import type { App } from 'obsidian';
import { ProbeError } from './probe-harness';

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

export type BddModalActionInput =
	| { readonly action: 'filterModalPicker'; readonly query: string }
	| { readonly action: 'chooseModalItem'; readonly title?: string; readonly index?: number }
	| { readonly action: 'setPromptField'; readonly field: string; readonly value: string }
	| { readonly action: 'filterSuggestModal'; readonly query: string }
	| { readonly action: 'chooseSuggestSingleItem'; readonly title: string }
	| { readonly action: 'toggleSuggestMultiItem'; readonly title: string }
	| { readonly action: 'setModalDropdown'; readonly value: string }
	| { readonly action: 'clickModalButton'; readonly buttonText: string }
	| { readonly action: 'dismissModal' };

export function normOverlayText(text: string | null | undefined): string {
	return (text ?? '').replace(/\s+/g, ' ').trim();
}

export function getTopNonSettingsModal(app: App): HTMLElement | null {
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
					normOverlayText(row.querySelector('.setting-item-name')?.textContent),
				type,
				value,
				error: errEl ? normOverlayText(errEl.textContent) : null,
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
			title: titleEl ? normOverlayText(titleEl.textContent) : normOverlayText(el.textContent),
			folder: folderEl ? normOverlayText(folderEl.textContent) : null,
			checked: el.getAttribute('data-checked') === 'true',
			selected: el.classList.contains('is-selected'),
		};
	});
}

export function captureTopModalSnapshot(app: App): BddModalSnapshot | null {
	const modalContainer = getTopNonSettingsModal(app);
	if (!modalContainer) return null;

	const titleEl = modalContainer.querySelector<HTMLElement>('.modal-title');
	const title = titleEl ? normOverlayText(titleEl.textContent) || null : null;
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
			title: t ? normOverlayText(t.textContent) : normOverlayText(itemEl.textContent),
			folder: f ? normOverlayText(f.textContent) : null,
			badge: b ? normOverlayText(b.textContent) : null,
		};
	});

	const errSummaryEl = modalContainer.querySelector<HTMLElement>(
		'.rhizome-template-error-summary',
	);
	const selectEl = modalContainer.querySelector<HTMLSelectElement>(
		'select.dropdown:not(.is-measuring), select:not(.is-measuring)',
	);
	return {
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
		errorSummary: errSummaryEl ? normOverlayText(errSummaryEl.textContent) : null,
		diagnosticCodes: Array.from(
			modalContainer.querySelectorAll<HTMLElement>('.cm-rhizome-tooltip-code'),
		).map((el) => normOverlayText(el.textContent)),
		issues: Array.from(
			modalContainer.querySelectorAll<HTMLElement>('.cm-rhizome-tooltip-issue'),
		).map((el) => normOverlayText(el.textContent)),
		locations: Array.from(
			modalContainer.querySelectorAll<HTMLElement>('.rhizome-template-error-location'),
		).map((el) => normOverlayText(el.textContent)),
		selectedDropdownValue: selectEl ? selectEl.value : null,
		buttons: Array.from(modalContainer.querySelectorAll<HTMLButtonElement>('button')).map((b) =>
			normOverlayText(b.textContent),
		),
	};
}

export function tryExecuteModalOverlayAction(
	app: App,
	input: { readonly action: string },
): boolean {
	if (input.action === 'filterModalPicker' || input.action === 'filterSuggestModal') {
		const act = input as Extract<
			BddModalActionInput,
			{ readonly action: 'filterModalPicker' | 'filterSuggestModal' }
		>;
		const filterInput = getTopNonSettingsModal(app)?.querySelector<HTMLInputElement>(
			'.prompt-input, .rhizome-suggest-multi-filter',
		);
		if (!filterInput) {
			throw new ProbeError('OVERLAY_NOT_OPEN', 'Modal filter input is not currently open.');
		}
		filterInput.value = act.query;
		filterInput.dispatchEvent(new Event('input', { bubbles: true }));
		return true;
	}
	if (input.action === 'chooseModalItem') {
		const act = input as Extract<BddModalActionInput, { readonly action: 'chooseModalItem' }>;
		const modal = getTopNonSettingsModal(app);
		const items = modal
			? Array.from(modal.querySelectorAll<HTMLElement>('.prompt-results .suggestion-item'))
			: [];
		if (!modal || items.length === 0) {
			throw new ProbeError('OVERLAY_NOT_OPEN', 'No selectable items in open modal picker.');
		}
		const target =
			act.title !== undefined
				? items.find(
						(el) =>
							normOverlayText(
								el.querySelector('.rhizome-template-picker-title')?.textContent ??
									el.querySelector('.rhizome-suggest-title')?.textContent ??
									el.textContent,
							) === act.title,
					)
				: items[act.index ?? 0];
		if (!target) {
			throw new ProbeError('INVALID_INPUT', `Modal item not found (${JSON.stringify(act)}).`);
		}
		target.click();
		return true;
	}
	if (input.action === 'setPromptField') {
		const act = input as Extract<BddModalActionInput, { readonly action: 'setPromptField' }>;
		const modal = getTopNonSettingsModal(app);
		const rows = modal
			? Array.from(modal.querySelectorAll<HTMLElement>('.rhizome-prompt-row'))
			: [];
		const row = rows.find(
			(r) =>
				r.getAttribute('data-rhizome-prompt-path') === act.field ||
				r.getAttribute('data-rhizome-prompt-label') === act.field,
		);
		if (!row) throw new ProbeError('INVALID_INPUT', `Prompt field "${act.field}" not found.`);
		const type = row.getAttribute('data-rhizome-prompt-type') ?? 'text';
		if (type === 'checkbox') {
			const toggleEl = row.querySelector<HTMLElement>('.checkbox-container');
			if (!toggleEl) throw new ProbeError('INVALID_INPUT', 'Checkbox toggle not found.');
			if ((act.value === 'true') !== toggleEl.classList.contains('is-enabled')) {
				toggleEl.click();
			}
		} else if (type === 'multiline') {
			const ta = row.querySelector<HTMLTextAreaElement>('textarea');
			if (!ta) throw new ProbeError('INVALID_INPUT', 'Multiline textarea not found.');
			ta.value = act.value;
			ta.dispatchEvent(new Event('input', { bubbles: true }));
		} else {
			const inp = row.querySelector<HTMLInputElement>('input');
			if (!inp) throw new ProbeError('INVALID_INPUT', 'Prompt input not found.');
			inp.value = act.value;
			inp.dispatchEvent(new Event('input', { bubbles: true }));
		}
		return true;
	}
	if (input.action === 'chooseSuggestSingleItem' || input.action === 'toggleSuggestMultiItem') {
		const act = input as Extract<
			BddModalActionInput,
			{ readonly action: 'chooseSuggestSingleItem' | 'toggleSuggestMultiItem' }
		>;
		const modal = getTopNonSettingsModal(app);
		const sel =
			act.action === 'chooseSuggestSingleItem'
				? '.prompt-results .suggestion-item'
				: '.rhizome-suggest-multi-item';
		const target = modal
			? Array.from(modal.querySelectorAll<HTMLElement>(sel)).find(
					(el) =>
						normOverlayText(
							el.querySelector('.rhizome-suggest-title')?.textContent ??
								el.textContent,
						) === act.title,
				)
			: undefined;
		if (!target) {
			throw new ProbeError('INVALID_INPUT', `Suggest item "${act.title}" not found.`);
		}
		target.click();
		return true;
	}
	if (input.action === 'setModalDropdown') {
		const act = input as Extract<BddModalActionInput, { readonly action: 'setModalDropdown' }>;
		const selectEl = getTopNonSettingsModal(app)?.querySelector<HTMLSelectElement>(
			'select.dropdown:not(.is-measuring), select:not(.is-measuring)',
		);
		if (!selectEl) throw new ProbeError('OVERLAY_NOT_OPEN', 'Modal has no dropdown control.');
		selectEl.value = act.value;
		selectEl.dispatchEvent(new Event('change', { bubbles: true }));
		return true;
	}
	if (input.action === 'clickModalButton') {
		const act = input as Extract<BddModalActionInput, { readonly action: 'clickModalButton' }>;
		const modal = getTopNonSettingsModal(app);
		const btn = modal
			? Array.from(modal.querySelectorAll<HTMLButtonElement>('button')).find(
					(b) => normOverlayText(b.textContent) === act.buttonText,
				)
			: undefined;
		if (!btn) throw new ProbeError('OVERLAY_NOT_OPEN', `Button "${act.buttonText}" not found.`);
		btn.click();
		return true;
	}
	if (input.action === 'dismissModal') {
		const modal = getTopNonSettingsModal(app);
		if (!modal) throw new ProbeError('OVERLAY_NOT_OPEN', 'No open modal to dismiss.');
		const closeBtn = modal.querySelector<HTMLElement>('.modal-close-button');
		const bgEl = modal.querySelector<HTMLElement>('.modal-bg');
		if (closeBtn) closeBtn.click();
		else if (bgEl) bgEl.click();
		else modal.remove();
		return true;
	}
	return false;
}
