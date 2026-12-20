import { Drop } from 'liquidjs';
import { type NumericInterval, createNumericInterval } from '@core/search';
import { MAX_RANGE_STEPS } from './temporal-drop';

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

	*[Symbol.iterator](): IterableIterator<number> {
		if (!Number.isSafeInteger(this.low) || !Number.isSafeInteger(this.high)) {
			throw new Error(
				`Numeric range '${this.raw}' requires integer endpoints to iterate in '{% for %}'.`,
			);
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
