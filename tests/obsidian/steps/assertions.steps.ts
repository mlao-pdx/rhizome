import { expect } from 'vitest';
import { inspectScenarioNoteDom, invokeBddVault, runLiveVaultQuery } from '../bdd-harness';
import { type BddScenarioWorld, type PickleTable, Then, When } from '../gherkin-bridge';

function requireActiveNote(world: BddScenarioWorld): string {
	if (!world.activeNotePath) {
		throw new Error('No scenario note is currently open in the workspace.');
	}
	return world.activeNotePath;
}

function extractSingleColumnValues(table: PickleTable): string[] {
	if (table.rows.length === 0) return [];
	// Support both headerless single-column tables and tables with a single header row (`item` / `value` / `path`).
	const firstCell = table.rows[0]!.cells[0]?.value.trim().toLowerCase() ?? '';
	const hasHeader =
		table.rows.length > 1 &&
		table.rows[0]!.cells.length === 1 &&
		(firstCell === 'item' || firstCell === 'value' || firstCell === 'path');
	const dataRows = hasHeader ? table.rows.slice(1) : table.rows;
	return dataRows.map((row) => (row.cells[0]?.value ?? '').trim());
}

Then('the rendered Rhizome block should list:', async (world, table: PickleTable) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.codeblocks.length).toBeGreaterThan(0);
	const expectedItems = extractSingleColumnValues(table);
	expect(snap.codeblocks[0]!.items).toEqual(expectedItems);
});

Then('the rendered Rhizome block should contain {string}', async (world, expectedText: string) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.codeblocks.length).toBeGreaterThan(0);
	expect(snap.codeblocks[0]!.text).toContain(expectedText);
});

Then(
	'the rendered Rhizome block should not contain {string}',
	async (world, forbiddenText: string) => {
		const snap = await inspectScenarioNoteDom(requireActiveNote(world));
		expect(snap.codeblocks.length).toBeGreaterThan(0);
		expect(snap.codeblocks[0]!.text).not.toContain(forbiddenText);
	},
);

Then('the rendered Rhizome block should have no error callouts', async (world) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.codeblocks.length, `viewText=${snap.viewText}`).toBeGreaterThan(0);
	expect(snap.codeblocks[0]!.hasErrorCallout, snap.codeblocks[0]!.text).toBe(false);
});

Then('the rendered inline expressions should be:', async (world, table: PickleTable) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	const expected = extractSingleColumnValues(table);
	expect(
		snap.inlineOutputs,
		`mode=${snap.activeMode} empty=${JSON.stringify(snap.inlineEmptyBadges)} errors=${JSON.stringify(snap.inlineErrors)} leaked=${JSON.stringify(snap.leakedRawInlineExpressions)} html=${JSON.stringify(snap.modeHtmlSample)}`,
	).toEqual(expected);
});

Then('the rendered inline expression should show {string}', async (world, expectedText: string) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.inlineOutputs).toContain(expectedText);
});

Then('an inline expression error indicator should be shown', async (world) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.inlineErrors.length).toBeGreaterThan(0);
});

Then('no raw inline expression syntax should leak in the view', async (world) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.leakedRawInlineExpressions).toEqual([]);
});

Then('no raw comment or inline property syntax should leak in Reading mode', async (world) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.activeMode).toBe('Reading');
	expect(
		snap.leakedReadingCommentSyntax,
		`leaked=${JSON.stringify(snap.leakedReadingCommentSyntax)} prose=${JSON.stringify(snap.readingProseText)}`,
	).toEqual([]);
});

Then('the Reading mode prose should contain {string}', async (world, expectedText: string) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.activeMode).toBe('Reading');
	expect(snap.readingProseText).toContain(expectedText);
});

Then('the Reading mode prose should not contain {string}', async (world, forbiddenText: string) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.activeMode).toBe('Reading');
	expect(snap.readingProseText).not.toContain(forbiddenText);
});

Then('the rendered code spans should include {string}', async (world, expectedCode: string) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.activeMode).toBe('Reading');
	expect(snap.readingCodeTexts).toContain(expectedCode);
});

When('I query notes matching {string}', async (world, query: string) => {
	const res = await runLiveVaultQuery(query);
	world.lastQueryMatches = res.matchedPaths;
});

Then('the query matches should be:', (world, table: PickleTable) => {
	const expected = extractSingleColumnValues(table);
	expect(world.lastQueryMatches).toEqual(expected);
});

Then('the query matches should be empty', (world) => {
	expect(world.lastQueryMatches).toEqual([]);
});

Then('the note {string} should exist on disk', async (_world, notePath: string) => {
	const res = await invokeBddVault({ action: 'readNote', path: notePath });
	expect(res.exists).toBe(true);
});
