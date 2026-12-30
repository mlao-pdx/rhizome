import { parseCalibrationNumber } from './calibration-deck';
import {
	CALIBRATION_FACTOID_COUNT,
	CALIBRATION_FACTOIDS_A,
	computeCalibrationQuestionKey,
	type CalibrationFactoid,
} from './calibration-factoids-a';
import { CALIBRATION_FACTOIDS_B } from './calibration-factoids-b';
import {
	type CalibrationHistoryState,
	createEmptyCalibrationHistory,
	MAX_STORED_CALIBRATION_ROUNDS,
	MAX_STORED_SEEN_CALIBRATION_KEYS,
	sanitizeCalibrationHistory,
} from './calibration-history';
import { createBoundedCsprng, type RandomValuesProvider } from './csprng';

export {
	CALIBRATION_FACTOID_COUNT,
	type CalibrationFactoid,
	type CalibrationHistoryState,
	computeCalibrationQuestionKey,
	createEmptyCalibrationHistory,
	MAX_STORED_CALIBRATION_ROUNDS,
	MAX_STORED_SEEN_CALIBRATION_KEYS,
	sanitizeCalibrationHistory,
};

export const CALIBRATION_ROUND_SIZE = 10;

const ALL_CALIBRATION_FACTOIDS: readonly CalibrationFactoid[] = Object.freeze([
	...CALIBRATION_FACTOIDS_A,
	...CALIBRATION_FACTOIDS_B,
]);

export interface CalibrationRoundSummary {
	readonly timestampMs: number;
	readonly hits: number;
	readonly total: number;
	readonly tooLowMisses: number;
	readonly tooHighMisses: number;
}

export interface CalibrationAnswerInput {
	readonly questionKey: string;
	readonly lowRaw: string;
	readonly highRaw: string;
}

export type CalibrationBandKind = 'overconfident' | 'slightly_narrow' | 'calibrated' | 'wide_sweep';

export interface ScoredCalibrationItem {
	readonly factoid: CalibrationFactoid;
	readonly roundedLow: number;
	readonly roundedHigh: number;
	readonly hit: boolean;
	readonly missDirection: 'hit' | 'answer_below_low' | 'answer_above_high';
	readonly missWidths: number;
	readonly normalizedPosition: number;
}

export interface ScoredCalibrationRound {
	readonly hits: number;
	readonly total: number;
	readonly hitRatePct: number;
	readonly band: CalibrationBandKind;
	readonly bandTitle: string;
	readonly bandGuidance: string;
	readonly rankedItems: readonly ScoredCalibrationItem[];
	readonly rollingHits: number;
	readonly rollingTotal: number;
	readonly rollingPct: number;
	readonly nextState: CalibrationHistoryState;
}

export function getAllCalibrationFactoids(): readonly CalibrationFactoid[] {
	return ALL_CALIBRATION_FACTOIDS;
}

export function countSeenQuestionsInDeck(
	history: CalibrationHistoryState,
	deck: readonly CalibrationFactoid[],
): number {
	if (deck.length === 0 || history.seenKeys.length === 0) return 0;
	const seenSet = new Set<string>(history.seenKeys);
	let count = 0;
	for (const q of deck) {
		if (seenSet.has(q.key)) count++;
	}
	return count;
}

