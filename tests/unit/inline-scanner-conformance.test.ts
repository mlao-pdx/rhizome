import { describe, expect, it } from 'vitest';
import {
	parseInlineDocument,
	scanNoteBody,
	scanUnifiedMarkdown,
	type InlineParserFailureReason,
	type PositionMarkerSigil,
	type RhizomePropertySigil,
} from '../../src/core/scanner';
import {
	deriveIndexedInlinePropertyValue,
	getOrBuildFrozenLocations,
	getOrBuildFrozenProperties,
	initEngineConfig,
	normalizeObsidianMetadata,
	preparePositionedCacheTags,
	unescapeOddBackslashHashes,
	type ObsidianPosInput,
} from '../../src/core/search';

type ExpectedPropTuple = readonly [string, readonly string[], string | null];

type ExpectedSegmentSpec =
	| { readonly text: string }
	| {
			readonly prop: readonly ExpectedPropTuple[];
			readonly sigil?: RhizomePropertySigil | undefined;
			readonly content?: string | undefined;
			readonly bare?: boolean | undefined;
	  }
	| {
			readonly marker: 'prepend' | 'append';
			readonly sigil: PositionMarkerSigil;
			readonly label: string;
	  };

interface ConformanceCase {
	readonly id: string;
	readonly input: string;
	readonly expect: 'TEXT' | readonly ExpectedSegmentSpec[];
	readonly lint?: InlineParserFailureReason | undefined;
}

