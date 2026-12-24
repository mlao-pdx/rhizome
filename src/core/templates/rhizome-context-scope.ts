import {
	EMPTY_FROZEN_LOCATIONS,
	filterOccurrencesByKey,
	filterOccurrencesBySelector,
	getMatchDocument,
	getOrBuildFrozenLocations,
	getOrBuildFrozenProperties,
	getPropertiesObjectOccurrences,
	type PropertyOccurrence,
} from '@core/search';
import { isAnyUncertainDrop } from '@core/uncertain';
import { Context, Drop, toValue } from 'liquidjs';
import {
	CLASSIFIER_PROP_SENTINEL_PREFIX,
	ClosedWorldValueCarrier,
	getCompiledTemplateSelector,
	isOperatorCarrierReadMode,
	LEADING_DOT_ITEM_SENTINEL,
	LEADING_DOT_PROPS_SENTINEL,
	OpenWorldPropertyCarrier,
	unwrapPredicateCarrier,
} from './liquid-4vl-tokens';
import {
	hoistIdentifierTokenConstructor,
	readRhizomeIdentifier,
} from './rhizome-identifier-tokenizer';
import {
	assertWritableUserIdentifier,
	createItemScopeRecord,
	evalExprOuterGenerator,
	evalExprOuterSync,
	evalExprWithItem4VLSync,
	evalExprWithItemGenerator,
	evalExprWithItemSync,
	isAtPrefixedIdentifier,
	RESERVED_UNQUOTED_KEYWORDS,
	UNSAFE_PROTOTYPE_KEYS,
} from './rhizome-item-eval';
import { isRawNormalizedDocument, NULL_MATCH_PROTO } from './types';
import { inflateTaskPropertyOrLocationValue } from './task-projection';
import {
	inflateStandaloneLocationValue,
	mergeAndInflateOccurrences,
	resolveOwnerDocPath,
} from './uncertain-property-inflation';

export {
	assertWritableUserIdentifier,
	createItemScopeRecord,
	evalExprOuterGenerator,
	evalExprOuterSync,
	evalExprWithItem4VLSync,
	evalExprWithItemGenerator,
	evalExprWithItemSync,
	hoistIdentifierTokenConstructor,
	isAtPrefixedIdentifier,
	readRhizomeIdentifier,
	RESERVED_UNQUOTED_KEYWORDS,
	UNSAFE_PROTOTYPE_KEYS,
};

const CONTEXT_SCOPE_PATCH_INSTALLED = Symbol.for('rhizome.contextScopePatchInstalled');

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
	if (proto[CONTEXT_SCOPE_PATCH_INSTALLED]) return;
	const CLOSED_WORLD_DOC_KEYS = new Set(
		'file,aliases,tags,cssclasses,headings,links,embeds,blocks,tasks,backlinks,prose,mentions'.split(
			',',
		),
	);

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
		const ctxSelf = this as unknown as Context;
		const in4VL = isOperatorCarrierReadMode(ctxSelf);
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
				const ownerDoc = getMatchDocument(itemVal);
				if (ownerDoc !== undefined) {
					return getOrBuildFrozenProperties(ownerDoc);
				}
				if (
					Object.prototype.hasOwnProperty.call(itemVal, 'properties') &&
					typeof (itemVal as Record<string, unknown>).properties === 'object' &&
					(itemVal as Record<string, unknown>).properties !== null &&
					!Array.isArray((itemVal as Record<string, unknown>).properties)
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
								const v = mergeAndInflateOccurrences(
									ctxSelf,
									m,
									occs,
									resolveOwnerDocPath(el),
								);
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
				const docPath = resolveOwnerDocPath(unwrappedObj);
				const merged = mergeAndInflateOccurrences(ctxSelf, matched, occs, docPath);
				return in4VL
					? new OpenWorldPropertyCarrier(
							merged,
							matched,
							matched[0]?.propertyType ?? 'text',
							docPath,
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
					const scopeActiveItem =
						this.scopes.length > 0
							? (this.scopes[this.scopes.length - 1] as Record<string, unknown>)[
									'@item'
								]
							: undefined;
					const docPath =
						resolveOwnerDocPath(scopeActiveItem) || resolveOwnerDocPath(unwrappedObj);
					const directHas = Object.prototype.hasOwnProperty.call(
						unwrappedObj,
						unwrappedKey,
					);
					const rawVal =
						matchedOccs.length > 0
							? mergeAndInflateOccurrences(ctxSelf, matchedOccs, propOccs, docPath)
							: directHas
								? inflateStandaloneLocationValue(
										ctxSelf,
										unwrappedObj,
										(unwrappedObj as Record<string, unknown>)[unwrappedKey],
									)
								: undefined;
					if (in4VL) {
						return new OpenWorldPropertyCarrier(
							rawVal,
							matchedOccs,
							matchedOccs[0]?.propertyType ?? 'text',
							docPath,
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
								const inflated = inflateTaskPropertyOrLocationValue(
									ctxSelf,
									item,
									unwrappedKey,
									v,
								);
								if (Array.isArray(inflated))
									mapped.push(...(inflated as readonly unknown[]));
								else mapped.push(inflated);
							}
						}
					}
					return in4VL ? new ClosedWorldValueCarrier(mapped, true, true) : mapped;
				}
			}
		}

		const rawResult = originalReadProperty.call(this, unwrappedObj, key);
		const result =
			typeof unwrappedKey === 'string' &&
			unwrappedObj !== null &&
			typeof unwrappedObj === 'object'
				? inflateTaskPropertyOrLocationValue(ctxSelf, unwrappedObj, unwrappedKey, rawResult)
				: rawResult;
		if (
			typeof unwrappedKey === 'string' &&
			unwrappedObj !== null &&
			typeof unwrappedObj === 'object'
		) {
			if (
				(getMatchDocument(unwrappedObj) !== undefined ||
					isRawNormalizedDocument(unwrappedObj)) &&
				CLOSED_WORLD_DOC_KEYS.has(unwrappedKey)
			) {
				if (in4VL) {
					return new ClosedWorldValueCarrier(result, Array.isArray(result), true);
				}
			}
			if (
				in4VL &&
				obj instanceof ClosedWorldValueCarrier &&
				!Array.isArray(unwrappedObj) &&
				!(unwrappedObj instanceof Drop)
			) {
				const hasKey = Object.prototype.hasOwnProperty.call(unwrappedObj, unwrappedKey);
				const keyPresent =
					unwrappedKey === 'nnOrder'
						? hasKey && result !== null && result !== undefined
						: hasKey;
				return new ClosedWorldValueCarrier(result, Array.isArray(result), keyPresent);
			}
		}
		if (in4VL && isAnyUncertainDrop(unwrappedObj)) {
			return result;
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
