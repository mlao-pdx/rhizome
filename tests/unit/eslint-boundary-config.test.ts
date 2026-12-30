import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

function collectRestrictedPatternGroups(ruleConfig: unknown): string[] {
	if (!Array.isArray(ruleConfig) || ruleConfig.length < 2) {
		return [];
	}
	const options = ruleConfig[1] as { patterns?: Array<{ group?: string[] }> } | undefined;
	if (!options?.patterns) {
		return [];
	}
	return options.patterns.flatMap((entry) => entry.group ?? []);
}

describe('eslint hexagonal boundary and ambient Temporal config (M3)', () => {
	const eslint = new ESLint({ cwd: REPO_ROOT });

	it('resolves complete no-restricted-imports and Temporal bans for core and ports', async () => {
		for (const relPath of ['src/core/search/evaluator.ts', 'src/ports/logger-port.ts']) {
			const config = (await eslint.calculateConfigForFile(path.join(REPO_ROOT, relPath))) as {
				rules?: Record<string, unknown>;
			};
			const groups = collectRestrictedPatternGroups(config.rules?.['no-restricted-imports']);

			expect(groups).toContain('obsidian');
			expect(groups).toContain('obsidian/*');
			expect(groups).toContain('@codemirror/*');
			expect(groups).toContain('fake-indexeddb');
			expect(groups).toContain('fake-indexeddb/*');
			expect(groups).toContain('../adapters/**');
			expect(groups).toContain('../../adapters/**');
			expect(groups).toContain('../ui/**');
			expect(groups).toContain('../main');
			expect(groups).toContain('../settings');

			const restrictedGlobals = config.rules?.['no-restricted-globals'] as
				unknown[] | undefined;
			expect(restrictedGlobals?.[0]).toBe(2);
			expect(JSON.stringify(restrictedGlobals)).toContain('"Temporal"');
			expect(JSON.stringify(restrictedGlobals)).toContain('"localStorage"');

			const restrictedProps = config.rules?.['no-restricted-properties'] as
				unknown[] | undefined;
			expect(restrictedProps?.[0]).toBe(2);
			expect(JSON.stringify(restrictedProps)).toContain('"globalThis"');
			expect(JSON.stringify(restrictedProps)).toContain('"window"');
			expect(JSON.stringify(restrictedProps)).toContain('"localStorage"');
		}
	}, 15_000);

	it('resolves fake-indexeddb, Temporal, and localStorage bans for adapters while permitting obsidian/@codemirror', async () => {
		const config = (await eslint.calculateConfigForFile(
			path.join(REPO_ROOT, 'src/adapters/body-scan-idb.ts'),
		)) as { rules?: Record<string, unknown> };

		const groups = collectRestrictedPatternGroups(config.rules?.['no-restricted-imports']);
		expect(groups).toContain('fake-indexeddb');
		expect(groups).toContain('fake-indexeddb/*');
		expect(groups).not.toContain('obsidian');
		expect(groups).not.toContain('@codemirror/*');

		const restrictedGlobals = config.rules?.['no-restricted-globals'] as unknown[] | undefined;
		expect(restrictedGlobals?.[0]).toBe(2);
		expect(JSON.stringify(restrictedGlobals)).toContain('"Temporal"');
		expect(JSON.stringify(restrictedGlobals)).toContain('"localStorage"');

		const restrictedProps = config.rules?.['no-restricted-properties'] as unknown[] | undefined;
		expect(restrictedProps?.[0]).toBe(2);
		expect(JSON.stringify(restrictedProps)).toContain('"globalThis"');
		expect(JSON.stringify(restrictedProps)).toContain('"window"');
		expect(JSON.stringify(restrictedProps)).toContain('"localStorage"');
	}, 15_000);

	it('flags restricted imports, ambient Temporal, and cross-vault localStorage usage in lintText without false-positiving app.loadLocalStorage', async () => {
		const targetFile = path.join(REPO_ROOT, 'src/core/search/evaluator.ts');
		const source = [
			"import { App } from 'obsidian';",
			"import { ChangeSet } from '@codemirror/state';",
			"import 'fake-indexeddb/auto';",
			"import { BodyScanIdbStore } from '../../adapters/body-scan-idb';",
			'export const badGlobal = typeof Temporal;',
			'export const badGlobalThis = globalThis.Temporal;',
			'export const badWindow = window.Temporal;',
			'export const badLs1 = localStorage.getItem("k");',
			'export const badLs2 = window.localStorage;',
			'export const badLs3 = globalThis.localStorage;',
			'export type Used = [App, ChangeSet, BodyScanIdbStore];',
			'',
		].join('\n');

		const [result] = await eslint.lintText(source, { filePath: targetFile });
		expect(result).toBeDefined();
		const messages = result!.messages;

		const importViolations = messages.filter((m) => m.ruleId === 'no-restricted-imports');
		expect(importViolations.map((m) => m.line)).toEqual([1, 2, 3, 4]);

		const globalViolations = messages.filter((m) => m.ruleId === 'no-restricted-globals');
		expect(globalViolations.map((m) => m.line)).toEqual([5, 8]);
		expect(globalViolations[0]?.message).toContain('@js-temporal/polyfill');
		expect(globalViolations[1]?.message).toContain('loadLocalStorage');

		const propViolations = messages.filter((m) => m.ruleId === 'no-restricted-properties');
		expect(propViolations.map((m) => m.line)).toEqual([6, 7, 9, 10]);
		expect(propViolations[0]?.message).toContain('@js-temporal/polyfill');
		expect(propViolations[2]?.message).toContain('loadLocalStorage');

		const explainFile = path.join(
			REPO_ROOT,
			'src/core/templates/explain/query-explain-renderer.ts',
		);
		const [allowedResult] = await eslint.lintText(
			[
				"import { Temporal } from '@js-temporal/polyfill';",
				"import { resolveTemplateFolders } from '../vault-liquid-fs';",
				'export const ok = [Temporal.Now, resolveTemplateFolders];',
				'',
			].join('\n'),
			{ filePath: explainFile },
		);
		const boundaryErrors = allowedResult!.messages.filter((m) =>
			['no-restricted-imports', 'no-restricted-globals', 'no-restricted-properties'].includes(
				m.ruleId ?? '',
			),
		);
		expect(boundaryErrors).toEqual([]);
	}, 30_000);
});
