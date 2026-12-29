import { FORBIDDEN_KEYS } from '@core/search';
import { type Context, TypeGuards, type ValueToken } from 'liquidjs';
import { coerceResultToTruth4VL } from './liquid-4vl-predicates';
import { hasClassifierSegmentSubToken } from './liquid-4vl-tokens';
import type { LiquidFilterThis } from './projection-evaluator';
import {
	createReducerAccumulator,
	feedValueIntoReducerAccumulator,
	finalizeReducerAccumulator,
	mergeReducerAccumulators,
	type ReducerAccumulator,
} from './reducer-utils';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertNotQuotedPropertyKey,
	type ParsedNamedArg,
	resolveDynamicLeafTargetSegmentsSync,
	resolveStaticTargetSegments,
} from './rhizome-arg-parser';
import { evalExprWithItem4VLSync, evalExprWithItemSync } from './rhizome-context-scope';
import { readContextTemporalMeta } from './temporal-drop';
import { getWindowNeighborsFromCollection, type WindowNeighbors } from './window-neighbors';

export type ReducerKind = 'sum' | 'count' | 'avg' | 'min' | 'max';

export const REDUCER_KIND_SET: ReadonlySet<string> = new Set<ReducerKind>([
	'sum',
	'count',
	'avg',
	'min',
	'max',
]);

export const GROUP_BUCKET_RESERVED_ROOT_KEYS: ReadonlySet<string> = new Set([
	'name',
	'items',
	'size',
	'groups',
]);

export const VAULT_QUERY_MATCH_RESERVED_ROOT_KEYS: ReadonlySet<string> = new Set([
	'file',
	'properties',
	'tags',
	'aliases',
	'cssclasses',
	'headings',
	'links',
	'embeds',
	'blocks',
	'tasks',
	'backlinks',
	'prose',
	'mentions',
	'locations',
]);

