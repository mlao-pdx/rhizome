import { runProbe } from '../../../scripts/obsidian-ctl.mjs';
import { invokeBddEditorSettings, setObsidianMobileEmulation } from '../bdd-harness';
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

Given('mobile emulation is {word}', async (world, rawState: string) => {
	if (rawState !== 'on' && rawState !== 'off') {
		throw new Error(`Expected "on" or "off" for mobile emulation, received "${rawState}".`);
	}
	await setObsidianMobileEmulation(rawState === 'on');
	world.mobileEmulationToggled = true;
});