export function drawCalibrationRound(
	history: CalibrationHistoryState,
	options?: {
		readonly randomValues?: RandomValuesProvider;
		readonly roundSize?: number;
		readonly deck?: readonly CalibrationFactoid[];
	},
): {
	readonly questions: readonly CalibrationFactoid[];
	readonly deckWasReset: boolean;
	readonly baseHistory: CalibrationHistoryState;
} {
	const activeDeck = options?.deck ?? ALL_CALIBRATION_FACTOIDS;
	if (activeDeck.length === 0) {
		return {
			questions: Object.freeze([]),
			deckWasReset: false,
			baseHistory: history,
		};
	}

	const roundSize = Math.min(
		activeDeck.length,
		Math.max(1, options?.roundSize ?? CALIBRATION_ROUND_SIZE),
	);
	const rng = createBoundedCsprng(options?.randomValues);
	const seenSet = new Set<string>(history.seenKeys);

	let unseen = activeDeck.filter((f) => !seenSet.has(f.key));
	let deckWasReset = false;
	let baseHistory = history;

	if (unseen.length < roundSize) {
		const deckKeySet = new Set<string>(activeDeck.map((f) => f.key));
		const hadSeenInActiveDeck = history.seenKeys.some((k) => deckKeySet.has(k));
		unseen = [...activeDeck];
		deckWasReset = hadSeenInActiveDeck;
		const retainedOtherDeckKeys = history.seenKeys.filter((k) => !deckKeySet.has(k));
		baseHistory = Object.freeze({
			version: 2,
			seenKeys: Object.freeze(retainedOtherDeckKeys),
			rounds: history.rounds,
			selectedDeckId: history.selectedDeckId,
		});
	}

	rng.shuffleInPlace(unseen);
	return {
		questions: Object.freeze(unseen.slice(0, roundSize)),
		deckWasReset,
		baseHistory,
	};
}

export function validateCalibrationEntryPair(
	lowRaw: string,
	highRaw: string,
):
	| { readonly ok: true; readonly roundedLow: number; readonly roundedHigh: number }
	| { readonly ok: false; readonly error: string } {
	if (lowRaw.trim().length === 0 || highRaw.trim().length === 0) {
		return { ok: false, error: 'Enter both Low and High estimates.' };
	}
	const roundedLow = parseCalibrationNumber(lowRaw);
	if (roundedLow === null) {
		return { ok: false, error: `'${lowRaw.trim()}' is not a valid number.` };
	}
	const roundedHigh = parseCalibrationNumber(highRaw);
	if (roundedHigh === null) {
		return { ok: false, error: `'${highRaw.trim()}' is not a valid number.` };
	}
	if (roundedLow >= roundedHigh) {
		return {
			ok: false,
			error: `Low (${String(roundedLow)}) must be strictly less than High (${String(roundedHigh)}) after rounding to the nearest whole number.`,
		};
	}
	return { ok: true, roundedLow, roundedHigh };
}

function classifyCalibrationBand(
	hits: number,
	total: number,
): {
	readonly band: CalibrationBandKind;
	readonly bandTitle: string;
	readonly bandGuidance: string;
} {
	const ratio = hits / total;
	const pct = String(Math.round(ratio * 100));
	if (hits === total) {
		return {
			band: 'wide_sweep',
			bandTitle: `${String(hits)} of ${String(total)} inside your ranges (100%) — Well calibrated or slightly wide`,
			bandGuidance:
				'A calibrated 90% estimator still lands 10 out of 10 about one-third of the time by chance. Run another round or two: if your multi-round average stays near 98%–100%, you can tighten your bounds slightly.',
		};
	}
	if (ratio >= 0.8) {
		return {
			band: 'calibrated',
			bandTitle: `${String(hits)} of ${String(total)} inside your ranges (${pct}%) — Well calibrated`,
			bandGuidance:
				'Right on target for a 90% range: roughly 9 out of 10 true answers landed inside your Low-to-High bounds, with natural 1-in-10 surprises in the tails.',
		};
	}
	if (ratio >= 0.6) {
		return {
			band: 'slightly_narrow',
			bandTitle: `${String(hits)} of ${String(total)} inside your ranges (${pct}%) — Slightly too narrow`,
			bandGuidance:
				'Close, though more than 1 in 10 answers escaped your bounds. Before locking in Low and High, pause and ask what plausible surprise could push the answer further out.',
		};
	}
	return {
		band: 'overconfident',
		bandTitle: `${String(hits)} of ${String(total)} inside your ranges (${pct}%) — Overconfident (too narrow)`,
		bandGuidance:
			'Most untrained gut ranges behave like 30%–50% intervals rather than 90% intervals. Widen Low and High until you would genuinely be surprised (only a 1-in-20 chance on each side) to see the answer land outside.',
	};
}

