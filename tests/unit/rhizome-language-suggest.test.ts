import type { App, EditorSuggestContext } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));
import { runStatelessTabHop } from '../../src/adapters/codemirror/rhizome-prose-navigation-keys';
import { RhizomeIconSuggest } from '../../src/adapters/rhizome-icon-suggest';
import { RhizomeInlineSuggest } from '../../src/adapters/rhizome-inline-suggest';
import { RhizomeLanguageSuggest } from '../../src/adapters/rhizome-language-suggest';
import type { NormalizedDocument, PropertyOccurrence } from '../../src/core/search';
import {
	createFakeEditorWithCm6,
	createFakeHostElement,
	createFakeTFile,
} from '../helpers/obsidian-fakes';
import { App as MockApp } from '../support/mock-obsidian-app';

function createEditorAtCaret(markedDoc: string) {
	const caretIdx = markedDoc.indexOf('^');
	if (caretIdx === -1) throw new Error(`Missing '^' in: ${markedDoc}`);
	const doc = markedDoc.slice(0, caretIdx) + markedDoc.slice(caretIdx + 1);
	const fake = createFakeEditorWithCm6(doc);
	const lineObj = fake.cm.state.doc.lineAt(caretIdx);
	const cursor = { line: lineObj.number - 1, ch: caretIdx - lineObj.from };
	fake.editor.setCursor(cursor);
	return { fake, cursor };
}

