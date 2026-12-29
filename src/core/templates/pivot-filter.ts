import { FORBIDDEN_KEYS } from '@core/search';
import type { Context } from 'liquidjs';
import {
	assertCrispCategoricalKey,
	coerceToTemporalGroupDrop,
	isVacuousSortOrGroupValue,
} from './group-filter';
import { coerceResultToTruth4VL } from './liquid-4vl-predicates';
import { unwrapCollectionInput } from './numeric-interval-drop';
import {
	getFilterContext,
	type LiquidFilterThis,
	overwriteDeepTargetValue,
	safeMergeKeyValue,
	validateProjectionPositionalArgs,
} from './projection-evaluator';
import {
	createReducerAccumulator,
	feedValueIntoReducerAccumulator,
	finalizeReducerAccumulator,
	type ReducerAccumulator,
	type ReducerKind,
} from './reducer-utils';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import {
	assertNoAsClauses,
	assertNoDirectionModifiers,
	assertNotQuotedPropertyKey,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
	resolveDynamicLeafTargetSegmentsSync,
} from './rhizome-arg-parser';
import {
	evalExprOuterSync,
	evalExprWithItem4VLSync,
	evalExprWithItemSync,
} from './rhizome-context-scope';
import {
	canonicalRhizomeValueKey,
	compareRhizomeValues,
	readContextLanguage,
} from './sort-group-filters';
import { formatEllipsizedObject, formatTableScalar } from './table-filter';
import { isPlainRecord } from './projection-evaluator';
import { readContextTemporalMeta, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { getWindowNeighborsFromCollection } from './window-filter';

type PivotCellMode = 'defaultCount' | ReducerKind | 'value';

const PIVOT_REDUCER_KEYS: ReadonlySet<string> = new Set([
	'sum',
	'count',
	'avg',
	'min',
	'max',
	'value',
]);

type PivotCellState =
	| { readonly mode: 'defaultCount'; count: number }
	| { readonly mode: 'count'; count: number }
	| { readonly mode: Exclude<ReducerKind, 'count'>; readonly acc: ReducerAccumulator }
	| {
			readonly mode: 'value';
			readonly holder: Record<string, unknown>;
			readonly promoted: Set<string>;
	  };

interface DiscoveredColumn {
	readonly headerKey: string;
	sortRep: unknown;
}

interface PivotRowBucket {
	readonly rowValue: unknown;
	readonly cells: Map<string, PivotCellState>;
}

export function validatePivotFilterArgs(
	args: ParsedArgList,
	_name: string,
	createError: (message: string) => Error,
): void {
	assertNoDirectionModifiers(args, "'| pivot'", createError);
	if (args.positional.length !== 2) {
		throw createError(
			"'| pivot' expects 2 positional arguments: '<RowExpr> [as <TargetPath>], <ColExpr> [, <Reducer>: <ValExpr>, empty: <Expr>]'.",
		);
	}
	const [rowArg, colArg] = [args.positional[0]!, args.positional[1]!];
	if (rowArg.targetPath === null) assertNotQuotedPropertyKey(rowArg.expr, '| pivot', createError);
	validateProjectionPositionalArgs([rowArg], '| pivot', createError);
	if (colArg.targetPath !== null) {
		throw createError(
			`Unexpected 'as ${colArg.targetPath.raw}' on column expression in '| pivot' (only the first row expression accepts 'as <TargetPath>').`,
		);
	}
	assertNotQuotedPropertyKey(colArg.expr, '| pivot', createError);
	assertNoAsClauses(args, "'| pivot'", createError, { allowPositional: true, allowNamed: false });

	let seenReducerKey: string | null = null;
	let seenEmpty = false;
	for (const nam of args.named) {
		if (nam.key === 'empty') {
			if (seenEmpty) {
				throw createError("Duplicate option 'empty:' in '| pivot'.");
			}
			seenEmpty = true;
			continue;
		}
		if (!PIVOT_REDUCER_KEYS.has(nam.key)) {
			throw createError(
				`Unknown option '${nam.key}:' in '| pivot'. Supported options: 'sum:', 'count:', 'avg:', 'min:', 'max:', 'value:', 'empty:'.`,
			);
		}
		if (seenReducerKey !== null) {
			throw createError(
				`'| pivot' accepts at most one cell reducer option ('sum:', 'count:', 'avg:', 'min:', 'max:', or 'value:'), got '${seenReducerKey}:' and '${nam.key}:'.`,
			);
		}
		seenReducerKey = nam.key;
		assertNotQuotedPropertyKey(nam.expr, `| pivot: ${nam.key}`, createError);
	}
}

registerFilterPass1Validator('pivot', validatePivotFilterArgs);

function formatColumnHeaderAndRep(
	rawCol: unknown,
	timeZone: string,
	referenceTimeMs: number,
): { readonly headerKey: string; readonly sortRep: unknown } | null {
	assertCrispCategoricalKey(rawCol, '| pivot');
	if (isVacuousSortOrGroupValue(rawCol)) return null;
	const u = unwrapLiquidValue(rawCol);
	if (typeof u === 'string') {
		if (u.length === 0 || FORBIDDEN_KEYS.has(u)) return null;
		const temp = coerceToTemporalGroupDrop(u, timeZone, referenceTimeMs, false);
		return { headerKey: u, sortRep: temp ?? u };
	}
	const scalar = formatTableScalar(u);
	if (scalar !== null) {
		if (FORBIDDEN_KEYS.has(scalar)) return null;
		return { headerKey: scalar, sortRep: u };
	}
	if (isPlainRecord(u)) {
		const ellipsized = formatEllipsizedObject(u);
		if (FORBIDDEN_KEYS.has(ellipsized)) return null;
		return { headerKey: ellipsized, sortRep: u };
	}
	return null;
}

function collectItemColumns(
	rawColVal: unknown,
	timeZone: string,
	referenceTimeMs: number,
	out: Array<{ readonly headerKey: string; readonly sortRep: unknown }>,
	seenHeaders: Set<string>,
): void {
	const u = unwrapLiquidValue(rawColVal);
	if (Array.isArray(u)) {
		for (let i = 0; i < u.length; i++) {
			collectItemColumns(u[i], timeZone, referenceTimeMs, out, seenHeaders);
		}
		return;
	}
	const resolved = formatColumnHeaderAndRep(u, timeZone, referenceTimeMs);
	if (resolved !== null && !seenHeaders.has(resolved.headerKey)) {
		seenHeaders.add(resolved.headerKey);
		out.push(resolved);
	}
}

function createPivotCellState(mode: PivotCellMode): PivotCellState {
	if (mode === 'defaultCount') return { mode: 'defaultCount', count: 0 };
	if (mode === 'count') return { mode: 'count', count: 0 };
	if (mode === 'value') return { mode: 'value', holder: {}, promoted: new Set<string>() };
	return { mode, acc: createReducerAccumulator() };
}

function finalizePivotCellState(state: PivotCellState): unknown {
	if (state.mode === 'defaultCount' || state.mode === 'count') {
		return state.count;
	}
	if (state.mode === 'value') {
		return Object.prototype.hasOwnProperty.call(state.holder, 'v') ? state.holder.v : null;
	}
	return finalizeReducerAccumulator(state.acc, state.mode);
}

function resolveRowHeaderInfo(
	rawRowVal: unknown,
	timeZone: string,
	referenceTimeMs: number,
): { readonly isNull: boolean; readonly key: string; readonly rowValue: unknown } {
	if (isVacuousSortOrGroupValue(rawRowVal)) {
		return { isNull: true, key: 'v:null', rowValue: null };
	}
	const u = unwrapLiquidValue(rawRowVal);
	const temp =
		u instanceof TemporalDrop
			? u
			: typeof u === 'string'
				? coerceToTemporalGroupDrop(u, timeZone, referenceTimeMs, false)
				: null;
	if (temp !== null) {
		return {
			isNull: false,
			key: `t:${temp.grain}:${String(temp.start)}:${String(temp.end)}`,
			rowValue: u instanceof TemporalDrop ? u : temp,
		};
	}
	return {
		isNull: false,
		key: canonicalRhizomeValueKey(u, timeZone, referenceTimeMs, '| pivot'),
		rowValue: u,
	};
}

function resolveTargetSegmentsOrThrow(
	rowArg: ParsedArgList['positional'][0],
	ctx: Context,
): readonly string[] {
	if (!rowArg) {
		throw new Error("Missing row expression in '| pivot'.");
	}
	const segs = resolveDynamicLeafTargetSegmentsSync(rowArg, ctx);
	if (!segs || segs.length === 0 || segs.some((s) => FORBIDDEN_KEYS.has(s))) {
		throw new Error(`Invalid row target path for '${rowArg.rawExpr}' in '| pivot'.`);
	}
	return segs;
}

/**
 * Liquid `pivot` filter:
 * `items | pivot: <RowExpr> [as <TargetPath>], <ColExpr> [, <Reducer>: <ValExpr>, empty: <Expr>]`.
 */
export const pivotFilter = markLazyFilter(function pivotFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): Record<string, unknown>[] {
	const unwrapped = unwrapCollectionInput(input, '| pivot');
	if (!Array.isArray(unwrapped) || unwrapped.length === 0 || args.positional.length < 2) {
		return [];
	}
	const items: readonly unknown[] = unwrapped;
	const ctx = getFilterContext(this);
	const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
	const language = readContextLanguage(ctx);

	const rowArg = args.positional[0]!;
	const colArg = args.positional[1]!;
	const rowTargetSegments = resolveTargetSegmentsOrThrow(rowArg, ctx);
	const rowRootKey = rowTargetSegments[0]!;

	const emptyNamed = args.named.find((n) => n.key === 'empty');
	const rawEmpty = emptyNamed ? evalExprOuterSync(emptyNamed.expr, ctx) : null;
	const emptyValue = rawEmpty === undefined ? null : rawEmpty;

	const reducerNamed = args.named.find((n) => n.key !== 'empty');
	const cellMode: PivotCellMode = reducerNamed
		? (reducerNamed.key as Exclude<PivotCellMode, 'defaultCount'>)
		: 'defaultCount';

	const rowBucketsByKey = new Map<string, PivotRowBucket>();
	const orderedRowBuckets: PivotRowBucket[] = [];
	let nullRowBucket: PivotRowBucket | null = null;
	const columnsByHeader = new Map<string, DiscoveredColumn>();

	for (let i = 0; i < items.length; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const item = items[i];
		const neighbors = getWindowNeighborsFromCollection(items, i);
		const rawRow = evalExprWithItemSync(rowArg.expr, ctx, item, neighbors);
		const rowInfo = resolveRowHeaderInfo(rawRow, timeZone, referenceTimeMs);

		let bucket: PivotRowBucket;
		if (rowInfo.isNull) {
			if (!nullRowBucket) {
				nullRowBucket = { rowValue: null, cells: new Map() };
			}
			bucket = nullRowBucket;
		} else {
			let existing = rowBucketsByKey.get(rowInfo.key);
			if (!existing) {
				existing = { rowValue: rowInfo.rowValue, cells: new Map() };
				rowBucketsByKey.set(rowInfo.key, existing);
				orderedRowBuckets.push(existing);
			}
			bucket = existing;
		}

		const rawCol = evalExprWithItemSync(colArg.expr, ctx, item, neighbors);
		const itemCols: Array<{ readonly headerKey: string; readonly sortRep: unknown }> = [];
		collectItemColumns(rawCol, timeZone, referenceTimeMs, itemCols, new Set<string>());
		if (itemCols.length === 0) {
			continue;
		}

		let preEvalCountMatch = false;
		let preEvalVal: unknown = null;
		if (reducerNamed) {
			if (cellMode === 'count') {
				preEvalCountMatch =
					coerceResultToTruth4VL(
						evalExprWithItem4VLSync(reducerNamed.expr, ctx, item, neighbors),
					) === 'TRUE';
			} else {
				const v = evalExprWithItemSync(reducerNamed.expr, ctx, item, neighbors);
				preEvalVal = v === undefined ? null : v;
			}
		}

		for (let c = 0; c < itemCols.length; c++) {
			const colEntry = itemCols[c]!;
			const existingCol = columnsByHeader.get(colEntry.headerKey);
			if (!existingCol) {
				columnsByHeader.set(colEntry.headerKey, {
					headerKey: colEntry.headerKey,
					sortRep: colEntry.sortRep,
				});
			} else if (
				typeof existingCol.sortRep === 'string' &&
				typeof colEntry.sortRep !== 'string'
			) {
				existingCol.sortRep = colEntry.sortRep;
			}

			let cell = bucket.cells.get(colEntry.headerKey);
			if (!cell) {
				cell = createPivotCellState(cellMode);
				bucket.cells.set(colEntry.headerKey, cell);
			}

			if (cell.mode === 'defaultCount') {
				cell.count += 1;
			} else if (cell.mode === 'count') {
				if (preEvalCountMatch) cell.count += 1;
			} else if (cell.mode === 'value') {
				safeMergeKeyValue(cell.holder, cell.promoted, 'v', preEvalVal);
			} else {
				feedValueIntoReducerAccumulator(
					cell.acc,
					preEvalVal,
					timeZone,
					referenceTimeMs,
					language,
				);
			}
		}
	}

	const sortedColumns = [...columnsByHeader.values()].sort((a, b) =>
		compareRhizomeValues(a.sortRep, b.sortRep, 'asc', {
			language,
			timeZone,
			referenceTimeMs,
		}),
	);

	const allBuckets =
		nullRowBucket !== null ? [...orderedRowBuckets, nullRowBucket] : orderedRowBuckets;
	const outRows: Record<string, unknown>[] = new Array<Record<string, unknown>>(
		allBuckets.length,
	);

	for (let r = 0; r < allBuckets.length; r++) {
		if ((r & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(this);
		}
		const bucket = allBuckets[r]!;
		const rowObj: Record<string, unknown> = { [rowRootKey]: null };
		for (let c = 0; c < sortedColumns.length; c++) {
			const colKey = sortedColumns[c]!.headerKey;
			if (rowTargetSegments.length === 1 && colKey === rowRootKey) {
				continue;
			}
			const cell = bucket.cells.get(colKey);
			rowObj[colKey] = cell !== undefined ? finalizePivotCellState(cell) : emptyValue;
		}
		overwriteDeepTargetValue(rowObj, new Set([rowObj]), rowTargetSegments, bucket.rowValue);
		outRows[r] = rowObj;
	}

	return outRows;
});
