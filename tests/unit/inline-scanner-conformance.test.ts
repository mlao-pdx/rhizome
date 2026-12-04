import { describe, expect, it } from 'vitest';
import {
	parseInlineDocument,
	scanUnifiedMarkdown,
	type InlineParserFailureReason,
	type PositionMarkerSigil,
	type RhizomePropertySigil,
} from '../../src/core/scanner';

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

	// ---------- C. Classifier algebra (contexts, alternation, concatenation) ----------
	{
		id: 'C01',
		input: '%%.rating>(book|author):: 4.5%%',
		expect: [
			{
				prop: [
					['rating', ['book'], '4.5'],
					['rating', ['author'], '4.5'],
				],
			},
		],
	},
	{
		id: 'C02',
		input: String.raw`%%.due\ (date\|time):: 2026-03-01%%`,
		expect: [
			{
				prop: [
					['due date', [], '2026-03-01'],
					['due time', [], '2026-03-01'],
				],
			},
		],
	},
	{
		id: 'C03',
		input: '%%.(a|a)(a|a)(a|a)(a|a)(a|a)|a:: v%%',
		expect: 'TEXT',
		lint: 'invalid-classifier',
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
		input: '- (due|deadline):: 2026-11-30',
		expect: [
			{ text: '- ' },
			{
				prop: [
					['due', [], '2026-11-30'],
					['deadline', [], '2026-11-30'],
				],
				bare: true,
			},
		],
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
			'%%.(unmatched:: 1%%', // invalid-classifier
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
			'text-after-header',
			'no-closer',
			'bad-closer',
			'invalid-position-marker',
			'mid-line-position-marker',
		]);
		expect(failRes.failures[4]?.classifierErrorReason).toBe('unmatched-paren');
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
