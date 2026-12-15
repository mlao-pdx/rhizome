/**
 * Development-only fixed-point quiescence coordinator backing `RhizomePlugin.devFlushAndSettle()`.
 *
 * @remarks
 * Kept free of top-level side effects (`controllers` is lazily allocated on first `__DEV__` call)
 * and referenced strictly inside `if (__DEV__)` blocks across `src/main.ts` and adapters so
 * `esbuild` tree-shakes this entire module to zero bytes in production `main.js`.
 */

/** Causal phase ordering for synchronous/asynchronous timer-drain hooks. */
export type DevFlushPhase = 'prose' | 'reset' | 'refresh' | 'idb';

/**
 * Flush hook invoked by `DevQuiescenceController.flushAndSettle` to drain armed debounce timers
 * immediately without sleeping wall-clock intervals. Returns `true` when pending work was flushed.
 */
export type DevFlushHook = () => boolean | Promise<boolean>;

/** Options bounding `DevQuiescenceController.flushAndSettle`. */
export interface FlushAndSettleOptions {
	readonly timeoutMs?: number | undefined;
	readonly maxIterations?: number | undefined;
}

/** Handle for a tracked render cycle that may park on standby or user modal input. */
export interface DevTrackedCycle {
	awaitStandbyIfHeld(outerSignal: AbortSignal, cycleSignal: AbortSignal): Promise<void>;
	awaitUserModal<T>(fn: () => Promise<T>): Promise<T>;
	finish(): void;
}

/** Per-`App` quiescence tracker coordinating parse tickets, timer hooks, and in-flight promises. */
export interface DevQuiescenceController {
	trackPromise<T>(promise: Promise<T>, label?: string): Promise<T>;
	startTrackedCycle(label?: string): DevTrackedCycle;
	holdStandby(): void;
	releaseStandby(): void;
	registerFlushHook(phase: DevFlushPhase, fn: DevFlushHook): () => void;
	notePendingMetadataParse(path: string, safetyTimeoutMs?: number): void;
	clearPendingMetadataParse(path: string): void;
	clearAllPendingMetadataParses(): void;
	hasPendingWork(): boolean;
	flushAndSettle(
		waitForVaultReady: () => Promise<void>,
		options?: FlushAndSettleOptions,
	): Promise<void>;
	dispose(): void;
}

interface PendingMetadataTicket {
	readonly promise: Promise<void>;
	resolve: () => void;
	timerId: number;
}

const DEFAULT_SETTLE_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ITERATIONS = 64;
const DEFAULT_METADATA_PARSE_SAFETY_MS = 150;

let controllers: WeakMap<object, DevQuiescenceController> | null = null;

function normalizeTicketPath(rawPath: string): string {
	return rawPath
		.replace(/\\/g, '/')
		.replace(/\/+/g, '/')
		.replace(/^\/+|\/+$/g, '');
}

