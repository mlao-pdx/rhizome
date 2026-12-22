import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { ObsidianIconAdapter } from '../../src/adapters/obsidian-icon-adapter';
import {
	buildTemplateExplainPlanCallout,
	evaluateInlineRhizomeExpression,
	extractInlineRhizomeExpression,
	FALLBACK_CIRCLE_HELP_SVG,
	ICON_ALL_COLOR_TOKENS,
	ICON_THEME_COLOR_TOKENS,
	ICON_THEME_TEXT_TOKENS,
	normalizeIconColorToken,
	normalizeLucideIconName,
	parseRhizomeTemplatePass1,
	renderRhizomeTemplate,
	type IconPort,
	type TemplateRuntimeContext,
} from '../../src/core/templates';
import { setMockRegisteredIcons } from '../support/mock-obsidian-app';

function createTestIconPort(extra?: Readonly<Record<string, string>>): IconPort {
	const icons: Record<string, string> = {
		star: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="svg-icon lucide-star"><polygon points="12 2 15 9 22 9"/></svg>',
		heart: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="svg-icon lucide-heart"><path d="M19 14c1.49-1.46 3-3.21 3-5.5"/></svg>',
		'alert-triangle':
			'<svg xmlns="http://www.w3.org/2000/svg"\n  viewBox="0 0 24 24" data-note="a|b"><title>Alert Warning</title><path d="m21.73 18-8-14"/></svg>',
		'circle-help': FALLBACK_CIRCLE_HELP_SVG,
		...extra,
	};
	return {
		resolveIconSvg(name: string): string | null {
			return icons[name] ?? null;
		},
	};
}

function makeRuntimeCtx(isReactive: boolean, iconPort?: IconPort): TemplateRuntimeContext {
	return {
		sourcePath: 'Notes/Host.md',
		referenceTimeMs: 1_700_000_000_000,
		timeZone: 'UTC',
		isReactive,
		...(iconPort !== undefined ? { iconPort } : {}),
	};
}

function makeCallbacks(
	isReactive: boolean,
	iconPort?: IconPort,
	budget?: { readonly maxRenderOps: number; readonly maxOutputChars: number },
) {
	return {
		runQueries: async () => ({}),
		runtimeContext: makeRuntimeCtx(isReactive, iconPort),
		...(budget !== undefined ? { budget } : {}),
	};
}

