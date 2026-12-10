import { expect } from 'vitest';
import {
	inspectPluginStatus,
	inspectScenarioEditor,
	inspectScenarioNoteDom,
	inspectScenarioOverlays,
	invokeBddVault,
	runLiveVaultQuery,
} from '../bdd-harness';
import { type BddScenarioWorld, type PickleTable, Then, When } from '../gherkin-bridge';

function activeNote(world: BddScenarioWorld): string {
	if (!world.activeNotePath) throw new Error('No scenario note is currently open.');
	return world.activeNotePath;
}

const dom = (world: BddScenarioWorld) => inspectScenarioNoteDom(activeNote(world));
const editor = (world: BddScenarioWorld) => inspectScenarioEditor(activeNote(world));

async function firstCodeblock(world: BddScenarioWorld) {
	const snap = await dom(world);
	expect(snap.codeblocks.length, `viewText=${snap.viewText}`).toBeGreaterThan(0);
	return snap.codeblocks[0]!;
}

async function firstWorkbench(world: BddScenarioWorld) {
	const snap = await dom(world);
	expect(snap.workbenches.length, `viewText=${snap.viewText}`).toBeGreaterThan(0);
	return snap.workbenches[0]!;
}

function colValues(table: PickleTable): string[] {
	if (table.rows.length === 0) return [];
	const head = table.rows[0]!.cells[0]?.value.trim().toLowerCase() ?? '';
	const skip =
		table.rows.length > 1 &&
		table.rows[0]!.cells.length === 1 &&
		(head === 'item' || head === 'value' || head === 'path' || head === 'title');
	return (skip ? table.rows.slice(1) : table.rows).map((r) => (r.cells[0]?.value ?? '').trim());
}

Then(
	'the rendered Rhizome block at index {int} should list:',
	async (w, idx: number, table: PickleTable) => {
		const snap = await dom(w);
		expect(snap.codeblocks.length, `viewText=${snap.viewText}`).toBeGreaterThan(idx);
		expect(snap.codeblocks[idx]!.items).toEqual(colValues(table));
	},
);
Then('the rendered Rhizome block should list:', async (w, table: PickleTable) => {
	expect((await firstCodeblock(w)).items).toEqual(colValues(table));
});
Then('the rendered Rhizome block should contain {string}', async (w, text: string) => {
	expect((await firstCodeblock(w)).text).toContain(text);
});
Then('the rendered Rhizome block should not contain {string}', async (w, text: string) => {
	expect((await firstCodeblock(w)).text).not.toContain(text);
});
Then('the rendered Rhizome block should have no error callouts', async (w) => {
	const cb = await firstCodeblock(w);
	expect(cb.hasErrorCallout, cb.text).toBe(false);
});
Then('the rendered Rhizome block should show an error callout', async (w) => {
	expect((await firstCodeblock(w)).hasErrorCallout).toBe(true);
});
Then('the rendered Rhizome block should show a crash quarantine callout', async (w) => {
	const cb = await firstCodeblock(w);
	expect(cb.hasQuarantineCallout && cb.hasRetryButton).toBe(true);
});

Then('the rendered inline expressions should be:', async (w, table: PickleTable) => {
	const s = await dom(w);
	expect(
		s.inlineOutputs,
		`mode=${s.activeMode} errors=${JSON.stringify(s.inlineErrors)}`,
	).toEqual(colValues(table));
});
Then('the rendered inline expression should show {string}', async (w, text: string) => {
	expect((await dom(w)).inlineOutputs).toContain(text);
});
Then('an inline expression error indicator should be shown', async (w) => {
	expect((await dom(w)).inlineErrors.length).toBeGreaterThan(0);
});
Then('an empty inline expression badge should be shown', async (w) => {
	expect((await dom(w)).inlineEmptyBadges.length).toBeGreaterThan(0);
});
Then('no empty inline expression badge should be shown', async (w) => {
	expect((await dom(w)).inlineEmptyBadges).toEqual([]);
});
Then('no raw inline expression syntax should leak in the view', async (w) => {
	expect((await dom(w)).leakedRawInlineExpressions).toEqual([]);
});

