import { expect } from 'vitest';
import { inspectInlinePropertiesSidebarDom, invokeBddCdpInput } from '../bdd-harness';
import { type PickleTable, Then, When } from '../gherkin-bridge';

When('I click row {int} in the Inline Properties sidebar', async (world, rowIndex: number) => {
	const res = await invokeBddCdpInput({
		action: 'click',
		scope: 'sidebar',
		selector: '.rhizome-inline-properties-row',
		index: rowIndex,
	});
	world.scratch.lastCdpOutput = res;
});

When('I click the Inline Properties sidebar header', async (world) => {
	const res = await invokeBddCdpInput({
		action: 'click',
		scope: 'sidebar',
		selector: '.rhizome-inline-properties-header',
		index: 0,
	});
	world.scratch.lastCdpOutput = res;
});

Then('the Inline Properties sidebar should have {int} open leaf', async (_world, count: number) => {
	const snap = await inspectInlinePropertiesSidebarDom();
	expect(snap.openLeafCount, JSON.stringify(snap)).toBe(count);
});

Then('the Inline Properties sidebar should track note {string}', async (_world, title: string) => {
	const snap = await inspectInlinePropertiesSidebarDom();
	expect(snap.noteTitle, JSON.stringify(snap)).toBe(title);
});

Then(
	'the Inline Properties sidebar should show empty message {string}',
	async (_world, expectedMessage: string) => {
		const snap = await inspectInlinePropertiesSidebarDom();
		expect(snap.emptyMessage, JSON.stringify(snap)).toBe(expectedMessage);
		expect(snap.rows, JSON.stringify(snap)).toEqual([]);
	},
);

Then('the Inline Properties sidebar should show rows:', async (_world, table: PickleTable) => {
	const snap = await inspectInlinePropertiesSidebarDom();
	const dataRows = table.rows.slice(1);
	const expected = dataRows.map((r) => ({
		line: (r.cells[0]?.value ?? '').trim(),
		key: (r.cells[1]?.value ?? '').trim(),
		contexts: (r.cells[2]?.value ?? '').trim(),
		value: (r.cells[3]?.value ?? '').trim(),
	}));
	const actual = snap.rows.map((r) => ({
		line: r.line,
		key: r.key,
		contexts: r.contexts,
		value: r.value,
	}));
	expect(actual, JSON.stringify(snap)).toEqual(expected);
});

Then(
	'the Inline Properties sidebar active row indices should be {string}',
	async (_world, expectedSpec: string) => {
		const snap = await inspectInlinePropertiesSidebarDom();
		const activeIndices = snap.rows
			.map((row, idx) => (row.isActive ? idx : -1))
			.filter((idx) => idx >= 0);
		const expected =
			expectedSpec.trim().toLowerCase() === 'none' || expectedSpec.trim() === ''
				? []
				: expectedSpec
						.split(',')
						.map((s) => Number(s.trim()))
						.filter((n) => !Number.isNaN(n));
		expect(activeIndices, JSON.stringify(snap)).toEqual(expected);
	},
);
