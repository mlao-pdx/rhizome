import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
	define: {
		__DEV__: 'true',
	},
	test: {
		include: ['tests/obsidian/**/*.obsidian.test.ts'],
		environment: 'node',
		fileParallelism: false,
		maxConcurrency: 1,
		sequence: {
			concurrent: false,
		},
		testTimeout: 60_000,
		hookTimeout: 60_000,
	},
	resolve: {
		alias: {
			'@core': path.resolve(import.meta.dirname, './src/core'),
			'@ports': path.resolve(import.meta.dirname, './src/ports'),
		},
	},
});
