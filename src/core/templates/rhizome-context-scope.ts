import {
	EMPTY_FROZEN_LOCATIONS,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	getMatchDocument,
	getOrBuildFrozenLocations,
	getOrBuildFrozenProperties,
	getPropertiesObjectOccurrences,
	mergeOccurrencesCollisionValue,
	registerMatchDocument,
	type PropertyOccurrence,
} from '@core/search';
import { RESERVED_TARGET_ROOT_KEYWORDS } from '@ports/interactive-input-port';
import { Context, Drop, evalToken, Tokenizer, toValue, type ValueToken } from 'liquidjs';
import {
	CLASSIFIER_PROP_SENTINEL_PREFIX,
	ClosedWorldValueCarrier,
	Computed4VLCarrier,
	getCompiledTemplateSelector,
	is4VLPredicateMode,
	LEADING_DOT_ITEM_SENTINEL,
	LEADING_DOT_PROPS_SENTINEL,
	OpenWorldPropertyCarrier,
	Truth4VLDrop,
	unwrapPredicateCarrier,
	with4VLPredicateModeSync,
} from './liquid-4vl-tokens';
import { resolveSyncValueNoPromise } from './rhizome-sync-eval';
import { DurationDrop, DurationOffsetDrop } from './duration-drop';
import { isBareRelativeTemporalAtom, TemporalDrop } from './temporal-drop';
import { isRawNormalizedDocument, NULL_MATCH_PROTO } from './types';
import { getWindowNeighbors, type WindowNeighbors } from './window-neighbors';

type LiquidIdentifierToken = ReturnType<Tokenizer['readIdentifier']>;
type IdentifierTokenConstructor = new (
	input: string,
	begin: number,
	end: number,
	file?: string,
) => LiquidIdentifierToken;

let hoistedIdentCtor: IdentifierTokenConstructor | null = null;

/**
 * Resolves and caches LiquidJS's internal `IdentifierToken` constructor once from
 * `originalReadIdentifier` so `@`-prefixed identifier lexing never allocates a sample
 * `Tokenizer` per token.
 */
export function hoistIdentifierTokenConstructor(
	originalReadIdentifier: (this: Tokenizer) => LiquidIdentifierToken,
): IdentifierTokenConstructor {
	hoistedIdentCtor ??= originalReadIdentifier.call(new Tokenizer('a'))
		.constructor as IdentifierTokenConstructor;
	return hoistedIdentCtor;
}

const AT_TEMPORAL_ANCHOR_RE =
	/^@(?:now|today|yesterday|tomorrow|(?:last|this|next)(?:day|week|month|quarter|year))$/i;
const AT_TEMPORAL_ANCHOR_PREFIX_RE =
	/^@(?:now|today|yesterday|tomorrow|(?:last|this|next)(?:day|week|month|quarter|year))(?:[+-]|$)/i;
const POSITIVE_COMPACT_OFFSET_SUFFIX_RE = /^\+\d+(?:ms|min|mo|y|q|w|d|h|m|s)?(?![a-zA-Z0-9_-])/i;
const AT_IDENT_START_RE = /^[a-zA-Z_]/;
const IDENT_WORD_CHAR_RE = /^[a-zA-Z0-9_-]/;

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

const CONTEXT_SCOPE_PATCH_INSTALLED = Symbol.for('rhizome.contextScopePatchInstalled');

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

/**
 * Reads an identifier from `tokenizer` (supporting `@`-prefixed names such as `@this`,
 * `@query`, `@item`, `@loop`, and compact positive day offsets like `@today+7d`).
 */
