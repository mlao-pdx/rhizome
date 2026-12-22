import { describe, expect, it } from 'vitest';
import {
	compileQuery,
	createGraphEvaluationContext,
	evaluateDoc,
	evaluateVault,
	initEngineConfig,
	normalizeObsidianMetadata,
	ProseIndex,
	VaultGraphSnapshot,
	type InlinePropertyInput,
	type NormalizedDocument,
	type ObsidianMetadataCacheInput,
	type ResolvedEngineConfig,
} from '../../src/core/search';
import { oracleEvaluateDoc, oracleEvaluateVault } from '../helpers/oracle';

const PINNED_REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

function createStandardConfig(): ResolvedEngineConfig {
	const result = initEngineConfig({
		timeZone: 'America/New_York',
		propertyTypes: {
			score: 'number',
			due: 'date',
			meeting: 'datetime',
			status: 'text',
			labels: 'multitext',
			done: 'checkbox',
		},
	});
	if (!result.ok) throw new Error('Expected valid standard config');
	return result.config;
}

const config = createStandardConfig();

function makeDoc(
	path: string,
	cache: ObsidianMetadataCacheInput = {},
	inline: readonly InlinePropertyInput[] = [],
	tasks: Parameters<typeof normalizeObsidianMetadata>[4] extends never ? never : [] = [],
): NormalizedDocument {
	void tasks;
	const name = path.split('/').at(-1)!;
	const dot = name.lastIndexOf('.');
	return normalizeObsidianMetadata(
		{
			path,
			name,
			basename: dot !== -1 ? name.slice(0, dot) : name,
			extension: dot !== -1 ? name.slice(dot + 1) : '',
			parent: { path: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '' },
			stat: { ctime: PINNED_REF_MS, mtime: PINNED_REF_MS, size: 512 },
		},
		cache,
		config,
		inline,
		(raw) => (raw === 'Missing' ? null : `Notes/${raw}.md`),
	);
}

