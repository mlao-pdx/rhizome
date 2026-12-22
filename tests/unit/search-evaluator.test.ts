import { describe, expect, it, vi } from 'vitest';
import {
	CalendarShiftMemo,
	compileQuery,
	durationSpanFromStep,
	evaluateDoc,
	evaluateVault,
	initEngineConfig,
	normalizeObsidianMetadata,
	type InlinePropertyInput,
	type NormalizedDocument,
	type ObsidianMetadataCacheInput,
	type PreparedQuery,
	type ResolvedEngineConfig,
} from '../../src/core/search';
import { oracleEvaluateDoc, oracleEvaluateVault } from '../helpers/oracle';
import {
	BULK_20K_TEST_TIMEOUT_MS,
	isRelaxedPerfEnv,
	perfBudgetMs,
	RELAXED_PERF_BUDGET_MULTIPLIER,
} from '../support/perf-budget';

const REF_MS = Date.UTC(2026, 9, 22, 15, 0, 0);

function makeConfig(): ResolvedEngineConfig {
	const res = initEngineConfig({
		timeZone: 'UTC',
		propertyTypes: {
			num: 'number',
			flag: 'checkbox',
			day: 'date',
			stamp: 'datetime',
			label: 'text',
			multi: 'multitext',
		},
	});
	if (!res.ok) throw new Error('Invalid test config');
	return res.config;
}

function makeDoc(
	config: ResolvedEngineConfig,
	path: string,
	cache: ObsidianMetadataCacheInput | null = null,
	inlineFields: readonly InlinePropertyInput[] = [],
): NormalizedDocument {
	const slash = path.lastIndexOf('/');
	const name = slash >= 0 ? path.slice(slash + 1) : path;
	const dot = name.lastIndexOf('.');
	const basename = dot > 0 ? name.slice(0, dot) : name;
	const extension = dot > 0 ? name.slice(dot + 1) : 'md';
	const parentPath = slash >= 0 ? path.slice(0, slash) : '/';
	return normalizeObsidianMetadata(
		{
			path,
			name,
			basename,
			extension,
			parent: { path: parentPath },
			stat: {
				ctime: Date.UTC(2026, 2, 1, 0, 0, 0),
				mtime: Date.UTC(2026, 5, 15, 0, 0, 0),
				size: 4096,
			},
		},
		cache,
		config,
		inlineFields,
	);
}

function prepare(query: string, config: ResolvedEngineConfig): PreparedQuery {
	const compiled = compileQuery(query, config, REF_MS);
	if (!compiled.executable || !compiled.prepared) throw new Error(`Invalid query: ${query}`);
	return compiled.prepared;
}

function assertEval(
	docs: readonly NormalizedDocument[],
	query: string,
	config: ResolvedEngineConfig,
	expectedPaths: readonly string[],
) {
	const beforeJson = JSON.stringify(docs);
	const prepared = prepare(query, config);
	const prodReport = evaluateVault(docs, prepared);
	const oracleReport = oracleEvaluateVault(docs, prepared);

	expect(prodReport.matches.map((d) => d.file.path)).toEqual(expectedPaths);
	expect(oracleReport.matches.map((d) => d.file.path)).toEqual(expectedPaths);
	expect(prodReport.propertyDiagnostics).toEqual(oracleReport.propertyDiagnostics);
	expect(docs.filter((d) => evaluateDoc(d, prepared)).map((d) => d.file.path)).toEqual(
		expectedPaths,
	);
	expect(docs.filter((d) => oracleEvaluateDoc(d, prepared)).map((d) => d.file.path)).toEqual(
		expectedPaths,
	);
	expect(JSON.stringify(docs)).toBe(beforeJson);
	return prodReport;
}

