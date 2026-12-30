import { describe, expect, it, vi } from 'vitest';
import { scanNoteBody } from '../../src/core/scanner';
import {
	buildPropertiesViews,
	coercePropertyValue,
	compileQuery,
	createOriginTargetResolver,
	EMPTY_FROZEN_ARRAY,
	evaluateDoc,
	FORBIDDEN_KEYS,
	getOrBuildFrozenLocations,
	getOrBuildFrozenProperties,
	initEngineConfig,
	MAX_SAFE_EPOCH_MS,
	normalizeObsidianMetadata,
	resolveQueryPropertyType,
	resolveUserPropertyType,
	sanitizeLineNumber,
	sanitizeScalar,
	type ObsidianFileInput,
	type ResolvedEngineConfig,
} from '../../src/core/search';
import {
	HOST_QUERY_KEY,
	projectVaultQueryMatch,
	renderRhizomeTemplate,
} from '../../src/core/templates';
import { oracleEvaluateDoc } from '../helpers/oracle';

function getStandardConfig(): ResolvedEngineConfig {
	const res = initEngineConfig({
		timeZone: 'America/New_York',
		propertyTypes: {
			score: 'number',
			priority: 'number',
			meeting: 'datetime',
			due: 'date',
			modified: 'date',
			sprint: 'date',
			status: 'text',
			done: 'checkbox',
		},
	});
	if (!res.ok) throw new Error('Expected valid config');
	return res.config;
}

function makeFile(overrides: Partial<ObsidianFileInput> = {}): ObsidianFileInput {
	return {
		path: 'Notes/A.md',
		name: 'A.md',
		basename: 'A',
		extension: 'md',
		parent: { path: 'Notes' },
		stat: {
			ctime: 1700000000000,
			mtime: 1700000005000,
			size: 512,
		},
		...overrides,
	};
}

describe('property-coercion helpers', () => {
	it('sanitizes non-clean scalars', () => {
		expect(sanitizeScalar(undefined)).toEqual({ valid: true, scalar: null });
		expect(sanitizeScalar(null)).toEqual({ valid: true, scalar: null });
		expect(sanitizeScalar(Number.NaN)).toEqual({ valid: true, scalar: null });
		expect(sanitizeScalar(Number.NEGATIVE_INFINITY)).toEqual({ valid: true, scalar: null });
		expect(sanitizeScalar(new Date('2026-10-22T15:30:00.000Z'))).toEqual({
			valid: true,
			scalar: '2026-10-22T15:30:00.000Z',
		});
		expect(sanitizeScalar(new Date('not-a-date'))).toEqual({ valid: true, scalar: null });
		expect(sanitizeScalar({ nested: true })).toEqual({ valid: false, scalar: null });
		expect(sanitizeScalar(['nested'])).toEqual({ valid: false, scalar: null });
	});

	it('sanitizes 1-based line numbers', () => {
		expect(sanitizeLineNumber(1)).toBe(1);
		expect(sanitizeLineNumber(42)).toBe(42);
		expect(sanitizeLineNumber(0)).toBeNull();
		expect(sanitizeLineNumber(-5)).toBeNull();
		expect(sanitizeLineNumber(1.5)).toBeNull();
		expect(sanitizeLineNumber(Number.NaN)).toBeNull();
		expect(sanitizeLineNumber(null)).toBeNull();
		expect(sanitizeLineNumber(undefined)).toBeNull();
	});

	it('resolves user vs query property types with correct virtual key precedence', () => {
		const config = getStandardConfig();
		const reg = config.propertyTypes;

		// System metadata keys are promoted to scopes rather than user properties
		expect(resolveUserPropertyType('tags', reg)).toBe('text');
		expect(resolveUserPropertyType('tag', reg)).toBe('text');
		expect(resolveUserPropertyType('aliases', reg)).toBe('text');
		expect(resolveUserPropertyType('alias', reg)).toBe('text');

		// Registered user properties
		expect(resolveUserPropertyType('score', reg)).toBe('number');
		expect(resolveUserPropertyType('due', reg)).toBe('date');
		expect(resolveUserPropertyType('unknown_prop', reg)).toBe('text');

		// User properties named after virtual file.* keys do NOT get virtual types unless registered
		expect(resolveUserPropertyType('file.size', reg)).toBe('text');
		expect(resolveUserPropertyType('file.modified', reg)).toBe('text');

		// Query properties DO apply virtual file.* types with highest precedence
		expect(resolveQueryPropertyType('file.modified', reg)).toBe('datetime');
		expect(resolveQueryPropertyType('file.created', reg)).toBe('datetime');
		expect(resolveQueryPropertyType('file.size', reg)).toBe('number');
		expect(resolveQueryPropertyType('file.extension', reg)).toBe('text');
		expect(resolveQueryPropertyType('file.name', reg)).toBe('text');
		expect(resolveQueryPropertyType('file.path', reg)).toBe('text');
		expect(resolveQueryPropertyType('file.mtime', reg)).toBe('text');
		expect(resolveQueryPropertyType('file.ctime', reg)).toBe('text');
		expect(resolveQueryPropertyType('file.ext', reg)).toBe('text');
		expect(resolveQueryPropertyType('score', reg)).toBe('number');
		expect(resolveQueryPropertyType('tags', reg)).toBe('text');
	});

	it('coerces values across all 6 ObsidianPropertyType types and shares frozen singletons', () => {
		const null1 = coercePropertyValue(null, 'text', 'UTC');
		const null2 = coercePropertyValue(undefined, 'number', 'UTC');
		const null3 = coercePropertyValue('', 'date', 'UTC');
		expect(null1).toBe(null2);
		expect(null1).toBe(null3);
		expect(null1).toEqual({ kind: 'null' });
		expect(Object.isFrozen(null1)).toBe(true);

		// checkbox singletons
		const true1 = coercePropertyValue(true, 'checkbox', 'UTC');
		const true2 = coercePropertyValue(' TRUE ', 'checkbox', 'UTC');
		const false1 = coercePropertyValue(false, 'checkbox', 'UTC');
		const false2 = coercePropertyValue('false', 'checkbox', 'UTC');
		expect(true1).toBe(true2);
		expect(false1).toBe(false2);
		expect(Object.isFrozen(true1)).toBe(true);
		expect(Object.isFrozen(false1)).toBe(true);
		expect(coercePropertyValue('yes', 'checkbox', 'UTC')).toEqual({
			kind: 'invalid',
			raw: 'yes',
			expectedType: 'checkbox',
			reason: 'INVALID_VALUE',
			hint: 'Use true or false.',
		});

		// number
		expect(coercePropertyValue(-10.5, 'number', 'UTC')).toEqual({
			kind: 'number',
			value: -10.5,
			raw: '-10.5',
		});
		expect(coercePropertyValue(' 1.5e2 ', 'number', 'UTC')).toEqual({
			kind: 'number',
			value: 150,
			raw: ' 1.5e2 ',
		});
		expect(coercePropertyValue('0x10', 'number', 'UTC').kind).toBe('invalid');
		expect(coercePropertyValue(true, 'number', 'UTC').kind).toBe('invalid');
		expect(coercePropertyValue(new Date(0), 'number', 'UTC').kind).toBe('invalid');
		expect(coercePropertyValue(Number.NaN, 'number', 'UTC').kind).toBe('invalid');

		// date & datetime
		const dateVal = coercePropertyValue('2026-10-22', 'date', 'UTC');
		expect(dateVal.kind).toBe('date');
		const dateObjVal = coercePropertyValue(
			new Date('2026-10-22T15:30:00.000Z'),
			'datetime',
			'UTC',
		);
		expect(dateObjVal.kind).toBe('datetime');
		expect(coercePropertyValue(new Date('invalid'), 'date', 'UTC')).toMatchObject({
			kind: 'invalid',
			raw: 'Invalid Date',
			expectedType: 'date',
			reason: 'INVALID_VALUE',
		});
		expect(coercePropertyValue('2011-12-30', 'date', 'Pacific/Apia')).toEqual({
			kind: 'invalid',
			raw: '2011-12-30',
			expectedType: 'date',
			reason: 'SKIPPED_DATE',
			hint: 'Calendar date "2011-12-30" was skipped by a timezone transition in "Pacific/Apia".',
		});

		// text / multitext
		expect(coercePropertyValue(42, 'text', 'UTC')).toEqual({ kind: 'text', value: '42' });
		expect(coercePropertyValue(true, 'multitext', 'UTC')).toEqual({
			kind: 'text',
			value: 'true',
		});
		expect(
			coercePropertyValue(new Date('2026-01-01T00:00:00.000Z'), 'multitext', 'UTC'),
		).toEqual({
			kind: 'text',
			value: '2026-01-01T00:00:00.000Z',
		});
		expect(coercePropertyValue(new Date('invalid'), 'text', 'UTC')).toEqual({
			kind: 'invalid',
			raw: 'Invalid Date',
			expectedType: 'text',
			reason: 'INVALID_VALUE',
			hint: null,
		});
		expect(coercePropertyValue(Number.POSITIVE_INFINITY, 'text', 'UTC')).toEqual({
			kind: 'invalid',
			raw: 'Infinity',
			expectedType: 'text',
			reason: 'INVALID_VALUE',
			hint: null,
		});
	});
});

