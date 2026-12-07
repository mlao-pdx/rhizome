import * as L from 'liquidjs';
import { describe, expect, it, vi } from 'vitest';
import { redactQuerySyntax } from '../../src/adapters/logger-format';
import { compileQuery, initEngineConfig, parseQuery } from '../../src/core/search';
import * as T from '../../src/core/templates';

const REF_MS = Date.UTC(2026, 10, 28, 12, 0, 0);

function createTestLiquid(): { liquid: L.Liquid; ctx: L.Context } {
	const env = T.createQueryTagEnvironment();
	const liquid = T.createRhizomeLiquidInstance(env);
	const globals = T.buildRhizomeTemplateContext(
		{ [T.HOST_QUERY_KEY]: [{ properties: { title: 'hello' } }] },
		{ timeZone: 'UTC', referenceTimeMs: REF_MS },
	);
	const scope = {
		'@item': { prop: 'val', 'Space Key': 42, title: 'Alpha' },
		note: { title: 'NoteA' },
		title: 'Alpha',
		a: 12,
		b: 5,
	};
	return { liquid, ctx: new L.Context(scope, liquid.options, { globals }, { liquid }) };
}

describe('LiquidJS 10.31.0 Parity: Sync Fast Path, Async Boundaries, Nested Comments & Stdlib', () => {
	it('returns plain synchronous values (!isIteratorLike) across Expression, Filter, literalPath, and ArrayLiteral', async () => {
		const { liquid, ctx } = createTestLiquid();

		const syncSrcs =
			'a * b;a / b;a % b;a + b;a - b;@today + 7d;2026-11-28 + 3d;.prop;."Space Key";.(Task);title matches /^alp/i;.prop is present';
		for (const src of syncSrcs.split(';')) {
			const expr = new L.Tokenizer(src, liquid.options.operators).readExpression();
			expect(T.isIteratorLike(expr.evaluate(ctx, false))).toBe(false);
		}
		const isoValOut = new L.Value('2026-11-28 | date: "YYYY-MM-DD"', liquid).value(ctx, false);
		expect(T.isIteratorLike(isoValOut)).toBe(false);
		expect(isoValOut).toBe('2026-11-28');
		const shiftedIso = new L.Tokenizer('2026-11-28 + 3d', liquid.options.operators)
			.readExpression()
			.evaluate(ctx, false);
		expect(String(shiftedIso)).toBe('2026-12-01');
		expect(
			new L.Tokenizer('a * b + 2', liquid.options.operators).readExpression().evaluate(ctx),
		).toBe(62);

		for (const propSrc of ['.prop', '."Space Key"', '.(Task)', 'note.(Task)']) {
			const tok = new L.Tokenizer(propSrc).readValue();
			expect(tok && L.TypeGuards.isPropertyAccessToken(tok)).toBe(true);
			if (tok && L.TypeGuards.isPropertyAccessToken(tok)) {
				expect(tok.literalPath?.length).toBe(2);
			}
		}
		const durSubTok = new L.Tokenizer('note[7d]').readValue();
		expect(durSubTok && L.TypeGuards.isPropertyAccessToken(durSubTok)).toBe(true);
		if (durSubTok && L.TypeGuards.isPropertyAccessToken(durSubTok)) {
			const sub = durSubTok.props[1] as { content?: unknown };
			expect(
				sub.content instanceof L.Drop && sub.content instanceof T.DurationOffsetDrop,
			).toBe(true);
			expect(durSubTok.literalPath).toBeUndefined();
		}

		const statSegs = (s: string) =>
			T.resolveStaticTargetSegments(T.parseArgListFromString(s).positional[0]!);
		expect([
			statSegs('.prop'),
			statSegs('.(Task)'),
			statSegs('note.(Task)'),
			statSegs('note.title'),
		]).toEqual([['prop'], null, null, ['title']]);
		const analyzed = L.analyzeSync(liquid.parse('{{ note.(Task) }} {{ .prop }} {{ .(Goal) }}'));
		expect(Object.keys(analyzed.globals).sort()).toEqual(['note', 'prop']);

		for (const fSrc of [
			'x | where: .active',
			'x | upper',
			'x | date: "YYYY-MM-DD"',
			'x | size',
		]) {
			const fv = new L.Tokenizer(fSrc).readFilteredValue();
			const fTok = fv.filters[0]!;
			const filter = new L.Filter(fTok, liquid.filters[fTok.name], liquid);
			const fOut = filter.render(
				fTok.name === 'where' ? [{ active: true }] : '2026-11-28',
				ctx,
			);
			expect(T.isIteratorLike(fOut)).toBe(false);
		}

		const plainArrTok = new L.Tokenizer(
			'[1, "two", @today]',
		).readValue() as T.ArrayLiteralToken;
		const plainArrOut = plainArrTok.initial.evaluate(ctx);
		expect(T.isIteratorLike(plainArrOut)).toBe(false);
		expect(Array.isArray(plainArrOut)).toBe(true);

		const genArrTok = new L.Tokenizer(
			'[1, ("two" | upper)]',
		).readValue() as T.ArrayLiteralToken;
		const genArrOut = genArrTok.initial.evaluate(ctx);
		expect(T.isIteratorLike(genArrOut)).toBe(true);
		expect(L.toValueSync(genArrOut)).toEqual([1, 'TWO']);

		const loopMd: unknown = await liquid.parseAndRender(
			'{% for x in ["A", "B"] %}{% for y in [1, 2] %}{{ @loop.parentloop.index }}.{{ @loop.index }};{% endfor %}{% endfor %}',
			ctx,
		);
		expect(loopMd).toBe('1.1;1.2;2.1;2.2;');
	});

	it('propagates async filter Promises in Pass 2 while deterministically rejecting them across sync evaluators', async () => {
		const asyncFilter = T.markStructuredEagerFilter(async (val: unknown) => {
			await Promise.resolve();
			return `async:${String(val)}`;
		});

		const env = T.createQueryTagEnvironment();
		const src = '{{ @this.properties.title | asyncTest | upper }}';
		const liquid = T.createRhizomeLiquidInstance(env, src);
		liquid.registerFilter('asyncTest', asyncFilter);
		const templates = liquid.parse(T.maskQueryBlockBodies(src));
		env.pass1Complete = true;

		const pass2 = await T.renderParsedRhizomeTemplate(
			src,
			{ liquid, env, templates },
			{
				[T.HOST_QUERY_KEY]: [{ properties: { title: 'hello' } }],
			},
		);
		expect(pass2.ok).toBe(true);
		expect(pass2.markdown).toBe('ASYNC:HELLO');

		const { liquid: syncLiq, ctx } = createTestLiquid();
		syncLiq.registerFilter('asyncTest', asyncFilter);
		const terminalTok = new L.Tokenizer('(@this.properties.title | asyncTest)').readValue()!;
		const midPipeTok = new L.Tokenizer(
			'(@this.properties.title | asyncTest | upper)',
		).readValue()!;

		expect(() => T.evalExprWithItemSync(terminalTok, ctx, { title: 'x' })).toThrow(
			/Asynchronous filters cannot be evaluated/i,
		);
		expect(() => T.evalExprWithItemSync(midPipeTok, ctx, { title: 'x' })).toThrow(
			/Asynchronous filters cannot be evaluated/i,
		);
		expect(() => T.evalExprWithItem4VLSync(midPipeTok, ctx, { title: 'x' })).toThrow(
			/Asynchronous filters cannot be evaluated/i,
		);
		expect(() => T.evalExprOuterSync(midPipeTok, ctx)).toThrow(
			/Asynchronous filters cannot be evaluated/i,
		);

		T.withInlineFilterForTesting('asyncTest', asyncFilter, () => {
			for (const expr of [
				'@this.title | asyncTest',
				'@this.title | asyncTest | upper',
				'(@this.title | asyncTest | upper)',
			]) {
				const res = T.evaluateInlineRhizomeExpression(expr, { title: 'hello' });
				expect(res.ok).toBe(false);
				if (!res.ok) {
					expect(res.diagnostic.code).toBe('TEMPLATE_RENDER_ERROR');
					expect(res.diagnostic.issue).toMatch(/Asynchronous filters/i);
				}
			}
		});
	});

	it('maintains nested comment parity across outer templates, queries, {% rhizome %}, detectors, and analyzer', async () => {
		const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
		if (!cfgRes.ok) throw new Error('Expected config');

		const nestedQuery =
			'#secret {% comment %} outer { {{ {% comment %} {% endquery %} {% endcomment %} tail {% endcomment %} .status == "open"';
		expect(parseQuery(nestedQuery).diagnostics).toEqual([]);
		expect(compileQuery(nestedQuery, cfgRes.config, REF_MS).executable).toBe(true);
		const redacted = redactQuerySyntax(nestedQuery);
		expect(redacted.startsWith('#xxxxxx ')).toBe(true);
		expect(redacted.endsWith('.xxxxxx == "xxxx"')).toBe(true);

		const runQueries = vi.fn(async () => ({
			outerLive: [{ file: { basename: 'Note0' } }],
			live: [{ file: { basename: 'Note1' } }],
		}));
		const tpl = `{% comment %} outer {% comment %} {% query skipped %}#bad{% endquery %} {% endcomment %} still commented {% endcomment %}
{%- query outerLive -%}#work {% comment %} a {% comment-%} {% endquery %} {%-endcomment%} b {% endcomment %}{%- endquery -%}
{%- rhizome
  comment
    don't parse this (unbalanced paren
    comment
      query alsoSkipped
        #ignored
      endquery
    endcomment
  endcomment
  query live
    #work
  endquery
  echo @query.outerLive.size + @query.live.size
-%}`;

		const rendered = await T.renderRhizomeTemplate(tpl, { runQueries });
		expect(rendered.ok).toBe(true);
		expect(rendered.queries.map((q) => q.name)).toEqual(['outerLive', 'live']);
		expect(rendered.markdown).toBe('2');

		const inertSource = `{% raw-%}{{ @this.locations | inside: x }}{% for i in y %}{% endfor %}{%-endraw-%}
{% raw %}stray {% if unclosed {{ @this.locations | inside: x }} {% query skippedRaw %}#x{% endquery %}{% endraw-%}
{% comment-%} outer {% comment %} inner {% endcomment %} {{ @this.locations | inside: x }} {% for i in y %}{% endfor %} {%-endcomment-%}
{% rhizome
  # for i in @this.locations | inside: x
  comment
    comment
      nested
    endcomment
    for i in @this.locations
    echo (@this.locations | inside: x)
  endcomment
  echo "clean"
%}`;
		const inertParsed = T.parseRhizomeTemplatePass1(inertSource);
		expect(inertParsed.env.queries).toEqual([]);
		expect(T.parsedTemplateReferencesHost(inertSource, inertParsed)).toBe(false);
		expect(T.parsedTemplateHasLoopTag(inertSource, inertParsed)).toBe(false);
		expect(T.parsedTemplateReferencesLocations(inertSource, inertParsed)).toBe(false);
		expect(T.parsedTemplateReferencesSpatialTopology(inertSource, inertParsed)).toBe(false);

		const manyUnclosed = '{% comment %} '.repeat(2000);
		const t0 = performance.now();
		expect(
			T.analyzeRhizomeCodeBlock(manyUnclosed, cfgRes.config, REF_MS).tokens.some(
				(t) => t.kind === 'comment',
			),
		).toBe(false);
		expect(performance.now() - t0).toBeLessThan(200);

		const analyzed = T.analyzeRhizomeCodeBlock(inertSource, cfgRes.config, REF_MS);
		expect(analyzed.diagnostics).toEqual([]);
		const commentSlices = analyzed.tokens
			.filter((t) => t.kind === 'comment')
			.map((t) => inertSource.slice(t.startOffset, t.endOffset));
		expect(
			commentSlices.some(
				(s) => s.startsWith('{% comment-%}') && s.endsWith('{%-endcomment-%}'),
			),
		).toBe(true);
		expect(commentSlices.some((s) => s.startsWith('comment') && s.endsWith('endcomment'))).toBe(
			true,
		);

		const unclosedOuter = await T.renderRhizomeTemplate(
			'{% comment %} {% comment %} closed inner {% endcomment %} missing outer\n{% query q %}#ok{% endquery %}',
			{ runQueries },
		);
		expect(unclosedOuter.ok).toBe(false);
		expect(unclosedOuter.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');

		const unclosedScript = await T.renderRhizomeTemplate(
			'{% rhizome\n  comment\n    (unclosed prose\n%}',
			{ runQueries },
		);
		expect(unclosedScript.ok).toBe(false);
		expect(unclosedScript.diagnostics[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
	});

	it('supports tight tag delimiters and 10.31.0 | size (plain objects vs .size records) and | split (astral & whitespace)', async () => {
		const runQueries = vi.fn(async () => ({
			[T.HOST_QUERY_KEY]: [{ properties: { plainObj: { k1: 1, k2: 2, k3: 3, k4: 4 } } }],
			q: [
				{ id: '1', parent: null, cat: 'A' },
				{ id: '2', parent: '1', cat: 'A' },
				{ id: '3', parent: '1', cat: 'B' },
			],
		}));
		const tpl = [
			'{% raw-%}{{ untouched }}{%-endraw-%}',
			'|{% raw %}{{ a }}{%- endraw %}',
			'|{% query q-%}#work{% endquery-%}{{ @query.q | size }}',
			'|{% assign grouped = (@query.q | group: .cat) %}{{ grouped[0] | size }}',
			'|{% assign roots = (@query.q | tree: .parent, id: .id) %}{{ roots[0] | size }}',
			'|{{ @this.properties.plainObj | size }}',
			'|{{ "😀🎉🚀" | split: "" | join: "-" }}',
			'|{{ "  alpha\t\n beta   gamma \r\n " | split: " " | join: "/" }}',
		].join('');

		const res = await T.renderRhizomeTemplate(tpl, { runQueries });
		expect(res.ok).toBe(true);
		expect(res.markdown).toBe('{{ untouched }}|{{ a }}|3|2|2|4|😀-🎉-🚀|alpha/beta/gamma');
	});
});
