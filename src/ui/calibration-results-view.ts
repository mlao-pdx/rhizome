import { type App, setIcon } from 'obsidian';
import {
	CALIBRATION_FACTOID_COUNT,
	type CalibrationDeckCatalog,
	type CalibrationDeckOption,
	type CalibrationFactoid,
	type CalibrationHistoryState,
	countSeenQuestionsInDeck,
	DEFAULT_CALIBRATION_FILENAME,
	getAllCalibrationFactoids,
	sanitizeCalibrationHistory,
	type ScoredCalibrationItem,
	type ScoredCalibrationRound,
} from '@core/uncertain';

export const LEGACY_CALIBRATION_STORAGE_KEY = 'rhizome-calibration-v1';
export const CALIBRATION_STORAGE_KEY = 'rhizome-calibration-v2';

const INT_FMT = new Intl.NumberFormat('en-US');

function buildLegacyIdMap(): ReadonlyMap<number, string> {
	const map = new Map<number, string>();
	for (const f of getAllCalibrationFactoids()) {
		map.set(f.id, f.key);
	}
	return map;
}

export function loadVaultCalibrationHistory(app: App): CalibrationHistoryState {
	try {
		const rawV2: unknown = app.loadLocalStorage(CALIBRATION_STORAGE_KEY);
		if (rawV2 !== null && rawV2 !== undefined) {
			return sanitizeCalibrationHistory(rawV2, buildLegacyIdMap());
		}
		const rawV1: unknown = app.loadLocalStorage(LEGACY_CALIBRATION_STORAGE_KEY);
		if (rawV1 !== null && rawV1 !== undefined) {
			return sanitizeCalibrationHistory(rawV1, buildLegacyIdMap());
		}
		return sanitizeCalibrationHistory(null);
	} catch {
		return sanitizeCalibrationHistory(null);
	}
}

export function saveVaultCalibrationHistory(app: App, state: CalibrationHistoryState | null): void {
	try {
		app.saveLocalStorage(CALIBRATION_STORAGE_KEY, state);
		app.saveLocalStorage(LEGACY_CALIBRATION_STORAGE_KEY, null);
	} catch {
		// Ignore storage write errors in restricted WebViews
	}
}

function formatSkippedRowsWarning(catalog: CalibrationDeckCatalog): string | null {
	const skippedWithRows = catalog.skippedNotesSummary.filter((s) => s.skippedCount > 0);
	if (skippedWithRows.length === 0) return null;
	const parts = skippedWithRows.map(
		(s) =>
			`${s.displayPath} (${String(s.skippedCount)} ${s.skippedCount === 1 ? 'row' : 'rows'})`,
	);
	return `Skipped malformed table rows in ${parts.join(', ')} — answers must be whole numbers with non-empty question text.`;
}

export function renderCalibrationDeckToolbar(
	containerEl: HTMLElement,
	catalog: CalibrationDeckCatalog,
	activeDeck: CalibrationDeckOption,
	callbacks: {
		readonly onSwitchDeck: (deckId: string) => void;
		readonly onCreateDefaultDeck?: () => void;
	},
): void {
	const toolbarEl = containerEl.createDiv({ cls: 'rhizome-calibration-deck-bar' });
	const selectGroup = toolbarEl.createDiv({ cls: 'rhizome-calibration-deck-select-group' });
	selectGroup.createEl('label', {
		cls: 'rhizome-calibration-deck-label',
		text: 'Question set',
		attr: { for: 'rhizome-calibration-deck-select' },
	});

	const selectEl = selectGroup.createEl('select', {
		cls: 'dropdown rhizome-calibration-deck-select',
		attr: {
			id: 'rhizome-calibration-deck-select',
			'aria-label': 'Calibration question set',
		},
	});
	for (const opt of catalog.options) {
		const optionEl = selectEl.createEl('option', {
			text: opt.label,
			value: opt.id,
		});
		if (opt.id === activeDeck.id) {
			optionEl.selected = true;
		}
	}
	selectEl.value = activeDeck.id;
	if (catalog.usingBuiltInFallback) {
		selectEl.disabled = true;
	} else {
		selectEl.addEventListener('change', () => callbacks.onSwitchDeck(selectEl.value));
	}

	if (!catalog.hasDefaultQuestionsFile && callbacks.onCreateDefaultDeck) {
		const onCreate = callbacks.onCreateDefaultDeck;
		const exportBtn = toolbarEl.createEl('button', {
			cls: 'rhizome-calibration-export-btn',
			text: `Create ${DEFAULT_CALIBRATION_FILENAME}`,
			attr: { type: 'button' },
		});
		exportBtn.addEventListener('click', () => onCreate());
	}

	const warningText = formatSkippedRowsWarning(catalog);
	if (warningText !== null) {
		containerEl.createDiv({
			cls: 'rhizome-calibration-warning-note',
			text: warningText,
		});
	}
}

export function renderCalibrationProgressPill(
	containerEl: HTMLElement,
	history: CalibrationHistoryState,
	activeQuestionsPool: readonly CalibrationFactoid[],
	deckWasReset: boolean,
): void {
	const deckTotal = activeQuestionsPool.length;
	const seenInDeck = countSeenQuestionsInDeck(history, activeQuestionsPool);
	if (history.rounds.length === 0 && seenInDeck === 0 && !deckWasReset) return;

	let rHits = 0;
	let rTotal = 0;
	for (const r of history.rounds) {
		rHits += r.hits;
		rTotal += r.total;
	}
	const pct = rTotal > 0 ? Math.round((rHits / rTotal) * 100) : 0;
	const statusParts: string[] = [];
	if (rTotal > 0) {
		statusParts.push(`Prior rounds: ${String(rHits)} / ${String(rTotal)} (${String(pct)}%)`);
	}
	statusParts.push(`Seen ${String(seenInDeck)} of ${String(deckTotal)} in active set`);
	if (deckWasReset) {
		statusParts.push(`All ${String(deckTotal)} questions seen — reshuffled set`);
	}
	containerEl.createDiv({
		cls: 'rhizome-calibration-progress-pill',
		text: statusParts.join(' · '),
	});
}