function createDevQuiescenceController(): DevQuiescenceController {
	const phaseOrder: readonly DevFlushPhase[] = ['prose', 'reset', 'refresh', 'idb'];
	const inFlight = new Map<Promise<unknown>, string>();
	const pendingParses = new Map<string, PendingMetadataTicket>();
	const standbyWaiters = new Set<{
		readonly resume: () => void;
		readonly abort: () => void;
	}>();
	const hooksByPhase: Record<DevFlushPhase, Set<DevFlushHook>> = {
		prose: new Set(),
		reset: new Set(),
		refresh: new Set(),
		idb: new Set(),
	};
	let standbyHeld = false;
	let disposed = false;

	const settleTicket = (key: string): void => {
		const ticket = pendingParses.get(key);
		if (!ticket) {
			return;
		}
		pendingParses.delete(key);
		window.clearTimeout(ticket.timerId);
		ticket.resolve();
	};

	const clearAllPendingMetadataParses = (): void => {
		for (const key of [...pendingParses.keys()]) {
			settleTicket(key);
		}
	};

	const formatUnsettledSummary = (): string => {
		const parts: string[] = [];
		if (pendingParses.size > 0) {
			parts.push(`metadataParses=[${[...pendingParses.keys()].join(', ')}]`);
		}
		if (inFlight.size > 0) {
			parts.push(`inFlight=[${[...inFlight.values()].join(', ')}]`);
		}
		return parts.length > 0 ? parts.join('; ') : 'post-flush recheck';
	};

	const runFlushHooksOnce = async (
		awaitWithDeadline: <T>(promise: Promise<T>, detail: () => string) => Promise<T>,
	): Promise<boolean> => {
		let anyFlushed = false;
		for (let i = 0; i < phaseOrder.length; i++) {
			const phase = phaseOrder[i]!;
			const snapshot = [...hooksByPhase[phase]];
			for (let j = 0; j < snapshot.length; j++) {
				if (disposed) {
					return anyFlushed;
				}
				const hook = snapshot[j]!;
				const flushed = await awaitWithDeadline(
					Promise.resolve().then(() => hook()),
					() => `flushHook(${phase}); ${formatUnsettledSummary()}`,
				);
				if (flushed) {
					anyFlushed = true;
				}
			}
		}
		return anyFlushed;
	};

	return {
		trackPromise<T>(promise: Promise<T>, label: string = 'anonymous'): Promise<T> {
			if (disposed) return promise;
			const settled: Promise<void> = promise.then(
				(): void => void inFlight.delete(settled),
				(): void => void inFlight.delete(settled),
			);
			inFlight.set(settled, label);
			return promise.finally(() => void inFlight.delete(settled));
		},

		startTrackedCycle(label: string = 'anonymous'): DevTrackedCycle {
			let currentTicket: Promise<void> | null = null;
			let resolveTicket: (() => void) | null = null;
			let finished = false;

			const allocateTicket = (ticketLabel: string): void => {
				if (disposed || finished || currentTicket !== null) {
					return;
				}
				const ticket = new Promise<void>((resolve) => {
					resolveTicket = resolve;
				});
				currentTicket = ticket;
				inFlight.set(ticket, ticketLabel);
			};

			const settleTicketNow = (): void => {
				if (currentTicket !== null) {
					inFlight.delete(currentTicket);
					currentTicket = null;
				}
				const res = resolveTicket;
				resolveTicket = null;
				res?.();
			};

			allocateTicket(label);

			return {
				awaitStandbyIfHeld(
					outerSignal: AbortSignal,
					cycleSignal: AbortSignal,
				): Promise<void> {
					if (disposed || !standbyHeld || outerSignal.aborted || cycleSignal.aborted) {
						return Promise.resolve();
					}
					settleTicketNow();
					return new Promise<void>((resolve) => {
						let done = false;
						const cleanup = (): void => {
							outerSignal.removeEventListener('abort', onAbort);
							cycleSignal.removeEventListener('abort', onAbort);
							standbyWaiters.delete(waiter);
						};
						const onAbort = (): void => {
							if (done) return;
							done = true;
							cleanup();
							resolve();
						};
						const waiter = {
							resume: (): void => {
								if (done) return;
								done = true;
								cleanup();
								allocateTicket(`${label}.resumed`);
								resolve();
							},
							abort: onAbort,
						};
						standbyWaiters.add(waiter);
						outerSignal.addEventListener('abort', onAbort, { once: true });
						cycleSignal.addEventListener('abort', onAbort, { once: true });
					});
				},
				awaitUserModal<T>(fn: () => Promise<T>): Promise<T> {
					if (disposed || finished) return fn();
					settleTicketNow();
					let modalPromise: Promise<T>;
					try {
						modalPromise = fn();
					} catch (err) {
						allocateTicket(`${label}.modalResumed`);
						throw err;
					}
					return modalPromise.then(
						(val) => {
							allocateTicket(`${label}.modalResumed`);
							return val;
						},
						(err) => {
							allocateTicket(`${label}.modalResumed`);
							throw err;
						},
					);
				},
				finish(): void {
					finished = true;
					settleTicketNow();
				},
			};
		},

		holdStandby(): void {
			if (!disposed) standbyHeld = true;
		},

		releaseStandby(): void {
			standbyHeld = false;
			for (const waiter of [...standbyWaiters]) waiter.resume();
			standbyWaiters.clear();
		},

		registerFlushHook(phase: DevFlushPhase, fn: DevFlushHook): () => void {
			if (disposed) return () => {};
			const bucket = hooksByPhase[phase];
			bucket.add(fn);
			return () => bucket.delete(fn);
		},

		notePendingMetadataParse(
			path: string,
			safetyTimeoutMs: number = DEFAULT_METADATA_PARSE_SAFETY_MS,
		): void {
			if (disposed || typeof path !== 'string') return;
			const key = normalizeTicketPath(path);
			if (key.length === 0 || !key.toLowerCase().endsWith('.md')) return;
			const boundedMs = Math.max(10, safetyTimeoutMs);
			const existing = pendingParses.get(key);
			if (existing) {
				window.clearTimeout(existing.timerId);
				existing.timerId = window.setTimeout(() => settleTicket(key), boundedMs);
				return;
			}
			let resolveFn!: () => void;
			const promise = new Promise<void>((resolve) => {
				resolveFn = resolve;
			});
			const timerId = window.setTimeout(() => settleTicket(key), boundedMs);
			pendingParses.set(key, { promise, resolve: resolveFn, timerId });
		},

		clearPendingMetadataParse(path: string): void {
			if (typeof path !== 'string' || path.length === 0) return;
			settleTicket(normalizeTicketPath(path));
		},

		clearAllPendingMetadataParses,

		hasPendingWork(): boolean {
			return !disposed && (pendingParses.size > 0 || inFlight.size > 0);
		},

		async flushAndSettle(
			waitForVaultReady: () => Promise<void>,
			options?: FlushAndSettleOptions,
		): Promise<void> {
			if (disposed) {
				return;
			}
			const timeoutMs = options?.timeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS;
			const maxIterations = options?.maxIterations ?? DEFAULT_MAX_ITERATIONS;
			const deadline = Date.now() + Math.max(1, timeoutMs);

			const awaitWithDeadline = async <T>(
				promise: Promise<T>,
				detail: () => string,
			): Promise<T> => {
				const remainingMs = deadline - Date.now();
				if (remainingMs <= 0) {
					throw new Error(
						`devFlushAndSettle timed out after ${timeoutMs} ms (${detail()})`,
					);
				}
				let timer: number | null = null;
				try {
					return await Promise.race([
						promise,
						new Promise<never>((_, reject) => {
							timer = window.setTimeout(() => {
								reject(
									new Error(
										`devFlushAndSettle timed out after ${timeoutMs} ms (${detail()})`,
									),
								);
							}, remainingMs);
						}),
					]);
				} finally {
					if (timer !== null) {
						window.clearTimeout(timer);
					}
				}
			};

			await awaitWithDeadline(waitForVaultReady(), () => 'waitForVaultReady');

			for (let iteration = 0; iteration < maxIterations; iteration++) {
				if (disposed) {
					return;
				}
				let didWork = false;

				while (!disposed && pendingParses.size > 0) {
					didWork = true;
					const tickets = [...pendingParses.values()].map((t) => t.promise);
					await awaitWithDeadline(Promise.allSettled(tickets), () =>
						formatUnsettledSummary(),
					);
				}

				if (await runFlushHooksOnce(awaitWithDeadline)) {
					didWork = true;
				}

				while (!disposed && inFlight.size > 0) {
					didWork = true;
					const active = [...inFlight.keys()];
					await awaitWithDeadline(Promise.allSettled(active), () =>
						formatUnsettledSummary(),
					);
				}

				if (disposed) {
					return;
				}

				// Yield one macrotask so synchronous DOM / post-processor / microtask cascades
				// (e.g. MarkdownRenderer mounting nested inline spans) enqueue before re-checking.
				await awaitWithDeadline(
					new Promise<void>((resolve) => {
						window.setTimeout(resolve, 0);
					}),
					() => formatUnsettledSummary(),
				);

				if (disposed) {
					return;
				}
				if (pendingParses.size > 0 || inFlight.size > 0) {
					continue;
				}
				if (!didWork) {
					const postYieldFlushed = await runFlushHooksOnce(awaitWithDeadline);
					if (!postYieldFlushed && pendingParses.size === 0 && inFlight.size === 0) {
						return;
					}
				}
			}

			throw new Error(
				`devFlushAndSettle exceeded ${maxIterations} iterations without reaching quiescence (${formatUnsettledSummary()})`,
			);
		},

		dispose(): void {
			if (disposed) {
				return;
			}
			disposed = true;
			standbyHeld = false;
			for (const waiter of [...standbyWaiters]) {
				waiter.abort();
			}
			standbyWaiters.clear();
			clearAllPendingMetadataParses();
			inFlight.clear();
			hooksByPhase.prose.clear();
			hooksByPhase.reset.clear();
			hooksByPhase.refresh.clear();
			hooksByPhase.idb.clear();
		},
	};
}

