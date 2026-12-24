import type { TFile } from 'obsidian';
import { describe, expect, it } from 'vitest';
import {
	buildProseHierarchyStats,
	compileQuery,
	evaluateDoc,
	evaluateVault,
	extractNoteProse,
	initEngineConfig,
	normalizeObsidianMetadata,
	ProseIndex,
	type MentionRef,
	type NormalizedDocument,
} from '../../src/core/search';
import { MentionIndex } from '../../src/adapters/mention-index';
import {
	normalizeStoredProseRecord,
	type PersistedProseRecord,
} from '../../src/adapters/body-scan-idb';
import { resolveQueryBatchPlane2Accessors } from '../../src/adapters/vault-query-types';
import type { BacklinkSnapshot } from '../../src/adapters/backlink-index';
import { oracleEvaluateVault } from '../helpers/oracle';

const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Failed config init');
const resolvedConfig = cfgRes.config;
const REF_TIME = Date.UTC(2026, 4, 10, 12, 0, 0);

function makeVaultFixture(
	notes: ReadonlyArray<{
		path: string;
		md: string;
		aliases?: string[];
		links?: Array<{ link: string; path: string | null }>;
		embeds?: Array<{ link: string; path: string | null }>;
	}>,
) {
	const proseIndex = new ProseIndex();
	const proseStatsByPath = new Map<string, ReturnType<typeof buildProseHierarchyStats>>();
	const docs: NormalizedDocument[] = [];
	const docsByPath = new Map<string, NormalizedDocument>();
	const fakeFilesByPath = new Map<string, TFile>();
	for (const n of notes) {
		fakeFilesByPath.set(n.path, { path: n.path } as TFile);
	}
	const incomingMap = new Map<TFile, Map<TFile, number>>();

	for (const n of notes) {
		const basename = n.path.replace(/^.*\//, '').replace(/\.md$/i, '');
		const doc = normalizeObsidianMetadata(
			{
				path: n.path,
				basename,
				stat: { ctime: 1000, mtime: 2000, size: n.md.length },
			},
			{
				frontmatter: n.aliases ? { aliases: n.aliases } : {},
				links: (n.links ?? []).map((l, i) => ({
					link: l.link,
					original: `[[${l.link}]]`,
					position: {
						start: { line: 0, col: i, offset: i },
						end: { line: 0, col: i + 1, offset: i + 1 },
					},
				})),
				embeds: (n.embeds ?? []).map((e, i) => ({
					link: e.link,
					original: `![[${e.link}]]`,
					position: {
						start: { line: 0, col: i, offset: i },
						end: { line: 0, col: i + 1, offset: i + 1 },
					},
				})),
			},
			resolvedConfig,
			[],
			(raw: string) => {
				const found = [...(n.links ?? []), ...(n.embeds ?? [])].find((x) => x.link === raw);
				return found?.path ?? null;
			},
		);
		docs.push(doc);
		docsByPath.set(n.path, doc);

		const extracted = extractNoteProse(n.md, null, 'en');
		proseIndex.upsertExtracted(n.path, extracted);
		proseStatsByPath.set(n.path, buildProseHierarchyStats(extracted));

		const srcFile = fakeFilesByPath.get(n.path)!;
		for (const l of [...(n.links ?? []), ...(n.embeds ?? [])]) {
			if (l.path && l.path !== n.path) {
				const tgtFile = fakeFilesByPath.get(l.path);
				if (tgtFile) {
					let map = incomingMap.get(tgtFile);
					if (!map) {
						map = new Map<TFile, number>();
						incomingMap.set(tgtFile, map);
					}
					map.set(srcFile, (map.get(srcFile) ?? 0) + 1);
				}
			}
		}
	}

	const backlinkSnapshot: BacklinkSnapshot = incomingMap;

	const mentionIndex = new MentionIndex({
		getProseIndex: () => proseIndex,
		getProseRevision: () => 1,
		getBacklinkSnapshot: () => backlinkSnapshot,
		getBacklinkProjectionRevision: () => 1,
		getLiveDocuments: () => docs,
		getDocumentByPath: (p) => docsByPath.get(p),
		getFileByPath: (p) => fakeFilesByPath.get(p) ?? null,
		isEligibleSource: (p) => docsByPath.has(p),
	});

	const mentionsByTargetPath = new Map<string, readonly MentionRef[]>();
	const outgoingMentionsBySource = new Map<string, readonly string[]>();
	for (const d of docs) {
		mentionsByTargetPath.set(d.file.path, mentionIndex.getMentionsForTarget(d));
		outgoingMentionsBySource.set(
			d.file.path,
			mentionIndex.getOutgoingMentionsFromSource(d.file.path),
		);
	}

	return {
		docs,
		docsByPath,
		proseIndex,
		proseStatsByPath,
		mentionIndex,
		mentionsByTargetPath,
		outgoingMentionsBySource,
	};
}

describe('Chunk 5.5f: MentionIndex & Query prose.* / mentions Evaluation', () => {
	it('resolves unlinked mentions across basenames, aliases, possessives, and tasks while subtracting backlinks, embeds, self, and <=1-char/stopword surfaces', () => {
		const fx = makeVaultFixture([
			{
				path: 'Characters/Aragorn.md',
				aliases: ['Strider', 'Elessar', 'A', 'The'],
				md: 'Aragorn is the son of Arathorn.',
			},
			{
				path: 'Concepts/Cat.md',
				md: 'Feline entry.',
			},
			{
				path: 'Scenes/Ch1.md',
				// Mentions Strider (alias) and Aragorn's (possessive), not linked! Also has "Category" (must NOT mention Cat.md)
				md: "Strider watched from the corner. Aragorn's ranger cloak was dry. Category five.",
			},
			{
				path: 'Scenes/Ch2.md',
				// Already links to Aragorn.md -> must be excluded from mentions even if Strider also appears unlinked!
				md: 'Met [[Aragorn]] and Strider at the inn. The cat slept.',
				links: [{ link: 'Aragorn', path: 'Characters/Aragorn.md' }],
			},
			{
				path: 'Scenes/TasksNote.md',
				// Mentions Elessar inside a task checklist, and has "a" + "the" (must NOT match Aragorn's 'A' or 'The' aliases!)
				md: 'Just a note in the vault.\n\n- [ ] Crown Elessar in Gondor',
			},
		]);

		const aragorn = fx.docsByPath.get('Characters/Aragorn.md')!;
		const cat = fx.docsByPath.get('Concepts/Cat.md')!;

		expect(fx.mentionIndex.getMentionsForTarget(aragorn)).toEqual([
			{ path: 'Scenes/Ch1.md' },
			{ path: 'Scenes/TasksNote.md' },
		]);
		expect(fx.mentionIndex.getMentionsForTarget(cat)).toEqual([{ path: 'Scenes/Ch2.md' }]);

		// Outgoing symmetry: S in getMentionsForTarget(T) <=> T in getOutgoingMentionsFromSource(S)
		expect(fx.mentionIndex.getOutgoingMentionsFromSource('Scenes/Ch1.md')).toEqual([
			'Characters/Aragorn.md',
		]);
		expect(fx.mentionIndex.getOutgoingMentionsFromSource('Scenes/Ch2.md')).toEqual([
			'Concepts/Cat.md',
		]);
	});

	it('evaluates prose.words, prose.sentences, prose.paragraphs, prose.sentenceWords, and mentions arrows/predicates in parity with the oracle', () => {
		const fx = makeVaultFixture([
			{
				path: 'Characters/Elena.md',
				aliases: ['Lady Elena'],
				md: '',
			},
			{
				path: 'Scenes/Short.md',
				md: 'Elena arrived. She waited.',
			},
			{
				path: 'Scenes/Pacing.md',
				md: [
					'Lady Elena walked along the cold rampart while the northern wind carried ash across the valley.',
					'',
					'Silence fell.',
				].join('\n'),
			},
		]);

		const elena = fx.docsByPath.get('Characters/Elena.md')!;

		const queries = [
			'prose.words > 10 and prose.paragraphs == 2',
			'prose.words == 0 and prose.sentenceWords is null',
			'prose.sentenceWords is missing',
			'prose.sentenceWords is present',
			'prose.sentenceWords > 12',
			'(prose.words / prose.sentences) > 5',
			'mentions is present',
			'mentions is not null',
			'mentions.path contains "Scenes/Short.md"',
			'mentions { path contains "Scenes/" }',
			'mentions <- this',
			'mentions -> this',
			'mentions -> { file.basename == "Elena" }',
		];

		for (const q of queries) {
			const comp = compileQuery(q, resolvedConfig, REF_TIME, elena);
			expect(comp.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
			const prep = comp.prepared!;

			const actual = evaluateVault(fx.docs, prep, undefined, {
				proseIndex: fx.proseIndex,
				getProseStats: (p) => fx.proseStatsByPath.get(p)!,
				getMentionsForDoc: (d) => fx.mentionIndex.getMentionsForTarget(d),
			});
			const expected = oracleEvaluateVault(
				fx.docs,
				prep,
				undefined,
				fx.proseIndex,
				undefined,
				undefined,
				undefined,
				fx.proseStatsByPath,
				fx.mentionsByTargetPath,
				fx.outgoingMentionsBySource,
			);
			expect(actual.matches.map((d) => d.file.path)).toEqual(
				expected.matches.map((d) => d.file.path),
			);
		}

		// Specific semantic checks
		const runPaths = (q: string): string[] => {
			const prep = compileQuery(q, resolvedConfig, REF_TIME, elena).prepared!;
			return evaluateVault(fx.docs, prep, undefined, {
				proseIndex: fx.proseIndex,
				getProseStats: (p) => fx.proseStatsByPath.get(p)!,
				getMentionsForDoc: (d) => fx.mentionIndex.getMentionsForTarget(d),
			}).matches.map((d) => d.file.path);
		};

		// `mentions <- this` on Elena.md returns notes that mention Elena.md!
		expect(runPaths('mentions <- this')).toEqual(['Scenes/Short.md', 'Scenes/Pacing.md']);
		// `mentions <- { file.basename == "Elena" }` ALSO returns notes that mention Elena.md,
		// while `mentions -> { file.path == "Scenes/Short.md" }` returns Elena.md (which has Short.md in Elena.mentions)!
		expect(runPaths('mentions <- { file.basename == "Elena" }')).toEqual([
			'Scenes/Short.md',
			'Scenes/Pacing.md',
		]);
		expect(runPaths('mentions -> { file.path == "Scenes/Short.md" }')).toEqual([
			'Characters/Elena.md',
		]);
		// `(prose.words / prose.sentences) > 5` skips 0/0 empty Elena.md (VACUOUS -> false) and matches Pacing.md
		expect(runPaths('(prose.words / prose.sentences) > 5')).toEqual(['Scenes/Pacing.md']);

		// Diagnostic checks: `prose.paragraphSentences` in Query, `file.words` migration hint, `mentions.count` error
		const p1 = compileQuery('prose.paragraphSentences is not null', resolvedConfig, REF_TIME);
		expect(p1.diagnostics[0]?.code).toBe('ERROR_UNKNOWN_FIELD');
		expect(p1.diagnostics[0]?.hint).toContain('template');

		const p2 = compileQuery('file.words > 100', resolvedConfig, REF_TIME);
		expect(p2.diagnostics[0]?.code).toBe('ERROR_UNKNOWN_FIELD');
		expect(p2.diagnostics[0]?.hint).toContain('prose.words');

		const p3 = compileQuery('mentions.count > 1', resolvedConfig, REF_TIME);
		expect(p3.diagnostics[0]?.code).toBe('ERROR_UNKNOWN_FIELD');
		expect(p3.diagnostics[0]?.hint).toContain('mentions.path');

		const simplePrep = compileQuery('prose.words == 4', resolvedConfig, REF_TIME).prepared!;
		expect(
			evaluateDoc(fx.docsByPath.get('Scenes/Short.md')!, simplePrep, {
				backlinks: () => [],
				getProseStats: (p) => fx.proseStatsByPath.get(p)!,
			}),
		).toBe(true);
	});

	it('review regressions: enforces leading-stopword relOffset >= 1 on single-content-token surfaces, rejects corrupted IDB termOffsets, and gates Plane-2 accessors on usage', async () => {
		// Finding 1: "The Matrix" (`[{ term: "matrix", relOffset: 1 }]`) must NOT match block-start "Matrix..." at offset 0!
		const fx = makeVaultFixture([
			{
				path: 'Films/The Matrix.md',
				md: 'Sci-fi classic.',
			},
			{
				path: 'Math/LinearAlgebra.md',
				md: 'Matrix multiplication is associative.',
			},
			{
				path: 'Reviews/Watchlist.md',
				md: 'Watched The Matrix last night.',
			},
		]);
		const matrixDoc = fx.docsByPath.get('Films/The Matrix.md')!;
		expect(fx.mentionIndex.getMentionsForTarget(matrixDoc)).toEqual([
			{ path: 'Reviews/Watchlist.md' },
		]);
		expect(fx.mentionIndex.getOutgoingMentionsFromSource('Math/LinearAlgebra.md')).toEqual([]);
		expect(fx.mentionIndex.getOutgoingMentionsFromSource('Reviews/Watchlist.md')).toEqual([
			'Films/The Matrix.md',
		]);

		// Finding 9: corrupted stored record with non-empty termTable but empty termOffsets returns null
		const badRec = {
			path: 'Broken.md',
			mtime: 1000,
			size: 20,
			proseDigest: 'deadbeef00000000',
			termTable: 'alpha\nbeta',
			termOffsets: new Uint32Array(0),
			packedPostings: new Uint32Array([1, 2]),
			blockSpans: new Uint32Array([0, 10]),
			sentenceWords: new Uint16Array([2]),
			paragraphSentenceCounts: new Uint16Array([1]),
		} satisfies PersistedProseRecord;
		expect(normalizeStoredProseRecord(badRec, 2000)).toBeNull();

		// Finding 2: ordinary non-prose, non-mentions query batch leaves getProseStats & getMentionsForDoc undefined!
		const accessors = await resolveQueryBatchPlane2Accessors(
			[['q', '.status == "active"']],
			{ mentionIndex: fx.mentionIndex },
			undefined,
		);
		expect(accessors.needProsePlane).toBe(false);
		expect(accessors.getProseStats).toBeUndefined();
		expect(accessors.getMentionsForDoc).toBeUndefined();
		expect(accessors.getOutgoingMentionsFromSource).toBeUndefined();
	});
});
