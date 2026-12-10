import {
	EMPTY_FROZEN_LOCATIONS,
	FORBIDDEN_KEYS,
	forwardMatchDocument,
	forwardSpanRef,
	getMatchDocument,
	getOrBuildFrozenLocations,
	isVacuousOccurrence,
	mergeKeyValue,
} from '@core/search';
import { Context, Drop, evalQuotedToken, TypeGuards, type Liquid } from 'liquidjs';
import { hasClassifierSegmentSubToken } from './liquid-4vl-tokens';
import {
	type ParsedPositionalArg,
	resolveDynamicLeafTargetSegmentsSync,
	resolveStaticTargetSegments,
} from './rhizome-arg-parser';
import { evalExprWithItemSync } from './rhizome-context-scope';
import { ensureRhizomeContextReady, installRhizomeKernelPatches } from './rhizome-kernel-patches';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { GROUP_BY_BUCKET_SYMBOL, isRawNormalizedDocument, NULL_MATCH_PROTO } from './types';
import { forwardWindowNeighbors } from './window-neighbors';

installRhizomeKernelPatches();

/**
 * Shape of `this` bound by LiquidJS when invoking a registered filter handler.
 */
export interface LiquidFilterThis {
	readonly context?: Context;
	readonly liquid?: Liquid;
}

const NON_NEGATIVE_INT_SEGMENT_RE = /^(?:0|[1-9]\d*)$/;

/**
 * Extracts the active LiquidJS `Context` from `filterThis` (falling back to a fresh `Context`
 * for direct TypeScript calls in unit tests).
 */
export function getFilterContext(filterThis: LiquidFilterThis | void): Context {
	const ctx =
		filterThis && typeof filterThis === 'object' && filterThis.context
			? filterThis.context
			: new Context({});
	ensureRhizomeContextReady(ctx);
	return ctx;
}

/**
 * Returns `true` when `val` (after `unwrapLiquidValue`) is a non-null plain object
 * or record (including `Object.create(null)` frontmatter maps), excluding arrays,
 * `TemporalDrop`, `Date`, and `RegExp`.
 */
export function isPlainRecord(val: unknown): val is Record<string, unknown> {
	const u = unwrapLiquidValue(val);
	return (
		u !== null &&
		typeof u === 'object' &&
		!Array.isArray(u) &&
		!(u instanceof Drop) &&
		!(u instanceof TemporalDrop) &&
		!(u instanceof Date) &&
		!(u instanceof RegExp)
	);
}

function resolveRecordLocations(obj: Record<string, unknown>): unknown {
	if (Object.prototype.hasOwnProperty.call(obj, 'locations')) {
		return unwrapLiquidValue(obj.locations);
	}
	const doc = getMatchDocument(obj);
	if (doc !== undefined) {
		return getOrBuildFrozenLocations(doc);
	}
	if (isRawNormalizedDocument(obj)) {
		return getOrBuildFrozenLocations(obj);
	}
	if (Object.getPrototypeOf(obj) === NULL_MATCH_PROTO) {
		return EMPTY_FROZEN_LOCATIONS;
	}
	return undefined;
}

/**
 * Walks `segments` case-sensitively on `root` (supporting non-negative integer indices
 * on arrays, `.locations` mapping across note/record arrays, and plain record keys),
 * returning `null` if any intermediate step is missing, out-of-bounds, non-record,
 * or in `FORBIDDEN_KEYS`, and normalizing `undefined` to `null`.
 */
export function readDeepPath(root: unknown, segments: readonly string[]): unknown {
	let current: unknown = unwrapLiquidValue(root);
	let mappedLocationsArray = false;
	for (const seg of segments) {
		if (FORBIDDEN_KEYS.has(seg)) {
			return null;
		}
		if (Array.isArray(current)) {
			if (NON_NEGATIVE_INT_SEGMENT_RE.test(seg)) {
				const idx = Number(seg);
				if (idx < 0 || idx >= current.length) {
					return null;
				}
				current = unwrapLiquidValue(current[idx]);
				mappedLocationsArray = false;
				continue;
			}
			if (seg === 'locations') {
				const mapped: unknown[] = [];
				for (const rawItem of current) {
					if (isPlainRecord(rawItem)) {
						const v = resolveRecordLocations(rawItem);
						if (v !== undefined && v !== null && v !== '') {
							if (Array.isArray(v)) mapped.push(...(v as readonly unknown[]));
							else mapped.push(v);
						}
					}
				}
				current = mapped;
				mappedLocationsArray = true;
				continue;
			}
			if (
				mappedLocationsArray &&
				(seg === 'tags' || seg === 'aliases' || seg === 'properties')
			) {
				const mapped: unknown[] = [];
				for (const rawItem of current) {
					if (
						isPlainRecord(rawItem) &&
						Object.prototype.hasOwnProperty.call(rawItem, seg)
					) {
						const v = unwrapLiquidValue(rawItem[seg]);
						if (v !== undefined && v !== null && v !== '') {
							if (Array.isArray(v)) mapped.push(...(v as readonly unknown[]));
							else mapped.push(v);
						}
					}
				}
				current = mapped;
				mappedLocationsArray = false;
				continue;
			}
			return null;
		}
		if (!isPlainRecord(current)) {
			return null;
		}
		if (!Object.prototype.hasOwnProperty.call(current, seg)) {
			if (seg === 'locations') {
				const locs = resolveRecordLocations(current);
				if (locs !== undefined) {
					current = locs;
					continue;
				}
			}
			return null;
		}
		current = unwrapLiquidValue(current[seg]);
	}
	return current === undefined ? null : current;
}

