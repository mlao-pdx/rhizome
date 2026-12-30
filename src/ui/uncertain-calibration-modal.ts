import { type App, Modal, Notice } from 'obsidian';
import {
	buildCalibrationDeckCatalog,
	type CalibrationAnswerInput,
	type CalibrationDeckCatalog,
	type CalibrationDeckOption,
	type CalibrationFactoid,
	type CalibrationHistoryState,
	createEmptyCalibrationHistory,
	DEFAULT_CALIBRATION_FILENAME,
	drawCalibrationRound,
	getAllCalibrationFactoids,
	type RandomValuesProvider,
	resolveSelectedCalibrationDeck,
	scoreCalibrationRound,
	validateCalibrationEntryPair,
} from '@core/uncertain';
import {
	loadVaultCalibrationHistory,
	renderCalibrationDeckToolbar,
	renderCalibrationProgressPill,
	renderCalibrationResultsView,
	saveVaultCalibrationHistory,
} from './calibration-results-view';

interface QuestionRowControls {
	readonly rowEl: HTMLElement;
	readonly lowInput: HTMLInputElement;
	readonly highInput: HTMLInputElement;
	readonly errorEl: HTMLElement;
}

export interface UncertainCalibrationModalOptions {
	readonly randomValues?: RandomValuesProvider;
	readonly catalog?: CalibrationDeckCatalog;
	readonly onCreateDefaultDeck?: () => Promise<
		| {
				readonly ok: true;
				readonly createdPath: string;
				readonly alreadyExisted: boolean;
				readonly catalog: CalibrationDeckCatalog;
		  }
		| { readonly ok: false; readonly error: string }
	>;
}

/**
 * Interactive 90% confidence interval calibration trainer modal backed by vault Markdown question
 * tables under `<rhizomeFolder>/calibration/` (falling back to the 200 built-in factoids) and
 * device-local `app.loadLocalStorage` / `app.saveLocalStorage`.
 */
export class UncertainCalibrationModal extends Modal {
	private readonly randomValues: RandomValuesProvider | undefined;
	private readonly onCreateDefaultDeck:
		UncertainCalibrationModalOptions['onCreateDefaultDeck'] | undefined;
	private catalog: CalibrationDeckCatalog;
	private activeDeck: CalibrationDeckOption;
	private history: CalibrationHistoryState;
	private activeQuestions: readonly CalibrationFactoid[] = [];
	private rowControls: QuestionRowControls[] = [];
	private creatingDefaultDeck = false;
	private closed = false;

	public constructor(app: App, options?: UncertainCalibrationModalOptions) {
		super(app);
		this.randomValues = options?.randomValues;
		this.onCreateDefaultDeck = options?.onCreateDefaultDeck;
		this.catalog =
			options?.catalog ?? buildCalibrationDeckCatalog([], getAllCalibrationFactoids());
		this.history = loadVaultCalibrationHistory(app);
		this.activeDeck = resolveSelectedCalibrationDeck(this.catalog, this.history.selectedDeckId);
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
		const draw = drawCalibrationRound(this.history, {
			deck: this.activeDeck.questions,
			...(this.randomValues ? { randomValues: this.randomValues } : {}),
		});
		this.history = draw.baseHistory;
		this.activeQuestions = draw.questions;
		this.renderQuizForm(draw.deckWasReset);
	}

	private switchDeck(nextDeckId: string): void {
		this.activeDeck = resolveSelectedCalibrationDeck(this.catalog, nextDeckId);
		this.history = Object.freeze({
			version: 2,
			seenKeys: this.history.seenKeys,
			rounds: this.history.rounds,
			selectedDeckId: this.activeDeck.isBuiltIn ? null : this.activeDeck.id,
		});
		saveVaultCalibrationHistory(this.app, this.history);
		this.startNewRound();
	}

