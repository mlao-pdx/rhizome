import { describe, expect, it } from 'vitest';
import {
	type AuthoringFolderRole,
	type CompletionZoneKind,
	type LanguageCompletionInput,
	resolveAuthoringFolderRole,
	resolveStaticLanguageCompletions,
} from '../../src/core/templates';

function completeAtCaret(
	markedDoc: string,
	zone: CompletionZoneKind,
	opts?: {
		readonly folderRole?: AuthoringFolderRole;
		readonly isTableRow?: boolean;
		readonly hasUncertainProperty?: (name: string) => boolean;
	},
) {
	const caretIdx = markedDoc.indexOf('^');
	if (caretIdx === -1) throw new Error(`Missing '^' marker in: ${markedDoc}`);
	const docText = markedDoc.slice(0, caretIdx) + markedDoc.slice(caretIdx + 1);

	let fenceInfoText: string | undefined;
	let fenceLineFrom: number | undefined;
	let fenceMarkerEndOffset: number | undefined;
	let blockSource: string | undefined;
	let blockBodyFrom: number | undefined;
	let activeSlice: string | undefined;
	let activeSliceFrom: number | undefined;
	let delimiter: LanguageCompletionInput['delimiter'] = null;

	if (zone === 'fence-info') {
		const m = /^( {0,3})(`{3,}|~{3,})(.*)$/m.exec(docText);
		fenceLineFrom = 0;
		fenceMarkerEndOffset = m ? m[1]!.length + m[2]!.length : 3;
		fenceInfoText = m ? m[3]! : docText;
	} else if (zone === 'template-outer' || zone === 'rhizome-script' || zone === 'query-body') {
		const fenceMatch = /^```rhizome(?:-[a-z]+)?[^\n]*\n([\s\S]*?)(?:\n```)?$/.exec(docText);
		if (fenceMatch) {
			const firstNl = docText.indexOf('\n');
			blockBodyFrom = firstNl + 1;
			blockSource = fenceMatch[1]!;
		} else {
			blockBodyFrom = 0;
			blockSource = docText;
		}
		if (zone === 'template-outer') {
			const before = docText.slice(0, caretIdx);
			const lastTag = before.lastIndexOf('{%');
			const lastOut = before.lastIndexOf('{{');
			const open = Math.max(lastTag, lastOut);
			if (open !== -1) {
				const isTag = open === lastTag;
				const closeTok = isTag ? '%}' : '}}';
				const closeIdx = docText.indexOf(closeTok, caretIdx);
				const to = closeIdx !== -1 ? closeIdx + 2 : docText.length;
				const leftTrim = docText[open + 2] === '-';
				const innerFrom = open + (leftTrim ? 3 : 2);
				const rightTrim = closeIdx !== -1 && docText[closeIdx - 1] === '-';
				const innerTo = closeIdx !== -1 ? closeIdx - (rightTrim ? 1 : 0) : to;
				const innerText = docText.slice(innerFrom, innerTo);
				const tagMatch = isTag ? /^\s*([a-zA-Z_][a-zA-Z0-9_-]*|#)/.exec(innerText) : null;
				delimiter = {
					kind: isTag ? 'tag' : 'output',
					tagName: tagMatch ? tagMatch[1]! : null,
					from: open,
					to,
					innerFrom,
					innerTo,
					closed: closeIdx !== -1,
				};
				activeSlice = docText.slice(open, to);
				activeSliceFrom = open;
			}
		} else if (zone === 'rhizome-script') {
			const lineStart = docText.lastIndexOf('\n', caretIdx - 1) + 1;
			const lineEndIdx = docText.indexOf('\n', caretIdx);
			const lineEnd = lineEndIdx === -1 ? docText.length : lineEndIdx;
			activeSlice = docText.slice(lineStart, lineEnd);
			activeSliceFrom = lineStart;
		} else if (zone === 'query-body') {
			activeSlice = blockSource;
			activeSliceFrom = blockBodyFrom;
		}
	} else if (zone === 'inline-lozenge') {
		const openTick = docText.lastIndexOf('`', caretIdx - 1);
		const closeTick = docText.indexOf('`', caretIdx);
		activeSliceFrom = openTick !== -1 ? openTick + 1 : 0;
		const end = closeTick !== -1 ? closeTick : docText.length;
		activeSlice = docText.slice(activeSliceFrom, end);
	} else {
		const lineStart = docText.lastIndexOf('\n', caretIdx - 1) + 1;
		const lineEndIdx = docText.indexOf('\n', caretIdx);
		activeSliceFrom = lineStart;
		activeSlice = docText.slice(lineStart, lineEndIdx === -1 ? docText.length : lineEndIdx);
	}

	return resolveStaticLanguageCompletions({
		zone,
		docText,
		cursorOffset: caretIdx,
		folderRole: opts?.folderRole ?? 'note',
		blockSource,
		blockBodyFrom,
		activeSlice,
		activeSliceFrom,
		fenceInfoText,
		fenceLineFrom,
		fenceMarkerEndOffset,
		isTableRow: opts?.isTableRow ?? false,
		delimiter,
		hasUncertainProperty: opts?.hasUncertainProperty,
	});
}

describe('resolveAuthoringFolderRole', () => {
	it('classifies notes across templates/, partials/, layouts/, and vault notes', () => {
		expect(resolveAuthoringFolderRole('Notes/Scene 1.md', '_rhizome')).toBe('note');
		expect(resolveAuthoringFolderRole('_rhizome/templates/Daily.md', '_rhizome')).toBe(
			'templates',
		);
		expect(resolveAuthoringFolderRole('_rhizome/partials/card.md', '_rhizome')).toBe(
			'partials',
		);
		expect(resolveAuthoringFolderRole('_rhizome/layouts/shell.md', '_rhizome')).toBe('layouts');
		expect(resolveAuthoringFolderRole('Meta/Rhizome/partials/sub/row.md', 'Meta/Rhizome')).toBe(
			'partials',
		);
	});
});

describe('Category 2.2: Enter-safe fence-info completion', () => {
	it('offers [rhizome, rhizome-sample] on incomplete prefixes, returns null on exact rhizome / rhizome-sample, and offers [rhizome-sample] after hyphen', () => {
		const inc1 = completeAtCaret('```r^', 'fence-info');
		expect(inc1?.candidates.map((c) => c.label)).toEqual(['rhizome', 'rhizome-sample']);

		const inc2 = completeAtCaret('~~~rhizom^', 'fence-info');
		expect(inc2?.candidates.map((c) => c.label)).toEqual(['rhizome', 'rhizome-sample']);

		// Enter-safe exact fence rule: MUST return null
		expect(completeAtCaret('```rhizome^', 'fence-info')).toBeNull();
		expect(completeAtCaret('```rhizome-sample^', 'fence-info')).toBeNull();

		// Hyphenated workbench prefix
		const hyph = completeAtCaret('```rhizome-^', 'fence-info');
		expect(hyph?.candidates.map((c) => c.label)).toEqual(['rhizome-sample']);
		const hyph2 = completeAtCaret('```rhizome-sampl^', 'fence-info');
		expect(hyph2?.candidates.map((c) => c.label)).toEqual(['rhizome-sample']);
	});

	it('suggests from "", active, and closed after trailing space while omitting already-present fence flags', () => {
		const args = completeAtCaret('```rhizome ^', 'fence-info');
		expect(args?.candidates.map((c) => c.label)).toEqual(['from ""', 'active', 'closed']);
		const fromItem = args?.candidates.find((c) => c.label === 'from ""');
		expect(fromItem?.insertText).toBe('from ""');
		expect(fromItem?.cursorOffsetInInsert).toBe(6);

		const afterFrom = completeAtCaret('```rhizome from "Notes/A.md" ^', 'fence-info');
		expect(afterFrom?.candidates.map((c) => c.label)).toEqual(['active', 'closed']);

		const afterActive = completeAtCaret('```rhizome active ^', 'fence-info');
		expect(afterActive?.candidates.map((c) => c.label)).toEqual(['from ""']);
	});
});

describe('Category 2.3 & 2.4: Context-gated tags, closers, and for skeleton', () => {
	it('gates mock to partials/layouts, suppresses query & endquery in partials/layouts, and enforces export purity/top-level rules', () => {
		const noteTags = completeAtCaret('```rhizome\n{% ^ %}\n```', 'template-outer', {
			folderRole: 'note',
		});
		const noteLabels = noteTags?.candidates.map((c) => c.label) ?? [];
		expect(noteLabels).toContain('query');
		expect(noteLabels).toContain('export');
		expect(noteLabels).toContain('assign');
		expect(noteLabels).not.toContain('mock');
		expect(noteLabels).not.toContain('unless');
		expect(noteLabels).not.toContain('case');

		const tmplTags = completeAtCaret('```rhizome\n{% ^ %}\n```', 'template-outer', {
			folderRole: 'templates',
		});
		expect(tmplTags?.candidates.map((c) => c.label)).not.toContain('mock');

		const partialTags = completeAtCaret('```rhizome\n{% ^ %}\n```', 'template-outer', {
			folderRole: 'partials',
		});
		const partialLabels = partialTags?.candidates.map((c) => c.label) ?? [];
		expect(partialLabels).toContain('mock');
		expect(partialLabels).not.toContain('query');
		expect(partialLabels).not.toContain('export');

		const layoutTags = completeAtCaret('```rhizome\n{% ^ %}\n```', 'template-outer', {
			folderRole: 'layouts',
		});
		const layoutLabels = layoutTags?.candidates.map((c) => c.label) ?? [];
		expect(layoutLabels).toContain('mock');
		expect(layoutLabels).not.toContain('query');
		expect(layoutLabels).not.toContain('export');

		// Impure block suppresses export
		const impureBlock = completeAtCaret(
			'```rhizome\n{% target "Out.md" %}\n{% ^ %}\n```',
			'template-outer',
		);
		expect(impureBlock?.candidates.map((c) => c.label)).not.toContain('export');
	});

	it('boosts innermost end<tag> to rank #1, offers loop/branch continuations, and emits for ^ in skeleton', () => {
		const inFor = completeAtCaret(
			'```rhizome\n{% for item in items %}\n{% ^ %}\n```',
			'template-outer',
		);
		const inForLabels = inFor?.candidates.map((c) => c.label) ?? [];
		expect(inForLabels[0]).toBe('endfor');
		expect(inForLabels).toContain('break');
		expect(inForLabels).toContain('continue');
		expect(inForLabels).toContain('else');
		expect(inForLabels).not.toContain('query');
		expect(inForLabels).not.toContain('prompt');
		expect(inForLabels).not.toContain('suggest');
		expect(inForLabels).not.toContain('export');
		expect(inForLabels).not.toContain('layout');

		const forCandidate = completeAtCaret(
			'```rhizome\n{% fo^ %}\n```',
			'template-outer',
		)?.candidates.find((c) => c.label === 'for');
		expect(forCandidate?.insertText).toBe('for  in ');
		expect(forCandidate?.cursorOffsetInInsert).toBe(4);

		// Script mode omits outer-only rhizome and raw
		const scriptTags = completeAtCaret(
			'```rhizome\n{% rhizome\n  ^\n%}\n```',
			'rhizome-script',
		);
		const scriptLabels = scriptTags?.candidates.map((c) => c.label) ?? [];
		expect(scriptLabels).toContain('assign');
		expect(scriptLabels).not.toContain('rhizome');
		expect(scriptLabels).not.toContain('raw');
	});
});

describe('Category 2.3 & 2.4: Filter surface gating & pipeline follow-up ranking', () => {
	it('omits async content and block-level banner/plot in inline-lozenge and sync closures, and omits draw in export', () => {
		const outer = completeAtCaret('```rhizome\n{{ items | ^ }}\n```', 'template-outer');
		const outerLabels = outer?.candidates.map((c) => c.label) ?? [];
		expect(outerLabels).toEqual(
			expect.arrayContaining(['content', 'banner', 'plot', 'spawn', 'draw', 'typography']),
		);

		const inline = completeAtCaret('`◊ items | ^`', 'inline-lozenge');
		const inlineLabels = inline?.candidates.map((c) => c.label) ?? [];
		expect(inlineLabels).not.toContain('content');
		expect(inlineLabels).not.toContain('banner');
		expect(inlineLabels).not.toContain('plot');
		expect(inlineLabels).toEqual(expect.arrayContaining(['spawn', 'draw', 'typography']));

		const tableInline = completeAtCaret('| `◊ items \\| ^` |', 'inline-lozenge', {
			isTableRow: true,
		});
		expect(tableInline?.candidates.map((c) => c.label)).toContain('upper');
		expect(tableInline?.candidates.map((c) => c.label)).not.toContain('content');

		const syncClosure = completeAtCaret(
			'```rhizome\n{{ items | where: (.title | ^) }}\n```',
			'template-outer',
		);
		const closureLabels = syncClosure?.candidates.map((c) => c.label) ?? [];
		expect(closureLabels).not.toContain('content');
		expect(closureLabels).not.toContain('banner');
		expect(closureLabels).not.toContain('plot');
		expect(closureLabels).toContain('spawn');

		const inExport = completeAtCaret(
			'```rhizome\n{% export (1..6 | ^) as d6 %}\n```',
			'template-outer',
		);
		const exportLabels = inExport?.candidates.map((c) => c.label) ?? [];
		expect(exportLabels).toContain('spawn');
		expect(exportLabels).not.toContain('draw');
	});

	it('applies Category 4 pipeline boosts: | estimate -> default: ~, , ~, | spawn: N -> sum/cumulative, shaping -> terminal renderers', () => {
		const afterEstimate = completeAtCaret(
			'```rhizome\n{{ hist | estimate | ^ }}\n```',
			'template-outer',
		);
		expect(afterEstimate?.candidates[0]?.insertText).toBe('default: ~, , ~');
		expect(afterEstimate?.candidates[0]?.cursorOffsetInInsert).toBe(10);

		const afterSpawnCount = completeAtCaret(
			'```rhizome\n{{ pace | spawn: 12 | ^ }}\n```',
			'template-outer',
		);
		expect(afterSpawnCount?.candidates.slice(0, 2).map((c) => c.label)).toEqual([
			'sum',
			'cumulative',
		]);

		const afterCumulative = completeAtCaret(
			'```rhizome\n{{ chapters | cumulative: sum: .words as total | ^ }}\n```',
			'template-outer',
		);
		expect(afterCumulative?.candidates[0]?.label).toBe('plot');
		expect(afterCumulative?.candidates.slice(0, 4).map((c) => c.label)).toEqual([
			'plot',
			'table',
			'list',
			'heading',
		]);

		const afterGroup = completeAtCaret(
			'```rhizome\n{{ notes | group: .status | ^ }}\n```',
			'template-outer',
		);
		expect(afterGroup?.candidates.slice(0, 3).map((c) => c.label)).toEqual([
			'table',
			'list',
			'heading',
		]);
	});
});

describe('Category 2.3 & 2.4: @ globals, closed-world dot-paths, operators, ArgList options, and follow-ups', () => {
	it('scopes @ temporal anchors and @* globals per zone and boosts @prev/@next downstream of | window', () => {
		const qAt = completeAtCaret(
			'```rhizome\n{% query q %}\n.due <= @^\n{% endquery %}\n```',
			'query-body',
		);
		const qLabels = qAt?.candidates.map((c) => c.label) ?? [];
		expect(qLabels).toContain('@today');
		expect(qLabels).toContain('@import.');
		expect(qLabels).not.toContain('@vault');
		expect(qLabels).not.toContain('@template');

		const inlAt = completeAtCaret('`◊ @^`', 'inline-lozenge');
		const inlLabels = inlAt?.candidates.map((c) => c.label) ?? [];
		expect(inlLabels).toEqual(
			expect.arrayContaining([
				'@today',
				'@import.',
				'@vault',
				'@tz',
				'@language',
				'@platform',
			]),
		);
		expect(inlLabels).not.toContain('@template');
		expect(inlLabels).not.toContain('@trigger');

		const winAt = completeAtCaret(
			'```rhizome\n{{ items | sort: file.nnOrder | window | map: @^ }}\n```',
			'template-outer',
		);
		expect(winAt?.candidates.slice(0, 2).map((c) => c.label)).toEqual(['@prev', '@next']);
	});

	it('completes closed-world structural dot-paths (file.nnOrder, prose.*, mentions.path, @template.folders.*) and correlated blocks', () => {
		expect(
			completeAtCaret('`◊ this.file.^`', 'inline-lozenge')?.candidates.map((c) => c.label),
		).toContain('nnOrder');
		expect(
			completeAtCaret('`◊ this.prose.^`', 'inline-lozenge')?.candidates.map((c) => c.label),
		).toContain('paragraphSentences');
		expect(
			completeAtCaret(
				'```rhizome\n{% query q %}\nprose.^\n{% endquery %}\n```',
				'query-body',
			)?.candidates.map((c) => c.label),
		).not.toContain('paragraphSentences');
		expect(
			completeAtCaret('`◊ this.mentions.^`', 'inline-lozenge')?.candidates.map(
				(c) => c.label,
			),
		).toEqual(['path']);
		expect(
			completeAtCaret(
				'```rhizome\n{% query q %}\nmentions { ^ }\n{% endquery %}\n```',
				'query-body',
			)?.candidates.map((c) => c.label),
		).toEqual(['path']);
		expect(
			completeAtCaret(
				'```rhizome\n{{ @template.folders.^ }}\n```',
				'template-outer',
			)?.candidates.map((c) => c.label),
		).toEqual(['notebookNavigator', 'obsidianFiles', 'activeNote', 'fallback', 'default']);
	});

	it('completes nullable ? operators, epistemic statuses, 9 duration units + %, query search/graph/enums, and PositionMarkers', () => {
		const nullableOps = completeAtCaret(
			'```rhizome\n{% query q %}\n.due ?^\n{% endquery %}\n```',
			'query-body',
		);
		expect(nullableOps?.candidates.map((c) => c.label)).toEqual(
			expect.arrayContaining(['?==', '?!=', '?<=', '?in', '?matches']),
		);

		const isStatus = completeAtCaret(
			'```rhizome\n{% query q %}\n.due is not ^\n{% endquery %}\n```',
			'query-body',
		);
		expect(isStatus?.candidates.map((c) => c.label)).toEqual([
			'null',
			'present',
			'missing',
			'valid',
			'invalid',
		]);

		const units = completeAtCaret('`◊ @today + 7^`', 'inline-lozenge');
		expect(units?.candidates.map((c) => c.label)).toEqual([
			'd',
			'w',
			'mo',
			'q',
			'y',
			'h',
			'min',
			's',
			'ms',
			'%',
		]);
		expect(completeAtCaret('`◊ ~5^, , ~`', 'inline-lozenge')).toBeNull();
		expect(
			completeAtCaret('`◊ ~5m^, 10m, 20m~`', 'inline-lozenge')?.candidates.map(
				(c) => c.label,
			),
		).toEqual(['mo', 'min', 'ms']);

		const searchKw = completeAtCaret(
			'```rhizome\n{% query q %}\nsearch("dragon", ^)\n{% endquery %}\n```',
			'query-body',
		);
		expect(searchKw?.candidates.map((c) => c.label)).toEqual(['near:', 'fuzzy:']);

		const arrows = completeAtCaret(
			'```rhizome\n{% query q %}\nmentions ^\n{% endquery %}\n```',
			'query-body',
		);
		expect(arrows?.candidates.map((c) => c.label)).toEqual(
			expect.arrayContaining(['-> { }', '<- { }', '->*', '<-*', '-> this', '-> query.']),
		);

		const taskStatusEnum = completeAtCaret(
			'```rhizome\n{% query q %}\ntasks.status == ^\n{% endquery %}\n```',
			'query-body',
		);
		expect(taskStatusEnum?.candidates.map((c) => c.insertText)).toEqual([
			'"todo"',
			'"in_progress"',
			'"done"',
			'"cancelled"',
			'"non_task"',
		]);

		const posMarker = completeAtCaret('%%! ^ %%', 'inline-property');
		expect(posMarker?.candidates.map((c) => c.label)).toEqual(['◊prepend', '◊append']);
	});

	it('completes unused <ArgList> option keys, closed enums with emoji icons, mandatory rank-#1 as, and >= 90% uncertain thresholds', () => {
		const plotOpts = completeAtCaret(
			'```rhizome\n{{ series | plot: title: "Pace", ^ }}\n```',
			'template-outer',
		);
		const plotLabels = plotOpts?.candidates.map((c) => c.label) ?? [];
		expect(plotLabels).toEqual(expect.arrayContaining(['x:', 'y:', 'target:', 'explain:']));
		expect(plotLabels).not.toContain('title:');

		const drawOpts = completeAtCaret('`◊ 1..20 | draw: 2, ^`', 'inline-lozenge');
		expect(drawOpts?.candidates.map((c) => c.label)).toEqual(['replace:']);

		const hlColors = completeAtCaret('`◊ "Note" | highlight: color: ^`', 'inline-lozenge');
		expect(hlColors?.candidates[0]).toMatchObject({
			label: '"red"',
			icon: '🔴',
			isEmojiIcon: true,
		});

		const excludeRules = completeAtCaret(
			'```rhizome\n{{ this | content: exclude: [^] }}\n```',
			'template-outer',
		);
		expect(excludeRules?.candidates).toHaveLength(18);

		// Mandatory `as ` at rank #1 after non-path expressions
		expect(
			completeAtCaret('```rhizome\n{% assign "Book" ^ %}\n```', 'template-outer')
				?.candidates[0]?.insertText,
		).toBe('as ');
		expect(
			completeAtCaret('```rhizome\n{% mock ~10, 20~ ^ %}\n```', 'template-outer', {
				folderRole: 'partials',
			})?.candidates[0]?.insertText,
		).toBe('as ');
		expect(
			completeAtCaret('```rhizome\n{% render "card", (a + 1) ^ %}\n```', 'template-outer')
				?.candidates[0]?.insertText,
		).toBe('as ');
		// 1st arg of render is partial path, NOT mandatory `as`
		expect(
			completeAtCaret('```rhizome\n{% render "card" ^ %}\n```', 'template-outer')
				?.candidates[0]?.insertText,
		).not.toBe('as ');
		// 2+-arg list offers `as `, 1-arg list does not
		expect(
			completeAtCaret(
				'```rhizome\n{{ items | list: .title, (.words / 100) ^ }}\n```',
				'template-outer',
			)?.candidates[0]?.insertText,
		).toBe('as ');

		// Explicit confidence thresholds after uncertain parenthesized comparison
		const threshLit = completeAtCaret(
			'```rhizome\n{% query q %}\n(~10, 20~ <= 15) ^\n{% endquery %}\n```',
			'query-body',
		);
		expect(threshLit?.candidates.map((c) => c.label)).toEqual(['>= 90%', '>= 80%', '>= 50%']);

		const threshProp = completeAtCaret(
			'```rhizome\n{% query q %}\n(.finish <= 2027-03-15) ^\n{% endquery %}\n```',
			'query-body',
			{ hasUncertainProperty: (k) => k === 'finish' },
		);
		expect(threshProp?.candidates.map((c) => c.label)).toEqual(['>= 90%', '>= 80%', '>= 50%']);
	});
});

describe('Code review regressions: ReDoS, prototype safety, script context, fence boundaries, note vars, and operators', () => {
	it('runs in linear time (< 15ms) on adversarial unclosed quote runs inside enum array slots', () => {
		const adversarial = `"a, `.repeat(22) + `"`;
		const t0 = performance.now();
		const res = completeAtCaret(
			`\`\`\`rhizome\n{{ this | content: exclude: [${adversarial}^] }}\n\`\`\``,
			'template-outer',
		);
		const elapsed = performance.now() - t0;
		expect(elapsed).toBeLessThan(15);
		expect(res === null || Array.isArray(res.candidates)).toBe(true);
		// Comma inside an unclosed string literal must NOT start a new array element
		expect(
			completeAtCaret(
				'```rhizome\n{{ this | content: exclude: ["foo, ^] }}\n```',
				'template-outer',
			),
		).toBeNull();
	});

	it('never crashes on Object.prototype keys (constructor, __proto__, toString) across tag, filter, and option slots', () => {
		expect(() =>
			completeAtCaret('```rhizome\n{% constructor ^ %}\n```', 'template-outer'),
		).not.toThrow();
		expect(() =>
			completeAtCaret('```rhizome\n{% __proto__ ^ %}\n```', 'template-outer'),
		).not.toThrow();
		expect(() =>
			completeAtCaret('```rhizome\n{{ x | constructor: ^ }}\n```', 'template-outer'),
		).not.toThrow();
		expect(() =>
			completeAtCaret(
				'```rhizome\n{{ "Note" | highlight: constructor: ^ }}\n```',
				'template-outer',
			),
		).not.toThrow();
		expect(() =>
			completeAtCaret('```rhizome\n{% rhizome\n  constructor ^\n%}\n```', 'rhizome-script'),
		).not.toThrow();
	});

	it('tracks open for/if blocks and impure producer tags inside active {% rhizome %} script blocks', () => {
		const scriptInFor = completeAtCaret(
			'```rhizome\n{% rhizome\n  for row in rows\n    ^\n%}\n```',
			'rhizome-script',
		);
		const labels = scriptInFor?.candidates.map((c) => c.label) ?? [];
		expect(labels[0]).toBe('endfor');
		expect(labels).toContain('break');
		expect(labels).toContain('continue');
		expect(labels).not.toContain('query');
		expect(labels).not.toContain('export');

		const scriptAtInFor = completeAtCaret(
			'```rhizome\n{% rhizome\n  for row in rows\n    echo @^\n%}\n```',
			'rhizome-script',
		);
		expect(scriptAtInFor?.candidates.map((c) => c.label)).toContain('@loop');

		const impureScript = completeAtCaret(
			'```rhizome\n{% rhizome\n  target "Out.md"\n  ^\n%}\n```',
			'rhizome-script',
		);
		expect(impureScript?.candidates.map((c) => c.label)).not.toContain('export');
	});

	it('does not trigger fence-arg completion immediately after a quoted argument with no separating space', () => {
		expect(completeAtCaret('```rhizome from "Notes/A.md"^', 'fence-info')).toBeNull();
	});

	it('offers noteRootFields on note variables/@active/@item and suppresses prose.paragraphSentences.* in query-body', () => {
		const noteVarFields =
			completeAtCaret('```rhizome\n{{ note.^ }}\n```', 'template-outer')?.candidates.map(
				(c) => c.label,
			) ?? [];
		expect(noteVarFields).toEqual(
			expect.arrayContaining(['file', 'prose', 'properties', 'tags', 'tasks', 'mentions']),
		);

		const activeFields =
			completeAtCaret('```rhizome\n{{ @active.^ }}\n```', 'template-outer')?.candidates.map(
				(c) => c.label,
			) ?? [];
		expect(activeFields).toEqual(
			expect.arrayContaining(['file', 'prose', 'properties', 'tags', 'tasks', 'mentions']),
		);

		const itemFields =
			completeAtCaret(
				'```rhizome\n{{ notes | map: @item.^ }}\n```',
				'template-outer',
			)?.candidates.map((c) => c.label) ?? [];
		expect(itemFields).toEqual(
			expect.arrayContaining(['file', 'prose', 'properties', 'tags', 'tasks', 'mentions']),
		);

		expect(
			completeAtCaret(
				'```rhizome\n{% query q %}\nprose.paragraphSentences.^\n{% endquery %}\n```',
				'query-body',
			),
		).toBeNull();
	});

	it('completes keyword operators, right-nullable <op>? forms, and ?==? / ?matches enum & threshold predicates', () => {
		const kwOps = completeAtCaret(
			'```rhizome\n{% query q %}\n.tags ov^\n{% endquery %}\n```',
			'query-body',
		);
		expect(kwOps?.candidates.map((c) => c.label)).toEqual(
			expect.arrayContaining(['overlaps', 'overlaps?']),
		);

		const isOps = completeAtCaret(
			'```rhizome\n{% query q %}\n.due is^\n{% endquery %}\n```',
			'query-body',
		);
		expect(isOps?.candidates.map((c) => c.label)).toEqual(['is', 'is not']);

		const rightNullOps = completeAtCaret(
			'```rhizome\n{% query q %}\n.due <=?^\n{% endquery %}\n```',
			'query-body',
		);
		expect(rightNullOps?.candidates.map((c) => c.label)).toContain('<=?');

		const nullBothEnum = completeAtCaret(
			'```rhizome\n{% query q %}\ntasks.status ?==? ^\n{% endquery %}\n```',
			'query-body',
		);
		expect(nullBothEnum?.candidates.map((c) => c.insertText)).toContain('"todo"');

		const matchesThresh = completeAtCaret(
			'```rhizome\n{% query q %}\n(.finish ?matches /2027/) ^\n{% endquery %}\n```',
			'query-body',
			{ hasUncertainProperty: (k) => k === 'finish' },
		);
		expect(matchesThresh?.candidates.map((c) => c.label)).toEqual([
			'>= 90%',
			'>= 80%',
			'>= 50%',
		]);
	});
});

describe('Filter/argument colon triggers, open-ended starter hints, multi-line {% rhizome %}, and bidirectional ArgList deduplication', () => {
	it('triggers option lists immediately on filter colon (with leading space when needed) and starter hints on positional-arg filters', () => {
		const rightAfterColon = completeAtCaret(
			'```rhizome\n{{ series | plot:^ }}\n```',
			'template-outer',
		);
		expect(rightAfterColon?.candidates.map((c) => c.label)).toEqual([
			'x:',
			'y:',
			'title:',
			'target:',
			'explain:',
		]);
		expect(rightAfterColon?.candidates[0]?.insertText).toBe(' x: ');

		const tightPrefixAfterColon = completeAtCaret(
			'```rhizome\n{{ series | plot:ti^ }}\n```',
			'template-outer',
		);
		expect(tightPrefixAfterColon?.candidates[0]?.insertText).toBe(' title: ');

		const afterColonSpace = completeAtCaret(
			'```rhizome\n{{ series | plot: ^ }}\n```',
			'template-outer',
		);
		expect(afterColonSpace?.candidates.map((c) => c.label)).toEqual([
			'x:',
			'y:',
			'title:',
			'target:',
			'explain:',
		]);
		expect(afterColonSpace?.candidates[0]?.insertText).toBe('x: ');

		// Multi-line {% rhizome ... %} continuation lines (`| plot:` and indented newline)
		const scriptPipeLine = completeAtCaret(
			'```rhizome\n{% rhizome\n  echo series\n    | plot:^\n%}\n```',
			'rhizome-script',
		);
		expect(scriptPipeLine?.candidates.map((c) => c.label)).toEqual([
			'x:',
			'y:',
			'title:',
			'target:',
			'explain:',
		]);

		const scriptIndentedLine = completeAtCaret(
			'```rhizome\n{% rhizome\n  echo series\n    | plot:\n      ^\n%}\n```',
			'rhizome-script',
		);
		expect(scriptIndentedLine?.candidates.map((c) => c.label)).toEqual([
			'x:',
			'y:',
			'title:',
			'target:',
			'explain:',
		]);

		// Positional-only / positional-first filter starter hints on `:`
		const roundHint = completeAtCaret('```rhizome\n{{ num | round:^ }}\n```', 'template-outer');
		expect(roundHint?.candidates[0]?.insertText).toBe(' 1');
		expect(roundHint?.candidates[0]?.detail?.toLowerCase()).toContain('integer');

		const appendHint = completeAtCaret(
			'```rhizome\n{{ title | append:^ }}\n```',
			'template-outer',
		);
		expect(appendHint?.candidates[0]?.insertText).toBe(' ""');
		expect(appendHint?.candidates[0]?.cursorOffsetInInsert).toBe(2);
	});

	it('triggers closed enums (with leading space when tight) and typed starter values after open-ended argument colons', () => {
		const tightEnum = completeAtCaret(
			'```rhizome\n{{ "hi" | highlight: color:^ }}\n```',
			'template-outer',
		);
		expect(tightEnum?.candidates[0]?.insertText).toBe(' "red"');

		const spacedEnum = completeAtCaret(
			'```rhizome\n{{ "hi" | highlight: color: ^ }}\n```',
			'template-outer',
		);
		expect(spacedEnum?.candidates[0]?.insertText).toBe('"red"');

		// Open-ended text option (`title:`)
		const tightStr = completeAtCaret(
			'```rhizome\n{{ series | plot: title:^ }}\n```',
			'template-outer',
		);
		expect(tightStr?.candidates[0]?.insertText).toBe(' ""');
		expect(tightStr?.candidates[0]?.cursorOffsetInInsert).toBe(2);
		expect(tightStr?.candidates[0]?.detail?.toLowerCase()).toContain('text');

		const spacedStr = completeAtCaret(
			'```rhizome\n{{ series | plot: title: ^ }}\n```',
			'template-outer',
		);
		expect(spacedStr?.candidates[0]?.insertText).toBe('""');
		expect(spacedStr?.candidates[0]?.cursorOffsetInInsert).toBe(1);

		// Open-ended numeric / integer options (`drivers: top:`, `icon: size:`)
		const topNum = completeAtCaret(
			'```rhizome\n{{ items | drivers: top:^ }}\n```',
			'template-outer',
		);
		expect(topNum?.candidates[0]?.insertText).toBe(' 5');
		expect(topNum?.candidates[0]?.detail?.toLowerCase()).toContain('integer');

		// Open-ended temporal / timezone options (`query q, cutoff:`, `prompt date:`, `date: ..., tz:`)
		const cutoffDate = completeAtCaret(
			'```rhizome\n{% query q, cutoff:^ %}\n```',
			'template-outer',
		);
		expect(cutoffDate?.candidates.map((c) => c.label)).toContain('@today');

		const promptDate = completeAtCaret(
			'```rhizome\n{% prompt date:^ %}\n```',
			'template-outer',
		);
		expect(promptDate?.candidates[0]?.insertText).toBe(' @today');

		const tzHint = completeAtCaret(
			'```rhizome\n{{ d | date: "iso", tz:^ }}\n```',
			'template-outer',
		);
		expect(tzHint?.candidates.map((c) => c.label)).toContain('@tz');

		// Open-ended field/expression option (`plot: x:`)
		const exprHint = completeAtCaret(
			'```rhizome\n{{ series | plot: x:^ }}\n```',
			'template-outer',
		);
		expect(exprHint?.candidates[0]?.insertText).toBe(' .');
	});

	it('excludes existing named arguments both before and after the cursor without bleeding across downstream filter stages', () => {
		const beforeComma = completeAtCaret(
			'```rhizome\n{{ series | plot: ^, title: "Pace" }}\n```',
			'template-outer',
		);
		expect(beforeComma?.candidates.map((c) => c.label)).toEqual([
			'x:',
			'y:',
			'target:',
			'explain:',
		]);

		const typedPrefixBeforeExisting = completeAtCaret(
			'```rhizome\n{{ series | plot: t^, title: "Pace" }}\n```',
			'template-outer',
		);
		expect(typedPrefixBeforeExisting?.candidates.map((c) => c.label)).toEqual(['target:']);

		const middleSlot = completeAtCaret(
			'```rhizome\n{{ series | plot: x: .step, ^, title: "Pace" }}\n```',
			'template-outer',
		);
		expect(middleSlot?.candidates.map((c) => c.label)).toEqual(['y:', 'target:', 'explain:']);

		const withoutCommaYet = completeAtCaret(
			'```rhizome\n{{ series | plot: ^ title: "Pace" }}\n```',
			'template-outer',
		);
		expect(withoutCommaYet?.candidates.map((c) => c.label)).toEqual([
			'x:',
			'y:',
			'target:',
			'explain:',
		]);

		// Multi-line {% rhizome ... %} middle slot between preceding and following arguments
		const multiLineScriptMiddle = completeAtCaret(
			'```rhizome\n{% rhizome\n  echo series\n    | plot:\n      x: .step,\n      ^,\n      title: "Pace"\n%}\n```',
			'rhizome-script',
		);
		expect(multiLineScriptMiddle?.candidates.map((c) => c.label)).toEqual([
			'y:',
			'target:',
			'explain:',
		]);

		// Repeatable reducers (`sum:` on `group`) remain available even when present after cursor
		const repeatableReducer = completeAtCaret(
			'```rhizome\n{{ items | group: .kind, ^, sum: .words as total }}\n```',
			'template-outer',
		);
		expect(repeatableReducer?.candidates.map((c) => c.label)).toContain('sum:');

		// Downstream pipeline stage options do NOT suppress upstream stage options
		const downstreamIsolated = completeAtCaret(
			'```rhizome\n{{ items | drivers: t^ | plot: title: "Pace" }}\n```',
			'template-outer',
		);
		expect(downstreamIsolated?.candidates.map((c) => c.label)).toEqual(['top:', 'title:']);
	});
});
