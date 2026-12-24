import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { hashVaultQueryMatch, hashVaultQueryResult } from '../../src/adapters/active-query-roster';
import { scanNoteBody } from '../../src/core/scanner';
import {
	EMPTY_FROZEN_ARRAY,
	EMPTY_FROZEN_LOCATIONS,
	EMPTY_FROZEN_RECORD,
	getSpanRef,
	initEngineConfig,
	normalizeObsidianMetadata,
	spanEncloses,
	type ObsidianPosInput,
} from '../../src/core/search';
import {
	evaluateInlineRhizomeExpression,
	HOST_QUERY_KEY,
	NULL_MATCH_PROTO,
	parsedTemplateReferencesLocations,
	parsedTemplateReferencesSpatialTopology,
	parseRhizomeTemplatePass1,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import { assertProperty } from '../support/assertProperty';

function getUtcConfig() {
	const res = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!res.ok) throw new Error('Expected valid config');
	return res.config;
}

function buildSpatialFixtureNote(path = 'Projects/Design.md') {
	const markdown = [
		'---',
		'category: spec',
		'tags: [architecture]',
		'aliases: [Design Doc]',
		'---',
		'# Overview',
		'Intro link [[Specs/Core|Core Spec]] and #overview-tag [lead:: Alice]',
		'## Implementation',
		'- [ ] Build parser [estimate:: 4h] #parser',
		'  - Indented note [reviewer:: Bob] #subtag',
		'  - [x] Write parser unit tests [estimate:: 2h] ^subtask-blk',
		'- [ ] Wire adapter [estimate:: 3h]',
		'### Edge Cases',
		'- [ ] Handle empty spans #edge',
		'## Rollout',
		'Final paragraph with [[Docs/Guide]] ^rollout-blk',
	].join('\n');

	const scanned = scanNoteBody(markdown);

	const lineOffsets: number[] = [];
	const lines = markdown.split('\n');
	let cursor = 0;
	for (const line of lines) {
		lineOffsets.push(cursor);
		cursor += line.length + 1;
	}
	const lineSpan = (lineIdx: number): ObsidianPosInput => ({
		start: { line: lineIdx, col: 0, offset: lineOffsets[lineIdx]! },
		end: {
			line: lineIdx,
			col: lines[lineIdx]!.length,
			offset: lineOffsets[lineIdx]! + lines[lineIdx]!.length,
		},
	});
	const tokenSpan = (lineIdx: number, token: string): ObsidianPosInput => {
		const col = lines[lineIdx]!.indexOf(token);
		const start = lineOffsets[lineIdx]! + col;
		return {
			start: { line: lineIdx, col, offset: start },
			end: { line: lineIdx, col: col + token.length, offset: start + token.length },
		};
	};

	const basename = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '');
	const parentPath = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

	const doc = normalizeObsidianMetadata(
		{
			path,
			basename,
			parent: parentPath ? { path: parentPath } : null,
			stat: { ctime: 1_700_000_000_000, mtime: 1_700_000_000_000, size: markdown.length },
		},
		{
			frontmatter: {
				category: 'spec',
				tags: ['architecture'],
				aliases: ['Design Doc'],
			},
			headings: [
				{ heading: 'Overview', level: 1, position: lineSpan(5) },
				{ heading: 'Implementation', level: 2, position: lineSpan(7) },
				{ heading: 'Edge Cases', level: 3, position: lineSpan(12) },
				{ heading: 'Rollout', level: 2, position: lineSpan(14) },
			],
			blocks: {
				'subtask-blk': { id: 'subtask-blk', position: lineSpan(10) },
				'rollout-blk': { id: 'rollout-blk', position: lineSpan(15) },
			},
			links: [
				{
					link: 'Specs/Core',
					original: '[[Specs/Core|Core Spec]]',
					displayText: 'Core Spec',
					position: tokenSpan(6, '[[Specs/Core|Core Spec]]'),
				},
				{
					link: 'Docs/Guide',
					original: '[[Docs/Guide]]',
					displayText: 'Docs/Guide',
					position: tokenSpan(15, '[[Docs/Guide]]'),
				},
			],
			tags: [
				{ tag: '#overview-tag', position: tokenSpan(6, '#overview-tag') },
				{ tag: '#parser', position: tokenSpan(8, '#parser') },
				{ tag: '#subtag', position: tokenSpan(9, '#subtag') },
				{ tag: '#edge', position: tokenSpan(13, '#edge') },
			],
		},
		getUtcConfig(),
		scanned.inlineProperties,
		(raw) => `${raw}.md`,
		scanned.tasks,
	);

	return { doc, match: projectVaultQueryMatch(doc) };
}

