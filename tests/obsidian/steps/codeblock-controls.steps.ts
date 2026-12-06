import { expect } from 'vitest';
import { inspectScenarioNoteDom } from '../bdd-harness';
import { type BddScenarioWorld, type PickleDocString, Then } from '../gherkin-bridge';

function activeNote(world: BddScenarioWorld): string {
	if (!world.activeNotePath) throw new Error('No scenario note is currently open.');
	return world.activeNotePath;
}

const dom = (world: BddScenarioWorld) => inspectScenarioNoteDom(activeNote(world));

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

Then('the rendered Rhizome block should show a standby callout', async (w) => {
	expect((await firstCodeblock(w)).hasStandbyCallout).toBe(true);
});

Then('the Copy Markdown button should be absent on the Rhizome block', async (w) => {
	expect((await firstCodeblock(w)).hasCopyButton).toBe(false);
});

Then('the Copy Markdown button should be hidden on the Rhizome block', async (w) => {
	const cb = await firstCodeblock(w);
	expect(cb.hasCopyButton).toBe(true);
	expect(cb.isCopyButtonVisible).toBe(false);
});

Then(
	'the Copy Markdown button should be visible and aligned without overlapping top-right icons',
	async (w) => {
		const cb = await firstCodeblock(w);
		expect(cb.hasCopyButton).toBe(true);
		expect(cb.isCopyButtonVisible).toBe(true);
		expect(cb.copyButtonOverlapsTopRightIcons).toBe(false);
		expect(cb.copyButtonLeftOfTopRightIcons).toBe(true);
	},
);

Then('Live Preview should keep the Rhizome block mounted', async (w) => {
	const s = await dom(w);
	expect(s.activeMode).toBe('Live Preview');
	expect(s.codeblocks.length).toBeGreaterThan(0);
});

Then('the copied Markdown clipboard should equal:', async (w, doc: PickleDocString) => {
	expect((await dom(w)).clipboardText).toBe(doc.content);
});

Then(
	'the view should render {int} inert nested {string} codeblock(s) containing {string}',
	async (w, count: number, flavor: string, expected: string) => {
		const hits = (await dom(w)).inertNestedCodeblocks.filter((b) => b.flavor === flavor);
		expect(hits.length).toBe(count);
		if (count > 0) {
			expect(hits[0]!.codeText).toContain(expected);
		}
	},
);

Then(
	'the rendered Rhizome block should have heading level {int} {string}',
	async (w, level: number, text: string) => {
		expect((await firstCodeblock(w)).headings).toContainEqual({ level, text });
	},
);

Then(
	'the sample workbench preview should have heading level {int} {string}',
	async (w, level: number, text: string) => {
		expect((await firstWorkbench(w)).previewHeadings).toContainEqual({ level, text });
	},
);
