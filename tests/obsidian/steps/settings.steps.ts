import { runProbe } from '../../../scripts/obsidian-ctl.mjs';
import {
	invokeBddEditorSettings,
	invokeBddUiOverlays,
	reloadPluginForStartupCheck,
	setObsidianMobileEmulation,
} from '../bdd-harness';
import { Given, When } from '../gherkin-bridge';
import type { PluginStatusOutput } from '../probes/plugin-status';

async function readCurrentExcludedFolders(): Promise<string[]> {
	const status = await runProbe<PluginStatusOutput>('plugin-status', { settle: false });
	if (!status.ok) {
		throw new Error(`Failed to inspect plugin-status: ${status.error.message}`);
	}
	return [...status.data.settings.excludedFolders];
}

Given('excluded folders include {string}', async (_world, folderPrefix: string) => {
	const current = await readCurrentExcludedFolders();
	if (!current.includes(folderPrefix)) {
		current.push(folderPrefix);
	}
	await invokeBddEditorSettings({
		action: 'updateSetting',
		key: 'excludedFolders',
		value: current,
	});
});

When('I remove {string} from excluded folders', async (_world, folderPrefix: string) => {
	const current = await readCurrentExcludedFolders();
	const next = current.filter((entry) => entry !== folderPrefix);
	await invokeBddEditorSettings({
		action: 'updateSetting',
		key: 'excludedFolders',
		value: next,
	});
});

Given('the Rhizome folder is set to {string}', async (_world, folderPath: string) => {
	await invokeBddEditorSettings({
		action: 'updateSetting',
		key: 'rhizomeFolder',
		value: folderPath,
	});
});

Given('the default new-note folder source is {string}', async (_world, rung: string) => {
	await invokeBddEditorSettings({
		action: 'updateSetting',
		key: 'newNoteDefaultFolderRung',
		value: rung,
	});
});

Given('the fallback new-note folder is set to {string}', async (_world, folderPath: string) => {
	await invokeBddEditorSettings({
		action: 'updateSetting',
		key: 'newNoteFallbackFolder',
		value: folderPath,
	});
});

When(
	'I select {string} in the Default new-note folder setting UI',
	async (_world, rung: string) => {
		await invokeBddUiOverlays({ action: 'setDefaultFolderRungUi', value: rung });
	},
);

When(
	'I enter {string} in the Fallback new-note folder setting UI',
	async (_world, value: string) => {
		await invokeBddUiOverlays({ action: 'setFallbackFolderUi', value });
	},
);

When(
	'I focus the Fallback new-note folder setting UI with query {string}',
	async (_world, query: string) => {
		await invokeBddUiOverlays({ action: 'focusFallbackFolderSuggestUi', query });
	},
);

When('I close the active suggestion popup', async () => {
	await invokeBddUiOverlays({ action: 'closeSuggestion' });
});

When('I open the Rhizome settings tab', async () => {
	await invokeBddUiOverlays({ action: 'openSettingsTab', tabId: 'rhizome' });
});

When('I close the Settings modal', async () => {
	await invokeBddUiOverlays({ action: 'closeSettings' });
});

When('I open the Diagnostics settings sub-page', async () => {
	await invokeBddUiOverlays({ action: 'openDiagnosticsSubPage' });
});

When('I add {string} via the Excluded folders setting UI', async (_world, folder: string) => {
	await invokeBddUiOverlays({ action: 'addExcludedFolderUi', value: folder });
});

When('I remove {string} via the Excluded folders setting UI', async (_world, folder: string) => {
	await invokeBddUiOverlays({ action: 'removeExcludedFolderUi', folder });
});

When('I click {string} in Rhizome settings', async (_world, buttonText: string) => {
	await invokeBddUiOverlays({ action: 'clickSettingsButton', buttonText });
});

When('I toggle diagnostic logging in Settings', async () => {
	await invokeBddUiOverlays({ action: 'toggleDiagnosticsLoggingUi' });
});

When('I toggle plain comment collapsing in Settings', async () => {
	await invokeBddUiOverlays({ action: 'toggleCollapsePlainCommentsUi' });
});

Given('plain comment collapsing is {word}', async (_world, rawState: string) => {
	if (rawState !== 'enabled' && rawState !== 'disabled') {
		throw new Error(`Expected "enabled" or "disabled", received "${rawState}".`);
	}
	await invokeBddEditorSettings({
		action: 'updateSetting',
		key: 'collapsePlainComments',
		value: rawState === 'enabled',
	});
});

Given('codeblock auto-formatting is {word}', async (_world, rawState: string) => {
	if (rawState !== 'enabled' && rawState !== 'disabled') {
		throw new Error(`Expected "enabled" or "disabled", received "${rawState}".`);
	}
	await invokeBddEditorSettings({
		action: 'updateSetting',
		key: 'autoFormatCodeBlocks',
		value: rawState === 'enabled',
	});
});

Given('diagnostic logging is {word}', async (_world, rawState: string) => {
	if (rawState !== 'enabled' && rawState !== 'disabled') {
		throw new Error(`Expected "enabled" or "disabled", received "${rawState}".`);
	}
	await invokeBddEditorSettings({
		action: 'updateSetting',
		key: 'loggingEnabled',
		value: rawState === 'enabled',
	});
});

When('I enter {string} in the Rhizome folder setting UI', async (_world, value: string) => {
	await invokeBddUiOverlays({ action: 'setRhizomeFolderUi', value });
});

When('I navigate back from the Settings sub-page', async () => {
	await invokeBddUiOverlays({ action: 'navigateSettingsBack' });
});

When('Rhizome reloads on startup', async () => {
	await reloadPluginForStartupCheck();
});

When(
	'I add the step marker {string} in the diagnostic logging bar',
	async (_world, note: string) => {
		await invokeBddUiOverlays({ action: 'addLoggingPanelMarker', note });
	},
);

When('I click {string} in the diagnostic logging bar', async (_world, buttonText: string) => {
	await invokeBddUiOverlays({ action: 'clickLoggingPanelButton', buttonText });
});

Given('mobile emulation is {word}', async (world, rawState: string) => {
	if (rawState !== 'on' && rawState !== 'off') {
		throw new Error(`Expected "on" or "off" for mobile emulation, received "${rawState}".`);
	}
	await setObsidianMobileEmulation(rawState === 'on');
	world.mobileEmulationToggled = true;
});