/**
 * Returns a shallow clone of a plain record, omitting any keys in `FORBIDDEN_KEYS`
 * and forwarding Stage-2 `matchDocRegistry` / spatial `spanRegistry` identity.
 */
export function shallowClonePlainRecord(obj: Record<string, unknown>): Record<string, unknown> {
	const proto: unknown = Object.getPrototypeOf(obj);
	const clone: Record<string, unknown> =
		proto === NULL_MATCH_PROTO
			? (Object.create(NULL_MATCH_PROTO) as Record<string, unknown>)
			: proto === null
				? (Object.create(null) as Record<string, unknown>)
				: {};
	for (const key of Object.keys(obj)) {
		if (FORBIDDEN_KEYS.has(key)) continue;
		clone[key] = obj[key];
	}
	forwardMatchDocument(obj, clone);
	forwardSpanRef(obj, clone);
	forwardWindowNeighbors(obj, clone);
	if ((obj as Record<PropertyKey, unknown>)[GROUP_BY_BUCKET_SYMBOL] === true) {
		Object.defineProperty(clone, GROUP_BY_BUCKET_SYMBOL, {
			value: true,
			enumerable: false,
			configurable: false,
			writable: false,
		});
	}
	return clone;
}

/**
 * Merges `val` into `target[key]` via `mergeKeyValue`, guarding against inherited
 * `Object.prototype` keys (`toString`, `valueOf`, etc.) and normalizing pre-existing
 * untracked array/vacuous properties on cloned containers.
 */
export function safeMergeKeyValue(
	target: Record<string, unknown>,
	promotedSet: Set<string>,
	key: string,
	val: unknown,
): void {
	if (FORBIDDEN_KEYS.has(key)) return;
	if (Object.prototype.hasOwnProperty.call(target, key)) {
		if (!promotedSet.has(key)) {
			const existingLeaf = unwrapLiquidValue(target[key]);
			if (Array.isArray(existingLeaf)) {
				target[key] = [...(existingLeaf as readonly unknown[])];
				promotedSet.add(key);
			} else if (isVacuousOccurrence(existingLeaf)) {
				target[key] = null;
			}
		}
	} else if (key in target) {
		const rhs = isVacuousOccurrence(val) ? null : val;
		if (Array.isArray(rhs)) {
			target[key] = [...(rhs as readonly unknown[])];
			promotedSet.add(key);
		} else {
			target[key] = rhs;
		}
		return;
	}
	mergeKeyValue(target, promotedSet, key, val);
}

/**
 * Writes `val` into `rootOut` at `outputSegments` using copy-on-write spine cloning
 * for intermediate objects and `safeMergeKeyValue` collision resolution at the leaf key.
 */
export function writeDeepTargetValue(
	rootOut: Record<string, unknown>,
	promotedByContainer: Map<Record<string, unknown>, Set<string>>,
	clonedContainers: Set<Record<string, unknown>>,
	outputSegments: readonly string[],
	val: unknown,
): void {
	if (outputSegments.length === 0) return;

	let current = rootOut;
	for (let i = 0; i < outputSegments.length - 1; i++) {
		const seg = outputSegments[i]!;
		if (FORBIDDEN_KEYS.has(seg)) return;

		const existing = Object.prototype.hasOwnProperty.call(current, seg)
			? unwrapLiquidValue(current[seg])
			: undefined;
		if (!isPlainRecord(existing)) {
			const fresh: Record<string, unknown> = {};
			current[seg] = fresh;
			clonedContainers.add(fresh);
			current = fresh;
		} else if (!clonedContainers.has(existing)) {
			const cloned = shallowClonePlainRecord(existing);
			current[seg] = cloned;
			clonedContainers.add(cloned);
			current = cloned;
		} else {
			current = existing;
		}
	}

	const leafKey = outputSegments[outputSegments.length - 1]!;
	if (FORBIDDEN_KEYS.has(leafKey)) return;

	let promotedSet = promotedByContainer.get(current);
	if (!promotedSet) {
		promotedSet = new Set<string>();
		promotedByContainer.set(current, promotedSet);
	}
	safeMergeKeyValue(current, promotedSet, leafKey, val);
}

