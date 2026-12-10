import type {
	App,
	Editor,
	EditorPosition,
	EditorSuggestContext,
	EditorSuggestTriggerInfo,
	TFile,
} from 'obsidian';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { RhizomeIconSuggest } from '../../src/adapters/rhizome-icon-suggest';
import { ICON_THEME_COLOR_TOKENS, ICON_THEME_TEXT_TOKENS } from '../../src/core/templates';
import { createMockElement } from '../support/mock-dom';
import { createMockApp, setMockRegisteredIcons } from '../support/mock-obsidian-app';

const MOCK_FILE = { path: 'Notes/Test.md' } as TFile;

function bindSuggestContext(
	suggest: RhizomeIconSuggest,
	editor: Editor,
	trig: EditorSuggestTriggerInfo,
): EditorSuggestContext {
	const ctx: EditorSuggestContext = { editor, file: MOCK_FILE, ...trig };
	suggest.context = ctx;
	return ctx;
}

function createMockEditor(initialText: string) {
	let lines = initialText.split('\n');
	let cursor: EditorPosition = { line: 0, ch: lines[0]?.length ?? 0 };

	const posToOffset = (pos: EditorPosition): number => {
		let off = 0;
		for (let i = 0; i < pos.line; i++) {
			off += (lines[i]?.length ?? 0) + 1;
		}
		return off + pos.ch;
	};

	const editor = {
		getValue: () => lines.join('\n'),
		lineCount: () => lines.length,
		getLine: (n: number) => lines[n] ?? '',
		getCursor: () => cursor,
		setCursor: (pos: EditorPosition) => {
			cursor = { ...pos };
		},
		replaceRange: (replacement: string, from: EditorPosition, to?: EditorPosition) => {
			const full = lines.join('\n');
			const a = posToOffset(from);
			const b = posToOffset(to ?? from);
			lines = (full.slice(0, a) + replacement + full.slice(b)).split('\n');
		},
	};

	return {
		editor: editor as unknown as Editor,
		getText: () => lines.join('\n'),
		getCursor: () => cursor,
	};
}

