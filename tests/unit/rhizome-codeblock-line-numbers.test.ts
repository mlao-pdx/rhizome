import { EditorState, type Range, StateField, Text } from '@codemirror/state';
import { Decoration, type DecorationSet, type EditorView } from '@codemirror/view';
import type { App } from 'obsidian';
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

vi.mock('obsidian', () => import('../support/mock-obsidian-app'));

import { findRhizomeCodeBlocks } from '../../src/adapters/codemirror/rhizome-code-blocks';
import {
	appendCodeBlockLineNumberDecorations,
	type CodeBlockLineNumberHostOptions,
} from '../../src/adapters/codemirror/rhizome-codeblock-line-numbers';
import { createRhizomeEditorExtension } from '../../src/adapters/codemirror/rhizome-editor-extension';
import { ExportGraph } from '../../src/adapters/export-graph';
import { scanNoteExportedCodeblocks } from '../../src/core/scanner';
import { initEngineConfig } from '../../src/core/search';
import {
	analyzeRhizomeCodeBlock,
	formatTemplateDiagnosticsMarkdown,
	parseRhizomeTemplatePass1,
} from '../../src/core/templates';
import { createFakeTFile } from '../helpers/obsidian-fakes';
import { createMockApp, editorInfoField } from '../support/mock-obsidian-app';

const PINNED_REF_MS = Date.parse('2026-10-22T15:30:00.000Z');
const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: { score: 'number' } });
if (!cfgRes.ok) throw new Error('Expected valid engine config');
const ENGINE_CFG = cfgRes.config;

interface LineDecoSnapshot {
	readonly docLine: number;
	readonly text: string;
	readonly rhizomeLine: string;
	readonly classes: readonly string[];
}

function collectLineNumberSnapshots(
	docText: string,
	visibleRanges?: ReadonlyArray<{ readonly from: number; readonly to: number }>,
	hostOptions?: CodeBlockLineNumberHostOptions,
): LineDecoSnapshot[] {
	const doc = Text.of(docText.split('\n'));
	const winFrom = visibleRanges && visibleRanges.length > 0 ? visibleRanges[0]!.from : 0;
	const winTo =
		visibleRanges && visibleRanges.length > 0
			? visibleRanges[visibleRanges.length - 1]!.to
			: doc.length;
	const blocks = findRhizomeCodeBlocks(doc, winFrom, winTo, '.obsidian');
	const diagnosticsByBlock = blocks.map(
		(b) => analyzeRhizomeCodeBlock(b.source, ENGINE_CFG, PINNED_REF_MS).diagnostics,
	);
	const ranges: Array<Range<Decoration>> = [];
	appendCodeBlockLineNumberDecorations(
		doc,
		blocks,
		diagnosticsByBlock,
		visibleRanges ?? [{ from: 0, to: doc.length }],
		ranges,
		hostOptions,
	);
	const decoSet = Decoration.set(ranges, true);
	const out: LineDecoSnapshot[] = [];
	decoSet.between(0, doc.length, (from, to, value) => {
		if (from !== to) return;
		const spec = value.spec as {
			class?: string;
			attributes?: Record<string, string>;
		};
		const rhizomeLine = spec.attributes?.['data-rhizome-line'];
		if (typeof rhizomeLine !== 'string') return;
		const line = doc.lineAt(from);
		out.push({
			docLine: line.number,
			text: line.text,
			rhizomeLine,
			classes: (spec.class ?? '').split(/\s+/).filter(Boolean),
		});
	});
	return out;
}