export function readRhizomeIdentifier(
	tokenizer: Tokenizer,
	originalReadIdentifier: (this: Tokenizer) => LiquidIdentifierToken,
): LiquidIdentifierToken {
	tokenizer.skipBlank();
	const begin = tokenizer.p;
	if (tokenizer.peek() === '@' && AT_IDENT_START_RE.test(tokenizer.peek(1))) {
		const IdentCtor = hoistIdentifierTokenConstructor(originalReadIdentifier);

		tokenizer.advance(2); // '@' + first [a-zA-Z_]
		while (!tokenizer.end() && IDENT_WORD_CHAR_RE.test(tokenizer.peek())) {
			tokenizer.advance(1);
		}
		const baseIdent = tokenizer.input.slice(begin, tokenizer.p);
		if (AT_TEMPORAL_ANCHOR_RE.test(baseIdent) && tokenizer.peek() === '+') {
			const suffixMatch = POSITIVE_COMPACT_OFFSET_SUFFIX_RE.exec(tokenizer.remaining());
			if (suffixMatch) {
				tokenizer.advance(suffixMatch[0].length);
			}
		}
		const fullIdent = tokenizer.input.slice(begin, tokenizer.p);
		if (fullIdent === '@this') {
			const err = tokenizer.error(
				"Retired '@this' syntax; host-note references now use bare 'this'",
				begin,
			) as Error & { hint?: string };
			err.hint = "Use 'this' instead of '@this'.";
			throw err;
		}
		if (fullIdent === '@query') {
			const err = tokenizer.error(
				"Retired '@query' syntax; query results now use bare 'query'",
				begin,
			) as Error & { hint?: string };
			err.hint = "Use 'query.<name>' instead of '@query.<name>'.";
			throw err;
		}
		if (
			AT_TEMPORAL_ANCHOR_PREFIX_RE.test(fullIdent) &&
			!isBareRelativeTemporalAtom(fullIdent.slice(1))
		) {
			throw tokenizer.error(`Invalid temporal anchor '${fullIdent}'.`, begin);
		}
		return new IdentCtor(tokenizer.input, begin, tokenizer.p, tokenizer.file);
	}
	return originalReadIdentifier.call(tokenizer);
}

/**
 * Installs the idempotent `Context.prototype.findScope` guard so:
 * - `@item` and `@loop` resolve from the innermost pushed scope defining them;
 * - all other `@*` runtime globals and temporal anchors resolve strictly from
 *   `this.environments` or `this.globals` and can never be shadowed by item records or scopes.
 */
