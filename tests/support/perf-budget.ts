/**
 * Wall-clock ceiling multiplier applied when running under CI shared runners
 * or V8 precise block coverage instrumentation.
 */
export const RELAXED_PERF_BUDGET_MULTIPLIER = 5;

/**
 * Explicit Vitest per-test timeout (ms) for 20,000-note fixture setup + benchmark assertions.
 */
export const BULK_20K_TEST_TIMEOUT_MS = 15_000;

function isEnvFlagEnabled(raw: string | undefined): boolean {
	if (raw === undefined) return false;
	const normalized = raw.trim().toLowerCase();
	return normalized.length > 0 && normalized !== '0' && normalized !== 'false';
}

/**
 * Returns `true` when running in CI or with V8 block coverage enabled
 * (`RHIZOME_VITEST_COVERAGE` or `NODE_V8_COVERAGE`), treating `'0'` and `'false'` as disabled.
 */
export function isRelaxedPerfEnv(
	env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
	return (
		isEnvFlagEnabled(env.CI) ||
		isEnvFlagEnabled(env.RHIZOME_VITEST_COVERAGE) ||
		isEnvFlagEnabled(env.NODE_V8_COVERAGE)
	);
}

/**
 * Returns `baseMs` during normal local test runs and `baseMs * RELAXED_PERF_BUDGET_MULTIPLIER`
 * when CI or V8 coverage instrumentation is active.
 */
export function perfBudgetMs(
	baseMs: number,
	env: Readonly<Record<string, string | undefined>> = process.env,
): number {
	return isRelaxedPerfEnv(env) ? baseMs * RELAXED_PERF_BUDGET_MULTIPLIER : baseMs;
}