	private async handleCreateDefaultDeck(): Promise<void> {
		if (!this.onCreateDefaultDeck || this.creatingDefaultDeck || this.closed) return;
		this.creatingDefaultDeck = true;
		try {
			const res = await this.onCreateDefaultDeck();
			if (this.closed) return;
			if (!res.ok) {
				new Notice(`Could not create ${DEFAULT_CALIBRATION_FILENAME}: ${res.error}`);
				return;
			}
			this.catalog = res.catalog;
			this.activeDeck = resolveSelectedCalibrationDeck(
				this.catalog,
				DEFAULT_CALIBRATION_FILENAME,
			);
			this.history = Object.freeze({
				version: 2,
				seenKeys: this.history.seenKeys,
				rounds: this.history.rounds,
				selectedDeckId: this.activeDeck.isBuiltIn ? null : this.activeDeck.id,
			});
			saveVaultCalibrationHistory(this.app, this.history);
			new Notice(
				res.alreadyExisted
					? `Loaded existing ${res.createdPath}.`
					: `Created ${res.createdPath} with 200 starter questions.`,
			);
			this.startNewRound();
		} finally {
			this.creatingDefaultDeck = false;
		}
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

		renderCalibrationDeckToolbar(introEl, this.catalog, this.activeDeck, {
			onSwitchDeck: (deckId) => this.switchDeck(deckId),
			...(this.onCreateDefaultDeck
				? { onCreateDefaultDeck: () => void this.handleCreateDefaultDeck() }
				: {}),
		});
		renderCalibrationProgressPill(
			introEl,
			this.history,
			this.activeDeck.questions,
			deckWasReset,
		);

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
			if (factoid.unit.length > 0) {
				labelRow.createSpan({
					cls: 'rhizome-calibration-question-unit',
					text: `(${factoid.unit})`,
				});
			}

			const unitAria = factoid.unit.length > 0 ? ` (${factoid.unit})` : '';
			const inputsRow = rowEl.createDiv({ cls: 'rhizome-calibration-inputs-row' });
			const lowInput = inputsRow.createEl('input', {
				cls: 'rhizome-calibration-input',
				attr: {
					type: 'text',
					inputmode: 'numeric',
					placeholder: 'Low (P5)',
					'aria-label': `Question ${String(idx + 1)} low estimate${unitAria}`,
				},
			});
			inputsRow.createSpan({ cls: 'rhizome-calibration-dots', text: '..' });
			const highInput = inputsRow.createEl('input', {
				cls: 'rhizome-calibration-input',
				attr: {
					type: 'text',
					inputmode: 'numeric',
					placeholder: 'High (P95)',
					'aria-label': `Question ${String(idx + 1)} high estimate${unitAria}`,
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
		if (this.history.rounds.length > 0 || this.history.seenKeys.length > 0) {
			const resetBtn = actionsEl.createEl('button', {
				cls: 'rhizome-calibration-reset-btn',
				text: 'Reset progress',
				attr: { type: 'button' },
			});
			resetBtn.addEventListener('click', () => this.resetAllProgress());
		} else {
			actionsEl.createDiv();
		}

		const roundLen = this.activeQuestions.length;
		const rightBtns = actionsEl.createDiv({ cls: 'rhizome-calibration-actions-right' });
		const cancelBtn = rightBtns.createEl('button', {
			text: 'Cancel',
			attr: { type: 'button' },
		});
		cancelBtn.addEventListener('click', () => this.close());

		rightBtns.createEl('button', {
			cls: 'mod-cta',
			text: `Score ${String(roundLen)} ${roundLen === 1 ? 'answer' : 'answers'}`,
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
				questionKey: q.key,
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
			activeDeck: this.activeDeck.questions,
			onNextRound: () => this.startNewRound(),
			onResetProgress: () => this.resetAllProgress(),
			onClose: () => this.close(),
		});
	}

	private resetAllProgress(): void {
		const preservedDeck = this.activeDeck.isBuiltIn ? null : this.activeDeck.id;
		this.history = createEmptyCalibrationHistory(preservedDeck);
		saveVaultCalibrationHistory(this.app, preservedDeck ? this.history : null);
		new Notice(
			`Cleared 90% calibration history and reshuffled ${String(this.activeDeck.questions.length)} questions.`,
		);
		this.startNewRound();
	}
}
