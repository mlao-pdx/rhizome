export const SYNC_ARG_FILTER_NAMES: ReadonlySet<string> = new Set([
	'where',
	'reject',
	'has',
	'map',
	'unique',
	'pick',
	'sort',
	'group',
	'window',
	'table',
	'list',
	'heading',
	'cumulative',
	'pivot',
	'sum',
	'avg',
	'min',
	'max',
	'estimate',
	'choose',
	'dist',
	'cmp',
	'plot',
	'drivers',
	'wikilink',
	'embed',
	'lookup',
	'targets',
	'tree',
	'inside',
	'encloses',
	'content',
]);

const ASYNC_BOUNDARY_MARKER = Symbol.for('rhizome.syncEvalAsyncBoundary');

/** Runtime type guard matching LiquidJS's internal `isPromise` check. */
export function isPromiseLike(val: unknown): val is PromiseLike<unknown> {
	return (
		(typeof val === 'object' || typeof val === 'function') &&
		val !== null &&
		typeof (val as { then?: unknown }).then === 'function'
	);
}

/** Runtime type guard matching LiquidJS's internal `isIterator` check. */
export function isIteratorLike(val: unknown): val is Generator<unknown, unknown, unknown> {
	return (
		typeof val === 'object' &&
		val !== null &&
		typeof (val as { next?: unknown }).next === 'function' &&
		typeof (val as { throw?: unknown }).throw === 'function' &&
		typeof (val as { return?: unknown }).return === 'function'
	);
}

function abortOnPromise(promiseLike: PromiseLike<unknown>, message: string): never {
	try {
		promiseLike.then(undefined, () => {});
	} catch {
		// Ignore exotic thenable attachment errors.
	}
	const err = new Error(message);
	Object.defineProperty(err, ASYNC_BOUNDARY_MARKER, { value: true, enumerable: false });
	throw err;
}

function closeGeneratorQuietly(gen: Generator<unknown, unknown, unknown>): void {
	try {
		gen.return(undefined);
	} catch {
		// Ignore cleanup errors while unwinding generator on async boundary.
	}
}

/**
 * Resolves a synchronous value or generator from LiquidJS `10.31.0` with zero allocations
 * on plain values, immediately rejecting any `PromiseLike` step before `"[object Promise]"` coercion.
 */
export function resolveSyncValueNoPromise(val: unknown, asyncErrorMessage: string): unknown {
	if (isPromiseLike(val)) abortOnPromise(val, asyncErrorMessage);
	if (!isIteratorLike(val)) return val;

	let value: unknown;
	let done = false;
	let method: 'next' | 'throw' = 'next';
	do {
		const state = val[method](value);
		done = Boolean(state.done);
		value = state.value;
		method = 'next';
		if (isPromiseLike(value)) {
			if (!done) closeGeneratorQuietly(val);
			abortOnPromise(value, asyncErrorMessage);
		}
		if (isIteratorLike(value)) {
			try {
				value = resolveSyncValueNoPromise(value, asyncErrorMessage);
			} catch (err) {
				if (typeof err === 'object' && err !== null && ASYNC_BOUNDARY_MARKER in err) {
					if (!done) closeGeneratorQuietly(val);
					throw err;
				}
				method = 'throw';
				value = err;
			}
		}
	} while (!done);
	return value;
}
