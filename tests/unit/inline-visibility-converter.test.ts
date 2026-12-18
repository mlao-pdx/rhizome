import { describe, expect, it } from 'vitest';
import {
	computeVisibilityCycleEdit,
	parseInlineDocument,
	type VisibilityCycleEdit,
} from '../../src/core/scanner';

function applyEdit(
	markdown: string,
	edit: VisibilityCycleEdit | null,
): {
	readonly text: string;
	readonly cursor: number;
} {
	expect(edit).not.toBeNull();
	const updated = markdown.slice(0, edit!.from) + edit!.insert + markdown.slice(edit!.to);
	return { text: updated, cursor: edit!.cursorOffset };
}

function stepCycle(
	markdown: string,
	cursor: number,
): { readonly text: string; readonly cursor: number } {
	const parsed = parseInlineDocument(markdown);
	const edit = computeVisibilityCycleEdit(markdown, parsed, cursor, cursor);
	return applyEdit(markdown, edit);
}

describe('computeVisibilityCycleEdit (inline properties and PositionMarkers)', () => {
	it('cycles . -> ! -> ~ -> . losslessly and escapes/unescapes parentheses across . / ! <-> ~', () => {
		const start = 'Budget: %%.Cost (USD) > Q1 (Est):: 250 #finance%%.';
		const s1 = stepCycle(start, 10);
		expect(s1.text).toBe('Budget: %%!Cost (USD) > Q1 (Est):: 250 #finance%%.');

		const s2 = stepCycle(s1.text, s1.cursor);
		expect(s2.text).toBe('Budget: %%~Cost \\(USD\\) > Q1 \\(Est\\)::%%250 #finance%%%%.');
		expect(parseInlineDocument(s2.text).properties[0]?.entries).toEqual([
			{ key: 'Cost (USD)', contexts: ['Q1 (Est)'] },
		]);

		const s3 = stepCycle(s2.text, s2.cursor);
		expect(s3.text).toBe(start);
	});

	it('skips ~ when any key or context contains literal | so conversion stays lossless', () => {
		const start = 'Status: %%.bddBang | Flag > A | B:: ready%%';
		const s1 = stepCycle(start, 12);
		expect(s1.text).toBe('Status: %%!bddBang | Flag > A | B:: ready%%');

		const s2 = stepCycle(s1.text, s1.cursor);
		expect(s2.text).toBe(start);
		expect(parseInlineDocument(s2.text).properties[0]?.entries).toEqual([
			{ key: 'bddBang | Flag', contexts: ['A | B'] },
		]);
	});

	it('converts bare list properties into ~ (preserving leading - ) and falls back to . when | is present', () => {
		const bare = '- Author (Lead):: Ursula K. Le Guin';
		const s1 = stepCycle(bare, 0);
		expect(s1.text).toBe('- %%~Author \\(Lead\\)::%%Ursula K. Le Guin%%%%');

		const s2 = stepCycle(s1.text, s1.cursor);
		expect(s2.text).toBe('- %%.Author (Lead):: Ursula K. Le Guin%%');

		const bareWithPipe = '- A | B:: 42';
		const pipeStep = stepCycle(bareWithPipe, 4);
		expect(pipeStep.text).toBe('- %%.A | B:: 42%%');
	});

	it('expands multi-entry ~ headers cleanly into adjacent . properties without leaking Reading-mode spaces', () => {
		const pair = 'Score: %%~rating > (book | author)::%%4.5 #review%%%%!';
		const expanded = stepCycle(pair, 10);
		expect(expanded.text).toBe(
			'Score: %%.rating > book:: 4.5 #review%%%%.rating > author:: 4.5 #review%%!',
		);
		const parsed = parseInlineDocument(expanded.text);
		expect(parsed.failures).toEqual([]);
		expect(parsed.properties.map((p) => p.entries)).toEqual([
			[{ key: 'rating', contexts: ['book'] }],
			[{ key: 'rating', contexts: ['author'] }],
		]);
	});

	it('guards trailing % and odd backslashes when converting bare, single, and pair values', () => {
		const barePct = '- progress:: 50%';
		const toPair = stepCycle(barePct, 2);
		expect(toPair.text).toBe('- %%~progress::%%50% %%%%');
		expect(parseInlineDocument(toPair.text).properties[0]?.rawContent).toBe('50% ');

		const toDot = stepCycle(toPair.text, toPair.cursor);
		expect(toDot.text).toBe('- %%.progress:: 50% %%');
		expect(parseInlineDocument(toDot.text).failures).toEqual([]);

		const bareBackslash = '- root:: C:\\';
		const bsPair = stepCycle(bareBackslash, 2);
		expect(bsPair.text).toBe('- %%~root::%%C:\\ %%%%');
		expect(parseInlineDocument(bsPair.text).properties[0]?.rawContent).toBe('C:\\ ');
	});

	it('cycles standalone PositionMarkers plain -> . -> ! -> plain while preserving indentation and explanation', () => {
		const start = '  %% ◊prepend — newest entries first %%';
		const s1 = stepCycle(start, 5);
		expect(s1.text).toBe('  %%. ◊prepend — newest entries first %%');

		const s2 = stepCycle(s1.text, s1.cursor);
		expect(s2.text).toBe('  %%! ◊prepend — newest entries first %%');

		const s3 = stepCycle(s2.text, s2.cursor);
		expect(s3.text).toBe(start);
	});

	it('returns null on plain prose, Dataview properties, or multi-item selections', () => {
		const doc = 'Plain text and [dv:: 1] and %%.a:: 1%% %%.b:: 2%%';
		const parsed = parseInlineDocument(doc);
		expect(computeVisibilityCycleEdit(doc, parsed, 2, 2)).toBeNull();
		expect(computeVisibilityCycleEdit(doc, parsed, 17, 17)).toBeNull();
		expect(computeVisibilityCycleEdit(doc, parsed, 28, 49)).toBeNull();
	});
});
