import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	auditCodeHealth,
	countFileLines,
	runCheckCodeHealthCli,
} from '../../scripts/check-code-health.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('scripts/check-code-health.mjs (Spec §4.1)', () => {
	const tempDirs: string[] = [];

	function makeTempRepo(files: Readonly<Record<string, string>>): string {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rhizome-code-health-'));
		tempDirs.push(root);
		for (const [rel, content] of Object.entries(files)) {
			const abs = path.join(root, rel);
			fs.mkdirSync(path.dirname(abs), { recursive: true });
			fs.writeFileSync(abs, content, 'utf8');
		}
		return root;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0, tempDirs.length)) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it('passes with zero violations against the live repository', () => {
		const logs: string[] = [];
		const errs: string[] = [];
		const code = runCheckCodeHealthCli([], {
			repoRoot: REPO_ROOT,
			stdout: (msg) => logs.push(msg),
			stderr: (msg) => errs.push(msg),
		});

		expect(errs).toEqual([]);
		expect(code).toBe(0);
		expect(logs[0]).toMatch(/Code-health check passed/);
	}, 15_000);

	it('counts lines accurately across LF, CRLF, and trailing-newline variants', () => {
		expect(countFileLines('')).toBe(0);
		expect(countFileLines('a\nb\n')).toBe(2);
		expect(countFileLines('a\r\nb\r\nc')).toBe(3);
	});

	it('flags default >350, main.ts >250, ratcheted ceiling overflow, downward ratchet shrink, and stale ceiling entries', () => {
		const over350 = `${Array.from({ length: 351 }, (_, i) => `export const x${i} = ${i};`).join('\n')}\n`;
		const over250 = `${Array.from({ length: 251 }, (_, i) => `export const m${i} = ${i};`).join('\n')}\n`;
		const lines360 = `${Array.from({ length: 360 }, (_, i) => `export const s${i} = ${i};`).join('\n')}\n`;
		const lines340 = `${Array.from({ length: 340 }, (_, i) => `export const d${i} = ${i};`).join('\n')}\n`;

		const repo = makeTempRepo({
			'src/core/big.ts': over350,
			'src/main.ts': over250,
			'src/adapters/ratcheted.ts': lines360,
			'src/adapters/shrunk-by-30.ts': lines360,
			'src/adapters/dropped-under-cap.ts': lines340,
		});

		const res = auditCodeHealth({
			repoRoot: repo,
			legacyFileCeilings: {
				'src/adapters/ratcheted.ts': 355,
				'src/adapters/shrunk-by-30.ts': 390,
				'src/adapters/dropped-under-cap.ts': 380,
				'src/adapters/deleted-file.ts': 500,
			},
			structuralExemptions: {},
			moduleStateAllowlist: new Set(),
		});

		expect(res.ok).toBe(false);
		expect(res.violations.map((v) => `${v.rule}:${v.file}`)).toEqual([
			'file-size-ratchet:src/adapters/dropped-under-cap.ts',
			'file-size-ceiling:src/adapters/ratcheted.ts',
			'file-size-ratchet:src/adapters/shrunk-by-30.ts',
			'file-size-ceiling:src/core/big.ts',
			'file-size-ceiling:src/main.ts',
			'stale-file-ceiling:src/adapters/deleted-file.ts',
		]);
	});

	it('flags *ForTesting exports, oracle* exports, and oracle*.ts files inside src/', () => {
		const repo = makeTempRepo({
			'src/core/search/oracle.ts': 'export const ok = 1;\n',
			'src/core/templates/leak.ts': [
				'export function helperForTesting(): void {}',
				'export const oracleEvaluateVault = () => null;',
				'',
			].join('\n'),
		});

		const res = auditCodeHealth({
			repoRoot: repo,
			legacyFileCeilings: {},
			structuralExemptions: {},
			moduleStateAllowlist: new Set(),
		});

		expect(res.ok).toBe(false);
		const rules = res.violations.map((v) => `${v.rule}:${v.file}:${v.line}`);
		expect(rules).toEqual([
			'test-only-symbol:src/core/search/oracle.ts:1',
			'test-only-symbol:src/core/templates/leak.ts:1',
			'test-only-symbol:src/core/templates/leak.ts:2',
		]);
	});

	it('flags un-allowlisted top-level let/var, mutable Map/Set, scratch registers, and stale allowlist entries while allowing BoundedLruMap and ReadonlySet', () => {
		const repo = makeTempRepo({
			'src/core/state.ts': [
				"import { BoundedLruMap } from './cache/bounded-lru-map';",
				'let unguardedCounter = 0;',
				'const rawCache = new Map<string, number>();',
				'const scratch_REG_L = { tag: "vacuous" };',
				'let allowedSingleton: object | null = null;',
				'const staticLookup: ReadonlySet<string> = new Set(["a", "b"]);',
				'const lru = new BoundedLruMap<string, number>(32);',
				'const weak = new WeakMap<object, number>();',
				'export const readAll = () => [unguardedCounter, rawCache, scratch_REG_L, allowedSingleton, staticLookup, lru, weak];',
				'',
			].join('\n'),
		});

		const res = auditCodeHealth({
			repoRoot: repo,
			legacyFileCeilings: {},
			structuralExemptions: {},
			moduleStateAllowlist: new Set([
				'src/core/state.ts::allowedSingleton',
				'src/core/state.ts::staleRemovedSingleton',
			]),
		});

		expect(res.ok).toBe(false);
		expect(res.violations.map((v) => `${v.rule}:${v.line}`)).toEqual([
			'mutable-module-state:2',
			'mutable-module-state:3',
			'mutable-module-state:4',
			'stale-module-state-allowlist:1',
		]);
	});

	it('flags hexagonal boundary violations and ambient Temporal usage while permitting @js-temporal/polyfill', () => {
		const repo = makeTempRepo({
			'src/core/bad-hex.ts': [
				"import { App } from 'obsidian';",
				"import { ChangeSet } from '@codemirror/state';",
				"import 'fake-indexeddb/auto';",
				"import { x } from '../adapters/idb-connection';",
				'export const bad1 = Temporal.Now.instant();',
				'export const bad2 = globalThis.Temporal;',
				'export const bad3 = window.Temporal;',
				'export type Used = [App, ChangeSet, typeof x];',
				'',
			].join('\n'),
			'src/core/good-temporal.ts': [
				"import { Temporal } from '@js-temporal/polyfill';",
				'export const epochZero = Temporal.Instant.fromEpochMilliseconds(0);',
				'',
			].join('\n'),
		});

		const errs: string[] = [];
		const exitCode = runCheckCodeHealthCli([], {
			repoRoot: repo,
			legacyFileCeilings: {},
			structuralExemptions: {},
			moduleStateAllowlist: new Set(),
			stderr: (msg) => errs.push(msg),
		});

		expect(exitCode).toBe(1);
		const res = auditCodeHealth({
			repoRoot: repo,
			legacyFileCeilings: {},
			structuralExemptions: {},
			moduleStateAllowlist: new Set(),
		});
		expect(res.violations.filter((v) => v.file === 'src/core/good-temporal.ts')).toEqual([]);
		expect(res.violations.map((v) => `${v.rule}:${v.line}`)).toEqual([
			'hexagonal-boundary:1',
			'hexagonal-boundary:2',
			'hexagonal-boundary:3',
			'hexagonal-boundary:4',
			'ambient-temporal:5',
			'ambient-temporal:6',
			'ambient-temporal:7',
		]);
		expect(errs.join('\n')).toContain('[hexagonal-boundary]');
		expect(errs.join('\n')).toContain('[ambient-temporal]');
	});

	it('flags mockPath/optional-method leaks, eslint.config.mts ordering inversion, .npmrc save-exact, and package/manifest/versions drift', () => {
		const repo = makeTempRepo({
			'src/adapters/leak.ts': [
				'export const readLeaf = (l: { mockPath?: string }, v: unknown, ed: unknown, leaf: unknown) => [',
				'  l.mockPath,',
				'  (v as { getAllFolders?: () => unknown[]; getFileByPath?: (p: string) => unknown; getRoot?: () => unknown }).getAllFolders,',
				'  (ed as { posToOffset?: (p: unknown) => number; transaction?: (t: unknown) => void; getLine?: (n: number) => string }).posToOffset,',
				'  (leaf as { getViewState?: () => unknown }).getViewState,',
				'];',
				'',
			].join('\n'),
			'eslint.config.mts': [
				'export default [',
				"  { files: ['src/core/**/*.ts', 'src/ports/**/*.ts'], rules: {} },",
				"  { files: ['src/**/*.ts'], rules: {} },",
				'];',
				'',
			].join('\n'),
			'.npmrc': 'save-exact=true\n',
			'package.json': JSON.stringify({
				version: '0.2.1',
				dependencies: { liquidjs: '^10.31.0' },
				devDependencies: { typescript: '^5.9.3', vitest: '4.1.12' },
			}),
			'manifest.json': JSON.stringify({
				id: 'rhizome',
				version: '0.2.0',
				minAppVersion: '1.15.1',
				isDesktopOnly: false,
			}),
			'versions.json': JSON.stringify({
				'0.2.0': '1.15.1',
			}),
		});

		const res = auditCodeHealth({
			repoRoot: repo,
			legacyFileCeilings: {},
			structuralExemptions: {},
			moduleStateAllowlist: new Set(),
		});

		expect(res.ok).toBe(false);
		expect(res.violations.map((v) => `${v.rule}:${v.file}`)).toEqual([
			'mock-leak:src/adapters/leak.ts',
			'mock-leak:src/adapters/leak.ts',
			'mock-leak:src/adapters/leak.ts',
			'mock-leak:src/adapters/leak.ts',
			'mock-leak:src/adapters/leak.ts',
			'mock-leak:src/adapters/leak.ts',
			'mock-leak:src/adapters/leak.ts',
			'mock-leak:src/adapters/leak.ts',
			'mock-leak:src/adapters/leak.ts',
			'eslint-config-order:eslint.config.mts',
			'manifest-versions-invariant:.npmrc',
			'manifest-versions-invariant:package.json',
			'manifest-versions-invariant:package.json',
			'manifest-versions-invariant:package.json',
			'manifest-versions-invariant:manifest.json',
			'manifest-versions-invariant:versions.json',
		]);
	});

	it('flags cross-vault localStorage in src/** and styles.css #hex / hardcoded rgb-hsl / !important / :has() while allowing var(--color-*-rgb) and comments', () => {
		const repo = makeTempRepo({
			'src/ui/storage.ts': [
				'export const a = localStorage.getItem("x");',
				'export const b = window.localStorage;',
				'export const c = globalThis.localStorage;',
				'export const d = window["localStorage"];',
				'export const ok = (app: { loadLocalStorage: (k: string) => unknown }) => app.loadLocalStorage("x");',
				'',
			].join('\n'),
			'styles.css': [
				'/* Comment with #ff00aa, rgb(1, 2, 3), !important, and .foo:has(.bar) */',
				'.rhizome-ok {',
				'  color: rgb(var(--color-green-rgb));',
				'  background: rgba(var(--color-orange-rgb), 0.25);',
				'  content: "#123456 !important :has(x)";',
				'}',
				'.rhizome-bad:has(.child) {',
				'  color: #1a2b3c;',
				'  background: rgb(255, 0, 0);',
				'  border-color: rgba(0, 0, 0, 0.4);',
				'  outline-color: hsl(120, 50%, 50%);',
				'  display: block !important;',
				'}',
				'',
			].join('\n'),
		});

		const res = auditCodeHealth({
			repoRoot: repo,
			legacyFileCeilings: {},
			structuralExemptions: {},
			moduleStateAllowlist: new Set(),
		});

		expect(res.ok).toBe(false);
		expect(res.violations.map((v) => `${v.rule}:${v.file}:${v.line}`)).toEqual([
			'cross-vault-localstorage:src/ui/storage.ts:1',
			'cross-vault-localstorage:src/ui/storage.ts:2',
			'cross-vault-localstorage:src/ui/storage.ts:3',
			'cross-vault-localstorage:src/ui/storage.ts:4',
			'css-theme-hygiene:styles.css:7',
			'css-theme-hygiene:styles.css:8',
			'css-theme-hygiene:styles.css:9',
			'css-theme-hygiene:styles.css:10',
			'css-theme-hygiene:styles.css:11',
			'css-theme-hygiene:styles.css:12',
		]);

		// Verify checkEslintFlatConfigOrdering catches missing window.localStorage even when window.Temporal and globalThis.localStorage exist
		const missingWindowLsRepo = makeTempRepo({
			'src/core/ok.ts': 'export const x = 1;\n',
			'eslint.config.mts': [
				'export default [',
				"  { files: ['src/**/*.ts'], rules: {",
				"    'no-restricted-globals': ['error', { name: 'localStorage' }],",
				"    'no-restricted-properties': ['error', { object: 'window', property: 'Temporal' }, { object: 'globalThis', property: 'localStorage' }, { object: 'Math', property: 'random' }],",
				'  } },',
				"  { files: ['src/core/**/*.ts', 'src/ports/**/*.ts'], rules: {} },",
				'];',
				'',
			].join('\n'),
		});
		const missingWindowLsRes = auditCodeHealth({
			repoRoot: missingWindowLsRepo,
			legacyFileCeilings: {},
			structuralExemptions: {},
			moduleStateAllowlist: new Set(),
		});
		expect(missingWindowLsRes.ok).toBe(false);
		expect(
			missingWindowLsRes.violations.some(
				(v) => v.rule === 'cross-vault-localstorage' && v.file === 'eslint.config.mts',
			),
		).toBe(true);
	});
});
