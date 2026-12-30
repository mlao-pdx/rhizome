/**
 * Base comparison operators shared across Query and Template expressions.
 */
export type QueryBaseComparisonOperator =
	'==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'contains' | 'overlaps' | 'matches';

/**
 * Full 38-operator relational grammar (10 strict base operators + 28 side-placed nullable `?` forms;
 * note `matches?` and `?matches?` are excluded because regex RHS literals cannot be null).
 */
export type QueryComparisonOperator =
	| '=='
	| '!='
	| '<'
	| '<='
	| '>'
	| '>='
	| 'in'
	| 'contains'
	| 'overlaps'
	| 'matches'
	| '?=='
	| '==?'
	| '?==?'
	| '?!='
	| '!=?'
	| '?!=?'
	| '?<'
	| '<?'
	| '?<?'
	| '?<='
	| '<=?'
	| '?<=?'
	| '?>'
	| '>?'
	| '?>?'
	| '?>='
	| '>=?'
	| '?>=?'
	| '?in'
	| 'in?'
	| '?in?'
	| '?contains'
	| 'contains?'
	| '?contains?'
	| '?overlaps'
	| 'overlaps?'
	| '?overlaps?'
	| '?matches';

export interface ParsedComparisonOperator {
	readonly raw: QueryComparisonOperator;
	readonly baseOp: QueryBaseComparisonOperator;
	readonly lhsNullable: boolean;
	readonly rhsNullable: boolean;
}

const COMPARISON_OPERATOR_TABLE: ReadonlyMap<string, ParsedComparisonOperator> = new Map(
	(
		[
			'==',
			'!=',
			'<',
			'<=',
			'>',
			'>=',
			'in',
			'contains',
			'overlaps',
			'matches',
			'?==',
			'==?',
			'?==?',
			'?!=',
			'!=?',
			'?!=?',
			'?<',
			'<?',
			'?<?',
			'?<=',
			'<=?',
			'?<=?',
			'?>',
			'>?',
			'?>?',
			'?>=',
			'>=?',
			'?>=?',
			'?in',
			'in?',
			'?in?',
			'?contains',
			'contains?',
			'?contains?',
			'?overlaps',
			'overlaps?',
			'?overlaps?',
			'?matches',
		] as const
	).map((raw) => {
		const lhsNullable = raw.startsWith('?');
		const rhsNullable = raw.endsWith('?');
		const core = raw.slice(lhsNullable ? 1 : 0, rhsNullable ? raw.length - 1 : raw.length);
		return [
			raw,
			Object.freeze({
				raw,
				baseOp: core as QueryBaseComparisonOperator,
				lhsNullable,
				rhsNullable,
			}),
		];
	}),
);

export const ALL_QUERY_COMPARISON_OPERATORS: readonly QueryComparisonOperator[] = Object.freeze(
	[...COMPARISON_OPERATOR_TABLE.values()].map((entry) => entry.raw),
);

/**
 * Parses a strict or nullable `?` relational operator token into `{ raw, baseOp, lhsNullable, rhsNullable }`.
 */
export function parseComparisonOperator(raw: string): ParsedComparisonOperator | null {
	return COMPARISON_OPERATOR_TABLE.get(raw) ?? null;
}

/**
 * Type guard checking whether `raw` is a supported {@link QueryComparisonOperator}.
 */
export function isQueryComparisonOperator(raw: string): raw is QueryComparisonOperator {
	return COMPARISON_OPERATOR_TABLE.has(raw);
}

/**
 * Returns `true` when `op` carries a left and/or right nullable `?` marker.
 */
export function isNullableComparisonOperator(op: QueryComparisonOperator): boolean {
	return op.startsWith('?') || op.endsWith('?');
}

/**
 * Closed numeric interval `[low, high]` with `low <= high` produced by `a..b` over numbers.
 */
export interface NumericInterval {
	readonly low: number;
	readonly high: number;
	readonly raw: string;
}

/**
 * Creates a frozen {@link NumericInterval} when `low <= high` and both endpoints are finite.
 */
export function createNumericInterval(
	low: number,
	high: number,
	raw?: string,
): NumericInterval | null {
	if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) {
		return null;
	}
	const cleanLow = low === 0 ? 0 : low;
	const cleanHigh = high === 0 ? 0 : high;
	return Object.freeze({
		low: cleanLow,
		high: cleanHigh,
		raw: raw ?? `${String(cleanLow)}..${String(cleanHigh)}`,
	});
}
