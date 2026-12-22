import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	digestBodyScanResult,
	extractDataviewInlinePropertiesFromLine,
	extractTaskFromLine,
	maskInlineCodeAndMath,
	scanNoteBody,
} from '../../src/core/scanner';
import {
	analyzeQueryExplain,
	compileQuery,
	EMPTY_FROZEN_ARRAY,
	evaluateDoc,
	getOrBuildFrozenLocations,
	getOrBuildFrozenProperties,
	initEngineConfig,
	normalizeObsidianMetadata,
} from '../../src/core/search';
import { buildRhizomeTemplateContext, HOST_QUERY_KEY } from '../../src/core/templates';
import { digestNormalizedDocument } from '../../src/core/cache/doc-digest';

describe('maskInlineCodeAndMath', () => {
	it('masks single and multi-backtick code spans and inline math while preserving exact UTF-16 length', () => {
		const line =
			'Before `[fake:: 1]` middle ``[also:: `fake`]`` math $[math:: 2]$ display $$[disp:: 3]$$ after [real:: 4]';
		const masked = maskInlineCodeAndMath(line);

		expect(masked.length).toBe(line.length);
		expect(masked).not.toContain('fake');
		expect(masked).not.toContain('math::');
		expect(masked).not.toContain('disp::');
		expect(masked).toContain('[real:: 4]');
		expect(masked.indexOf('[real:: 4]')).toBe(line.indexOf('[real:: 4]'));
	});

	it('leaves currency amounts and comments unmasked', () => {
		const line = 'Cost is $5 and $10 %% [hidden:: secret] %% <!-- (htmlHidden:: val) -->';
		const masked = maskInlineCodeAndMath(line);

		expect(masked).toBe(line);
	});
});

describe('extractDataviewInlinePropertiesFromLine', () => {
	it('extracts bracketed and parenthesized fields, nested wikilinks, escaped brackets, and empty values', () => {
		const line =
			'Lead [Owner:: [[People/Alice|Alice]]] (Estimate :: 3h) [Empty::   ] [Escaped:: a \\] b] [[Wiki::NotProp]]';
		const masked = maskInlineCodeAndMath(line);
		const props = extractDataviewInlinePropertiesFromLine(line, masked, 5, 100);

		expect(props).toEqual([
			{
				key: 'Owner',
				value: '[[People/Alice|Alice]]',
				source: 'dataview',
				line: 5,
				position: {
					start: { line: 4, col: 5, offset: 105 },
					end: { line: 4, col: 37, offset: 137 },
				},
			},
			{
				key: 'Estimate',
				value: '3h',
				source: 'dataview',
				line: 5,
				position: {
					start: { line: 4, col: 38, offset: 138 },
					end: { line: 4, col: 54, offset: 154 },
				},
			},
			{
				key: 'Empty',
				value: null,
				source: 'dataview',
				line: 5,
				position: {
					start: { line: 4, col: 55, offset: 155 },
					end: { line: 4, col: 67, offset: 167 },
				},
			},
			{
				key: 'Escaped',
				value: 'a \\] b',
				source: 'dataview',
				line: 5,
				position: {
					start: { line: 4, col: 68, offset: 168 },
					end: { line: 4, col: 86, offset: 186 },
				},
			},
		]);

		// Reject empty or code-masked keys without pairing a later '::' across the rejected '::'
		const malformedLine = '[:: a:: b] [`masked`:: c:: d] [valid:: ok]';
		const malformedProps = extractDataviewInlinePropertiesFromLine(
			malformedLine,
			maskInlineCodeAndMath(malformedLine),
			1,
			0,
		);
		expect(malformedProps.map((p) => ({ key: p.key, value: p.value }))).toEqual([
			{ key: 'valid', value: 'ok' },
		]);
	});
});