describe('Liquid-Harmonized Evaluator Unit Tests', () => {
	it('evaluates all comparison operators for number, text, date, and datetime, plus checkbox == and !=', () => {
		const config = makeConfig();
		const fm1 = {
			num: 10,
			label: 'Bravo',
			day: '2026-10-15',
			stamp: '2026-10-15T10:00:00Z',
			flag: true,
		};
		const fm2 = {
			num: 20,
			label: 'charlie',
			day: '2026-10-20',
			stamp: '2026-10-20T10:00:00Z',
			flag: false,
		};
		const docs = [
			makeDoc(config, 'a.md', { frontmatter: fm1 }),
			makeDoc(config, 'b.md', { frontmatter: fm2 }),
		];
		const aQueries = [
			'.num == 10',
			'.num < 20',
			'.num <= 10',
			'.label == "Bravo"',
			'.label < "charlie"',
			'.label <= "Bravo"',
			'.day == 2026-10-15',
			'.day < 2026-10-20',
			'.day <= 2026-10-15',
			'.stamp in 2026-10-15',
			'.stamp == 2026-10-15T10:00:00Z',
			'.stamp < 2026-10-20T10:00:00Z',
			'.stamp <= 2026-10-15T10:00:00Z',
			'.flag == true',
			'.flag != false',
		];
		const bQueries = [
			'.num != 10',
			'.num > 10',
			'.num >= 20',
			'.label != "Bravo"',
			'.label > "Bravo"',
			'.label >= "charlie"',
			'.day != 2026-10-15',
			'.day > 2026-10-15',
			'.day >= 2026-10-20',
			'not (.stamp in 2026-10-15)',
			'.stamp != 2026-10-15T10:00:00Z',
			'.stamp > 2026-10-15T10:00:00Z',
			'.stamp >= 2026-10-20T10:00:00Z',
			'.flag != true',
			'.flag == false',
		];
		for (const q of aQueries) assertEval(docs, q, config, ['a.md']);
		for (const q of bQueries) assertEval(docs, q, config, ['b.md']);
	});

	it('evaluates all epistemic property states (is missing, is present, is null, is valid, is invalid) and literal "null" vs null', () => {
		const config = makeConfig();
		const docs = [
			makeDoc(config, 'missing.md'),
			makeDoc(config, 'null.md', { frontmatter: { num: null } }),
			makeDoc(config, 'empty-str.md', { frontmatter: { num: '' } }),
			makeDoc(config, 'empty-list.md', { frontmatter: { num: [] } }),
			makeDoc(config, 'null-and-empty-list.md', { frontmatter: { num: [null, ''] } }),
			makeDoc(config, 'multi-occ-empty.md', { frontmatter: { num: null } }, [
				{ key: 'num', value: '', line: 5 },
			]),
			makeDoc(config, 'multi-occ-one-filled.md', { frontmatter: { num: null } }, [
				{ key: 'num', value: 10, line: 5 },
			]),
			makeDoc(config, 'invalid.md', { frontmatter: { num: 'not-a-number' } }),
			makeDoc(config, 'valid.md', { frontmatter: { num: [null, 'bad', 42] } }),
		];

		assertEval(docs, '.num is missing', config, ['missing.md']);
		assertEval(docs, '.num is present', config, [
			'null.md',
			'empty-str.md',
			'empty-list.md',
			'null-and-empty-list.md',
			'multi-occ-empty.md',
			'multi-occ-one-filled.md',
			'invalid.md',
			'valid.md',
		]);
		assertEval(docs, '.num is present and .num is null', config, [
			'null.md',
			'empty-str.md',
			'empty-list.md',
			'null-and-empty-list.md',
			'multi-occ-empty.md',
		]);
		assertEval(docs, '.num is not null', config, [
			'multi-occ-one-filled.md',
			'invalid.md',
			'valid.md',
		]);
		assertEval(docs, '.num == 42', config, ['valid.md']);

		const labelDocs = [
			makeDoc(config, 'l-empty.md', { frontmatter: { label: null } }),
			makeDoc(config, 'l-literal-null.md', { frontmatter: { label: 'null' } }),
		];
		assertEval(labelDocs, '.label == null', config, ['l-empty.md']);
		assertEval(labelDocs, '.label == ""', config, ['l-empty.md']);
		assertEval(labelDocs, '.label == "null"', config, ['l-literal-null.md']);
	});

	it('resolves all virtual file.* keys exclusively from doc.file despite conflicting shadow properties', () => {
		const config = makeConfig();
		const shadowFm = {
			'file.modified': '1999-01-01',
			'file.created': '1999-01-01',
			'file.size': 1,
			'file.extension': 'txt',
			'file.name': 'Fake.txt',
			'file.basename': 'Fake',
			'file.path': 'Wrong/Fake.txt',
			'file.parent': 'Wrong',
		};
		const docs = [makeDoc(config, 'Archive/2026/Report.md', { frontmatter: shadowFm })];
		for (const q of [
			'file.modified in 2026-06-15',
			'file.created in 2026-03-01',
			'file.size == 4096',
			'file.extension == "md"',
			'file.name == "Report.md"',
			'file.basename == "Report"',
			'file.path == "Archive/2026/Report.md"',
			'file.parent == "Archive/2026"',
		]) {
			assertEval(docs, q, config, ['Archive/2026/Report.md']);
		}
		assertEval(docs, 'file.name == "Fake.txt"', config, []);

		const rootAndSubDocs = [...docs, makeDoc(config, 'RootNote.md')];
		assertEval(rootAndSubDocs, 'file.parent is null', config, ['RootNote.md']);
		assertEval(rootAndSubDocs, 'file.parent is not null', config, ['Archive/2026/Report.md']);
	});

	it('collects diagnostics in exact document, occurrence, and value order across short-circuit branches', () => {
		const config = makeConfig();
		const doc1 = makeDoc(
			config,
			'd1.md',
			{ frontmatter: { num: ['bad1', 'bad2'], label: 'ignore-me' } },
			[{ key: 'day', value: '2026-10-20..2026-01-01', line: 9 }],
		);
		const doc2 = makeDoc(config, 'd2.md', { frontmatter: { num: 'bad3' } });
		const report = assertEval(
			[doc1, doc2],
			'file.basename == "d1" or (.num > 5 and .num < 10 and .day == 2026-10-22)',
			config,
			['d1.md'],
		);
		expect(
			report.propertyDiagnostics.map((d) => [
				d.filePath,
				d.propertyKey,
				d.occurrenceIndex,
				d.valueIndex,
			]),
		).toEqual([
			['d1.md', 'num', 0, 0],
			['d1.md', 'num', 0, 1],
			['d1.md', 'day', 2, 0],
			['d2.md', 'num', 0, 0],
		]);
	});

	it('enforces defensive kind guards in production evaluator when typedValues are manually corrupted', () => {
		const config = makeConfig();
		const corruptedDoc = makeDoc(config, 'corrupt.md', {
			frontmatter: {
				num: 10,
				flag: true,
				day: '2026-10-22',
				label: 'hello',
			},
		});
		corruptedDoc.propertyOccurrences[0]!.typedValues = [{ kind: 'text', value: '10' }];
		corruptedDoc.propertyOccurrences[1]!.typedValues = [{ kind: 'number', value: 1, raw: '1' }];
		corruptedDoc.propertyOccurrences[2]!.typedValues = [{ kind: 'number', value: 0, raw: '0' }];

		expect(evaluateDoc(corruptedDoc, prepare('.num == 10', config))).toBe(false);
		expect(evaluateDoc(corruptedDoc, prepare('.flag == true', config))).toBe(false);
		expect(evaluateDoc(corruptedDoc, prepare('.day == 2026-10-22', config))).toBe(false);
	});

	it('evaluates this.* across quoted keys, collections, deep indexing, and unresolved 4VL VACUOUS fallbacks', () => {
		const config = makeConfig();
		const hostDoc = makeDoc(config, 'Projects/Host.md', {
			frontmatter: {
				'Review Status': 'active',
				num: 5,
				bad_num: 'high',
				day: '2026-10-22',
				flag: true,
				tags: ['project/alpha', 'shared'],
				aliases: ['HostAlias'],
			},
			links: [{ link: 'TargetA' }],
		});
		const candidateMatch = makeDoc(config, 'Notes/Match.md', {
			frontmatter: {
				label: 'active',
				num: 10,
				day: '2026-10-22',
				flag: true,
				tags: ['project/alpha', 'other'],
			},
		});
		const candidateOther = makeDoc(config, 'Notes/Other.md', {
			frontmatter: {
				label: 'archived',
				num: 2,
				day: '2026-11-01',
				flag: false,
				tags: ['unrelated'],
			},
		});

		const assertHostQuery = (query: string, expected: string[]) => {
			const compiled = compileQuery(query, config, REF_MS, hostDoc);
			expect(compiled.executable).toBe(true);
			const docs = [candidateMatch, candidateOther];
			expect(evaluateVault(docs, compiled.prepared!).matches.map((d) => d.file.path)).toEqual(
				expected,
			);
			expect(
				oracleEvaluateVault(docs, compiled.prepared!).matches.map((d) => d.file.path),
			).toEqual(expected);
		};

		assertHostQuery('.label == this.properties."Review Status"', ['Notes/Match.md']);
		assertHostQuery('.num > this.properties.num', ['Notes/Match.md']);
		assertHostQuery('.day == this.properties.day and .flag == this.properties.flag', [
			'Notes/Match.md',
		]);
		assertHostQuery('tags overlaps this.tags', ['Notes/Match.md']);
		assertHostQuery('not (tags overlaps this.tags)', ['Notes/Other.md']);
		assertHostQuery('tags == ["project/alpha", "other"]', ['Notes/Match.md']);
		assertHostQuery('tags != this.tags', ['Notes/Match.md', 'Notes/Other.md']);

		const linkCandidate = makeDoc(config, 'Notes/TargetA.md', {});
		const linkCompiled = compileQuery(
			'file.basename == this.links.0.target and file.extension == this.file.extension',
			config,
			REF_MS,
			hostDoc,
		);
		expect(evaluateDoc(linkCandidate, linkCompiled.prepared!)).toBe(true);
		expect(oracleEvaluateDoc(linkCandidate, linkCompiled.prepared!)).toBe(true);

		// Missing / uncoercible `this.*` evaluates to 4VL VACUOUS (preserved under `not`)
		assertHostQuery('.label == this.properties.missing', []);
		assertHostQuery('not (.label == this.properties.missing)', []);
		assertHostQuery('.num > this.properties.bad_num', []);
		assertHostQuery('not (.num > this.properties.bad_num)', []);
	});

	it('evaluates Tier-1/2/3 arithmetic & duration shifts, /0 & %0 vacuity, directional temporal ==, tasks correlation, and mistyped INVALID diagnostics', () => {
		const cfgRes = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: {
				done: 'number',
				total: 'number',
				due: 'date',
				start: 'date',
			},
		});
		if (!cfgRes.ok) throw new Error('Config failed');
		const cfg = cfgRes.config;
		const ref = Date.parse('2026-10-22T12:00:00Z');

		const host = makeDoc(cfg, 'Host.md', { frontmatter: { cap: 80 } });
		const priorSprint = makeDoc(cfg, 'Sprint.md', { frontmatter: { end: '2026-11-01' } });
		const priorMap = new Map([['sprint', [priorSprint]]]);

		const nPass: NormalizedDocument = {
			...makeDoc(cfg, 'Pass.md', {
				frontmatter: {
					done: 9,
					total: 10,
					start: '2026-10-01',
					due: '2026-10-20',
					window: '2026-10',
					budget: 100,
					actual: 120,
				},
			}),
			tasks: [
				{
					text: 'Late task',
					status: 'done',
					symbol: 'x',
					done: true,
					cancelled: false,
					priority: 'normal',
					planned: null,
					started: null,
					due: '2026-10-10',
					ended: '2026-10-15',
					duration: null,
					effort: null,
					recurrence: null,
					created: null,
					modified: null,
					id: null,
					dependsOn: [],
					blocked: false,
					tags: [],
					origin: 'Pass.md#L2',
				},
			],
		};
		const nZeroDiv = makeDoc(cfg, 'ZeroDiv.md', {
			frontmatter: {
				done: 5,
				total: 0,
				start: '2026-10-01',
				due: '2026-11-15',
				window: '2026-10-22',
				budget: 100,
				actual: 105,
			},
		});
		const nMistyped = makeDoc(cfg, 'Mistyped.md', {
			frontmatter: {
				done: 9,
				total: 10,
				budget: 'TBD',
				actual: 200,
			},
		});
		const docs = [nPass, nZeroDiv, nMistyped];

		const checkBoth = (q: string, expectedPaths: string[], expectDiagCount?: number) => {
			const compiled = compileQuery(q, cfg, ref, host, new Set(['sprint']));
			expect(compiled.executable, q).toBe(true);
			const fast = evaluateVault(docs, compiled.prepared!, priorMap);
			const oracle = oracleEvaluateVault(docs, compiled.prepared!, priorMap);
			expect(
				fast.matches.map((d) => d.file.path),
				q,
			).toEqual(expectedPaths);
			expect(
				oracle.matches.map((d) => d.file.path),
				q,
			).toEqual(expectedPaths);
			if (expectDiagCount !== undefined) {
				expect(fast.propertyDiagnostics.length).toBe(expectDiagCount);
				expect(oracle.propertyDiagnostics).toEqual(fast.propertyDiagnostics);
			}
		};

		// Tier-3 ratio + Tier-1 `this` fold; `/ 0` is VACUOUS so `not (...)` ALSO excludes `ZeroDiv.md`!
		checkBoth('(.done / .total) * 100 >= this.properties.cap', ['Pass.md', 'Mistyped.md']);
		checkBoth('not ((.done / .total) * 100 >= this.properties.cap)', []);
		checkBoth('.done % .total == 0', []);
		checkBoth('not (.done % .total == 0)', ['Pass.md', 'Mistyped.md']);

		// Tier-3 candidate property + duration (`start + 3w`) and Tier-2 `query` + duration (`query.sprint.end + 1w`)
		checkBoth('.due <= .start + 3w', ['Pass.md']);
		checkBoth('.due <= query.sprint.properties.end + 1w', ['Pass.md']);

		// Containment `@today in .window` vs crisp exact-bounds `.window == @today`!
		checkBoth('@today in .window', ['Pass.md', 'ZeroDiv.md']);
		checkBoth('.window contains @today', ['Pass.md', 'ZeroDiv.md']);
		checkBoth('@today == .window', ['ZeroDiv.md']);
		checkBoth('.window == @today', ['ZeroDiv.md']);

		// Unassigned mistyped `"TBD"` inside arithmetic evaluates to INVALID and emits DOC_INVALID_PROPERTY_VALUE
		checkBoth('.actual > .budget * 1.1', ['Pass.md'], 1);
		checkBoth('not (.actual > .budget * 1.1)', ['ZeroDiv.md'], 1);

		// Correlated task sub-field comparison `tasks { ended > due }`
		checkBoth('tasks { ended > due }', ['Pass.md']);
	});

	it(
		'meets the < 250 ms 20,000-note latency gate for numeric ratio and calendar duration-shift queries',
		() => {
			const cfgRes = initEngineConfig({
				timeZone: 'America/New_York',
				propertyTypes: {
					done: 'number',
					total: 'number',
					due: 'date',
					start: 'date',
				},
			});
			if (!cfgRes.ok) throw new Error('Config failed');
			const cfg = cfgRes.config;
			const ref = Date.parse('2026-10-22T15:30:00Z');

			const startDates = [
				'2026-01-15',
				'2026-03-07',
				'2026-03-08',
				'2026-06-01',
				'2026-10-01',
				'2026-10-31',
				'2026-11-01',
				'2026-12-10',
			];
			const dueDates = [
				'2026-01-25',
				'2026-04-10',
				'2026-03-20',
				'2026-07-01',
				'2026-10-20',
				'2026-11-15',
				'2026-12-01',
				'2026-12-25',
			];

			const vault20k = Array.from({ length: 20_000 }, (_, i) =>
				makeDoc(cfg, `Bench/note-${String(i)}.md`, {
					frontmatter: {
						done: i % 10,
						total: i % 25 === 0 ? 0 : 10,
						start: startDates[i % startDates.length]!,
						due: dueDates[i % dueDates.length]!,
					},
				}),
			);

			const ratioPrepared = compileQuery('.done / .total >= 0.8', cfg, ref).prepared!;
			const shiftPrepared = compileQuery('.due <= .start + 3w', cfg, ref).prepared!;

			// Warm up JIT, then take best of 3 passes to isolate evaluation cost from fixture GC pauses
			evaluateVault(vault20k.slice(0, 200), ratioPrepared);
			evaluateVault(vault20k.slice(0, 200), shiftPrepared);

			let ratioMs = Infinity;
			let ratioCount = 0;
			for (let pass = 0; pass < 3; pass++) {
				const t0 = performance.now();
				const ratioRes = evaluateVault(vault20k, ratioPrepared);
				ratioMs = Math.min(ratioMs, performance.now() - t0);
				ratioCount = ratioRes.matches.length;
			}

			let shiftMs = Infinity;
			let shiftCount = 0;
			for (let pass = 0; pass < 3; pass++) {
				const t1 = performance.now();
				const shiftRes = evaluateVault(vault20k, shiftPrepared);
				shiftMs = Math.min(shiftMs, performance.now() - t1);
				shiftCount = shiftRes.matches.length;
			}

			expect(ratioCount).toBeGreaterThan(0);
			expect(shiftCount).toBeGreaterThan(0);
			expect(ratioMs).toBeLessThan(perfBudgetMs(250));
			expect(shiftMs).toBeLessThan(perfBudgetMs(250));
		},
		BULK_20K_TEST_TIMEOUT_MS,
	);

	it('scales perfBudgetMs only when CI or V8 coverage env flags are active', () => {
		expect(isRelaxedPerfEnv({})).toBe(false);
		expect(perfBudgetMs(50, {})).toBe(50);
		expect(isRelaxedPerfEnv({ RHIZOME_VITEST_COVERAGE: '0' })).toBe(false);
		expect(isRelaxedPerfEnv({ CI: 'false', RHIZOME_VITEST_COVERAGE: '0' })).toBe(false);
		expect(isRelaxedPerfEnv({ CI: '0' })).toBe(false);
		expect(isRelaxedPerfEnv({ CI: '   ' })).toBe(false);
		expect(perfBudgetMs(50, { CI: 'false' })).toBe(50);
		expect(perfBudgetMs(50, { CI: '0' })).toBe(50);

		expect(isRelaxedPerfEnv({ CI: 'true' })).toBe(true);
		expect(perfBudgetMs(50, { CI: 'true' })).toBe(50 * RELAXED_PERF_BUDGET_MULTIPLIER);
		expect(isRelaxedPerfEnv({ CI: '1' })).toBe(true);
		expect(isRelaxedPerfEnv({ RHIZOME_VITEST_COVERAGE: '1' })).toBe(true);
		expect(perfBudgetMs(50, { RHIZOME_VITEST_COVERAGE: '1' })).toBe(
			50 * RELAXED_PERF_BUDGET_MULTIPLIER,
		);
		expect(isRelaxedPerfEnv({ NODE_V8_COVERAGE: '/tmp/v8-coverage' })).toBe(true);
		expect(perfBudgetMs(250, { NODE_V8_COVERAGE: '/tmp/v8-coverage' })).toBe(
			250 * RELAXED_PERF_BUDGET_MULTIPLIER,
		);
	});

	it('reuses a shared CalendarShiftMemo in evaluateDoc when timeZone matches and isolates mismatched timeZone memos', () => {
		const cfgRes = initEngineConfig({
			timeZone: 'America/New_York',
			propertyTypes: {
				start: 'date',
				due: 'date',
			},
		});
		if (!cfgRes.ok) throw new Error('Config failed');
		const cfg = cfgRes.config;

		const docMatch = makeDoc(cfg, 'Notes/A.md', {
			frontmatter: { start: '2026-03-07', due: '2026-03-20' },
		});
		const docMiss = makeDoc(cfg, 'Notes/B.md', {
			frontmatter: { start: '2026-03-07', due: '2026-04-10' },
		});
		const prepared = compileQuery('.due <= .start + 3w', cfg, REF_MS).prepared!;

		const sharedMemo = new CalendarShiftMemo('America/New_York');
		const getSpy = vi.spyOn(sharedMemo, 'get');
		const setSpy = vi.spyOn(sharedMemo, 'set');

		expect(evaluateDoc(docMatch, prepared, undefined, sharedMemo)).toBe(true);
		expect(sharedMemo.size).toBe(1);
		expect(setSpy).toHaveBeenCalledTimes(1);

		expect(evaluateDoc(docMiss, prepared, undefined, sharedMemo)).toBe(false);
		expect(sharedMemo.size).toBe(1);
		expect(setSpy).toHaveBeenCalledTimes(1);
		expect(getSpy).toHaveBeenCalledTimes(2);

		const mismatchedMemo = new CalendarShiftMemo('UTC');
		expect(evaluateDoc(docMatch, prepared, undefined, mismatchedMemo)).toBe(true);
		expect(mismatchedMemo.size).toBe(0);
	});

	it('evaluates 20-field NormalizedTask priority rank, half-open duration, crisp/vacuous effort, cancelled boolean, and lazy TaskBlockIndex blocked identically to the oracle', () => {
		const cfgRes = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: {},
		});
		if (!cfgRes.ok) throw new Error('Config failed');
		const cfg = cfgRes.config;
		const ref = Date.parse('2026-10-22T12:00:00Z');

		const baseTask = {
			symbol: ' ',
			done: false,
			cancelled: false,
			priority: 'normal' as const,
			planned: null,
			started: null,
			due: null,
			ended: null,
			duration: null,
			effort: null,
			recurrence: null,
			created: null,
			modified: null,
			id: null,
			dependsOn: [] as readonly string[],
			blocked: false,
			tags: [] as readonly string[],
		};

		const docAlpha: NormalizedDocument = {
			...makeDoc(cfg, 'Alpha.md'),
			tasks: [
				{
					...baseTask,
					text: 'Root open high',
					status: 'todo' as const,
					priority: 'high' as const,
					planned: '2026-10-18..2026-10-25',
					due: '2026-10-25',
					duration: 8,
					effort: durationSpanFromStep(3, 'd')!,
					id: 'root-open',
					origin: 'Alpha.md#^root-open',
				},
			],
		};

		const docBeta: NormalizedDocument = {
			...makeDoc(cfg, 'Beta.md'),
			tasks: [
				{
					...baseTask,
					text: 'Blocked low child',
					status: 'in_progress' as const,
					symbol: '/',
					priority: 'low' as const,
					planned: '2026-10-20',
					due: '2026-10-20',
					duration: 1,
					id: 'child-blocked',
					dependsOn: ['root-open', 'missing-dep'],
					origin: 'Beta.md#^child-blocked',
				},
				{
					...baseTask,
					text: 'Cancelled item',
					status: 'cancelled' as const,
					symbol: '-',
					cancelled: true,
					priority: 'lowest' as const,
					ended: '2026-10-21',
					dependsOn: ['root-open'],
					origin: 'Beta.md#L5',
				},
			],
		};

		const docGamma: NormalizedDocument = {
			...makeDoc(cfg, 'Gamma.md'),
			tasks: [
				{
					...baseTask,
					text: 'Done highest',
					status: 'done' as const,
					symbol: 'x',
					done: true,
					priority: 'highest' as const,
					ended: '2026-10-22',
					effort: 5,
					id: 'done-dep',
					dependsOn: ['root-open'],
					origin: 'Gamma.md#^done-dep',
				},
				{
					...baseTask,
					text: 'Unblocked after done',
					status: 'todo' as const,
					priority: 'medium' as const,
					dependsOn: ['done-dep', 'conflicted-id'],
					origin: 'Gamma.md#L9',
				},
			],
		};

		const mockTaskIndex = {
			get(id: string) {
				if (id === 'root-open') {
					return {
						path: 'Alpha.md',
						taskIndex: 0,
						status: 'todo' as const,
						text: 'Root open high',
						recurrence: null,
						dependsOn: [],
					};
				}
				if (id === 'done-dep') {
					return {
						path: 'Gamma.md',
						taskIndex: 0,
						status: 'done' as const,
						text: 'Done highest',
						recurrence: null,
						dependsOn: ['root-open'],
					};
				}
				return undefined;
			},
			getDependents: () => new Set<string>(),
			isConflicted: (id: string) => id === 'conflicted-id',
			digest: () => '0000000000000000',
		};

		const docs = [docAlpha, docBeta, docGamma];
		const consultedFast: string[] = [];
		const consultedOracle: string[] = [];

		const checkParity = (q: string, expected: string[]) => {
			const compiled = compileQuery(q, cfg, ref);
			expect(compiled.executable, q).toBe(true);
			const fastMatches = docs
				.filter((d) =>
					evaluateDoc(d, compiled.prepared!, {
						backlinks: () => [],
						taskBlockIndex: mockTaskIndex,
						onTaskIdConsulted: (id) => consultedFast.push(id),
					}),
				)
				.map((d) => d.file.path);
			const oracle = oracleEvaluateVault(
				docs,
				compiled.prepared!,
				undefined,
				undefined,
				mockTaskIndex,
				(id) => consultedOracle.push(id),
			);
			expect(fastMatches, q).toEqual(expected);
			expect(
				oracle.matches.map((d) => d.file.path),
				q,
			).toEqual(expected);
		};

		checkParity('tasks { priority >= "high" }', ['Alpha.md', 'Gamma.md']);
		checkParity('tasks.priority < "normal"', ['Beta.md']);
		checkParity('tasks { cancelled }', ['Beta.md']);
		checkParity('tasks { done and ended == @today }', ['Gamma.md']);
		checkParity('tasks { planned contains @today }', ['Alpha.md']);
		checkParity('tasks.duration >= 5d', ['Alpha.md']);
		checkParity('tasks { duration == 1d }', ['Beta.md']);
		checkParity('tasks { (duration / 1d) == 8 }', ['Alpha.md']);
		checkParity('tasks { effort >= 3d }', ['Alpha.md']);
		checkParity('tasks { effort >= 4 }', ['Gamma.md']);
		// effort is null on Beta.md -> vacuous inside tasks { effort > 0 }, so Beta.md does not match
		checkParity('tasks { effort > 0 }', ['Gamma.md']);
		// Lazy 1-hop blocked: Beta's 'child-blocked' is blocked by 'root-open'; Gamma's done task and unblocked task (done-dep + conflicted-id) are false!
		consultedFast.length = 0;
		consultedOracle.length = 0;
		checkParity('tasks { blocked }', ['Beta.md']);
		expect(consultedFast).toEqual(['root-open', 'missing-dep', 'done-dep', 'conflicted-id']);
		expect(consultedOracle).toEqual(consultedFast);
	});
});