describe('normalizeObsidianMetadata & Conformance Matrix scenarios', () => {
	it('Conformance Test 11a: normalizes self-links (#Overview, ^block) to source file path without calling resolveLinkPath', () => {
		const config = getStandardConfig();
		const resolveLinkPath = vi.fn((rawTarget: string) =>
			rawTarget === 'Team/Alice' ? 'People/Team/Alice.md' : null,
		);

		const doc = normalizeObsidianMetadata(
			makeFile({ path: 'Notes/A.md', name: 'A.md', basename: 'A' }),
			{
				links: [
					{ link: '#Overview' },
					{ link: '^summary-block', displayText: 'Summary' },
					{ link: 'Team/Alice#Bio', displayText: 'Alice' },
					{ link: 'MissingNote' },
				],
			},
			config,
			[],
			resolveLinkPath,
		);

		expect(doc.links).toEqual([
			{
				target: 'Notes/A.md#Overview',
				path: 'Notes/A.md',
				subpath: '#Overview',
				label: null,
				source: 'inline',
				property: null,
				origin: 'Notes/A.md',
			},
			{
				target: 'Notes/A.md#^summary-block',
				path: 'Notes/A.md',
				subpath: '^summary-block',
				label: 'Summary',
				source: 'inline',
				property: null,
				origin: 'Notes/A.md',
			},
			{
				target: 'People/Team/Alice.md#Bio',
				path: 'People/Team/Alice.md',
				subpath: '#Bio',
				label: 'Alice',
				source: 'inline',
				property: null,
				origin: 'Notes/A.md',
			},
			{
				target: 'MissingNote',
				path: null,
				subpath: '',
				label: null,
				source: 'inline',
				property: null,
				origin: 'Notes/A.md',
			},
		]);

		// resolveLinkPath must only be called for non-self links
		expect(resolveLinkPath).toHaveBeenCalledTimes(2);
		expect(resolveLinkPath).toHaveBeenCalledWith('Team/Alice', 'Notes/A.md');
		expect(resolveLinkPath).toHaveBeenCalledWith('MissingNote', 'Notes/A.md');
	});

	it('Conformance Test 12a: preserves exact first-seen key order (including integer-like keys) and promotes multi-occurrence keys', () => {
		const config = getStandardConfig();
		const doc = normalizeObsidianMetadata(
			makeFile(),
			{
				frontmatter: {
					foo: ['fm1', 'fm2'],
				},
			},
			config,
			[
				{ key: '10', value: 'ten', line: 5 },
				{ key: '2', value: 'two', line: 6 },
				{ key: 'foo', value: 'inline1', line: 7 },
				{ key: 'foo', value: ['inline2', 'inline3'], line: 8 },
			],
		);

		const views = buildPropertiesViews(doc.propertyOccurrences);
		expect(views.propertyKeys).toEqual(['foo', '10', '2']);
		expect(views.properties['foo']).toEqual(['fm1', 'fm2', 'inline1', 'inline2', 'inline3']);
		expect(views.properties['10']).toBe('ten');
		expect(views.properties['2']).toBe('two');
		expect(Object.getPrototypeOf(views.properties)).toBeNull();
	});

	it('Conformance Test 15: isolates virtual property shadowing and emits exact DocumentDiagnostic items for reversed ranges and relative anchors', () => {
		const config = getStandardConfig();
		const doc = normalizeObsidianMetadata(
			makeFile({
				path: 'Projects/Sprint-12.md',
				name: 'Sprint-12.md',
				basename: 'Sprint-12',
				parent: { path: 'Projects' },
			}),
			{
				frontmatter: {
					'file.size': 'large',
				},
			},
			config,
			[
				{ key: 'Sprint', value: '2026-10-01..2026-01-01', line: 14 },
				{ key: 'due', value: '2026-01-01..@today', line: 15 },
			],
		);

		// "file.size" in frontmatter is normalized as an ordinary 'text' user property with zero diagnostics
		expect(doc.propertyOccurrences[0]).toEqual({
			key: 'file.size',
			rawKey: 'file.size',
			contexts: EMPTY_FROZEN_ARRAY,
			tags: EMPTY_FROZEN_ARRAY,
			source: 'frontmatter',
			origin: 'Projects/Sprint-12.md',
			line: null,
			propertyType: 'text',
			rawValue: 'large',
			typedValues: [{ kind: 'text', value: 'large' }],
		});

		expect(doc.diagnostics).toEqual([
			{
				code: 'DOC_REVERSED_DATE_RANGE',
				filePath: 'Projects/Sprint-12.md',
				fileBasename: 'Sprint-12',
				propertyKey: 'sprint',
				rawKey: 'Sprint',
				rawValue: '2026-10-01..2026-01-01',
				expectedType: 'date',
				source: 'dataview',
				line: 14,
				occurrenceIndex: 1,
				valueIndex: 0,
				issue: 'The left endpoint starts on or after the exclusive end contributed by the right endpoint in "2026-10-01..2026-01-01".',
				hint: 'Use 2026-01-01..2026-10-01',
			},
			{
				code: 'DOC_INVALID_PROPERTY_VALUE',
				filePath: 'Projects/Sprint-12.md',
				fileBasename: 'Sprint-12',
				propertyKey: 'due',
				rawKey: 'due',
				rawValue: '2026-01-01..@today',
				expectedType: 'date',
				source: 'dataview',
				line: 15,
				occurrenceIndex: 2,
				valueIndex: 0,
				issue: 'Value "2026-01-01..@today" is not a valid date.',
				hint: 'Relative @date anchors are only allowed in search queries, not in stored note properties.',
			},
		]);
	});

	it('Conformance Test 16e: indexes duplicate malformed list values with distinct valueIndex', () => {
		const config = getStandardConfig();
		const doc = normalizeObsidianMetadata(
			makeFile(),
			{
				frontmatter: {
					sprint: ['invalid', 'invalid'],
				},
			},
			config,
		);

		expect(doc.diagnostics).toHaveLength(2);
		expect(doc.diagnostics[0]).toMatchObject({
			code: 'DOC_INVALID_PROPERTY_VALUE',
			propertyKey: 'sprint',
			occurrenceIndex: 0,
			valueIndex: 0,
		});
		expect(doc.diagnostics[1]).toMatchObject({
			code: 'DOC_INVALID_PROPERTY_VALUE',
			propertyKey: 'sprint',
			occurrenceIndex: 0,
			valueIndex: 1,
		});
	});

	it('normalizes tags, aliases, headings, embeds, blocks, and root parent', () => {
		const config = getStandardConfig();
		const doc = normalizeObsidianMetadata(
			makeFile({
				path: 'RootNote.md',
				name: 'RootNote.md',
				basename: 'RootNote',
				parent: { path: '/' },
			}),
			{
				frontmatter: {
					position: { start: { line: 0 }, end: { line: 4 } },
					tags: ['Project', '#work/urgent', '#', '###', '##work/urgent'],
					aliases: ['First Alias', 42],
				},
				tags: [{ tag: '#work/urgent' }, { tag: 'inline-tag' }, { tag: ' # ' }],
				headings: [
					{ heading: 'H1', level: 0 },
					{ heading: 'H6', level: 9 },
					{ heading: 'H3', level: 3 },
				],
				frontmatterLinks: [{ link: 'RefNote', displayText: 'Ref' }],
				embeds: [{ link: 'Diagram.png#page=1' }],
				blocks: { '^Block-One': { id: 'Block-One' }, 'block-two': { id: 'block-two' } },
			},
			config,
			[
				{ key: 'tag', value: 'extra-tag', line: 10 },
				{ key: 'alias', value: 'Second Alias', line: 11 },
			],
		);

		const props = getOrBuildFrozenProperties(doc);
		const locs = getOrBuildFrozenLocations(doc);
		const views = buildPropertiesViews(doc.propertyOccurrences);

		expect(doc.file.parent).toBe('');
		expect(doc.tags).toEqual(['Project', 'extra-tag', 'inline-tag', 'work/urgent']);
		expect(locs.tags).toEqual([
			{ tag: 'Project', source: 'frontmatter', origin: 'RootNote.md' },
			{ tag: 'work/urgent', source: 'frontmatter', origin: 'RootNote.md' },
			{ tag: 'work/urgent', source: 'frontmatter', origin: 'RootNote.md' },
			{ tag: 'extra-tag', source: 'dataview', origin: 'RootNote.md' },
			{ tag: 'work/urgent', source: 'inline', origin: 'RootNote.md' },
			{ tag: 'inline-tag', source: 'inline', origin: 'RootNote.md' },
		]);
		expect(props['tags']).toBeUndefined();
		expect(props['tag']).toBeUndefined();
		expect(props['aliases']).toBeUndefined();
		expect(props['alias']).toBeUndefined();
		expect(views.propertyKeys).toEqual([]);
		expect(locs.properties).toEqual([]);
		expect(doc.propertyOccurrences).toEqual([]);
		expect(doc.aliases).toEqual(['First Alias', '42', 'Second Alias']);
		expect(locs.aliases).toEqual([
			{ alias: 'First Alias', source: 'frontmatter', origin: 'RootNote.md' },
			{ alias: '42', source: 'frontmatter', origin: 'RootNote.md' },
			{ alias: 'Second Alias', source: 'dataview', origin: 'RootNote.md' },
		]);
		expect(doc.headings).toEqual([
			{ text: 'H1', level: 1, origin: 'RootNote.md#H1' },
			{ text: 'H6', level: 6, origin: 'RootNote.md#H6' },
			{ text: 'H3', level: 3, origin: 'RootNote.md#H3' },
		]);
		expect(doc.links).toEqual([
			{
				target: 'RefNote',
				path: null,
				subpath: '',
				label: 'Ref',
				source: 'frontmatter',
				property: null,
				origin: 'RootNote.md',
			},
		]);
		expect(doc.embeds).toEqual([
			{
				target: 'Diagram.png#page=1',
				path: null,
				subpath: '#page=1',
				label: null,
				source: 'embed',
				property: null,
				origin: 'RootNote.md',
			},
		]);
		expect(doc.blocks).toEqual([
			{ id: 'Block-One', origin: 'RootNote.md#^Block-One' },
			{ id: 'block-two', origin: 'RootNote.md#^block-two' },
		]);
		expect(views.propertyKeys).not.toContain('position');

		const docEmptyScalarTag = normalizeObsidianMetadata(
			makeFile(),
			{ frontmatter: { tags: '', RhizomeDoNotIndex: false, RhizomeCommand: 'create' } },
			config,
		);
		const emptyProps = getOrBuildFrozenProperties(docEmptyScalarTag);
		expect(buildPropertiesViews(docEmptyScalarTag.propertyOccurrences).propertyKeys).toEqual(
			[],
		);
		expect(emptyProps['tags']).toBeUndefined();
		expect(emptyProps['rhizomedonotindex']).toBeUndefined();
		expect(emptyProps['rhizomecommand']).toBeUndefined();
		expect(docEmptyScalarTag.propertyOccurrences).toEqual([]);
	});

	it('promotes frontmatter cssclasses into deduplicated document-level cssclasses', () => {
		const config = getStandardConfig();
		const doc = normalizeObsidianMetadata(
			makeFile(),
			{
				frontmatter: {
					cssclasses: ['wide-page', 'cards wide-page'],
					cssclass: 'legacy',
				},
			},
			config,
		);

		const props = getOrBuildFrozenProperties(doc);
		const locs = getOrBuildFrozenLocations(doc);
		expect(doc.cssclasses).toEqual(['wide-page', 'cards', 'legacy']);
		expect(props['cssclasses']).toBeUndefined();
		expect(props['cssclass']).toBeUndefined();
		expect(doc.propertyOccurrences).toEqual([]);
		expect(locs.properties).toEqual([]);
	});

	it('validates file stats eagerly and throws on out-of-range or non-integer stats', () => {
		const config = getStandardConfig();
		expect(() =>
			normalizeObsidianMetadata(
				makeFile({ stat: { ctime: MAX_SAFE_EPOCH_MS + 1, mtime: 0, size: 10 } }),
				null,
				config,
			),
		).toThrow(/Invalid file stat ctime/);

		expect(() =>
			normalizeObsidianMetadata(
				makeFile({ stat: { ctime: 0, mtime: 1.5, size: 10 } }),
				null,
				config,
			),
		).toThrow(/Invalid file stat mtime/);

		expect(() =>
			normalizeObsidianMetadata(
				makeFile({ stat: { ctime: 0, mtime: 0, size: -1 } }),
				null,
				config,
			),
		).toThrow(/Invalid file stat size/);
	});

	it('strips forbidden prototype-pollution keys in both normalizeObsidianMetadata and buildPropertiesViews', () => {
		const config = getStandardConfig();
		const rawFm = JSON.parse(
			'{"__proto__":"polluted","constructor":"bad","prototype":"bad"," safe ":"ok"}',
		) as Record<string, unknown>;

		const doc = normalizeObsidianMetadata(makeFile(), { frontmatter: rawFm }, config, [
			{ key: '__proto__', value: 'evil', line: 1 },
			{ key: ' CONSTRUCTOR ', value: 'evil', line: 2 },
		]);

		const views = buildPropertiesViews(doc.propertyOccurrences);
		expect(views.propertyKeys).toEqual(['safe']);
		expect(views.properties['safe']).toBe('ok');
		for (const forbidden of FORBIDDEN_KEYS) {
			expect(views.propertyKeys).not.toContain(forbidden);
			expect(Object.prototype.hasOwnProperty.call(views.properties, forbidden)).toBe(false);
		}

		// Direct call to buildPropertiesViews also guards against forbidden keys
		const manualViews = buildPropertiesViews([
			{
				key: '__proto__',
				rawKey: '__proto__',
				contexts: EMPTY_FROZEN_ARRAY,
				tags: EMPTY_FROZEN_ARRAY,
				source: 'dataview',
				origin: 'Notes/A.md',
				line: 1,
				propertyType: 'text',
				rawValue: 'x',
				typedValues: [{ kind: 'text', value: 'x' }],
			},
		]);
		expect(manualViews.propertyKeys).toEqual([]);
	});

	it('normalizes metadata eagerly as an isolated snapshot (resolveLinkPath called during normalization; post-call cache mutations ignored)', () => {
		const config = getStandardConfig();
		const resolveLinkPath = vi.fn(() => 'People/Alice.md');
		const cacheTags = [{ tag: '#initial' }];
		const cacheHeadings = [{ heading: 'Initial Heading', level: 2 }];

		const doc = normalizeObsidianMetadata(
			makeFile(),
			{
				tags: cacheTags,
				headings: cacheHeadings,
				links: [{ link: 'Alice' }],
			},
			config,
			[],
			resolveLinkPath,
		);

		// resolveLinkPath must be invoked eagerly during normalizeObsidianMetadata before any property read
		expect(resolveLinkPath).toHaveBeenCalledTimes(1);
		expect(resolveLinkPath).toHaveBeenCalledWith('Alice', 'Notes/A.md');

		// Mutate inputs after normalizeObsidianMetadata returns, before reading doc fields
		cacheTags.push({ tag: '#mutated' });
		cacheHeadings[0]!.heading = 'Mutated Heading';

		expect(doc.tags).toEqual(['initial']);
		expect(doc.headings).toEqual([
			{ text: 'Initial Heading', level: 2, origin: 'Notes/A.md#Initial Heading' },
		]);
	});

	it('produces plain POJO data descriptors (no getters) and supports structuredClone without pre-warming', () => {
		const config = getStandardConfig();
		const doc = normalizeObsidianMetadata(
			makeFile(),
			{
				frontmatter: {
					aliases: ['Alpha'],
					tags: ['work'],
					status: 'active',
				},
				headings: [{ heading: 'Intro', level: 1 }],
				links: [{ link: 'Target' }],
				embeds: [{ link: 'Image.png' }],
				blocks: { '^b1': { id: 'b1' } },
			},
			config,
		);

		for (const field of [
			'aliases',
			'tags',
			'headings',
			'links',
			'embeds',
			'blocks',
			'propertyOccurrences',
			'aliasLocationTuples',
			'tagLocationTuples',
			'coreDigest',
			'locationsDigest',
			'topologyDigest',
		] as const) {
			const desc = Object.getOwnPropertyDescriptor(doc, field);
			expect(desc).toBeDefined();
			expect(Object.prototype.hasOwnProperty.call(desc, 'get')).toBe(false);
			expect('value' in (desc ?? {})).toBe(true);
		}

		const cloned = structuredClone(doc);
		expect(cloned).toEqual(doc);
	});

	it('populates flattened doc.file fields and defensively copies frontmatter arrays, occurrence.rawValue, and Stage-1/Stage-2 array views', () => {
		const config = getStandardConfig();
		const inputStat = { ctime: 1700000000000, mtime: 1700000005000, size: 512 };
		const tfile = makeFile({ stat: inputStat });
		const fmList = ['alpha', 'beta'];

		const doc = normalizeObsidianMetadata(
			tfile,
			{
				frontmatter: {
					categories: fmList,
				},
			},
			config,
		);

		const views = buildPropertiesViews(doc.propertyOccurrences);
		const locs = getOrBuildFrozenLocations(doc);

		expect('stat' in doc.file).toBe(false);
		expect(doc.file.created).toBe('2023-11-14T17:13');
		expect(doc.file.modified).toBe('2023-11-14T17:13');
		expect(doc.file.size).toBe(512);
		expect(doc.propertyOccurrences[0]?.rawValue).not.toBe(fmList);
		expect(views.properties['categories']).not.toBe(fmList);
		expect(views.properties['categories']).not.toBe(doc.propertyOccurrences[0]?.rawValue);
		expect(locs.properties[0]?.value).not.toBe(fmList);
		expect(locs.properties[0]?.value).not.toBe(doc.propertyOccurrences[0]?.rawValue);
		expect(locs.properties[0]?.value).not.toBe(views.properties['categories']);

		// Mutating caller inputs must not affect the normalized document
		inputStat.size = 999999;
		fmList.push('mutated-input');
		expect(doc.file.size).toBe(512);
		expect(doc.propertyOccurrences[0]?.rawValue).toEqual(['alpha', 'beta']);
		expect(views.properties['categories']).toEqual(['alpha', 'beta']);
		expect(locs.properties[0]?.value).toEqual(['alpha', 'beta']);

		// Mutating mutable buildPropertiesViews[key] array must not corrupt doc.propertyOccurrences[0].rawValue
		(views.properties['categories'] as unknown[]).push('mutated-view');
		expect(doc.propertyOccurrences[0]?.rawValue).toEqual(['alpha', 'beta']);
		expect(locs.properties[0]?.value).toEqual(['alpha', 'beta']);
	});

	it('orders frontmatterLinks before inline links and resolves 3-tier origin wikilinks across links, embeds, tagLocations, aliasLocations, and propertyLocations', () => {
		const config = getStandardConfig();
		const pos = (startOffset: number, endOffset: number) => ({
			start: { line: 1, col: 0, offset: startOffset },
			end: { line: 1, col: 0, offset: endOffset },
		});

		const doc = normalizeObsidianMetadata(
			makeFile({ path: 'Projects/Plan.md', name: 'Plan.md', basename: 'Plan' }),
			{
				frontmatter: {
					tags: ['#fm-tag'],
					aliases: ['FM Alias', 'Shared Alias'],
					Owner: 'Alice',
				},
				frontmatterLinks: [
					{ link: 'FmTarget1', displayText: 'FM 1', position: pos(120, 130) },
					{ link: 'FmTarget2' },
				],
				headings: [
					{ heading: 'Clean Heading', level: 1, position: pos(50, 65) },
					{ heading: 'Heading With [Brackets]', level: 2, position: pos(200, 225) },
					{ heading: 'Heading With | Pipe', level: 2, position: pos(260, 280) },
					{ heading: 'Final Section', level: 2, position: pos(300, 315) },
				],
				blocks: {
					outer: { id: '^outer-block', position: pos(100, 190) },
					inner: { id: 'inner-block', position: pos(110, 150) },
					unsafe: { id: 'bad|block', position: pos(320, 360) },
				},
				links: [
					{ link: 'BeforeHeading', position: pos(10, 25) },
					{ link: 'InHeading', position: pos(70, 85) },
					{ link: 'InNestedBlock', position: pos(120, 140) },
					{ link: 'SpanningOutOfBlock', position: pos(145, 250) },
					{ link: 'StartingBeforeBlock', position: pos(95, 130) },
					{ link: 'UnderUnsafeHeading', position: pos(230, 245) },
					{ link: 'UnderPipeHeading', position: pos(285, 295) },
					{ link: 'InUnsafeBlockUnderCleanHeading', position: pos(330, 345) },
				],
				embeds: [{ link: 'Chart.png', position: pos(160, 175) }],
				tags: [
					{ tag: '#body-block', position: pos(130, 140) },
					{ tag: '#body-heading', position: pos(80, 90) },
					{ tag: '#body-fallback', position: pos(240, 250) },
				],
			},
			config,
			[
				{
					key: 'tags',
					value: ['#inline-a', 'inline-b'],
					line: 12,
					position: pos(75, 95),
				},
				{
					key: 'tag',
					value: 'inline-in-block',
					line: 20,
					position: pos(115, 125),
				},
				{
					key: 'alias',
					value: ['Shared Alias', 'White Wizard'],
					line: 22,
					position: pos(118, 128),
				},
				{
					key: 'Owner',
					value: 'Bob',
					line: 24,
					position: pos(72, 82),
				},
			],
		);

		const props = getOrBuildFrozenProperties(doc);
		const locs = getOrBuildFrozenLocations(doc);

		// 1. Links order: frontmatterLinks first, then inline links
		expect(
			doc.links.map((l) => ({ target: l.target, source: l.source, origin: l.origin })),
		).toEqual([
			{
				target: 'FmTarget1',
				source: 'frontmatter',
				origin: 'Projects/Plan.md',
			},
			{
				target: 'FmTarget2',
				source: 'frontmatter',
				origin: 'Projects/Plan.md',
			},
			{
				target: 'BeforeHeading',
				source: 'inline',
				origin: 'Projects/Plan.md',
			},
			{
				target: 'InHeading',
				source: 'inline',
				origin: 'Projects/Plan.md#Clean Heading',
			},
			{
				target: 'InNestedBlock',
				source: 'inline',
				origin: 'Projects/Plan.md#^inner-block',
			},
			{
				target: 'SpanningOutOfBlock',
				source: 'inline',
				origin: 'Projects/Plan.md#^inner-block',
			},
			{
				target: 'StartingBeforeBlock',
				source: 'inline',
				origin: 'Projects/Plan.md#Clean Heading',
			},
			{
				target: 'UnderUnsafeHeading',
				source: 'inline',
				origin: 'Projects/Plan.md',
			},
			{
				target: 'UnderPipeHeading',
				source: 'inline',
				origin: 'Projects/Plan.md',
			},
			{
				target: 'InUnsafeBlockUnderCleanHeading',
				source: 'inline',
				origin: 'Projects/Plan.md#Final Section',
			},
		]);

		// 2. Embeds origin
		expect(doc.embeds).toEqual([
			{
				target: 'Chart.png',
				path: null,
				subpath: '',
				label: null,
				source: 'embed',
				property: null,
				origin: 'Projects/Plan.md#^outer-block',
			},
		]);

		// 3. Tags (authored-case sorted set) & locations.tags (authored casing and appearance order: frontmatter -> inline)
		expect(doc.tags).toEqual([
			'body-block',
			'body-fallback',
			'body-heading',
			'fm-tag',
			'inline-a',
			'inline-b',
			'inline-in-block',
		]);
		expect(locs.tags).toEqual([
			{
				tag: 'fm-tag',
				source: 'frontmatter',
				origin: 'Projects/Plan.md',
			},
			{
				tag: 'inline-a',
				source: 'dataview',
				origin: 'Projects/Plan.md#Clean Heading',
			},
			{
				tag: 'inline-b',
				source: 'dataview',
				origin: 'Projects/Plan.md#Clean Heading',
			},
			{
				tag: 'inline-in-block',
				source: 'dataview',
				origin: 'Projects/Plan.md#^inner-block',
			},
			{
				tag: 'body-block',
				source: 'inline',
				origin: 'Projects/Plan.md#^inner-block',
			},
			{
				tag: 'body-heading',
				source: 'inline',
				origin: 'Projects/Plan.md#Clean Heading',
			},
			{
				tag: 'body-fallback',
				source: 'inline',
				origin: 'Projects/Plan.md',
			},
		]);

		// 4. Aliases (deduplicated first-seen order) & locations.aliases (full occurrence stream)
		expect(doc.aliases).toEqual(['FM Alias', 'Shared Alias', 'White Wizard']);
		expect(locs.aliases).toEqual([
			{
				alias: 'FM Alias',
				source: 'frontmatter',
				origin: 'Projects/Plan.md',
			},
			{
				alias: 'Shared Alias',
				source: 'frontmatter',
				origin: 'Projects/Plan.md',
			},
			{
				alias: 'Shared Alias',
				source: 'dataview',
				origin: 'Projects/Plan.md#^inner-block',
			},
			{
				alias: 'White Wizard',
				source: 'dataview',
				origin: 'Projects/Plan.md#^inner-block',
			},
		]);

		// 5. Properties & locations.properties (authored key casing + collision resolution)
		expect(props['Owner']).toEqual(['Alice', 'Bob']);
		expect(locs.properties).toEqual([
			{
				property: 'Owner',
				contexts: EMPTY_FROZEN_ARRAY,
				tags: EMPTY_FROZEN_ARRAY,
				value: 'Alice',
				source: 'frontmatter',
				origin: 'Projects/Plan.md',
			},
			{
				property: 'Owner',
				contexts: EMPTY_FROZEN_ARRAY,
				tags: EMPTY_FROZEN_ARRAY,
				value: 'Bob',
				source: 'dataview',
				origin: 'Projects/Plan.md#Clean Heading',
			},
		]);

		// 6. Bounded unique origin pool across the entire document
		const distinctOrigins = new Set(
			[...doc.links, ...doc.embeds, ...locs.tags, ...locs.aliases, ...locs.properties].map(
				(item) => item.origin,
			),
		);
		expect(distinctOrigins).toEqual(
			new Set([
				'Projects/Plan.md',
				'Projects/Plan.md#Clean Heading',
				'Projects/Plan.md#Final Section',
				'Projects/Plan.md#^inner-block',
				'Projects/Plan.md#^outer-block',
			]),
		);
	});

	it('resolves vacuous property collisions (null, empty string, undefined) without wrapping null into lists while preserving array-internal nulls', () => {
		const config = getStandardConfig();
		const doc = normalizeObsidianMetadata(
			makeFile(),
			{
				frontmatter: {
					onlyEmptyString: '',
					emptyThenNull: '',
					nullThenEmpty: null,
					nullThenScalar: null,
					scalarThenEmpty: 'kept',
					nullThenTwoScalars: null,
					nullThenArrayThenScalar: '',
					arrayWithNull: [null, 'a', ''],
				},
			},
			config,
			[
				{ key: 'emptyThenNull', value: null, line: 1 },
				{ key: 'nullThenEmpty', value: '', line: 2 },
				{ key: 'nullThenScalar', value: 'resolved', line: 3 },
				{ key: 'scalarThenEmpty', value: '', line: 4 },
				{ key: 'nullThenTwoScalars', value: 'first', line: 5 },
				{ key: 'nullThenTwoScalars', value: 'second', line: 6 },
				{ key: 'nullThenArrayThenScalar', value: ['x'], line: 7 },
				{ key: 'nullThenArrayThenScalar', value: 'y', line: 8 },
				{ key: 'arrayWithNull', value: 'b', line: 9 },
			],
		);

		const props = getOrBuildFrozenProperties(doc);
		const locs = getOrBuildFrozenLocations(doc);

		expect(props['onlyEmptyString']).toBeNull();
		expect(props['emptyThenNull']).toBeNull();
		expect(props['nullThenEmpty']).toBeNull();
		expect(props['nullThenScalar']).toBe('resolved');
		expect(props['scalarThenEmpty']).toBe('kept');
		expect(props['nullThenTwoScalars']).toEqual(['first', 'second']);
		expect(props['nullThenArrayThenScalar']).toEqual(['x', 'y']);
		expect(props['arrayWithNull']).toEqual([null, 'a', '', 'b']);

		// In locations.properties, top-level vacuous scalars normalize to null while arrays preserve internal elements
		expect(
			locs.properties.filter((pl) => pl.property === 'nullThenScalar').map((pl) => pl.value),
		).toEqual([null, 'resolved']);
		expect(
			locs.properties.filter((pl) => pl.property === 'arrayWithNull').map((pl) => pl.value),
		).toEqual([[null, 'a', ''], 'b']);
	});

	it('precomputes per-note origin lookup table with createOriginTargetResolver and handles partial Pos mocks and tie-breakers', () => {
		const pos = (startOffset: number, endOffset: number) => ({
			start: { line: 1, col: 0, offset: startOffset },
			end: { line: 1, col: 0, offset: endOffset },
		});

		const resolver = createOriginTargetResolver(
			'Folder/Note.md',
			{
				missingPos: { id: 'no-pos', position: {} as never },
				tieLaterStart: { id: 'later-start', position: pos(110, 150) },
				tieEarlierStart: { id: 'earlier-start', position: pos(100, 140) },
				exactTieFirst: { id: 'first-tie', position: pos(200, 220) },
				exactTieSecond: { id: 'second-tie', position: pos(200, 220) },
			},
			[
				{ heading: 'Missing Pos Heading', level: 1, position: {} as never },
				{ heading: 'Duplicate Heading', level: 2, position: pos(20, 35) },
				{ heading: 'Duplicate Heading', level: 2, position: pos(50, 65) },
				{ heading: 'Same Offset First', level: 2, position: pos(300, 310) },
				{ heading: 'Same Offset Last', level: 2, position: pos(300, 310) },
				{ heading: '   ', level: 2, position: pos(350, 355) },
			],
		);

		expect(resolver.noteOrigin).toBe('Folder/Note.md');
		expect(resolver.resolve(undefined)).toBe(resolver.noteOrigin);
		expect(resolver.resolve({} as never)).toBe(resolver.noteOrigin);

		// Equal span (40), tie broken by larger startOffset (110 > 100)
		expect(resolver.resolve(pos(120, 125))).toBe('Folder/Note.md#^later-start');

		// Equal span and equal startOffset, tie broken by first seen in blocks record
		expect(resolver.resolve(pos(210, 215))).toBe('Folder/Note.md#^first-tie');

		// Duplicate heading text reuses the same origin string
		expect(resolver.resolve(pos(25, 30))).toBe('Folder/Note.md#Duplicate Heading');
		expect(resolver.resolve(pos(55, 60))).toBe('Folder/Note.md#Duplicate Heading');

		// Heading tie at same startOffset broken by last in appearance order
		expect(resolver.resolve(pos(315, 320))).toBe('Folder/Note.md#Same Offset Last');

		// Blank active heading falls back directly to noteOrigin (does not walk back to Same Offset Last)
		expect(resolver.resolve(pos(360, 365))).toBe(resolver.noteOrigin);
	});

	it('attributes NormalizedLink.property across scalar/array/dotted frontmatter keys, inline property spans, uncovered inline wikilinks, and prose links', () => {
		const config = getStandardConfig();
		const pos = (startOffset: number, endOffset: number) => ({
			start: { line: 1, col: 0, offset: startOffset },
			end: { line: 1, col: 0, offset: endOffset },
		});
		const resolveLinkPath = (raw: string) => (raw === 'Unresolved' ? null : `Vault/${raw}.md`);

		const doc = normalizeObsidianMetadata(
			makeFile({ path: 'Notes/Task.md', name: 'Task.md', basename: 'Task' }),
			{
				frontmatter: {
					Project: '[[ProjA]]',
					up: ['[[Goal1]]', '[[Goal2]]'],
					'rel.parent': '[[DottedScalar]]',
					'rel.list': ['[[DottedItem]]'],
					'v.1': '[[LiteralNumericKey]]',
				},
				frontmatterLinks: [
					{ link: 'ProjA', key: 'Project' },
					{ link: 'Goal1', key: 'up.0' },
					{ link: 'Goal2', key: 'up.1' },
					{ link: 'DottedScalar', key: 'rel.parent' },
					{ link: 'DottedItem', key: 'rel.list.0' },
					{ link: 'LiteralNumericKey', key: 'v.1' },
				],
				links: [
					// Prose link outside any inline property
					{ link: 'ProseNote', position: pos(5, 18) },
					// Inline link covered by [Assignee:: [[Alice]]]
					{ link: 'Alice', displayText: 'Alice', position: pos(32, 41) },
				],
				embeds: [{ link: 'Diagram.png', position: pos(100, 115) }],
			},
			config,
			[
				{
					key: ' Assignee ',
					value: '[[Alice]]',
					line: 3,
					position: pos(20, 42),
				},
				{
					key: 'Reviewer',
					value: '[[Bob|Robert]] and ![[IgnoredEmbed]]',
					line: 4,
					position: pos(50, 90),
				},
				{
					key: 'BlockedBy',
					value: ['[[Task0]]', '[[Unresolved]]'],
					line: 5,
					position: null,
				},
			],
			resolveLinkPath,
		);

		expect(
			doc.links.map((l) => ({
				target: l.target,
				label: l.label,
				path: l.path,
				source: l.source,
				property: l.property,
			})),
		).toEqual([
			{
				target: 'Vault/ProjA.md',
				label: null,
				path: 'Vault/ProjA.md',
				source: 'frontmatter',
				property: 'Project',
			},
			{
				target: 'Vault/Goal1.md',
				label: null,
				path: 'Vault/Goal1.md',
				source: 'frontmatter',
				property: 'up',
			},
			{
				target: 'Vault/Goal2.md',
				label: null,
				path: 'Vault/Goal2.md',
				source: 'frontmatter',
				property: 'up',
			},
			{
				target: 'Vault/DottedScalar.md',
				label: null,
				path: 'Vault/DottedScalar.md',
				source: 'frontmatter',
				property: 'rel.parent',
			},
			{
				target: 'Vault/DottedItem.md',
				label: null,
				path: 'Vault/DottedItem.md',
				source: 'frontmatter',
				property: 'rel.list',
			},
			{
				target: 'Vault/LiteralNumericKey.md',
				label: null,
				path: 'Vault/LiteralNumericKey.md',
				source: 'frontmatter',
				property: 'v.1',
			},
			{
				target: 'Vault/ProseNote.md',
				label: null,
				path: 'Vault/ProseNote.md',
				source: 'inline',
				property: null,
			},
			{
				target: 'Vault/Alice.md',
				label: null,
				path: 'Vault/Alice.md',
				source: 'inline',
				property: 'Assignee',
			},
			{
				target: 'Vault/Bob.md',
				label: 'Robert',
				path: 'Vault/Bob.md',
				source: 'inline',
				property: 'Reviewer',
			},
			{
				target: 'Vault/Task0.md',
				label: null,
				path: 'Vault/Task0.md',
				source: 'inline',
				property: 'BlockedBy',
			},
			{
				target: 'Unresolved',
				label: null,
				path: null,
				source: 'inline',
				property: 'BlockedBy',
			},
		]);
		expect(doc.embeds[0]?.property).toBeNull();
	});

	it('evaluates carrier-scoped classifiers, types.json verbatim YAML keys, inline [...] arrays, §8 tag attribution, and case-insensitive concatenation', async () => {
		const resCfg = initEngineConfig({
			timeZone: 'UTC',
			propertyTypes: { age: 'number', score: 'number', 'pipe > key': 'number' },
		});
		if (!resCfg.ok) throw new Error('Expected valid config');
		const config = resCfg.config;

		const markdown = [
			'---',
			'"score > book": 4.5',
			'"score > author": 4.5',
			'"Cost (USD)": 50',
			'"Pipe > Key": 7',
			'lead: "[[Alice]]"',
			'---',
			'- age>ch3:: 34 #character',
			'%%~(owner| steward )::%% [[Bob|Robert]] %%%%',
			'%%~reviewer>(ch1|ch2)::%% [[Carol]] %%%%',
			'%%.mentor:: ["[[Dan]]", "[[Eve]]"]%%',
			'%%.Cite:: [Smith 2024]%%',
			'%%.cite:: [Beppie 2026]%%',
			String.raw`%%!hex:: \#ff0000%%`,
		].join('\n');

		const scanned = scanNoteBody(markdown);
		const tagIdx = markdown.indexOf('#character');
		const bobIdx = markdown.indexOf('[[Bob|Robert]]');
		const carolIdx = markdown.indexOf('[[Carol]]');
		const resolveLinkPath = (raw: string) => `People/${raw}.md`;

		const doc = normalizeObsidianMetadata(
			makeFile({
				path: 'Story/Cast.md',
				name: 'Cast.md',
				basename: 'Cast',
				stat: { ctime: 1_700_000_000_000, mtime: 1_700_000_000_000, size: markdown.length },
			}),
			{
				frontmatter: {
					'score > book': 4.5,
					'score > author': 4.5,
					'Cost (USD)': 50,
					'Pipe > Key': 7,
					lead: '[[Alice]]',
				},
				frontmatterLinks: [{ link: 'Alice', key: 'lead' }],
				tags: [
					{
						tag: '#character',
						position: {
							start: { line: 8, col: 15, offset: tagIdx },
							end: { line: 8, col: 25, offset: tagIdx + '#character'.length },
						},
					},
				],
				links: [
					{
						link: 'Bob',
						original: '[[Bob|Robert]]',
						displayText: 'Robert',
						position: {
							start: { line: 9, col: 27, offset: bobIdx },
							end: { line: 9, col: 41, offset: bobIdx + '[[Bob|Robert]]'.length },
						},
					},
					{
						link: 'Carol',
						original: '[[Carol]]',
						position: {
							start: { line: 10, col: 26, offset: carolIdx },
							end: { line: 10, col: 35, offset: carolIdx + '[[Carol]]'.length },
						},
					},
				],
			},
			config,
			scanned.inlineProperties,
			resolveLinkPath,
			scanned.tasks,
		);

		const props = getOrBuildFrozenProperties(doc);
		expect(props['score']).toEqual([4.5, 4.5]);
		expect(props['Cost (USD)']).toBe(50);
		expect(props['Pipe > Key']).toBe(7);
		expect(props['age']).toBe(34);
		expect(props['mentor']).toEqual(['[[Dan]]', '[[Eve]]']);
		expect(props['Cite']).toEqual(['[Smith 2024]', '[Beppie 2026]']);
		expect(props['cite']).toBeUndefined();
		expect(props['hex']).toBe('#ff0000');
		expect(doc.propertyOccurrences.find((o) => o.key === 'age')?.typedValues).toEqual([
			{ kind: 'number', value: 34, raw: '34' },
		]);

		const locs = getOrBuildFrozenLocations(doc).properties;
		expect(locs.filter((l) => l.property === 'score')).toEqual([
			{
				property: 'score',
				contexts: ['book'],
				tags: [],
				value: 4.5,
				source: 'frontmatter',
				origin: 'Story/Cast.md',
			},
			{
				property: 'score',
				contexts: ['author'],
				tags: [],
				value: 4.5,
				source: 'frontmatter',
				origin: 'Story/Cast.md',
			},
		]);
		expect(locs.find((l) => l.property === 'age')).toEqual({
			property: 'age',
			contexts: ['ch3'],
			tags: ['character'],
			value: 34,
			source: 'rhizome',
			origin: 'Story/Cast.md',
		});

		// Link attribution across linear frontmatter, multi-outcome pair (~), and inline [...] array elements
		expect(
			doc.links.map((l) => ({
				target: l.target,
				source: l.source,
				property: l.property,
				label: l.label,
			})),
		).toEqual([
			{ target: 'People/Alice.md', source: 'frontmatter', property: 'lead', label: null },
			{ target: 'People/Bob.md', source: 'inline', property: 'owner', label: 'Robert' },
			{ target: 'People/Bob.md', source: 'inline', property: 'steward', label: 'Robert' },
			// Context alternation on same key `reviewer>(ch1|ch2)` emits a single link entry
			{ target: 'People/Carol.md', source: 'inline', property: 'reviewer', label: null },
			{ target: 'People/Dan.md', source: 'inline', property: 'mentor', label: null },
			{ target: 'People/Eve.md', source: 'inline', property: 'mentor', label: null },
		]);

		// Query evaluation parity between compiled evaluator and 4VL oracle
		const queries: ReadonlyArray<readonly [string, boolean]> = [
			['.(score > book) == 4.5 and .(score > author) == 4.5', true],
			['.(Cost \\(USD\\)) == 50 and .(Pipe \\> Key) == 7', true],
			['.(score > film) == 4.5', false],
			['.(age > ch3) == 34 and #character', true],
			['.hex == "#ff0000"', true],
		];

		for (const [qText, expected] of queries) {
			const compiled = compileQuery(qText, config, 1_700_000_000_000);
			expect(compiled.executable, qText).toBe(true);
			expect(evaluateDoc(doc, compiled.prepared!), qText).toBe(expected);
			expect(oracleEvaluateDoc(doc, compiled.prepared!), qText).toBe(expected);
		}

		// Stage-2 Liquid `.locations.properties` filters occurrence-level `tags` and `source`
		const match = projectVaultQueryMatch(doc);
		const tplRes = await renderRhizomeTemplate(
			'{%- query notes -%}{%- endquery -%}{{ this.locations.properties | where: (tags contains "character") | map: property | join: "," }}|{{ this.locations.properties | where: (source == "rhizome") | map: property | join: "," }}',
			{
				runQueries: async () => ({ notes: [match], [HOST_QUERY_KEY]: [match] }),
			},
		);
		expect(tplRes.ok).toBe(true);
		expect(tplRes.markdown).toBe(
			'age|age,owner,steward,reviewer,reviewer,mentor,Cite,cite,hex',
		);
	});
});