const CONFORMANCE_CASES: readonly ConformanceCase[] = [
	// ---------- A. Sigils and comment carriers ----------
	{ id: 'A01', input: '%%.k:: v%%', expect: [{ prop: [['k', [], 'v']], sigil: '.' }] },
	{ id: 'A02', input: '%%!k:: v%%', expect: [{ prop: [['k', [], 'v']], sigil: '!' }] },
	{
		id: 'A03',
		input: '%%~k::%%v%%%%',
		expect: [{ prop: [['k', [], 'v']], sigil: '~', content: 'v' }],
	},
	{
		id: 'A04',
		input: '%%~k::%%v%%~ closer note%%',
		expect: [{ prop: [['k', [], 'v']], sigil: '~', content: 'v' }],
	},
	{ id: 'A05', input: '%% .k:: v%%', expect: 'TEXT' },
	{ id: 'A06', input: '%%.k: v%%', expect: 'TEXT', lint: 'no-assignment' },
	{ id: 'A07', input: '%%~k:: stray%%v%%%%', expect: 'TEXT', lint: 'text-after-header' },
	{
		id: 'A08',
		input: '%%~a::%%foo %%~b::%%bar%%%%',
		expect: [{ text: '%%~a::%%foo ' }, { prop: [['b', [], 'bar']], sigil: '~' }],
		lint: 'bad-closer',
	},
	{ id: 'A09', input: '%% note %%.k:: v%%', expect: 'TEXT' },
	{
		id: 'A10',
		input: '%% ◊prepend %%',
		expect: [{ marker: 'prepend', sigil: null, label: '' }],
	},
	{
		id: 'A11',
		input: '%%. ◊prepend — newest entries first %%',
		expect: [{ marker: 'prepend', sigil: '.', label: '— newest entries first' }],
	},
	{
		id: 'A12',
		input: '%%!◊append Keep at bottom%%',
		expect: [{ marker: 'append', sigil: '!', label: 'Keep at bottom' }],
	},
	{ id: 'A13', input: '%% Note: uses ◊append %%', expect: 'TEXT' },
	{
		id: 'A14',
		input: '%%.doc:: Uses ◊append%%',
		expect: [{ prop: [['doc', [], 'Uses ◊append']], sigil: '.' }],
	},
	{ id: 'A15', input: '%% ◊ decorative divider %%', expect: 'TEXT' },
	{ id: 'A16', input: '%%! ◊apend %%', expect: 'TEXT', lint: 'invalid-position-marker' },
	{ id: 'A17', input: '## Log %% ◊append %%', expect: 'TEXT', lint: 'mid-line-position-marker' },
	{
		id: 'A18',
		input: '%% ◊prepend %% %% note %%',
		expect: 'TEXT',
		lint: 'mid-line-position-marker',
	},
	{
		id: 'A19',
		input: '- item\n\t%% ◊append %%',
		expect: 'TEXT',
		lint: 'mid-line-position-marker',
	},

	// ---------- B. Percent runs, colons, and null values ----------
	{
		id: 'B01',
		input: '%%.progress:: 50% %%',
		expect: [{ prop: [['progress', [], '50%']], content: ' 50% ' }],
	},
	{
		id: 'B02',
		input: '%%.progress:: 50%%%',
		expect: [{ prop: [['progress', [], '50']] }, { text: '%' }],
	},
	{ id: 'B03', input: '%%.time:: 10:30%%', expect: [{ prop: [['time', [], '10:30']] }] },
	{
		id: 'B04',
		input: '%%.k:::: v%%',
		expect: [{ prop: [['k', [], ':: v']], content: ':: v' }],
	},
	{ id: 'B05', input: '%%.ns:key:: v%%', expect: [{ prop: [['ns:key', [], 'v']] }] },
	{ id: 'B06', input: String.raw`%%.Re\::: v%%`, expect: [{ prop: [['Re:', [], 'v']] }] },
	{ id: 'B07', input: '%%.k::%%', expect: [{ prop: [['k', [], null]], content: '' }] },
	{ id: 'B08', input: '%%.k:: NULL%%', expect: [{ prop: [['k', [], null]] }] },
	{ id: 'B09', input: '%%.k:: ~%%', expect: [{ prop: [['k', [], '~']] }] },

	// ---------- C. Classifier algebra (pair '~' full algebra vs. single '.'/'!' linear '>') ----------
	{
		id: 'C01',
		input: '%%~rating>(book|author)::%%4.5%%%%',
		expect: [
			{
				prop: [
					['rating', ['book'], '4.5'],
					['rating', ['author'], '4.5'],
				],
				sigil: '~',
				content: '4.5',
			},
		],
	},
	{
		id: 'C02',
		input: String.raw`%%~due\ (date\|time)::%%2026-03-01%%%%`,
		expect: [
			{
				prop: [
					['due date', [], '2026-03-01'],
					['due time', [], '2026-03-01'],
				],
				sigil: '~',
				content: '2026-03-01',
			},
		],
	},
	{
		id: 'C03',
		input: '%%~(a|a)(a|a)(a|a)(a|a)(a|a)|a::%%v%%%%',
		expect: 'TEXT',
		lint: 'invalid-classifier',
	},
	{
		id: 'C04',
		input: '%%.Cost (USD):: 50%%',
		expect: [{ prop: [['Cost (USD)', [], '50']], sigil: '.' }],
	},
	{
		id: 'C05',
		input: '%%.rating > book:: 4.5%%',
		expect: [{ prop: [['rating', ['book'], '4.5']], sigil: '.' }],
	},

	// ---------- O. Percent escapes ----------
	{ id: 'O01', input: String.raw`\%%.k:: v%%`, expect: 'TEXT' },
	{
		id: 'O02',
		input: String.raw`\\%%.k:: v%%`,
		expect: [{ text: String.raw`\\` }, { prop: [['k', [], 'v']] }],
	},
	{
		id: 'O03',
		input: String.raw`\%%%.k:: v%%`,
		expect: [{ text: String.raw`\%` }, { prop: [['k', [], 'v']] }],
	},
	{ id: 'O04', input: '%%%.k:: v%%', expect: 'TEXT' },

	// ---------- R. Bare properties & Task / Dataview coexistence ----------
	{
		id: 'R01',
		input: '- age>ch3:: 34 #character',
		expect: [{ text: '- ' }, { prop: [['age', ['ch3'], '34 #character']], bare: true }],
	},
	{
		id: 'R02',
		input: '-\tk:: v',
		expect: [{ text: '-\t' }, { prop: [['k', [], 'v']], bare: true }],
	},
	{ id: 'R03', input: '1. k:: v', expect: 'TEXT' },
	{ id: 'R04', input: String.raw`- a\:: b`, expect: 'TEXT' },
	{ id: 'R05', input: '- [ ] Call Ada [due:: 2026-11-30]', expect: 'TEXT' },
	{ id: 'R06', input: '- Buy milk [shop:: groceries]', expect: 'TEXT' },
	{
		id: 'R07',
		input: '- Cost (USD) > Q1:: 50',
		expect: [{ text: '- ' }, { prop: [['Cost (USD)', ['Q1'], '50']], bare: true }],
	},
	{ id: 'R08', input: '- (status:: active)', expect: 'TEXT' },

	// ---------- S. Unified scanner (fences, indented code, block comments) ----------
	{
		id: 'S01',
		input: "---\nk: '%%.a:: b%%'\n---\n%%.j:: w%%",
		expect: [{ text: "---\nk: '%%.a:: b%%'\n---\n" }, { prop: [['j', [], 'w']] }],
	},
	{
		id: 'S02',
		input: '~~~\n%%.k:: v%%\n~~~\n%%.j:: w%%',
		expect: [{ text: '~~~\n%%.k:: v%%\n~~~\n' }, { prop: [['j', [], 'w']] }],
	},
	{ id: 'S03', input: '\t%%\nx', expect: 'TEXT' },
	{ id: 'S04', input: '\n\t%%.k:: v%%', expect: 'TEXT' },
	{ id: 'S05', input: '   %%.k:: v\n\n%%.j:: w%%', expect: 'TEXT' },
	{
		id: 'S06',
		input: '- %%.k:: v\n\ntext\n%%.j:: w%%',
		expect: [{ text: '- %%.k:: v\n\ntext\n' }, { prop: [['j', [], 'w']] }],
	},
	{
		id: 'S07',
		input: '%%.k:: a `b%%` c',
		expect: [{ prop: [['k', [], 'a `b']] }, { text: '` c' }],
	},
];

