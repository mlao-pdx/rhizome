import type { Context } from 'liquidjs';
import type { LiquidFilterThis } from './projection-evaluator';

export interface MutableRenderTimeLimiter {
	limit?: number;
	check?: (now?: number) => void;
}

interface RenderLimitPauseState {
	depth: number;
	pausedAtMs: number;
}

const renderLimitPauseStates = new WeakMap<object, RenderLimitPauseState>();

/**
 * Reads a monotonic millisecond timestamp matching LiquidJS's internal `getPerformance().now()`
 * clock source, falling back to `Date.now()` if `performance.now` is unavailable.
 */
export function readMonotonicNowMs(): number {
	if (
		typeof performance === 'object' &&
		performance !== null &&
		typeof performance.now === 'function'
	) {
		return performance.now();
	}
	return Date.now();
}

function extractMutableRenderLimiter(
	ctxOrLimiter: Context | MutableRenderTimeLimiter | null | undefined,
): (MutableRenderTimeLimiter & object) | null {
	if (!ctxOrLimiter || typeof ctxOrLimiter !== 'object') {
		return null;
	}
	if (
		'renderLimit' in ctxOrLimiter &&
		ctxOrLimiter.renderLimit &&
		typeof ctxOrLimiter.renderLimit === 'object'
	) {
		const candidate = ctxOrLimiter.renderLimit as unknown as MutableRenderTimeLimiter & object;
		return typeof candidate.check === 'function' ? candidate : null;
	}
	const direct = ctxOrLimiter as unknown as MutableRenderTimeLimiter & object;
	return typeof direct.check === 'function' ? direct : null;
}

/**
 * Pauses `ctx.renderLimit` while an interactive modal (`{% prompt %}` / `{% suggest %}`) awaits
 * user input, returning an idempotent `resume()` callback.
 */
export function pauseRenderLimit(
	ctxOrLimiter: Context | MutableRenderTimeLimiter | null | undefined,
): () => void {
	const limiter = extractMutableRenderLimiter(ctxOrLimiter);
	if (limiter === null || typeof limiter.check !== 'function') {
		return () => {};
	}

	const existing = renderLimitPauseStates.get(limiter);
	if (!existing || existing.depth === 0) {
		const now = readMonotonicNowMs();
		limiter.check(now);
		renderLimitPauseStates.set(limiter, { depth: 1, pausedAtMs: now });
	} else {
		existing.depth += 1;
	}

	let resumed = false;
	return () => {
		if (resumed) {
			return;
		}
		resumed = true;
		const current = renderLimitPauseStates.get(limiter);
		if (!current || current.depth <= 0) {
			return;
		}
		current.depth -= 1;
		if (current.depth === 0) {
			const elapsedMs = Math.max(0, readMonotonicNowMs() - current.pausedAtMs);
			if (
				typeof limiter.limit === 'number' &&
				Number.isFinite(limiter.limit) &&
				elapsedMs > 0
			) {
				limiter.limit += elapsedMs;
			}
			renderLimitPauseStates.delete(limiter);
		}
	};
}

/**
 * Executes `fn` with `ctx.renderLimit` paused across async modal wait time, guaranteeing
 * idempotent clock resumption across normal resolution, modal `Escape` cancellation, and throws.
 */
export async function withPausedRenderLimit<T>(
	ctxOrLimiter: Context | MutableRenderTimeLimiter | null | undefined,
	fn: () => Promise<T> | T,
): Promise<T> {
	const resume = pauseRenderLimit(ctxOrLimiter);
	try {
		return await fn();
	} finally {
		resume();
	}
}

/**
 * Checks the active LiquidJS `ctx.renderLimit` deadline against `readMonotonicNowMs()`
 * (or the frozen `pausedAtMs` timestamp while a modal pause is active), throwing LiquidJS's
 * native `"template render limit exceeded"` error if the render has exceeded `renderLimitMs`.
 */
export function checkFilterRenderLimit(filterThis: LiquidFilterThis | void): void {
	if (!filterThis || typeof filterThis !== 'object') {
		return;
	}
	const renderLimit = (
		filterThis.context as { renderLimit?: MutableRenderTimeLimiter & object } | undefined
	)?.renderLimit;
	if (renderLimit && typeof renderLimit.check === 'function') {
		const pauseState = renderLimitPauseStates.get(renderLimit);
		const effectiveNow =
			pauseState && pauseState.depth > 0 ? pauseState.pausedAtMs : readMonotonicNowMs();
		renderLimit.check(effectiveNow);
	}
}
