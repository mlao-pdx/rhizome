import * as fc from 'fast-check';
import type { TFile } from 'obsidian';
import { describe, expect, it } from 'vitest';
import type { BacklinkSnapshot } from '../../src/adapters/backlink-index';
import { MentionIndex } from '../../src/adapters/mention-index';
import {
	buildProseHierarchyStats,
	digestBodyScanResult,
	extractNoteProse,
	extractProseHierarchy,
	scanNoteBody,
} from '../../src/core/scanner';
import {
	compileQuery,
	evaluateVault,
	initEngineConfig,
	normalizeObsidianMetadata,
	ProseIndex,
	type MentionRef,
	type NormalizedDocument,
} from '../../src/core/search';
import { oracleEvaluateVault } from '../helpers/oracle';
import { assertProperty } from '../support/assertProperty';

const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: { words: 'number' } });
if (!cfgRes.ok) throw new Error('Failed config init');
const CFG = cfgRes.config;
const REF_TIME_MS = Date.UTC(2026, 11, 24, 12, 0, 0);

const PROSE_WORDS_POOL = [
	'storm',
	'lantern',
	'harbor',
	'whispered',
	"don't",
	"Aragorn's",
	'meadow',
	'compass',
	'ancient',
	'bridge',
] as const;

const arbSentence = fc
	.tuple(
		fc.array(fc.constantFrom(...PROSE_WORDS_POOL), { minLength: 1, maxLength: 8 }),
		fc.constantFrom('.', '!', '?'),
	)
	.map(([ws, punct]) => `${ws.join(' ')}${punct}`);

const arbBlock = fc.oneof(
	fc.array(arbSentence, { minLength: 1, maxLength: 4 }).map((ss) => ss.join(' ')),
	fc.constantFrom(...PROSE_WORDS_POOL).map((w) => `# Heading ${w}`),
	fc.constantFrom(...PROSE_WORDS_POOL).map((w) => `- List item about ${w}.`),
	fc.constantFrom(...PROSE_WORDS_POOL).map((w) => `> [!note] Callout\n> Quoted line with ${w}.`),
	fc
		.tuple(fc.constantFrom(...PROSE_WORDS_POOL), fc.constantFrom(...PROSE_WORDS_POOL))
		.map(([a, b]) => `| Col A | Col B |\n| --- | --- |\n| ${a} | ${b} |`),
	fc.constantFrom(...PROSE_WORDS_POOL).map((w) => `Inline formula $x^2 + 1$ with ${w}.`),
	fc
		.constantFrom(...PROSE_WORDS_POOL)
		.map((w) => `- [x] Task item mentioning ${w} (Due: 2026-05-01) ^t1`),
	fc.constant('```js\nconst hidden = 42;\n```'),
	fc.constant('![[diagram_v2.png|400]]'),
	fc.constant('[[Deep/Folder/Target Note|Visible Alias]]'),
);

const arbMarkdownDoc = fc
	.tuple(fc.boolean(), fc.array(arbBlock, { minLength: 0, maxLength: 7 }))
	.map(([withFm, blocks]) => {
		const fm = withFm ? '---\nwords: 500\n---\n\n' : '';
		return fm + blocks.join('\n\n');
	});

