import { describe, expect, it } from 'vitest';
import {
	groupFilter,
	isGroupByBucket,
	listFilter,
	parseArgListFromString,
	renderRhizomeTemplate,
	resolveListMarkers,
	sentenceFilter,
	TemporalDrop,
} from '../../src/core/templates';

describe('Liquid list and sentence filters', () => {
	describe('sentenceFilter', () => {
		it('formats 1D scalar arrays with locale-aware Intl.ListFormat conjunction and filters vacuous items', () => {
			expect(sentenceFilter(['alpha', 'beta', 'gamma'])).toBe('alpha, beta, and gamma');
			expect(sentenceFilter(['alpha', null, '', undefined, 'beta'])).toBe('alpha and beta');
			expect(sentenceFilter(['solo'])).toBe('solo');
			expect(sentenceFilter('scalar')).toBe('scalar');
			expect(sentenceFilter(42)).toBe('42');
			expect(sentenceFilter(true)).toBe('true');

			const drop = new TemporalDrop({
				start: Date.UTC(2026, 9, 15, 0, 0, 0, 0),
				end: Date.UTC(2026, 9, 16, 0, 0, 0, 0),
				grain: 'day',
				isRange: false,
				timeZone: 'UTC',
				referenceTimeMs: Date.UTC(2026, 9, 15, 0, 0, 0, 0),
				raw: '2026-10-15',
			});
			expect(sentenceFilter([drop, '2026-10-20'])).toBe('2026-10-15 and 2026-10-20');
		});

		it('returns empty string for vacuous inputs and arrays of only vacuous elements', () => {
			expect(sentenceFilter(null)).toBe('');
			expect(sentenceFilter(undefined)).toBe('');
			expect(sentenceFilter('')).toBe('');
			expect(sentenceFilter([])).toBe('');
			expect(sentenceFilter([null, undefined, '', [], {}])).toBe('');
			expect(sentenceFilter({})).toBe('');
		});

		it('ellipsizes plain objects and nested arrays inside sentence items', () => {
			expect(
				sentenceFilter([
					'alpha',
					{ path: 'Notes/A.md', size: 120 },
					{ onlyNested: { a: 1 } },
					['nested', 'array'],
				]),
			).toBe('alpha, {path: Notes/A.md, ..., size: 120}, {...}, and {...}');
		});

		it('supports custom connector string overrides and respects @language in Liquid templates', async () => {
			const mkConn = (conn: string) => ({
				positional: [conn],
				named: new Map<string, unknown>(),
				duplicateNamedKeys: [],
			});
			expect(sentenceFilter(['alpha'], mkConn('or'))).toBe('alpha');
			expect(sentenceFilter(['alpha', 'beta'], mkConn('or'))).toBe('alpha or beta');
			expect(sentenceFilter(['alpha', 'beta', 'gamma'], mkConn('or'))).toBe(
				'alpha, beta, or gamma',
			);
			expect(sentenceFilter(['alpha', 'beta', 'gamma'], mkConn('und'))).toBe(
				'alpha, beta, und gamma',
			);

			const deResult = await renderRhizomeTemplate(
				[
					'{%- assign ["scifi", "classic", "desert"] as tags -%}',
					'{{ tags | sentence }} / {{ tags | sentence: "oder" }}',
				].join('\n'),
				{
					runQueries: async () => ({}),
					runtimeContext: { language: 'de' },
				},
			);

			expect(deResult.ok).toBe(true);
			expect(deResult.markdown).toBe(
				'scifi, classic und desert / scifi, classic, oder desert',
			);

			const frResult = await renderRhizomeTemplate(
				'{%- assign ["un", "deux", "trois"] as tags -%}{{ tags | sentence }}',
				{
					runQueries: async () => ({}),
					runtimeContext: { language: 'fr' },
				},
			);
			expect(frResult.ok).toBe(true);
			expect(frResult.markdown).toBe('un, deux et trois');
		});
	});

	describe('resolveListMarkers and isGroupByBucket', () => {
		it('resolves default styles, trailing "...", explicit depth sequences, and rejects invalid markers', () => {
			expect(resolveListMarkers(undefined)).toEqual(['-', '-', '-', '-', '-', '-']);
			expect(resolveListMarkers(['1.', '...'])).toEqual(['1.', '1.', '1.', '1.', '1.', '1.']);
			expect(resolveListMarkers(['1.', '-', '...'])).toEqual(['1.', '-', '-', '-', '-', '-']);
			expect(resolveListMarkers(['1.', '-'])).toEqual(['1.', '-']);
			expect(resolveListMarkers(['-', '1.', '-', '1.', '-', '1.', '-'])).toHaveLength(7);
			expect(() => resolveListMarkers('*')).toThrow(/Invalid list marker/i);
		});

		it('identifies valid GroupByBucket records and rejects non-bucket objects', () => {
			expect(isGroupByBucket({ name: 'scifi', items: [{ a: 1 }], size: 1 })).toBe(true);
			expect(
				isGroupByBucket({
					name: null,
					items: [],
					size: 0,
					groups: [{ name: 'sub', items: [], size: 0 }],
				}),
			).toBe(true);
			expect(isGroupByBucket({ name: 'scifi', items: [], size: 0, extra: true })).toBe(false);
			expect(isGroupByBucket({ name: 'scifi', items: 'not-array', size: 0 })).toBe(false);
			expect(isGroupByBucket({ name: 'scifi', items: [] })).toBe(false);
			expect(isGroupByBucket(null)).toBe(false);
			expect(isGroupByBucket(['name', 'items', 'size'])).toBe(false);
		});
	});

	describe('listFilter on scalars, 1D arrays, multi-line strings, and vacuous inputs', () => {
		it('renders 1D scalar arrays, TemporalDrop items, and numbered lists while skipping vacuous items', () => {
			const drop = new TemporalDrop({
				start: Date.UTC(2026, 9, 15, 0, 0, 0, 0),
				end: Date.UTC(2026, 9, 16, 0, 0, 0, 0),
				grain: 'day',
				isRange: false,
				timeZone: 'UTC',
				referenceTimeMs: Date.UTC(2026, 9, 15, 0, 0, 0, 0),
				raw: '2026-10-15',
			});

			expect(listFilter(['Alpha', null, '', undefined, 42, false, drop])).toBe(
				['- Alpha', '- 42', '- false', '- 2026-10-15'].join('\n'),
			);

			expect(
				listFilter(
					['First', null, 'Second', 'Third'],
					parseArgListFromString('markers: "1."'),
				),
			).toBe(['1. First', '2. Second', '3. Third'].join('\n'));
		});

		it('returns empty string for vacuous inputs and ignores FORBIDDEN_KEYS', () => {
			expect(listFilter(null)).toBe('');
			expect(listFilter(undefined)).toBe('');
			expect(listFilter('')).toBe('');
			expect(listFilter([])).toBe('');
			expect(listFilter([null, undefined, '', [], {}])).toBe('');
			expect(listFilter({})).toBe('');

			const polluted = JSON.parse('{"__proto__": {"bad": 1}, "Title": "Clean"}') as Record<
				string,
				unknown
			>;
			expect(listFilter(polluted)).toBe('- Title: Clean');
		});

		it('normalizes line breaks and indents continuation lines to match bullet depth', () => {
			const items = ['Line 1\nLine 2\r\nLine 3\rLine 4', 'Single line'];
			expect(listFilter(items)).toBe(
				['- Line 1', '  Line 2', '  Line 3', '  Line 4', '- Single line'].join('\n'),
			);

			const nested = {
				Section: {
					Note: 'First line\nSecond line',
				},
			};
			expect(listFilter(nested)).toBe(
				['- Section', '  - Note: First line', '    Second line'].join('\n'),
			);
		});
	});

	describe('listFilter on plain objects and object arrays with leaf selectors and horizon collapsing', () => {
		const books = [
			{
				file: { path: 'Books/Dune.md', basename: 'Dune', size: 420 },
				tags: ['scifi', 'classic', 'desert'],
				properties: {
					author: 'Frank Herbert',
					rating: 5,
					published: '1965-08-01',
				},
			},
			{
				file: { path: 'Books/Neuromancer.md', basename: 'Neuromancer', size: 310 },
				tags: ['scifi', 'cyberpunk'],
				properties: {
					author: 'William Gibson',
					rating: 4.5,
					published: '1984-07-01',
				},
			},
		];

		it('renders 1-key projected objects directly as headline bullets and increments ordered indices for nested 1-key values', () => {
			expect(listFilter(books, parseArgListFromString('file.basename'))).toBe(
				['- Dune', '- Neuromancer'].join('\n'),
			);
			expect(listFilter(books, parseArgListFromString('file.basename, markers: "1."'))).toBe(
				['1. Dune', '2. Neuromancer'].join('\n'),
			);
			expect(listFilter(books, parseArgListFromString('tags, markers: ["1.", "-"]'))).toBe(
				[
					'1. tags',
					'  - scifi',
					'  - classic',
					'  - desert',
					'2. tags',
					'  - scifi',
					'  - cyberpunk',
				].join('\n'),
			);
			expect(listFilter({ outer: { inner: { empty: null } }, valid: 'ok' })).toBe(
				'- valid: ok',
			);
		});

		it('renders 2+-key projected objects with 1st key as headline and remaining keys at depth + 1', () => {
			expect(
				listFilter(
					books,
					parseArgListFromString(
						'file.basename, properties.author as Author, properties.rating as Rating',
					),
				),
			).toBe(
				[
					'- Dune',
					'  - Author: Frank Herbert',
					'  - Rating: 5',
					'- Neuromancer',
					'  - Author: William Gibson',
					'  - Rating: 4.5',
				].join('\n'),
			);

			expect(
				listFilter(
					books,
					parseArgListFromString(
						'file.basename, properties.author as Author, properties.rating as Rating, markers: "1."',
					),
				),
			).toBe(
				[
					'1. Dune',
					'  - Author: Frank Herbert and Rating: 5',
					'2. Neuromancer',
					'  - Author: William Gibson and Rating: 4.5',
				].join('\n'),
			);

			expect(
				listFilter(
					books,
					parseArgListFromString(
						'file.basename, properties.author as Author, properties.rating as Rating, properties.published as Published, markers: "1."',
					),
				),
			).toBe(
				[
					'1. Dune',
					'  - Author: Frank Herbert, Rating: 5, and Published: 1965-08-01',
					'2. Neuromancer',
					'  - Author: William Gibson, Rating: 4.5, and Published: 1984-07-01',
				].join('\n'),
			);
		});

		it('renders a single root plain object with key: value pairs and nested arrays/objects', () => {
			const rootObj = {
				Author: 'Frank Herbert',
				Year: 1965,
				Tags: ['scifi', 'classic'],
				Empty: null,
			};

			expect(listFilter(rootObj)).toBe(
				[
					'- Author: Frank Herbert',
					'- Year: 1965',
					'- Tags',
					'  - scifi',
					'  - classic',
				].join('\n'),
			);

			expect(listFilter(rootObj, parseArgListFromString('markers: "1."'))).toBe(
				[
					'1. Author: Frank Herbert',
					'2. Year: 1965',
					'3. Tags',
					'  - scifi and classic',
				].join('\n'),
			);
		});
	});

	describe('listFilter with group buckets and (size) vs (size+) horizon badges', () => {
		const tasks = [
			{
				file: { basename: 'Task A' },
				properties: { status: 'open', priority: 'high', owner: 'Alice' },
			},
			{
				file: { basename: 'Task B' },
				properties: { status: 'open', priority: 'low', owner: 'Bob' },
			},
			{
				file: { basename: 'Task C' },
				properties: { status: null, priority: 'high', owner: 'Carol' },
			},
		];

		it('renders 1-level group with (size) when not truncated and (size+) when truncated at the horizon', () => {
			const grouped = groupFilter(tasks, parseArgListFromString('properties.status'));

			expect(listFilter(grouped, parseArgListFromString('file.basename'))).toBe(
				['- open (2)', '  - Task A', '  - Task B', '- (1)', '  - Task C'].join('\n'),
			);

			expect(
				listFilter(grouped, parseArgListFromString('file.basename, markers: "1."')),
			).toBe(['1. open (2+)', '  - Task A and Task B', '2. (1+)', '  - Task C'].join('\n'));
		});

		it('renders multi-level group trees and propagates (size+) when any descendant hits the horizon', () => {
			const multiGrouped = groupFilter(
				tasks,
				parseArgListFromString('properties.status, properties.priority'),
			);

			expect(
				listFilter(
					multiGrouped,
					parseArgListFromString('file.basename, markers: ["1.", "-", "..."]'),
				),
			).toBe(
				[
					'1. open (2)',
					'  - high (1)',
					'    - Task A',
					'  - low (1)',
					'    - Task B',
					'2. (1)',
					'  - high (1)',
					'    - Task C',
				].join('\n'),
			);

			expect(
				listFilter(
					multiGrouped,
					parseArgListFromString('file.basename, markers: ["1.", "-"]'),
				),
			).toBe(
				[
					'1. open (2+)',
					'  - high (1+)',
					'    - Task A',
					'  - low (1+)',
					'    - Task B',
					'2. (1+)',
					'  - high (1+)',
					'    - Task C',
				].join('\n'),
			);

			expect(
				listFilter(multiGrouped, parseArgListFromString('file.basename, markers: "1."')),
			).toBe(
				['1. open (2+)', '  - high (1+) and low (1+)', '2. (1+)', '  - high (1+)'].join(
					'\n',
				),
			);
		});

		it('integrates end-to-end with group, unnamed single-arg headline projection, and @language in renderRhizomeTemplate', async () => {
			const rendered = await renderRhizomeTemplate(
				[
					'{%- query tasks -%}#task{%- endquery -%}',
					'{{ query.tasks | group: properties.status | list: file.basename, markers: "1." }}',
					'---',
					'{{ query.tasks | list: (@item.file.basename | append: " (" | append: @item.properties.owner | append: ")") }}',
					'---',
					'{{ ["alpha", "beta"] | list: (@item | upper) }}',
				].join('\n'),
				{
					runQueries: async () => ({ tasks }),
					runtimeContext: { language: 'de' },
				},
			);

			expect(rendered.ok).toBe(true);
			expect(rendered.markdown).toBe(
				[
					'1. open (2+)',
					'  - Task A und Task B',
					'2. (1+)',
					'  - Task C',
					'---',
					'- Task A (Alice)',
					'- Task B (Bob)',
					'- Task C (Carol)',
					'---',
					'- ALPHA',
					'- BETA',
				].join('\n'),
			);
		});

		it('renders NormalizedTask checkboxes natively and supports "- [ ]" / "- [x]" markers across | list and | heading', async () => {
			const normalizedTasks = [
				{
					text: 'Draft encounter table',
					status: 'todo' as const,
					symbol: ' ',
					done: false,
					priority: 'high' as const,
					due: '2026-12-15',
					scheduled: null,
					start: null,
					created: null,
					completed: null,
					cancelled: null,
					repeat: null,
					id: null,
					dependsOn: [],
					tags: [],
					origin: 'Session 1.md#L10',
				},
				{
					text: 'Paint miniatures',
					status: 'in_progress' as const,
					symbol: '/',
					done: false,
					priority: 'medium' as const,
					due: null,
					scheduled: null,
					start: null,
					created: null,
					completed: null,
					cancelled: null,
					repeat: null,
					id: null,
					dependsOn: [],
					tags: [],
					origin: 'Session 1.md#L11',
				},
				{
					text: 'Book room',
					status: 'done' as const,
					symbol: 'x',
					done: true,
					priority: 'normal' as const,
					due: null,
					scheduled: null,
					start: null,
					created: null,
					completed: '2026-12-08',
					cancelled: null,
					repeat: null,
					id: null,
					dependsOn: [],
					tags: [],
					origin: 'Session 1.md#L12',
				},
			];

			expect(listFilter(normalizedTasks)).toBe(
				['- [ ] Draft encounter table', '- [/] Paint miniatures', '- [x] Book room'].join(
					'\n',
				),
			);
			expect(listFilter(normalizedTasks[2])).toBe('- [x] Book room');
			expect(listFilter(normalizedTasks, parseArgListFromString('markers: "1."'))).toBe(
				[
					'1. [ ] Draft encounter table',
					'2. [/] Paint miniatures',
					'3. [x] Book room',
				].join('\n'),
			);
			expect(listFilter(normalizedTasks, parseArgListFromString('markers: "- [ ]"'))).toBe(
				['- [ ] Draft encounter table', '- [ ] Paint miniatures', '- [ ] Book room'].join(
					'\n',
				),
			);
			expect(
				listFilter(
					['Buy snacks', 'Print maps'],
					parseArgListFromString('markers: "- [x]"'),
				),
			).toBe(['- [x] Buy snacks', '- [x] Print maps'].join('\n'));
			expect(listFilter(normalizedTasks, parseArgListFromString('text, due'))).toBe(
				[
					'- [ ] Draft encounter table',
					'  - due: 2026-12-15',
					'- [/] Paint miniatures',
					'- [x] Book room',
				].join('\n'),
			);

			const headingRes = await renderRhizomeTemplate(
				'{%- heading 6 -%}{{ ["Step A", "Step B"] | heading: level: "demote", markers: "- [ ]" }}{%- endheading -%}',
				{ runQueries: async () => ({}) },
			);
			expect(headingRes.ok).toBe(true);
			expect(headingRes.markdown.trim()).toBe(['- [ ] Step A', '- [ ] Step B'].join('\n'));
		});
	});
});
