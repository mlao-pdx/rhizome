import { expect } from 'vitest';
import {
	inspectPluginStatus,
	inspectScenarioEditor,
	inspectScenarioNoteDom,
	inspectScenarioOverlays,
	invokeBddUiOverlays,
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
Then(
	'the rendered Rhizome block at index {int} should contain {string}',
	async (w, idx: number, text: string) => {
		const snap = await dom(w);
		expect(snap.codeblocks.length, `viewText=${snap.viewText}`).toBeGreaterThan(idx);
		expect(snap.codeblocks[idx]!.text).toContain(text);
	},
);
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

Then(
	'a rendered highlight mark should show {string} with color {string}',
	async (w, expectedText: string, expectedColor: string) => {
		const s = await dom(w);
		const hit = s.renderedHighlights.find(
			(h) => h.text === expectedText && h.color === expectedColor,
		);
		expect(hit, JSON.stringify(s.renderedHighlights)).toBeDefined();
	},
);

Then('the view should render {int} highlight marks', async (w, expectedCount: number) => {
	const s = await dom(w);
	expect(s.renderedHighlights).toHaveLength(expectedCount);
});

Then(
	'a rendered smallcaps span should show {string} with all-small-caps styling',
	async (w, expectedText: string) => {
		const s = await dom(w);
		const hit = s.renderedSmallcaps.find((sc) => sc.text === expectedText);
		expect(hit, JSON.stringify(s.renderedSmallcaps)).toBeDefined();
		expect(hit!.fontVariantCaps).toBe('all-small-caps');
	},
);

Then(
	'a rendered Rhizome banner should contain {string} with centered alignment',
	async (w, expectedText: string) => {
		const s = await dom(w);
		const hit = s.renderedBanners.find((b) => b.text.includes(expectedText));
		expect(hit, JSON.stringify(s.renderedBanners)).toBeDefined();
		expect(hit!.textAlign).toBe('center');
	},
);

Then(
	'the rendered Rhizome block raw text should contain {string}',
	async (w, expectedRaw: string) => {
		const s = await dom(w);
		expect(s.rawCodeblockTexts[0] ?? '').toContain(expectedRaw);
	},
);

Then('rebuilding the Rhizome index should preserve the task block index digest', async () => {
	const res = await invokeBddVault({ action: 'verifyRebuildIndexTaskDigest' });
	expect(res.preDigest).toBeDefined();
	expect(res.postDigest).toBe(res.preDigest);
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
Then('the active suggestion popup should not list {string}', async (_w, forbidden: string) => {
	const o = await inspectScenarioOverlays();
	expect(
		o.suggest.items.some((item) => item.includes(forbidden)),
		JSON.stringify(o.suggest),
	).toBe(false);
});
Then('zero live vault disk reads should have occurred', async () => {
	const o = await invokeBddUiOverlays({ action: 'stopDiskReadMonitor' });
	expect(o.recordedDiskReads ?? [], JSON.stringify(o.recordedDiskReads)).toEqual([]);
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
Then('Live Preview should have inline decorations:', async (w, table: PickleTable) => {
	const decos = (await editor(w)).cm6.inlinePropertyDecorations;
	const rows = table.rows.slice(1).map((r) => ({
		kind: (r.cells[0]?.value ?? '').trim(),
		text: r.cells[1]?.value ?? '',
	}));
	expect(
		decos.map((d) => ({ kind: d.kind, text: d.text })),
		JSON.stringify(decos),
	).toEqual(rows);
});
Then('Live Preview should have no inline property decorations', async (w) => {
	expect((await editor(w)).cm6.inlinePropertyDecorations).toEqual([]);
});
Then('Live Preview IME composition freeze should be {word}', async (w, state: string) => {
	const mode = expectWord(state, ['active', 'inactive'] as const);
	expect((await editor(w)).cm6.compositionFrozen).toBe(mode === 'active');
});
Then('an active tooltip should contain {string}', async (w, expected: string) => {
	const tooltips = (await dom(w)).activeTooltips;
	expect(
		tooltips.some((t) => t.includes(expected)),
		`tooltips=${JSON.stringify(tooltips)}`,
	).toBe(true);
});
Then('plain comment collapsing should be {word}', async (_w, state: string) => {
	const mode = expectWord(state, ['enabled', 'disabled'] as const);
	expect((await inspectPluginStatus()).settings.collapsePlainComments).toBe(mode === 'enabled');
});
Then('the Collapse plain comments setting UI should be {word}', async (_w, state: string) => {
	const mode = expectWord(state, ['checked', 'unchecked'] as const);
	expect((await inspectScenarioOverlays()).settings.collapsePlainCommentsChecked).toBe(
		mode === 'checked',
	);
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
Then('the editor should report a Rhizome lint info with code {string}', async (w, code: string) => {
	const diags = (await editor(w)).cm6.diagnostics;
	expect(
		diags.some((d) => d.severity === 'info' && d.code === code),
		JSON.stringify(diags),
	).toBe(true);
});
Then(
	'the editor should report a Rhizome lint quick-fix {string}',
	async (w, actionLabel: string) => {
		const diags = (await editor(w)).cm6.diagnostics;
		expect(
			diags.some((d) => d.actions.includes(actionLabel)),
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
Then('the diagnostic logging bar should be {word}', async (_w, state: string) => {
	const mode = expectWord(state, ['visible', 'hidden'] as const);
	expect((await inspectScenarioOverlays()).loggingPanel.isVisible).toBe(mode === 'visible');
});
Then('no modal should be open', async () => {
	expect((await inspectScenarioOverlays()).modal).toBeNull();
});
Then('the prompt modal should be open', async () => {
	expect((await inspectScenarioOverlays()).modal?.kind).toBe('prompt');
});
Then(
	'the prompt modal field {string} should have value {string}',
	async (_w, field: string, expected: string) => {
		const o = await inspectScenarioOverlays();
		expect(o.modal?.kind).toBe('prompt');
		const found = o.modal?.promptFields.find((f) => f.path === field || f.label === field);
		expect(found, JSON.stringify(o.modal?.promptFields)).toBeDefined();
		expect(found?.value).toBe(expected);
	},
);
Then(
	'the prompt modal field {string} should show an error containing {string}',
	async (_w, field: string, expected: string) => {
		const o = await inspectScenarioOverlays();
		expect(o.modal?.kind).toBe('prompt');
		const found = o.modal?.promptFields.find((f) => f.path === field || f.label === field);
		expect(found?.error ?? '', JSON.stringify(o.modal?.promptFields)).toContain(expected);
	},
);
Then('the single-select suggest modal should be open', async () => {
	expect((await inspectScenarioOverlays()).modal?.kind).toBe('suggestSingle');
});
Then('the multi-select suggest modal should be open', async () => {
	expect((await inspectScenarioOverlays()).modal?.kind).toBe('suggestMultiple');
});
Then('the suggest modal should list:', async (_w, table: PickleTable) => {
	const o = await inspectScenarioOverlays();
	expect(['suggestSingle', 'suggestMultiple']).toContain(o.modal?.kind);
	expect(o.modal?.suggestItems.map((i) => i.title)).toEqual(colValues(table));
});
Then(
	'the suggest modal item {string} should have folder {string}',
	async (_w, title: string, expectedFolder: string) => {
		const o = await inspectScenarioOverlays();
		const found = o.modal?.suggestItems.find((i) => i.title === title);
		expect(found?.folder).toBe(expectedFolder);
	},
);
Then(
	'the suggest modal item {string} should be {word}',
	async (_w, title: string, state: string) => {
		const mode = expectWord(state, ['checked', 'unchecked', 'selected'] as const);
		const o = await inspectScenarioOverlays();
		const found = o.modal?.suggestItems.find((i) => i.title === title);
		expect(found, JSON.stringify(o.modal?.suggestItems)).toBeDefined();
		if (mode === 'selected') expect(found?.selected).toBe(true);
		else expect(found?.checked).toBe(mode === 'checked');
	},
);
Then('the command {string} should be {word}', async (_w, commandId: string, state: string) => {
	const mode = expectWord(state, ['available', 'unavailable'] as const);
	const o = await invokeBddUiOverlays({ action: 'checkCommand', commandId });
	expect(o.checkedCommandAvailable).toBe(mode === 'available');
});
Then('the active note view mode should be {string}', async (w, expectedMode: string) => {
	expect((await dom(w)).activeMode).toBe(expectedMode);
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
Then('the template error modal location should contain {string}', async (_w, expected: string) => {
	const o = await inspectScenarioOverlays();
	expect(o.modal?.kind).toBe('templateError');
	expect(
		o.modal?.locations.some((loc) => loc.includes(expected)),
		JSON.stringify(o.modal?.locations),
	).toBe(true);
});

function expectWord<T extends string>(raw: string, allowed: readonly T[]): T {
	if (!allowed.includes(raw as T)) {
		throw new Error(`Expected ${allowed.join(' or ')}, received "${raw}".`);
	}
	return raw as T;
}

Then('the Rhizome folder setting should show a validation error', async () => {
	expect((await inspectScenarioOverlays()).settings.rhizomeFolderValidationError).toBeTruthy();
});
Then('the Rhizome folder setting placeholder should be {string}', async (_w, expected: string) => {
	expect((await inspectScenarioOverlays()).settings.rhizomeFolderPlaceholder).toBe(expected);
});
Then('the saved Rhizome folder should be {string}', async (_w, expected: string) => {
	expect((await inspectPluginStatus()).settings.rhizomeFolder).toBe(expected);
});
Then('the vault folder {string} should exist', async (_w, folderPath: string) => {
	const res = await invokeBddVault({ action: 'checkFolder', path: folderPath });
	expect(res.exists, `expected folder "${folderPath}" to exist`).toBe(true);
});
Then('the vault folder {string} should not exist', async (_w, folderPath: string) => {
	const res = await invokeBddVault({ action: 'checkFolder', path: folderPath });
	expect(res.exists, `expected folder "${folderPath}" not to exist`).toBe(false);
});
Then('the Fallback new-note folder setting should show a validation error', async () => {
	expect((await inspectScenarioOverlays()).settings.fallbackFolderValidationError).toBeTruthy();
});
Then('the saved fallback new-note folder should be {string}', async (_w, expected: string) => {
	expect((await inspectPluginStatus()).settings.newNoteFallbackFolder).toBe(expected);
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
Then(
	'the latest diagnostic log file in the Test Rhizome folder should have no YAML frontmatter',
	async () => {
		const status = await inspectPluginStatus();
		expect(status.testLogLatestText).toBeTruthy();
		expect(status.testLogLatestText ?? '').not.toMatch(/^---$/m);
		expect(status.testLogLatestText ?? '').not.toContain('◊Rhizome');
		expect(status.testLogLatestText ?? '').not.toContain('‼️Description‼️');
		expect(status.testLogLatestText ?? '').toContain(
			'| Timestamp | Level | Source | Duration | Count | Description |',
		);
	},
);
Then(
	'the latest diagnostic log file in the Test Rhizome folder should contain {string}',
	async (_w, expected: string) => {
		const status = await inspectPluginStatus();
		expect(status.testLogLatestText ?? '').toContain(expected);
	},
);
Then('the template command {string} should be registered', async (_w, label: string) => {
	const cmds = (await inspectPluginStatus()).registeredTemplateCommands;
	expect(
		cmds.some((c) => c.name === label || c.name === `Rhizome: ${label}`),
		JSON.stringify(cmds),
	).toBe(true);
});
Then('the template command {string} should not be registered', async (_w, label: string) => {
	const cmds = (await inspectPluginStatus()).registeredTemplateCommands;
	expect(
		cmds.some((c) => c.name === label || c.name === `Rhizome: ${label}`),
		JSON.stringify(cmds),
	).toBe(false);
});
Then(
	'the template command {string} should have the same command ID as {string}',
	async (w, label: string, slotKey: string) => {
		const cmds = (await inspectPluginStatus()).registeredTemplateCommands;
		const found = cmds.find((c) => c.name === label || c.name === `Rhizome: ${label}`);
		expect(found, JSON.stringify(cmds)).toBeDefined();
		const expectedId = w.scratch[`cmdId:${slotKey}`];
		expect(typeof expectedId).toBe('string');
		expect(found!.id).toBe(expectedId);
		expect(found!.id).toMatch(/^rhizome:template:(?:create|insert):[a-z0-9]{8}$/);
	},
);
Then(
	'the view should render capability badge {string} with color {string}',
	async (w, icon: string, color: string) => {
		const badges = (await dom(w)).capabilityBadges;
		expect(
			badges.some((b) => b.icon === icon && b.color === color),
			JSON.stringify(badges),
		).toBe(true);
	},
);
Then('the view should render no capability badges', async (w) => {
	expect((await dom(w)).capabilityBadges).toEqual([]);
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
Then(
	'the note {string} should not have frontmatter {string}',
	async (_w, path: string, key: string) => {
		const res = await invokeBddVault({ action: 'readNote', path });
		expect(Object.prototype.hasOwnProperty.call(res.frontmatter ?? {}, key)).toBe(false);
	},
);
Then(
	'the note {string} should have frontmatter {string} json equal to {string}',
	async (_w, path: string, key: string, expectedJson: string) => {
		const res = await invokeBddVault({ action: 'readNote', path });
		expect(res.frontmatter?.[key]).toEqual(JSON.parse(expectedJson) as unknown);
	},
);
Then('the active workspace note should be {string}', async (w, expectedPath: string) => {
	expect((await inspectPluginStatus()).activeFilePath).toBe(expectedPath);
	w.activeNotePath = expectedPath;
});
Then('a workspace tab should be open for {string}', async (_w, expectedPath: string) => {
	expect((await inspectPluginStatus()).openTestLeafPaths).toContain(expectedPath);
});
Then('no workspace tab should be open for {string}', async (_w, forbiddenPath: string) => {
	expect((await inspectPluginStatus()).openTestLeafPaths).not.toContain(forbiddenPath);
});
Then('the active editor should have selected texts:', async (w, table: PickleTable) => {
	const snap = (await editor(w)).cm6;
	expect(
		snap.selections.map((r) => r.selectedText),
		`selections=${JSON.stringify(snap.selections)} value=${JSON.stringify(snap.value)}`,
	).toEqual(colValues(table));
});
Then(
	'the editor for {string} should have selected texts:',
	async (_w, path: string, table: PickleTable) => {
		const snap = (await inspectScenarioEditor(path)).cm6;
		expect(
			snap.selections.map((r) => r.selectedText),
			`selections=${JSON.stringify(snap.selections)} value=${JSON.stringify(snap.value)}`,
		).toEqual(colValues(table));
	},
);
Then(
	'the active editor should have cursor at line {int} column {int}',
	async (w, line: number, ch: number) => {
		const snap = (await editor(w)).cm6;
		expect({ line: snap.cursor.line, ch: snap.cursor.ch }, JSON.stringify(snap)).toEqual({
			line,
			ch,
		});
	},
);
