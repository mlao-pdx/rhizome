import {
	inspectPluginStatus,
	inspectScenarioEditor,
	invokeBddCdpInput,
	invokeBddEditorSettings,
	invokeBddUiOverlays,
	invokeObsidianCommand,
} from '../bdd-harness';
import {
	type BddScenarioWorld,
	Given,
	type PickleDocString,
	type PickleTable,
	When,
} from '../gherkin-bridge';
import type { BddViewMode } from '../probes/bdd-probe-helpers';

function parseViewMode(rawMode: string): BddViewMode {
	if (rawMode === 'Reading' || rawMode === 'Live Preview' || rawMode === 'Source') {
		return rawMode;
	}
	throw new Error(
		`Unsupported view mode "${rawMode}". Expected "Reading", "Live Preview", or "Source".`,
	);
}

function requireActiveNotePath(world: BddScenarioWorld): string {
	if (!world.activeNotePath) {
		throw new Error('No scenario note is currently open in the workspace.');
	}
	return world.activeNotePath;
}

Given('an empty workspace tab is active', async (world) => {
	await invokeBddEditorSettings({ action: 'openEmptyTab' });
	world.activeNotePath = null;
});

Given('I open {string} in {string} mode', async (world, notePath: string, rawMode: string) => {
	const mode = parseViewMode(rawMode);
	const res = await invokeBddEditorSettings({
		action: 'openNote',
		path: notePath,
		mode,
	});
	world.activeNotePath = res.path ?? notePath;
});

When('I switch the active note to {string} mode', async (world, rawMode: string) => {
	const path = requireActiveNotePath(world);
	const mode = parseViewMode(rawMode);
	await invokeBddEditorSettings({
		action: 'switchMode',
		path,
		mode,
	});
});

When(
	'I replace the editor content of the active note with:',
	async (world, doc: PickleDocString) => {
		const path = requireActiveNotePath(world);
		await invokeBddEditorSettings({
			action: 'editorEdit',
			path,
			operation: 'setValue',
			text: doc.content,
		});
	},
);

When('I append {string} in the active editor', async (world, line: string) => {
	const path = requireActiveNotePath(world);
	await invokeBddEditorSettings({
		action: 'editorEdit',
		path,
		operation: 'appendLine',
		text: line,
	});
});

When('I place the cursor at line {int} column {int}', async (world, line: number, ch: number) => {
	const path = requireActiveNotePath(world);
	await invokeBddEditorSettings({
		action: 'setCursor',
		path,
		position: { line, ch },
	});
});

When(
	'I select from line {int} column {int} to line {int} column {int}',
	async (world, anchorLine: number, anchorCh: number, headLine: number, headCh: number) => {
		const path = requireActiveNotePath(world);
		await invokeBddEditorSettings({
			action: 'setSelections',
			path,
			ranges: [
				{
					anchor: { line: anchorLine, ch: anchorCh },
					head: { line: headLine, ch: headCh },
				},
			],
		});
	},
);

When('I set editor selections to:', async (world, table: PickleTable) => {
	const path = requireActiveNotePath(world);
	const rows = table.rows.slice(1);
	const ranges = rows.map((r) => ({
		anchor: {
			line: Number(r.cells[0]?.value.trim() ?? '0'),
			ch: Number(r.cells[1]?.value.trim() ?? '0'),
		},
		head: {
			line: Number(r.cells[2]?.value.trim() ?? '0'),
			ch: Number(r.cells[3]?.value.trim() ?? '0'),
		},
	}));
	await invokeBddEditorSettings({
		action: 'setSelections',
		path,
		ranges,
	});
});

Given('the virtual clipboard contains {string}', async (_world, text: string) => {
	await invokeBddEditorSettings({
		action: 'setClipboardText',
		text,
	});
});

When('I type {string} in the active editor', async (world, text: string) => {
	const path = requireActiveNotePath(world);
	const res = await invokeBddCdpInput({
		action: 'typeText',
		path,
		target: 'editor',
		text,
	});
	world.scratch.lastCdpOutput = res;
});

