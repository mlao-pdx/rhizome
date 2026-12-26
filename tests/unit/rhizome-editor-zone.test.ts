import { Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import {
	type ResolvedEditorZone,
	resolveEditorZone,
} from '../../src/adapters/codemirror/rhizome-editor-zone';
import { resolveActiveIconRegion } from '../../src/adapters/rhizome-icon-suggest-regions';

function zoneAtCaret(docWithCaret: string): ResolvedEditorZone {
	const caret = docWithCaret.indexOf('^');
	if (caret === -1) {
		throw new Error(`Missing ^ caret marker in: ${docWithCaret}`);
	}
	const raw = docWithCaret.slice(0, caret) + docWithCaret.slice(caret + 1);
	const doc = Text.of(raw.split('\n'));
	return resolveEditorZone(doc, caret);
}

describe('resolveEditorZone (shared 4-zone region classifier: Zones 1, 3, 4, 5 + inert)', () => {
	describe('Zone 1 — Fenced Rhizome Codeblocks', () => {
		it('classifies opening rhizome, rhizome-sample, and partial rhizome* fence lines as fence-info while keeping non-rhizome fences inert', () => {
			const full = zoneAtCaret('```rhizome^ from "Note.md"\n{{ 1 }}\n```');
			expect(full.zone).toBe('fence-info');
			if (full.zone === 'fence-info') {
				expect(full.flavor).toBe('rhizome');
				expect(full.marker).toBe('```');
			}

			const sample = zoneAtCaret('~~~rhizome-sample active^\n{{ 1 }}\n~~~');
			expect(sample.zone).toBe('fence-info');
			if (sample.zone === 'fence-info') {
				expect(sample.flavor).toBe('rhizome-sample');
				expect(sample.marker).toBe('~~~');
			}

			const partialPrefix = zoneAtCaret('```rhiz^');
			expect(partialPrefix.zone).toBe('fence-info');
			if (partialPrefix.zone === 'fence-info') {
				expect(partialPrefix.flavor).toBeNull();
			}

			const hyphenPrefix = zoneAtCaret('```rhizome-s^');
			expect(hyphenPrefix.zone).toBe('fence-info');
			if (hyphenPrefix.zone === 'fence-info') {
				expect(hyphenPrefix.flavor).toBeNull();
			}

			expect(zoneAtCaret('```python^\nx = 1\n```').zone).toBe('inert');
			expect(zoneAtCaret('```rust^\nfn main() {}\n```').zone).toBe('inert');
		});

		it('treats closing fences, nested blockquote fences, list-nested fences, and YAML frontmatter fences as inert', () => {
			const closing = zoneAtCaret('```rhizome\n{{ 1 }}\n^```');
			expect(closing.zone).toBe('inert');
			if (closing.zone === 'inert') {
				expect(closing.onClosingFence).toBe(true);
				expect(closing.enclosingBlock).not.toBeNull();
			}

			expect(zoneAtCaret('> ```rhizome\n> {{ ^1 }}\n> ```').zone).toBe('inert');
			expect(zoneAtCaret('- item\n  ```rhizome\n  {{ ^1 }}\n  ```').zone).toBe('inert');
			expect(zoneAtCaret('---\ndesc: |\n  ```rhizome\n  {{ ^1 }}\n  ```\n---\n').zone).toBe(
				'inert',
			);
		});

		it('resolves template-outer inside {{ ... }}, {% ... %}, and block-tag Enter positions while keeping plain text, {% raw %}, and {% # ... %} inert', () => {
			const output = zoneAtCaret('```rhizome\nHello {{ this.^title }}!\n```');
			expect(output.zone).toBe('template-outer');
			if (output.zone === 'template-outer') {
				expect(output.delimiter?.kind).toBe('output');
			}

			const tag = zoneAtCaret('```rhizome\n{%- assign ^42 as x -%}\n```');
			expect(tag.zone).toBe('template-outer');
			if (tag.zone === 'template-outer') {
				expect(tag.delimiter?.kind).toBe('tag');
				expect(tag.delimiter?.tagName).toBe('assign');
				expect(tag.delimiter?.leftTrim).toBe(true);
				expect(tag.delimiter?.rightTrim).toBe(true);
			}

			const blockTagEnter = zoneAtCaret('```rhizome\n{% if this.tags %}^\n```');
			expect(blockTagEnter.zone).toBe('template-outer');
			if (blockTagEnter.zone === 'template-outer') {
				expect(blockTagEnter.delimiter).toBeNull();
				expect(blockTagEnter.touchingDelimiter?.tagName).toBe('if');
			}

			const plainBetween = zoneAtCaret('```rhizome\nPlain prose.^ {{ 1 }}\n```');
			expect(plainBetween.zone).toBe('inert');
			if (plainBetween.zone === 'inert') {
				expect(plainBetween.enclosingBlock).not.toBeNull();
				expect(plainBetween.inRawBlock).toBe(false);
				expect(plainBetween.inComment).toBe(false);
			}

			const rawInterior = zoneAtCaret(
				'```rhizome\n{% raw %}{{ ^not_parsed }}{% endraw %}\n```',
			);
			expect(rawInterior.zone).toBe('inert');
			if (rawInterior.zone === 'inert') {
				expect(rawInterior.inRawBlock).toBe(true);
			}

			const commentInterior = zoneAtCaret('```rhizome\n{% # hidden ^comment %}\n```');
			expect(commentInterior.zone).toBe('inert');
			if (commentInterior.zone === 'inert') {
				expect(commentInterior.inComment).toBe(true);
			}
		});

		it('resolves single-tag {% rhizome ... %} bodies as rhizome-script, nested query ... endquery as query-body, and # lines as inert', () => {
			const scriptLine = zoneAtCaret('```rhizome\n{% rhizome\n  assign ^1 as x\n%}\n```');
			expect(scriptLine.zone).toBe('rhizome-script');
			if (scriptLine.zone === 'rhizome-script') {
				expect(scriptLine.lineSlice).toContain('assign 1 as x');
			}

			const scriptHashComment = zoneAtCaret(
				'```rhizome\n{% rhizome\n  # ^comment line\n  echo 1\n%}\n```',
			);
			expect(scriptHashComment.zone).toBe('inert');
			if (scriptHashComment.zone === 'inert') {
				expect(scriptHashComment.inComment).toBe(true);
				expect(scriptHashComment.inRhizomeScript).toBe(true);
			}

			const scriptNestedQuery = zoneAtCaret(
				'```rhizome\n{% rhizome\n  query tasks\n    .status == ^"open"\n  endquery\n%}\n```',
			);
			expect(scriptNestedQuery.zone).toBe('query-body');
			if (scriptNestedQuery.zone === 'query-body') {
				expect(scriptNestedQuery.inScript).toBe(true);
			}
		});

		it('resolves {% query %} bodies (including inside partials/ and layouts/) as query-body while keeping {% # ... %} comments inside queries inert', () => {
			const queryBody = zoneAtCaret(
				'```rhizome\n{% query items %}\n#book and .rating >= ^4\n{% endquery %}\n```',
			);
			expect(queryBody.zone).toBe('query-body');
			if (queryBody.zone === 'query-body') {
				expect(queryBody.inScript).toBe(false);
			}

			const queryHeader = zoneAtCaret(
				'```rhizome\n{% query items, cutoff: ^100 %}\n#book\n{% endquery %}\n```',
			);
			expect(queryHeader.zone).toBe('template-outer');

			const queryComment = zoneAtCaret(
				'```rhizome\n{% query items %}\n{% # ^ignored %}\n#book\n{% endquery %}\n```',
			);
			expect(queryComment.zone).toBe('inert');
			if (queryComment.zone === 'inert') {
				expect(queryComment.inComment).toBe(true);
			}
		});

		it('treats unfenced post-frontmatter prose in partials/ and layouts/ as normal Markdown (Zone 2 retired)', () => {
			expect(
				zoneAtCaret(
					'---\ntitle: Card\n---\nDocumentation prose.^\n```rhizome\n{{ 1 }}\n```',
				).zone,
			).toBe('inert');
		});
	});

	describe('Zone 3 — Inline `◊ ...` Expressions', () => {
		it('resolves single- and multi-backtick `◊ ...` spans in prose and GFM table cells while skipping ordinary code spans, comments, and math', () => {
			const proseLozenge = zoneAtCaret('Count: `◊ this.^title` today.');
			expect(proseLozenge.zone).toBe('inline-lozenge');
			if (proseLozenge.zone === 'inline-lozenge') {
				expect(proseLozenge.isTableRow).toBe(false);
				expect(proseLozenge.backtickCount).toBe(1);
				expect(proseLozenge.closed).toBe(true);
			}

			const tableMultiBacktick = zoneAtCaret(
				'| Col |\n| --- |\n| ``◊ this.title \\| ^upper`` |',
			);
			expect(tableMultiBacktick.zone).toBe('inline-lozenge');
			if (tableMultiBacktick.zone === 'inline-lozenge') {
				expect(tableMultiBacktick.isTableRow).toBe(true);
				expect(tableMultiBacktick.backtickCount).toBe(2);
			}

			const unclosedLozenge = zoneAtCaret('Live `◊ this.^');
			expect(unclosedLozenge.zone).toBe('inline-lozenge');
			if (unclosedLozenge.zone === 'inline-lozenge') {
				expect(unclosedLozenge.closed).toBe(false);
			}

			expect(zoneAtCaret('Plain `const x = ^1` code').zone).toBe('inert');
			expect(zoneAtCaret('Hidden %% `◊ this.^title` %%').zone).toBe('inert');
			expect(zoneAtCaret('Math $`◊ this.^title`$').zone).toBe('inert');
		});
	});

	describe('Zone 4 — Prose Inline Properties & PositionMarkers', () => {
		it('resolves single (./!), pair headers, bare prefixes, and standalone PositionMarkers to inline-property while keeping pair/bare prose and plain comments inert', () => {
			const singleDot = zoneAtCaret('Score %%.rating:: ^5%%');
			expect(singleDot.zone).toBe('inline-property');
			if (singleDot.zone === 'inline-property') {
				expect(singleDot.carrier).toBe('single');
			}

			const singleBang = zoneAtCaret('Score %%!^secret:: ok%%');
			expect(singleBang.zone).toBe('inline-property');
			if (singleBang.zone === 'inline-property') {
				expect(singleBang.carrier).toBe('single');
			}

			const pairHeader = zoneAtCaret('Lead %%~role^::%%Scout%%%% tail');
			expect(pairHeader.zone).toBe('inline-property');
			if (pairHeader.zone === 'inline-property') {
				expect(pairHeader.carrier).toBe('pair');
			}

			// Visible prose inside `pair` value resolves to inert (unless nested Zone 3 lozenge)
			expect(zoneAtCaret('Lead %%~role::%%Scout.^%%%% tail').zone).toBe('inert');
			expect(zoneAtCaret('Lead %%~role::%%`◊ ^this.file.name`%%%% tail').zone).toBe(
				'inline-lozenge',
			);

			const barePrefix = zoneAtCaret('- ^author:: Ursula K. Le Guin');
			expect(barePrefix.zone).toBe('inline-property');
			if (barePrefix.zone === 'inline-property') {
				expect(barePrefix.carrier).toBe('bare');
			}
			expect(zoneAtCaret('- author:: Ursula K. Le Guin.^').zone).toBe('inert');

			const posMarker = zoneAtCaret('  %% ◊prep^end — entries %%');
			expect(posMarker.zone).toBe('inline-property');
			if (posMarker.zone === 'inline-property') {
				expect(posMarker.carrier).toBe('position-marker');
			}

			expect(zoneAtCaret('Mid-line %%plain ^comment%% here').zone).toBe('inert');
		});
	});

	describe('Zone 5 — Markdown Task Lines', () => {
		it('resolves plain and Rhizome task lines to task-line with Zone 3/4 precedence while treating foreign emoji/Dataview tasks as inert', () => {
			const plainTask = zoneAtCaret('- [ ] Buy ^milk');
			expect(plainTask.zone).toBe('task-line');
			if (plainTask.zone === 'task-line') {
				expect(plainTask.symbol).toBe(' ');
			}

			const rhizomeTask = zoneAtCaret(
				'- [/] Draft chapter (Priority:high) (Effort:^3d) ^abc123',
			);
			expect(rhizomeTask.zone).toBe('task-line');
			if (rhizomeTask.zone === 'task-line') {
				expect(rhizomeTask.symbol).toBe('/');
			}

			// Zone 3 & Zone 4 take precedence on task lines; ordinary inline code on task line is inert
			expect(zoneAtCaret('- [ ] Review `◊ ^this.file.name`').zone).toBe('inline-lozenge');
			expect(zoneAtCaret('- [ ] Review %%.tag:: ^1%%').zone).toBe('inline-property');
			expect(zoneAtCaret('- [ ] Run `npm ^test`').zone).toBe('inert');

			// Foreign obsidian-tasks emoji and Dataview [key:: val] task lines resolve to inert
			expect(zoneAtCaret('- [ ] Foreign ^emoji 📅 2026-12-30').zone).toBe('inert');
			expect(zoneAtCaret('- [ ] Foreign ^dataview [due:: 2026-12-30]').zone).toBe('inert');
			expect(
				zoneAtCaret('- [ ] Hybrid ^foreign (Priority:high) [scheduled:: 2026-12-30]').zone,
			).toBe('inert');

			// Regression (#1): task lines ending in #tags do not throw and preserve ownership
			expect(zoneAtCaret('- [ ] Buy ^milk #errands').zone).toBe('task-line');
			expect(zoneAtCaret('- [ ] Foreign ^tagged 📅 2026-12-30 #errands').zone).toBe('inert');
		});

		it('keeps {% # ... %} comments with inner {{ / {% inert and classifies script endquery lines as rhizome-script (#11, #12)', () => {
			const outerCommentWithMustache = zoneAtCaret(
				'```rhizome\n{% # hidden {{ ^this.title }} comment %}\n```',
			);
			expect(outerCommentWithMustache.zone).toBe('inert');
			if (outerCommentWithMustache.zone === 'inert') {
				expect(outerCommentWithMustache.inComment).toBe(true);
			}

			const queryCommentWithMustache = zoneAtCaret(
				'```rhizome\n{% query q %}\n{% # skip {{ ^x }} here %}\n#book\n{% endquery %}\n```',
			);
			expect(queryCommentWithMustache.zone).toBe('inert');
			if (queryCommentWithMustache.zone === 'inert') {
				expect(queryCommentWithMustache.inComment).toBe(true);
			}

			const scriptEndQueryIndent = zoneAtCaret(
				'```rhizome\n{% rhizome\n  query q\n    #book\n  ^endquery\n%}\n```',
			);
			expect(scriptEndQueryIndent.zone).toBe('rhizome-script');
		});
	});

	describe('rhizome-icon-suggest-regions delegation parity', () => {
		it('preserves active expression slice extraction for single-tag {% rhizome ... %}, {{ ... }}, and inline `◊ ...`', () => {
			const docScriptStr = '```rhizome\n{% rhizome\n  echo "x" | icon: "\n%}\n```';
			const idx = docScriptStr.indexOf('icon: "') + 'icon: "'.length;
			const docScript = Text.of(docScriptStr.split('\n'));
			const region = resolveActiveIconRegion(
				docScript,
				idx,
				2,
				docScript.line(3).text.length,
			);
			expect(region.kind).toBe('liquid');
			if (region.kind === 'liquid') {
				expect(region.inScript).toBe(true);
				expect(region.slice).toContain('echo "x" | icon: "');
			}
		});
	});
});