export function installContextAtScopePatch(): void {
	interface InternalContextProto {
		[CONTEXT_SCOPE_PATCH_INSTALLED]?: boolean;
		findScope: (this: InternalContextProto, key: string) => Record<string, unknown>;
		readProperty: (this: InternalContextProto, obj: unknown, key: unknown) => unknown;
		ownPropertyOnly: boolean;
		scopes: Array<Record<string, unknown>>;
		environments: Record<string, unknown>;
		globals: Record<string, unknown>;
	}
	const proto = Context.prototype as unknown as InternalContextProto;
	if (proto[CONTEXT_SCOPE_PATCH_INSTALLED]) {
		return;
	}
	const CLOSED_WORLD_DOC_KEYS = new Set([
		'file',
		'aliases',
		'tags',
		'cssclasses',
		'headings',
		'links',
		'embeds',
		'blocks',
		'tasks',
		'backlinks',
	]);

	function resolveTargetOccurrences(
		targetObj: object,
	): readonly PropertyOccurrence[] | undefined {
		if (isRawNormalizedDocument(targetObj)) {
			return targetObj.propertyOccurrences;
		}
		const doc = getMatchDocument(targetObj);
		if (doc !== undefined) {
			return doc.propertyOccurrences;
		}
		return getPropertiesObjectOccurrences(targetObj);
	}

	const originalFindScope = proto.findScope;
	proto.findScope = function patchedFindScope(
		this: InternalContextProto,
		key: string,
	): Record<string, unknown> {
		if (key === LEADING_DOT_ITEM_SENTINEL || key === LEADING_DOT_PROPS_SENTINEL) {
			for (let i = this.scopes.length - 1; i >= 0; i--) {
				const candidate = this.scopes[i]!;
				if ('@item' in candidate) {
					return candidate;
				}
			}
			return this.globals;
		}
		if (key === 'this' || key === 'query') {
			if (key in this.environments) {
				return this.environments;
			}
			return this.globals;
		}
		if (typeof key === 'string' && key.startsWith('@')) {
			if (key === '@item' || key === '@loop' || key === '@prev' || key === '@next') {
				for (let i = this.scopes.length - 1; i >= 0; i--) {
					const candidate = this.scopes[i]!;
					if (key in candidate) {
						return candidate;
					}
				}
				return this.globals;
			}
			if (key in this.environments) {
				return this.environments;
			}
			return this.globals;
		}
		return originalFindScope.call(this, key);
	};

	const originalReadProperty = proto.readProperty;
	proto.readProperty = function patchedReadProperty(
		this: InternalContextProto,
		obj: unknown,
		key: unknown,
	): unknown {
		const in4VL = is4VLPredicateMode(this as unknown as Context);
		const unwrappedObj = unwrapPredicateCarrier(obj);
		const unwrappedKey: unknown = key instanceof Drop ? (toValue(key) as unknown) : key;

		if (typeof unwrappedKey === 'string') {
			if (UNSAFE_PROTOTYPE_KEYS.has(unwrappedKey)) {
				return undefined;
			}

			if (unwrappedKey === LEADING_DOT_ITEM_SENTINEL) {
				if (unwrappedObj !== null && typeof unwrappedObj === 'object') {
					return (unwrappedObj as Record<string, unknown>)['@item'];
				}
				return undefined;
			}

			if (unwrappedKey === LEADING_DOT_PROPS_SENTINEL) {
				if (unwrappedObj === null || typeof unwrappedObj !== 'object') {
					return undefined;
				}
				const itemVal = (unwrappedObj as Record<string, unknown>)['@item'];
				if (itemVal === null || typeof itemVal !== 'object') {
					return undefined;
				}
				if (isRawNormalizedDocument(itemVal)) {
					return getOrBuildFrozenProperties(itemVal);
				}
				if (
					getMatchDocument(itemVal) !== undefined ||
					(Object.prototype.hasOwnProperty.call(itemVal, 'properties') &&
						typeof (itemVal as Record<string, unknown>).properties === 'object' &&
						(itemVal as Record<string, unknown>).properties !== null &&
						!Array.isArray((itemVal as Record<string, unknown>).properties))
				) {
					return (itemVal as Record<string, unknown>).properties;
				}
				return itemVal;
			}

			if (unwrappedKey.startsWith(CLASSIFIER_PROP_SENTINEL_PREFIX)) {
				const selector = getCompiledTemplateSelector(unwrappedKey);
				if (!selector || unwrappedObj === null || typeof unwrappedObj !== 'object') {
					return in4VL ? new OpenWorldPropertyCarrier(null, [], 'text') : null;
				}
				if (Array.isArray(unwrappedObj)) {
					const mapped: unknown[] = [];
					for (const el of unwrappedObj as readonly unknown[]) {
						if (el !== null && typeof el === 'object') {
							const occs = resolveTargetOccurrences(el);
							if (occs) {
								const m = filterOccurrencesBySelector(occs, selector);
								const v = mergeOccurrencesCollisionValue(m);
								if (v !== null && v !== undefined) {
									if (Array.isArray(v)) mapped.push(...(v as readonly unknown[]));
									else mapped.push(v);
								}
							}
						}
					}
					return mapped;
				}
				const occs = resolveTargetOccurrences(unwrappedObj);
				if (!occs) {
					return in4VL ? new OpenWorldPropertyCarrier(null, [], 'text') : null;
				}
				const matched = filterOccurrencesBySelector(occs, selector);
				const merged = mergeOccurrencesCollisionValue(matched);
				return in4VL
					? new OpenWorldPropertyCarrier(
							merged,
							matched,
							matched[0]?.propertyType ?? 'text',
						)
					: merged;
			}

			if (
				unwrappedKey === 'locations' &&
				unwrappedObj !== null &&
				typeof unwrappedObj === 'object' &&
				!Array.isArray(unwrappedObj)
			) {
				const targetObj =
					unwrappedObj instanceof Drop
						? (toValue(unwrappedObj) as unknown)
						: unwrappedObj;
				if (
					targetObj !== null &&
					typeof targetObj === 'object' &&
					!Array.isArray(targetObj) &&
					!Object.prototype.hasOwnProperty.call(targetObj, 'locations')
				) {
					const locs = resolveNonOwnLocations(targetObj);
					if (locs !== undefined) {
						return locs;
					}
				}
			}

			if (unwrappedObj !== null && typeof unwrappedObj === 'object') {
				const propOccs = getPropertiesObjectOccurrences(unwrappedObj);
				if (propOccs !== undefined) {
					const lowerKey = unwrappedKey.trim().toLowerCase();
					const matchedOccs = filterOccurrencesByKey(propOccs, lowerKey);
					const directHas = Object.prototype.hasOwnProperty.call(
						unwrappedObj,
						unwrappedKey,
					);
					const rawVal = directHas
						? (unwrappedObj as Record<string, unknown>)[unwrappedKey]
						: matchedOccs.length > 0
							? mergeOccurrencesCollisionValue(matchedOccs)
							: undefined;
					if (in4VL) {
						return new OpenWorldPropertyCarrier(
							rawVal,
							matchedOccs,
							matchedOccs[0]?.propertyType ?? 'text',
						);
					}
					return rawVal;
				}

				if (
					Array.isArray(unwrappedObj) &&
					!Object.prototype.hasOwnProperty.call(unwrappedObj, unwrappedKey) &&
					unwrappedKey !== 'first' &&
					unwrappedKey !== 'last' &&
					unwrappedKey !== 'size' &&
					unwrappedKey !== 'length' &&
					!/^(?:0|[1-9]\d*)$/.test(unwrappedKey)
				) {
					const mapped: unknown[] = [];
					for (const rawItem of unwrappedObj as readonly unknown[]) {
						const item: unknown =
							rawItem instanceof Drop ? (toValue(rawItem) as unknown) : rawItem;
						if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
							let v: unknown;
							if (Object.prototype.hasOwnProperty.call(item, unwrappedKey)) {
								v = (item as Record<string, unknown>)[unwrappedKey];
							} else if (unwrappedKey === 'locations') {
								v = resolveNonOwnLocations(item);
							}
							if (v !== undefined && v !== null && v !== '') {
								if (Array.isArray(v)) mapped.push(...(v as readonly unknown[]));
								else mapped.push(v);
							}
						}
					}
					return in4VL ? new ClosedWorldValueCarrier(mapped, true, true) : mapped;
				}
			}
		}

		const result = originalReadProperty.call(this, unwrappedObj, key);
		if (
			in4VL &&
			typeof unwrappedKey === 'string' &&
			unwrappedObj !== null &&
			typeof unwrappedObj === 'object'
		) {
			if (
				(getMatchDocument(unwrappedObj) !== undefined ||
					isRawNormalizedDocument(unwrappedObj)) &&
				CLOSED_WORLD_DOC_KEYS.has(unwrappedKey)
			) {
				return new ClosedWorldValueCarrier(result, Array.isArray(result), true);
			}
			if (obj instanceof ClosedWorldValueCarrier && !Array.isArray(unwrappedObj)) {
				return new ClosedWorldValueCarrier(
					result,
					Array.isArray(result),
					Object.prototype.hasOwnProperty.call(unwrappedObj, unwrappedKey),
				);
			}
		}
		return result;
	};
	Object.defineProperty(proto, CONTEXT_SCOPE_PATCH_INSTALLED, {
		value: true,
		enumerable: false,
		configurable: false,
		writable: false,
	});
}