describe('Inline Property & Unified Scanner Conformance Suite (A–S)', () => {
	it.each(CONFORMANCE_CASES)('$id: $input', (tc) => {
		const res = parseInlineDocument(tc.input);

		// Invariant P1 holds on every conformance case
		const reconstructed = res.segments.map((s) => tc.input.slice(s.from, s.to)).join('');
		expect(reconstructed).toBe(tc.input);

		if (tc.expect === 'TEXT') {
			expect(res.segments).toEqual([{ kind: 'text', from: 0, to: tc.input.length }]);
			expect(res.properties).toHaveLength(0);
			expect(res.positionMarkers).toHaveLength(0);
		} else {
			expect(res.segments).toHaveLength(tc.expect.length);
			for (let i = 0; i < tc.expect.length; i++) {
				const exp = tc.expect[i]!;
				const actual = res.segments[i]!;
				if ('text' in exp) {
					expect(actual.kind).toBe('text');
					expect(tc.input.slice(actual.from, actual.to)).toBe(exp.text);
				} else if ('marker' in exp) {
					expect(actual.kind).toBe('position-marker');
					if (actual.kind === 'position-marker') {
						expect(actual.marker.kind).toBe(exp.marker);
						expect(actual.marker.sigil).toBe(exp.sigil);
						expect(actual.marker.label).toBe(exp.label);
					}
					expect(res.failures).toHaveLength(0);
				} else {
					expect(actual.kind).toBe('property');
					if (actual.kind === 'property') {
						const expanded = actual.property.entries.map(
							(e) => [e.key, e.contexts, actual.property.value] as const,
						);
						expect(expanded).toEqual(exp.prop);
						if (exp.sigil !== undefined) {
							expect(actual.property.sigil).toBe(exp.sigil);
						}
						if (exp.content !== undefined) {
							expect(actual.property.rawContent).toBe(exp.content);
						}
						if (exp.bare === true) {
							expect(actual.property.carrier).toBe('bare');
							expect(actual.property.sigil).toBeNull();
						}
					}
				}
			}
		}

		if (tc.lint !== undefined) {
			expect(res.failures.map((f) => f.reason)).toContain(tc.lint);
		} else {
			expect(res.failures).toHaveLength(0);
		}
	});

	it('VERIFY: A06 sets hasSingleColon=true while colon-free no-assignment sets hasSingleColon=false', () => {
		const withSingleColon = parseInlineDocument('%%.k: v%%');
		expect(withSingleColon.failures).toEqual([
			expect.objectContaining({
				from: 0,
				reason: 'no-assignment',
				sigil: '.',
				hasSingleColon: true,
			}),
		]);

		const withoutColon = parseInlineDocument('%%!missing%%');
		expect(withoutColon.failures).toEqual([
			expect.objectContaining({
				from: 0,
				reason: 'no-assignment',
				sigil: '!',
				hasSingleColon: false,
			}),
		]);
	});
});