export function scoreCalibrationRound(
	questions: readonly CalibrationFactoid[],
	answers: readonly CalibrationAnswerInput[],
	priorHistory: CalibrationHistoryState,
	timestampMs = Date.now(),
):
	| { readonly ok: true; readonly result: ScoredCalibrationRound }
	| { readonly ok: false; readonly error: string; readonly invalidIndex: number } {
	if (questions.length === 0 || answers.length !== questions.length) {
		return {
			ok: false,
			error: 'Answer count does not match the active round.',
			invalidIndex: 0,
		};
	}

	const scoredItems: ScoredCalibrationItem[] = [];
	let hits = 0;
	let tooLowMisses = 0;
	let tooHighMisses = 0;

	for (let i = 0; i < questions.length; i++) {
		const q = questions[i]!;
		const ans = answers[i]!;
		if (ans.questionKey !== q.key) {
			return {
				ok: false,
				error: 'Answer does not match the active question.',
				invalidIndex: i,
			};
		}
		const validated = validateCalibrationEntryPair(ans.lowRaw, ans.highRaw);
		if (!validated.ok) return { ok: false, error: validated.error, invalidIndex: i };
		const { roundedLow, roundedHigh } = validated;
		const span = roundedHigh - roundedLow;
		const normalizedPosition = (q.answer - 0.5 * (roundedLow + roundedHigh)) / (0.5 * span);
		const hit = q.answer >= roundedLow && q.answer <= roundedHigh;
		if (hit) hits++;
		else if (q.answer < roundedLow) tooLowMisses++;
		else tooHighMisses++;

		scoredItems.push(
			Object.freeze({
				factoid: q,
				roundedLow,
				roundedHigh,
				hit,
				missDirection: hit
					? 'hit'
					: q.answer < roundedLow
						? 'answer_below_low'
						: 'answer_above_high',
				missWidths: hit
					? 0
					: (q.answer < roundedLow ? roundedLow - q.answer : q.answer - roundedHigh) /
						span,
				normalizedPosition,
			}),
		);
	}

	const rankedItems = [...scoredItems].sort((a, b) => {
		if (a.hit !== b.hit) return a.hit ? 1 : -1;
		if (!a.hit) return b.missWidths - a.missWidths || a.factoid.id - b.factoid.id;
		return (
			Math.abs(b.normalizedPosition) - Math.abs(a.normalizedPosition) ||
			a.factoid.id - b.factoid.id
		);
	});

	const seenOrder: string[] = [];
	const seenSet = new Set<string>();
	for (const k of priorHistory.seenKeys) {
		if (!seenSet.has(k)) {
			seenSet.add(k);
			seenOrder.push(k);
		}
	}
	for (const q of questions) {
		if (!seenSet.has(q.key)) {
			seenSet.add(q.key);
			seenOrder.push(q.key);
		}
	}
	const trimmedSeenKeys = seenOrder.slice(-MAX_STORED_SEEN_CALIBRATION_KEYS);

	const newRound: CalibrationRoundSummary = Object.freeze({
		timestampMs,
		hits,
		total: questions.length,
		tooLowMisses,
		tooHighMisses,
	});
	const updatedRounds = [...priorHistory.rounds, newRound].slice(-MAX_STORED_CALIBRATION_ROUNDS);
	const nextState: CalibrationHistoryState = Object.freeze({
		version: 2,
		seenKeys: Object.freeze(trimmedSeenKeys),
		rounds: Object.freeze(updatedRounds),
		selectedDeckId: priorHistory.selectedDeckId,
	});

	let rollingHits = 0;
	let rollingTotal = 0;
	for (const r of updatedRounds) {
		rollingHits += r.hits;
		rollingTotal += r.total;
	}
	const rollingPct = rollingTotal > 0 ? Math.round((rollingHits / rollingTotal) * 100) : 0;
	const { band, bandTitle, bandGuidance } = classifyCalibrationBand(hits, questions.length);

	return {
		ok: true,
		result: Object.freeze({
			hits,
			total: questions.length,
			hitRatePct: Math.round((hits / questions.length) * 100),
			band,
			bandTitle,
			bandGuidance,
			rankedItems: Object.freeze(rankedItems),
			rollingHits,
			rollingTotal,
			rollingPct,
			nextState,
		}),
	};
}
