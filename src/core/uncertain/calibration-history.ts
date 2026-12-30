import type { CalibrationRoundSummary } from './calibration-trainer';

export const MAX_STORED_CALIBRATION_ROUNDS = 20;
export const MAX_STORED_SEEN_CALIBRATION_KEYS = 10_000;

const CALIBRATION_KEY_HEX_RE = /^[0-9a-f]{8}$/;

export interface CalibrationHistoryState {
	readonly version: 2;
	readonly seenKeys: readonly string[];
	readonly rounds: readonly CalibrationRoundSummary[];
	readonly selectedDeckId: string | null;
}

export function createEmptyCalibrationHistory(
	selectedDeckId: string | null = null,
): CalibrationHistoryState {
	return Object.freeze({
		version: 2,
		seenKeys: Object.freeze([]),
		rounds: Object.freeze([]),
		selectedDeckId,
	});
}

export function sanitizeCalibrationHistory(
	raw: unknown,
	legacyIdToKey?: ReadonlyMap<number, string>,
): CalibrationHistoryState {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return createEmptyCalibrationHistory();
	}
	const obj = raw as Record<string, unknown>;
	const orderedKeys: string[] = [];
	const seenSet = new Set<string>();

	const pushKey = (key: string): void => {
		const norm = key.trim().toLowerCase();
		if (!CALIBRATION_KEY_HEX_RE.test(norm) || seenSet.has(norm)) return;
		seenSet.add(norm);
		orderedKeys.push(norm);
	};

	if (Array.isArray(obj['seenKeys'])) {
		for (const item of obj['seenKeys']) {
			if (typeof item === 'string') {
				pushKey(item);
			}
		}
	} else if (Array.isArray(obj['seenIds']) && legacyIdToKey) {
		for (const item of obj['seenIds']) {
			if (typeof item === 'number' && Number.isSafeInteger(item)) {
				const mapped = legacyIdToKey.get(item);
				if (mapped !== undefined) {
					pushKey(mapped);
				}
			}
		}
	}

	const validRounds: CalibrationRoundSummary[] = [];
	if (Array.isArray(obj['rounds'])) {
		for (const entry of obj['rounds']) {
			if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
			const r = entry as Record<string, unknown>;
			const timestampMs = r['timestampMs'];
			const hits = r['hits'];
			const total = r['total'];
			const tooLowMisses = r['tooLowMisses'];
			const tooHighMisses = r['tooHighMisses'];
			if (
				typeof timestampMs === 'number' &&
				Number.isFinite(timestampMs) &&
				typeof total === 'number' &&
				Number.isSafeInteger(total) &&
				total >= 1 &&
				total <= 50 &&
				typeof hits === 'number' &&
				Number.isSafeInteger(hits) &&
				hits >= 0 &&
				hits <= total
			) {
				const lowM =
					typeof tooLowMisses === 'number' &&
					Number.isSafeInteger(tooLowMisses) &&
					tooLowMisses >= 0
						? tooLowMisses
						: 0;
				const highM =
					typeof tooHighMisses === 'number' &&
					Number.isSafeInteger(tooHighMisses) &&
					tooHighMisses >= 0
						? tooHighMisses
						: 0;
				validRounds.push(
					Object.freeze({
						timestampMs,
						hits,
						total,
						tooLowMisses: lowM,
						tooHighMisses: highM,
					}),
				);
			}
		}
	}

	const rawSelected = obj['selectedDeckId'];
	const selectedDeckId =
		typeof rawSelected === 'string' && rawSelected.trim().length > 0
			? rawSelected.trim()
			: null;

	const trimmedKeys = orderedKeys.slice(-MAX_STORED_SEEN_CALIBRATION_KEYS);
	const trimmedRounds = validRounds.slice(-MAX_STORED_CALIBRATION_ROUNDS);
	return Object.freeze({
		version: 2,
		seenKeys: Object.freeze(trimmedKeys),
		rounds: Object.freeze(trimmedRounds),
		selectedDeckId,
	});
}