/**
 * Writes `val` into `rootOut` at `outputSegments` using copy-on-write spine cloning
 * for intermediate objects and **last-executed-wins** direct replacement at `leafKey`.
 */
export function overwriteDeepTargetValue(
	rootOut: Record<string, unknown>,
	clonedContainers: Set<Record<string, unknown>>,
	outputSegments: readonly string[],
	val: unknown,
): void {
	if (outputSegments.length === 0) return;

	let current = rootOut;
	for (let i = 0; i < outputSegments.length - 1; i++) {
		const seg = outputSegments[i]!;
		if (FORBIDDEN_KEYS.has(seg)) return;

		const existing = Object.prototype.hasOwnProperty.call(current, seg)
			? unwrapLiquidValue(current[seg])
			: undefined;
		if (!isPlainRecord(existing)) {
			const fresh: Record<string, unknown> = {};
			current[seg] = fresh;
			clonedContainers.add(fresh);
			current = fresh;
		} else if (!clonedContainers.has(existing)) {
			const cloned = shallowClonePlainRecord(existing);
			current[seg] = cloned;
			clonedContainers.add(cloned);
			current = cloned;
		} else {
			current = existing;
		}
	}

	const leafKey = outputSegments[outputSegments.length - 1]!;
	if (FORBIDDEN_KEYS.has(leafKey)) return;
	current[leafKey] = val === undefined ? null : val;
}

/**
 * Pass-1 validation for positional `<Expr> [as <TargetPath>]` projection arguments
 * (`pick`, `table`, `list`, `inside`, `encloses`). Rejects bare quoted strings (`"file.basename"`)
 * and computed/literal expressions missing an `as <TargetPath>` clause.
 */
export function validateProjectionPositionalArgs(
	positional: readonly ParsedPositionalArg[],
	filterSyntax: string,
	createError: (message: string) => Error,
): void {
	for (const pos of positional) {
		if (pos.targetPath !== null) {
			continue;
		}
		if (resolveStaticTargetSegments(pos) !== null) {
			continue;
		}
		// Dynamic bracket property access `properties[colVar]` resolves its leaf key at Pass 2.
		if (
			TypeGuards.isPropertyAccessToken(pos.expr) &&
			pos.expr.variable === undefined &&
			pos.expr.props.length >= 2 &&
			!hasClassifierSegmentSubToken(pos.expr)
		) {
			continue;
		}
		if (TypeGuards.isQuotedToken(pos.expr)) {
			const unquoted = evalQuotedToken(pos.expr).trim();
			throw createError(
				`Static string literal ${pos.expr.getText()} in '${filterSyntax}' requires 'as <Column>' (to project a constant string) or remove the quotes to read property '${unquoted}'.`,
			);
		}
		throw createError(
			`Expression '${pos.rawExpr}' in '${filterSyntax}' requires an explicit 'as <TargetPath>' target name (e.g. '${pos.rawExpr} as value').`,
		);
	}
}

/**
 * Evaluates `positional` `<Expr> [as <TargetPath>]` projections against `item` and merges
 * them into a fresh plain object via {@link writeDeepTargetValue}.
 */
export function projectRecordFromPositionalArgs(
	item: unknown,
	positional: readonly ParsedPositionalArg[],
	ctx: Context,
	options?: { readonly allowUnnamedSingleHeadline?: boolean },
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const u = unwrapLiquidValue(item);
	const allowUnnamedHeadline =
		options?.allowUnnamedSingleHeadline === true && positional.length === 1;
	if (
		!isPlainRecord(u) &&
		!allowUnnamedHeadline &&
		positional.every((p) => p.targetPath === null)
	) {
		return out;
	}
	const promotedByContainer = new Map<Record<string, unknown>, Set<string>>();
	const clonedContainers = new Set<Record<string, unknown>>([out]);

	for (const pos of positional) {
		let targetSegs = resolveDynamicLeafTargetSegmentsSync(pos, ctx);
		if (targetSegs === null && allowUnnamedHeadline && pos.targetPath === null) {
			targetSegs = ['value'];
		}
		if (!targetSegs || targetSegs.length === 0) continue;
		const leafKey = targetSegs[targetSegs.length - 1]!;
		if (FORBIDDEN_KEYS.has(leafKey)) continue;

		const rawVal = evalExprWithItemSync(pos.expr, ctx, u);
		const normalizedVal = rawVal === undefined ? null : rawVal;
		writeDeepTargetValue(out, promotedByContainer, clonedContainers, targetSegs, normalizedVal);
	}
	return out;
}
