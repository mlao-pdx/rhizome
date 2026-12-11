import { defineConfig } from 'vitest/config';
import path from 'node:path';
import process from 'node:process';

function detectCoverageCliFlag(argv: readonly string[]): boolean {
	let enabled = false;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i]!;
		const lower = arg.toLowerCase();
		if (
			lower === '--no-coverage' ||
			lower === '--coverage=false' ||
			lower === '--coverage.enabled=false'
		) {
			enabled = false;
		} else if (arg === '--coverage' || arg === '--coverage.enabled') {
			const next = argv[i + 1]?.toLowerCase();
			enabled = next !== 'false';
		} else if (arg.startsWith('--coverage=') || arg.startsWith('--coverage.')) {
			enabled = true;
		}
	}
	return enabled;
}

const coverageCliEnabled = detectCoverageCliFlag(process.argv);

export default defineConfig({
	define: {
		__DEV__: 'false',
	},
	test: {
		include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
		exclude: ['**/*.properties.test.ts', '**/*.obsidian.test.ts', 'node_modules/**'],
		environment: 'node',
		env: {
			RHIZOME_VITEST_COVERAGE: coverageCliEnabled ? '1' : '0',
		},
		coverage: {
			provider: 'v8',
			reporter: ['text', 'html'],
			include: ['src/core/**/*.ts'],
			exclude: ['**/*.test.ts', '**/*.properties.test.ts', '**/*.obsidian.test.ts'],
		},
	},
	resolve: {
		alias: {
			'@core': path.resolve(import.meta.dirname, './src/core'),
			'@ports': path.resolve(import.meta.dirname, './src/ports'),
		},
	},
});
