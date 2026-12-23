import { expect } from 'vitest';
import { inspectScenarioNoteDom, invokeBddTreeOrder } from '../bdd-harness';
import { type BddScenarioWorld, Given, type PickleDocString, Then, When } from '../gherkin-bridge';
import type { BddTreeOrderConfigureInput } from '../probes/bdd-tree-order-helpers';

function activeNote(world: BddScenarioWorld): string {
	if (!world.activeNotePath) throw new Error('No scenario note is currently open.');
	return world.activeNotePath;
}

When('Notebook Navigator is disabled', async () => {
	const res = await invokeBddTreeOrder({ action: 'setEnabled', enabled: false });
	expect(res.isActive).toBe(false);
});

When('Notebook Navigator is enabled', async () => {
	const res = await invokeBddTreeOrder({ action: 'setEnabled', enabled: true });
	expect(res.isActive).toBe(true);
});

Given('Notebook Navigator is configured with JSON:', async (_world, docString: PickleDocString) => {
	const patch = JSON.parse(docString.content) as BddTreeOrderConfigureInput;
	const res = await invokeBddTreeOrder({ action: 'configure', patch });
	expect(res.isActive).toBe(true);
});

When(
	'Notebook Navigator settings are updated with JSON:',
	async (_world, docString: PickleDocString) => {
		const patch = JSON.parse(docString.content) as BddTreeOrderConfigureInput;
		const res = await invokeBddTreeOrder({ action: 'configure', patch });
		expect(res.isActive).toBe(true);
	},
);

Then(
	'in the rendered Rhizome block text {string} should appear before {string}',
	async (world, first: string, second: string) => {
		const snap = await inspectScenarioNoteDom(activeNote(world));
		expect(snap.codeblocks.length, `viewText=${snap.viewText}`).toBeGreaterThan(0);
		const text = snap.codeblocks[0]!.text;
		const firstIdx = text.indexOf(first);
		const secondIdx = text.indexOf(second);
		expect(firstIdx, `Expected "${first}" in:\n${text}`).toBeGreaterThanOrEqual(0);
		expect(secondIdx, `Expected "${second}" in:\n${text}`).toBeGreaterThanOrEqual(0);
		expect(
			firstIdx,
			`Expected "${first}" (${firstIdx}) before "${second}" (${secondIdx}) in:\n${text}`,
		).toBeLessThan(secondIdx);
	},
);
