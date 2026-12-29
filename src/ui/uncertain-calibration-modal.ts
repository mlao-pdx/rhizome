import { type App, Modal, Notice } from 'obsidian';
import {
	CALIBRATION_FACTOID_COUNT,
	type CalibrationAnswerInput,
	type CalibrationFactoid,
	type CalibrationHistoryState,
	createEmptyCalibrationHistory,
	drawCalibrationRound,
	type RandomValuesProvider,
	scoreCalibrationRound,
	validateCalibrationEntryPair,
} from '@core/uncertain';
import {
	loadVaultCalibrationHistory,
	renderCalibrationResultsView,
	saveVaultCalibrationHistory,
} from './calibration-results-view';

interface QuestionRowControls {
	readonly rowEl: HTMLElement;
	readonly lowInput: HTMLInputElement;
	readonly highInput: HTMLInputElement;
	readonly errorEl: HTMLElement;
}

/**
 * Interactive 10-question 90% confidence interval calibration trainer modal backed by a curated
 * 200-factoid offline deck and vault-scoped `app.loadLocalStorage` / `app.saveLocalStorage`.
 */
export class UncertainCalibrationModal extends Modal {
	private readonly randomValues: RandomValuesProvider | undefined;
	private history: CalibrationHistoryState;
	private activeQuestions: readonly CalibrationFactoid[] = [];
	private rowControls: QuestionRowControls[] = [];
	private closed = false;

	public constructor(app: App, options?: { readonly randomValues?: RandomValuesProvider }) {
		super(app);
		this.randomValues = options?.randomValues;
		this.history = loadVaultCalibrationHistory(app);
	}

	public override onOpen(): void {
		this.closed = false;
		this.setTitle('Calibrate 90% range estimation');
		this.modalEl?.classList?.add('rhizome-calibration-modal');
		this.startNewRound();
	}

	public override onClose(): void {
		this.closed = true;
		this.rowControls = [];
		this.contentEl.empty();
	}

	private startNewRound(): void {
		const draw = drawCalibrationRound(
			this.history,
			this.randomValues ? { randomValues: this.randomValues } : undefined,
		);
		this.history = draw.baseHistory;
		this.activeQuestions = draw.questions;
		this.renderQuizForm(draw.deckWasReset);
	}