describe('Carrier Range Geometry, §7 Dataview Coexistence, §3.6 Observations, & §9 Failures', () => {
	it('records exact headerRange, contentRange, and trailerRange across single, pair, bare, and dataview', () => {
		const singleDoc = 'x %%.key:: val %% y';
		const singleRes = parseInlineDocument(singleDoc);
		const sp = singleRes.properties[0]!;
		expect(singleDoc.slice(sp.headerRange.from, sp.headerRange.to)).toBe('%%.key::');
		expect(singleDoc.slice(sp.contentRange.from, sp.contentRange.to)).toBe(' val ');
		expect(singleDoc.slice(sp.trailerRange.from, sp.trailerRange.to)).toBe('%%');

		const pairDoc = 'a %%~key::%%hello world%%~ end%% b';
		const pairRes = parseInlineDocument(pairDoc);
		const pp = pairRes.properties[0]!;
		expect(pairDoc.slice(pp.headerRange.from, pp.headerRange.to)).toBe('%%~key::%%');
		expect(pairDoc.slice(pp.contentRange.from, pp.contentRange.to)).toBe('hello world');
		expect(pairDoc.slice(pp.trailerRange.from, pp.trailerRange.to)).toBe('%%~ end%%');

		const bareDoc = '- key:: value';
		const bareRes = parseInlineDocument(bareDoc);
		const bp = bareRes.properties[0]!;
		expect(bareDoc.slice(bp.headerRange.from, bp.headerRange.to)).toBe('key::');
		expect(bareDoc.slice(bp.contentRange.from, bp.contentRange.to)).toBe(' value');
		expect(bp.trailerRange).toEqual({ from: bareDoc.length, to: bareDoc.length });

		const dvDoc = 'See [due:: 2026-12-03] and (mood:: calm)';
		const dvRes = parseInlineDocument(dvDoc);
		expect(dvRes.dataviewProperties).toHaveLength(2);
		const dv0 = dvRes.dataviewProperties[0]!;
		expect(dvDoc.slice(dv0.headerRange.from, dv0.headerRange.to)).toBe('[due::');
		expect(dvDoc.slice(dv0.contentRange.from, dv0.contentRange.to)).toBe(' 2026-12-03');
		expect(dvDoc.slice(dv0.trailerRange.from, dv0.trailerRange.to)).toBe(']');
	});

	it('extracts §7 Dataview fallback on R05, R06, and R08 while excluding comments, code, math, and WikiLinks', () => {
		expect(parseInlineDocument('- [ ] Call Ada [due:: 2026-11-30]').dataviewProperties).toEqual(
			[
				expect.objectContaining({
					source: 'dataview',
					key: 'due',
					contexts: [],
					value: '2026-11-30',
				}),
			],
		);

		expect(parseInlineDocument('- Buy milk [shop:: groceries]').dataviewProperties).toEqual([
			expect.objectContaining({
				source: 'dataview',
				key: 'shop',
				contexts: [],
				value: 'groceries',
			}),
		]);

		expect(parseInlineDocument('- (status:: active)').dataviewProperties).toEqual([
			expect.objectContaining({
				source: 'dataview',
				key: 'status',
				contexts: [],
				value: 'active',
			}),
		]);

		const mixed = [
			'[[WikiLink::Title]]',
			'%% [hidden_in_comment:: 1] %%',
			'%%~outer::%% [inside_pair:: 2] %%%%',
			'`[inside_code:: 3]`',
			'$[inside_math:: 4]$',
			'$$[inside_display_math:: 5]$$',
			'- bare_key:: [inside_bare:: 6]',
			'[kept_null:: Null] [kept_nbsp:: \u00a0] [kept_tilde:: ~] [kept_nil:: nil] [kept_case:: nuLL]',
		].join('\n');

		const res = parseInlineDocument(mixed);
		expect(res.dataviewProperties.map((d) => [d.key, d.value])).toEqual([
			['kept_null', null],
			['kept_nbsp', '\u00a0'],
			['kept_tilde', '~'],
			['kept_nil', 'nil'],
			['kept_case', 'nuLL'],
		]);
	});

	it('preserves U+00A0 in PositionMarker labels and Rhizome parser values (trimming only space and tab)', () => {
		const markerRes = parseInlineDocument('%% ◊prepend \t\u00a0Pinned\u00a0\t %%');
		expect(markerRes.positionMarkers[0]?.label).toBe('\u00a0Pinned\u00a0');

		const propRes = parseInlineDocument('%%.k:: \t\u00a0 \t%%');
		expect(propRes.properties[0]?.value).toBe('\u00a0');
	});

	it('records §3.6 observations for block comments, mid-line block close resumption, strays, and percent runs', () => {
		// Mid-line block-comment close resumes Normal state immediately on the same line
		const midClose = '%%\nhidden\nstill hidden %% %%.after:: ok%%';
		const midRes = parseInlineDocument(midClose);
		expect(midRes.scan.blockComments).toEqual([
			expect.objectContaining({
				kind: 'plain',
				terminator: 'closed',
				startLineNumber: 1,
				endLineNumber: 3,
				lineCount: 3,
			}),
		]);
		expect(midRes.properties).toEqual([
			expect.objectContaining({
				carrier: 'single',
				sigil: '.',
				value: 'ok',
				entries: [{ key: 'after', contexts: [] }],
			}),
		]);

		// Unclosed container vs plain EOF block comments, table & mismatched container flags
		const unclosedPlain = scanUnifiedMarkdown('  %%\nline 2\nline 3');
		expect(unclosedPlain.blockComments[0]).toEqual(
			expect.objectContaining({
				kind: 'plain',
				terminator: 'eof',
				lineCount: 3,
			}),
		);

		const closedInTable = scanUnifiedMarkdown('%%\n| col1 | %% |');
		expect(closedInTable.blockComments[0]).toEqual(
			expect.objectContaining({
				terminator: 'closed',
				closedInTable: true,
			}),
		);

		const mismatched = scanUnifiedMarkdown('%%\n> closed inside quote %%');
		expect(mismatched.blockComments[0]).toEqual(
			expect.objectContaining({
				terminator: 'closed',
				mismatchedContainer: true,
			}),
		);

		// Closer-escape and percent-run hazard observations (excluding code/frontmatter)
		const hazards = scanUnifiedMarkdown(
			'---\np: %%%%\n---\n`%%%%` %%.a:: val\\%% %%.b:: 50%%%',
		);
		expect(hazards.inlineComments[0]).toEqual(
			expect.objectContaining({
				closerEscaped: true,
				closerPercentRunLength: 2,
			}),
		);
		expect(hazards.inlineComments[1]).toEqual(
			expect.objectContaining({
				closerEscaped: false,
				closerPercentRunLength: 3,
			}),
		);
		expect(hazards.percentRuns).toHaveLength(1);
		expect(hazards.percentRuns[0]?.length).toBe(3);
	});

	it('handles CRLF, lone CR, unclosed line-1 ---, backticks in backtick fence info strings, and all §9 failure codes', () => {
		// CRLF and lone CR line breaks
		const crlf = '---\r\na: 1\r\n...\r\n%% ◊prepend %%\r%%.x:: 1%%\r\n- y:: 2';
		const crlfRes = parseInlineDocument(crlf);
		expect(crlfRes.segments.map((s) => crlf.slice(s.from, s.to)).join('')).toBe(crlf);
		expect(crlfRes.positionMarkers).toHaveLength(1);
		expect(crlfRes.properties.map((p) => [p.entries[0]?.key, p.value])).toEqual([
			['x', '1'],
			['y', '2'],
		]);

		// Unclosed `---` on line 1 is NOT frontmatter
		const unclosedFm = '---\n%%.k:: v%%';
		expect(parseInlineDocument(unclosedFm).properties).toHaveLength(1);

		// Backtick fence info string containing backtick is inline code, NOT a fenced block
		const inlineFenceTick = '```info`tick\n%%.k:: v%%\n```';
		expect(parseInlineDocument(inlineFenceTick).properties).toHaveLength(1);

		// All §9 failure reasons
		const allFailuresDoc = [
			'prose %%.unclosed:: 1', // unclosed
			'%%.no_assign%%', // no-assignment
			'%%.bad\x07key:: 1%%', // control-character (unescaped)
			'%%.bad\\\tkey:: 1%%', // control-character (escaped tab)
			'%%~(unmatched::%%1%%%%', // invalid-classifier (pair ~ unmatched-paren)
			'%%.> :: 1%%', // invalid-classifier (single . empty-entries)
			'%%~hdr:: extra%%val%%%%', // text-after-header
			'%%~lonely::%%val without closer', // no-closer
			'%%~bad::%%val %% plain closer %%', // bad-closer
			'%% ◊unknown %%', // invalid-position-marker
			'   %% ◊append %% trailing', // mid-line-position-marker
		].join('\n');

		const failRes = parseInlineDocument(allFailuresDoc);
		expect(failRes.failures.map((f) => f.reason)).toEqual([
			'unclosed',
			'no-assignment',
			'control-character',
			'control-character',
			'invalid-classifier',
			'invalid-classifier',
			'text-after-header',
			'no-closer',
			'bad-closer',
			'invalid-position-marker',
			'mid-line-position-marker',
		]);
		expect(failRes.failures[4]?.classifierErrorReason).toBe('unmatched-paren');
		expect(failRes.failures[5]?.classifierErrorReason).toBe('empty-entries');
	});

	it('expands blockquote >\\t tabs using CommonMark 1-column marker consumption and handles pathological unclosed [a:: lines in linear time', () => {
		const quoteTabFence =
			'>\t```ts\n> %%.leaked:: 1%%\n>\t```\n\n>\t%%.kept:: 2%%\n\n>\t\t%%.indented:: 3%%';
		const qtRes = parseInlineDocument(quoteTabFence);
		expect(qtRes.properties.map((p) => [p.entries[0]?.key, p.value])).toEqual([['kept', '2']]);

		const pathologicalLine = `${'[a:: '.repeat(10_000)}[final:: done]`;
		const startMs = performance.now();
		const pathRes = parseInlineDocument(pathologicalLine);
		const elapsedMs = performance.now() - startMs;
		expect(pathRes.dataviewProperties).toEqual([
			expect.objectContaining({ key: 'final', value: 'done' }),
		]);
		expect(elapsedMs).toBeLessThan(200);
	});
});