/** Returns (or lazily creates) the `DevQuiescenceController` bound to `app`. */
export function getDevQuiescenceController(app: object): DevQuiescenceController {
	controllers ??= new WeakMap<object, DevQuiescenceController>();
	let controller = controllers.get(app);
	if (!controller) {
		controller = createDevQuiescenceController();
		controllers.set(app, controller);
	}
	return controller;
}

/** Disposes and removes any `DevQuiescenceController` bound to `app`. */
export function disposeDevQuiescenceController(app: object): void {
	if (!controllers) {
		return;
	}
	const controller = controllers.get(app);
	if (controller) {
		controllers.delete(app);
		controller.dispose();
	}
}

/** Registers `promise` on `app`'s quiescence controller and returns `promise` unchanged. */
export function trackDevPromise<T>(app: object, promise: Promise<T>, label?: string): Promise<T> {
	return getDevQuiescenceController(app).trackPromise(promise, label);
}

/** Starts a controllable `DevTrackedCycle` on `app`'s quiescence controller. */
export function startDevTrackedCycle(app: object, label?: string): DevTrackedCycle {
	return getDevQuiescenceController(app).startTrackedCycle(label);
}

/** Registers a causal timer-flush hook on `app`'s quiescence controller. */
export function registerDevFlushHook(
	app: object,
	phase: DevFlushPhase,
	fn: DevFlushHook,
): () => void {
	return getDevQuiescenceController(app).registerFlushHook(phase, fn);
}

/** Records a pending `.md` `Vault -> MetadataCache` parse ticket on `app`. */
export function noteDevPendingMetadataParse(
	app: object,
	path: string,
	safetyTimeoutMs?: number,
): void {
	getDevQuiescenceController(app).notePendingMetadataParse(path, safetyTimeoutMs);
}

/** Resolves a pending `MetadataCache` parse ticket for `path` on `app`. */
export function clearDevPendingMetadataParse(app: object, path: string): void {
	getDevQuiescenceController(app).clearPendingMetadataParse(path);
}

/** Resolves all pending `MetadataCache` parse tickets on `app`. */
export function clearAllDevPendingMetadataParses(app: object): void {
	getDevQuiescenceController(app).clearAllPendingMetadataParses();
}
