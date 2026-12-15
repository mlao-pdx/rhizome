import { type App, Modal, Setting } from 'obsidian';
import type {
	PromptFieldDescriptor,
	PromptModalResult,
	PromptScalarValue,
} from '@ports/interactive-input-port';

const EXPLICIT_SECONDS_DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/;
const FINITE_DECIMAL_INPUT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

interface BoundPromptFieldControl {
	readonly descriptor: PromptFieldDescriptor;
	readonly readAndValidate: () =>
		{ readonly ok: true; readonly value: PromptScalarValue } | { readonly ok: false };
	readonly focus: () => void;
}

function hasBadInputValidity(el: { readonly validity?: { readonly badInput?: boolean } }): boolean {
	return el.validity?.badInput === true;
}

function focusElement(el: HTMLElement | null | undefined, selectText: boolean): void {
	if (!el) return;
	if (typeof el.focus === 'function') el.focus();
	if (selectText) {
		const selectable = el as { select?: () => void };
		if (typeof selectable.select === 'function') selectable.select();
	}
}

/**
 * Obsidian modal presenting all unskipped scalar fields of a single `{% prompt %}` tag in one form.
 */
export class PromptModal extends Modal {
	private readonly fields: readonly PromptFieldDescriptor[];
	private readonly resolveResult: (result: PromptModalResult) => void;
	private readonly controls: BoundPromptFieldControl[] = [];
	private settled = false;

	public constructor(
		app: App,
		fields: readonly PromptFieldDescriptor[],
		resolveResult: (result: PromptModalResult) => void,
	) {
		super(app);
		this.fields = fields;
		this.resolveResult = resolveResult;
	}

	public override onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.controls.length = 0;
		this.setTitle('Template inputs');
		this.modalEl?.classList?.add('rhizome-prompt-modal');

		const formEl = contentEl.createEl('form', {
			cls: 'rhizome-prompt-form',
			attr: { novalidate: 'novalidate' },
		});
		formEl.addEventListener('submit', (evt) => {
			evt.preventDefault();
			this.trySubmit();
		});
		formEl.addEventListener('keydown', (ke) => {
			if (ke.key === 'Escape') {
				ke.preventDefault();
				ke.stopPropagation();
				this.close();
				return;
			}
			if ((ke.metaKey || ke.ctrlKey) && ke.key === 'Enter') {
				ke.preventDefault();
				ke.stopPropagation();
				this.trySubmit();
			}
		});

		let firstTextControl: HTMLElement | null = null;
		let firstControlEl: HTMLElement | null = null;

		for (let i = 0; i < this.fields.length; i++) {
			const field = this.fields[i]!;
			const built = this.renderFieldRow(formEl, field);
			this.controls.push(built.control);
			if (i === 0) {
				firstControlEl = built.inputEl;
				if (field.type === 'text' || field.type === 'multiline') {
					firstTextControl = built.inputEl;
				}
			}
		}

		const footerSetting = new Setting(formEl);
		footerSetting.settingEl.classList.add('rhizome-prompt-actions');
		footerSetting
			.addButton((btn) =>
				btn.setButtonText('Cancel').onClick((evt) => {
					evt?.preventDefault?.();
					this.close();
				}),
			)
			.addButton((btn) =>
				btn
					.setButtonText('Submit')
					.setCta()
					.onClick((evt) => {
						evt?.preventDefault?.();
						this.trySubmit();
					}),
			);