describe('Chunk 5.5f Property Suite: Prose Hierarchy & Unlinked Mentions (PM-P1 .. PM-P5)', () => {
	it('PM-P1: enforces exact 3-level hierarchical conservation and zero-empty-element invariants', async () => {
		await assertProperty(
			'PM-P1',
			fc.property(arbMarkdownDoc, (md) => {
				const extracted = extractNoteProse(md, null, 'en');
				const stats = buildProseHierarchyStats(extracted);
				const direct = extractProseHierarchy(md, null, 'en');

				expect(direct.words).toBe(stats.words);
				expect(direct.sentences).toBe(stats.sentences);
				expect(direct.paragraphs).toBe(stats.paragraphs);

				expect(stats.sentences).toBe(stats.sentenceWords.length);
				expect(stats.paragraphs).toBe(stats.paragraphSentences.length);

				const sumSentences = stats.sentenceWords.reduce((a, b) => a + b, 0);
				expect(stats.words).toBe(sumSentences);

				let paraWordSum = 0;
				let paraSentSum = 0;
				const flattened: number[] = [];
				for (const p of stats.paragraphSentences) {
					expect(p.words).toBeGreaterThanOrEqual(1);
					expect(p.sentences).toBeGreaterThanOrEqual(1);
					expect(p.sentenceWords.length).toBe(p.sentences);
					expect(p.words).toBe(p.sentenceWords.reduce((a, b) => a + b, 0));
					paraWordSum += p.words;
					paraSentSum += p.sentences;
					flattened.push(...p.sentenceWords);
				}
				expect(paraWordSum).toBe(stats.words);
				expect(paraSentSum).toBe(stats.sentences);
				expect(flattened).toEqual(stats.sentenceWords);
			}),
		);
	});

	it('PM-P2: preserves Plane-1 structuralBodyRev / coreDigest invariance under pure prose edits', async () => {
		const arbPlainProse = fc
			.array(fc.constantFrom('alpha', 'bravo', 'charlie', 'delta', 'echo'), {
				minLength: 1,
				maxLength: 10,
			})
			.map((ws) => `${ws.join(' ')}.`);

		await assertProperty(
			'PM-P2',
			fc.property(arbPlainProse, arbPlainProse, (proseA, proseB) => {
				const suffix = '\n\n%%.words:: 300%%\n- [ ] Fixed task ^id1';
				const textA = `${proseA}${suffix}`;
				const textB = `${proseB}${suffix}`;

				const scanA = scanNoteBody(textA);
				const scanB = scanNoteBody(textB);

				// Plane-1 inline property values and NormalizedDocument.coreDigest remain identical!
				const docA = normalizeObsidianMetadata(
					{
						path: 'Draft.md',
						basename: 'Draft',
						stat: { ctime: 100, mtime: 200, size: 50 },
					},
					{},
					CFG,
					scanA.inlineProperties,
					undefined,
					scanA.tasks,
				);
				const docB = normalizeObsidianMetadata(
					{
						path: 'Draft.md',
						basename: 'Draft',
						stat: { ctime: 100, mtime: 200, size: 50 },
					},
					{},
					CFG,
					scanB.inlineProperties,
					undefined,
					scanB.tasks,
				);
				expect(docA.coreDigest.hex).toBe(docB.coreDigest.hex);

				// Identical text yields identical Plane-1 body digest
				expect(digestBodyScanResult(scanA)).toBe(digestBodyScanResult(scanNoteBody(textA)));

				// Meanwhile Plane-2 proseDigest distinguishes distinct prose hierarchies/terms
				if (proseA !== proseB) {
					const extA = extractNoteProse(textA, null, 'en');
					const extB = extractNoteProse(textB, null, 'en');
					expect(extA.proseDigest).not.toBe(extB.proseDigest);
				}
			}),
		);
	});

	it('PM-P3, PM-P4, & PM-P5: enforces mention disjointness, outgoing/incoming dualism, oracle parity, and incremental-vs-rebuild equivalence', async () => {
		const ENTITY_NAMES = ['Aragorn', 'Gandalf', 'Rivendell', 'Moria', 'Galadriel'] as const;

		const arbNoteSpec = fc.record({
			mentionedIndices: fc.subarray([0, 1, 2, 3, 4]),
			linkedIndices: fc.subarray([0, 1, 2, 3, 4]),
			hasExtraAlias: fc.boolean(),
			renamed: fc.boolean(),
		});

		await assertProperty(
			'PM-P3-P4-P5',
			fc.property(fc.array(arbNoteSpec, { minLength: 5, maxLength: 5 }), (specs) => {
				const paths = ENTITY_NAMES.map((name, i) =>
					specs[i]!.renamed ? `World/${name}Renamed.md` : `World/${name}.md`,
				);
				const filesByPath = new Map<string, TFile>();
				for (const p of paths) filesByPath.set(p, { path: p } as TFile);

				const buildState = (incremental: boolean) => {
					const proseIndex = new ProseIndex();
					const docsByPath = new Map<string, NormalizedDocument>();
					const incomingLinks = new Map<TFile, Map<TFile, number>>();
					const proseStats = new Map<
						string,
						ReturnType<typeof buildProseHierarchyStats>
					>();

					for (let i = 0; i < ENTITY_NAMES.length; i++) {
						const spec = specs[i]!;
						const path = paths[i]!;
						const baseName = path.replace(/^.*\//, '').replace(/\.md$/, '');
						const aliases = spec.hasExtraAlias ? [`Alias${ENTITY_NAMES[i]!}`] : [];
						const mentionedWords = spec.mentionedIndices.map((idx) =>
							idx % 2 === 0 ? `${ENTITY_NAMES[idx]!}'s` : ENTITY_NAMES[idx]!,
						);
						const md = ` Chronicle entry mentioning ${mentionedWords.join(' and ')}.`;

						const links = spec.linkedIndices
							.filter((idx) => idx !== i)
							.map((idx, pos) => ({
								link: paths[idx]!,
								original: `[[${paths[idx]!}]]`,
								position: {
									start: { line: 0, col: pos, offset: pos },
									end: { line: 0, col: pos + 1, offset: pos + 1 },
								},
							}));

						const doc = normalizeObsidianMetadata(
							{
								path,
								basename: baseName,
								stat: { ctime: 100, mtime: 200, size: md.length },
							},
							{ frontmatter: { aliases }, links },
							CFG,
							[],
							(raw) => (filesByPath.has(raw) ? raw : null),
						);
						docsByPath.set(path, doc);

						if (incremental) {
							proseIndex.upsertExtracted(
								`Tmp/${i}.md`,
								extractNoteProse('placeholder words', null, 'en'),
							);
							proseIndex.rename(`Tmp/${i}.md`, path);
						}
						const ext = extractNoteProse(md, null, 'en');
						proseIndex.upsertExtracted(path, ext);
						proseStats.set(path, buildProseHierarchyStats(ext));

						const srcFile = filesByPath.get(path)!;
						for (const l of links) {
							const tgtFile = filesByPath.get(l.link);
							if (tgtFile) {
								let m = incomingLinks.get(tgtFile);
								if (!m) {
									m = new Map();
									incomingLinks.set(tgtFile, m);
								}
								m.set(srcFile, 1);
							}
						}
					}

					const backlinkSnapshot: BacklinkSnapshot = incomingLinks;
					const docs = [...docsByPath.values()];
					const mentionIndex = new MentionIndex({
						getProseIndex: () => proseIndex,
						getProseRevision: () => 1,
						getBacklinkSnapshot: () => backlinkSnapshot,
						getBacklinkProjectionRevision: () => 1,
						getLiveDocuments: () => docs,
						getDocumentByPath: (p) => docsByPath.get(p),
						getFileByPath: (p) => filesByPath.get(p) ?? null,
						isEligibleSource: (p) => docsByPath.has(p),
					});
					if (incremental) {
						for (const p of paths)
							mentionIndex.getMentionsForTarget(docsByPath.get(p)!);
						mentionIndex.evictPath(paths[0]!);
					}
					return {
						docs,
						docsByPath,
						proseIndex,
						proseStats,
						mentionIndex,
						incomingLinks,
					};
				};

				const fresh = buildState(false);
				const inc = buildState(true);

				// PM-P5: Incremental mutations produce the exact same MentionIndex digest as a clean rebuild
				expect(inc.mentionIndex.digest()).toBe(fresh.mentionIndex.digest());

				const mentionsMap = new Map<string, readonly MentionRef[]>();
				for (const d of fresh.docs) {
					const mRefs = fresh.mentionIndex.getMentionsForTarget(d);
					mentionsMap.set(d.file.path, mRefs);
					const tgtFile = filesByPath.get(d.file.path)!;
					const linkedSrcPaths = new Set(
						[...(fresh.incomingLinks.get(tgtFile)?.keys() ?? [])].map((f) => f.path),
					);

					// PM-P3: Self-exclusion & disjointness against resolved backlinks
					for (const m of mRefs) {
						expect(m.path).not.toBe(d.file.path);
						expect(linkedSrcPaths.has(m.path)).toBe(false);
					}
				}

				// PM-P4: Outgoing/incoming dualism + Oracle query parity
				for (const srcDoc of fresh.docs) {
					const outFromSrc = fresh.mentionIndex.getOutgoingMentionsFromSource(
						srcDoc.file.path,
					);
					const expectedOut = fresh.docs
						.filter((t) =>
							(mentionsMap.get(t.file.path) ?? []).some(
								(m) => m.path === srcDoc.file.path,
							),
						)
						.map((t) => t.file.path)
						.sort();
					expect(outFromSrc).toEqual(expectedOut);

					for (const q of ['mentions <- this', 'mentions -> this']) {
						const prep = compileQuery(q, CFG, REF_TIME_MS, srcDoc).prepared!;
						const actual = evaluateVault(fresh.docs, prep, undefined, {
							proseIndex: fresh.proseIndex,
							getProseStats: (p) => fresh.proseStats.get(p)!,
							getMentionsForDoc: (d) => mentionsMap.get(d.file.path) ?? [],
						});
						const oracle = oracleEvaluateVault(
							fresh.docs,
							prep,
							undefined,
							fresh.proseIndex,
							undefined,
							undefined,
							undefined,
							fresh.proseStats,
							mentionsMap,
						);
						expect(actual.matches.map((m) => m.file.path)).toEqual(
							oracle.matches.map((m) => m.file.path),
						);
					}
				}
			}),
		);
	});
});
