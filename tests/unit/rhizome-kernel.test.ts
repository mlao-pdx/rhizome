import { analyzeSync, Context, Liquid } from 'liquidjs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	markLazyFilter,
	markStructuredEagerFilter,
	parseArgListFromString,
	registerFilterPass1Validator,
	resolveStaticTargetSegments,
	writeDeepTargetPath,
	type EvaluatedArgList,
	type ParsedArgList,
} from '../../src/core/templates/rhizome-arg-parser';
import {
	assertWritableUserIdentifier,
	evalExprWithItemSync,
} from '../../src/core/templates/rhizome-context-scope';
import { installRhizomeKernelPatches } from '../../src/core/templates/rhizome-kernel-patches';
import {
	createRhizomeLiquidOperators,
	TEMPORAL_CONTEXT_META_SYMBOL,
	TemporalDrop,
} from '../../src/core/templates/temporal-drop';

const REF_MS = Date.UTC(2026, 10, 28, 12, 0, 0); // 2026-11-28T12:00:00Z

function createTestEngine(): Liquid {
	installRhizomeKernelPatches();
	const liquid = new Liquid({
		operators: createRhizomeLiquidOperators(),
		groupedExpressions: true,
		strictFilters: true,
	});
	return liquid;
}

function createPinnedGlobals(): Record<string, unknown> {
	const todayDrop = new TemporalDrop({
		start: Date.UTC(2026, 10, 28, 0, 0, 0),
		end: Date.UTC(2026, 10, 29, 0, 0, 0),
		grain: 'day',
		isRange: false,
		timeZone: 'UTC',
		referenceTimeMs: REF_MS,
		raw: '2026-11-28',
	});
	const globals: Record<string, unknown> = {
		'@today': todayDrop,
		this: { file: { basename: 'HostNote' }, tags: ['#host'] },
		query: { tasks: [{ title: 'T1' }] },
		'@tz': 'UTC',
	};
	Object.defineProperty(globals, TEMPORAL_CONTEXT_META_SYMBOL, {
		value: Object.freeze({ timeZone: 'UTC', referenceTimeMs: REF_MS }),
		enumerable: false,
	});
	return globals;
}