	private renderQuizForm(deckWasReset: boolean): void {
		const { contentEl } = this;
		contentEl.empty();
		this.rowControls = [];

		const introEl = contentEl.createDiv({ cls: 'rhizome-calibration-intro' });
		introEl.createEl('p', {
			text:
				'For each question below, enter whole-number Low and High bounds so the true value has a 90% chance of landing inside your range ' +
				'(only a 1-in-20 surprise below Low, and 1-in-20 above High). Decimals round to the nearest whole number; do not look answers up — wide ranges on unfamiliar topics are expected.',
		});

		if (this.history.rounds.length > 0 || deckWasReset) {
			let rHits = 0;
			let rTotal = 0;
			for (const r of this.history.rounds) {
				rHits += r.hits;
				rTotal += r.total;
			}
			const pct = rTotal > 0 ? Math.round((rHits / rTotal) * 100) : 0;
			const statusParts: string[] = [];
			if (rTotal > 0) {
				statusParts.push(
					`Prior rounds: ${String(rHits)} / ${String(rTotal)} (${String(pct)}%)`,
				);
			}
			statusParts.push(
				`Seen ${String(this.history.seenIds.length)} of ${String(CALIBRATION_FACTOID_COUNT)} questions`,
			);
			if (deckWasReset) {
				statusParts.push('All 200 questions seen — reshuffled deck');
			}
			introEl.createDiv({
				cls: 'rhizome-calibration-progress-pill',
				text: statusParts.join(' · '),
			});
		}

		const formEl = contentEl.createEl('form', {
			cls: 'rhizome-calibration-form',
			attr: { novalidate: 'novalidate' },
		});
		formEl.addEventListener('submit', (evt) => {
			evt.preventDefault();
			this.tryScoreRound();
		});
		formEl.addEventListener('keydown', (ke) => {
			if ((ke.metaKey || ke.ctrlKey) && ke.key === 'Enter') {
				ke.preventDefault();
				ke.stopPropagation();
				this.tryScoreRound();
			}
		});

		const listEl = formEl.createDiv({ cls: 'rhizome-calibration-questions' });
		this.activeQuestions.forEach((factoid, idx) => {
			const rowEl = listEl.createDiv({ cls: 'rhizome-calibration-question-row' });
			const labelRow = rowEl.createDiv({ cls: 'rhizome-calibration-question-header' });
			labelRow.createSpan({
				cls: 'rhizome-calibration-question-num',
				text: `${String(idx + 1)}.`,
			});
			labelRow.createSpan({
				cls: 'rhizome-calibration-question-text',
				text: factoid.question,
			});
			labelRow.createSpan({
				cls: 'rhizome-calibration-question-unit',
				text: `(${factoid.unit})`,
			});

			const inputsRow = rowEl.createDiv({ cls: 'rhizome-calibration-inputs-row' });
			const lowInput = inputsRow.createEl('input', {
				cls: 'rhizome-calibration-input',
				attr: {
					type: 'text',
					inputmode: 'numeric',
					placeholder: 'Low (P5)',
					'aria-label': `Question ${String(idx + 1)} low estimate (${factoid.unit})`,
				},
			});
			inputsRow.createSpan({ cls: 'rhizome-calibration-dots', text: '..' });
			const highInput = inputsRow.createEl('input', {
				cls: 'rhizome-calibration-input',
				attr: {
					type: 'text',
					inputmode: 'numeric',
					placeholder: 'High (P95)',
					'aria-label': `Question ${String(idx + 1)} high estimate (${factoid.unit})`,
				},
			});

			const errorEl = rowEl.createDiv({ cls: 'rhizome-prompt-field-error' });
			errorEl.hidden = true;

			const clearRowError = (): void => {
				rowEl.classList.remove('is-invalid');
				errorEl.textContent = '';
				errorEl.hidden = true;
			};
			lowInput.addEventListener('input', clearRowError);
			highInput.addEventListener('input', clearRowError);

			this.rowControls.push({ rowEl, lowInput, highInput, errorEl });
		});

		const actionsEl = formEl.createDiv({ cls: 'rhizome-calibration-actions' });
		if (this.history.rounds.length > 0 || this.history.seenIds.length > 0) {
			const resetBtn = actionsEl.createEl('button', {
				cls: 'rhizome-calibration-reset-btn',
				text: 'Reset progress',
				attr: { type: 'button' },
			});
			resetBtn.addEventListener('click', () => this.resetAllProgress());
		} else {
			actionsEl.createDiv();
		}

		const rightBtns = actionsEl.createDiv({ cls: 'rhizome-calibration-actions-right' });
		const cancelBtn = rightBtns.createEl('button', {
			text: 'Cancel',
			attr: { type: 'button' },
		});
		cancelBtn.addEventListener('click', () => this.close());

		rightBtns.createEl('button', {
			cls: 'mod-cta',
			text: 'Score 10 answers',
			attr: { type: 'submit' },
		});

		const firstInput = this.rowControls[0]?.lowInput;
		if (firstInput && typeof firstInput.focus === 'function') {
			firstInput.focus();
			if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
				window.setTimeout(() => {
					if (!this.closed && typeof firstInput.focus === 'function') firstInput.focus();
				}, 0);
			}
		}
	}

	private tryScoreRound(): void {
		let firstInvalid: QuestionRowControls | null = null;
		const answers: CalibrationAnswerInput[] = [];

		for (let i = 0; i < this.activeQuestions.length; i++) {
			const q = this.activeQuestions[i]!;
			const ctrl = this.rowControls[i]!;
			const check = validateCalibrationEntryPair(ctrl.lowInput.value, ctrl.highInput.value);
			if (!check.ok) {
				ctrl.rowEl.classList.add('is-invalid');
				ctrl.errorEl.textContent = check.error;
				ctrl.errorEl.hidden = false;
				if (!firstInvalid) firstInvalid = ctrl;
			} else {
				ctrl.rowEl.classList.remove('is-invalid');
				ctrl.errorEl.textContent = '';
				ctrl.errorEl.hidden = true;
			}
			answers.push({
				factoidId: q.id,
				lowRaw: ctrl.lowInput.value,
				highRaw: ctrl.highInput.value,
			});
		}

		if (firstInvalid) {
			const target =
				firstInvalid.lowInput.value.trim().length === 0
					? firstInvalid.lowInput
					: firstInvalid.highInput;
			if (typeof target.focus === 'function') target.focus();
			return;
		}

		const scored = scoreCalibrationRound(this.activeQuestions, answers, this.history);
		if (!scored.ok) {
			const badCtrl = this.rowControls[scored.invalidIndex];
			if (badCtrl) {
				badCtrl.rowEl.classList.add('is-invalid');
				badCtrl.errorEl.textContent = scored.error;
				badCtrl.errorEl.hidden = false;
			}
			return;
		}

		this.history = scored.result.nextState;
		saveVaultCalibrationHistory(this.app, this.history);

		renderCalibrationResultsView(this.contentEl, scored.result, {
			onNextRound: () => this.startNewRound(),
			onResetProgress: () => this.resetAllProgress(),
			onClose: () => this.close(),
		});
	}

	private resetAllProgress(): void {
		this.history = createEmptyCalibrationHistory();
		saveVaultCalibrationHistory(this.app, null);
		new Notice('Cleared 90% calibration history and reshuffled all 200 questions.');
		this.startNewRound();
	}
}
