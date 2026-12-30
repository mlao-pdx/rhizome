import { computeCalibrationQuestionKey, type CalibrationFactoid } from './calibration-factoids-a';
import { getAllCalibrationFactoids } from './calibration-trainer';

export const DEFAULT_CALIBRATION_FILENAME = 'DefaultQuestions.md';
export const ALL_CALIBRATION_DECKS_ID = '__all__';
export const BUILTIN_CALIBRATION_DECK_ID = '__builtin__';

const CALIBRATION_DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const GFM_DIVIDER_CELL_RE = /^:?-+:?$/;
const FENCE_OPENER_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const FRONTMATTER_OPEN_RE = /^\uFEFF?---[ \t]*$/;
const FRONTMATTER_CLOSE_RE = /^(?:---|\.\.\.)[ \t]*$/;

export interface ParsedCalibrationNote {
	readonly displayPath: string;
	readonly questions: readonly CalibrationFactoid[];
	readonly skippedCount: number;
	readonly hasTable: boolean;
}

export interface CalibrationDeckOption {
	readonly id: string;
	readonly label: string;
	readonly questions: readonly CalibrationFactoid[];
	readonly skippedCount: number;
	readonly isBuiltIn: boolean;
}

export interface CalibrationDeckCatalog {
	readonly options: readonly CalibrationDeckOption[];
	readonly usingBuiltInFallback: boolean;
	readonly hasDefaultQuestionsFile: boolean;
	readonly totalSkippedRows: number;
	readonly skippedNotesSummary: readonly {
		readonly displayPath: string;
		readonly skippedCount: number;
	}[];
}

function roundHalfUpToSafeInteger(val: number): number | null {
	if (!Number.isFinite(val)) return null;
	const rounded = val >= 0 ? Math.floor(val + 0.5) : -Math.ceil(-val - 0.5);
	if (!Number.isSafeInteger(rounded)) return null;
	return rounded === 0 ? 0 : rounded;
}

export function parseCalibrationNumber(raw: string): number | null {
	const cleaned = raw.trim().replace(/[,_\s\u00A0]/g, '');
	if (cleaned.length === 0 || !CALIBRATION_DECIMAL_RE.test(cleaned)) return null;
	return roundHalfUpToSafeInteger(Number(cleaned));
}

function escapeGfmTableCell(text: string): string {
	return text
		.replace(/[\r\n]+/g, ' ')
		.trim()
		.replace(/\\/g, '\\\\')
		.replace(/\|/g, '\\|');
}

const DEFAULT_CALIBRATION_GUIDANCE_HEADER = `# 90% Range Calibration Questions

Use this note (and any additional \`.md\` notes inside this \`calibration/\` folder) to customize or share practice decks for **Calibrate 90% range estimation**. Rhizome reads the **first** Markdown table in each note inside \`calibration/\`.

## Guidelines for adding or sharing questions

- **One verifiable whole number answer:** Every row needs a single whole number answer (or state explicit rounding in the question, such as *"rounded to the nearest meter"*). Avoid open-ended estimates, subjective opinions, or ranges.
- **Always state the unit and scale:** Name the expected unit in both the question text and the \`Unit\` column so estimators never have to guess between kilometers and miles, raw counts and millions, or Celsius and Fahrenheit.
- **Pin values that change over time:** Populations, tallies, economic figures, and survey measurements drift. Include the reference year or survey in the question (for example, *"as of 2025"* or *"2020 survey"*) rather than writing *"current"*.
- **Clarify sign direction:** For depths, elevations below sea level, or BCE dates, state whether the expected number is positive or negative (for example, *"in meters below sea level (positive number)"*).
- **Keep topics empirical and neutral:** Stick to science, geography, history, nature, engineering, and arts. Avoid religious doctrine, partisan politics, regional slang, or trick-wording riddles.
- **Keep one table per note:** Place a single \`| Question | Answer | Unit |\` table in each note, and escape any literal pipe character inside a cell as \`\\|\`.

| Question | Answer | Unit |
| :--- | ---: | :--- |`;

export function formatDefaultCalibrationMarkdown(
	factoids: readonly CalibrationFactoid[] = getAllCalibrationFactoids(),
): string {
	const rows = factoids.map(
		(f) =>
			`| ${escapeGfmTableCell(f.question)} | ${String(f.answer)} | ${escapeGfmTableCell(f.unit)} |`,
	);
	return `${DEFAULT_CALIBRATION_GUIDANCE_HEADER}\n${rows.join('\n')}\n`;
}

function countTrailingBackslashes(str: string, endExclusive: number): number {
	let count = 0;
	for (let k = endExclusive - 1; k >= 0 && str[k] === '\\'; k--) {
		count++;
	}
	return count;
}