describe('| icon filter & ObsidianIconAdapter', () => {
	beforeEach(() => {
		setMockRegisteredIcons(null);
	});

	it('normalizes Lucide icon names and resolves all 15 color tokens plus dimmed alias', () => {
		expect(normalizeLucideIconName('  lucide-Alert-Triangle  ')).toBe('alert-triangle');
		expect(normalizeLucideIconName('lucide-lucide-star')).toBe('lucide-star');
		expect(normalizeLucideIconName('lucide-')).toBe('lucide-');
		expect(normalizeLucideIconName('   ')).toBe('');

		expect(ICON_THEME_TEXT_TOKENS).toHaveLength(7);
		expect(ICON_THEME_COLOR_TOKENS).toHaveLength(8);
		expect(ICON_ALL_COLOR_TOKENS).toHaveLength(15);
		for (const token of ICON_ALL_COLOR_TOKENS) {
			expect(normalizeIconColorToken(`  ${token.toUpperCase()}  `)).toBe(token);
		}
		expect(normalizeIconColorToken('DIMMED')).toBe('muted');
		expect(normalizeIconColorToken('#ff0000')).toBeNull();
		expect(normalizeIconColorToken('rgb(255, 0, 0)')).toBeNull();
		expect(normalizeIconColorToken('')).toBeNull();
	});

	it('emits single-line pipe-free reactive HTML with size and color modifiers', async () => {
		const port = createTestIconPort();

		// Default size 1 & omitted color -> no style attribute, no color modifier class
		const base = await renderRhizomeTemplate(
			'{{ "lucide-Star" | icon }}',
			makeCallbacks(true, port),
		);
		expect(base.ok).toBe(true);
		expect(base.diagnostics).toEqual([]);
		expect(base.markdown).toBe(
			'<span class="rhizome-icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="svg-icon lucide-star"><polygon points="12 2 15 9 22 9"/></svg></span>',
		);

		// Size 1.00001 rounds to 1 -> omits style attribute
		const nearOne = await renderRhizomeTemplate(
			'{{ "star" | icon: size: 1.00001 }}',
			makeCallbacks(true, port),
		);
		expect(nearOne.ok).toBe(true);
		expect(nearOne.markdown).not.toContain('style=');

		// Size 1.5 + color "dimmed" -> .rhizome-icon-muted + calc(0.5cap - 0.75em) + sanitizes multiline/pipe SVG
		const styled = await renderRhizomeTemplate(
			'{{ "Alert-Triangle" | icon: size: 1.5, color: "dimmed" }}',
			makeCallbacks(true, port),
		);
		expect(styled.ok).toBe(true);
		expect(styled.markdown).not.toMatch(/[\r\n|]/);
		expect(styled.markdown).toContain(
			'<span class="rhizome-icon rhizome-icon-muted" aria-hidden="true" style="width: 1.5em; height: 1.5em; vertical-align: calc(0.5cap - 0.75em);">',
		);

		// Reactive | table cell stays single-line without corrupting GFM pipes
		const tableRes = await renderRhizomeTemplate(
			'{% query items %}#note{% endquery %}{{ query.items | pick: (.badge | icon: color: "warning") as Badge, .file.basename as Name | table }}',
			{
				runQueries: async () => ({
					items: [
						{ file: { basename: 'Alpha' }, properties: { badge: 'star' } },
						{ file: { basename: 'Beta' }, properties: { badge: 'alert-triangle' } },
					],
				}),
				runtimeContext: makeRuntimeCtx(true, port),
			},
		);
		expect(tableRes.ok).toBe(true);
		const tableLines = tableRes.markdown.trim().split('\n');
		expect(tableLines).toHaveLength(4);
		expect(tableLines[2]).toContain('rhizome-icon-warning');
	});

	it('emits minimal canonical this-free inline code spans in one-time mode and escapes pipes in | table', async () => {
		const port = createTestIconPort();

		const plain = await renderRhizomeTemplate(
			'{{ "lucide-Star" | icon }}',
			makeCallbacks(false, port),
		);
		expect(plain.ok).toBe(true);
		expect(plain.markdown).toBe('`◊ "star" | icon`');

		const sizedColored = await renderRhizomeTemplate(
			'{{ "star" | icon: size: 1.5000, color: "dimmed" }}',
			makeCallbacks(false, port),
		);
		expect(sizedColored.ok).toBe(true);
		expect(sizedColored.markdown).toBe('`◊ "star" | icon: size: 1.5, color: "muted"`');

		// Backtick inside dynamic string upgrades delimiter to `` ◊ ... ``
		const withTick = evaluateInlineRhizomeExpression(
			'this.properties.rawName | icon',
			{
				file: { path: 'a.md', name: 'a.md', basename: 'a', ext: 'md', folder: '' },
				properties: { rawName: 'tick`name' },
			},
			makeRuntimeCtx(false, port),
		);
		expect(withTick.ok).toBe(true);
		if (withTick.ok) {
			expect(withTick.markdown).toBe('`` ◊ "tick`name" | icon ``');
			const extracted = extractInlineRhizomeExpression(' ◊ "tick`name" | icon ');
			expect(extracted?.expr).toBe('"tick`name" | icon');
		}

		// One-time | table escapes pipe inside inline code span as \|
		const oneTimeTable = await renderRhizomeTemplate(
			'{% query items %}#note{% endquery %}{{ query.items | pick: (.badge | icon) as Status | table }}',
			{
				runQueries: async () => ({ items: [{ properties: { badge: 'star' } }] }),
				runtimeContext: makeRuntimeCtx(false, port),
			},
		);
		expect(oneTimeTable.ok).toBe(true);
		expect(oneTimeTable.markdown).toContain('`◊ "star" \\| icon`');
	});

	it('handles vacuous inputs silently, maps over arrays, and enforces output character budgets', async () => {
		const port = createTestIconPort();
		const vacuous = await renderRhizomeTemplate(
			'{% assign null as emptyVal %}{% assign "" as emptyStr %}[{{ emptyVal | icon }}][{{ emptyStr | icon }}][{{ "   " | icon }}][{{ "star" | icon: size: emptyVal, color: emptyStr }}]',
			makeCallbacks(true, port),
		);
		expect(vacuous.ok).toBe(true);
		expect(vacuous.diagnostics).toEqual([]);
		expect(vacuous.markdown).toMatch(/^\[\]\[\]\[\]\[<span class="rhizome-icon"/);

		const arr = await renderRhizomeTemplate(
			'{{ ["star", "", "heart"] | icon: color: "accent" | join: "|" }}',
			makeCallbacks(true, port),
		);
		expect(arr.ok).toBe(true);
		const parts = arr.markdown.split('|');
		expect(parts).toHaveLength(3);
		expect(parts[0]).toContain('lucide-star');
		expect(parts[1]).toBe('');
		expect(parts[2]).toContain('lucide-heart');

		// Output character budget enforcement (> 3.25 MiB InteractiveRenderBudget)
		const bigIcons = new Array<string>(25_000).fill('star');
		const overBudget = evaluateInlineRhizomeExpression(
			'this.properties.big | icon | join: ""',
			{
				file: { path: 'a.md', name: 'a.md', basename: 'a', ext: 'md', folder: '' },
				properties: { big: bigIcons },
			},
			makeRuntimeCtx(true, port),
		);
		expect(overBudget.ok).toBe(false);
		if (!overBudget.ok) {
			expect(overBudget.diagnostic.code).toBe('TEMPLATE_RENDER_ERROR');
			expect(overBudget.diagnostic.issue).toContain('exceeded the 3.25 MiB');
		}
	});

	it('strips reactive .rhizome-icon spans cleanly in | words, | sentences, and | graphemes', async () => {
		const port = createTestIconPort();
		const wordsOnly = await renderRhizomeTemplate(
			'{{ ("alert-triangle" | icon) | words | size }}',
			makeCallbacks(true, port),
		);
		expect(wordsOnly.ok).toBe(true);
		expect(wordsOnly.markdown).toBe('0');

		const adjacent = await renderRhizomeTemplate(
			'{% assign ("alert-triangle" | icon) as badge %}{{ ("Alpha" | append: badge | append: "Beta") | words | join: "," }}',
			makeCallbacks(true, port),
		);
		expect(adjacent.ok).toBe(true);
		expect(adjacent.markdown).toBe('Alpha,Beta');
	});

	it('enforces Pass-1 static argument validation with actionable hints', () => {
		const invalidTemplates: Array<{ readonly src: string; readonly hintSubstr?: string }> = [
			{ src: '{{ "star" | icon: "extra" }}' },
			{ src: '{{ "star" | icon: rotate: 90 }}' },
			{ src: '{{ "star" | icon: size: 1, size: 2 }}' },
			{ src: '{{ "star" | icon as Status }}', hintSubstr: '("star" | icon) as Status' },
			{ src: '{{ "star" | icon asc }}', hintSubstr: '("star" | icon) as Status' },
			{ src: '{{ "star" | icon desc }}', hintSubstr: '("star" | icon) as Status' },
			{
				src: '{{ "star" | icon: size: 1.5 as Status }}',
				hintSubstr: '("star" | icon) as Status',
			},
			{ src: '{{ "star" | icon: "star" asc }}', hintSubstr: '("star" | icon) as Status' },
			{ src: '{{ "star" | icon: size: 0 }}', hintSubstr: 'greater than 0 and at most 10' },
			{ src: '{{ "star" | icon: size: -2 }}', hintSubstr: 'greater than 0 and at most 10' },
			{ src: '{{ "star" | icon: size: 10.5 }}', hintSubstr: 'greater than 0 and at most 10' },
			{ src: '{{ "star" | icon: size: (-1) }}', hintSubstr: 'greater than 0 and at most 10' },
			{
				src: '{{ "star" | icon: size: "1.5" }}',
				hintSubstr: 'greater than 0 and at most 10',
			},
			{ src: '{{ "star" | icon: size: true }}', hintSubstr: 'greater than 0 and at most 10' },
			{ src: '{{ "star" | icon: size: null }}', hintSubstr: 'greater than 0 and at most 10' },
			{ src: '{{ "star" | icon: size: 1..5 }}', hintSubstr: 'greater than 0 and at most 10' },
			{ src: '{{ "star" | icon: size: [1] }}', hintSubstr: 'greater than 0 and at most 10' },
			{ src: '{{ "star" | icon: size: 7d }}', hintSubstr: 'greater than 0 and at most 10' },
			{ src: '{{ "star" | icon: color: "#ff0000" }}', hintSubstr: 'Theme text token' },
			{ src: '{{ "star" | icon: color: "rgb(1,2,3)" }}', hintSubstr: 'Theme color token' },
			{ src: '{{ "star" | icon: color: "" }}', hintSubstr: 'Theme text token' },
			{ src: '{{ "star" | icon: color: 42 }}', hintSubstr: 'Theme color token' },
			{ src: '{{ "star" | icon: color: false }}', hintSubstr: 'Theme text token' },
			{ src: '{{ "star" | icon: color: null }}', hintSubstr: 'Theme color token' },
		];

		for (const c of invalidTemplates) {
			const parsed = parseRhizomeTemplatePass1(c.src);
			const errors = parsed.env.diagnostics.filter((d) => d.severity === 'error');
			expect(errors.length, `Expected Pass-1 error for: ${c.src}`).toBeGreaterThan(0);
			expect(errors[0]?.code).toBe('TEMPLATE_SYNTAX_ERROR');
			if (c.hintSubstr) {
				expect(errors[0]?.hint ?? '').toContain(c.hintSubstr);
			}
		}
	});

	it('records deduplicated non-blocking Pass-2 ICON_FALLBACK_WARNING diagnostics and surfaces them in explain plans', async () => {
		const port = createTestIconPort();
		const src = [
			'{% assign "missing-glyph" as badIcon %}',
			'{% assign (-3) as badSize %}',
			'{% assign "#123456" as badColor %}',
			'{% for i in (1..4) %}{{ badIcon | icon: size: badSize, color: badColor }}{% endfor %}',
		].join('\n');

		const parsed = parseRhizomeTemplatePass1(src);
		expect(parsed.env.diagnostics).toEqual([]);

		const res = await renderRhizomeTemplate(src, makeCallbacks(true, port));
		expect(res.ok).toBe(true);
		expect(res.markdown).toContain('lucide-circle-help');
		expect(res.markdown).not.toContain('style=');
		expect(res.markdown).not.toContain('rhizome-icon-#');

		// 3 distinct warnings (size, color, unknown icon), deduplicated across all 4 loop iterations!
		expect(res.diagnostics).toHaveLength(3);
		expect(res.diagnostics.every((d) => d.code === 'ICON_FALLBACK_WARNING')).toBe(true);
		expect(res.diagnostics.every((d) => d.severity === 'warning')).toBe(true);
		expect(res.diagnostics[0]?.span?.startLine).toBe(4);

		// Explain plan surfaces both filter step description and Pass-2 ICON_FALLBACK_WARNING
		const callout = buildTemplateExplainPlanCallout({
			source: src,
			parsed,
			renderResult: res,
			metricsByName: new Map(),
			waveByQueryName: new Map(),
			lazyQueryNames: new Set(),
		});
		expect(callout.hasWarnings).toBe(true);
		expect(callout.calloutMarkdown).toContain('Renders a theme-aware Lucide icon');
		expect(callout.calloutMarkdown).toContain('ICON_FALLBACK_WARNING');

		// Inline expression exposes runtime diagnostics when fallback fires
		const inlineFallback = evaluateInlineRhizomeExpression(
			'"not-a-lucide-icon" | icon',
			null,
			makeRuntimeCtx(true, port),
		);
		expect(inlineFallback.ok).toBe(true);
		if (inlineFallback.ok) {
			expect(inlineFallback.markdown).toContain('lucide-circle-help');
			expect(inlineFallback.diagnostics).toHaveLength(1);
			expect(inlineFallback.diagnostics?.[0]?.code).toBe('ICON_FALLBACK_WARNING');
		}

		// Non-string dynamic <NameExpr>: circle-help in reactive mode, "" in one-time mode
		const nonStrReactive = await renderRhizomeTemplate(
			'{% assign 42 as n %}{{ n | icon }}',
			makeCallbacks(true, port),
		);
		expect(nonStrReactive.ok).toBe(true);
		expect(nonStrReactive.markdown).toContain('lucide-circle-help');
		expect(nonStrReactive.diagnostics[0]?.code).toBe('ICON_FALLBACK_WARNING');

		const nonStrOneTime = await renderRhizomeTemplate(
			'{% assign 42 as n %}{{ n | icon }}',
			makeCallbacks(false, port),
		);
		expect(nonStrOneTime.ok).toBe(true);
		expect(nonStrOneTime.markdown).toBe('');
		expect(nonStrOneTime.diagnostics[0]?.code).toBe('ICON_FALLBACK_WARNING');
	});

	it('memoizes non-null SVGs in ObsidianIconAdapter with 512-entry LRU cap without caching null', () => {
		const map = new Map<string, string>();
		setMockRegisteredIcons(map);
		const adapter = new ObsidianIconAdapter();

		// Not yet registered -> null (and NOT cached!)
		expect(adapter.resolveIconSvg('star')).toBeNull();

		// Register icon dynamically -> immediately resolves without needing cache clear
		map.set('lucide-star', '<svg viewBox="0 0 24 24">\n  <path d="M1 1"/>\n</svg>');
		const resolved = adapter.resolveIconSvg('  lucide-STAR ');
		expect(resolved).toBe('<svg viewBox="0 0 24 24"> <path d="M1 1"/> </svg>');

		// Remove underlying map entry to prove cached hit is served from LRU
		map.delete('lucide-star');
		expect(adapter.resolveIconSvg('star')).toBe(resolved);

		// Populate 513 icons to verify oldest entry ('star' if untouched, or icon-0) is evicted at 512 cap
		for (let i = 0; i < 520; i++) {
			map.set(`lucide-icon-${i}`, `<svg data-i="${i}"/>`);
			expect(adapter.resolveIconSvg(`icon-${i}`)).toBe(`<svg data-i="${i}"/>`);
		}
		expect(adapter.resolveIconSvg('star')).toBeNull();
		adapter.clear();
		map.clear();
		expect(adapter.resolveIconSvg('icon-519')).toBeNull();
	});
});
