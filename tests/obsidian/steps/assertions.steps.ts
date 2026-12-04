import { expect } from 'vitest';
import {
	inspectScenarioEditor,
	inspectScenarioNoteDom,
	inspectScenarioOverlays,
	invokeBddVault,
	runLiveVaultQuery,
} from '../bdd-harness';
import { type BddScenarioWorld, type PickleTable, Then, When } from '../gherkin-bridge';

function requireActiveNote(world: BddScenarioWorld): string {
	if (!world.activeNotePath) {
		throw new Error('No scenario note is currently open in the workspace.');
	}
	return world.activeNotePath;
}

function extractSingleColumnValues(table: PickleTable): string[] {
	if (table.rows.length === 0) return [];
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

Then('the rendered Rhizome block should show a crash quarantine callout', async (world) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.codeblocks.length).toBeGreaterThan(0);
	expect(snap.codeblocks[0]!.hasQuarantineCallout).toBe(true);
	expect(snap.codeblocks[0]!.hasRetryButton).toBe(true);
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

Then('the inline suggestion popup should be open', async () => {
	const overlays = await inspectScenarioOverlays();
	expect(overlays.suggest.isOpen).toBe(true);
	expect(overlays.suggest.items.some((item) => item.includes('Inline expression'))).toBe(true);
});

Then('the inline suggestion popup should be closed', async () => {
	const overlays = await inspectScenarioOverlays();
	expect(overlays.suggest.isOpen).toBe(false);
});

Then(
	'Live Preview should mount {int} inline expression widget(s)',
	async (world, count: number) => {
		const res = await inspectScenarioEditor(requireActiveNote(world));
		expect(res.activeMode).toBe('Live Preview');
		expect(res.cm6.replacedInlineWidgets.length).toBe(count);
	},
);

Then(
	'Live Preview should reveal raw inline expression {string}',
	async (world, expectedRaw: string) => {
		const res = await inspectScenarioEditor(requireActiveNote(world));
		expect(res.activeMode).toBe('Live Preview');
		expect(res.cm6.revealedInlineSources.some((src) => src.includes(expectedRaw))).toBe(true);
	},
);

Then(
	'the editor should report a Rhizome lint error with code {string}',
	async (world, expectedCode: string) => {
		const res = await inspectScenarioEditor(requireActiveNote(world));
		expect(
			res.cm6.diagnostics.some((d) => d.severity === 'error' && d.code === expectedCode),
			`diagnostics=${JSON.stringify(res.cm6.diagnostics)}`,
		).toBe(true);
	},
);

Then('the editor should have no Rhizome lint diagnostics', async (world) => {
	const res = await inspectScenarioEditor(requireActiveNote(world));
	const rhizomeDiags = res.cm6.diagnostics.filter((d) => d.source === 'rhizome');
	expect(rhizomeDiags).toEqual([]);
});

Then('the template picker modal should be open', async () => {
	const overlays = await inspectScenarioOverlays();
	expect(overlays.modal?.kind).toBe('templatePicker');
});

Then('no modal should be open', async () => {
	const overlays = await inspectScenarioOverlays();
	expect(overlays.modal).toBeNull();
});

Then('the template error modal should show code {string}', async (_world, expectedCode: string) => {
	const overlays = await inspectScenarioOverlays();
	expect(overlays.modal?.kind).toBe('templateError');
	expect(overlays.modal?.diagnosticCodes).toContain(expectedCode);
});

Then('the sample workbench summary should contain {string}', async (world, expected: string) => {
	const snap = await inspectScenarioNoteDom(requireActiveNote(world));
	expect(snap.workbenches.length).toBeGreaterThan(0);
	expect(snap.workbenches[0]!.badge).toBe('Sample preview');
	expect(snap.workbenches[0]!.headerSummary).toContain(expected);
});

Then(
	'the sample workbench explain callout {string} should be {word}',
	async (world, titleQuery: string, rawState: string) => {
		if (rawState !== 'collapsed' && rawState !== 'expanded') {
			throw new Error(`Expected "collapsed" or "expanded", received "${rawState}".`);
		}
		const snap = await inspectScenarioNoteDom(requireActiveNote(world));
		expect(
			snap.workbenches.length,
			`mode=${snap.activeMode} viewText=${snap.viewText}`,
		).toBeGreaterThan(0);
		const matched = snap.workbenches[0]!.explainCallouts.find((c) =>
			c.title.includes(titleQuery),
		);
		expect(
			matched,
			`callouts=${JSON.stringify(snap.workbenches[0]!.explainCallouts)}`,
		).toBeDefined();
		expect(matched!.collapsed).toBe(rawState === 'collapsed');
	},
);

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
