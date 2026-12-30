import { describe, expect, it } from 'vitest';
import { isPathInCalibrationFolder, resolveTemplateFolders } from '@core/templates';
import {
	ALL_CALIBRATION_DECKS_ID,
	BUILTIN_CALIBRATION_DECK_ID,
	buildCalibrationDeckCatalog,
	CALIBRATION_FACTOID_COUNT,
	CALIBRATION_ROUND_SIZE,
	computeCalibrationQuestionKey,
	countSeenQuestionsInDeck,
	createBoundedCsprng,
	createEmptyCalibrationHistory,
	DEFAULT_CALIBRATION_FILENAME,
	drawCalibrationRound,
	formatDefaultCalibrationMarkdown,
	getAllCalibrationFactoids,
	MAX_STORED_CALIBRATION_ROUNDS,
	MAX_STORED_SEEN_CALIBRATION_KEYS,
	parseCalibrationNoteMarkdown,
	type RandomValuesProvider,
	resolveSelectedCalibrationDeck,
	sanitizeCalibrationHistory,
	scoreCalibrationRound,
	validateCalibrationEntryPair,
} from '@core/uncertain';

function makeDeterministicRandom(seedInit = 0x12345678): RandomValuesProvider {
	let state = seedInit >>> 0;
	return (buf: Uint32Array) => {
		for (let i = 0; i < buf.length; i++) {
			state = (state + 0x9e3779b9) >>> 0;
			let z = state;
			z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
			z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
			buf[i] = (z ^ (z >>> 16)) >>> 0;
		}
	};
}

