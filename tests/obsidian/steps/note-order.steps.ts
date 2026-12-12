import { expect } from 'vitest';
import { invokeBddVault } from '../bdd-harness';
import { Then } from '../gherkin-bridge';

Then(
	'in note {string} text {string} should appear before {string}',
	async (_w, path: string, first: string, second: string) => {
		const content = (await invokeBddVault({ action: 'readNote', path })).content ?? '';
		const firstIdx = content.indexOf(first);
		const secondIdx = content.indexOf(second);
		expect(firstIdx, `Expected "${first}" in ${path}, got:\n${content}`).toBeGreaterThanOrEqual(
			0,
		);
		expect(
			secondIdx,
			`Expected "${second}" in ${path}, got:\n${content}`,
		).toBeGreaterThanOrEqual(0);
		expect(
			firstIdx,
			`Expected "${first}" (at ${firstIdx}) before "${second}" (at ${secondIdx}) in:\n${content}`,
		).toBeLessThan(secondIdx);
	},
);