function pathsCollideOrPrefixOverlap(a: readonly string[], b: readonly string[]): boolean {
	const minLen = Math.min(a.length, b.length);
	for (let i = 0; i < minLen; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}

/**
 * Pass-1 validator for repeatable named reducer arguments (`sum:`, `count:`, `avg:`, `min:`, `max:`)
 * on `| group` and `| cumulative`.
 */
export function validateRepeatableReducerNamedArgs(
	named: readonly ParsedNamedArg[],
	filterSyntax: string,
	reservedRootKeys: ReadonlySet<string>,
	createError: (message: string) => Error,
): void {
	const seenStaticPaths: (readonly string[])[] = [];

	for (const nam of named) {
		if (!REDUCER_KIND_SET.has(nam.key)) {
			throw createError(
				`Unknown option '${nam.key}:' in '${filterSyntax}'. Supported reducer options: 'sum:', 'count:', 'avg:', 'min:', 'max:'.`,
			);
		}
		assertNotQuotedPropertyKey(nam.expr, `${filterSyntax}: ${nam.key}:`, createError);

		if (nam.targetPath !== null && nam.targetPath.hasDynamicSegments) {
			const dynRoot = nam.targetPath.segments[0]!;
			if (reservedRootKeys.has(dynRoot)) {
				throw createError(
					`Cannot write '${nam.key}:' rollup to reserved key '${dynRoot}' in '${filterSyntax}'; provide a distinct 'as <TargetPath>' alias.`,
				);
			}
			continue;
		}
		const staticSegs = resolveStaticTargetSegments(nam);
		if (staticSegs === null) {
			const isDynamicBracket =
				nam.targetPath === null &&
				TypeGuards.isPropertyAccessToken(nam.expr) &&
				nam.expr.variable === undefined &&
				nam.expr.props.length >= 2 &&
				!hasClassifierSegmentSubToken(nam.expr);
			if (!isDynamicBracket) {
				throw createError(
					`Expression '${nam.rawExpr}' in '${filterSyntax}' ('${nam.key}:') requires an explicit 'as <TargetPath>' target name (e.g. '${nam.key}: ${nam.rawExpr} as ${nam.key}').`,
				);
			}
			continue;
		}

		const rootKey = staticSegs[0]!;
		if (reservedRootKeys.has(rootKey)) {
			throw createError(
				`Cannot write '${nam.key}:' rollup to reserved key '${rootKey}' in '${filterSyntax}'; provide a distinct 'as <TargetPath>' alias.`,
			);
		}
		for (const prev of seenStaticPaths) {
			if (pathsCollideOrPrefixOverlap(prev, staticSegs)) {
				throw createError(
					`Conflicting rollup target path '${staticSegs.join('.')}' in '${filterSyntax}'; give each rollup a distinct 'as <TargetPath>' alias.`,
				);
			}
		}
		seenStaticPaths.push(staticSegs);
	}
}

/**
 * Resolved runtime reducer specification for Pass 2 evaluation in `| group` and `| cumulative`.
 */
export interface ResolvedReducerSpec {
	readonly kind: ReducerKind;
	readonly expr: ValueToken;
	readonly targetSegments: readonly string[];
	readonly rawArg: ParsedNamedArg;
}

/**
 * Resolves and validates Pass-2 target paths (including dynamic bracket property paths) for
 * repeatable named reducer options.
 */
export function resolveRuntimeReducerSpecs(
	named: readonly ParsedNamedArg[],
	ctx: Context,
	filterSyntax: string,
	reservedRootKeys: ReadonlySet<string>,
	options?: { readonly deferItemDynamicTarget?: boolean },
): readonly ResolvedReducerSpec[] {
	if (named.length === 0) return [];
	const specs: ResolvedReducerSpec[] = [];

	for (const nam of named) {
		if (
			options?.deferItemDynamicTarget === true &&
			nam.targetPath !== null &&
			nam.targetPath.hasDynamicSegments
		) {
			const rootKey = nam.targetPath.segments[0]!;
			if (reservedRootKeys.has(rootKey)) {
				throw new Error(
					`Cannot write '${nam.key}:' rollup to reserved key '${rootKey}' in '${filterSyntax}'; provide a distinct 'as <TargetPath>' alias.`,
				);
			}
			specs.push({
				kind: nam.key as ReducerKind,
				expr: nam.expr,
				targetSegments: nam.targetPath.segments,
				rawArg: nam,
			});
			continue;
		}
		const targetSegments = resolveDynamicLeafTargetSegmentsSync(nam, ctx);
		if (
			!targetSegments ||
			targetSegments.length === 0 ||
			targetSegments.some((s) => FORBIDDEN_KEYS.has(s))
		) {
			throw new Error(
				`Invalid target path for '${nam.key}: ${nam.rawExpr}' in '${filterSyntax}'.`,
			);
		}
		const rootKey = targetSegments[0]!;
		if (reservedRootKeys.has(rootKey)) {
			throw new Error(
				`Cannot write '${nam.key}:' rollup to reserved key '${rootKey}' in '${filterSyntax}'; provide a distinct 'as <TargetPath>' alias.`,
			);
		}
		for (const prev of specs) {
			if (
				!(
					options?.deferItemDynamicTarget === true &&
					prev.rawArg.targetPath?.hasDynamicSegments
				) &&
				pathsCollideOrPrefixOverlap(prev.targetSegments, targetSegments)
			) {
				throw new Error(
					`Conflicting rollup target path '${targetSegments.join('.')}' in '${filterSyntax}'; give each rollup a distinct 'as <TargetPath>' alias.`,
				);
			}
		}
		specs.push({
			kind: nam.key as ReducerKind,
			expr: nam.expr,
			targetSegments,
			rawArg: nam,
		});
	}

	return specs;
}

/**
 * Mutable per-bucket or running state for a single {@link ResolvedReducerSpec}.
 */
export type ReducerSlotState =
	| { readonly kind: 'count'; count: number }
	| { readonly kind: Exclude<ReducerKind, 'count'>; readonly acc: ReducerAccumulator };

/**
 * Creates fresh slot states matching `specs`.
 */
export function createReducerSlotStates(specs: readonly ResolvedReducerSpec[]): ReducerSlotState[] {
	return specs.map((spec) =>
		spec.kind === 'count'
			? { kind: 'count', count: 0 }
			: { kind: spec.kind, acc: createReducerAccumulator() },
	);
}

/**
 * Evaluates all `specs` once against `item` and folds results into `states`.
 */
export function feedItemIntoReducerSlotStates(
	states: ReducerSlotState[],
	specs: readonly ResolvedReducerSpec[],
	item: unknown,
	ctx: Context,
	timeZone: string,
	referenceTimeMs: number,
	neighbors?: WindowNeighbors,
): void {
	const meta = readContextTemporalMeta(ctx);
	const lang = meta.language && meta.language.trim().length > 0 ? meta.language.trim() : 'en';
	for (let s = 0; s < specs.length; s++) {
		const spec = specs[s]!;
		const state = states[s]!;
		if (state.kind === 'count') {
			const truth = coerceResultToTruth4VL(
				evalExprWithItem4VLSync(spec.expr, ctx, item, neighbors),
			);
			if (truth === 'TRUE') {
				state.count += 1;
			}
		} else {
			const val = evalExprWithItemSync(spec.expr, ctx, item, neighbors);
			feedValueIntoReducerAccumulator(state.acc, val, timeZone, referenceTimeMs, lang);
		}
	}
}

/**
 * Pre-evaluates per-item reducer slot states once across `items` in `O(N * R)` for `| group`.
 */
export function preevaluateItemReducerStates(
	items: readonly unknown[],
	specs: readonly ResolvedReducerSpec[],
	filterThis: LiquidFilterThis | void,
	ctx: Context,
	timeZone: string,
	referenceTimeMs: number,
	stepCounter: { steps: number },
): ReducerSlotState[][] {
	const perItem = new Array<ReducerSlotState[]>(items.length);
	for (let i = 0; i < items.length; i++) {
		if ((++stepCounter.steps & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(filterThis);
		}
		const states = createReducerSlotStates(specs);
		const neighbors = getWindowNeighborsFromCollection(items, i);
		feedItemIntoReducerSlotStates(
			states,
			specs,
			items[i],
			ctx,
			timeZone,
			referenceTimeMs,
			neighbors,
		);
		perItem[i] = states;
	}
	return perItem;
}

/**
 * Merges `source` slot states into `target` slot states bottom-up.
 */
export function mergeReducerSlotStates(
	target: ReducerSlotState[],
	source: readonly ReducerSlotState[],
): void {
	for (let s = 0; s < target.length; s++) {
		const dst = target[s]!;
		const src = source[s]!;
		if (dst.kind === 'count' && src.kind === 'count') {
			dst.count += src.count;
		} else if (dst.kind !== 'count' && src.kind !== 'count') {
			mergeReducerAccumulators(dst.acc, src.acc);
		}
	}
}

/**
 * Finalizes a single {@link ReducerSlotState} to its output value (`number | TemporalDrop | null`).
 */
export function finalizeReducerSlotState(state: Readonly<ReducerSlotState>): unknown {
	if (state.kind === 'count') {
		return state.count;
	}
	return finalizeReducerAccumulator(state.acc, state.kind);
}