describe('RhizomeIconSuggest', () => {
	beforeEach(() => {
		setMockRegisteredIcons(null);
	});

	it('triggers Context 1 (`ic / `ico / `icon[ <query>]) in prose and GFM tables, consuming auto-paired backticks and suppressing non-prose regions', () => {
		const app = createMockApp() as App;
		const suggest = new RhizomeIconSuggest(app);

		// Prose with auto-paired backtick: `icon al|` -> `◊ "alert-triangle" | icon`|
		const prose = createMockEditor('Status: `icon al` ok');
		const trig1 = suggest.onTrigger({ line: 0, ch: 16 }, prose.editor, null);
		expect(trig1).toEqual({
			start: { line: 0, ch: 8 },
			end: { line: 0, ch: 16 },
			query: 'al',
		});
		const items1 = suggest.getSuggestions(bindSuggestContext(suggest, prose.editor, trig1!));
		expect(items1[0]).toMatchObject({ kind: 'lucide', name: 'alert-triangle' });
		suggest.selectSuggestion(items1[0]!, {} as KeyboardEvent);
		expect(prose.getText()).toBe('Status: `◊ "alert-triangle" | icon` ok');
		expect(prose.getCursor()).toEqual({ line: 0, ch: 35 });

		// GFM table cell escapes pipe as \|
		const tableDoc = '| Badge | Note |\n| :--- | :--- |\n| `ic` | A |';
		const tableEd = createMockEditor(tableDoc);
		const trigTable = suggest.onTrigger({ line: 2, ch: 5 }, tableEd.editor, null);
		expect(trigTable).not.toBeNull();
		const tableItems = suggest.getSuggestions(
			bindSuggestContext(suggest, tableEd.editor, trigTable!),
		);
		const starItem = tableItems.find((i) => i.kind === 'lucide' && i.name === 'star')!;
		suggest.selectSuggestion(starItem, {} as KeyboardEvent);
		expect(tableEd.getText().split('\n')[2]).toBe('| `◊ "star" \\| icon` | A |');

		// Suppressed contexts: `iconic, frontmatter, non-rhizome fence, math, comments, escaped \`ic, inside open span
		const blocked: Array<{ doc: string; line: number; ch: number }> = [
			{ doc: 'Word `iconic`', line: 0, ch: 12 },
			{ doc: '---\nk: `icon\n---\nBody', line: 1, ch: 8 },
			{ doc: '```ts\n`icon\n```', line: 1, ch: 5 },
			{ doc: 'Math $x + `ic$ end', line: 0, ch: 13 },
			{ doc: '%% hidden `icon %%', line: 0, ch: 15 },
			{ doc: '<!-- hidden `icon -->', line: 0, ch: 17 },
			{ doc: 'Escaped \\`icon', line: 0, ch: 14 },
			{ doc: 'Existing `code `icon', line: 0, ch: 20 },
		];
		for (const c of blocked) {
			const ed = createMockEditor(c.doc);
			expect(
				suggest.onTrigger({ line: c.line, ch: c.ch }, ed.editor, null),
				`Expected null for: ${c.doc}`,
			).toBeNull();
		}
	});

	it('triggers Context 2 (expression-start icon) in inline `◊ ...` and fenced rhizome blocks while suppressing .icon, | icon, query, raw, and comments', () => {
		const app = createMockApp() as App;
		const suggest = new RhizomeIconSuggest(app);

		// Inline `◊ icon bo`
		const inlineEd = createMockEditor('Read `◊ icon bo` now');
		const trigInline = suggest.onTrigger({ line: 0, ch: 15 }, inlineEd.editor, null);
		expect(trigInline).toMatchObject({ query: 'bo' });
		const bookItem = suggest.getSuggestions(
			bindSuggestContext(suggest, inlineEd.editor, trigInline!),
		)[0]!;
		expect(bookItem).toMatchObject({ kind: 'lucide', name: 'book-open' });
		suggest.selectSuggestion(bookItem, {} as KeyboardEvent);
		expect(inlineEd.getText()).toBe('Read `◊ "book-open" | icon` now');

		// GFM table inline `◊ icon st` -> inserts \| icon
		const tblInline = createMockEditor('| Col |\n| --- |\n| `◊ icon st` |');
		const trigTbl = suggest.onTrigger({ line: 2, ch: 12 }, tblInline.editor, null);
		expect(trigTbl).not.toBeNull();
		const tblCtx = bindSuggestContext(suggest, tblInline.editor, trigTbl!);
		suggest.selectSuggestion(suggest.getSuggestions(tblCtx)[0]!, {} as KeyboardEvent);
		expect(tblInline.getText().split('\n')[2]).toBe('| `◊ "star" \\| icon` |');

		// Fenced rhizome `{{ icon fl }}` and `{% rhizome %}\necho icon fl\n{% endrhizome %}`
		const fenced = createMockEditor('```rhizome\n{{ icon fl }}\n```');
		const trigFenced = suggest.onTrigger({ line: 1, ch: 10 }, fenced.editor, null);
		expect(trigFenced).toMatchObject({ query: 'fl' });
		const fencedCtx = bindSuggestContext(suggest, fenced.editor, trigFenced!);
		suggest.selectSuggestion(suggest.getSuggestions(fencedCtx)[0]!, {} as KeyboardEvent);
		expect(fenced.getText()).toBe('```rhizome\n{{ "flame" | icon }}\n```');

		const scriptEd = createMockEditor(
			'```rhizome\n{% rhizome %}\n  echo icon sp\n{% endrhizome %}\n```',
		);
		const trigScript = suggest.onTrigger({ line: 2, ch: 14 }, scriptEd.editor, null);
		expect(trigScript).toMatchObject({ query: 'sp' });

		// Suppressed inside rhizome block: .icon, properties.icon, "star" | icon, {% query %}, {% raw %}, {% # ... %}, # script comment
		const suppressed: Array<{ doc: string; line: number; ch: number }> = [
			{ doc: '`◊ this.icon`', line: 0, ch: 12 },
			{ doc: '`◊ properties.icon`', line: 0, ch: 18 },
			{ doc: '`◊ "star" | icon`', line: 0, ch: 16 },
			{ doc: '```rhizome\n{{ .icon }}\n```', line: 1, ch: 8 },
			{ doc: '```rhizome\n{% query q %}\nicon\n{% endquery %}\n```', line: 2, ch: 4 },
			{ doc: '```rhizome\n{% raw %}{{ icon }}{% endraw %}\n```', line: 1, ch: 16 },
			{ doc: '```rhizome\n{% # icon %}\n```', line: 1, ch: 9 },
			{
				doc: '```rhizome\n{% rhizome %}\n# echo icon\n{% endrhizome %}\n```',
				line: 2,
				ch: 11,
			},
			{ doc: '```rhizome\n{{ "just icon text" }}\n```', line: 1, ch: 13 },
		];
		for (const s of suppressed) {
			const ed = createMockEditor(s.doc);
			expect(
				suggest.onTrigger({ line: s.line, ch: s.ch }, ed.editor, null),
				`Expected null for: ${s.doc}`,
			).toBeNull();
		}
	});

	it('triggers Context 3 ("<cursor>" | icon) in fenced and table inline spans and positions cursor after closing quote', () => {
		const app = createMockApp() as App;
		const suggest = new RhizomeIconSuggest(app);

		const ed = createMockEditor('```rhizome\n{{ "lucide-he" | icon: color: "red" }}\n```');
		const trig = suggest.onTrigger({ line: 1, ch: 13 }, ed.editor, null);
		expect(trig).toMatchObject({ query: 'he' });
		const heart = suggest.getSuggestions(bindSuggestContext(suggest, ed.editor, trig!))[0]!;
		expect(heart).toMatchObject({ kind: 'lucide', name: 'heart' });
		suggest.selectSuggestion(heart, {} as KeyboardEvent);
		expect(ed.getText()).toBe('```rhizome\n{{ "heart" | icon: color: "red" }}\n```');
		expect(ed.getCursor()).toEqual({ line: 1, ch: 10 });

		// Table inline span with \| icon
		const tbl = createMockEditor('| H |\n| - |\n| `◊ "ch" \\| icon` |');
		const trigTbl = suggest.onTrigger({ line: 2, ch: 8 }, tbl.editor, null);
		expect(trigTbl).toMatchObject({ query: 'ch' });
	});

	it('triggers Context 4 (color:), orders 7 Theme text before 8 Theme color tokens, resolves dimmed -> muted alias, and renders .mod-complex swatches', () => {
		const app = createMockApp() as App;
		const suggest = new RhizomeIconSuggest(app);

		// Empty color query -> 7 Theme text tokens followed by 8 Theme color tokens (15 total)
		const emptyColorEd = createMockEditor('`◊ "star" | icon: size: 1.5, color: `');
		const trigEmpty = suggest.onTrigger({ line: 0, ch: 36 }, emptyColorEd.editor, null);
		expect(trigEmpty).not.toBeNull();
		const allColors = suggest.getSuggestions(
			bindSuggestContext(suggest, emptyColorEd.editor, trigEmpty!),
		);
		expect(allColors).toHaveLength(15);
		expect(allColors.slice(0, 7).map((i) => (i.kind === 'color' ? i.token : ''))).toEqual([
			...ICON_THEME_TEXT_TOKENS,
		]);
		expect(allColors.slice(7).map((i) => (i.kind === 'color' ? i.token : ''))).toEqual([
			...ICON_THEME_COLOR_TOKENS,
		]);
		expect(allColors[0]).toMatchObject({ kind: 'color', token: 'normal', tier: 'Theme text' });
		expect(allColors[7]).toMatchObject({ kind: 'color', token: 'red', tier: 'Theme color' });

		// Fuzzy "dim" -> matches "muted" via alias "dimmed", renders swatch + "(alias: dimmed)", inserts "muted"
		const dimEd = createMockEditor('`◊ "star" | icon: color: "dim"`');
		const trigDim = suggest.onTrigger({ line: 0, ch: 29 }, dimEd.editor, null);
		expect(trigDim).toMatchObject({ query: 'dim' });
		const dimItems = suggest.getSuggestions(
			bindSuggestContext(suggest, dimEd.editor, trigDim!),
		);
		const mutedViaAlias = dimItems.find((i) => i.kind === 'color' && i.token === 'muted')!;
		expect(mutedViaAlias).toMatchObject({
			kind: 'color',
			token: 'muted',
			tier: 'Theme text',
			matchedAlias: 'dimmed',
		});

		// Render DOM verification for both color swatch and lucide icon items
		const colorEl = createMockElement('div');
		suggest.renderSuggestion(mutedViaAlias, colorEl);
		expect(colorEl.classList.contains('mod-complex')).toBe(true);
		expect(
			colorEl.querySelector('.rhizome-icon-color-swatch.rhizome-icon-muted'),
		).not.toBeNull();
		expect(colorEl.querySelector('.suggestion-note')?.textContent).toBe(
			'Theme text (alias: dimmed)',
		);

		const lucideEl = createMockElement('div');
		suggest.renderSuggestion(
			{ kind: 'lucide', name: 'star', match: { score: 1, matches: [[0, 2]] } },
			lucideEl,
		);
		expect(lucideEl.classList.contains('mod-complex')).toBe(true);
		expect(lucideEl.querySelector('.suggestion-icon')?.getAttribute('data-icon')).toBe(
			'lucide-star',
		);
		expect(lucideEl.querySelector('.suggestion-highlight')?.textContent).toBe('st');

		// Selecting mutedViaAlias replaces entire `"dim"` with `"muted"`
		suggest.selectSuggestion(mutedViaAlias, {} as KeyboardEvent);
		expect(dimEd.getText()).toBe('`◊ "star" | icon: color: "muted"`');
	});

	it('caches sorted Lucide icon IDs lazily after layoutReady and caps results at limit = 50', () => {
		let calls = 0;
		const manyIds: string[] = ['non-lucide-custom'];
		for (let i = 60; i >= 1; i--) {
			manyIds.push(`lucide-icon-${String(i).padStart(3, '0')}`);
		}
		manyIds.push('lucide-icon-001'); // duplicate

		let readyCb: (() => void) | null = null;
		const delayedApp = {
			workspace: {
				layoutReady: false,
				onLayoutReady: (cb: () => void) => {
					readyCb = cb;
				},
			},
		} as unknown as App;

		const suggest = new RhizomeIconSuggest(delayedApp, () => {
			calls++;
			return manyIds;
		});
		expect(suggest.limit).toBe(50);

		const ed = createMockEditor('`icon');
		const trig = suggest.onTrigger({ line: 0, ch: 5 }, ed.editor, null)!;
		const ctx = bindSuggestContext(suggest, ed.editor, trig);

		// Before layoutReady -> returns [] without invoking getIconIds()
		expect(suggest.getSuggestions(ctx)).toEqual([]);
		expect(calls).toBe(0);

		// Fire layoutReady -> queries provider once, deduplicates, sorts ascending, caps at 50, and memoizes
		readyCb!();
		const first = suggest.getSuggestions(ctx);
		expect(calls).toBe(1);
		expect(first).toHaveLength(50);
		expect(first[0]).toMatchObject({ kind: 'lucide', name: 'icon-001' });
		expect(first[49]).toMatchObject({ kind: 'lucide', name: 'icon-050' });

		suggest.getSuggestions(ctx);
		expect(calls).toBe(1);
	});

	it('skips full-document line copies on ordinary quoted prose lines and bounds prose prefix scans', () => {
		const app = createMockApp() as App;
		const suggest = new RhizomeIconSuggest(app);

		let getLineCalls = 0;
		const lines = new Array<string>(5_000).fill('Plain body line.');
		lines[0] = 'It\'s a "quoted" sentence without any triggers.';
		lines[1] = 'Prefix: `icon st';

		const bigEditor = {
			lineCount: () => lines.length,
			getLine: (n: number) => {
				getLineCalls++;
				return lines[n] ?? '';
			},
		} as unknown as Editor;

		// Ordinary line with apostrophe + quotes -> O(1) single-line prefilter bailout
		expect(
			suggest.onTrigger({ line: 0, ch: lines[0]?.length ?? 0 }, bigEditor, null),
		).toBeNull();
		expect(getLineCalls).toBe(1);

		// Prose `icon trigger near top of 5,000-line note -> scans <= 200 prefix lines, never 5,000
		getLineCalls = 0;
		const hit = suggest.onTrigger({ line: 1, ch: lines[1]?.length ?? 0 }, bigEditor, null);
		expect(hit).toMatchObject({ query: 'st' });
		expect(getLineCalls).toBeLessThanOrEqual(405);
	});
});
