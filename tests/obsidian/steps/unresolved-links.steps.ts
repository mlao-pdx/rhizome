import { expect } from 'vitest';
import { inspectScenarioOverlays, invokeBddCdpInput, invokeBddUiOverlays } from '../bdd-harness';
import { type BddScenarioWorld, Then, When } from '../gherkin-bridge';

function requireActivePath(world: BddScenarioWorld): string {
	if (!world.activeNotePath) {
		throw new Error('No scenario note is currently open in the workspace.');
	}
	return world.activeNotePath;
}

const CDP_MOD_MASK = process.platform === 'darwin' ? 4 : 2;

When('I click the Reading view link {string}', async (world, linkText: string) => {
	const path = requireActivePath(world);
	world.scratch.lastCdpOutput = await invokeBddCdpInput({
		action: 'click',
		path,
		scope: 'leaf',
		selector: 'a.internal-link',
		text: linkText,
	});
});

When('I click the Live Preview link {string}', async (world, linkText: string) => {
	const path = requireActivePath(world);
	world.scratch.lastCdpOutput = await invokeBddCdpInput({
		action: 'click',
		path,
		scope: 'leaf',
		selector: 'a.cm-underline, .cm-hmd-internal-link, .cm-link',
		text: linkText,
	});
});

When('I Mod-click the editor link {string}', async (world, linkText: string) => {
	const path = requireActivePath(world);
	world.scratch.lastCdpOutput = await invokeBddCdpInput({
		action: 'click',
		path,
		scope: 'leaf',
		selector: '.cm-hmd-internal-link, .cm-link, a.cm-underline',
		text: linkText,
		modifiers: CDP_MOD_MASK,
	});
});

When('I open the editor context menu', async (world) => {
	const path = requireActivePath(world);
	await invokeBddUiOverlays({ action: 'openEditorContextMenu', path });
});

Then('the editor context menu should list {string}', async (_world, expected: string) => {
	const o = await inspectScenarioOverlays();
	expect(o.menuItems, `menuItems=${JSON.stringify(o.menuItems)}`).toContain(expected);
});

Then('the editor context menu should not list {string}', async (_world, forbidden: string) => {
	const o = await inspectScenarioOverlays();
	expect(o.menuItems, `menuItems=${JSON.stringify(o.menuItems)}`).not.toContain(forbidden);
});

When('I choose {string} in the editor context menu', async (_world, title: string) => {
	await invokeBddUiOverlays({ action: 'clickContextMenuItem', title });
});

When('I dismiss the editor context menu', async () => {
	await invokeBddUiOverlays({ action: 'dismissContextMenu' });
});

Then(
	'no Obsidian notice containing {string} should be visible',
	async (_world, forbidden: string) => {
		const o = await inspectScenarioOverlays();
		expect(
			o.notices.some((n) => n.includes(forbidden)),
			`notices=${JSON.stringify(o.notices)}`,
		).toBe(false);
	},
);
