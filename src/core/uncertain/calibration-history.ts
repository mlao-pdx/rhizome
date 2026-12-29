import type { CalibrationRoundSummary } from './calibration-trainer';

export const MAX_STORED_CALIBRATION_ROUNDS = 20;

export interface CalibrationHistoryState {
	readonly version: 1;
	readonly seenIds: readonly number[];
	readonly rounds: readonly CalibrationRoundSummary[];
}

export function createEmptyCalibrationHistory(): CalibrationHistoryState {
	return Object.freeze({
		version: 1,
		seenIds: Object.freeze([]),
		rounds: Object.freeze([]),
	});
}

export function sanitizeCalibrationHistory(
	raw: unknown,
	maxFactoidId = 200,
): CalibrationHistoryState {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
		return createEmptyCalibrationHistory();
	}
	const obj = raw as Record<string, unknown>;
	const validIdSet = new Set<number>();
	if (Array.isArray(obj['seenIds'])) {
		for (const item of obj['seenIds']) {
			if (
				typeof item === 'number' &&
				Number.isSafeInteger(item) &&
				item >= 1 &&
				item <= maxFactoidId
			) {
				validIdSet.add(item);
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

	const trimmedRounds = validRounds.slice(-MAX_STORED_CALIBRATION_ROUNDS);
	return Object.freeze({
		version: 1,
		seenIds: Object.freeze([...validIdSet]),
		rounds: Object.freeze(trimmedRounds),
	});
}