Then('no raw comment or inline property syntax should leak in Reading mode', async (w) => {
	const s = await dom(w);
	expect(s.activeMode).toBe('Reading');
	expect(s.leakedReadingCommentSyntax, s.readingProseText).toEqual([]);
});
Then('the Reading mode prose should contain {string}', async (w, text: string) => {
	expect((await dom(w)).readingProseText).toContain(text);
});
Then('the Reading mode prose should not contain {string}', async (w, text: string) => {
	expect((await dom(w)).readingProseText).not.toContain(text);
});
Then('the rendered code spans should include {string}', async (w, code: string) => {
	expect((await dom(w)).readingCodeTexts).toContain(code);
});
Then('the inline suggestion popup should be open', async () => {
	const o = await inspectScenarioOverlays();
	expect(o.suggest.isOpen && o.suggest.items.some((i) => i.includes('Inline expression'))).toBe(
		true,
	);
});
Then('the inline suggestion popup should be closed', async () => {
	expect((await inspectScenarioOverlays()).suggest.isOpen).toBe(false);
});
Then('the active suggestion popup should list {string}', async (_w, expected: string) => {
	const o = await inspectScenarioOverlays();
	expect(
		o.suggest.isOpen && o.suggest.items.some((item) => item.includes(expected)),
		JSON.stringify(o.suggest),
	).toBe(true);
});
Then('the view should render {int} Rhizome icon(s) with SVG', async (w, count: number) => {
	const snap = await dom(w);
	const svgIcons = snap.renderedIcons.filter((i) => i.hasSvg);
	expect(svgIcons.length, JSON.stringify(snap.renderedIcons)).toBe(count);
});
Then('a rendered Rhizome icon should have class {string}', async (w, cls: string) => {
	const snap = await dom(w);
	expect(
		snap.renderedIcons.some((i) => i.hasSvg && i.className.split(/\s+/).includes(cls)),
		JSON.stringify(snap.renderedIcons),
	).toBe(true);
});
Then('a rendered Rhizome icon should have style containing {string}', async (w, substr: string) => {
	const snap = await dom(w);
	expect(
		snap.renderedIcons.some((i) => i.hasSvg && i.style.includes(substr)),
		JSON.stringify(snap.renderedIcons),
	).toBe(true);
});
Then('Live Preview should mount {int} inline expression widget(s)', async (w, count: number) => {
	expect((await editor(w)).cm6.replacedInlineWidgets.length).toBe(count);
});
Then('Live Preview should reveal raw inline expression {string}', async (w, raw: string) => {
	expect((await editor(w)).cm6.revealedInlineSources.some((src) => src.includes(raw))).toBe(true);
});
Then('the active editor text should contain {string}', async (w, expected: string) => {
	expect((await editor(w)).cm6.value).toContain(expected);
});
Then('the active editor text should not contain {string}', async (w, forbidden: string) => {
	expect((await editor(w)).cm6.value).not.toContain(forbidden);
});
Then(
	'the editor should report a Rhizome lint error with code {string}',
	async (w, code: string) => {
		const diags = (await editor(w)).cm6.diagnostics;
		expect(
			diags.some((d) => d.severity === 'error' && d.code === code),
			JSON.stringify(diags),
		).toBe(true);
	},
);
Then(
	'the editor should report a Rhizome lint warning with code {string}',
	async (w, code: string) => {
		const diags = (await editor(w)).cm6.diagnostics;
		expect(
			diags.some((d) => d.severity === 'warning' && d.code === code),
			JSON.stringify(diags),
		).toBe(true);
	},
);
Then('the editor should have no Rhizome lint diagnostics', async (w) => {
	expect((await editor(w)).cm6.diagnostics.filter((d) => d.source === 'rhizome')).toEqual([]);
});

Then('the template picker modal should be open', async () => {
	expect((await inspectScenarioOverlays()).modal?.kind).toBe('templatePicker');
});
Then('the template picker should list:', async (_w, table: PickleTable) => {
	const o = await inspectScenarioOverlays();
	expect(o.modal?.kind).toBe('templatePicker');
	expect(o.modal?.pickerItems.map((i) => i.title)).toEqual(colValues(table));
});
Then('the diagnostics logging modal should be open', async () => {
	expect((await inspectScenarioOverlays()).modal?.kind).toBe('diagnosticsLogging');
});
Then('no modal should be open', async () => {
	expect((await inspectScenarioOverlays()).modal).toBeNull();
});
Then('the template error modal should show code {string}', async (_w, code: string) => {
	const o = await inspectScenarioOverlays();
	expect(o.modal?.kind).toBe('templateError');
	expect(o.modal?.diagnosticCodes).toContain(code);
});
Then('the template error modal issue should contain {string}', async (_w, expected: string) => {
	const o = await inspectScenarioOverlays();
	expect(o.modal?.kind).toBe('templateError');
	expect(
		o.modal?.issues.some((issue) => issue.includes(expected)),
		JSON.stringify(o.modal?.issues),
	).toBe(true);
});

