import { type App, Modal, Setting } from 'obsidian';
import { renderUncertainDropForOutput } from '@core/templates';
import {
	type BuilderInflatedDrop,
	createEmptyUncertainBuilderDraft,
	evaluateUncertainBuilderDraft,
	formatUncertainInsertionForContext,
	type UncertainBuilderDraft,
	type UncertainBuilderKind,
} from '@core/uncertain';

export interface UncertainRangeModalOptions {
	readonly initialDraft?: UncertainBuilderDraft;
	readonly isEditingExisting?: boolean;
	readonly wrapInLozenge?: boolean;
	readonly isTableRow?: boolean;
	readonly timeZone?: string;
	readonly onSubmit: (literal: string) => void;
	readonly onOpenCalibrationTrainer?: () => void;
}

type KindPlaceholders = {
	readonly low: string;
	readonly high: string;
	readonly likely: string;
	readonly min: string;
	readonly max: string;
};

const KIND_PLACEHOLDERS: Readonly<Record<UncertainBuilderKind, KindPlaceholders>> = Object.freeze({
	number: { low: '10', high: '30', likely: 'Optional peak (e.g. 16)', min: '0', max: '' },
	percent: {
		low: '10%',
		high: '35%',
		likely: 'Optional peak (e.g. 18%)',
		min: '0%',
		max: '100%',
	},
	duration: { low: '3d', high: '12d', likely: 'Optional peak (e.g. 5d)', min: '0d', max: '' },
	date: { low: '2027-03-01', high: '2027-03-25', likely: 'YYYY-MM-DD', min: '', max: '' },
	probability: { low: '75%', high: '', likely: '', min: '', max: '' },
});

const LOW_SURPRISE_DESC =
	'What value would you be surprised to see the result fall below? Aim for only a 1-in-20 chance of that.';
const HIGH_SURPRISE_DESC =
	'What value would you be surprised to see the result go above? Again, aim for only a 1-in-20 chance.';

function renderTrustedPreviewBadge(parentEl: HTMLElement, html: string): void {
	parentEl.empty();
	if (!html || typeof DOMParser === 'undefined') return;
	const doc = new DOMParser().parseFromString(html, 'text/html');
	const badge = doc.body.firstElementChild;
	const targetDoc = parentEl.ownerDocument ?? activeDocument;
	if (badge && targetDoc) parentEl.appendChild(targetDoc.importNode(badge, true));
}

/**
 * Guided modal for authoring or editing a calibrated `~...~` uncertain range or event probability,
 * ordering Low (`P5`) and High (`P95`) first to prevent midpoint anchoring, keeping Peak optional,
 * and placing Hard limits (`min|` / `|max`) inside an expandable physical-bounds section.
 */
export class UncertainRangeModal extends Modal {
	private readonly opts: UncertainRangeModalOptions;
	private draft: UncertainBuilderDraft;
	private lowNameEl!: HTMLElement;
	private lowDescEl!: HTMLElement;
	private lowInputEl!: HTMLInputElement;
	private highRowEl!: HTMLElement;
	private highInputEl!: HTMLInputElement;
	private likelyRowEl!: HTMLElement;
	private likelyInputEl!: HTMLInputElement;
	private hardDetailsEl!: HTMLDetailsElement;
	private minInputEl!: HTMLInputElement;
	private maxInputEl!: HTMLInputElement;
	private previewCodeEl!: HTMLElement;
	private previewBadgeHostEl!: HTMLElement;
	private previewSummaryEl!: HTMLElement;
	private errorEl!: HTMLElement;
	private submitBtnEl!: HTMLButtonElement;
	private closed = false;

	public constructor(app: App, opts: UncertainRangeModalOptions) {
		super(app);
		this.opts = opts;
		this.draft = opts.initialDraft ?? createEmptyUncertainBuilderDraft('number');
	}

