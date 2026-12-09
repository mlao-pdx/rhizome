import type { Context } from 'liquidjs';
import {
	getFilterContext,
	isPlainRecord,
	type LiquidFilterThis,
	overwriteDeepTargetValue,
	shallowClonePlainRecord,
} from './projection-evaluator';
import {
	createReducerSlotStates,
	feedItemIntoReducerSlotStates,
	finalizeReducerSlotState,
	type ReducerSlotState,
	type ResolvedReducerSpec,
	resolveRuntimeReducerSpecs,
	validateRepeatableReducerNamedArgs,
	VAULT_QUERY_MATCH_RESERVED_ROOT_KEYS,
} from './reducer-utils';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { readContextTemporalMeta, unwrapLiquidValue } from './temporal-drop';

/**
 * Pass-1 validator for `cumulative: <Reducer>: <Expr> [as <TargetPath>], ...`.
 */
export function validateCumulativeFilterArgs(
	args: ParsedArgList,
	_name: string,
	createError: (message: string) => Error,
): void {
	assertNoDirectionModifiers(args, "'| cumulative'", createError);
	assertNoAsClauses(args, "'| cumulative'", createError, {
		allowPositional: false,
		allowNamed: true,
	});
	if (args.positional.length > 0) {
		const firstPos = args.positional[0]!;
		const asSuffix = firstPos.targetPath ? ` as ${firstPos.targetPath.raw}` : '';
		const err = createError(
			`'| cumulative' takes named reducer options only (e.g. '| cumulative: sum: ${firstPos.rawExpr}${asSuffix}'); positional arguments are not supported.`,
		) as Error & { hint?: string };
		err.hint = `Specify a reducer name ('sum:', 'count:', 'avg:', 'min:', or 'max:') before '${firstPos.rawExpr}' (e.g. '| cumulative: sum: ${firstPos.rawExpr}${asSuffix}').`;
		throw err;
	}
	if (args.named.length === 0) {
		throw createError(
			"'| cumulative' requires at least one named reducer option (e.g. '| cumulative: sum: .words').",
		);
	}
	validateRepeatableReducerNamedArgs(
		args.named,
		'| cumulative',
		VAULT_QUERY_MATCH_RESERVED_ROOT_KEYS,
		createError,
	);
}

registerFilterPass1Validator('cumulative', validateCumulativeFilterArgs);

function applyRunningSpecsToRecord(
	rawItem: Record<string, unknown>,
	states: ReducerSlotState[],
	specs: readonly ResolvedReducerSpec[],
	ctx: Context,
	timeZone: string,
	referenceTimeMs: number,
): Record<string, unknown> {
	// Evaluate all reducer inputs against the original item BEFORE writing onto the clone.
	feedItemIntoReducerSlotStates(states, specs, rawItem, ctx, timeZone, referenceTimeMs);

	const clone = shallowClonePlainRecord(rawItem);
	const clonedContainers = new Set<Record<string, unknown>>([clone]);
	for (let s = 0; s < specs.length; s++) {
		overwriteDeepTargetValue(
			clone,
			clonedContainers,
			specs[s]!.targetSegments,
			finalizeReducerSlotState(states[s]!),
		);
	}
	return clone;
}

/**
 * Liquid `cumulative` filter:
 * `items | cumulative: <Reducer>: <Expr> [as <TargetPath>], ...`
 *
 * Clones each `Record` via `shallowClonePlainRecord` (preserving `NULL_MATCH_PROTO`, `.locations`,
 * `MatchDocument` 4VL carriers, `SpanRef`s, and `GROUP_BY_BUCKET_SYMBOL`) and writes running
 * `sum` / `count` / `avg` / `min` / `max` step metrics at the item root.
 */
export const cumulativeFilter = markLazyFilter(function cumulativeFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown {
	const unwrapped = unwrapLiquidValue(input);
	const ctx = getFilterContext(this);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
	const specs = resolveRuntimeReducerSpecs(
		args.named,
		ctx,
		'| cumulative',
		VAULT_QUERY_MATCH_RESERVED_ROOT_KEYS,
	);
	const runningStates = createReducerSlotStates(specs);

	if (Array.isArray(unwrapped)) {
		const out: unknown[] = new Array(unwrapped.length);
		for (let i = 0; i < unwrapped.length; i++) {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
				checkFilterRenderLimit(this);
			}
			const el = unwrapLiquidValue(unwrapped[i]);
			if (isPlainRecord(el)) {
				out[i] = applyRunningSpecsToRecord(
					el,
					runningStates,
					specs,
					ctx,
					timeZone,
					referenceTimeMs,
				);
			} else {
				feedItemIntoReducerSlotStates(
					runningStates,
					specs,
					el,
					ctx,
					timeZone,
					referenceTimeMs,
				);
				out[i] = unwrapped[i];
			}
		}
		return out;
	}

	if (isPlainRecord(unwrapped)) {
		return applyRunningSpecsToRecord(
			unwrapped,
			runningStates,
			specs,
			ctx,
			timeZone,
			referenceTimeMs,
		);
	}

	return [];
});
