import { Drop } from 'liquidjs';
import { type NumericInterval, createNumericInterval } from '@core/search';
import { MAX_RANGE_STEPS, unwrapLiquidValue } from './temporal-drop';

/**
 * Closed numeric interval `[low, high]` (`low <= high`) produced by `a..b` in Liquid expressions.
 *
 * - Evaluates under Rhizome's unified `{==, !=, <, <=, >, >=, in, contains, overlaps}` interval algebra.
 * - Iterates integer steps `[low, low + 1, ..., high]` in `{% for %}` when both endpoints are safe integers
 *   and `high - low + 1 <= MAX_RANGE_STEPS` (`10,000`), throwing on non-integer or oversized iteration.
 */
export class NumericIntervalDrop extends Drop {
	readonly low: number;
	readonly high: number;
	readonly raw: string;

	constructor(low: number, high: number, raw?: string) {
		super();
		if (!Number.isFinite(low) || !Number.isFinite(high)) {
			throw new Error(`Invalid numeric range '${raw ?? `${String(low)}..${String(high)}`}'.`);
		}
		const cleanLow = low === 0 ? 0 : low;
		const cleanHigh = high === 0 ? 0 : high;
		if (cleanLow > cleanHigh) {
			const label = raw ?? `${String(cleanLow)}..${String(cleanHigh)}`;
			const swapHint = `Use ${String(cleanHigh)}..${String(cleanLow)}`;
			const err = new Error(
				`Reversed numeric range '${label}' (start exceeds end). ${swapHint}`,
			) as Error & { hint?: string | null };
			err.hint = swapHint;
			throw err;
		}
		this.low = cleanLow;
		this.high = cleanHigh;
		this.raw = raw ?? `${String(cleanLow)}..${String(cleanHigh)}`;
	}

	toNumericInterval(): NumericInterval {
		return createNumericInterval(this.low, this.high, this.raw)!;
	}

	override valueOf(): NumericIntervalDrop {
		return this;
	}

	override toString(): string {
		return `${String(this.low)}..${String(this.high)}`;
	}

	get start(): number {
		return this.low;
	}

	get end(): number {
		return this.high;
	}

	get duration(): number {
		const d = this.high - this.low;
		return d === 0 ? 0 : d;
	}

	get width(): number {
		return this.duration;
	}

	get min(): number {
		return this.low;
	}

	get max(): number {
		return this.high;
	}

	get size(): number {
		if (!Number.isSafeInteger(this.low) || !Number.isSafeInteger(this.high)) {
			return 0;
		}
		return this.high - this.low + 1;
	}

	get first(): number | undefined {
		return Number.isSafeInteger(this.low) ? this.low : undefined;
	}

	get last(): number | undefined {
		return Number.isSafeInteger(this.high) ? this.high : undefined;
	}

	get isIntegerStepRange(): boolean {
		return (
			Number.isSafeInteger(this.low) &&
			Number.isSafeInteger(this.high) &&
			this.high - this.low + 1 <= MAX_RANGE_STEPS
		);
	}

	*[Symbol.iterator](): IterableIterator<number> {
		if (!Number.isSafeInteger(this.low) || !Number.isSafeInteger(this.high)) {
			const intLow = Math.floor(this.low);
			const intHigh = Math.ceil(this.high);
			const err = new Error(
				`Numeric range '${this.raw}' requires integer endpoints to iterate in '{% for %}'.`,
			) as Error & { hint?: string };
			err.hint = `Use integer endpoints '${String(intLow)}..${String(intHigh)}' for a discrete uniform range, or '~${String(this.low)}, ${String(this.high)}~' for a 90% continuous uncertain range.`;
			throw err;
		}
		const count = this.high - this.low + 1;
		if (count > MAX_RANGE_STEPS) {
			throw new Error(
				`Numeric range '${this.raw}' (${String(count)} steps) exceeds maximum allowed limit of ${String(MAX_RANGE_STEPS)} steps.`,
			);
		}
		for (let n = this.low; n <= this.high; n++) {
			yield n;
		}
	}
}

export function isNumericIntervalDrop(val: unknown): val is NumericIntervalDrop {
	return val instanceof NumericIntervalDrop;
}

/**
 * Builds the canonical Pass-2 error when a non-integer crisp `NumericIntervalDrop` (`1.5..4.5`)
 * is passed to a sequence-only filter or `{% for %}` loop (`Uncertainty.md` §1.1, §4.6.2).
 */
export function createNonIntegerSequenceRangeError(
	drop: NumericIntervalDrop,
	surfaceLabel: string,
): Error & { hint?: string } {
	const intLow = Math.floor(drop.low);
	const intHigh = Math.ceil(drop.high);
	const err = new Error(
		`Numeric range '${drop.raw}' requires integer endpoints in '${surfaceLabel}'.`,
	) as Error & { hint?: string };
	err.hint = `Use integer endpoints '${String(intLow)}..${String(intHigh)}' for a discrete uniform range, or '~${String(drop.low)}, ${String(drop.high)}~' for a 90% continuous uncertain range.`;
	return err;
}

/**
 * Unwraps Liquid values and expands safe-integer `NumericIntervalDrop`s (`1..N`, `-5..5`,
 * `<= MAX_RANGE_STEPS`) into their inclusive step `number[]` array, throwing an actionable
 * hint when a non-integer `NumericIntervalDrop` (`1.5..4.5`) is passed to a sequence-only
 * filter (`Template Syntax.md` §5, `Uncertainty.md` §1.1).
 */
export function unwrapCollectionInput(input: unknown, surfaceLabel: string): unknown {
	const u = unwrapLiquidValue(input);
	if (u instanceof NumericIntervalDrop) {
		if (!Number.isSafeInteger(u.low) || !Number.isSafeInteger(u.high)) {
			throw createNonIntegerSequenceRangeError(u, surfaceLabel);
		}
		const count = u.high - u.low + 1;
		if (count > MAX_RANGE_STEPS) {
			throw new Error(
				`Numeric range '${u.raw}' (${String(count)} steps) exceeds maximum allowed limit of ${String(MAX_RANGE_STEPS)} steps.`,
			);
		}
		const out = new Array<number>(count);
		for (let i = 0, curr = u.low; i < count; i++, curr++) {
			out[i] = curr;
		}
		return out;
	}
	return u;
}
