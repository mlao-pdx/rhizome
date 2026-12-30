import {
	ALL_CALIBRATION_DECKS_ID,
	BUILTIN_CALIBRATION_DECK_ID,
	type CalibrationDeckCatalog,
	type CalibrationDeckOption,
	DEFAULT_CALIBRATION_FILENAME,
	type ParsedCalibrationNote,
} from './calibration-deck';
import type { CalibrationFactoid } from './calibration-factoids-a';

function formatDeckDisplayTitle(displayPath: string, count: number): string {
	const clean = displayPath.replace(/\.md$/i, '');
	return `${clean} (${String(count)})`;
}

export function buildCalibrationDeckCatalog(
	notes: readonly ParsedCalibrationNote[],
	builtInFactoids: readonly CalibrationFactoid[],
): CalibrationDeckCatalog {
	const defaultLower = DEFAULT_CALIBRATION_FILENAME.toLowerCase();
	const hasDefaultQuestionsFile = notes.some((n) => n.displayPath.toLowerCase() === defaultLower);

	const skippedNotesSummary: {
		readonly displayPath: string;
		readonly skippedCount: number;
	}[] = [];
	let totalSkippedRows = 0;

	for (const n of notes) {
		if (n.skippedCount > 0) {
			totalSkippedRows += n.skippedCount;
			skippedNotesSummary.push(
				Object.freeze({
					displayPath: n.displayPath,
					skippedCount: n.skippedCount,
				}),
			);
		}
	}

	const validNotes = [...notes]
		.filter((n) => n.questions.length > 0)
		.sort((a, b) => {
			const aIsDefault = a.displayPath.toLowerCase() === defaultLower;
			const bIsDefault = b.displayPath.toLowerCase() === defaultLower;
			if (aIsDefault !== bIsDefault) return aIsDefault ? -1 : 1;
			return a.displayPath.localeCompare(b.displayPath, undefined, { sensitivity: 'base' });
		});

	if (validNotes.length === 0) {
		return Object.freeze({
			options: Object.freeze([
				Object.freeze({
					id: BUILTIN_CALIBRATION_DECK_ID,
					label: `Built-in default questions (${String(builtInFactoids.length)})`,
					questions: builtInFactoids,
					skippedCount: 0,
					isBuiltIn: true,
				}),
			]),
			usingBuiltInFallback: true,
			hasDefaultQuestionsFile,
			totalSkippedRows,
			skippedNotesSummary: Object.freeze(skippedNotesSummary),
		});
	}

	const options: CalibrationDeckOption[] = validNotes.map((n) =>
		Object.freeze({
			id: n.displayPath,
			label: formatDeckDisplayTitle(n.displayPath, n.questions.length),
			questions: n.questions,
			skippedCount: n.skippedCount,
			isBuiltIn: false,
		}),
	);

	if (validNotes.length >= 2) {
		const merged: CalibrationFactoid[] = [];
		const seenKeys = new Set<string>();
		let seqId = 1;
		for (const n of validNotes) {
			for (const q of n.questions) {
				if (!seenKeys.has(q.key)) {
					seenKeys.add(q.key);
					merged.push(
						Object.freeze({
							id: seqId++,
							key: q.key,
							question: q.question,
							answer: q.answer,
							unit: q.unit,
						}),
					);
				}
			}
		}
		options.push(
			Object.freeze({
				id: ALL_CALIBRATION_DECKS_ID,
				label: `All calibration notes (${String(merged.length)})`,
				questions: Object.freeze(merged),
				skippedCount: totalSkippedRows,
				isBuiltIn: false,
			}),
		);
	}

	return Object.freeze({
		options: Object.freeze(options),
		usingBuiltInFallback: false,
		hasDefaultQuestionsFile,
		totalSkippedRows,
		skippedNotesSummary: Object.freeze(skippedNotesSummary),
	});
}

export function resolveSelectedCalibrationDeck(
	catalog: CalibrationDeckCatalog,
	preferredDeckId: string | null,
): CalibrationDeckOption {
	if (preferredDeckId !== null) {
		const exact = catalog.options.find(
			(o) => o.id.toLowerCase() === preferredDeckId.toLowerCase(),
		);
		if (exact) return exact;
	}
	const defaultLower = DEFAULT_CALIBRATION_FILENAME.toLowerCase();
	const defaultOpt = catalog.options.find((o) => o.id.toLowerCase() === defaultLower);
	if (defaultOpt) return defaultOpt;
	return catalog.options[0]!;
}