describe('Liquid-Harmonized Search Engine Conformance (Evaluator vs. Oracle)', () => {
	it('enforces 4VL Open-World vs. 2VL Closed-World semantics identically across evaluator and oracle', () => {
		const docValid = makeDoc('Notes/Valid.md', {
			frontmatter: { score: 20, status: 'open', done: false, tags: ['work/urgent'] },
		});
		const docMissing = makeDoc('Notes/Missing.md', {
			frontmatter: {},
		});
		const docNull = makeDoc('Notes/Null.md', {
			frontmatter: { score: null, status: '' },
		});
		const docInvalid = makeDoc('Notes/Invalid.md', {
			frontmatter: { score: 'Thirty' },
		});
		const docs = [docValid, docMissing, docNull, docInvalid];

		const check = (q: string, expectedPaths: string[]) => {
			const c = compileQuery(q, config, PINNED_REF_MS);
			expect(c.executable, q).toBe(true);
			const ev = evaluateVault(docs, c.prepared!);
			const or = oracleEvaluateVault(docs, c.prepared!);
			expect(
				ev.matches.map((d) => d.file.path),
				q,
			).toEqual(expectedPaths);
			expect(
				or.matches.map((d) => d.file.path),
				q,
			).toEqual(expectedPaths);
			expect(ev.propertyDiagnostics).toEqual(or.propertyDiagnostics);
		};

		// Open-World 4VL: != and not preserve VACUOUS and INVALID!
		check('.score == 20', ['Notes/Valid.md']);
		check('.score != 10', ['Notes/Valid.md']); // Missing, Null (VACUOUS) and Invalid ("Thirty") excluded!
		check('not (.score == 10)', ['Notes/Valid.md']);
		check('not .done', ['Notes/Valid.md']); // done: false -> not(FALSE) = TRUE; missing -> VACUOUS!

		// Crisp 2VL epistemic checks
		check('.score is missing', ['Notes/Missing.md']);
		check('.score is present', ['Notes/Valid.md', 'Notes/Null.md', 'Notes/Invalid.md']);
		check('.score is present and .score is null', ['Notes/Null.md']);
		check('.score is null', ['Notes/Missing.md', 'Notes/Null.md']);
		check('.score == null', ['Notes/Missing.md', 'Notes/Null.md']);
		check('.score is not null', ['Notes/Valid.md', 'Notes/Invalid.md']);
		check('.score is invalid', ['Notes/Invalid.md']);
		check('.score is valid', ['Notes/Valid.md']);
		check('.score is not valid', ['Notes/Missing.md', 'Notes/Null.md', 'Notes/Invalid.md']);
		check('.status == ""', ['Notes/Missing.md', 'Notes/Null.md', 'Notes/Invalid.md']);

		// Closed-World 2VL: not #work matches notes with empty tags!
		check('#work', ['Notes/Valid.md']);
		check('not #work', ['Notes/Missing.md', 'Notes/Null.md', 'Notes/Invalid.md']);
		check('tags is null', ['Notes/Missing.md', 'Notes/Null.md', 'Notes/Invalid.md']);
		check('file.name == "Valid.md" and file.extension == "md"', ['Notes/Valid.md']);
	});

	it('evaluates .(Classifier) selectors, property/classifier graph arrows, correlated blocks, and search(...)', () => {
		const docGoal = makeDoc('Notes/Goal.md', {
			frontmatter: { tags: ['goal'] },
		});
		const docStory = normalizeObsidianMetadata(
			{
				path: 'Notes/Story.md',
				name: 'Story.md',
				basename: 'Story',
				extension: 'md',
				parent: { path: 'Notes' },
				stat: { ctime: PINNED_REF_MS, mtime: PINNED_REF_MS, size: 256 },
			},
			{
				frontmatter: {
					'Frodo > Act 1 > Inciting Incident': 'The One Ring',
					'up > primary': '[[Goal]]',
				},
				frontmatterLinks: [{ link: 'Goal', original: '[[Goal]]', key: 'up > primary' }],
				headings: [
					{
						heading: 'Council of Elrond',
						level: 2,
						position: {
							start: { line: 1, col: 0, offset: 0 },
							end: { line: 1, col: 20, offset: 20 },
						},
					},
				],
			},
			config,
			[],
			(raw) => `Notes/${raw}.md`,
			[
				{
					text: 'Destroy the Ring',
					status: 'todo',
					symbol: ' ',
					done: false,
					cancelled: false,
					priority: 'highest',
					planned: null,
					started: null,
					due: '2026-10-22',
					ended: null,
					duration: null,
					effort: null,
					recurrence: null,
					created: null,
					modified: null,
					id: null,
					dependsOn: [],
					tags: ['quest/main'],
					blockId: null,
					position: {
						start: { line: 3, col: 0, offset: 22 },
						end: { line: 3, col: 28, offset: 50 },
					},
					subtreeEndOffset: 50,
				},
			],
		);
		const docs = [docGoal, docStory];

		const proseIndex = new ProseIndex();
		proseIndex.upsertNote('Notes/Story.md', 'Synaptic plasticity in Rivendell archives.');
		proseIndex.upsertNote('Notes/Goal.md', 'Unrelated milestone.');

		const complex = [
			'.(Frodo > (Inciting Incident | Climax)) contains "Ring"',
			'and .(up > primary) -> { #goal }',
			'and headings { level == 2 and text matches /elrond$/i }',
			'and tasks { #quest and status == "todo" and priority == "highest" and due == @today }',
			'and search("synaptic plasticity", "rivend*", near: 5)',
		].join(' ');

		const compiled = compileQuery(complex, config, PINNED_REF_MS);
		expect(compiled.executable).toBe(true);
		const p = compiled.prepared!;

		expect(
			evaluateVault(docs, p, undefined, proseIndex).matches.map((d) => d.file.path),
		).toEqual(['Notes/Story.md']);
		expect(
			oracleEvaluateVault(docs, p, undefined, proseIndex).matches.map((d) => d.file.path),
		).toEqual(['Notes/Story.md']);
		expect(
			evaluateDoc(docStory, p, {
				backlinks: () => [],
				graphContext: createGraphEvaluationContext(new VaultGraphSnapshot(docs)),
				proseIndex,
			}),
		).toBe(true);
		expect(oracleEvaluateDoc(docGoal, p, proseIndex)).toBe(false);
	});
});