function resolveNonOwnLocations(targetObj: object): unknown {
	const doc = getMatchDocument(targetObj);
	if (doc !== undefined) {
		return getOrBuildFrozenLocations(doc);
	}
	if (isRawNormalizedDocument(targetObj)) {
		return getOrBuildFrozenLocations(targetObj);
	}
	if (Object.getPrototypeOf(targetObj) === NULL_MATCH_PROTO) {
		return EMPTY_FROZEN_LOCATIONS;
	}
	return undefined;
}

function isPlainItemRecord(val: unknown): val is Record<string, unknown> {
	return typeof val === 'object' && val !== null && !Array.isArray(val) && !(val instanceof Drop);
}

/**
 * Builds a `null`-prototype scope frame for evaluating a collection filter expression against `item`:
 * - Exposes `@item` bound to `item` (including scalar, array, or `null` items).
 * - Copies top-level own properties of record items (excluding any `'@*'` or prototype-pollution keys)
 *   so bare `file.basename`, `properties.status`, `name`, `size`, etc. resolve against `item` first,
 *   falling through to outer `assign` / `for` variables and `@*` globals when absent on `item`.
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
	scope['@prev'] = resolvedNeighbors.prev;
	scope['@next'] = resolvedNeighbors.next;
	return scope;
}

function unwrapNonTemporalDrop(val: unknown): unknown {
	if (
		val instanceof TemporalDrop ||
		val instanceof DurationOffsetDrop ||
		val instanceof DurationDrop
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
 * preserving `Truth4VLDrop`, `OpenWorldPropertyCarrier`, and `ClosedWorldValueCarrier` instances.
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
				raw instanceof Computed4VLCarrier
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

/**
 * Synchronous evaluation of `exprToken` with `item` pushed onto `ctx` (preserving {@link TemporalDrop}s
 * while unwrapping Liquid sentinel drops like `NilDrop` to `null`).
 */