describe('Stage-1/2 lean payload, sandbox hardening, .locations, | inside, & | encloses', () => {
	it('enforces the 11-key VaultQueryMatch hidden class, shared empty singletons, NullMatchProto, and lazy Stage-2 .locations', () => {
		const emptyDoc = normalizeObsidianMetadata(
			{
				path: 'Empty.md',
				basename: 'Empty',
				parent: null,
				stat: { ctime: 1000, mtime: 1000, size: 0 },
			},
			null,
			getUtcConfig(),
		);
		expect(emptyDoc.aliases).toBe(EMPTY_FROZEN_ARRAY);
		expect(emptyDoc.tags).toBe(EMPTY_FROZEN_ARRAY);
		expect(emptyDoc.headings).toBe(EMPTY_FROZEN_ARRAY);
		expect(emptyDoc.links).toBe(EMPTY_FROZEN_ARRAY);
		expect(emptyDoc.tasks).toBe(EMPTY_FROZEN_ARRAY);

		const emptyMatch = projectVaultQueryMatch(emptyDoc);
		expect(Object.getPrototypeOf(emptyMatch)).toBe(NULL_MATCH_PROTO);
		expect(Object.keys(emptyMatch)).toEqual([
			'file',
			'aliases',
			'tags',
			'cssclasses',
			'headings',
			'links',
			'embeds',
			'blocks',
			'tasks',
			'properties',
			'backlinks',
			'prose',
			'mentions',
		]);
		expect(emptyMatch.properties).toBe(EMPTY_FROZEN_RECORD);
		expect(emptyMatch.locations).toBe(EMPTY_FROZEN_LOCATIONS);
		expect((emptyMatch as unknown as Record<string, unknown>)['constructor']).toBeUndefined();
		expect(JSON.parse(JSON.stringify(emptyMatch))).not.toHaveProperty('locations');

		const { match } = buildSpatialFixtureNote();
		expect(match.locations.aliases).toEqual([
			{ alias: 'Design Doc', source: 'frontmatter', origin: 'Projects/Design.md' },
		]);
		expect(match.locations.properties[0]).toEqual({
			property: 'category',
			contexts: EMPTY_FROZEN_ARRAY,
			tags: EMPTY_FROZEN_ARRAY,
			value: 'spec',
			source: 'frontmatter',
			origin: 'Projects/Design.md',
		});
		// Memoized across repeated accesses
		expect(match.locations).toBe(match.locations);
	});

	it('hardens LiquidJS sandbox so direct and dynamic prototype properties (constructor, __proto__, toString) evaluate to empty while preserving Drops, .size, and Stage-2 .locations', async () => {
		const { match } = buildSpatialFixtureNote();

		const directProto = await renderRhizomeTemplate(
			'{{ constructor }}|{{ __proto__ }}|{{ this.file.constructor }}|{{ this.tags.constructor }}|{{ "x".constructor }}',
			{
				runQueries: async () => ({ [HOST_QUERY_KEY]: [match] }),
			},
		);
		expect(directProto.ok).toBe(true);
		expect(directProto.markdown).toBe('||||');

		const source = [
			'{% query notes %}{% endquery %}',
			'{% assign "constructor" as kc %}{% assign "__proto__" as kp %}{% assign "toString" as kt %}{% assign "x" as s %}',
			'c1={{ this.file[kc] }}|c2={{ this[kp] }}|c3={{ this.tags[kc] }}|c4={{ s[kc] }}|c5={{ this.file[kt] }}',
			'ok_drop={{ @today }}:{{ @today.grain }}|ok_size={{ this.tags.size }}|ok_loc={{ this.locations.tags | size }}',
			'where_loc={{ query.notes | where: ((locations.tags | size) == 5) | basename | join: "," }}',
			'pipe_loc={{ this.locations.tags | map: tag | join: "," }}',
			'{% assign (query.notes.locations.aliases | flatten) as agg_locs %}agg_loc={{ agg_locs | map: alias | join: "," }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async () => ({ notes: [match], [HOST_QUERY_KEY]: [match] }),
			runtimeContext: {
				sourcePath: match.file.path,
				referenceTimeMs: Date.UTC(2026, 10, 30, 12, 0, 0),
				timeZone: 'UTC',
			},
		});
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('c1=|c2=|c3=|c4=|c5=');
		expect(res.markdown).toContain('ok_drop=2026-11-30:day|ok_size=5|ok_loc=5');
		expect(res.markdown).toContain('where_loc=Design');
		expect(res.markdown).toContain('pipe_loc=architecture,overview-tag,parser,subtag,edge');
		expect(res.markdown).toContain('agg_loc=Design Doc');

		// Inline ◊ expression sandbox & Stage-2 parity
		const inlineStaticProto = evaluateInlineRhizomeExpression('this.file.constructor', match);
		expect(inlineStaticProto.ok).toBe(true);
		if (inlineStaticProto.ok) {
			expect(inlineStaticProto.markdown).toBe('');
		}

		// Detached `this` (no host file) falls back to EMPTY_FROZEN_LOCATIONS in both direct access and `readDeepPath` (`pick`)
		const detachedLocRes = await renderRhizomeTemplate(
			'{{ this.locations.tags | size }}|{{ [this] | pick: locations.tags | json }}',
			{ runQueries: async () => ({}) },
		);
		expect(detachedLocRes.ok).toBe(true);
		expect(detachedLocRes.markdown).toBe('0|[{"tags":[]}]');

		const inlineDynProto = evaluateInlineRhizomeExpression('this.file["toString"]', match);
		expect(inlineDynProto.ok).toBe(true);
		if (inlineDynProto.ok) {
			expect(inlineDynProto.markdown).toBe('');
		}

		const inlineLoc = evaluateInlineRhizomeExpression(
			'this.locations.tags | map: tag | join: "|"',
			match,
		);
		expect(inlineLoc.ok).toBe(true);
		if (inlineLoc.ok) {
			expect(inlineLoc.markdown).toBe('architecture|overview-tag|parser|subtag|edge');
		}
	});

	it('evaluates | inside and | encloses across headings, nested tasks, blocks, links, and Stage-2 locations with direct: true and pipeline chaining', async () => {
		const { match: matchA } = buildSpatialFixtureNote('Projects/Design.md');
		const { match: matchB } = buildSpatialFixtureNote('Projects/Other.md');

		const source = [
			'{% query notes %}{% endquery %}',
			'{% assign query.notes[0] as n %}',
			// 1. Bind nearest heading section onto each task (`as section`)
			'{% assign (n.tasks | inside: n.headings as section) as tasks_with_sec %}',
			'task_sections={% for t in tasks_with_sec %}{{ t.text }}->{{ t.section.text }};{% endfor %}',
			// 2. Partition tasks directly under headings (`encloses` with `direct: true`)
			'{% assign (n.headings | encloses: n.tasks as directTasks, direct: true) as secs %}',
			'sec_counts={% for s in secs %}{{ s.text }}:{{ s.directTasks | size }};{% endfor %}',
			// 3. Subtask hierarchy (`tasks | encloses: tasks as subtasks, direct: true`) & self-exclusion
			'{% assign (n.tasks | encloses: n.tasks as subtasks, direct: true) as task_tree %}',
			'subtasks={% for t in task_tree %}{{ t.symbol }}:{{ t.subtasks | size }};{% endfor %}',
			// 4. Inline properties inside tasks (on task line + indented child line, direct vs transitive)
			'{% assign (n.tasks | encloses: n.locations.properties as props) as task_props_all %}',
			'{% assign (n.tasks | encloses: n.locations.properties as props, direct: true) as task_props_direct %}',
			't0_all={{ task_props_all[0].props | map: property | join: "+" }}',
			't0_direct={{ task_props_direct[0].props | map: property | join: "+" }}',
			't1_direct={{ task_props_direct[1].props | map: value | join: "+" }}',
			// 5. Frontmatter properties have no body span -> never inside any heading
			'fm_inside={{ n.locations.properties | inside: n.headings | map: property | join: "," }}',
			// 6. Cross-note isolation: items from Design.md are never inside headings of Other.md
			'cross_note={{ n.tasks | inside: query.notes[1].headings | size }}',
			// 7. Pipeline chaining: `encloses ... as ... | inside ... as ...` preserves SpanRef across clones!
			'{% assign (n.tasks | encloses: n.locations.tags as enclosedTags | inside: n.headings as sec) as chained %}',
			'chained={{ chained[0].sec.text }}:{{ chained[0].enclosedTags | map: tag | join: "+" }}',
			// 8. Filter mode without `as` + scalar boolean mode + scalar vs 1-element array consistency on `encloses ... direct: true`
			'{% assign (n.headings[1] | encloses: n.tasks as directTasks, direct: true) as scalar_sec %}',
			'{% assign ([n.headings[1]] | encloses: n.tasks as directTasks, direct: true) as single_arr_sec %}',
			'Rollout_has_links={{ n.headings[3] | encloses: n.links }}|Overview_direct_tasks={{ n.tasks | inside: n.headings[1], direct: true | size }}|scalar_vs_arr={{ scalar_sec.directTasks | size }}={{ single_arr_sec[0].directTasks | size }}',
		].join('\n');

		const res = await renderRhizomeTemplate(source, {
			runQueries: async () => ({ notes: [matchA, matchB] }),
		});
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain(
			'task_sections=Build parser [estimate:: 4h] #parser->Implementation;Write parser unit tests [estimate:: 2h]->Implementation;Wire adapter [estimate:: 3h]->Implementation;Handle empty spans #edge->Edge Cases;',
		);
		// Overview has 0 direct tasks (all tasks are under Implementation or Edge Cases); Implementation has 3 (Build parser, Subtask, Wire adapter); Edge Cases has 1; Rollout has 0
		expect(res.markdown).toContain(
			'sec_counts=Overview:0;Implementation:3;Edge Cases:1;Rollout:0;',
		);
		expect(res.markdown).toContain('subtasks= :1;x:0; :0; :0;');
		// Parent task 0 transitively encloses its own `estimate`, indented `reviewer`, AND subtask's `estimate`; directly encloses only its own `estimate` + indented `reviewer`!
		expect(res.markdown).toContain('t0_all=estimate+reviewer+estimate');
		expect(res.markdown).toContain('t0_direct=estimate+reviewer');
		expect(res.markdown).toContain('t1_direct=2h');
		// Frontmatter `category` is excluded; only body inline properties appear
		expect(res.markdown).toContain('fm_inside=lead,estimate,reviewer,estimate,estimate');
		expect(res.markdown).toContain('cross_note=0');
		expect(res.markdown).toContain('chained=Implementation:parser+subtag');
		// Direct tasks inside Implementation (excluding Subtask because Parent Task is narrower inside Implementation!): Build parser + Wire adapter + Handle empty spans = 3 (vs 4 total tasks inside Implementation, which both scalar `heading | encloses` and `[heading] | encloses` agree on!)
		expect(res.markdown).toContain(
			'Rollout_has_links=true|Overview_direct_tasks=3|scalar_vs_arr=4=4',
		);
	});

	it('isolates coreDigest, locationsDigest, and topologyDigest sensitivity and detects Pass-1 template flags', () => {
		const cfg = getUtcConfig();

		// 1. Moving #todo from Section A to Section B keeps coreDigest identical while changing locationsDigest
		const makeMovedTagDoc = (tagOffset: number) =>
			normalizeObsidianMetadata(
				{
					path: 'Note.md',
					basename: 'Note',
					parent: null,
					stat: { ctime: 1000, mtime: 1000, size: 200 },
				},
				{
					headings: [
						{
							heading: 'SecA',
							level: 1,
							position: {
								start: { line: 0, col: 0, offset: 0 },
								end: { line: 0, col: 6, offset: 6 },
							},
						},
						{
							heading: 'SecB',
							level: 1,
							position: {
								start: { line: 4, col: 0, offset: 100 },
								end: { line: 4, col: 6, offset: 106 },
							},
						},
					],
					tags: [
						{
							tag: '#todo',
							position: {
								start: { line: 2, col: 0, offset: tagOffset },
								end: { line: 2, col: 5, offset: tagOffset + 5 },
							},
						},
					],
				},
				cfg,
			);

		const mTagA = projectVaultQueryMatch(makeMovedTagDoc(20));
		const mTagB = projectVaultQueryMatch(makeMovedTagDoc(120));
		expect(hashVaultQueryMatch(mTagA)).toBe(hashVaultQueryMatch(mTagB));
		expect(hashVaultQueryMatch(mTagA, { includeLocations: true })).not.toBe(
			hashVaultQueryMatch(mTagB, { includeLocations: true }),
		);

		// 2. Indenting Task 2 under Task 1 (same heading, same size/mtime) keeps coreDigest & locationsDigest identical while changing topologyDigest!
		const makeTaskHierarchyDoc = (md: string) => {
			const scanned = scanNoteBody(md);
			return projectVaultQueryMatch(
				normalizeObsidianMetadata(
					{
						path: 'Tasks.md',
						basename: 'Tasks',
						parent: null,
						stat: { ctime: 1000, mtime: 1000, size: 100 },
					},
					{
						headings: [
							{
								heading: 'Plan',
								level: 1,
								position: {
									start: { line: 0, col: 0, offset: 0 },
									end: { line: 0, col: 6, offset: 6 },
								},
							},
						],
					},
					cfg,
					scanned.inlineProperties,
					undefined,
					scanned.tasks,
				),
			);
		};

		const flatTasks = makeTaskHierarchyDoc('# Plan\n- [ ] Task A  \n- [ ] Task B');
		const nestedTasks = makeTaskHierarchyDoc('# Plan\n- [ ] Task A\n  - [ ] Task B');
		expect(
			hashVaultQueryResult(
				{ q: [flatTasks] },
				{ includeLocations: true, includeTopology: false },
			),
		).toBe(
			hashVaultQueryResult(
				{ q: [nestedTasks] },
				{ includeLocations: true, includeTopology: false },
			),
		);
		expect(hashVaultQueryResult({ q: [flatTasks] }, { includeTopology: true })).not.toBe(
			hashVaultQueryResult({ q: [nestedTasks] }, { includeTopology: true }),
		);

		// 3. Pass-1 static analyzer flags ignore comments & string literals and detect real usages
		const plainSrc =
			'{% # this.locations and inside %}{% raw %}{{ this.locations }} {{ a | inside: b }}{% endraw %}{{ "locations | encloses" }}';
		const plainParsed = parseRhizomeTemplatePass1(plainSrc);
		expect(parsedTemplateReferencesLocations(plainSrc, plainParsed)).toBe(false);
		expect(parsedTemplateReferencesSpatialTopology(plainSrc, plainParsed)).toBe(false);

		const locSrc = '{{ this.locations.tags | size }}';
		expect(parsedTemplateReferencesLocations(locSrc, parseRhizomeTemplatePass1(locSrc))).toBe(
			true,
		);

		const topoSrc = '{{ this.tasks | inside: this.headings }}';
		expect(
			parsedTemplateReferencesSpatialTopology(topoSrc, parseRhizomeTemplatePass1(topoSrc)),
		).toBe(true);
	});

	it('property: topologyDigest is invariant under uniform +k UTF-16 offset shifts and inside/encloses direct:true form an exact partition bijection', async () => {
		const cfg = getUtcConfig();

		// Property 1: Uniform +k offset shift invariance of topologyDigest
		await assertProperty(
			'search/span-table__topology-digest-shift-invariance',
			fc.property(
				fc.integer({ min: 0, max: 5000 }),
				fc.integer({ min: 1, max: 5000 }),
				(shiftA, shiftDelta) => {
					const shiftB = shiftA + shiftDelta;
					const mkPos = (s: number, e: number): ObsidianPosInput => ({
						start: { line: 1, col: 0, offset: s },
						end: { line: 1, col: 0, offset: e },
					});

					const buildAtShift = (k: number) =>
						normalizeObsidianMetadata(
							{
								path: 'Shift.md',
								basename: 'Shift',
								parent: null,
								stat: { ctime: 1000, mtime: 1000, size: k + 300 },
							},
							{
								headings: [
									{ heading: 'H1', level: 1, position: mkPos(k + 10, k + 20) },
									{ heading: 'H2', level: 2, position: mkPos(k + 80, k + 90) },
								],
								blocks: {
									b1: { id: 'b1', position: mkPos(k + 30, k + 60) },
								},
								tags: [
									{ tag: '#t1', position: mkPos(k + 40, k + 45) },
									{ tag: '#t2', position: mkPos(k + 110, k + 115) },
								],
							},
							cfg,
						);

					const docA = buildAtShift(shiftA);
					const docB = buildAtShift(shiftB);
					expect(docA.topologyDigest.hex).toBe(docB.topologyDigest.hex);
				},
			),
		);

		// Property 2: Exact dual bijection between `items | inside: containers as parent` and `containers | encloses: items as children, direct: true`
		await assertProperty(
			'templates/spatial-filters__inside-encloses-direct-partition-bijection',
			fc.asyncProperty(
				fc.array(
					fc.tuple(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 1, max: 30 })),
					{ minLength: 1, maxLength: 6 },
				),
				fc.array(fc.integer({ min: 0, max: 150 }), { minLength: 1, maxLength: 8 }),
				async (headingSpecs, tagOffsets) => {
					let cursor = 10;
					const headings = headingSpecs.map(([level, gap], idx) => {
						const start = cursor;
						const end = start + 5;
						cursor = end + gap;
						return {
							heading: `H${idx}`,
							level,
							position: {
								start: { line: idx, col: 0, offset: start },
								end: { line: idx, col: 5, offset: end },
							},
						};
					});
					const maxDocEnd = Math.max(cursor + 20, 200);
					const tags = tagOffsets.map((rawOff, idx) => {
						const start = Math.min(rawOff, maxDocEnd - 5);
						return {
							tag: `#tag${idx}`,
							position: {
								start: { line: 0, col: 0, offset: start },
								end: { line: 0, col: 4, offset: start + 4 },
							},
						};
					});

					const doc = normalizeObsidianMetadata(
						{
							path: 'Prop.md',
							basename: 'Prop',
							parent: null,
							stat: { ctime: 1000, mtime: 1000, size: maxDocEnd },
						},
						{ headings, tags },
						cfg,
					);
					const match = projectVaultQueryMatch(doc);

					const tpl = [
						'{% query notes %}{% endquery %}',
						'{% assign query.notes[0] as n %}',
						'{% assign (n.locations.tags | inside: n.headings as parent) as by_inside %}',
						'{% assign (n.headings | encloses: n.locations.tags as children, direct: true) as by_encloses %}',
						'{{ by_inside | json }}|||{{ by_encloses | json }}',
					].join('');

					const res = await renderRhizomeTemplate(tpl, {
						runQueries: async () => ({ notes: [match] }),
					});
					expect(res.ok).toBe(true);
					const [insideJson, enclosesJson] = res.markdown.split('|||');
					const insideRows = JSON.parse(insideJson!) as Array<{
						tag: string;
						parent: { text: string } | null;
					}>;
					const enclosesRows = JSON.parse(enclosesJson!) as Array<{
						text: string;
						children: Array<{ tag: string }>;
					}>;

					// Every tag with non-null parent appears in that exact heading's `children`, and total partitioned count matches!
					const expectedByHeading = new Map<string, string[]>();
					for (const h of enclosesRows) expectedByHeading.set(h.text, []);
					for (const row of insideRows) {
						if (row.parent !== null) {
							expectedByHeading.get(row.parent.text)!.push(row.tag);
						}
					}
					for (const h of enclosesRows) {
						expect(h.children.map((c) => c.tag)).toEqual(expectedByHeading.get(h.text));
					}

					// Verify underlying SpanRef geometry holds for every matched child
					for (let hIdx = 0; hIdx < match.headings.length; hIdx++) {
						const hSpan = getSpanRef(match.headings[hIdx]!);
						expect(hSpan).toBeDefined();
						for (let tIdx = 0; tIdx < match.locations.tags.length; tIdx++) {
							const tSpan = getSpanRef(match.locations.tags[tIdx]!);
							expect(tSpan).toBeDefined();
							if (insideRows[tIdx]?.parent?.text === match.headings[hIdx]!.text) {
								expect(spanEncloses(hSpan!, tSpan!)).toBe(true);
							}
						}
					}
				},
			),
			{ numRuns: 40 },
		);
	});
});
