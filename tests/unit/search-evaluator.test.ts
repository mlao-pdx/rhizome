import { describe, expect, it } from 'vitest';
import {
	compileQuery,
	evaluateDoc,
	evaluateVault,
	initEngineConfig,
	normalizeObsidianMetadata,
	oracleEvaluateDoc,
	oracleEvaluateVault,
	type InlinePropertyInput,
	type NormalizedDocument,
	type ObsidianMetadataCacheInput,
	type PreparedQuery,
	type ResolvedEngineConfig,
} from '../../src/core/search';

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
			'.stamp == 2026-10-15',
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
			'.stamp != 2026-10-15',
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
			'file.modified == 2026-06-15',
			'file.created == 2026-03-01',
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

	it('evaluates @this.* across quoted keys, collections, deep indexing, and unresolved 4VL VACUOUS fallbacks', () => {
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

		assertHostQuery('.label == @this.properties."Review Status"', ['Notes/Match.md']);
		assertHostQuery('.num > @this.properties.num', ['Notes/Match.md']);
		assertHostQuery('.day == @this.properties.day and .flag == @this.properties.flag', [
			'Notes/Match.md',
		]);
		assertHostQuery('tags == @this.tags', ['Notes/Match.md']);
		assertHostQuery('tags != @this.tags', ['Notes/Other.md']);

		const linkCandidate = makeDoc(config, 'Notes/TargetA.md', {});
		const linkCompiled = compileQuery(
			'file.basename == @this.links.0.target and file.extension == @this.file.extension',
			config,
			REF_MS,
			hostDoc,
		);
		expect(evaluateDoc(linkCandidate, linkCompiled.prepared!)).toBe(true);
		expect(oracleEvaluateDoc(linkCandidate, linkCompiled.prepared!)).toBe(true);

		// Missing / uncoercible `@this.*` evaluates to 4VL VACUOUS (preserved under `not`)
		assertHostQuery('.label == @this.properties.missing', []);
		assertHostQuery('not (.label == @this.properties.missing)', []);
		assertHostQuery('.num > @this.properties.bad_num', []);
		assertHostQuery('not (.num > @this.properties.bad_num)', []);
	});
});
