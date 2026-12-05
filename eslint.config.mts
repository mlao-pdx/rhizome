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
		'esbuild.config.mjs',
		'version-bump.mjs',
		'versions.json',
		'main.js',
		'package.json',
		'package-lock.json',
		'tsconfig.json',
		'scripts/promote-fast-check.mjs',
		'scripts/check-licenses.mjs',
		'scripts/generate-railroad.mjs',
		'scripts/generate-railroad.d.mts',
		'scripts/audit-bundle.mjs',
		'scripts/release.mjs',
		'scripts/release.d.mts',
		'scripts/release-notes.mjs',
		'scripts/release-notes.d.mts',
		'scripts/obsidian-ctl.mjs',
		'scripts/obsidian-ctl.d.mts',
		'scripts/sync-user-docs.mjs',
		'scripts/sync-user-docs.d.mts',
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
					],
				},
			],
		},
	},
	{
		// `fake-indexeddb` is a test-only shim. It must never reach a
		// production path: the adapter gets IndexedDB from the ambient
		// globals (or an injected `IDBFactory`), and the
		// shim is wired in only from `tests/`. Separate block from the
		// hexagon rule above because its scope is all of `src/**`, not just
		// core/ports.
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
		},
	},
	prettier,
);