function splitGfmPipeRow(rawLine: string): string[] | null {
	const trimmed = rawLine.trim();
	if (!trimmed.includes('|')) return null;

	const cells: string[] = [];
	let cur = '';
	let sawUnescapedPipe = false;
	let startsWithUnescapedPipe = false;
	let endsWithUnescapedPipe = false;

	for (let i = 0; i < trimmed.length; i++) {
		const ch = trimmed[i]!;
		if (ch === '\\' && i + 1 < trimmed.length) {
			const next = trimmed[i + 1]!;
			if (next === '|' || next === '\\') {
				cur += next;
				i++;
				continue;
			}
		}
		if (ch === '|') {
			sawUnescapedPipe = true;
			if (i === 0) startsWithUnescapedPipe = true;
			if (i === trimmed.length - 1) endsWithUnescapedPipe = true;
			cells.push(cur.trim());
			cur = '';
			continue;
		}
		cur += ch;
	}
	if (!sawUnescapedPipe) return null;
	cells.push(cur.trim());

	if (startsWithUnescapedPipe) cells.shift();
	if (endsWithUnescapedPipe && countTrailingBackslashes(trimmed, trimmed.length - 1) % 2 === 0) {
		cells.pop();
	}
	return cells.length >= 2 ? cells : null;
}

function isGfmDividerRow(cells: readonly string[], expectedCols: number): boolean {
	if (cells.length !== expectedCols) return false;
	return cells.every((c) => GFM_DIVIDER_CELL_RE.test(c));
}

function skipLeadingYamlFrontmatter(lines: readonly string[]): number {
	if (lines.length < 2 || !FRONTMATTER_OPEN_RE.test(lines[0]!)) return 0;
	// A leading `---` immediately followed by a blank line is a Markdown thematic break, not YAML frontmatter
	if (lines[1]!.trim().length === 0) return 0;

	let sawYamlContent = false;
	for (let j = 1; j < lines.length; j++) {
		const line = lines[j]!;
		if (FRONTMATTER_CLOSE_RE.test(line)) {
			return j + 1;
		}
		const trimmed = line.trim();
		if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
		if (!sawYamlContent && !line.includes(':')) {
			return 0;
		}
		sawYamlContent = true;
		// Unindented pipe-table rows cannot appear at YAML top level; bail out if unclosed `---` preceded prose
		if (line[0] !== ' ' && line[0] !== '\t' && line.startsWith('|')) {
			return 0;
		}
	}
	return 0;
}

export function parseCalibrationNoteMarkdown(
	markdown: string,
	displayPath: string,
): ParsedCalibrationNote {
	const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
	let idx = skipLeadingYamlFrontmatter(lines);

	let activeFenceChar: string | null = null;
	let activeFenceLen = 0;

	while (idx < lines.length) {
		const line = lines[idx]!;
		const fenceMatch = FENCE_OPENER_RE.exec(line);
		if (activeFenceChar !== null) {
			if (fenceMatch) {
				const run = fenceMatch[1]!;
				if (
					run[0] === activeFenceChar &&
					run.length >= activeFenceLen &&
					line.slice(line.indexOf(run) + run.length).trim().length === 0
				) {
					activeFenceChar = null;
					activeFenceLen = 0;
				}
			}
			idx++;
			continue;
		}
		if (fenceMatch) {
			const run = fenceMatch[1]!;
			activeFenceChar = run[0]!;
			activeFenceLen = run.length;
			idx++;
			continue;
		}

		const headerCells = splitGfmPipeRow(line);
		if (headerCells && idx + 1 < lines.length) {
			const dividerCells = splitGfmPipeRow(lines[idx + 1]!);
			if (dividerCells && isGfmDividerRow(dividerCells, headerCells.length)) {
				const lowerHeaders = headerCells.map((h) => h.toLowerCase());
				const qCol = lowerHeaders.indexOf('question');
				const aCol = lowerHeaders.indexOf('answer');
				const uCol = lowerHeaders.indexOf('unit');

				if (qCol !== -1 && aCol !== -1) {
					const questions: CalibrationFactoid[] = [];
					let skippedCount = 0;
					const seenInNote = new Set<string>();
					let rowIdx = idx + 2;
					let nextId = 1;

					while (rowIdx < lines.length) {
						const rowLine = lines[rowIdx]!;
						if (rowLine.trim().length === 0 || FENCE_OPENER_RE.test(rowLine)) break;
						const cells = splitGfmPipeRow(rowLine);
						if (!cells) break;

						if (cells.every((c) => c.length === 0)) {
							rowIdx++;
							continue;
						}

						const rawQuestion = (cells[qCol] ?? '').trim();
						const rawAnswer = (cells[aCol] ?? '').trim();
						const rawUnit = uCol >= 0 ? (cells[uCol] ?? '').trim() : '';

						if (rawQuestion.length === 0) {
							skippedCount++;
							rowIdx++;
							continue;
						}

						const parsedAnswer = parseCalibrationNumber(rawAnswer);
						if (parsedAnswer === null) {
							skippedCount++;
							rowIdx++;
							continue;
						}

						const key = computeCalibrationQuestionKey(rawQuestion, rawUnit);
						if (!seenInNote.has(key)) {
							seenInNote.add(key);
							questions.push(
								Object.freeze({
									id: nextId++,
									key,
									question: rawQuestion,
									answer: parsedAnswer,
									unit: rawUnit,
								}),
							);
						}
						rowIdx++;
					}

					return Object.freeze({
						displayPath,
						questions: Object.freeze(questions),
						skippedCount,
						hasTable: true,
					});
				}
			}
		}
		idx++;
	}

	return Object.freeze({
		displayPath,
		questions: Object.freeze([]),
		skippedCount: 0,
		hasTable: false,
	});
}