describe('RhizomeLanguageSuggest adapter, priority order, and stateless Tab hops', () => {
	it('sets limit = 50, renders .mod-complex anatomy with icons/emoji swatches, and places cursor inside skeletons', () => {
		const app = new MockApp() as unknown as App;
		const suggest = new RhizomeLanguageSuggest(app, {
			getRhizomeFolder: () => '_rhizome',
		});
		expect(suggest.limit).toBe(50);

		// 1. Fence-info `from ""` places cursor inside quotes
		const { fake: fenceEd, cursor: fenceCur } = createEditorAtCaret('```rhizome ^');
		const file = createFakeTFile('Notes/Test.md');
		const trig = suggest.onTrigger(fenceCur, fenceEd.editor, file);
		expect(trig).not.toBeNull();
		const ctx: EditorSuggestContext = {
			editor: fenceEd.editor,
			file,
			start: trig!.start,
			end: trig!.end,
			query: trig!.query,
		};
		suggest.context = ctx;
		const items = suggest.getSuggestions(ctx);
		expect(items[0]?.candidate.label).toBe('from ""');

		const rowEl = createFakeHostElement('div');
		suggest.renderSuggestion(items[0]!, rowEl);
		expect(rowEl.classList.contains('mod-complex')).toBe(true);
		expect(rowEl.querySelector('.suggestion-icon')).not.toBeNull();
		expect(rowEl.querySelector('.suggestion-title')?.textContent).toBe('from ""');
		expect(
			rowEl.querySelector('.suggestion-aux')?.querySelector('.suggestion-note')?.textContent,
		).toBe('Fence arg');

		suggest.selectSuggestion(items[0]!, {} as KeyboardEvent);
		expect(fenceEd.getText()).toBe('```rhizome from ""');
		expect(fenceEd.editor.getCursor()).toEqual({ line: 0, ch: 17 });

		// 2. Emoji swatch rendering on `highlight: color:`
		const { fake: hlEd, cursor: hlCur } = createEditorAtCaret(
			'`◊ "Warning" | highlight: color: ^`',
		);
		const hlTrig = suggest.onTrigger(hlCur, hlEd.editor, file);
		expect(hlTrig).not.toBeNull();
		const hlItems = suggest.getSuggestions({
			editor: hlEd.editor,
			file,
			start: hlTrig!.start,
			end: hlTrig!.end,
			query: hlTrig!.query,
		});
		const colorEl = createFakeHostElement('div');
		suggest.renderSuggestion(hlItems[0]!, colorEl);
		expect(colorEl.querySelector('.suggestion-flair')?.textContent).toBe('🔴');

		// 3. `for` skeleton (`for ^ in `) + folder-gated `mock`
		const partialFile = createFakeTFile('_rhizome/partials/card.md');
		const { fake: pEd, cursor: pCur } = createEditorAtCaret('```rhizome\n{% ^ %}\n```');
		const pTrig = suggest.onTrigger(pCur, pEd.editor, partialFile);
		expect(pTrig).not.toBeNull();
		suggest.context = {
			editor: pEd.editor,
			file: partialFile,
			start: pTrig!.start,
			end: pTrig!.end,
			query: pTrig!.query,
		};
		const pItems = suggest.getSuggestions(suggest.context);
		expect(pItems.some((i) => i.candidate.label === 'mock')).toBe(true);
		expect(pItems.some((i) => i.candidate.label === 'query')).toBe(false);

		const forItem = pItems.find((i) => i.candidate.label === 'for')!;
		suggest.selectSuggestion(forItem, {} as KeyboardEvent);
		expect(pEd.getText()).toBe('```rhizome\n{% for  in  %}\n```');
		expect(pEd.editor.getCursor()).toEqual({ line: 1, ch: 7 });
	});

	it('respects priority order 1. RhizomeIconSuggest -> 2. RhizomeInlineSuggest -> 3. RhizomeLanguageSuggest', () => {
		const app = new MockApp() as unknown as App;
		const iconSuggest = new RhizomeIconSuggest(app);
		const inlineSuggest = new RhizomeInlineSuggest(app);
		const languageSuggest = new RhizomeLanguageSuggest(app);
		const ordered = [iconSuggest, inlineSuggest, languageSuggest];
		const file = createFakeTFile('Notes/Test.md');

		const firstMatchingProvider = (markedDoc: string) => {
			const { fake, cursor } = createEditorAtCaret(markedDoc);
			for (const provider of ordered) {
				if (provider.onTrigger(cursor, fake.editor, file) !== null) {
					return provider;
				}
			}
			return null;
		};

		// Icon name & color slots resolve to RhizomeIconSuggest (#1)
		expect(firstMatchingProvider('`◊ "lucide-sp^" | icon`')).toBe(iconSuggest);
		expect(firstMatchingProvider('`◊ "sparkles" | icon: color: r^`')).toBe(iconSuggest);

		// `` `lo `` inline opener trigger resolves to RhizomeInlineSuggest (#2)
		expect(firstMatchingProvider('Hello `lo^')).toBe(inlineSuggest);

		// General Rhizome language slots resolve to RhizomeLanguageSuggest (#3)
		expect(firstMatchingProvider('`◊ this.file.^`')).toBe(languageSuggest);
		expect(firstMatchingProvider('```r^')).toBe(languageSuggest);

		// Exact ` ```rhizome ` returns null across all three so Enter opens a newline cleanly
		expect(firstMatchingProvider('```rhizome^')).toBeNull();
	});

	it('memoizes uncertain property detection from NormalizedDocumentCache by mutationRevision', () => {
		const app = new MockApp() as unknown as App;
		let revision = 1;
		const occ = {
			key: 'finish',
			rawKey: 'finish',
			typedValues: [{ kind: 'uncertain' }],
		} as unknown as PropertyOccurrence;
		const doc = { propertyOccurrences: [occ] } as unknown as NormalizedDocument;
		const suggest = new RhizomeLanguageSuggest(app, {
			documentCache: {
				get mutationRevision() {
					return revision;
				},
				*entries() {
					yield ['Notes/Plan.md', doc] as const;
				},
			},
		});

		const file = createFakeTFile('Notes/Plan.md');
		const { fake, cursor } = createEditorAtCaret(
			'```rhizome\n{% query q %}\n(.finish <= 2027-03-15) ^\n{% endquery %}\n```',
		);
		const trig = suggest.onTrigger(cursor, fake.editor, file);
		expect(trig).not.toBeNull();
		const items = suggest.getSuggestions({
			editor: fake.editor,
			file,
			start: trig!.start,
			end: trig!.end,
			query: trig!.query,
		});
		expect(items.map((i) => i.candidate.label)).toEqual(['>= 90%', '>= 80%', '>= 50%']);
		revision++;
		const occ2 = {
			key: 'deadline',
			rawKey: 'deadline',
			typedValues: [{ kind: 'uncertain' }],
		} as unknown as PropertyOccurrence;
		(doc as unknown as { propertyOccurrences: PropertyOccurrence[] }).propertyOccurrences = [
			occ2,
		];
		const { fake: fake2, cursor: cursor2 } = createEditorAtCaret(
			'```rhizome\n{% query q %}\n(.deadline <= 2027-03-15) ^\n{% endquery %}\n```',
		);
		const trig2 = suggest.onTrigger(cursor2, fake2.editor, file);
		expect(trig2).not.toBeNull();
	});

	it('handles {%- ... -%} / {{- ... -}} trimmed delimiters and refreshes stale context.end in getSuggestions', () => {
		const app = new MockApp() as unknown as App;
		const suggest = new RhizomeLanguageSuggest(app);
		const file = createFakeTFile('Notes/Trimmed.md');

		// 1. Whitespace-trimmed tag delimiter `{%- ^ -%}`
		const { fake: trimTagEd, cursor: trimTagCur } = createEditorAtCaret(
			'```rhizome\n{%- ^ -%}\n```',
		);
		const trimTrig = suggest.onTrigger(trimTagCur, trimTagEd.editor, file);
		expect(trimTrig).not.toBeNull();
		const trimItems = suggest.getSuggestions({
			editor: trimTagEd.editor,
			file,
			start: trimTrig!.start,
			end: trimTrig!.end,
			query: trimTrig!.query,
		});
		expect(trimItems.some((i) => i.candidate.label === 'assign')).toBe(true);

		// 2. Whitespace-trimmed output delimiter `{{- this.file.^ -}}`
		const { fake: trimOutEd, cursor: trimOutCur } = createEditorAtCaret(
			'```rhizome\n{{- this.file.^ -}}\n```',
		);
		const outTrig = suggest.onTrigger(trimOutCur, trimOutEd.editor, file);
		expect(outTrig).not.toBeNull();
		const outItems = suggest.getSuggestions({
			editor: trimOutEd.editor,
			file,
			start: outTrig!.start,
			end: outTrig!.end,
			query: outTrig!.query,
		});
		expect(outItems.some((i) => i.candidate.label === 'nnOrder')).toBe(true);

		// 3. Stale `onTrigger` snapshot refreshes when `context.end` advances before `getSuggestions`
		const { fake: liveEd, cursor: initCur } = createEditorAtCaret('```rhizome\n{% f^ %}\n```');
		const initTrig = suggest.onTrigger(initCur, liveEd.editor, file);
		expect(initTrig).not.toBeNull();
		// User types 'o' while popup stays open without a fresh onTrigger call
		liveEd.editor.replaceRange('o', initCur, initCur);
		const updatedEnd = { line: initCur.line, ch: initCur.ch + 1 };
		const liveCtx: EditorSuggestContext = {
			editor: liveEd.editor,
			file,
			start: initTrig!.start,
			end: updatedEnd,
			query: 'fo',
		};
		suggest.context = liveCtx;
		const refreshedItems = suggest.getSuggestions(liveCtx);
		const forSug = refreshedItems.find((i) => i.candidate.label === 'for')!;
		expect(forSug).toBeDefined();
		suggest.selectSuggestion(forSug, {} as KeyboardEvent);
		expect(liveEd.getText()).toBe('```rhizome\n{% for  in  %}\n```');
	});

	it('advances stateless Tab past `in` in `for <ident>^ in ` and through `~low, likely, high~` comma slots', () => {
		// 1. `{% for item^ in  %}` -> `{% for item in ^ %}`
		const { fake: forEd } = createEditorAtCaret('```rhizome\n{% for item^ in  %}\n```');
		const viewFor = forEd.cm as unknown as EditorView;
		expect(
			runStatelessTabHop(
				viewFor,
				() => false,
				() => false,
			),
		).toBe(true);
		const posAfterIn = forEd.cm.state.selection.main.head;
		expect(forEd.getText().slice(0, posAfterIn)).toBe('```rhizome\n{% for item in ');

		// 2. `default: ~10^, , ~` -> `default: ~10, ^, ~` -> `default: ~10, 15, ^~` -> past `~`
		const { fake: tildeEd } = createEditorAtCaret(
			'```rhizome\n{{ hist | estimate | default: ~10^, , ~ }}\n```',
		);
		const viewTilde = tildeEd.cm as unknown as EditorView;
		expect(
			runStatelessTabHop(
				viewTilde,
				() => false,
				() => false,
			),
		).toBe(true);
		expect(tildeEd.getText().slice(0, tildeEd.cm.state.selection.main.head)).toBe(
			'```rhizome\n{{ hist | estimate | default: ~10, ',
		);
	});

	it('resolves multi-line {% rhizome %} pipelines and re-triggers value suggestions after selecting an option key', async () => {
		const triggerSpy = vi.fn();
		const app = new MockApp() as unknown as App;
		(app as unknown as { workspace: unknown }).workspace = {
			editorSuggest: { trigger: triggerSpy },
		};

		const suggest = new RhizomeLanguageSuggest(app);
		const file = createFakeTFile('Notes/Script.md');

		// Multi-line `{% rhizome %}` statement with cursor before following option line
		const { fake, cursor } = createEditorAtCaret(
			'```rhizome\n{% rhizome\n  echo series\n    | plot:\n      ^,\n      title: "Pace"\n%}\n```',
		);
		const trig = suggest.onTrigger(cursor, fake.editor, file);
		expect(trig).not.toBeNull();
		const ctx: EditorSuggestContext = {
			editor: fake.editor,
			file,
			start: trig!.start,
			end: trig!.end,
			query: trig!.query,
		};
		suggest.context = ctx;
		const items = suggest.getSuggestions(ctx);
		expect(items.map((i) => i.candidate.label)).toEqual(['x:', 'y:', 'target:', 'explain:']);

		// Selecting `explain:` inserts `explain: ` and schedules a follow-up trigger for its boolean values
		const explainItem = items.find((i) => i.candidate.label === 'explain:')!;
		suggest.selectSuggestion(explainItem, {} as KeyboardEvent);
		await Promise.resolve();
		expect(triggerSpy).toHaveBeenCalledTimes(1);
	});
});