function formatCalibrationInt(n: number): string {
	return INT_FMT.format(n);
}

function formatMissDistancePhrase(item: ScoredCalibrationItem): string {
	if (item.hit) {
		const edgeFrac = Math.abs(item.normalizedPosition);
		return edgeFrac >= 0.8 ? 'Inside range (near edge)' : 'Inside 90% range';
	}
	const widths = Math.round(item.missWidths * 10) / 10;
	const widthLabel = widths < 0.1 ? '< 0.1×' : `${String(widths)}×`;
	return item.missDirection === 'answer_below_low'
		? `Too high — missed by ${widthLabel} range width`
		: `Too low — missed by ${widthLabel} range width`;
}

export function renderCalibrationResultsView(
	containerEl: HTMLElement,
	scored: ScoredCalibrationRound,
	callbacks: {
		readonly activeDeck?: readonly CalibrationFactoid[];
		readonly onNextRound: () => void;
		readonly onResetProgress: () => void;
		readonly onClose: () => void;
	},
): void {
	containerEl.empty();

	const summaryCard = containerEl.createDiv({
		cls: `rhizome-calibration-summary is-band-${scored.band}`,
	});
	summaryCard.createDiv({
		cls: 'rhizome-calibration-summary-title',
		text: scored.bandTitle,
	});
	summaryCard.createDiv({
		cls: 'rhizome-calibration-summary-guidance',
		text: scored.bandGuidance,
	});

	const deck = callbacks.activeDeck ?? getAllCalibrationFactoids();
	const deckTotal = deck.length > 0 ? deck.length : CALIBRATION_FACTOID_COUNT;
	const seenInDeck = countSeenQuestionsInDeck(scored.nextState, deck);
	const roundCount = scored.nextState.rounds.length;
	const unseenLeft = Math.max(0, deckTotal - seenInDeck);
	const nextRoundSize = Math.min(10, Math.max(1, deckTotal));
	summaryCard.createDiv({
		cls: 'rhizome-calibration-summary-rolling',
		text:
			`Rolling history (${String(roundCount)} ${roundCount === 1 ? 'round' : 'rounds'}): ` +
			`${String(scored.rollingHits)} / ${String(scored.rollingTotal)} (${String(scored.rollingPct)}%) · ` +
			`${String(unseenLeft)} unseen ${unseenLeft === 1 ? 'question' : 'questions'} left in deck`,
	});

	containerEl.createDiv({
		cls: 'rhizome-calibration-list-header',
		text: 'Answers ranked from biggest miss to closest hit (wide honest ranges on unfamiliar facts count as hits):',
	});

	const listEl = containerEl.createDiv({ cls: 'rhizome-calibration-results-list' });
	for (const item of scored.rankedItems) {
		const rowEl = listEl.createDiv({
			cls: `rhizome-calibration-result-row ${item.hit ? 'is-hit' : 'is-miss'}`,
		});
		const iconEl = rowEl.createSpan({ cls: 'rhizome-calibration-result-icon' });
		setIcon(iconEl, item.hit ? 'check' : 'x');

		const bodyEl = rowEl.createDiv({ cls: 'rhizome-calibration-result-body' });
		bodyEl.createDiv({
			cls: 'rhizome-calibration-result-question',
			text: item.factoid.question,
		});

		const unitSuffix = item.factoid.unit.length > 0 ? ` ${item.factoid.unit}` : '';
		const metaEl = bodyEl.createDiv({ cls: 'rhizome-calibration-result-meta' });
		metaEl.createSpan({
			cls: 'rhizome-calibration-result-range',
			text: `Your range: ${formatCalibrationInt(item.roundedLow)} .. ${formatCalibrationInt(item.roundedHigh)}${unitSuffix}`,
		});
		metaEl.createSpan({
			cls: 'rhizome-calibration-result-answer',
			text: `True value: ${formatCalibrationInt(item.factoid.answer)}${unitSuffix}`,
		});
		metaEl.createSpan({
			cls: 'rhizome-calibration-result-tag',
			text: formatMissDistancePhrase(item),
		});
	}

	const actionsEl = containerEl.createDiv({ cls: 'rhizome-calibration-actions' });
	const resetBtn = actionsEl.createEl('button', {
		cls: 'rhizome-calibration-reset-btn',
		text: 'Reset progress',
		attr: { type: 'button' },
	});
	resetBtn.addEventListener('click', () => callbacks.onResetProgress());

	const rightBtns = actionsEl.createDiv({ cls: 'rhizome-calibration-actions-right' });
	const closeBtn = rightBtns.createEl('button', {
		text: 'Done',
		attr: { type: 'button' },
	});
	closeBtn.addEventListener('click', () => callbacks.onClose());

	const nextBtn = rightBtns.createEl('button', {
		cls: 'mod-cta',
		text: `Next round of ${String(nextRoundSize)}`,
		attr: { type: 'button' },
	});
	nextBtn.addEventListener('click', () => callbacks.onNextRound());
	if (typeof nextBtn.focus === 'function') nextBtn.focus();
}