		const targetFocus = firstTextControl ?? firstControlEl;
		const shouldSelect = firstTextControl !== null && this.fields[0]?.type === 'text';
		focusElement(targetFocus, shouldSelect);
		if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
			window.setTimeout(() => {
				if (this.settled) return;
				focusElement(targetFocus, shouldSelect);
			}, 0);
		}
	}

	public override onClose(): void {
		this.contentEl.empty();
		if (!this.settled) {
			this.settled = true;
			this.resolveResult({ cancelled: true });
		}
	}

	private trySubmit(): void {
		if (this.settled) return;
		const values: PromptScalarValue[] = [];
		let firstInvalid: BoundPromptFieldControl | null = null;

		for (const ctrl of this.controls) {
			const checked = ctrl.readAndValidate();
			if (!checked.ok) {
				firstInvalid ??= ctrl;
			} else {
				values.push(checked.value);
			}
		}
		if (firstInvalid !== null) {
			firstInvalid.focus();
			return;
		}

		this.settled = true;
		const frozenValues = Object.freeze(values);
		this.close();
		this.resolveResult({ cancelled: false, values: frozenValues });
	}

	private renderFieldRow(
		formEl: HTMLElement,
		field: PromptFieldDescriptor,
	): { readonly control: BoundPromptFieldControl; readonly inputEl: HTMLElement | null } {
		const setting = new Setting(formEl).setName(field.label);
		setting.settingEl.classList.add('rhizome-prompt-row');
		setting.settingEl.setAttribute('data-rhizome-prompt-path', field.canonicalPath);
		setting.settingEl.setAttribute('data-rhizome-prompt-type', field.type);
		setting.settingEl.setAttribute('data-rhizome-prompt-label', field.label);

		let errorEl: HTMLElement | null = null;
		const clearError = (): void => {
			setting.settingEl.classList.remove('is-invalid');
			if (errorEl) {
				errorEl.parentElement?.removeChild(errorEl);
				errorEl = null;
			}
		};
		const showError = (message: string): void => {
			setting.settingEl.classList.add('is-invalid');
			if (!errorEl) {
				errorEl = setting.settingEl.createDiv({
					cls: 'rhizome-prompt-field-error',
					text: message,
				});
			} else {
				errorEl.textContent = message;
			}
		};

		if (field.type === 'checkbox') {
			let current = field.defaultValue === true;
			let toggleEl: HTMLElement | null = null;
			setting.addToggle((toggle) => {
				toggle.setValue(current);
				toggleEl = toggle.toggleEl;
				toggle.onChange((val) => {
					current = Boolean(val);
				});
			});
			return {
				inputEl: toggleEl,
				control: {
					descriptor: field,
					readAndValidate: () => ({ ok: true, value: current }),
					focus: () => focusElement(toggleEl, false),
				},
			};
		}

		if (field.type === 'multiline') {
			setting.settingEl.classList.add('rhizome-prompt-row-multiline');
			const initial = typeof field.defaultValue === 'string' ? field.defaultValue : '';
			let textAreaEl: HTMLTextAreaElement | null = null;
			setting.addTextArea((ta) => {
				ta.setValue(initial);
				textAreaEl = ta.inputEl;
				ta.inputEl.rows = 4;
				ta.inputEl.setAttribute('rows', '4');
			});
			return {
				inputEl: textAreaEl,
				control: {
					descriptor: field,
					readAndValidate: () => ({ ok: true, value: textAreaEl?.value ?? '' }),
					focus: () => focusElement(textAreaEl, false),
				},
			};
		}

		let inputEl: HTMLInputElement | null = null;
		setting.addText((text) => {
			const el = text.inputEl;
			inputEl = el;
			el.addEventListener('input', () => clearError());
			el.addEventListener('keydown', (ke) => {
				if (ke.key === 'Enter' && !ke.shiftKey && !ke.isComposing) {
					ke.preventDefault();
					this.trySubmit();
				}
			});

			if (field.type === 'number') {
				el.type = 'number';
				el.setAttribute('type', 'number');
				el.step = 'any';
				el.setAttribute('step', 'any');
				text.setValue(
					typeof field.defaultValue === 'number' && Number.isFinite(field.defaultValue)
						? String(field.defaultValue)
						: '',
				);
			} else if (field.type === 'date') {
				el.type = 'date';
				el.setAttribute('type', 'date');
				el.max = '9999-12-31';
				el.setAttribute('max', '9999-12-31');
				text.setValue(typeof field.defaultValue === 'string' ? field.defaultValue : '');
			} else if (field.type === 'datetime') {
				const initVal = typeof field.defaultValue === 'string' ? field.defaultValue : '';
				const hasSeconds = EXPLICIT_SECONDS_DATETIME_RE.test(initVal);
				el.type = 'datetime-local';
				el.setAttribute('type', 'datetime-local');
				if (hasSeconds) {
					el.step = '1';
					el.setAttribute('step', '1');
					el.max = '9999-12-31T23:59:59';
					el.setAttribute('max', '9999-12-31T23:59:59');
				} else {
					el.max = '9999-12-31T23:59';
					el.setAttribute('max', '9999-12-31T23:59');
				}
				text.setValue(initVal);
			} else {
				el.type = 'text';
				el.setAttribute('type', 'text');
				text.setValue(typeof field.defaultValue === 'string' ? field.defaultValue : '');
			}
		});

		return {
			inputEl,
			control: {
				descriptor: field,
				focus: () => focusElement(inputEl, false),
				readAndValidate: () => {
					const el = inputEl;
					if (!el) return { ok: true, value: field.type === 'text' ? '' : null };
					const raw = el.value ?? '';
					if (field.type === 'text') {
						clearError();
						return { ok: true, value: raw };
					}
					if (field.type === 'number') {
						if (hasBadInputValidity(el)) {
							showError('Enter a valid number or leave blank.');
							return { ok: false };
						}
						const trimmed = raw.trim();
						if (trimmed.length === 0) {
							clearError();
							return { ok: true, value: null };
						}
						const parsed = Number(trimmed);
						if (!FINITE_DECIMAL_INPUT_RE.test(trimmed) || !Number.isFinite(parsed)) {
							showError('Enter a valid number or leave blank.');
							return { ok: false };
						}
						clearError();
						return { ok: true, value: parsed === 0 ? 0 : parsed };
					}
					if (hasBadInputValidity(el)) {
						showError(
							field.type === 'date'
								? 'Enter a valid date or leave blank.'
								: 'Enter a valid date and time or leave blank.',
						);
						return { ok: false };
					}
					const trimmed = raw.trim();
					clearError();
					return { ok: true, value: trimmed.length === 0 ? null : trimmed };
				},
			},
		};
	}
}
