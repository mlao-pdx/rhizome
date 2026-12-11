import { expect } from 'vitest';
import { inspectScenarioNoteDom, invokeBddCdpInput } from '../bdd-harness';
import { type BddScenarioWorld, type PickleTable, Then, When } from '../gherkin-bridge';

function activeNote(world: BddScenarioWorld): string {
	if (!world.activeNotePath) throw new Error('No scenario note is currently open.');
	return world.activeNotePath;
}

async function firstWorkbench(world: BddScenarioWorld) {
	const snap = await inspectScenarioNoteDom(activeNote(world));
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

function expectWord<T extends string>(raw: string, allowed: readonly T[]): T {
	if (!allowed.includes(raw as T)) {
		throw new Error(`Expected ${allowed.join(' or ')}, received "${raw}".`);
	}
	return raw as T;
}

async function findExplainCalloutIndex(notePath: string, titleQuery: string): Promise<number> {
	const snap = await inspectScenarioNoteDom(notePath);
	const wb = snap.workbenches[0];
	if (!wb) throw new Error(`No rendered rhizome-sample workbench found on "${notePath}".`);
	const idx = wb.explainCallouts.findIndex((c) => c.title.includes(titleQuery));
	if (idx === -1) {
		const titles = wb.explainCallouts.map((c) => c.title).join(', ');
		throw new Error(
			`Explain callout matching "${titleQuery}" not found (available: [${titles}]).`,
		);
	}
	return idx;
}

async function findNestedCalloutIndices(
	notePath: string,
	parentTitleQuery: string,
	nestedTitleQuery: string,
): Promise<{ readonly parentIdx: number; readonly nestedIdx: number }> {
	const snap = await inspectScenarioNoteDom(notePath);
	const wb = snap.workbenches[0];
	if (!wb) throw new Error(`No rendered rhizome-sample workbench found on "${notePath}".`);
	const parentIdx = wb.explainCallouts.findIndex((c) => c.title.includes(parentTitleQuery));
	if (parentIdx === -1) {
		throw new Error(`Parent explain callout "${parentTitleQuery}" not found.`);
	}
	const parent = wb.explainCallouts[parentIdx]!;
	const nestedIdx = parent.nestedCallouts.findIndex((c) => c.title.includes(nestedTitleQuery));
	if (nestedIdx === -1) {
		const nestedTitles = parent.nestedCallouts.map((c) => c.title).join(', ');
		throw new Error(
			`Nested callout "${nestedTitleQuery}" not found inside "${parentTitleQuery}" (available: [${nestedTitles}]).`,
		);
	}
	return { parentIdx, nestedIdx };
}

async function requireExplainCallout(w: BddScenarioWorld, titleQuery: string) {
	const wb = await firstWorkbench(w);
	const hit = wb.explainCallouts.find((c) => c.title.includes(titleQuery));
	expect(hit, JSON.stringify(wb.explainCallouts)).toBeDefined();
	return hit!;
}

async function requirePreviewCallout(w: BddScenarioWorld, titleQuery: string) {
	const wb = await firstWorkbench(w);
	const hit = wb.previewCallouts.find((c) => c.title.includes(titleQuery));
	expect(hit, JSON.stringify(wb.previewCallouts)).toBeDefined();
	return hit!;
}

When(
	'I hover explain callout {string} in the sample workbench',
	async (world, titleQuery: string) => {
		const path = activeNote(world);
		const idx = await findExplainCalloutIndex(path, titleQuery);
		world.scratch.lastCdpOutput = await invokeBddCdpInput({
			action: 'hover',
			path,
			scope: 'leaf',
			selector: `.rhizome-sample-explain-stack > .callout:nth-child(${idx + 1}) > .callout-title > .callout-fold`,
			index: 0,
		});
	},
);

When(
	'I click explain callout {string} in the sample workbench',
	async (world, titleQuery: string) => {
		const path = activeNote(world);
		const idx = await findExplainCalloutIndex(path, titleQuery);
		world.scratch.lastCdpOutput = await invokeBddCdpInput({
			action: 'click',
			path,
			scope: 'leaf',
			selector: `.rhizome-sample-explain-stack > .callout:nth-child(${idx + 1}) > .callout-title > .callout-fold`,
			index: 0,
		});
	},
);

When(
	'I click nested callout {string} inside explain callout {string} in the sample workbench',
	async (world, nestedTitleQuery: string, parentTitleQuery: string) => {
		const path = activeNote(world);
		const { parentIdx, nestedIdx } = await findNestedCalloutIndices(
			path,
			parentTitleQuery,
			nestedTitleQuery,
		);
		world.scratch.lastCdpOutput = await invokeBddCdpInput({
			action: 'click',
			path,
			scope: 'leaf',
			selector: `.rhizome-sample-explain-stack > .callout:nth-child(${parentIdx + 1}) > .callout-content > .callout:nth-child(${nestedIdx + 1}) > .callout-title > .callout-fold`,
			index: 0,
		});
	},
);

Then('the sample workbench summary should contain {string}', async (w, expected: string) => {
	const wb = await firstWorkbench(w);
	expect(wb.badge).toBe('Sample preview');
	expect(wb.headerSummary).toContain(expected);
});
Then('the sample workbench preview should list:', async (w, table: PickleTable) => {
	expect((await firstWorkbench(w)).previewItems).toEqual(colValues(table));
});
Then('the sample workbench preview should be empty', async (w) => {
	expect((await firstWorkbench(w)).previewBodyText).toBe('');
});
Then(
	'the sample workbench preview callout {string} should be {word}',
	async (w, titleQuery: string, rawState: string) => {
		const mode = expectWord(rawState, ['collapsed', 'expanded'] as const);
		expect((await requirePreviewCallout(w, titleQuery)).collapsed).toBe(mode === 'collapsed');
	},
);
Then(
	'the sample workbench preview callout {string} should contain {string}',
	async (w, titleQuery: string, expected: string) => {
		expect((await requirePreviewCallout(w, titleQuery)).text).toContain(expected);
	},
);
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
	const s = await inspectScenarioNoteDom(activeNote(w));
	expect(s.activeMode).toBe('Live Preview');
	expect(s.workbenches.length).toBeGreaterThan(0);
});
Then('the sample workbench explain callouts should be ordered:', async (w, table: PickleTable) => {
	const wb = await firstWorkbench(w);
	const expectedPrefixes = colValues(table);
	expect(wb.explainCallouts.length, JSON.stringify(wb.explainCallouts)).toBe(
		expectedPrefixes.length,
	);
	expectedPrefixes.forEach((prefix, idx) => {
		expect(wb.explainCallouts[idx]!.title).toContain(prefix);
	});
});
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
Then(
	'the nested callout {string} inside explain callout {string} should be {word}',
	async (w, nestedTitleQuery: string, parentTitleQuery: string, rawState: string) => {
		const mode = expectWord(rawState, ['collapsed', 'expanded'] as const);
		const parent = await requireExplainCallout(w, parentTitleQuery);
		const nested = parent.nestedCallouts.find((c) => c.title.includes(nestedTitleQuery));
		expect(nested, JSON.stringify(parent.nestedCallouts)).toBeDefined();
		expect(nested!.collapsed).toBe(mode === 'collapsed');
	},
);
