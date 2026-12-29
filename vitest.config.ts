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

const NON_UNIT_EXCLUDES = [
	'**/*.properties.test.ts',
	'**/*.obsidian.test.ts',
	'node_modules/**',
] as const;

/**
 * Wall-clock 20k-vault benchmark suites and tight real-timer suites that run serially
 * (`sequence.groupOrder: 1`, `fileParallelism: false`) after parallel unit suites finish
 * so multi-worker CPU contention never skews latency assertions.
 */
const SERIAL_BENCHMARK_TESTS = [
	'tests/unit/active-query-roster.test.ts',
	'tests/unit/backlink-index.test.ts',
	'tests/unit/search-evaluator.test.ts',
	'tests/unit/duration-algebra-and-filter.test.ts',
	'tests/unit/dev-quiescence.test.ts',
] as const;

export default defineConfig({
	define: {
		__DEV__: 'false',
	},
	test: {
		environment: 'node',
		env: {
			RHIZOME_VITEST_COVERAGE: coverageCliEnabled ? '1' : '0',
		},
		projects: [
			{
				extends: true,
				test: {
					name: 'unit',
					include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
					exclude: [...NON_UNIT_EXCLUDES, ...SERIAL_BENCHMARK_TESTS],
					sequence: {
						groupOrder: 0,
					},
				},
			},
			{
				extends: true,
				test: {
					name: 'unit-serial',
					include: [...SERIAL_BENCHMARK_TESTS],
					exclude: [...NON_UNIT_EXCLUDES],
					fileParallelism: false,
					sequence: {
						groupOrder: 1,
					},
				},
			},
		],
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