export function evalExprWithItemSync(
	exprToken: ValueToken,
	ctx: Context,
	item: unknown,
	neighbors?: WindowNeighbors,
): unknown {
	const scopeFrame = createItemScopeRecord(item, neighbors);
	ctx.push(scopeFrame);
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

/**
 * Generator evaluation of `exprToken` with `item` pushed onto `ctx` (preserving {@link TemporalDrop}s).
 */
export function* evalExprWithItemGenerator(
	exprToken: ValueToken,
	ctx: Context,
	item: unknown,
	neighbors?: WindowNeighbors,
): Generator<unknown, unknown, unknown> {
	const scopeFrame = createItemScopeRecord(item, neighbors);
	ctx.push(scopeFrame);
	try {
		const raw: unknown = yield evalToken(exprToken, ctx, true);
		return unwrapNonTemporalDrop(raw);
	} finally {
		ctx.pop();
	}
}

/**
 * Synchronous evaluation of `exprToken` in the outer `ctx` (without pushing an item scope),
 * preserving {@link TemporalDrop}s.
 */
export function evalExprOuterSync(exprToken: ValueToken, ctx: Context, lenient = true): unknown {
	const raw: unknown = resolveSyncValueNoPromise(
		evalToken(exprToken, ctx, lenient),
		SYNC_OPTION_ASYNC_ERROR_MSG,
	);
	return resolveSyncValueNoPromise(unwrapNonTemporalDrop(raw), SYNC_OPTION_ASYNC_ERROR_MSG);
}

/**
 * Generator evaluation of `exprToken` in the outer `ctx`, preserving {@link TemporalDrop}s.
 */
export function* evalExprOuterGenerator(
	exprToken: ValueToken,
	ctx: Context,
	lenient = true,
): Generator<unknown, unknown, unknown> {
	const raw: unknown = yield evalToken(exprToken, ctx, lenient);
	return unwrapNonTemporalDrop(raw);
}