When('I press {string}', async (world, keyChord: string) => {
	const res = await invokeBddCdpInput({
		action: 'pressKey',
		...(world.activeNotePath !== null ? { path: world.activeNotePath } : {}),
		target: 'active',
		key: keyChord,
	});
	world.scratch.lastCdpOutput = res;
});

When('I start IME composition {string} in the active editor', async (world, text: string) => {
	const path = requireActiveNotePath(world);
	const res = await invokeBddCdpInput({
		action: 'imeSetComposition',
		path,
		target: 'editor',
		text,
	});
	world.scratch.lastCdpOutput = res;
});

When('I commit IME composition {string} in the active editor', async (world, text: string) => {
	const path = requireActiveNotePath(world);
	const res = await invokeBddCdpInput({
		action: 'imeCommitText',
		path,
		target: 'editor',
		text,
	});
	world.scratch.lastCdpOutput = res;
});

When('I accept the inline suggestion', async () => {
	await invokeBddUiOverlays({ action: 'acceptSuggestion' });
});

When('I start recording live vault disk reads', async () => {
	await invokeBddUiOverlays({ action: 'startDiskReadMonitor' });
});

When('I dismiss the active modal', async () => {
	await invokeBddUiOverlays({ action: 'dismissModal' });
});

When('I filter the template picker by {string}', async (_world, query: string) => {
	await invokeBddUiOverlays({ action: 'filterModalPicker', query });
});

When('I choose template {string} in the template picker', async (_world, title: string) => {
	await invokeBddUiOverlays({ action: 'chooseModalItem', title });
});

When('I click the {string} button in the active modal', async (_world, buttonText: string) => {
	await invokeBddUiOverlays({ action: 'clickModalButton', buttonText });
});

When('I select {string} in the active modal dropdown', async (_world, value: string) => {
	await invokeBddUiOverlays({ action: 'setModalDropdown', value });
});

When('I set prompt field {string} to {string}', async (_world, field: string, value: string) => {
	await invokeBddUiOverlays({ action: 'setPromptField', field, value });
});

When('I filter the suggest modal by {string}', async (_world, query: string) => {
	await invokeBddUiOverlays({ action: 'filterSuggestModal', query });
});

When('I choose {string} in the single-select suggest modal', async (_world, title: string) => {
	await invokeBddUiOverlays({ action: 'chooseSuggestSingleItem', title });
});

When('I toggle {string} in the multi-select suggest modal', async (_world, title: string) => {
	await invokeBddUiOverlays({ action: 'toggleSuggestMultiItem', title });
});

When('I type {string} in the active modal input', async (_world, text: string) => {
	await invokeBddCdpInput({
		action: 'typeText',
		target: 'modalInput',
		text,
	});
});

When(
	'I type {string} in modal selector {string}',
	async (_world, text: string, selector: string) => {
		await invokeBddCdpInput({
			action: 'typeText',
			target: 'active',
			selector,
			text,
		});
	},
);

Given('standby rendering is held for inspection', async () => {
	await invokeBddEditorSettings({ action: 'holdStandby' });
});

When('I release standby rendering', async () => {
	await invokeBddEditorSettings({ action: 'releaseStandby' });
});

When('I hover the Rhizome block', async (world) => {
	const path = requireActiveNotePath(world);
	const res = await invokeBddCdpInput({
		action: 'hover',
		path,
		scope: 'leaf',
		selector: '.block-language-rhizome[data-rhizome-block="rhizome"]',
		index: 0,
	});
	world.scratch.lastCdpOutput = res;
});

When('I move the pointer away from the Rhizome block', async (world) => {
	const res = await invokeBddCdpInput({ action: 'hover', x: 2, y: 2 });
	world.scratch.lastCdpOutput = res;
});

When('I click the Copy Markdown button on the Rhizome block', async (world) => {
	const path = requireActiveNotePath(world);
	const res = await invokeBddCdpInput({
		action: 'click',
		path,
		scope: 'leaf',
		selector:
			'.block-language-rhizome[data-rhizome-block="rhizome"] > .rhizome-copy-markdown-button',
		index: 0,
	});
	world.scratch.lastCdpOutput = res;
});

