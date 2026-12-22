import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	buildRhizomeTemplateContext,
	buildTemplateExplainPlanCallout,
	createInlineLiquidInstance,
	evaluateInlineRhizomeExpression,
	INTERACTIVE_RENDER_BUDGET,
	isReactiveTemplateContext,
	LONG_FORM_DESKTOP_RENDER_BUDGET,
	LONG_FORM_MOBILE_RENDER_BUDGET,
	MAX_TEMPLATE_OUTPUT_CHARS,
	parsedTemplateHasLoopTag,
	parseRhizomeTemplatePass1,
	parseRhizomeTemplatePass1Async,
	readActiveRenderBudget,
	renderParsedRhizomeTemplate,
	renderRhizomeTemplate,
	RenderTelemetryCollector,
	resolveIsReactive,
	resolveTemplateRenderBudget,
	TEMPLATE_MEMORY_LIMIT,
	TEMPLATE_RENDER_LIMIT_MS,
} from '../../src/core/templates';

describe('LiquidJS Pass 2 Render Safeguards (5,000 ms & 3.25 MiB)', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('exports calibrated fixed constants', () => {
		expect(TEMPLATE_RENDER_LIMIT_MS).toBe(5_000);
		expect(MAX_TEMPLATE_OUTPUT_CHARS).toBe(3_407_872);
	});

	it('aborts root output exceeding 3.25 MiB with TEMPLATE_RENDER_ERROR and actionable hint', async () => {
		const chunk = 'x'.repeat(100_000);
		const items = new Array(36).fill(chunk);
		const parsed = parseRhizomeTemplatePass1(
			'{% query q %}#x{% endquery %}{% for item in query.q %}{{ item }}{% endfor %}',
		);

		const res = await renderParsedRhizomeTemplate(
			'{% query q %}#x{% endquery %}{% for item in query.q %}{{ item }}{% endfor %}',
			parsed,
			{ q: items },
		);

		expect(res.ok).toBe(false);
		expect(res.diagnostics).toHaveLength(1);
		expect(res.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(res.diagnostics[0]?.issue).toContain('3.25 MiB');
		expect(res.diagnostics[0]?.hint).toContain('Narrow the query');
	});

	it('enforces the cumulative 3.25 MiB BoundedEmitter cap inside {% capture %}, {% render %}, and {% layout %}', async () => {
		const chunk = 'a'.repeat(100_000);
		const items = new Array(36).fill(chunk);

		const captureSource =
			'{% query q %}#x{% endquery %}{% for item in query.q %}{% capture buf %}{{ item }}{% endcapture %}{% endfor %}done';
		const captureRes = await renderRhizomeTemplate(captureSource, {
			runQueries: async () => ({ q: items }),
		});
		expect(captureRes.ok).toBe(false);
		expect(captureRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(captureRes.diagnostics[0]?.issue).toContain('3.25 MiB');

		const files = new Map<string, string>([
			['Rhizome/partials/row.md', '```rhizome\n{{ val }}\n```'],
			[
				'Rhizome/layouts/frame.md',
				'```rhizome\nHeader\n{% block %}{% endblock %}\nFooter\n```',
			],
		]);
		const partialSource =
			"{% query q %}#x{% endquery %}{% for item in query.q %}{% render 'row', item as val %}{% endfor %}";
		const partialRes = await renderRhizomeTemplate(partialSource, {
			runQueries: async () => ({ q: items }),
			readTemplateFile: async (p) => files.get(p) ?? null,
		});
		expect(partialRes.ok).toBe(false);
		expect(partialRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(partialRes.diagnostics[0]?.issue).toContain('3.25 MiB');

		const layoutSource =
			"{% layout 'frame' %}{% query q %}#x{% endquery %}{% for item in query.q %}{{ item }}{% endfor %}";
		const layoutRes = await renderRhizomeTemplate(layoutSource, {
			runQueries: async () => ({ q: items }),
			readTemplateFile: async (p) => files.get(p) ?? null,
		});
		expect(layoutRes.ok).toBe(false);
		expect(layoutRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(layoutRes.diagnostics[0]?.issue).toContain('3.25 MiB');

		const items25Mb = new Array(26).fill(chunk);
		const layoutTrueSizeRes = await renderRhizomeTemplate(layoutSource, {
			runQueries: async () => ({ q: items25Mb }),
			readTemplateFile: async (p) => files.get(p) ?? null,
		});
		expect(layoutTrueSizeRes.ok).toBe(true);
		expect(layoutTrueSizeRes.markdown.length).toBeGreaterThan(2_600_000);

		const capturePrintSource =
			'{% query q %}#x{% endquery %}{% capture buf %}{% for item in query.q %}{{ item }}{% endfor %}{% endcapture %}{{ buf }}';
		const captureTrueSizeRes = await renderRhizomeTemplate(capturePrintSource, {
			runQueries: async () => ({ q: items25Mb }),
		});
		expect(captureTrueSizeRes.ok).toBe(true);
		expect(captureTrueSizeRes.markdown.length).toBe(2_600_000);

		let stringifiedElements = 0;
		const trackedArray = Array.from({ length: 40 }, () => ({
			toString() {
				stringifiedElements += 1;
				return chunk;
			},
		}));
		const directArrayRes = await renderRhizomeTemplate(
			'{% query q %}#x{% endquery %}{{ query.q }}',
			{
				runQueries: async () => ({ q: trackedArray }),
			},
		);
		expect(directArrayRes.ok).toBe(false);
		expect(directArrayRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(stringifiedElements).toBeLessThan(40);
	});

	it.each([
		['list', '{{ query.q | list }}'],
		['table', '{{ query.q | table }}'],
		['heading', '{{ query.q | heading: body }}'],
		['sentence', '{{ query.q | map: body | sentence }}'],
	])(
		'enforces the 3.25 MiB output cap inside custom %s filter before allocating oversized Markdown',
		async (_filterName, expr) => {
			const bigVal = 'z'.repeat(100_000);
			const rows = new Array(36).fill({ body: bigVal });
			const source = `{% query q %}#x{% endquery %}${expr}`;
			const parsed = parseRhizomeTemplatePass1(source);

			const res = await renderParsedRhizomeTemplate(source, parsed, { q: rows });

			expect(res.ok).toBe(false);
			expect(res.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
			expect(res.diagnostics[0]?.issue).toContain('3.25 MiB');
			expect(res.diagnostics[0]?.hint).toContain('Narrow the query');
		},
	);

	it('enforces the 5,000 ms renderLimit across Liquid {% for %} loops with actionable hint', async () => {
		let fakeNow = 1_000;
		vi.spyOn(performance, 'now').mockImplementation(() => {
			fakeNow += 2_000;
			return fakeNow;
		});

		const source =
			'{% query q %}#x{% endquery %}{% for item in query.q %}{{ item }}{% endfor %}';
		const parsed = parseRhizomeTemplatePass1(source);
		const res = await renderParsedRhizomeTemplate(source, parsed, {
			q: ['a', 'b', 'c', 'd', 'e'],
		});

		expect(res.ok).toBe(false);
		expect(res.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(res.diagnostics[0]?.issue).toContain('5,000 ms');
		expect(res.diagnostics[0]?.hint).toContain('Narrow the query');
	});

	it.each([
		['sort', '{{ query.q | sort: n | size }}'],
		['sort exact', '{{ query.q | sort: s, exact: true | size }}'],
		['group', '{{ query.q | group: s, sum: n | size }}'],
		['where', '{{ query.q | where: (s == "match") | size }}'],
		['reject', '{{ query.q | reject: (s == "match") | size }}'],
		['map', '{{ query.q | map: s | size }}'],
		['flatten', '{{ query.q | map: [s] | flatten | size }}'],
		['unique', '{{ query.q | unique: s | size }}'],
		['pick', '{{ query.q | pick: s | size }}'],
		['sum', '{{ query.q | sum: n }}'],
		['avg', '{{ query.q | avg: n }}'],
		['min', '{{ query.q | min: n }}'],
		['max', '{{ query.q | max: n }}'],
		['cumulative', '{{ query.q | cumulative: sum: n | size }}'],
		['list', '{{ query.q | list }}'],
		['table', '{{ query.q | table }}'],
		['heading', '{{ query.q | heading: s }}'],
	])(
		'enforces the 5,000 ms renderLimit inside custom %s filter every 1,024 items',
		async (_name, expr) => {
			const rows = Array.from({ length: 2_500 }, (_, i) => ({
				n: 2_500 - i,
				s: `item-${i}`,
			}));
			const source = `{% query q %}#x{% endquery %}${expr}`;
			const parsed = parseRhizomeTemplatePass1(source);

			let fakeNow = 10_000;
			let calls = 0;
			vi.spyOn(performance, 'now').mockImplementation(() => {
				calls += 1;
				if (calls > 2) {
					fakeNow += 6_000;
				}
				return fakeNow;
			});

			const res = await renderParsedRhizomeTemplate(source, parsed, { q: rows });

			expect(res.ok).toBe(false);
			expect(res.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
			expect(res.diagnostics[0]?.issue).toContain('5,000 ms');
			expect(res.diagnostics[0]?.hint).toContain('Narrow the query');
		},
	);

	it('parsedTemplateHasLoopTag detects for in inline or partial templates while ignoring inline comments and raw blocks', async () => {
		const summary = '{% query q %}#x{% endquery %}Count: {{ query.q.size }}';
		expect(parsedTemplateHasLoopTag(summary, parseRhizomeTemplatePass1(summary))).toBe(false);

		const commented = '{% # for x in query.q %}{{ @vault }}';
		expect(parsedTemplateHasLoopTag(commented, parseRhizomeTemplatePass1(commented))).toBe(
			false,
		);

		const rawBlock = '{% raw %}{% for x in query.q %}{{ x }}{% endfor %}{% endraw %}';
		expect(parsedTemplateHasLoopTag(rawBlock, parseRhizomeTemplatePass1(rawBlock))).toBe(false);

		const inlineFor = '{% for x in query.q %}{{ x }}{% endfor %}';
		expect(parsedTemplateHasLoopTag(inlineFor, parseRhizomeTemplatePass1(inlineFor))).toBe(
			true,
		);

		const partialSource = "{% render 'loop-list' %}";
		const parsedWithPartial = await parseRhizomeTemplatePass1Async(
			partialSource,
			undefined,
			async (path) =>
				path === 'Rhizome/partials/loop-list.md'
					? '{% for item in query.q %}- {{ item }}\n{% endfor %}'
					: null,
		);
		expect(parsedTemplateHasLoopTag(partialSource, parsedWithPartial)).toBe(true);
	});

	it('enforces active render budgets across staged frontmatter + Markdown and records AST telemetry & failing partial call stacks', async () => {
		const bigText = 'm'.repeat(2_000_000);
		const fmOverflowSource =
			'{% query q %}#x{% endquery %}{% assign query.q[0] as big %}{% frontmatter big as body_copy %}{{ big }}';

		// Reactive template preview (`trigger: 'newNote', isReactive: true`) enforces 3.25 MiB
		const reactivePreviewRes = await renderRhizomeTemplate(fmOverflowSource, {
			runQueries: async () => ({ q: [bigText] }),
			runtimeContext: { trigger: 'newNote', isReactive: true, timeZone: 'UTC' },
		});
		expect(reactivePreviewRes.ok).toBe(false);
		expect(reactivePreviewRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(reactivePreviewRes.diagnostics[0]?.issue).toContain('3.25 MiB');

		// One-time newNote (`isReactive: false`) succeeds on 2M + 2M (~3.81 MiB)
		const oneTimeOkRes = await renderRhizomeTemplate(fmOverflowSource, {
			runQueries: async () => ({ q: [bigText] }),
			runtimeContext: { trigger: 'newNote', isReactive: false, timeZone: 'UTC' },
		});
		expect(oneTimeOkRes.ok).toBe(true);
		expect(oneTimeOkRes.markdown.length).toBe(2_000_000);
		expect(oneTimeOkRes.hasFrontmatterMutations).toBe(true);

		// Mobile LongFormRenderBudget fails at 8.00 MiB (5M + 5M > 8,388,608)
		const text5M = 'm'.repeat(5_000_000);
		const mobileOverflowRes = await renderRhizomeTemplate(fmOverflowSource, {
			runQueries: async () => ({ q: [text5M] }),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: true, isDesktop: false },
				timeZone: 'UTC',
			},
		});
		expect(mobileOverflowRes.ok).toBe(false);
		expect(mobileOverflowRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(mobileOverflowRes.diagnostics[0]?.issue).toContain('8.00 MiB (8,388,608 character)');

		// Desktop LongFormRenderBudget succeeds on 5M + 5M (~9.54 MiB) and fails at 16.00 MiB (9M + 9M)
		const desktop5MRes = await renderRhizomeTemplate(fmOverflowSource, {
			runQueries: async () => ({ q: [text5M] }),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: false, isDesktop: true },
				timeZone: 'UTC',
			},
		});
		expect(desktop5MRes.ok).toBe(true);

		const text9M = 'm'.repeat(9_000_000);
		const desktopOverflowRes = await renderRhizomeTemplate(fmOverflowSource, {
			runQueries: async () => ({ q: [text9M] }),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: false, isDesktop: true },
				timeZone: 'UTC',
			},
		});
		expect(desktopOverflowRes.ok).toBe(false);
		expect(desktopOverflowRes.diagnostics[0]?.code).toBe('TEMPLATE_RENDER_ERROR');
		expect(desktopOverflowRes.diagnostics[0]?.issue).toContain(
			'16.00 MiB (16,777,216 character)',
		);

		const files = new Map<string, string>([
			[
				'Rhizome/partials/row.md',
				'```rhizome\n{% if fail %}{{ @today..@yesterday }}{% else %}{{ val }}{% endif %}\n```',
			],
		]);
		const telemetrySource = [
			'{% query q %}#x{% endquery %}',
			'{% capture hidden %}{{ "ignored" }}{% endcapture %}',
			'{% for x in query.q %}{{ x }}{% endfor %}',
			"{% render 'row', 'ok' as val, false as fail %}",
			"{% render 'row', 'ok2' as val, false as fail %}",
		].join('\n');
		const parsed = await parseRhizomeTemplatePass1Async(
			telemetrySource,
			undefined,
			async (p) => files.get(p) ?? null,
		);
		const collector = new RenderTelemetryCollector();
		const okRes = await renderParsedRhizomeTemplate(
			telemetrySource,
			parsed,
			{ q: ['hello', 'world'] },
			undefined,
			undefined,
			{ telemetry: collector },
		);
		expect(okRes.ok).toBe(true);
		expect(collector.rootNodeChars.size).toBeGreaterThan(0);

		const fail2Source = [
			'{% query q %}#x{% endquery %}',
			"{% render 'row', 'ok' as val, false as fail %}",
			"{% render 'row', 'boom' as val, true as fail %}",
		].join('\n');
		const parsed2 = await parseRhizomeTemplatePass1Async(
			fail2Source,
			undefined,
			async (p) => files.get(p) ?? null,
		);
		const collector2 = new RenderTelemetryCollector();
		const errRes = await renderParsedRhizomeTemplate(
			fail2Source,
			parsed2,
			{ q: ['hello'] },
			undefined,
			undefined,
			{ telemetry: collector2 },
		);
		expect(errRes.ok).toBe(false);
		expect(collector2.failedRenderCallStack).not.toBeNull();
		expect(collector2.failedRenderCallStack).toHaveLength(1);
	});

	it('resolves InteractiveRenderBudget vs. LongFormRenderBudget across all trigger, reactivity, and platform combinations', () => {
		expect(INTERACTIVE_RENDER_BUDGET).toEqual({
			kind: 'interactive',
			tier: 'interactive',
			renderLimitMs: 5_000,
			memoryLimit: 32_000_000,
			maxOutputChars: 3_407_872,
		});
		expect(TEMPLATE_MEMORY_LIMIT).toBe(32_000_000);
		expect(LONG_FORM_MOBILE_RENDER_BUDGET).toEqual({
			kind: 'longForm',
			tier: 'mobile',
			renderLimitMs: 15_000,
			memoryLimit: 64_000_000,
			maxOutputChars: 8_388_608,
		});
		expect(LONG_FORM_DESKTOP_RENDER_BUDGET).toEqual({
			kind: 'longForm',
			tier: 'desktop',
			renderLimitMs: 30_000,
			memoryLimit: 128_000_000,
			maxOutputChars: 16_777_216,
		});

		// Default omitted context -> reactive + interactive
		expect(resolveIsReactive()).toBe(true);
		expect(resolveTemplateRenderBudget()).toBe(INTERACTIVE_RENDER_BUDGET);

		// Explicit dynamicCodeblock -> reactive + interactive
		expect(resolveIsReactive({ trigger: 'dynamicCodeblock' })).toBe(true);
		expect(resolveTemplateRenderBudget({ trigger: 'dynamicCodeblock' })).toBe(
			INTERACTIVE_RENDER_BUDGET,
		);

		// Reactive preview of a template in TemplateDirectory (`trigger: 'newNote', isReactive: true`) -> interactive
		expect(resolveIsReactive({ trigger: 'newNote', isReactive: true })).toBe(true);
		expect(resolveTemplateRenderBudget({ trigger: 'newNote', isReactive: true })).toBe(
			INTERACTIVE_RENDER_BUDGET,
		);

		// One-time newNote on desktop vs mobile (`isMobile` and `isMobileApp`)
		expect(resolveIsReactive({ trigger: 'newNote' })).toBe(false);
		expect(resolveTemplateRenderBudget({ trigger: 'newNote' })).toBe(
			LONG_FORM_DESKTOP_RENDER_BUDGET,
		);
		expect(
			resolveTemplateRenderBudget({
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: true, isDesktop: false },
			}),
		).toBe(LONG_FORM_MOBILE_RENDER_BUDGET);
		expect(
			resolveTemplateRenderBudget({
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: false, isMobileApp: true },
			}),
		).toBe(LONG_FORM_MOBILE_RENDER_BUDGET);

		// atCursor is non-reactive (`isReactive: false`) yet keeps InteractiveRenderBudget
		expect(resolveIsReactive({ trigger: 'atCursor' })).toBe(false);
		expect(resolveTemplateRenderBudget({ trigger: 'atCursor', isReactive: false })).toBe(
			INTERACTIVE_RENDER_BUDGET,
		);

		// Explicit renderBudget: 'interactive' override (e.g. CollectTemplateInputs / NewNoteFromUnresolvedLink)
		expect(
			resolveTemplateRenderBudget({
				trigger: 'newNote',
				isReactive: false,
				renderBudget: 'interactive',
			}),
		).toBe(INTERACTIVE_RENDER_BUDGET);
	});

	it('propagates unshadowable isReactive and renderBudget across root, assign shadowing, {% render %} partials, {% layout %} chains, and inline expressions', async () => {
		const rootPreview = buildRhizomeTemplateContext(
			{},
			{ trigger: 'newNote', isReactive: true },
		);
		expect(isReactiveTemplateContext(rootPreview)).toBe(true);
		expect(readActiveRenderBudget(rootPreview)).toBe(INTERACTIVE_RENDER_BUDGET);
		expect('@isReactive' in rootPreview).toBe(false);

		const files = new Map<string, string>([
			[
				'Rhizome/partials/probe.md',
				'```rhizome\n{% assign "shadowed-partial" as isReactive %}{{ "p" | probe_reactive }}\n```',
			],
			[
				'Rhizome/layouts/shell.md',
				'```rhizome\n{% assign "shadowed-layout" as isReactive %}{{ "l" | probe_reactive }}:{% block %}{% endblock %}\n```',
			],
		]);
		const source =
			"{% layout 'shell' %}{% assign true as isReactive %}{% capture isReactive %}cap{% endcapture %}{{ 'r' | probe_reactive }}:{% render 'probe' %}";

		for (const expectedReactive of [true, false]) {
			const parsed = parseRhizomeTemplatePass1(
				'placeholder',
				undefined,
				async (p) => files.get(p) ?? null,
			);
			parsed.liquid.registerFilter(
				'probe_reactive',
				function (this: { context: Parameters<typeof isReactiveTemplateContext>[0] }, v) {
					return `${String(v)}=${String(isReactiveTemplateContext(this.context))}/${readActiveRenderBudget(this.context).tier}`;
				},
			);
			const reparsed: typeof parsed = {
				...parsed,
				templates: parsed.liquid.parse(source),
			};
			const res = await renderParsedRhizomeTemplate(
				source,
				reparsed,
				{},
				{
					trigger: 'newNote',
					isReactive: expectedReactive,
					platform: { isMobile: true, isDesktop: false },
				},
			);
			expect(res.ok).toBe(true);
			const expectedTier = expectedReactive ? 'interactive' : 'mobile';
			expect(res.markdown).toBe(
				`l=${String(expectedReactive)}/${expectedTier}:r=${String(expectedReactive)}/${expectedTier}:p=${String(expectedReactive)}/${expectedTier}`,
			);
		}

		// Inline expressions default to isReactive: true and honor explicit runtimeContext.isReactive: false
		const customInlineLiquid = createInlineLiquidInstance();
		customInlineLiquid.registerFilter(
			'inline_probe_reactive',
			function (this: { context: Parameters<typeof isReactiveTemplateContext>[0] }, v) {
				return `${String(v)}:${String(isReactiveTemplateContext(this.context))}`;
			},
		);
		const defInline = evaluateInlineRhizomeExpression(
			'"ok" | inline_probe_reactive',
			null,
			undefined,
			customInlineLiquid,
		);
		expect(defInline).toEqual({ ok: true, markdown: 'ok:true' });

		const nonReactiveInline = evaluateInlineRhizomeExpression(
			'"ok" | inline_probe_reactive',
			null,
			{ trigger: 'atCursor', isReactive: false },
			customInlineLiquid,
		);
		expect(nonReactiveInline).toEqual({ ok: true, markdown: 'ok:false' });
	});

	it('lifts formatting filter / {% callout %} output caps and reports dynamic time & memory limits under LongFormRenderBudget', async () => {
		const chunk100k = 'k'.repeat(100_000);
		const rows4Mb = Array.from({ length: 40 }, () => ({ body: chunk100k }));

		for (const expr of [
			'{{ query.q | map: body | list }}',
			'{{ query.q | table }}',
			'{% callout "note", "Big" %}{% for r in query.q %}{{ r.body }}\n{% endfor %}{% endcallout %}',
		]) {
			const src = `{% query q %}#x{% endquery %}${expr}`;
			const reactiveRes = await renderRhizomeTemplate(src, {
				runQueries: async () => ({ q: rows4Mb }),
				runtimeContext: { trigger: 'newNote', isReactive: true },
			});
			expect(reactiveRes.ok).toBe(false);
			expect(reactiveRes.diagnostics[0]?.issue).toContain('3.25 MiB');

			const longFormRes = await renderRhizomeTemplate(src, {
				runQueries: async () => ({ q: rows4Mb }),
				runtimeContext: { trigger: 'newNote', isReactive: false },
			});
			expect(longFormRes.ok).toBe(true);
			expect(longFormRes.markdown.length).toBeGreaterThan(MAX_TEMPLATE_OUTPUT_CHARS);
		}

		// Dynamic time limit diagnostics: 15,000 ms on mobile vs 30,000 ms on desktop
		// Simulate 20,000 ms elapsed after render start: exceeds mobile (15,000 ms) but passes desktop (30,000 ms)
		const loopSrc = '{% query q %}#x{% endquery %}{% for x in query.q %}{{ x }}{% endfor %}';
		let nowCalls = 0;
		let simulatedElapsedMs = 20_000;
		vi.spyOn(performance, 'now').mockImplementation(() => {
			nowCalls += 1;
			return nowCalls === 1 ? 1_000 : 1_000 + simulatedElapsedMs;
		});
		const mobileTimeout = await renderRhizomeTemplate(loopSrc, {
			runQueries: async () => ({ q: ['a', 'b'] }),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: true, isDesktop: false },
			},
		});
		expect(mobileTimeout.ok).toBe(false);
		expect(mobileTimeout.diagnostics[0]?.issue).toContain('15,000 ms');

		nowCalls = 0;
		const desktopUnder30s = await renderRhizomeTemplate(loopSrc, {
			runQueries: async () => ({ q: ['a', 'b'] }),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: false, isDesktop: true },
			},
		});
		expect(desktopUnder30s.ok).toBe(true);
		expect(desktopUnder30s.markdown).toBe('ab');

		nowCalls = 0;
		simulatedElapsedMs = 35_000;
		const desktopTimeout = await renderRhizomeTemplate(loopSrc, {
			runQueries: async () => ({ q: ['a', 'b'] }),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: false, isDesktop: true },
			},
		});
		expect(desktopTimeout.ok).toBe(false);
		expect(desktopTimeout.diagnostics[0]?.issue).toContain('30,000 ms');
		vi.restoreAllMocks();

		// Dynamic memory allocation limit diagnostics: 32 MB vs 64 MB vs 128 MB
		// LiquidJS built-in `split` charges `ctx.memoryLimit` per allocated array element/string
		const memSrc =
			'{% assign "a,b" as s %}{% for i in (1..26) %}{% assign (s | append: "," | append: s) as s %}{% endfor %}{{ s | split: "," | size }}';
		const interactiveMem = await renderRhizomeTemplate(memSrc, {
			runQueries: async () => ({}),
			runtimeContext: { trigger: 'dynamicCodeblock', isReactive: true },
		});
		expect(interactiveMem.ok).toBe(false);
		expect(interactiveMem.diagnostics[0]?.issue).toContain('32 MB memory allocation limit');

		const mobileMem = await renderRhizomeTemplate(memSrc, {
			runQueries: async () => ({}),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: true, isDesktop: false },
			},
		});
		expect(mobileMem.ok).toBe(false);
		expect(mobileMem.diagnostics[0]?.issue).toContain('64 MB memory allocation limit');

		const desktopMem = await renderRhizomeTemplate(memSrc, {
			runQueries: async () => ({}),
			runtimeContext: {
				trigger: 'newNote',
				isReactive: false,
				platform: { isMobile: false, isDesktop: true },
			},
		});
		expect(desktopMem.ok).toBe(false);
		expect(desktopMem.diagnostics[0]?.issue).toContain('128 MB memory allocation limit');

		// Explain plan Output Size reflects 16 MB production cap for simulated newNote vs 3.3 MB for dynamicCodeblock
		const explainSrc = 'Hello world';
		const explainParsed = parseRhizomeTemplatePass1(explainSrc);
		const explainRender = await renderParsedRhizomeTemplate(explainSrc, explainParsed, {});
		const dynExplain = buildTemplateExplainPlanCallout({
			source: explainSrc,
			parsed: explainParsed,
			renderResult: explainRender,
			runtimeContext: { trigger: 'dynamicCodeblock', isReactive: true },
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(dynExplain.calloutMarkdown).toContain(
			'interactive render budget (`3.3 MB` / `3.25 MiB`)',
		);

		const newNoteDesktopExplain = buildTemplateExplainPlanCallout({
			source: explainSrc,
			parsed: explainParsed,
			renderResult: explainRender,
			runtimeContext: {
				trigger: 'newNote',
				isReactive: true,
				renderBudget: 'interactive',
				platform: { isMobile: false, isDesktop: true },
			},
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(newNoteDesktopExplain.calloutMarkdown).toContain(
			'desktop new-note render budget (`16 MB` / `16.00 MiB`)',
		);

		const newNoteMobileExplain = buildTemplateExplainPlanCallout({
			source: explainSrc,
			parsed: explainParsed,
			renderResult: explainRender,
			runtimeContext: {
				trigger: 'newNote',
				isReactive: true,
				platform: { isMobile: true, isDesktop: false },
			},
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(newNoteMobileExplain.calloutMarkdown).toContain(
			'mobile new-note render budget (`8 MB` / `8.00 MiB`)',
		);
	});
});