interface TagIndexConformanceCase {
	readonly id: string;
	readonly input: string;
	readonly cacheTags: readonly string[];
	readonly expectedSegments: readonly (
		| { readonly text: string }
		| {
				readonly prop: readonly ExpectedPropTuple[];
				readonly tags: readonly string[];
		  }
	)[];
}

function buildTagFixtures(
	text: string,
	tagLiterals: readonly string[],
): ReadonlyArray<{ readonly tag: string; readonly position: ObsidianPosInput }> {
	let cursor = 0;
	return tagLiterals.map((tag) => {
		const start = text.indexOf(tag, cursor);
		if (start === -1) {
			throw new Error(`Tag "${tag}" not found in "${text}" starting at ${cursor}`);
		}
		const end = start + tag.length;
		cursor = end;
		return {
			tag,
			position: {
				start: { line: 0, col: start, offset: start },
				end: { line: 0, col: end, offset: end },
			},
		};
	});
}

const SECTION_T_CASES: readonly TagIndexConformanceCase[] = [
	{
		id: 'T01',
		input: '- age>ch3:: 34 #character',
		cacheTags: ['#character'],
		expectedSegments: [{ text: '- ' }, { prop: [['age', ['ch3'], '34']], tags: ['character'] }],
	},
	{
		id: 'T02',
		input: '%%.k:: #onlytag%%',
		cacheTags: ['#onlytag'],
		expectedSegments: [{ prop: [['k', [], null]], tags: ['onlytag'] }],
	},
	{
		id: 'T03',
		input: '%%.color:: #ff0000%%',
		cacheTags: ['#ff0000'],
		expectedSegments: [{ prop: [['color', [], null]], tags: ['ff0000'] }],
	},
	{
		id: 'T04',
		input: String.raw`%%.color:: \#ff0000%%`,
		cacheTags: [],
		expectedSegments: [{ prop: [['color', [], '#ff0000']], tags: [] }],
	},
	{
		id: 'T05',
		input: String.raw`- color:: \#ff0000`,
		cacheTags: [],
		expectedSegments: [{ text: '- ' }, { prop: [['color', [], '#ff0000']], tags: [] }],
	},
];