When('a top-right plugin icon is present on the Rhizome block', async (world) => {
	const path = requireActiveNotePath(world);
	await invokeBddEditorSettings({ action: 'injectTopRightIcon', path });
});

Given('a crash quarantine sentinel is seeded for the active note', async (world) => {
	const path = requireActiveNotePath(world);
	await invokeBddEditorSettings({ action: 'seedQuarantine', path });
});

When('I click the quarantine Retry button', async (world) => {
	const path = requireActiveNotePath(world);
	await invokeBddEditorSettings({ action: 'clickQuarantineRetry', path });
});

When('I run command {string}', async (_world, commandId: string) => {
	await invokeObsidianCommand(commandId);
});

function matchesTemplateCommandName(actualName: string, expectedLabel: string): boolean {
	return actualName === expectedLabel || actualName === `Rhizome: ${expectedLabel}`;
}

When('I run registered template command {string}', async (_world, commandLabel: string) => {
	const status = await inspectPluginStatus();
	const found = status.registeredTemplateCommands.find((c) =>
		matchesTemplateCommandName(c.name, commandLabel),
	);
	if (!found) {
		throw new Error(
			`No registered template command matching "${commandLabel}". Found: ${JSON.stringify(status.registeredTemplateCommands)}`,
		);
	}
	await invokeObsidianCommand(found.id);
});

When(
	'I record the command ID for template command {string} as {string}',
	async (world, commandLabel: string, slotKey: string) => {
		const status = await inspectPluginStatus();
		const found = status.registeredTemplateCommands.find((c) =>
			matchesTemplateCommandName(c.name, commandLabel),
		);
		if (!found) {
			throw new Error(
				`No registered template command matching "${commandLabel}". Found: ${JSON.stringify(status.registeredTemplateCommands)}`,
			);
		}
		world.scratch[`cmdId:${slotKey}`] = found.id;
	},
);

When('I hover the active lint underline', async (world) => {
	const path = requireActiveNotePath(world);
	await inspectScenarioEditor(path);
	const res = await invokeBddCdpInput({
		action: 'hover',
		path,
		scope: 'leaf',
		selector: '.cm-lintRange-info, .cm-lintRange-warning, .cm-lintRange-error',
		index: 0,
		waitMs: 380,
	});
	world.scratch.lastCdpOutput = res;
});

When('I click the lint quick-fix {string}', async (world, label: string) => {
	const path = requireActiveNotePath(world);
	const res = await invokeBddCdpInput({
		action: 'click',
		path,
		scope: 'auto',
		selector: '.cm-diagnosticAction',
		text: label,
	});
	world.scratch.lastCdpOutput = res;
});

function resolveBadgeSelector(rawKind: string): string {
	if (rawKind === 'dot property') return '.cm-rhizome-prop-dot-badge';
	if (rawKind === 'position marker') return '.cm-rhizome-position-marker-badge';
	if (rawKind === 'plain comment') return '.cm-rhizome-plain-comment-badge';
	if (rawKind === 'empty pair') return '.cm-rhizome-prop-pair-empty';
	throw new Error(
		`Unsupported badge kind "${rawKind}". Expected "dot property", "position marker", "plain comment", or "empty pair".`,
	);
}

When('I hover the {string} badge at index {int}', async (world, rawKind: string, index: number) => {
	const path = requireActiveNotePath(world);
	const res = await invokeBddCdpInput({
		action: 'hover',
		path,
		scope: 'leaf',
		selector: resolveBadgeSelector(rawKind),
		index,
		waitMs: 360,
	});
	world.scratch.lastCdpOutput = res;
});

When('I click the {string} badge at index {int}', async (world, rawKind: string, index: number) => {
	const path = requireActiveNotePath(world);
	const res = await invokeBddCdpInput({
		action: 'click',
		path,
		scope: 'leaf',
		selector: resolveBadgeSelector(rawKind),
		index,
	});
	world.scratch.lastCdpOutput = res;
});