Then('the sample workbench summary should contain {string}', async (w, expected: string) => {
	const wb = await firstWorkbench(w);
	expect(wb.badge).toBe('Sample preview');
	expect(wb.headerSummary).toContain(expected);
});
Then('the sample workbench preview should list:', async (w, table: PickleTable) => {
	expect((await firstWorkbench(w)).previewItems).toEqual(colValues(table));
});
Then('the sample workbench empty notice should contain {string}', async (w, expected: string) => {
	expect((await firstWorkbench(w)).previewEmptyNotice).toContain(expected);
});
Then('the sample workbench target pill should be {string}', async (w, expected: string) => {
	expect((await firstWorkbench(w)).targetPathPill).toBe(expected);
});
Then('the sample workbench tab pill should be {string}', async (w, expected: string) => {
	expect((await firstWorkbench(w)).tabModePill).toBe(expected);
});
Then('the sample workbench from pill should be {string}', async (w, expected: string) => {
	expect((await firstWorkbench(w)).fromPathPill).toBe(expected);
});
Then('the sample workbench should have no target pill', async (w) => {
	expect((await firstWorkbench(w)).targetPathPill).toBeNull();
});
Then('Live Preview should keep the sample workbench mounted', async (w) => {
	const s = await dom(w);
	expect(s.activeMode).toBe('Live Preview');
	expect(s.workbenches.length).toBeGreaterThan(0);
});
async function requireExplainCallout(w: BddScenarioWorld, titleQuery: string) {
	const wb = await firstWorkbench(w);
	const hit = wb.explainCallouts.find((c) => c.title.includes(titleQuery));
	expect(hit, JSON.stringify(wb.explainCallouts)).toBeDefined();
	return hit!;
}
Then(
	'the sample workbench explain callout {string} should be {word}',
	async (w, titleQuery: string, rawState: string) => {
		const mode = expectWord(rawState, ['collapsed', 'expanded'] as const);
		expect((await requireExplainCallout(w, titleQuery)).collapsed).toBe(mode === 'collapsed');
	},
);
Then(
	'the sample workbench explain callout {string} should contain {string}',
	async (w, titleQuery: string, expected: string) => {
		expect((await requireExplainCallout(w, titleQuery)).text).toContain(expected);
	},
);
Then(
	'the sample workbench explain callout {string} should not contain {string}',
	async (w, titleQuery: string, forbidden: string) => {
		expect((await requireExplainCallout(w, titleQuery)).text).not.toContain(forbidden);
	},
);

function expectWord<T extends string>(raw: string, allowed: readonly T[]): T {
	if (!allowed.includes(raw as T)) {
		throw new Error(`Expected ${allowed.join(' or ')}, received "${raw}".`);
	}
	return raw as T;
}

Then('the Rhizome folder setting should show a validation error', async () => {
	expect((await inspectScenarioOverlays()).settings.rhizomeFolderValidationError).toBeTruthy();
});
Then('the saved Rhizome folder should be {string}', async (_w, expected: string) => {
	expect((await inspectPluginStatus()).settings.rhizomeFolder).toBe(expected);
});
Then('the Excluded folders setting should show a validation error', async () => {
	expect((await inspectScenarioOverlays()).settings.excludedFoldersValidationError).toBeTruthy();
});
Then('the Excluded folders UI list should contain {string}', async (_w, folder: string) => {
	expect((await inspectScenarioOverlays()).settings.excludedFoldersUiRows).toContain(folder);
});
Then('the Excluded folders UI list should not contain {string}', async (_w, folder: string) => {
	expect((await inspectScenarioOverlays()).settings.excludedFoldersUiRows).not.toContain(folder);
});
Then('diagnostic logging should be {word}', async (_w, state: string) => {
	const mode = expectWord(state, ['enabled', 'disabled'] as const);
	expect((await inspectPluginStatus()).settings.loggingEnabled).toBe(mode === 'enabled');
});
Then('diagnostic log files in the Test Rhizome folder should be {word}', async (_w, st: string) => {
	const mode = expectWord(st, ['present', 'empty'] as const);
	const count = (await inspectPluginStatus()).testLogFileCount;
	if (mode === 'present') expect(count).toBeGreaterThan(0);
	else expect(count).toBe(0);
});

When('I query notes matching {string}', async (w, query: string) => {
	w.lastQueryMatches = (await runLiveVaultQuery(query)).matchedPaths;
});
Then('the query matches should be:', (w, table: PickleTable) => {
	expect(w.lastQueryMatches).toEqual(colValues(table));
});
Then('the query matches should be empty', (w) => {
	expect(w.lastQueryMatches).toEqual([]);
});

Then('the note {string} should exist on disk', async (_w, path: string) => {
	expect((await invokeBddVault({ action: 'readNote', path })).exists).toBe(true);
});
Then('the note {string} should not exist on disk', async (_w, path: string) => {
	expect((await invokeBddVault({ action: 'readNote', path })).exists).toBe(false);
});
Then('the note {string} should contain {string}', async (_w, path: string, expected: string) => {
	expect((await invokeBddVault({ action: 'readNote', path })).content ?? '').toContain(expected);
});
Then(
	'the note {string} should not contain {string}',
	async (_w, path: string, forbidden: string) => {
		expect((await invokeBddVault({ action: 'readNote', path })).content ?? '').not.toContain(
			forbidden,
		);
	},
);
Then(
	'the note {string} should have frontmatter {string} equal to {string}',
	async (_w, path: string, key: string, expected: string) => {
		const res = await invokeBddVault({ action: 'readNote', path });
		expect(String(res.frontmatter?.[key])).toBe(expected);
	},
);
Then('the active workspace note should be {string}', async (_w, expectedPath: string) => {
	expect((await inspectPluginStatus()).activeFilePath).toBe(expectedPath);
});
Then('a workspace tab should be open for {string}', async (_w, expectedPath: string) => {
	expect((await inspectPluginStatus()).openTestLeafPaths).toContain(expectedPath);
});
Then('no workspace tab should be open for {string}', async (_w, forbiddenPath: string) => {
	expect((await inspectPluginStatus()).openTestLeafPaths).not.toContain(forbiddenPath);
});
