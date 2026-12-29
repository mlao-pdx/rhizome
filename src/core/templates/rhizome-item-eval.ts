import {
	EMPTY_FROZEN_LOCATIONS,
	getMatchDocument,
	getOrBuildFrozenLocations,
	registerMatchDocument,
} from '@core/search';
import { isAnyUncertainDrop } from '@core/uncertain';
import { RESERVED_TARGET_ROOT_KEYWORDS } from '@ports/interactive-input-port';
import { type Context, Drop, evalToken, toValue, type ValueToken } from 'liquidjs';
import { DurationDrop, DurationOffsetDrop } from './duration-drop';
import {
	ClosedWorldValueCarrier,
	Computed4VLCarrier,
	OpenWorldPropertyCarrier,
	Truth4VLDrop,
	with4VLPredicateModeSync,
} from './liquid-4vl-tokens';
import { NumericIntervalDrop } from './numeric-interval-drop';
import { resolveSyncValueNoPromise } from './rhizome-sync-eval';
import { TaskPriorityDrop } from './task-projection';
import { TemporalDrop } from './temporal-drop';
import { isRawNormalizedDocument, NULL_MATCH_PROTO } from './types';
import { getWindowNeighbors, type WindowNeighbors } from './window-neighbors';

/**
 * Prototype-pollution keys forbidden across all user bindings and `as <TargetPath>` segments.
 */
export const UNSAFE_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
	'__proto__',
	'constructor',
	'prototype',
]);

/**
 * Reserved language keywords that cannot be bound as unquoted user variable or target names.
 */
export const RESERVED_UNQUOTED_KEYWORDS: ReadonlySet<string> = RESERVED_TARGET_ROOT_KEYWORDS;

/**
 * Returns `true` when `name` starts with Rhizome's read-only `'@'` runtime prefix.
 */
export function isAtPrefixedIdentifier(name: string): boolean {
	return name.startsWith('@');
}

/**
 * Validates that `name` is a legal writable user identifier (for `assign`, `capture`, `for` item
 * variable, `render` parameter keys, `query` block names, and unquoted `as <TargetPath>` segments).
 * Throws an error constructed via `createError` (or `new Error`) on violation.
 */
export function assertWritableUserIdentifier(
	name: string,
	constructLabel: string,
	createError: (message: string) => Error = (msg) => new Error(msg),
): void {
	if (name.length === 0) {
		throw createError(`Missing identifier in ${constructLabel}.`);
	}
	if (name.startsWith('@')) {
		throw createError(
			`Cannot bind read-only '@' variable '${name}' in ${constructLabel}. Prefix '@' is reserved for Rhizome runtime globals, '@item', '@loop', and temporal anchors.`,
		);
	}
	if (UNSAFE_PROTOTYPE_KEYS.has(name)) {
		throw createError(`Unsafe identifier '${name}' is not allowed in ${constructLabel}.`);
	}
	if (RESERVED_UNQUOTED_KEYWORDS.has(name)) {
		throw createError(`Cannot bind reserved keyword '${name}' in ${constructLabel}.`);
	}
}

function isPlainItemRecord(val: unknown): val is Record<string, unknown> {
	return typeof val === 'object' && val !== null && !Array.isArray(val) && !(val instanceof Drop);
}

/**
 * Builds a `null`-prototype scope frame for evaluating a collection filter expression against `item`.
 */
export function createItemScopeRecord(
	item: unknown,
	neighbors?: WindowNeighbors,
): Record<string, unknown> {
	const scope = Object.create(null) as Record<string, unknown>;
	if (isPlainItemRecord(item)) {
		const keys = Object.keys(item);
		for (let i = 0; i < keys.length; i++) {
			const k = keys[i]!;
			if (
				!k.startsWith('@') &&
				k !== 'this' &&
				k !== 'query' &&
				!UNSAFE_PROTOTYPE_KEYS.has(k)
			) {
				scope[k] = item[k];
			}
		}
		if (!Object.prototype.hasOwnProperty.call(scope, 'locations')) {
			const doc = getMatchDocument(item);
			if (doc !== undefined) {
				registerMatchDocument(scope, doc);
				Object.defineProperty(scope, 'locations', {
					enumerable: false,
					configurable: true,
					get: () => getOrBuildFrozenLocations(doc),
				});
			} else if (isRawNormalizedDocument(item)) {
				registerMatchDocument(scope, item);
				Object.defineProperty(scope, 'locations', {
					enumerable: false,
					configurable: true,
					get: () => getOrBuildFrozenLocations(item),
				});
			} else if (Object.getPrototypeOf(item) === NULL_MATCH_PROTO) {
				Object.defineProperty(scope, 'locations', {
					enumerable: false,
					configurable: true,
					get: () => EMPTY_FROZEN_LOCATIONS,
				});
			}
		}
	}
	const resolvedNeighbors = neighbors ?? getWindowNeighbors(item);
	scope['@item'] = item;
	scope['@index'] = resolvedNeighbors.index ?? 0;
	scope['@prev'] = resolvedNeighbors.prev;
	scope['@next'] = resolvedNeighbors.next;
	return scope;
}