	public override onOpen(): void {
		this.closed = false;
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle(
			this.opts.isEditingExisting ? 'Edit uncertain range' : 'Insert uncertain range',
		);
		this.modalEl?.classList?.add('rhizome-uncertain-builder-modal');

		const formEl = contentEl.createEl('form', {
			cls: 'rhizome-prompt-form rhizome-uncertain-builder-form',
			attr: { novalidate: 'novalidate' },
		});
		formEl.addEventListener('submit', (evt) => {
			evt.preventDefault();
			this.trySubmit();
		});
		formEl.addEventListener('keydown', (ke) => {
			if ((ke.metaKey || ke.ctrlKey) && ke.key === 'Enter') {
				ke.preventDefault();
				ke.stopPropagation();
				this.trySubmit();
			}
		});

		new Setting(formEl)
			.setName('Value type')
			.setDesc('Choose the kind of uncertain value to build.')
			.addDropdown((dd) => {
				dd.addOption('number', 'Number (~10, 30~)')
					.addOption('duration', 'Duration (~3d, 12d~)')
					.addOption('percent', 'Percentage (~10%, 35%~)')
					.addOption('date', 'ISO date (~2027-03-01, 2027-03-25~)')
					.addOption('probability', 'Yes/no probability (~75%~)')
					.setValue(this.draft.kind)
					.onChange((val) => {
						this.draft = { ...this.draft, kind: val as UncertainBuilderKind };
						this.syncModeVisibilityAndPlaceholders();
						this.refreshPreview();
					});
			});

		const lowSetting = new Setting(formEl)
			.setName('Low estimate (P5)')
			.setDesc(LOW_SURPRISE_DESC)
			.addText((txt) => {
				this.lowInputEl = txt.inputEl;
				txt.setValue(this.draft.lowRaw).onChange((v) => {
					this.draft = { ...this.draft, lowRaw: v };
					this.refreshPreview();
				});
			});
		this.lowNameEl = lowSetting.nameEl;
		this.lowDescEl = lowSetting.descEl;

		const highSetting = new Setting(formEl)
			.setName('High estimate (P95)')
			.setDesc(HIGH_SURPRISE_DESC)
			.addText((txt) => {
				this.highInputEl = txt.inputEl;
				txt.setValue(this.draft.highRaw).onChange((v) => {
					this.draft = { ...this.draft, highRaw: v };
					this.refreshPreview();
				});
			});
		this.highRowEl = highSetting.settingEl;

		const likelySetting = new Setting(formEl)
			.setName('Peak / most common outcome (optional)')
			.setDesc(
				'Leave blank when your 90% range is balanced around its middle. Fill in only when routine outcomes cluster closer to one end.',
			)
			.addText((txt) => {
				this.likelyInputEl = txt.inputEl;
				txt.setValue(this.draft.likelyRaw).onChange((v) => {
					this.draft = { ...this.draft, likelyRaw: v };
					this.refreshPreview();
				});
			});
		this.likelyRowEl = likelySetting.settingEl;

		this.buildHardLimitsSection(formEl);
		this.buildPreviewAndFooter(formEl);
		this.syncModeVisibilityAndPlaceholders();
		this.refreshPreview();

		this.lowInputEl.focus();
		if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
			window.setTimeout(() => {
				if (!this.closed) this.lowInputEl.focus();
			}, 0);
		}
	}

	public override onClose(): void {
		this.closed = true;
		this.contentEl.empty();
	}

	private buildHardLimitsSection(formEl: HTMLElement): void {
		this.hardDetailsEl = formEl.createEl('details', { cls: 'rhizome-uncertain-hard-limits' });
		if (this.draft.minRaw.trim().length > 0 || this.draft.maxRaw.trim().length > 0) {
			this.hardDetailsEl.open = true;
		}
		this.hardDetailsEl.createEl('summary', {
			cls: 'rhizome-uncertain-hard-summary',
			text: 'Hard limits (optional)',
		});
		const hardBodyEl = this.hardDetailsEl.createDiv({ cls: 'rhizome-uncertain-hard-body' });
		hardBodyEl.createEl('p', {
			cls: 'rhizome-uncertain-hard-intro',
			text:
				'Only set a hard minimum or maximum when crossing that boundary is physically or logically impossible ' +
				'(such as 0 when duration or count cannot be negative, or 100% for a completion share). Leave blank for normal tail room.',
		});
		new Setting(hardBodyEl)
			.setName('Hard minimum (min|)')
			.setDesc('Impossible to fall below this floor.')
			.addText((txt) => {
				this.minInputEl = txt.inputEl;
				txt.setValue(this.draft.minRaw).onChange((v) => {
					this.draft = { ...this.draft, minRaw: v };
					this.refreshPreview();
				});
			});
		new Setting(hardBodyEl)
			.setName('Hard maximum (|max)')
			.setDesc('Impossible to exceed this ceiling.')
			.addText((txt) => {
				this.maxInputEl = txt.inputEl;
				txt.setValue(this.draft.maxRaw).onChange((v) => {
					this.draft = { ...this.draft, maxRaw: v };
					this.refreshPreview();
				});
			});
	}

	private buildPreviewAndFooter(formEl: HTMLElement): void {
		const previewCard = formEl.createDiv({ cls: 'rhizome-uncertain-preview-card' });
		const previewTop = previewCard.createDiv({ cls: 'rhizome-uncertain-preview-top' });
		this.previewCodeEl = previewTop.createEl('code', { cls: 'rhizome-uncertain-preview-code' });
		this.previewBadgeHostEl = previewTop.createSpan({ cls: 'rhizome-uncertain-preview-badge' });
		this.previewSummaryEl = previewCard.createDiv({ cls: 'rhizome-uncertain-preview-summary' });
		this.errorEl = previewCard.createDiv({ cls: 'rhizome-prompt-field-error' });

		const scopeFooter = formEl.createDiv({ cls: 'rhizome-uncertain-scope-note' });
		scopeFooter.createSpan({
			text: 'For rough back-of-the-napkin planning — not professional financial, engineering, legal, or medical advice. ',
		});
		if (this.opts.onOpenCalibrationTrainer) {
			const link = scopeFooter.createEl('a', {
				cls: 'rhizome-uncertain-trainer-link',
				text: 'Practice 90% calibration',
				attr: { href: '#' },
			});
			link.addEventListener('click', (evt) => {
				evt.preventDefault();
				this.close();
				this.opts.onOpenCalibrationTrainer?.();
			});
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
			.addButton((btn) => {
				this.submitBtnEl = btn.buttonEl;
				btn.setButtonText(this.opts.isEditingExisting ? 'Update' : 'Insert')
					.setCta()
					.onClick((evt) => {
						evt?.preventDefault?.();
						this.trySubmit();
					});
			});
	}

	private syncModeVisibilityAndPlaceholders(): void {
		const isProb = this.draft.kind === 'probability';
		const ph = KIND_PLACEHOLDERS[this.draft.kind];
		this.lowNameEl.textContent = isProb ? 'Event probability' : 'Low estimate (P5)';
		this.lowDescEl.textContent = isProb
			? 'Chance (0% to 100%) that this yes/no event happens.'
			: LOW_SURPRISE_DESC;
		this.lowInputEl.placeholder = ph.low;
		this.highInputEl.placeholder = ph.high;
		this.likelyInputEl.placeholder = ph.likely;
		this.minInputEl.placeholder = ph.min;
		this.maxInputEl.placeholder = ph.max;
		this.highRowEl.hidden = isProb;
		this.likelyRowEl.hidden = isProb;
		this.hardDetailsEl.hidden = isProb;
	}

	private evaluateCurrent() {
		const timeZone = this.opts.timeZone ?? 'UTC';
		return evaluateUncertainBuilderDraft(this.draft, {
			timeZone,
			renderPreviewHtml: (drop: BuilderInflatedDrop) =>
				renderUncertainDropForOutput(drop, true),
		});
	}

	private refreshPreview(): void {
		const res = this.evaluateCurrent();
		const fmtOpts = {
			wrapInLozenge: Boolean(this.opts.wrapInLozenge),
			isTableRow: Boolean(this.opts.isTableRow),
		};
		if (res.ok) {
			this.previewCodeEl.textContent = formatUncertainInsertionForContext(
				res.literal,
				fmtOpts,
			);
			renderTrustedPreviewBadge(this.previewBadgeHostEl, res.previewHtml);
			this.previewSummaryEl.textContent = res.summaryText;
			this.errorEl.textContent = '';
			this.errorEl.hidden = true;
			this.submitBtnEl.disabled = false;
			return;
		}
		this.previewCodeEl.textContent = formatUncertainInsertionForContext('~low, high~', fmtOpts);
		this.previewBadgeHostEl.empty();
		this.previewSummaryEl.textContent = res.empty
			? 'Enter Low and High bounds above to preview your calibrated 90% curve.'
			: '';
		this.errorEl.textContent = !res.empty && res.error ? res.error : '';
		this.errorEl.hidden = Boolean(res.empty || !res.error);
		this.submitBtnEl.disabled = true;
	}

	private trySubmit(): void {
		const res = this.evaluateCurrent();
		if (!res.ok) {
			if (res.error) {
				this.errorEl.textContent = res.error;
				this.errorEl.hidden = false;
			}
			return;
		}
		this.close();
		this.opts.onSubmit(res.literal);
	}
}