describe('Calibration Trainer, Decks, & Bounded CSPRNG (@core/uncertain)', () => {
	it('bundles 200 unique whole-integer point factoids with collision-free 8-char FNV-1a keys', () => {
		const bank = getAllCalibrationFactoids();
		expect(bank).toHaveLength(CALIBRATION_FACTOID_COUNT);
		expect(CALIBRATION_FACTOID_COUNT).toBe(200);

		const seenIds = new Set<number>();
		const seenKeys = new Set<string>();
		const seenQuestions = new Set<string>();
		for (let i = 0; i < bank.length; i++) {
			const f = bank[i]!;
			expect(f.id).toBe(i + 1);
			expect(seenIds.has(f.id)).toBe(false);
			seenIds.add(f.id);
			expect(f.key).toMatch(/^[0-9a-f]{8}$/);
			expect(seenKeys.has(f.key), `duplicate hash key for: ${f.question}`).toBe(false);
			seenKeys.add(f.key);
			expect(Number.isSafeInteger(f.answer)).toBe(true);
			expect(f.question.trim().length).toBeGreaterThan(15);
			expect(f.unit.trim().length).toBeGreaterThan(0);
			const normQ = f.question.trim().toLowerCase();
			expect(seenQuestions.has(normQ), `duplicate question: ${f.question}`).toBe(false);
			seenQuestions.add(normQ);
		}

		// Normalization invariance for global question keys (whitespace/case/NBSP)
		expect(computeCalibrationQuestionKey('  Speed of   Light ', 'KM/S')).toBe(
			computeCalibrationQuestionKey('speed of light', 'km/s'),
		);

		const byId = new Map(bank.map((f) => [f.id, f]));
		expect(byId.get(12)?.question).toContain('estimate');
		expect(byId.get(12)?.question).not.toContain('consensus');
		expect(byId.get(14)?.answer).toBe(23);
		expect(byId.get(17)?.question).toContain('2025');
		expect(byId.get(17)?.answer).toBe(440);
		expect(byId.get(44)?.question.toLowerCase()).toContain('architectural height');
		expect(byId.get(46)?.question.toLowerCase()).toContain('above-ground stories');
		expect(byId.get(85)?.answer).toBe(61);
		expect(byId.get(108)?.answer).toBe(65);
		expect(byId.get(114)?.question).toContain('Archbishop of Mainz');
		expect(byId.get(149)?.question).toContain('American horseshoe crab');
		expect(byId.get(168)?.question).not.toContain('keys/cards');
		expect(byId.get(171)?.question.toLowerCase()).toContain('voting seats');
		expect(byId.get(183)?.question.toLowerCase()).toContain('possible dot positions');
	});

	it('resolves <rhizomeFolder>/calibration folder containment cleanly', () => {
		const resolved = resolveTemplateFolders({
			rhizomeFolder: 'Rhizome',
			configDir: '.obsidian',
		});
		expect(resolved.calibrationFolder).toBe('Rhizome/calibration');
		expect(
			isPathInCalibrationFolder('Rhizome/calibration/DefaultQuestions.md', {
				rhizomeFolder: 'Rhizome',
				configDir: '.obsidian',
			}),
		).toBe(true);
		expect(
			isPathInCalibrationFolder('Rhizome/calibration/.hidden.md', {
				rhizomeFolder: 'Rhizome',
				configDir: '.obsidian',
			}),
		).toBe(false);
		expect(
			isPathInCalibrationFolder('Rhizome/templates/DefaultQuestions.md', {
				rhizomeFolder: 'Rhizome',
				configDir: '.obsidian',
			}),
		).toBe(false);
	});

	it('formats DefaultQuestions.md with authoring guidance and round-trips all 200 factoids with identical keys', () => {
		const builtIn = getAllCalibrationFactoids();
		const markdown = formatDefaultCalibrationMarkdown(builtIn);

		// Authoring guidance before the table:
		const tableHeaderIdx = markdown.indexOf('| Question | Answer | Unit |');
		expect(tableHeaderIdx).toBeGreaterThan(100);
		const preamble = markdown.slice(0, tableHeaderIdx).toLowerCase();
		expect(preamble).toContain('unit');
		expect(preamble).toContain('religio');
		expect(preamble).toContain('whole number');

		const parsed = parseCalibrationNoteMarkdown(markdown, DEFAULT_CALIBRATION_FILENAME);
		expect(parsed.hasTable).toBe(true);
		expect(parsed.skippedCount).toBe(0);
		expect(parsed.questions).toHaveLength(200);
		for (let i = 0; i < 200; i++) {
			expect(parsed.questions[i]?.key).toBe(builtIn[i]!.key);
			expect(parsed.questions[i]?.question).toBe(builtIn[i]!.question);
			expect(parsed.questions[i]?.answer).toBe(builtIn[i]!.answer);
			expect(parsed.questions[i]?.unit).toBe(builtIn[i]!.unit);
		}
	});

	it('handles leading thematic-break --- vs YAML frontmatter, and round-trips trailing backslashes and escaped pipes in GFM cells', () => {
		// Document starting with a Markdown thematic break (`---` followed by blank line + prose + another `---` before table):
		// must NOT swallow the table or misclassify prose between two horizontal rules as YAML frontmatter!
		const docWithHorizontalRules = [
			'---',
			'',
			'Introductory note between two horizontal rules.',
			'',
			'| Question | Answer | Unit |',
			'| --- | --- | --- |',
			'| Windows root path (`C:\\\\`) depth | 0 | levels |',
			'| Literal backslash-pipe (`a\\\\\\|b`) | 7 | chars |',
			'',
			'---',
		].join('\n');

		const hrParsed = parseCalibrationNoteMarkdown(docWithHorizontalRules, 'Rules.md');
		expect(hrParsed.hasTable).toBe(true);
		expect(hrParsed.skippedCount).toBe(0);
		expect(
			hrParsed.questions.map((q) => ({
				question: q.question,
				answer: q.answer,
				unit: q.unit,
			})),
		).toEqual([
			{ question: 'Windows root path (`C:\\`) depth', answer: 0, unit: 'levels' },
			{ question: 'Literal backslash-pipe (`a\\|b`)', answer: 7, unit: 'chars' },
		]);

		// Round-trip via formatDefaultCalibrationMarkdown preserves trailing `\` and `\|` cleanly!
		const roundTripped = parseCalibrationNoteMarkdown(
			formatDefaultCalibrationMarkdown(hrParsed.questions),
			'Rules.md',
		);
		expect(roundTripped.questions).toEqual(hrParsed.questions);
	});

	it('parses user Markdown tables forgivingly: ignores frontmatter/fences, handles 2-col tables & escaped pipes, and skips malformed rows without failing', () => {
		const customMd = [
			'---',
			'tags: [calibration]',
			'---',
			'# Engineering Benchmarks',
			'',
			'Example inside a code fence must be ignored:',
			'```markdown',
			'| Question | Answer | Unit |',
			'| --- | --- | --- |',
			'| Fake fenced row | 999 | ms |',
			'```',
			'',
			'Guidance paragraph above the real table.',
			'',
			'| Unit | Question | Answer |',
			'| :--- | :--- | ---: |',
			'| ms | Round-trip latency (`A \\| B` link) | 1,250 |',
			'| | | |',
			'| km | Missing answer row | TBD |',
			'| °C | Freezing point of mercury | -38.8 |',
			'| m | | 42 |',
			'',
			'Second table in the same note is ignored:',
			'| Question | Answer | Unit |',
			'| --- | --- | --- |',
			'| Ignored second table row | 10 | m |',
		].join('\n');

		const parsed = parseCalibrationNoteMarkdown(customMd, 'Engineering.md');
		expect(parsed.hasTable).toBe(true);
		expect(
			parsed.questions.map((q) => ({ question: q.question, answer: q.answer, unit: q.unit })),
		).toEqual([
			{ question: 'Round-trip latency (`A | B` link)', answer: 1250, unit: 'ms' },
			{ question: 'Freezing point of mercury', answer: -39, unit: '°C' },
		]);
		// Blank row `| | | |` is silently ignored; the 2 malformed non-blank rows are reported!
		expect(parsed.skippedCount).toBe(2);

		// 2-column table (without Unit column) defaults unit to ""
		const twoColMd = [
			'| Question | Answer |',
			'| --- | --- |',
			'| How many planets orbit the Sun? | 8 |',
		].join('\n');
		const twoCol = parseCalibrationNoteMarkdown(twoColMd, 'TwoCol.md');
		expect(twoCol.hasTable).toBe(true);
		expect(twoCol.skippedCount).toBe(0);
		expect(twoCol.questions).toHaveLength(1);
		expect(twoCol.questions[0]?.unit).toBe('');
		expect(twoCol.questions[0]?.answer).toBe(8);
	});

	it('builds deck catalog with fallback when empty, preselects DefaultQuestions.md when present, and deduplicates All-decks by global key', () => {
		const builtIn = getAllCalibrationFactoids();

		// 0 valid notes -> built-in fallback
		const emptyCatalog = buildCalibrationDeckCatalog(
			[parseCalibrationNoteMarkdown('# Just prose, no table yet', 'Draft.md')],
			builtIn,
		);
		expect(emptyCatalog.usingBuiltInFallback).toBe(true);
		expect(emptyCatalog.hasDefaultQuestionsFile).toBe(false);
		expect(emptyCatalog.options).toHaveLength(1);
		expect(emptyCatalog.options[0]?.id).toBe(BUILTIN_CALIBRATION_DECK_ID);
		expect(resolveSelectedCalibrationDeck(emptyCatalog, 'Missing.md').id).toBe(
			BUILTIN_CALIBRATION_DECK_ID,
		);

		// 2 valid notes including DefaultQuestions.md (with 1 overlapping question copied into Custom.md)
		const defaultNote = parseCalibrationNoteMarkdown(
			[
				'| Question | Answer | Unit |',
				'| --- | --- | --- |',
				`| ${builtIn[0]!.question} | ${String(builtIn[0]!.answer)} | ${builtIn[0]!.unit} |`,
				`| ${builtIn[1]!.question} | ${String(builtIn[1]!.answer)} | ${builtIn[1]!.unit} |`,
			].join('\n'),
			'DefaultQuestions.md',
		);
		const alphaNote = parseCalibrationNoteMarkdown(
			[
				'| Question | Answer | Unit |',
				'| --- | --- | --- |',
				`| ${builtIn[0]!.question} | ${String(builtIn[0]!.answer)} | ${builtIn[0]!.unit} |`,
				'| Speed of sound in dry air at 20 °C | 343 | m/s |',
			].join('\n'),
			'Acoustics.md',
		);

		const catalog = buildCalibrationDeckCatalog([alphaNote, defaultNote], builtIn);
		expect(catalog.usingBuiltInFallback).toBe(false);
		expect(catalog.hasDefaultQuestionsFile).toBe(true);
		// DefaultQuestions.md, Acoustics.md, plus All calibration notes (deduplicated to 3 unique keys!)
		expect(catalog.options.map((o) => o.id)).toEqual([
			'DefaultQuestions.md',
			'Acoustics.md',
			ALL_CALIBRATION_DECKS_ID,
		]);
		const allOption = catalog.options.find((o) => o.id === ALL_CALIBRATION_DECKS_ID);
		expect(allOption?.questions).toHaveLength(3);

		// Selection priority: 1) valid preferredDeckId, 2) DefaultQuestions.md, 3) first alphabetical
		expect(resolveSelectedCalibrationDeck(catalog, 'Acoustics.md').id).toBe('Acoustics.md');
		expect(resolveSelectedCalibrationDeck(catalog, null).id).toBe('DefaultQuestions.md');
		expect(resolveSelectedCalibrationDeck(catalog, 'DeletedDeck.md').id).toBe(
			'DefaultQuestions.md',
		);

		const customOnlyCatalog = buildCalibrationDeckCatalog([alphaNote], builtIn);
		expect(customOnlyCatalog.hasDefaultQuestionsFile).toBe(false);
		expect(customOnlyCatalog.options.map((o) => o.id)).toEqual(['Acoustics.md']);
		expect(resolveSelectedCalibrationDeck(customOnlyCatalog, null).id).toBe('Acoustics.md');
	});

	it('draws unbiased bounded integers and performs Lemire rejection when raw 32-bit draws fall in the modulo-bias zone', () => {
		let callCount = 0;
		const scripted: RandomValuesProvider = (buf) => {
			callCount++;
			buf.fill(0xffffffff);
			buf[0] = 0;
			buf[1] = 0x80000000;
		};
		const rng = createBoundedCsprng(scripted);
		expect(rng.nextBoundedInt(1)).toBe(0);
		const first = rng.nextBoundedInt(3);
		expect(first).toBeGreaterThanOrEqual(0);
		expect(first).toBeLessThan(3);
		expect(callCount).toBe(1);
	});

	it('draws 20 non-repeating rounds of 10 covering all 200 factoids, and scopes deck reshuffles strictly to the active deck keys', () => {
		const randomValues = makeDeterministicRandom(42);
		let history = createEmptyCalibrationHistory();
		const drawnKeys = new Set<string>();

		for (let r = 0; r < 20; r++) {
			const draw = drawCalibrationRound(history, { randomValues });
			expect(draw.deckWasReset).toBe(false);
			expect(draw.questions).toHaveLength(CALIBRATION_ROUND_SIZE);
			for (const q of draw.questions) {
				expect(drawnKeys.has(q.key)).toBe(false);
				drawnKeys.add(q.key);
			}
			const answers = draw.questions.map((q) => ({
				questionKey: q.key,
				lowRaw: String(q.answer - 10),
				highRaw: String(q.answer + 10),
			}));
			const scored = scoreCalibrationRound(
				draw.questions,
				answers,
				draw.baseHistory,
				1000 + r,
			);
			expect(scored.ok).toBe(true);
			if (scored.ok) {
				history = scored.result.nextState;
			}
		}

		expect(drawnKeys.size).toBe(200);
		expect(countSeenQuestionsInDeck(history, getAllCalibrationFactoids())).toBe(200);

		// Add an external custom question key to history; reshuffling the 200-question built-in deck must preserve external keys!
		const externalKey = computeCalibrationQuestionKey('External custom question', 'widgets');
		const historyWithExternal = {
			...history,
			seenKeys: [...history.seenKeys, externalKey],
		};

		const round21 = drawCalibrationRound(historyWithExternal, { randomValues });
		expect(round21.deckWasReset).toBe(true);
		expect(round21.questions).toHaveLength(10);
		expect(round21.baseHistory.seenKeys).toEqual([externalKey]);
		expect(round21.baseHistory.rounds).toHaveLength(MAX_STORED_CALIBRATION_ROUNDS);
	});

	it('migrates v1 numeric seenIds cleanly to v2 FNV-1a keys and caps seenKeys FIFO at MAX_STORED_SEEN_CALIBRATION_KEYS', () => {
		const builtIn = getAllCalibrationFactoids();
		const legacyMap = new Map(builtIn.map((f) => [f.id, f.key]));

		expect(sanitizeCalibrationHistory(null)).toEqual(createEmptyCalibrationHistory());
		expect(sanitizeCalibrationHistory('not-an-object')).toEqual(
			createEmptyCalibrationHistory(),
		);

		// v1 migration
		const migrated = sanitizeCalibrationHistory(
			{
				version: 1,
				seenIds: [1, 2, 2, -5, 999, 'bad', 200],
				rounds: [
					{ timestampMs: 123, hits: 9, total: 10, tooLowMisses: 1, tooHighMisses: 0 },
					{ timestampMs: 'bad', hits: 99, total: 0 },
				],
			},
			legacyMap,
		);
		expect(migrated.version).toBe(2);
		expect(migrated.seenKeys).toEqual([builtIn[0]!.key, builtIn[1]!.key, builtIn[199]!.key]);
		expect(migrated.rounds).toHaveLength(1);
		expect(migrated.selectedDeckId).toBeNull();

		// v2 sanitization + FIFO bound
		const oversizedKeys = Array.from({ length: MAX_STORED_SEEN_CALIBRATION_KEYS + 5 }, (_, i) =>
			(i + 1).toString(16).padStart(8, '0'),
		);
		const sanitizedV2 = sanitizeCalibrationHistory({
			version: 2,
			seenKeys: [...oversizedKeys, 'NOT-HEX!', ''],
			selectedDeckId: 'Engineering.md',
			rounds: [],
		});
		expect(sanitizedV2.seenKeys).toHaveLength(MAX_STORED_SEEN_CALIBRATION_KEYS);
		expect(sanitizedV2.seenKeys[0]).toBe((6).toString(16).padStart(8, '0'));
		expect(sanitizedV2.selectedDeckId).toBe('Engineering.md');
	});

	it('rounds user inputs via round-half-up, rejects low >= high, and ranks misses before hits without penalizing honest wide ranges', () => {
		const pairOk = validateCalibrationEntryPair('60.5', '1,083.4');
		expect(pairOk).toEqual({ ok: true, roundedLow: 61, roundedHigh: 1083 });
		expect(validateCalibrationEntryPair('10.2', '10.4').ok).toBe(false);

		const bank = getAllCalibrationFactoids().slice(0, 10);
		const answers = bank.map((q, idx) => {
			if (idx === 0) {
				return {
					questionKey: q.key,
					lowRaw: String(q.answer - 60),
					highRaw: String(q.answer - 50),
				};
			}
			if (idx === 1) {
				return {
					questionKey: q.key,
					lowRaw: String(q.answer + 5),
					highRaw: String(q.answer + 25),
				};
			}
			if (idx === 2) {
				return {
					questionKey: q.key,
					lowRaw: String(q.answer - 10),
					highRaw: String(q.answer),
				};
			}
			if (idx === 3) {
				return {
					questionKey: q.key,
					lowRaw: String(q.answer - 5000),
					highRaw: String(q.answer + 5000),
				};
			}
			return {
				questionKey: q.key,
				lowRaw: String(q.answer - 20),
				highRaw: String(q.answer + 20),
			};
		});

		const scored = scoreCalibrationRound(bank, answers, createEmptyCalibrationHistory(), 5000);
		expect(scored.ok).toBe(true);
		if (scored.ok) {
			const res = scored.result;
			expect(res.hits).toBe(8);
			expect(res.total).toBe(10);
			expect(res.hitRatePct).toBe(80);
			expect(res.band).toBe('calibrated');

			expect(res.rankedItems[0]?.factoid.key).toBe(bank[0]!.key);
			expect(res.rankedItems[0]?.hit).toBe(false);
			expect(res.rankedItems[0]?.missDirection).toBe('answer_above_high');
			expect(res.rankedItems[0]?.missWidths).toBeCloseTo(5, 6);

			expect(res.rankedItems[1]?.factoid.key).toBe(bank[1]!.key);
			expect(res.rankedItems[1]?.hit).toBe(false);
			expect(res.rankedItems[1]?.missDirection).toBe('answer_below_low');
			expect(res.rankedItems[1]?.missWidths).toBeCloseTo(0.25, 6);

			const wideItem = res.rankedItems.find((it) => it.factoid.key === bank[3]!.key);
			expect(wideItem?.hit).toBe(true);
		}

		// Mismatched questionKey is rejected
		const mismatchedAnswers = bank.map((q, idx) => ({
			questionKey: idx === 3 ? 'deadbeef' : q.key,
			lowRaw: '0',
			highRaw: '100',
		}));
		expect(
			scoreCalibrationRound(bank, mismatchedAnswers, createEmptyCalibrationHistory(), 1000),
		).toEqual({
			ok: false,
			error: 'Answer does not match the active question.',
			invalidIndex: 3,
		});
	});
});
