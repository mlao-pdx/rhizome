import { forEachDiagnostic, setDiagnostics } from '@codemirror/lint';
import { EditorState, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { findRhizomeCodeBlocks } from '../../src/adapters/codemirror/rhizome-code-blocks';
import { buildRhizomeLintDiagnostics } from '../../src/adapters/codemirror/rhizome-lint';
import { initEngineConfig } from '../../src/core/search';
import {
	analyzeRhizomeCodeBlock,
	type CodeBlockAnalysis,
	type CodeBlockDiagnosticSpan,
} from '../../src/core/templates';

const PINNED_REF_MS = Date.parse('2026-10-22T15:30:00.000Z');

const cfgRes = initEngineConfig({ timeZone: 'UTC', propertyTypes: {} });
if (!cfgRes.ok) throw new Error('Expected valid config');
const config = cfgRes.config;

function analysisWith(diagnostics: CodeBlockDiagnosticSpan[]): CodeBlockAnalysis {
	return { tokens: [], queries: [], diagnostics };
}

function diagnosticSpan(
	startOffset: number,
	endOffset: number,
	issue = 'test issue',
): CodeBlockDiagnosticSpan {
	return {
		startOffset,
		endOffset,
		code: 'ERROR_UNKNOWN_SCOPE',
		severity: 'error',
		issue,
		hint: null,
		span: { startOffset, endOffset, startLine: 1, startColumn: 1 },
	};
}

describe('buildRhizomeLintDiagnostics', () => {
	it('positions a real invalid-query diagnostic at its absolute document offset', () => {
		const docText = [
			'# Heading',
			'',
			'```rhizome',
			'{% query tasks %}',
			'unknown_scope:val .score == "not-a-number"',
			'{% endquery %}',
			'```',
		].join('\n');
		const doc = Text.of(docText.split('\n'));
		const [block] = findRhizomeCodeBlocks(doc);
		expect(block).toBeDefined();

		const analysis = analyzeRhizomeCodeBlock(block!.source, config, PINNED_REF_MS);
		const unknownScope = analysis.diagnostics.find((d) => d.code === 'ERROR_UNKNOWN_SCOPE');
		expect(unknownScope).toBeDefined();
		expect(docText.slice(block!.bodyFrom + unknownScope!.startOffset)).toMatch(
			/^unknown_scope/,
		);

		const diagnostics = buildRhizomeLintDiagnostics(doc, () => analysis);
		const lintDiag = diagnostics.find(
			(d) => d.from === block!.bodyFrom + unknownScope!.startOffset,
		);
		expect(lintDiag).toBeDefined();
		expect(lintDiag!.to).toBe(block!.bodyFrom + unknownScope!.endOffset);
		expect(lintDiag!.severity).toBe(unknownScope!.severity);
		expect(lintDiag!.message).toBe(unknownScope!.issue);
		expect(lintDiag!.source).toBe('rhizome');
	});

	it('ignores non-rhizome fences', () => {
		const docText = ['```js', 'console.log(1);', '```'].join('\n');
		const doc = Text.of(docText.split('\n'));

		const diagnostics = buildRhizomeLintDiagnostics(doc, () =>
			analysisWith([diagnosticSpan(0, 5)]),
		);

		expect(diagnostics).toEqual([]);
	});

	it('clamps an overlong diagnostic to the end of the document', () => {
		const docText = ['```rhizome', 'x'].join('\n');
		const doc = Text.of(docText.split('\n'));
		const [block] = findRhizomeCodeBlocks(doc);
		expect(block).toBeDefined();

		const diagnostics = buildRhizomeLintDiagnostics(doc, () =>
			analysisWith([diagnosticSpan(0, 999)]),
		);

		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0]!.from).toBe(block!.bodyFrom);
		expect(diagnostics[0]!.to).toBe(doc.length);
	});

	it('widens a zero-width span to one character', () => {
		const docText = ['```rhizome', 'abc', '```'].join('\n');
		const doc = Text.of(docText.split('\n'));
		const [block] = findRhizomeCodeBlocks(doc);
		expect(block).toBeDefined();

		const diagnostics = buildRhizomeLintDiagnostics(doc, () =>
			analysisWith([diagnosticSpan(1, 1)]),
		);

		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0]!.from).toBe(block!.bodyFrom + 1);
		expect(diagnostics[0]!.to).toBe(block!.bodyFrom + 2);
	});

	it('skips a zero-width span that sits at the end of the document', () => {
		const docText = ['```rhizome', 'abc'].join('\n');
		const doc = Text.of(docText.split('\n'));

		const diagnostics = buildRhizomeLintDiagnostics(doc, () =>
			analysisWith([diagnosticSpan(3, 3)]),
		);

		expect(diagnostics).toEqual([]);
	});

	it('surfaces opening fence tabMode syntax errors at exact fence offsets', () => {
		const docText = ['# Heading', '', '```rhizome invalid-mode', 'hello', '```'].join('\n');
		const doc = Text.of(docText.split('\n'));

		const diagnostics = buildRhizomeLintDiagnostics(doc, () => analysisWith([]));
		expect(diagnostics).toHaveLength(1);
		expect(docText.slice(diagnostics[0]!.from, diagnostics[0]!.to)).toBe('invalid-mode');
		expect(diagnostics[0]!.severity).toBe('error');
		expect(diagnostics[0]!.message).toContain("Unrecognized fence option 'invalid-mode'");
	});

	it('lints partial and layout files for 0 blocks (including empty {0, 0}), 2+ blocks, unclosed fences, non-duplicated fenceInfoError, "001" opt-out, and custom rhizomeFolder while leaving templates/ untouched', () => {
		// 1. Empty 0-block partial emits { from: 0, to: 0 } and survives @codemirror/lint setDiagnostics + forEachDiagnostic
		const emptyDoc = Text.empty;
		const emptyDiags = buildRhizomeLintDiagnostics(
			emptyDoc,
			() => analysisWith([]),
			'.obsidian',
			{ hostPath: '◊Rhizome/partials/empty.md' },
		);
		expect(emptyDiags).toHaveLength(1);
		expect(emptyDiags[0]).toMatchObject({
			from: 0,
			to: 0,
			severity: 'error',
			source: 'rhizome',
		});
		let baseState = EditorState.create({ doc: '' });
		baseState = baseState.update(setDiagnostics(baseState, emptyDiags)).state;
		const collectedFromCm6: Array<{ from: number; to: number; message: string }> = [];
		forEachDiagnostic(baseState, (d, from, to) => {
			collectedFromCm6.push({ from, to, message: d.message });
		});
		expect(collectedFromCm6).toHaveLength(1);
		expect(collectedFromCm6[0]).toMatchObject({ from: 0, to: 0 });

		// 2. Non-empty 0-block layout with YAML frontmatter underlines first non-blank content line after frontmatter
		const proseText = ['---', 'title: Layout Doc', '---', '', '# Missing Fence'].join('\n');
		const proseDiags = buildRhizomeLintDiagnostics(
			Text.of(proseText.split('\n')),
			() => analysisWith([]),
			'.obsidian',
			{
				hostPath: 'Test/_rhizome/layouts/shell.md',
				folderConfig: { rhizomeFolder: 'Test/_rhizome' },
			},
		);
		expect(proseDiags).toHaveLength(1);
		expect(proseText.slice(proseDiags[0]!.from, proseDiags[0]!.to)).toBe('# Missing Fence');

		// 3. 2+ blocks underlines the second opening fence line
		const twoBlocksText = [
			'```rhizome',
			'{{ 1 }}',
			'```',
			'',
			'```rhizome-sample',
			'{{ 2 }}',
			'```',
		].join('\n');
		const twoDiags = buildRhizomeLintDiagnostics(
			Text.of(twoBlocksText.split('\n')),
			() => analysisWith([]),
			'.obsidian',
			{ hostPath: '◊Rhizome/partials/multi.md' },
		);
		expect(twoDiags).toHaveLength(1);
		expect(twoBlocksText.slice(twoDiags[0]!.from, twoDiags[0]!.to)).toBe('```rhizome-sample');

		// 4. Unclosed fence underlines the unclosed opening fence line
		const unclosedText = ['# Header', '```rhizome', '{{ 1 }}'].join('\n');
		const unclosedDiags = buildRhizomeLintDiagnostics(
			Text.of(unclosedText.split('\n')),
			() => analysisWith([]),
			'.obsidian',
			{ hostPath: '◊Rhizome/partials/unclosed.md' },
		);
		expect(unclosedDiags).toHaveLength(1);
		expect(unclosedText.slice(unclosedDiags[0]!.from, unclosedDiags[0]!.to)).toBe('```rhizome');

		// 5. Invalid fence option on a partial emits exactly 1 diagnostic (no duplicate)
		const badFenceText = ['```rhizome bogus', '{{ 1 }}', '```'].join('\n');
		const badFenceDiags = buildRhizomeLintDiagnostics(
			Text.of(badFenceText.split('\n')),
			() => analysisWith([]),
			'.obsidian',
			{ hostPath: '◊Rhizome/partials/bad-opt.md' },
		);
		expect(badFenceDiags).toHaveLength(1);
		expect(badFenceText.slice(badFenceDiags[0]!.from, badFenceDiags[0]!.to)).toBe('bogus');

		// 6. ◊Rhizome "001" frontmatter suppresses partial/layout contract lint (including BOM + '...' YAML closer)
		const optOutText = [
			'\uFEFF---  ',
			'◊Rhizome:',
			'  "001": Do not index or query.',
			'... ',
			'Unfenced archive note',
		].join('\n');
		const optOutDiags = buildRhizomeLintDiagnostics(
			Text.of(optOutText.split('\n')),
			() => analysisWith([]),
			'.obsidian',
			{ hostPath: '◊Rhizome/partials/archived.md' },
		);
		expect(optOutDiags).toEqual([]);

		// 7. templates/ allows both 0 blocks and 2+ blocks without partial/layout errors
		expect(
			buildRhizomeLintDiagnostics(emptyDoc, () => analysisWith([]), '.obsidian', {
				hostPath: '◊Rhizome/templates/empty-tpl.md',
			}),
		).toEqual([]);
		expect(
			buildRhizomeLintDiagnostics(
				Text.of(twoBlocksText.split('\n')),
				() => analysisWith([]),
				'.obsidian',
				{ hostPath: '◊Rhizome/templates/multi-tpl.md' },
			),
		).toEqual([]);
	});
});