function unwrapNonTemporalDrop(val: unknown): unknown {
	if (
		val instanceof TemporalDrop ||
		val instanceof DurationOffsetDrop ||
		val instanceof DurationDrop ||
		val instanceof TaskPriorityDrop ||
		val instanceof NumericIntervalDrop ||
		isAnyUncertainDrop(val)
	) {
		return val;
	}
	if (val instanceof Drop) {
		return toValue(val);
	}
	return val;
}

const SYNC_SELECTOR_ASYNC_ERROR_MSG =
	'Asynchronous filters cannot be evaluated inside a synchronous collection selector.';
const SYNC_OPTION_ASYNC_ERROR_MSG =
	'Asynchronous filters cannot be evaluated inside a synchronous filter option.';

/**
 * Evaluates `exprToken` with `item` pushed onto `ctx` in 4VL predicate mode,
 * preserving `Truth4VLDrop`, `OpenWorldPropertyCarrier`, `ClosedWorldValueCarrier`, and `UncertainBoolean`.
 */
export function evalExprWithItem4VLSync(
	exprToken: ValueToken,
	ctx: Context,
	item: unknown,
	neighbors?: WindowNeighbors,
): unknown {
	const scopeFrame = createItemScopeRecord(item, neighbors);
	ctx.push(scopeFrame);
	try {
		return with4VLPredicateModeSync(ctx, () => {
			const raw: unknown = resolveSyncValueNoPromise(
				evalToken(exprToken, ctx, true),
				SYNC_SELECTOR_ASYNC_ERROR_MSG,
			);
			if (
				raw instanceof Truth4VLDrop ||
				raw instanceof OpenWorldPropertyCarrier ||
				raw instanceof ClosedWorldValueCarrier ||
				raw instanceof Computed4VLCarrier ||
				isAnyUncertainDrop(raw)
			) {
				return raw;
			}
			return resolveSyncValueNoPromise(
				unwrapNonTemporalDrop(raw),
				SYNC_SELECTOR_ASYNC_ERROR_MSG,
			);
		});
	} finally {
		ctx.pop();
	}
}

/** Synchronous evaluation of `exprToken` with `item` pushed onto `ctx`. */
export function evalExprWithItemSync(
	exprToken: ValueToken,
	ctx: Context,
	item: unknown,
	neighbors?: WindowNeighbors,
): unknown {
	ctx.push(createItemScopeRecord(item, neighbors));
	try {
		const raw: unknown = resolveSyncValueNoPromise(
			evalToken(exprToken, ctx, true),
			SYNC_SELECTOR_ASYNC_ERROR_MSG,
		);
		return resolveSyncValueNoPromise(unwrapNonTemporalDrop(raw), SYNC_SELECTOR_ASYNC_ERROR_MSG);
	} finally {
		ctx.pop();
	}
}

/** Generator evaluation of `exprToken` with `item` pushed onto `ctx`. */
export function* evalExprWithItemGenerator(
	exprToken: ValueToken,
	ctx: Context,
	item: unknown,
	neighbors?: WindowNeighbors,
): Generator<unknown, unknown, unknown> {
	ctx.push(createItemScopeRecord(item, neighbors));
	try {
		const raw: unknown = yield evalToken(exprToken, ctx, true);
		return unwrapNonTemporalDrop(raw);
	} finally {
		ctx.pop();
	}
}

/** Synchronous evaluation of `exprToken` in the outer `ctx`. */
export function evalExprOuterSync(exprToken: ValueToken, ctx: Context, lenient = true): unknown {
	const raw: unknown = resolveSyncValueNoPromise(
		evalToken(exprToken, ctx, lenient),
		SYNC_OPTION_ASYNC_ERROR_MSG,
	);
	return resolveSyncValueNoPromise(unwrapNonTemporalDrop(raw), SYNC_OPTION_ASYNC_ERROR_MSG);
}

/** Generator evaluation of `exprToken` in the outer `ctx`. */
export function* evalExprOuterGenerator(
	exprToken: ValueToken,
	ctx: Context,
	lenient = true,
): Generator<unknown, unknown, unknown> {
	const raw: unknown = yield evalToken(exprToken, ctx, lenient);
	return unwrapNonTemporalDrop(raw);
}
