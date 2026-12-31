import obsidianmd from 'eslint-plugin-obsidianmd';
import tsdoc from 'eslint-plugin-tsdoc';
import globals from 'globals';
import prettier from 'eslint-config-prettier';
import { globalIgnores, defineConfig } from 'eslint/config';
import tsdocSingleRemarks from './eslint-rules/tsdoc-single-remarks.ts';

export default defineConfig(
	globalIgnores([
		'node_modules',
		'dist',
		'coverage',
		'site',
		'.cache',
		'.venv',
		'esbuild.config.mjs',
		'version-bump.mjs',
		'versions.json',
		'main.js',
		'package.json',
		'package-lock.json',
		'tsconfig.json',
		'scripts/promote-fast-check.mjs',
		'scripts/check-licenses.mjs',
		'scripts/check-licenses.d.mts',
		'scripts/generate-railroad.mjs',
		'scripts/generate-railroad.d.mts',
		'scripts/audit-bundle.mjs',
		'scripts/release.mjs',
		'scripts/release.d.mts',
		'scripts/release-notes.mjs',
		'scripts/release-notes.d.mts',
		'scripts/obsidian-ctl.mjs',
		'scripts/obsidian-ctl.d.mts',
		'scripts/check-code-health.mjs',
		'scripts/check-code-health.d.mts',
		'scripts/check-commit-msg.mjs',
		'scripts/check-commit-msg.d.mts',
		'scripts/verify-push.mjs',
		'scripts/verify-push.d.mts',
	]),
	{
		files: ['**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}'],
		languageOptions: {
			globals: {
				...globals.browser,
				__DEV__: 'readonly',
			},
		},
	},
	{
		languageOptions: {
			parserOptions: {
				projectService: {
					allowDefaultProject: [
						'eslint.config.mts',
						'vitest.config.ts',
						'vitest.properties.config.ts',
						'vitest.obsidian.config.ts',
					],
				},
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
	{
		files: ['tests/**/*.ts'],
		languageOptions: {
			globals: {
				...globals.node,
			},
		},
	},
	...obsidianmd.configs.recommended,
	{
		files: [
			'tests/**/*.ts',
			'vitest.config.ts',
			'vitest.properties.config.ts',
			'vitest.obsidian.config.ts',
		],
		rules: {
			'import/no-nodejs-modules': 'off',
			'obsidianmd/no-nodejs-modules': 'off',
		},
	},
	{
		files: ['**/*.ts'],
		plugins: {
			tsdoc,
			local: { rules: { 'tsdoc-single-remarks': tsdocSingleRemarks } },
		},
		rules: {
			'tsdoc/syntax': 'error',
			'local/tsdoc-single-remarks': 'error',
		},
	},
	{
		// `fake-indexeddb` is a test-only shim. It must never reach a
		// production path: the adapter gets IndexedDB from the ambient
		// globals (or an injected `IDBFactory`), and the shim is wired in
		// only from `tests/`. Ambient `Temporal` (`Temporal`, `globalThis.Temporal`,
		// `window.Temporal`) is also banned across `src/**` so every module
		// uses the pinned `@js-temporal/polyfill` runtime and branding.
		// IMPORTANT: Keep this broad `src/**/*.ts` block BEFORE the narrower
		// `src/core/**/*.ts` + `src/ports/**/*.ts` block below so ESLint
		// flat-config rule replacement never overwrites the hexagonal
		// `no-restricted-imports` union.
		files: ['src/**/*.ts'],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							group: ['fake-indexeddb', 'fake-indexeddb/*'],
							message:
								'fake-indexeddb is a test-only shim — production code must use the ambient IndexedDB (or an injected IDBFactory), never the fake.',
						},
					],
				},
			],
			'no-restricted-globals': [
				'error',
				{
					name: 'Temporal',
					message:
						"Import { Temporal } from '@js-temporal/polyfill' instead of relying on ambient global Temporal.",
				},
				{
					name: 'localStorage',
					message:
						'Browser localStorage is shared across all vaults. Use app.loadLocalStorage(key) / app.saveLocalStorage(key, value) instead.',
				},
			],
			'no-restricted-properties': [
				'error',
				{
					object: 'globalThis',
					property: 'Temporal',
					message:
						"Import { Temporal } from '@js-temporal/polyfill' instead of relying on ambient global Temporal.",
				},
				{
					object: 'window',
					property: 'Temporal',
					message:
						"Import { Temporal } from '@js-temporal/polyfill' instead of relying on ambient global Temporal.",
				},
				{
					object: 'globalThis',
					property: 'localStorage',
					message:
						'globalThis.localStorage is shared across all vaults. Use app.loadLocalStorage(key) / app.saveLocalStorage(key, value) instead.',
				},
				{
					object: 'window',
					property: 'localStorage',
					message:
						'window.localStorage is shared across all vaults. Use app.loadLocalStorage(key) / app.saveLocalStorage(key, value) instead.',
				},
				{
					object: 'Math',
					property: 'random',
					message:
						'Math.random() is banned in src/**. Use @core/uncertain/csprng (Web Crypto getRandomValues) or deterministic SplitMix64 QMC.',
				},
			],
		},
	},
	{
		// Narrower hexagon block MUST follow `src/**/*.ts` and carry the
		// complete union of `no-restricted-imports` patterns. Omit
		// `no-restricted-globals` and `no-restricted-properties` here so
		// the `Temporal` bans from `src/**/*.ts` remain inherited.
		files: ['src/core/**/*.ts', 'src/ports/**/*.ts'],
		rules: {
			'no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							group: ['obsidian', 'obsidian/*'],
							message:
								'src/core and src/ports must not import obsidian at runtime — depend on a @ports/* interface instead.',
						},
						{
							group: ['@codemirror/*'],
							message:
								'src/core and src/ports must not import @codemirror/* — keep editor integrations in src/adapters or src/ui.',
						},
						{
							group: ['fake-indexeddb', 'fake-indexeddb/*'],
							message:
								'fake-indexeddb is a test-only shim — production code must use the ambient IndexedDB (or an injected IDBFactory), never the fake.',
						},
						{
							group: [
								'../adapters',
								'../adapters/**',
								'../../adapters',
								'../../adapters/**',
								'../../../adapters',
								'../../../adapters/**',
								'../../../../adapters/**',
								'../ui',
								'../ui/**',
								'../../ui',
								'../../ui/**',
								'../../../ui',
								'../../../ui/**',
								'../../../../ui/**',
								'../main',
								'../../main',
								'../../../main',
								'../settings',
								'../../settings',
								'../../../settings',
								'@adapters',
								'@adapters/*',
								'@ui',
								'@ui/*',
							],
							message:
								'src/core and src/ports must not import outside the hexagon (adapters, ui, main, or settings).',
						},
					],
				},
			],
		},
	},
	prettier,
);