describe('extractTaskFromLine & scanNoteBody', () => {
	it('parses all 11 emoji task signifiers, interleaved tags, custom properties, and trailing blockId into the clean-break task schema', () => {
		const line =
			'- [x] Ship release #release/v1 [component:: core] (reviewer:: Bob) 🔺 ➕ 2026-01-01 🛫 2026-01-05 ⏳ 2026-01-10 📅 2026-01-15 ✅ 2026-01-14 ❌ 2026-01-16 🔁 every week 🏁 delete 🆔 rel-1 ⛔ dep-a, dep-b #urgent ^task-blk';
		const masked = maskInlineCodeAndMath(line);
		const task = extractTaskFromLine(line, masked, 12, 240);

		expect(task).not.toBeNull();
		expect(task).toMatchObject({
			status: 'done',
			symbol: 'x',
			done: true,
			cancelled: false,
			text: 'Ship release #release/v1 [component:: core] (reviewer:: Bob) #urgent',
			priority: 'highest',
			created: '2026-01-01',
			planned: '2026-01-05..2026-01-10',
			started: null,
			due: '2026-01-15',
			ended: '2026-01-14',
			effort: null,
			modified: null,
			recurrence: 'every week',
			id: 'task-blk',
			dependsOn: ['dep-a', 'dep-b'],
			tags: ['release/v1', 'urgent'],
			blockId: 'task-blk',
		});
		expect('completed' in (task ?? {})).toBe(false);
		expect('scheduled' in (task ?? {})).toBe(false);
		expect('start' in (task ?? {})).toBe(false);
		expect('repeat' in (task ?? {})).toBe(false);
		expect('cleanText' in (task ?? {})).toBe(false);
		expect('statusType' in (task ?? {})).toBe(false);
		expect('priorityNumber' in (task ?? {})).toBe(false);
		expect('onCompletion' in (task ?? {})).toBe(false);
		expect('properties' in (task ?? {})).toBe(false);
	});

	it('migrates all 11 Dataview task signifiers with optional trailing commas into the clean-break 20-field Tasks schema', () => {
		const dvLine =
			'1. [/] Migrate schema [priority:: high], [created:: 2026-02-01] (start:: 2026-02-02) [scheduled:: 2026-02-03] [due:: 2026-02-10] [completion:: 2026-02-09] [cancelled:: 2026-02-11] [repeat:: every 2 weeks] [onCompletion:: keep] [id:: mig-1] [dependsOn:: init-1, init-2]';
		const dvTask = extractTaskFromLine(dvLine, maskInlineCodeAndMath(dvLine), 3, 20);

		expect(dvTask).toMatchObject({
			status: 'in_progress',
			symbol: '/',
			done: false,
			cancelled: false,
			text: 'Migrate schema',
			priority: 'high',
			created: '2026-02-01',
			planned: '2026-02-02..2026-02-03',
			started: null,
			due: '2026-02-10',
			ended: '2026-02-09',
			recurrence: 'every 2 weeks',
			id: 'mig-1',
			dependsOn: ['init-1', 'init-2'],
		});

		const mixedLine = '> - [-] Audit logs ⏫ [due:: 2026-03-01] ❌ 2026-02-28';
		const mixedTask = extractTaskFromLine(mixedLine, maskInlineCodeAndMath(mixedLine), 4, 50);
		expect(mixedTask).toMatchObject({
			status: 'cancelled',
			symbol: '-',
			done: false,
			cancelled: true,
			priority: 'high',
			due: '2026-03-01',
			ended: '2026-02-28',
		});

		for (const sym of ['?', 'h', 'H']) {
			const holdLine = `* [${sym}] Investigate spike`;
			const holdTask = extractTaskFromLine(holdLine, maskInlineCodeAndMath(holdLine), 5, 80);
			expect(holdTask).toMatchObject({
				status: 'todo',
				symbol: sym,
				done: false,
				cancelled: false,
				priority: 'normal',
			});
			expect(holdTask?.dependsOn).toBe(EMPTY_FROZEN_ARRAY);
			expect(holdTask?.tags).toBe(EMPTY_FROZEN_ARRAY);
		}

		const nonTaskLine = '+ [~] Informational item 🗓️ 2026-04-01 ⌛ 2026-03-20';
		const nonTask = extractTaskFromLine(
			nonTaskLine,
			maskInlineCodeAndMath(nonTaskLine),
			6,
			100,
		);
		expect(nonTask).toMatchObject({
			status: 'non_task',
			symbol: '~',
			done: false,
			cancelled: false,
			due: '2026-04-01',
			planned: '2026-03-20',
		});
	});

	it('normalizes [!]/critical priority, legacy 🛫+⏳ planned intervals, unadorned [x]/[-], ^block-id vs 🆔 origin rebinding, and half-open integer-day duration', () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected valid config');
		const config = cfgRes.config;

		const lines = [
			'- [!] Checkbox bang task',
			'- [ ] Trailing bang marker [!]',
			'- [ ] Critical DV task [priority:: Critical]',
			'- [ ] Only start 🛫 2026-03-01 📅 2026-03-05',
			'- [ ] Identical start+scheduled 🛫 2026-03-10 ⏳ 2026-03-10 📅 2026-03-10',
			'- [ ] Inverted start+scheduled 🛫 2026-03-12 ⏳ 2026-03-08 📅 2026-03-10',
			'- [x] Buy milk',
			'- [-] Skip item',
			'- [ ] Legacy ID only 🆔 leg-99',
			'- [ ] Both IDs 🆔 leg-ignored ^real-blk',
		];
		const md = lines.join('\n');
		const scanned = scanNoteBody(md);
		const doc = normalizeObsidianMetadata(
			{
				path: 'Notes/Tasks.md',
				basename: 'Tasks',
				parent: { path: 'Notes' },
				stat: { ctime: 1700000000000, mtime: 1700000000000, size: md.length },
			},
			{
				blocks: {
					'real-blk': {
						id: 'real-blk',
						position: {
							start: { line: 9, col: 0, offset: 0 },
							end: { line: 9, col: 40, offset: 40 },
						},
					},
				},
			},
			config,
			scanned.inlineProperties,
			undefined,
			scanned.tasks,
		);

		expect(doc.tasks[0]).toMatchObject({ status: 'todo', symbol: '!', priority: 'highest' });
		expect(doc.tasks[1]).toMatchObject({
			text: 'Trailing bang marker',
			status: 'todo',
			priority: 'highest',
		});
		expect(doc.tasks[2]).toMatchObject({
			text: 'Critical DV task',
			priority: 'highest',
		});
		// [2026-03-01, 2026-03-06) -> 5d
		expect(doc.tasks[3]).toMatchObject({
			planned: '2026-03-01',
			started: null,
			due: '2026-03-05',
			duration: 5,
		});
		// Identical D1 == D2 deduplicates to '2026-03-10'; same-day due -> 1d
		expect(doc.tasks[4]).toMatchObject({
			planned: '2026-03-10',
			due: '2026-03-10',
			duration: 1,
		});
		// Inverted D1 > D2 -> 🛫 wins ('2026-03-12'); due '2026-03-10' <= start -> duration: null
		expect(doc.tasks[5]).toMatchObject({
			planned: '2026-03-12',
			due: '2026-03-10',
			duration: null,
		});
		// Unadorned [x] and [-] keep ended: null, duration: null
		expect(doc.tasks[6]).toMatchObject({
			done: true,
			cancelled: false,
			ended: null,
			duration: null,
		});
		expect('completed' in doc.tasks[6]!).toBe(false);
		expect(doc.tasks[7]).toMatchObject({
			done: false,
			cancelled: true,
			ended: null,
			duration: null,
		});
		// Legacy 🆔 sets id without synthesizing #^leg-99 in origin; trailing ^real-blk sets both
		expect(doc.tasks[8]).toMatchObject({
			id: 'leg-99',
			origin: 'Notes/Tasks.md',
		});
		expect(doc.tasks[9]).toMatchObject({
			id: 'real-blk',
			origin: 'Notes/Tasks.md#^real-blk',
		});
	});

	it('skips frontmatter, fenced code, and math blocks, indexes non-signifier inline properties on task lines, and computes full subtask subtreeEndOffset spans', () => {
		const markdown = [
			'---',
			'title: Demo',
			'---',
			'Note prop [status:: active] and hidden %% (secret:: 42) %%',
			'Inline code `[ignored:: 1]` and math $[ignoredMath:: 2]$',
			'```ts',
			'- [ ] Fake task inside code block [leaked:: no]',
			'[codeProp:: ignored]',
			'```',
			'$$',
			'[mathProp:: ignored]',
			'$$',
			'- [ ] Parent task [taskOnly:: alpha] 📅 2026-05-01 [due:: 2026-05-01]',
			'  - [x] Child task `[due:: 2099-01-01]` [taskOnly:: beta] ^child-1',
			'    - Indented note under child',
			'- [ ] Sibling task',
		].join('\n');

		const scanned = scanNoteBody(markdown);
		expect(
			scanned.inlineProperties.map((p) => ({ key: p.key, value: p.value, line: p.line })),
		).toEqual([
			{ key: 'status', value: 'active', line: 4 },
			{ key: 'taskOnly', value: 'alpha', line: 13 },
			{ key: 'taskOnly', value: 'beta', line: 14 },
		]);

		expect(scanned.tasks).toHaveLength(3);
		expect(scanned.tasks[0]).toMatchObject({
			text: 'Parent task [taskOnly:: alpha]',
			due: '2026-05-01',
		});
		expect(scanned.tasks[1]).toMatchObject({
			text: 'Child task `[due:: 2099-01-01]` [taskOnly:: beta]',
			due: null,
			blockId: 'child-1',
		});
		// Parent task's subtreeEndOffset covers both Child task and its indented note, stopping before Sibling task
		expect(scanned.tasks[0]!.subtreeEndOffset).toBe(scanned.tasks[1]!.subtreeEndOffset);
		expect(scanned.tasks[0]!.subtreeEndOffset).toBeLessThan(
			scanned.tasks[2]!.position!.start.offset,
		);
	});

	it('integrates scanned tasks and Dataview inline properties into normalizeObsidianMetadata, tasks: scope, and @this.tasks', () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected valid config');
		const config = cfgRes.config;

		const markdown = [
			'# Roadmap',
			'Owner is [owner:: Alice].',
			'- [ ] Write specification 📅 2026-06-01 [effort:: 2d]',
			'- [x] Review PR ^pr-block',
		].join('\n');

		const scanned = scanNoteBody(markdown);
		const doc = normalizeObsidianMetadata(
			{
				path: 'Projects/Roadmap.md',
				basename: 'Roadmap',
				parent: { path: 'Projects' },
				stat: { ctime: 1700000000000, mtime: 1700000000000, size: markdown.length },
			},
			{
				headings: [
					{
						heading: 'Roadmap',
						level: 1,
						position: {
							start: { line: 0, col: 0, offset: 0 },
							end: { line: 0, col: 9, offset: 9 },
						},
					},
				],
				blocks: {
					'pr-block': {
						id: 'pr-block',
						position: {
							start: { line: 3, col: 0, offset: 88 },
							end: { line: 3, col: 26, offset: 114 },
						},
					},
				},
			},
			config,
			scanned.inlineProperties,
			undefined,
			scanned.tasks,
		);

		const props = getOrBuildFrozenProperties(doc);
		expect(props['owner']).toBe('Alice');
		expect(props['effort']).toBe('2d');

		const locs = getOrBuildFrozenLocations(doc);
		expect(locs.properties).toEqual([
			{
				property: 'owner',
				contexts: EMPTY_FROZEN_ARRAY,
				tags: EMPTY_FROZEN_ARRAY,
				value: 'Alice',
				source: 'dataview',
				origin: 'Projects/Roadmap.md#Roadmap',
			},
			{
				property: 'effort',
				contexts: EMPTY_FROZEN_ARRAY,
				tags: EMPTY_FROZEN_ARRAY,
				value: '2d',
				source: 'dataview',
				origin: 'Projects/Roadmap.md#Roadmap',
			},
		]);

		expect(doc.tasks).toHaveLength(2);
		expect(Object.keys(doc.tasks[0]!)).toEqual([
			'text',
			'status',
			'symbol',
			'done',
			'cancelled',
			'priority',
			'planned',
			'started',
			'due',
			'ended',
			'duration',
			'effort',
			'recurrence',
			'created',
			'modified',
			'id',
			'dependsOn',
			'blocked',
			'tags',
			'origin',
		]);
		expect(doc.tasks[0]?.origin).toBe('Projects/Roadmap.md#Roadmap');
		expect(doc.tasks[1]?.origin).toBe('Projects/Roadmap.md#^pr-block');

		// Liquid-harmonized tasks.text & correlated tasks { ... } filter
		const q1 = compileQuery('tasks.text contains "specification"', config, 1700000000000);
		expect(q1.executable).toBe(true);
		expect(evaluateDoc(doc, q1.prepared!)).toBe(true);

		// this.tasks resolution
		const q2 = compileQuery('tasks.text == this.tasks.0.text', config, 1700000000000, doc);
		expect(q2.executable).toBe(true);
		expect(evaluateDoc(doc, q2.prepared!)).toBe(true);

		// Liquid template context exposes `this.tasks` on `◊host`
		const tplCtx = buildRhizomeTemplateContext({ [HOST_QUERY_KEY]: [doc] });
		expect((tplCtx['this'] as { tasks: unknown[] }).tasks).toEqual(doc.tasks);

		// Explain plan for tasks.text
		const explained = analyzeQueryExplain(
			'tasks.text contains "Write specification"',
			{
				timeZone: 'UTC',
				propertyTypes: {},
			},
			1700000000000,
		);
		expect(explained.astBullets.join('\n')).toContain('contains `Write specification`');
		expect(explained.astBullets.join('\n')).toContain('`tasks.text`');

		// Document digest changes when tasks change
		const docWithoutTasks = normalizeObsidianMetadata(
			{
				path: 'Projects/Roadmap.md',
				basename: 'Roadmap',
				parent: { path: 'Projects' },
				stat: { ctime: 1700000000000, mtime: 1700000000000, size: markdown.length },
			},
			null,
			config,
			scanned.inlineProperties,
			undefined,
			[],
		);
		expect(digestNormalizedDocument(doc)).not.toBe(digestNormalizedDocument(docWithoutTasks));
	});

	it('property: top-level prose-only edits that do not introduce tasks or inline properties preserve task fields and trailing invariance', () => {
		const safeTopLevelProseArb = fc
			.string({ maxLength: 60 })
			.filter(
				(s) =>
					!/^[ \t>]/.test(s) &&
					!s.includes('::') &&
					!s.includes('$$') &&
					!s.includes('```') &&
					!s.includes('~~~') &&
					!s.includes('%%') &&
					!s.includes('<!--') &&
					!s.includes('\n') &&
					!s.includes('\r') &&
					!/^([-*+]|[0-9]+[.)]) +\[.\]/.test(s),
			);

		fc.assert(
			fc.property(safeTopLevelProseArb, safeTopLevelProseArb, (proseA, proseB) => {
				const baseTask = '- [ ] Implement feature 📅 2026-07-01 [team:: core]';
				const docA = `${proseA}\n${baseTask}`;
				const docB = `${proseB}\n${baseTask}`;
				const scanA = scanNoteBody(docA);
				const scanB = scanNoteBody(docB);
				expect(scanA.inlineProperties.map((p) => ({ key: p.key, value: p.value }))).toEqual(
					[{ key: 'team', value: 'core' }],
				);
				expect(scanB.inlineProperties.map((p) => ({ key: p.key, value: p.value }))).toEqual(
					[{ key: 'team', value: 'core' }],
				);
				expect(scanA.tasks[0]?.text).toBe(scanB.tasks[0]?.text);
				expect(scanA.tasks[0]?.due).toBe(scanB.tasks[0]?.due);
			}),
			{ numRuns: 50 },
		);

		// Appending top-level trailing prose lines after tasks/inline properties keeps line/offset/subtreeEndOffset identical
		fc.assert(
			fc.property(safeTopLevelProseArb, safeTopLevelProseArb, (tailA, tailB) => {
				const prefix = '[status:: active]\n- [ ] Ship v1 📅 2026-08-01';
				const resA = scanNoteBody(`${prefix}\n${tailA}`);
				const resB = scanNoteBody(`${prefix}\n${tailB}`);
				expect(digestBodyScanResult(resA)).toBe(digestBodyScanResult(resB));
			}),
			{ numRuns: 50 },
		);
	});

	it('scans Rhizome single (./!), pair (~), and bare carriers alongside Dataview fallback in ascending offset order while skipping PositionMarkers', () => {
		const markdown = [
			'%% ◊prepend — top anchor %%',
			'Intro [dv_first:: 1] then %%.dot_prop>ctx:: alpha%% and %%!bang_prop:: beta%%.',
			'Prose %%~(pair_a|pair_b)::%%visible text%%~ closer%% plus (dv_after:: 2).',
			'- Cost (USD) > ch1:: 42',
			'- (dv_paren:: 3)',
			'%%! ◊append — bottom anchor %%',
		].join('\n');

		const scanned = scanNoteBody(markdown);
		expect(
			scanned.inlineProperties.map((p) => ({
				key: p.key,
				contexts: p.contexts,
				value: p.value,
				source: p.source,
				line: p.line,
				rawContent: p.rawContent,
			})),
		).toEqual([
			{
				key: 'dv_first',
				contexts: [],
				value: '1',
				source: 'dataview',
				line: 2,
				rawContent: ' 1',
			},
			{
				key: 'dot_prop',
				contexts: ['ctx'],
				value: 'alpha',
				source: 'rhizome',
				line: 2,
				rawContent: ' alpha',
			},
			{
				key: 'bang_prop',
				contexts: [],
				value: 'beta',
				source: 'rhizome',
				line: 2,
				rawContent: ' beta',
			},
			{
				key: 'pair_a',
				contexts: [],
				value: 'visible text',
				source: 'rhizome',
				line: 3,
				rawContent: 'visible text',
			},
			{
				key: 'pair_b',
				contexts: [],
				value: 'visible text',
				source: 'rhizome',
				line: 3,
				rawContent: 'visible text',
			},
			{
				key: 'dv_after',
				contexts: [],
				value: '2',
				source: 'dataview',
				line: 3,
				rawContent: ' 2',
			},
			{
				key: 'Cost (USD)',
				contexts: ['ch1'],
				value: '42',
				source: 'rhizome',
				line: 4,
				rawContent: ' 42',
			},
			{
				key: 'dv_paren',
				contexts: [],
				value: '3',
				source: 'dataview',
				line: 5,
				rawContent: ' 3',
			},
		]);

		for (let i = 1; i < scanned.inlineProperties.length; i++) {
			expect(scanned.inlineProperties[i - 1]!.position!.start.offset).toBeLessThanOrEqual(
				scanned.inlineProperties[i]!.position!.start.offset,
			);
		}
	});

	it('preserves container-prefix tasks (- [ ] %%) and extends parent task subtrees across multi-line block comments with unindented lines', () => {
		const markdown = [
			'- [ ] %%',
			'container comment body',
			'%%',
			'  - [x] Child under container-comment task',
			'- [ ] Outer parent task',
			'  %%',
			'unindented interior comment line',
			'  %%',
			'  - [ ] Child after indented block comment',
		].join('\n');

		const scanned = scanNoteBody(markdown);
		expect(
			scanned.tasks.map((t) => ({
				text: t.text,
				status: t.status,
				startOffset: t.position?.start?.offset,
				subtreeEndOffset: t.subtreeEndOffset,
			})),
		).toEqual([
			{
				text: '',
				status: 'todo',
				startOffset: 0,
				subtreeEndOffset: markdown.indexOf('\n- [ ] Outer parent task'),
			},
			{
				text: 'Child under container-comment task',
				status: 'done',
				startOffset: markdown.indexOf('  - [x] Child under container-comment task'),
				subtreeEndOffset: markdown.indexOf('\n- [ ] Outer parent task'),
			},
			{
				text: 'Outer parent task',
				status: 'todo',
				startOffset: markdown.indexOf('- [ ] Outer parent task'),
				subtreeEndOffset: markdown.length,
			},
			{
				text: 'Child after indented block comment',
				status: 'todo',
				startOffset: markdown.indexOf('  - [ ] Child after indented block comment'),
				subtreeEndOffset: markdown.length,
			},
		]);
	});
});