describe('rhizome & rhizome-sample CM6 codeblock line numbers', () => {
	it('numbers body lines 1..N across rhizome and rhizome-sample blocks while excluding fences, prose, and non-Rhizome codeblocks', () => {
		const docText = [
			'---',
			'title: Demo',
			'---',
			'# Heading',
			'',
			'```js',
			'const ignored = 1;',
			'```',
			'',
			'```rhizome',
			'{% assign 1 as alpha %}',
			'{{ alpha }}',
			'```',
			'',
			'~~~rhizome-sample from "Projects/Atlas"',
			'{% query items %}',
			'  .status == "active"',
			'{% endquery %}',
			'{{ query.items | size }}',
			'~~~',
			'',
			'````markdown',
			'```rhizome',
			'ignored nested example',
			'```',
			'````',
		].join('\n');

		const snaps = collectLineNumberSnapshots(docText);
		expect(snaps).toEqual([
			{
				docLine: 11,
				text: '{% assign 1 as alpha %}',
				rhizomeLine: '1',
				classes: ['cm-rhizome-codeblock-line'],
			},
			{
				docLine: 12,
				text: '{{ alpha }}',
				rhizomeLine: '2',
				classes: ['cm-rhizome-codeblock-line'],
			},
			{
				docLine: 16,
				text: '{% query items %}',
				rhizomeLine: '1',
				classes: ['cm-rhizome-codeblock-line'],
			},
			{
				docLine: 17,
				text: '  .status == "active"',
				rhizomeLine: '2',
				classes: ['cm-rhizome-codeblock-line'],
			},
			{
				docLine: 18,
				text: '{% endquery %}',
				rhizomeLine: '3',
				classes: ['cm-rhizome-codeblock-line'],
			},
			{
				docLine: 19,
				text: '{{ query.items | size }}',
				rhizomeLine: '4',
				classes: ['cm-rhizome-codeblock-line'],
			},
		]);
	});

	it('handles empty closed codeblocks (0 numbered lines), blank body lines (1 numbered line), and unclosed fences', () => {
		// 1. Immediately closed fence: zero body lines
		expect(collectLineNumberSnapshots(['```rhizome', '```'].join('\n'))).toEqual([]);

		// 2. Single blank line inside closed fence: line 1 numbered
		expect(collectLineNumberSnapshots(['```rhizome-sample', '', '```'].join('\n'))).toEqual([
			{
				docLine: 2,
				text: '',
				rhizomeLine: '1',
				classes: ['cm-rhizome-codeblock-line'],
			},
		]);

		// 3. Unclosed fence at EOF: body lines numbered through EOF, opening fence excluded
		expect(
			collectLineNumberSnapshots(['```rhizome-sample', 'first', 'second'].join('\n')),
		).toEqual([
			{
				docLine: 2,
				text: 'first',
				rhizomeLine: '1',
				classes: ['cm-rhizome-codeblock-line'],
			},
			{
				docLine: 3,
				text: 'second',
				rhizomeLine: '2',
				classes: ['cm-rhizome-codeblock-line'],
			},
		]);

		// 4. Opening fence alone on last line of document with no trailing newline
		expect(collectLineNumberSnapshots('```rhizome')).toEqual([]);
	});

	it('matches 1-based line numbers reported in TemplateDiagnostic callouts and tints error, warning, and hint lines accurately', () => {
		const bodyLines = [
			'{% query tasks %}', // line 1
			'  .status != "done"', // line 2: HINT_PROP_NEQ_EXISTENCE -> warning tint
			'  and (file.name == "a" and file.name == "b")', // line 3: WARN_SINGLE_VALUE_CONTRADICTION -> warning tint
			'  and (.score != 0 and .score == "bad-num")', // line 4: ERROR_TYPE_MISMATCH + hint -> error wins over warning/hint!
			'{% endquery %}', // line 5: clean
			'{{ query.tasks | unknown_filter_xyz }}', // line 6: TEMPLATE_SYNTAX_ERROR -> error tint
		];
		const blockSource = bodyLines.join('\n');
		const docText = ['# Note Title', '', '```rhizome-sample', blockSource, '```'].join('\n');

		// Verify Pass-1 diagnostic callout line number for line 6 matches data-rhizome-line="6"
		const parsed = parseRhizomeTemplatePass1(blockSource);
		const syntaxErr = parsed.env.diagnostics.find((d) => d.code === 'TEMPLATE_SYNTAX_ERROR');
		expect(syntaxErr?.span?.startLine).toBe(6);
		const formattedMd = formatTemplateDiagnosticsMarkdown(blockSource, parsed.env.diagnostics);
		expect(formattedMd).toContain('(line 6, column ');

		const snaps = collectLineNumberSnapshots(docText);
		expect(snaps.map((s) => ({ line: s.rhizomeLine, classes: s.classes }))).toEqual([
			{ line: '1', classes: ['cm-rhizome-codeblock-line'] },
			{
				line: '2',
				classes: ['cm-rhizome-codeblock-line', 'cm-rhizome-codeblock-line-warning'],
			},
			{
				line: '3',
				classes: ['cm-rhizome-codeblock-line', 'cm-rhizome-codeblock-line-warning'],
			},
			{
				line: '4',
				classes: ['cm-rhizome-codeblock-line', 'cm-rhizome-codeblock-line-error'],
			},
			{ line: '5', classes: ['cm-rhizome-codeblock-line'] },
			{
				line: '6',
				classes: ['cm-rhizome-codeblock-line', 'cm-rhizome-codeblock-line-error'],
			},
		]);
	});

	it('tints lines with live ExportGraph clash warnings and adds wide-gutter class at >= 100 lines while preserving exact numbers under CM6 viewport virtualization', () => {
		const graph = new ExportGraph();
		graph.upsertNote(
			'Other.md',
			scanNoteExportedCodeblocks('```rhizome\n{% export 1 as shared.metric %}\n```'),
		);

		const manyLines = Array.from({ length: 105 }, (_, idx) =>
			idx === 99 ? '{% export 2 as shared.metric %}' : `line ${idx + 1}`,
		);
		const docText = ['# Long Block', '```rhizome', ...manyLines, '```'].join('\n');
		const doc = Text.of(docText.split('\n'));

		// Simulate CM6 virtualized viewport showing only body lines 98..102 (opening fence is scrolled far above viewport!)
		const visStart = doc.line(2 + 98).from;
		const visEnd = doc.line(2 + 102).to;
		const snaps = collectLineNumberSnapshots(docText, [{ from: visStart, to: visEnd }], {
			hostPath: 'Current.md',
			exportGraph: graph,
		});

		expect(snaps.map((s) => ({ line: s.rhizomeLine, classes: s.classes }))).toEqual([
			{
				line: '98',
				classes: ['cm-rhizome-codeblock-line', 'cm-rhizome-codeblock-line-wide'],
			},
			{
				line: '99',
				classes: ['cm-rhizome-codeblock-line', 'cm-rhizome-codeblock-line-wide'],
			},
			{
				line: '100',
				classes: [
					'cm-rhizome-codeblock-line',
					'cm-rhizome-codeblock-line-wide',
					'cm-rhizome-codeblock-line-warning',
				],
			},
			{
				line: '101',
				classes: ['cm-rhizome-codeblock-line', 'cm-rhizome-codeblock-line-wide'],
			},
			{
				line: '102',
				classes: ['cm-rhizome-codeblock-line', 'cm-rhizome-codeblock-line-wide'],
			},
		]);
	});

	it('preserves intra-note export clash warning tints when the clashing sibling rhizome block is scrolled off-screen and caches export-graph scans across viewport updates', () => {
		const graph = new ExportGraph();
		const getAllOwnersSpy = vi.spyOn(graph, 'getAllOwnersByPath');

		const docText = [
			'# First Section',
			'```rhizome',
			'{% export 1 as dup.metric %}',
			'```',
			...Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1}`),
			'# Second Section',
			'```rhizome',
			'{% export 2 as dup.metric %}',
			'```',
		].join('\n');
		const doc = Text.of(docText.split('\n'));

		// Viewport shows ONLY the second rhizome block near the bottom (the first block on line 2..4 is scrolled completely off-screen)
		const secondBlockOpenLine = 46;
		const visRange1 = [{ from: doc.line(secondBlockOpenLine).from, to: doc.length }];
		const blocksVis1 = findRhizomeCodeBlocks(
			doc,
			visRange1[0]!.from,
			visRange1[0]!.to,
			'.obsidian',
		);
		expect(blocksVis1).toHaveLength(1);

		const ranges1: Array<Range<Decoration>> = [];
		appendCodeBlockLineNumberDecorations(
			doc,
			blocksVis1,
			blocksVis1.map(
				(b) => analyzeRhizomeCodeBlock(b.source, ENGINE_CFG, PINNED_REF_MS).diagnostics,
			),
			visRange1,
			ranges1,
			{ hostPath: '  IntraClash.md  ', exportGraph: graph },
		);

		const snaps1: Array<{ line: string; cls: string }> = [];
		Decoration.set(ranges1, true).between(0, doc.length, (_from, _to, val) => {
			const spec = val.spec as { class?: string; attributes?: Record<string, string> };
			if (spec.attributes?.['data-rhizome-line']) {
				snaps1.push({ line: spec.attributes['data-rhizome-line'], cls: spec.class ?? '' });
			}
		});
		expect(snaps1).toEqual([
			{
				line: '1',
				cls: 'cm-rhizome-codeblock-line cm-rhizome-codeblock-line-warning',
			},
		]);

		const callsAfterFirst = getAllOwnersSpy.mock.calls.length;

		// Subsequent pure scroll update on the SAME immutable `doc` (`Text`) must hit the memoized export-warning lines with 0 additional ExportGraph scans
		const visRange2 = [{ from: 0, to: doc.line(5).to }];
		const blocksVis2 = findRhizomeCodeBlocks(
			doc,
			visRange2[0]!.from,
			visRange2[0]!.to,
			'.obsidian',
		);
		const ranges2: Array<Range<Decoration>> = [];
		appendCodeBlockLineNumberDecorations(
			doc,
			blocksVis2,
			blocksVis2.map(
				(b) => analyzeRhizomeCodeBlock(b.source, ENGINE_CFG, PINNED_REF_MS).diagnostics,
			),
			visRange2,
			ranges2,
			{ hostPath: 'IntraClash.md', exportGraph: graph },
		);
		expect(getAllOwnersSpy.mock.calls.length).toBe(callsAfterFirst);
	});

	it('coexists sorted with token mark decorations inside createRhizomeEditorExtension without RangeSet ordering errors', () => {
		const hostFile = createFakeTFile('Notes/Workbench.md');
		const app = createMockApp({ files: [hostFile] }) as App;
		const docText = [
			'# Workbench',
			'',
			'```rhizome-sample',
			'{% query q %}',
			'  .status != "archived"',
			'{% endquery %}',
			'{{ query.q | bad_filter }}',
			'```',
		].join('\n');

		const ext = createRhizomeEditorExtension(app);
		const state = EditorState.create({
			doc: docText,
			extensions: [editorInfoField.init(() => ({ file: hostFile })), ext],
		});

		const flat = (ext as unknown[]).flat(Infinity) as Array<{
			create?: (view: EditorView) => { decorations?: DecorationSet; destroy?: () => void };
		}>;
		const viewPlugins = flat.filter(
			(item) => item && !(item instanceof StateField) && typeof item.create === 'function',
		);
		const fakeView = {
			state,
			visibleRanges: [{ from: 0, to: state.doc.length }],
		} as unknown as EditorView;

		const lineNumbers: Array<{ line: string; cls: string }> = [];
		let tokenMarkCount = 0;

		for (const vp of viewPlugins) {
			const inst = vp.create!(fakeView);
			inst.decorations?.between(0, state.doc.length, (from, to, val) => {
				const spec = val.spec as {
					class?: string;
					attributes?: Record<string, string>;
				};
				if (from === to && spec.attributes?.['data-rhizome-line']) {
					lineNumbers.push({
						line: spec.attributes['data-rhizome-line'],
						cls: spec.class ?? '',
					});
				} else if (to > from && spec.class?.startsWith('cm-rhizome-tok-')) {
					tokenMarkCount++;
				}
			});
			inst.destroy?.();
		}

		expect(tokenMarkCount).toBeGreaterThan(0);
		expect(lineNumbers).toEqual([
			{ line: '1', cls: 'cm-rhizome-codeblock-line' },
			{
				line: '2',
				cls: 'cm-rhizome-codeblock-line cm-rhizome-codeblock-line-warning',
			},
			{ line: '3', cls: 'cm-rhizome-codeblock-line' },
			{
				line: '4',
				cls: 'cm-rhizome-codeblock-line cm-rhizome-codeblock-line-error',
			},
		]);
	});

	it('property: virtualized viewport slices always assign the exact same 1-based line numbers and severity classes as full-document rendering', () => {
		const lineArb = fc.constantFrom(
			'plain text',
			'{% assign 1 as x %}',
			'{{ x | nope_filter }}',
			'{% query q %}\n  .status != "done"\n{% endquery %}',
			'',
		);
		fc.assert(
			fc.property(
				fc.array(fc.stringMatching(/^[a-zA-Z0-9 #_-]{0,20}$/), {
					minLength: 0,
					maxLength: 5,
				}),
				fc.constantFrom('rhizome', 'rhizome-sample'),
				fc.array(lineArb, { minLength: 1, maxLength: 15 }),
				fc.boolean(),
				fc.nat(20),
				fc.nat(20),
				(prosePrefix, flavor, rawItems, isClosed, rawStartIdx, rawLen) => {
					const bodyText = rawItems.join('\n');
					const docLines = [
						...prosePrefix,
						`\`\`\`${flavor}`,
						...bodyText.split('\n'),
						...(isClosed ? ['```'] : []),
					];
					const docText = docLines.join('\n');
					const doc = Text.of(docLines);

					const fullSnaps = collectLineNumberSnapshots(docText);
					const startLineNo = (rawStartIdx % doc.lines) + 1;
					const endLineNo = Math.min(doc.lines, startLineNo + (rawLen % doc.lines));
					const winFrom = doc.line(startLineNo).from;
					const winTo = doc.line(endLineNo).to;

					const slicedSnaps = collectLineNumberSnapshots(docText, [
						{ from: winFrom, to: winTo },
					]);
					const expectedSlice = fullSnaps.filter(
						(s) => s.docLine >= startLineNo && s.docLine <= endLineNo,
					);
					expect(slicedSnaps).toEqual(expectedSlice);
				},
			),
			{ numRuns: 100 },
		);
	});
});
