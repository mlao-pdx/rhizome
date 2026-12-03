import { invokeBddEditorSettings, invokeObsidianCommand } from '../bdd-harness';
import { type BddScenarioWorld, Given, type PickleDocString, When } from '../gherkin-bridge';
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

When('I run command {string}', async (_world, commandId: string) => {
	await invokeObsidianCommand(commandId);
});
