import { expect } from 'vitest';
import { runProbe } from '../../../scripts/obsidian-ctl.mjs';
import {
	inspectPluginStatus,
	inspectScenarioOverlays,
	invokeBddEditorSettings,
	invokeBddUiOverlays,
	invokeBddVault,
} from '../bdd-harness';
import { Given, type PickleDocString, type PickleTable, Then, When } from '../gherkin-bridge';
import type { PluginStatusOutput } from '../probes/plugin-status';

async function readCurrentTemplateMappings(): Promise<Array<{ folder: string; template: string }>> {
	const status = await runProbe<PluginStatusOutput>('plugin-status', { settle: false });
	if (!status.ok) {
		throw new Error(`Failed to inspect plugin-status: ${status.error.message}`);
	}
	return (status.data.settings.templateMappings ?? []).map((m) => ({
		folder: m.folder,
		template: m.template,
	}));
}

Given(
	'folder template {string} is mapped to {string}',
	async (_world, folder: string, template: string) => {
		if (!folder.startsWith('Test/')) {
			throw new Error(`BDD folder template mapping must stay under Test/: "${folder}"`);
		}
		const current = await readCurrentTemplateMappings();
		const filtered = current.filter((m) => m.folder.toLowerCase() !== folder.toLowerCase());
		filtered.push({ folder, template });
		await invokeBddEditorSettings({
			action: 'updateSetting',
			key: 'templateMappings',
			value: filtered,
		});
	},
);

When(
	'I add folder {string} with template {string} via the Folder templates setting UI',
	async (_world, folder: string, template: string) => {
		await invokeBddUiOverlays({
			action: 'addTemplateMappingUi',
			folder,
			template,
		});
	},
);

When('I remove {string} via the Folder templates setting UI', async (_world, folder: string) => {
	await invokeBddUiOverlays({ action: 'removeTemplateMappingUi', folder });
});

When(
	'I focus the Folder templates template input with query {string}',
	async (_world, query: string) => {
		await invokeBddUiOverlays({ action: 'focusTemplateMappingTemplateSuggestUi', query });
	},
);

Then('the Folder templates setting should show a validation error', async () => {
	expect((await inspectScenarioOverlays()).settings.templateMappingsValidationError).toBeTruthy();
});

Then('the Folder templates UI list should be empty', async () => {
	expect((await inspectScenarioOverlays()).settings.templateMappingsUiRows).toEqual([]);
});

Then('the Folder templates UI list should be:', async (_world, table: PickleTable) => {
	const snap = await inspectScenarioOverlays();
	const expected = table.rows.map((row) => ({
		folder: (row.cells[0]?.value ?? '').trim(),
		template: (row.cells[1]?.value ?? '').trim(),
	}));
	expect(snap.settings.templateMappingsUiRows).toEqual(expected);
});

Then('the saved folder templates should be:', async (_world, table: PickleTable) => {
	const status = await inspectPluginStatus();
	const expected = table.rows.map((row) => ({
		folder: (row.cells[0]?.value ?? '').trim(),
		template: (row.cells[1]?.value ?? '').trim(),
	}));
	expect(status.settings.templateMappings).toEqual(expected);
});

Then('the Excluded folders UI list under Test should be:', async (_world, table: PickleTable) => {
	const snap = await inspectScenarioOverlays();
	const actualTestRows = snap.settings.excludedFoldersUiRows.filter(
		(f) => f.startsWith('Test/') && !f.startsWith('Test/branch-'),
	);
	const expected = table.rows.map((r) => (r.cells[0]?.value ?? '').trim());
	expect(actualTestRows).toEqual(expected);
});

Then(
	'the template picker item {string} should show badge {string}',
	async (_world, title: string, expectedBadge: string) => {
		const o = await inspectScenarioOverlays();
		expect(o.modal?.kind).toBe('templatePicker');
		const item = o.modal?.pickerItems.find((i) => i.title === title);
		expect(item, JSON.stringify(o.modal?.pickerItems)).toBeDefined();
		expect(item?.badge).toBe(expectedBadge);
	},
);

Then('an Obsidian notice containing {string} should be visible', async (_world, substr: string) => {
	const o = await inspectScenarioOverlays();
	expect(
		o.notices.some((n) => n.includes(substr)),
		`notices=${JSON.stringify(o.notices)}`,
	).toBe(true);
});

Then(
	'the note {string} body should exactly equal:',
	async (_world, path: string, doc: PickleDocString) => {
		const res = await invokeBddVault({ action: 'readNote', path });
		expect(res.exists, `Expected ${path} to exist`).toBe(true);
		const raw = res.content ?? '';
		const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
		expect(body).toBe(doc.content);
	},
);