describe('§8 Index Tag Attribution & \\# Unescaping Conformance Suite (T01–T05)', () => {
	const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
	if (!cfgRes.ok) throw new Error('Expected valid config');
	const textConfig = cfgRes.config;

	it.each(SECTION_T_CASES)('$id: $input', (tc) => {
		const parsed = parseInlineDocument(tc.input);
		const rawCacheTags = buildTagFixtures(tc.input, tc.cacheTags);
		const positionedTags = preparePositionedCacheTags(rawCacheTags);

		expect(parsed.segments).toHaveLength(tc.expectedSegments.length);
		for (let i = 0; i < tc.expectedSegments.length; i++) {
			const exp = tc.expectedSegments[i]!;
			const seg = parsed.segments[i]!;
			if ('text' in exp) {
				expect(seg.kind).toBe('text');
				expect(tc.input.slice(seg.from, seg.to)).toBe(exp.text);
			} else {
				expect(seg.kind).toBe('property');
				if (seg.kind === 'property') {
					const derived = deriveIndexedInlinePropertyValue(
						seg.property.rawContent,
						seg.property.contentRange,
						positionedTags,
					);
					const expanded = seg.property.entries.map(
						(e) => [e.key, e.contexts, derived.value] as const,
					);
					expect(expanded).toEqual(exp.prop);
					expect(derived.tags).toEqual(exp.tags);
				}
			}
		}

		// End-to-end verification through scanNoteBody + normalizeObsidianMetadata
		const scanned = scanNoteBody(tc.input);
		const doc = normalizeObsidianMetadata(
			{
				path: 'Test/Note.md',
				basename: 'Note',
				parent: { path: 'Test' },
				stat: { ctime: 1_700_000_000_000, mtime: 1_700_000_000_000, size: tc.input.length },
			},
			{ tags: rawCacheTags },
			textConfig,
			scanned.inlineProperties,
			undefined,
			scanned.tasks,
		);

		const propExpectations = tc.expectedSegments.filter(
			(s): s is Extract<typeof s, { readonly prop: unknown }> => 'prop' in s,
		);
		const locs = getOrBuildFrozenLocations(doc).properties;
		const expectedLocations = propExpectations.flatMap((pe) =>
			pe.prop.map(([key, contexts, value]) => ({
				property: key,
				contexts,
				tags: pe.tags,
				value: value === '34' ? 34 : value,
				source: 'rhizome' as const,
				origin: 'Test/Note.md',
			})),
		);
		expect(locs).toEqual(expectedLocations);
	});

	it('handles multi-tag excision, odd/even \\# backslash runs, closer-comment tag non-attribution, \\u00A0 preservation, and Dataview [k:: v #tag]', () => {
		expect(unescapeOddBackslashHashes(String.raw`\#a`)).toBe('#a');
		expect(unescapeOddBackslashHashes(String.raw`\\#a`)).toBe(String.raw`\\#a`);
		expect(unescapeOddBackslashHashes(String.raw`\\\#a`)).toBe(String.raw`\#a`);
		expect(unescapeOddBackslashHashes(String.raw`\\\\#a`)).toBe(String.raw`\\\\#a`);
		expect(unescapeOddBackslashHashes(String.raw`\\\\\#a`)).toBe(String.raw`\\#a`);
		expect(unescapeOddBackslashHashes(String.raw`a \] b C:\path\\`)).toBe(
			String.raw`a \] b C:\path\\`,
		);

		const markdown = [
			'%%.summary:: hello #a world #b%%',
			'%%~role::%%Lead #cast%%~ #closer_note%%',
			'See [dv_prop:: alpha #dvtag] and %%.nbsp:: \u00a0 #trimmed%%',
			String.raw`%%.escaped:: \\\#hex #palette%%`,
		].join('\n');

		const tagTokens = ['#a', '#b', '#cast', '#closer_note', '#dvtag', '#trimmed', '#palette'];
		const rawCacheTags = buildTagFixtures(markdown, tagTokens);
		const scanned = scanNoteBody(markdown);
		const doc = normalizeObsidianMetadata(
			{
				path: 'Test/Edge.md',
				basename: 'Edge',
				parent: { path: 'Test' },
				stat: { ctime: 1_700_000_000_000, mtime: 1_700_000_000_000, size: markdown.length },
			},
			{ tags: rawCacheTags },
			textConfig,
			scanned.inlineProperties,
		);

		const locs = getOrBuildFrozenLocations(doc).properties;
		expect(locs).toEqual([
			{
				property: 'summary',
				contexts: [],
				tags: ['a', 'b'],
				value: 'hello world',
				source: 'rhizome',
				origin: 'Test/Edge.md',
			},
			{
				property: 'role',
				contexts: [],
				tags: ['cast'],
				value: 'Lead',
				source: 'rhizome',
				origin: 'Test/Edge.md',
			},
			{
				property: 'dv_prop',
				contexts: [],
				tags: ['dvtag'],
				value: 'alpha',
				source: 'dataview',
				origin: 'Test/Edge.md',
			},
			{
				property: 'nbsp',
				contexts: [],
				tags: ['trimmed'],
				value: '\u00a0',
				source: 'rhizome',
				origin: 'Test/Edge.md',
			},
			{
				property: 'escaped',
				contexts: [],
				tags: ['palette'],
				value: String.raw`\#hex`,
				source: 'rhizome',
				origin: 'Test/Edge.md',
			},
		]);

		const props = getOrBuildFrozenProperties(doc);
		expect(props['summary']).toBe('hello world');
		expect(props['role']).toBe('Lead');
		expect(props['dv_prop']).toBe('alpha');
		expect(props['nbsp']).toBe('\u00a0');
		expect(props['escaped']).toBe(String.raw`\#hex`);
		// Note-level tags still retain #closer_note even though it lies outside role's contentRange
		expect(doc.tags).toContain('closer_note');
	});

	it('evaluates T06–T09 inline [...] scalar arrays, [[WikiLink]] / `[1, 2]` text fallback, and case-insensitive ordered concatenation', () => {
		const indexCases: ReadonlyArray<{
			readonly id: string;
			readonly input: string;
			readonly expectIndex: Record<string, unknown>;
		}> = [
			{
				id: 'T06',
				input: '%%.items:: [42, "notes", 2026-03-01]%%',
				expectIndex: { items: [42, 'notes', '2026-03-01'] },
			},
			{
				id: 'T07',
				input: '%%.ref:: [[Ada Lovelace]]%%',
				expectIndex: { ref: '[[Ada Lovelace]]' },
			},
			{
				id: 'T08',
				input: '%%.code:: `[1, 2]`%%',
				expectIndex: { code: '`[1, 2]`' },
			},
			{
				id: 'T09',
				input: '%%.Cite:: [Smith 2024]%%\n%%.cite:: [Beppie 2026]%%',
				expectIndex: { Cite: ['[Smith 2024]', '[Beppie 2026]'] },
			},
		];

		for (const tc of indexCases) {
			const scanned = scanNoteBody(tc.input);
			const doc = normalizeObsidianMetadata(
				{
					path: `Test/${tc.id}.md`,
					basename: tc.id,
					parent: { path: 'Test' },
					stat: {
						ctime: 1_700_000_000_000,
						mtime: 1_700_000_000_000,
						size: tc.input.length,
					},
				},
				{},
				textConfig,
				scanned.inlineProperties,
				undefined,
				scanned.tasks,
			);
			expect({ ...getOrBuildFrozenProperties(doc) }, tc.id).toEqual(tc.expectIndex);
		}

		// Bare and pair inline-code overlap inside [...] falls back to scalar text via hasInlineCode
		const inlineCodeOverlapDoc = [
			'- bare_code:: [`1`, 2]',
			'%%~pair_code::%%[`1`, 2]%%%%',
		].join('\n');
		const overlapScan = scanNoteBody(inlineCodeOverlapDoc);
		expect(overlapScan.inlineProperties.every((p) => p.hasInlineCode === true)).toBe(true);
		const overlapNormalized = normalizeObsidianMetadata(
			{
				path: 'Test/Overlap.md',
				basename: 'Overlap',
				parent: { path: 'Test' },
				stat: { ctime: 1_700_000_000_000, mtime: 1_700_000_000_000, size: 60 },
			},
			{},
			textConfig,
			overlapScan.inlineProperties,
		);
		expect({ ...getOrBuildFrozenProperties(overlapNormalized) }).toEqual({
			bare_code: '[`1`, 2]',
			pair_code: '[`1`, 2]',
		});

		// R08 bare-guard falls through cleanly to legacy Dataview
		const r08 = parseInlineDocument('- (status:: active)');
		expect(r08.properties).toHaveLength(0);
		expect(r08.dataviewProperties).toEqual([
			expect.objectContaining({ key: 'status', value: 'active', source: 'dataview' }),
		]);
	});
});