describe('Rhizome LiquidJS Kernel Extensions (Slice 1)', () => {
	beforeAll(() => {
		installRhizomeKernelPatches();
	});

	describe('Array literals [<Expr>, ...]', () => {
		it('evaluates empty, nested, and dynamic expression array literals and supports subscripting', async () => {
			const liquid = createTestEngine();
			const ctx = new Context(
				{ x: 'hello', y: 10 },
				liquid.options,
				{ globals: createPinnedGlobals() },
				{ liquid },
			);
			const out = (await liquid.parseAndRender(
				[
					'empty={{ [].size }}',
					'items={{ ["alpha", (x | upcase), (y * 2), this.file.basename] | join: "|" }}',
					'sub={{ ["zero", "one", "two"][1] }}',
					'nested={{ [[1, 2], [3, 4,]][1][0] }}',
					'loop={% for tag in ["#a", "#b"] %}{{ tag }};{% endfor %}',
				].join('\n'),
				ctx,
			)) as string;

			expect(out).toBe(
				[
					'empty=0',
					'items=alpha|HELLO|20|HostNote',
					'sub=one',
					'nested=3',
					'loop=#a;#b;',
				].join('\n'),
			);
		});

		it('exposes nested variables inside array literals to LiquidJS analyzeSync', () => {
			const liquid = createTestEngine();
			const tpl = liquid.parse('{{ [alphaVar, (betaVar | upcase), [gammaVar.leaf]] }}');
			const analysis = analyzeSync(tpl);
			expect(Object.keys(analysis.globals).sort()).toEqual([
				'alphaVar',
				'betaVar',
				'gammaVar',
			]);
		});

		it('rejects unclosed or malformed array literals in Pass 1', () => {
			const liquid = createTestEngine();
			expect(() => liquid.parse('{{ ["a", "b" }}')).toThrow(/unclosed|expected/i);
			expect(() => liquid.parse('{{ [, "a"] }}')).toThrow(/expected expression/i);
			expect(() => liquid.parse('{{ ["a", , "b"] }}')).toThrow(/expected expression/i);
		});
	});

	describe('Arithmetic operators, precedence, associativity, and temporal offsets', () => {
		it('enforces 5-level left-associative precedence and unary not inside parentheses', async () => {
			const liquid = createTestEngine();
			const ctx = new Context(
				{ a: 10, b: 3, c: 2, flag: false, 'reading-status': 'done' },
				liquid.options,
				{ globals: createPinnedGlobals() },
				{ liquid },
			);
			const out = (await liquid.parseAndRender(
				[
					'prec={{ 2 + 3 * 4 }}',
					'leftSub={{ 10 - 3 - 2 }}',
					'leftDivMul={{ 12 / 3 * 2 }}',
					'mod={{ 17 % 5 }}',
					'neg={{ -5 + 3 }}',
					'subNeg={{ a - -2 }}',
					'kebab={{ reading-status }}',
					'groupNot={% if (not flag) and (2 * 3 + 4 == 10) %}PASS{% endif %}',
					'doubleNot={% if not not true %}YES{% endif %}',
				].join('\n'),
				ctx,
			)) as string;

			expect(out).toBe(
				[
					'prec=14',
					'leftSub=5',
					'leftDivMul=8',
					'mod=2',
					'neg=-2',
					'subNeg=12',
					'kebab=done',
					'groupNot=PASS',
					'doubleNot=YES',
				].join('\n'),
			);
		});

		it('returns null (empty output) on division/modulo by zero or null operands', async () => {
			const liquid = createTestEngine();
			const ctx = new Context(
				{ zero: 0, missingVal: null },
				liquid.options,
				{ globals: createPinnedGlobals() },
				{ liquid },
			);
			const out = (await liquid.parseAndRender(
				'{% assign d = 10 / zero %}{% assign m = 10 % 0 %}{% assign n = missingVal * 5 %}[{{ d }}][{{ m }}][{{ n }}]{% if d == null and m == null and n == null %}NULLS{% endif %}',
				ctx,
			)) as string;
			expect(out).toBe('[][][]NULLS');
		});

		it('evaluates @today + 7d, properties.due - 2w, unquoted ISO dates, and rejects unspaced @today+7d / 2026-11-28+3d', async () => {
			const liquid = createTestEngine();
			const globals = createPinnedGlobals();
			const ctx = new Context({ due: '2026-11-28' }, liquid.options, { globals }, { liquid });
			const out = (await liquid.parseAndRender(
				[
					'plus7={{ @today + 7d }}',
					'minus2w={{ due - 2w }}',
					'iso={{ 2026-11-28 + 3d }}',
					'isoRange={{ 2026-01..2026-03 }}',
				].join('\n'),
				ctx,
			)) as string;

			expect(out).toBe(
				[
					'plus7=2026-12-05',
					'minus2w=2026-11-14',
					'iso=2026-12-01',
					'isoRange=2026-01..2026-03',
				].join('\n'),
			);

			expect(() => liquid.parse('{{ @today+7d }}')).toThrow(
				/surround binary '\+' with spaces|requires surrounding spaces/i,
			);
			expect(() => liquid.parse('{{ @today-7d }}')).toThrow(
				/surround binary '-' with spaces|requires surrounding spaces/i,
			);
			expect(() => liquid.parse('{{ 2026-11-28+3d }}')).toThrow(
				/surround binary '\+' with spaces|requires surrounding spaces/i,
			);
			expect(() => liquid.parse('{{ @today..@today+7d }}')).toThrow(
				/parentheses|requires surrounding spaces/i,
			);
		});
	});

	describe('Unified <ArgList> parser, target paths, and lazy/eager filter dispatch', () => {
		it('parses positional args, asc/desc, as <TargetPath>, and named options', () => {
			const parsed = parseArgListFromString(
				'file.basename desc as Title, (file.size / 1024) as meta["kb size"], properties["due date"], right: ["Qty", "Amount"], cutoff: 50',
			);
			expect(parsed.positional).toHaveLength(3);
			expect(parsed.positional[0]?.direction).toBe('desc');
			expect(parsed.positional[0]?.targetPath?.segments).toEqual(['Title']);
			expect(parsed.positional[1]?.targetPath?.segments).toEqual(['meta', 'kb size']);
			expect(resolveStaticTargetSegments(parsed.positional[2]!)).toEqual(['due date']);
			expect(parsed.named.map((n) => n.key)).toEqual(['right', 'cutoff']);
		});

		it('enforces x -> leaf(x) omission on paths while requiring explicit as on literals, bare this/query, and computed groups', () => {
			const parsed = parseArgListFromString(
				'file.basename, this.tags, title, "Book", 42, [1, 2], @today, (a + b), this, query',
			);
			expect(resolveStaticTargetSegments(parsed.positional[0]!)).toEqual(['basename']);
			expect(resolveStaticTargetSegments(parsed.positional[1]!)).toEqual(['tags']);
			expect(resolveStaticTargetSegments(parsed.positional[2]!)).toEqual(['title']);
			expect(resolveStaticTargetSegments(parsed.positional[3]!)).toBeNull();
			expect(resolveStaticTargetSegments(parsed.positional[4]!)).toBeNull();
			expect(resolveStaticTargetSegments(parsed.positional[5]!)).toBeNull();
			expect(resolveStaticTargetSegments(parsed.positional[6]!)).toBeNull();
			expect(resolveStaticTargetSegments(parsed.positional[7]!)).toBeNull();
			expect(resolveStaticTargetSegments(parsed.positional[8]!)).toBeNull();
			expect(resolveStaticTargetSegments(parsed.positional[9]!)).toBeNull();
		});

		it('rejects positional-after-named, as: option key, prototype pollution, @* bindings, reserved this/query bindings, retired @this/@query, and static quoted property paths', () => {
			expect(() => parseArgListFromString('right: "Qty", file.basename')).toThrow(
				/cannot appear after named option/i,
			);
			expect(() => parseArgListFromString('as: "sankey"')).toThrow(/'as' is a keyword/i);
			expect(() => parseArgListFromString('title as __proto__.polluted')).toThrow(/unsafe/i);
			expect(() => parseArgListFromString('title as @illegal')).toThrow(/read-only '@'/i);
			expect(() => parseArgListFromString('title as this')).toThrow(
				/reserved keyword 'this'/i,
			);
			expect(() => parseArgListFromString('title as query')).toThrow(
				/reserved keyword 'query'/i,
			);
			expect(() => parseArgListFromString('@this.file.basename')).toThrow(/Retired '@this'/i);
			expect(() => parseArgListFromString('@query.tasks')).toThrow(/Retired '@query'/i);
			expect(() => assertWritableUserIdentifier('@foo', "'assign'")).toThrow(
				/read-only '@'/i,
			);
			expect(() => assertWritableUserIdentifier('this', "'assign'")).toThrow(
				/reserved keyword 'this'/i,
			);
			expect(() => assertWritableUserIdentifier('query', "'assign'")).toThrow(
				/reserved keyword 'query'/i,
			);

			const quotedArg = parseArgListFromString('"file.basename"').positional[0]!;
			expect(() =>
				assertNotQuotedPropertyKey(quotedArg.expr, '| sort', (m) => new Error(m)),
			).toThrow(/Remove quotes around property paths/i);

			const target: Record<string, unknown> = {};
			writeDeepTargetPath(target, ['meta', 'kb'], 4.2);
			writeDeepTargetPath(target, ['__proto__', 'polluted'], true);
			expect(target).toEqual({ meta: { kb: 4.2 } });
			expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		});

		it('dispatches lazy per-item filters with @item and unshadowable @* globals alongside structured eager filters', async () => {
			const liquid = createTestEngine();

			registerFilterPass1Validator('testSelect', (args, _name, err) => {
				assertNoDirectionModifiers(args, "'| testSelect'", err);
				assertAllowedNamedKeys(args, new Set(['mult']), "'| testSelect'", err);
				assertNoAsClauses(args, "'| testSelect'", err);
				if (args.positional.length !== 1) {
					throw err("'| testSelect' expects 1 positional expression.");
				}
				assertNotQuotedPropertyKey(args.positional[0]!.expr, '| testSelect', err);
			});

			liquid.registerFilter(
				'testSelect',
				markLazyFilter(function (
					this: { context: Context },
					val: unknown,
					args: ParsedArgList,
				) {
					if (!Array.isArray(val)) return [];
					const expr = args.positional[0]!.expr;
					return val.map((item) => evalExprWithItemSync(expr, this.context, item));
				}),
			);

			liquid.registerFilter(
				'testPad',
				markStructuredEagerFilter(function (value: unknown, args: EvaluatedArgList) {
					const len = Number(args.positional[0] ?? 0);
					const rawWith = args.named.get('with');
					const ch = typeof rawWith === 'string' ? rawWith : ' ';
					const base = typeof value === 'string' ? value : '';
					return base.padEnd(len, ch);
				}),
			);

			const ctx = new Context(
				{
					rows: [
						{
							score: 10,
							this: { file: { basename: 'SPOOF' } },
							query: { tasks: [] },
							properties: { this: 'propThisVal', query: 'propQueryVal' },
						},
						{ score: 25, properties: { this: 'secondThis', query: 'secondQuery' } },
					],
					scalars: [2, 5],
					factor: 3,
				},
				liquid.options,
				{ globals: createPinnedGlobals() },
				{ liquid },
			);

			const out = (await liquid.parseAndRender(
				[
					'obj={{ rows | testSelect: (score * factor) | join: "," }}',
					'host={{ rows | testSelect: this.file.basename | join: "," }}',
					'qsize={{ rows | testSelect: (query.tasks | size) | join: "," }}',
					'propThis={{ rows | testSelect: .this | join: "," }}|{{ rows | testSelect: properties.query | join: "," }}',
					'scalar={{ scalars | testSelect: (@item + 10) | join: "," }}',
					'eager={{ "hi" | testPad: 5, with: "." }}',
				].join('\n'),
				ctx,
			)) as string;

			expect(out).toBe(
				[
					'obj=30,75',
					'host=HostNote,HostNote',
					'qsize=1,1',
					'propThis=propThisVal,secondThis|propQueryVal,secondQuery',
					'scalar=12,15',
					'eager=hi...',
				].join('\n'),
			);
			expect(() => liquid.parse('{{ rows | testSelect: "score" }}')).toThrow(
				/Remove quotes around property paths/i,
			);
		});

		it('supports ISO quarter/week/datetime literals, :ss/.sss display precision, clock-shifted day ranges, and rejects malformed ISO tokens', async () => {
			const liquid = createTestEngine();
			const ctx = new Context(
				{},
				liquid.options,
				{ globals: createPinnedGlobals() },
				{ liquid },
			);

			const rendered = (await liquid.parseAndRender(
				[
					'q={{ 2026-Q4 }}',
					'qplus={{ 2026-Q4 + 1q }}',
					'w={{ 2026-W53 }}',
					'w01={{ 2026-W01 }}',
					'sec={{ 2026-10-31T08:30:45Z }}',
					'ms={{ 2026-10-31T08:30:45.125Z }}',
					'day9h={{ 2026-10-31 + 9h }}',
					'combo={{ 2026-10-01 + (1w + 2d) }}',
					'iterq={% for q in 2026-Q1..2026-Q3 %}{{ q }};{% endfor %}',
					'iterw={% for w in 2026-W01..2026-W03 %}{{ w }};{% endfor %}',
				].join('\n'),
				ctx,
			)) as string;

			expect(rendered).toBe(
				[
					'q=2026-Q4',
					'qplus=2027-Q1',
					'w=2026-W53',
					'w01=2026-W01',
					'sec=2026-10-31T08:30:45',
					'ms=2026-10-31T08:30:45.125',
					'day9h=2026-10-31T09:00..2026-11-01T08:59',
					'combo=2026-10-10',
					'iterq=2026-Q1;2026-Q2;2026-Q3;',
					'iterw=2026-W01;2026-W02;2026-W03;',
				].join('\n'),
			);

			for (const malformed of [
				'{{ 2025-W53 }}',
				'{{ 2026-W1 }}',
				'{{ 2026-W00 }}',
				'{{ 2026-Q5 }}',
				'{{ 2026-02-30 }}',
				'{{ @thisweek+1 }}',
			]) {
				expect(() => liquid.parse(malformed), malformed).toThrow();
			}
		});
	});
});
