import {
	durationSpanFromStep,
	durationSpanFromSteps,
	durationSpanToShiftSteps,
	type DurationSpanValue,
} from '../search/duration-algebra';
import { compareDurationSpans } from '../search/duration-ops';
import {
	type DurationStep,
	type DurationUnit,
	parseDurationLiteral,
} from '../search/temporal-shift';
import { Drop } from 'liquidjs';
import { formatDurationSpan } from './duration-format';
import { unwrapLiquidValue } from './temporal-drop';

/**
 * First-class Liquid Drop representing an anchored (`Date - Date`) or composite/scaled duration.
 * `.toString()` formats in compact `@language`-localized style (identical to bare `| duration`).
 */
export class DurationDrop extends Drop {
	readonly span: DurationSpanValue;
	readonly language: string;

	constructor(span: DurationSpanValue, language = 'en') {
		super();
		this.span = span;
		this.language = language;
	}

	public toDurationSpan(): DurationSpanValue {
		return this.span;
	}

	public toShiftSteps(): readonly DurationStep[] | null {
		return durationSpanToShiftSteps(this.span);
	}

	public override toString(): string {
		return formatDurationSpan(this.span, {
			patternUnits: null,
			style: 'compact',
			language: this.language,
		});
	}

	public override liquidMethodMissing(): undefined {
		return undefined;
	}

	public equals(rhs: unknown): boolean {
		const other = coerceToDurationSpan(rhs, false);
		return other ? compareDurationSpans(this.span, '==', other) === true : false;
	}

	public gt(rhs: unknown): boolean {
		const other = coerceToDurationSpan(rhs, false);
		return other ? compareDurationSpans(this.span, '>', other) === true : false;
	}

	public geq(rhs: unknown): boolean {
		const other = coerceToDurationSpan(rhs, false);
		return other ? compareDurationSpans(this.span, '>=', other) === true : false;
	}

	public lt(rhs: unknown): boolean {
		const other = coerceToDurationSpan(rhs, false);
		return other ? compareDurationSpans(this.span, '<', other) === true : false;
	}

	public leq(rhs: unknown): boolean {
		const other = coerceToDurationSpan(rhs, false);
		return other ? compareDurationSpans(this.span, '<=', other) === true : false;
	}
}

/**
 * Liquid Drop wrapping a literal 9-unit duration token (`7d`, `2w`, `1y`, `30min`).
 * Preserves `.raw` on `.toString()` for bracket subscript compatibility (`note[7d]`)
 * while participating in full duration algebra and comparisons.
 */
export class DurationOffsetDrop extends Drop {
	readonly amount: number;
	readonly unit: DurationUnit;
	readonly steps: readonly DurationStep[];
	readonly raw: string;
	private cachedSpan: DurationSpanValue | null | undefined;

	constructor(amount: number, unit: DurationUnit, raw?: string, steps?: readonly DurationStep[]) {
		super();
		this.amount = amount;
		this.unit = unit;
		this.raw = raw ?? `${String(amount)}${unit}`;
		this.steps = steps ?? Object.freeze([{ amount, unit }]);
	}

	public toDurationSpan(): DurationSpanValue | null {
		if (this.cachedSpan === undefined) {
			this.cachedSpan = durationSpanFromSteps(this.steps);
		}
		return this.cachedSpan;
	}

	public override toString(): string {
		return this.raw;
	}

	public override liquidMethodMissing(): undefined {
		return undefined;
	}

	public equals(rhs: unknown): boolean {
		const self = this.toDurationSpan();
		const other = coerceToDurationSpan(rhs, false);
		return self && other ? compareDurationSpans(self, '==', other) === true : false;
	}

	public gt(rhs: unknown): boolean {
		const self = this.toDurationSpan();
		const other = coerceToDurationSpan(rhs, false);
		return self && other ? compareDurationSpans(self, '>', other) === true : false;
	}

	public geq(rhs: unknown): boolean {
		const self = this.toDurationSpan();
		const other = coerceToDurationSpan(rhs, false);
		return self && other ? compareDurationSpans(self, '>=', other) === true : false;
	}

	public lt(rhs: unknown): boolean {
		const self = this.toDurationSpan();
		const other = coerceToDurationSpan(rhs, false);
		return self && other ? compareDurationSpans(self, '<', other) === true : false;
	}

	public leq(rhs: unknown): boolean {
		const self = this.toDurationSpan();
		const other = coerceToDurationSpan(rhs, false);
		return self && other ? compareDurationSpans(self, '<=', other) === true : false;
	}
}

export function isDurationDropInstance(val: unknown): val is DurationDrop | DurationOffsetDrop {
	return val instanceof DurationDrop || val instanceof DurationOffsetDrop;
}

/**
 * Extracts a `DurationSpanValue` from a `DurationDrop`, `DurationOffsetDrop`, or (when
 * `allowStringLiteral` is `true`, such as in `| duration`) a duration literal string.
 */
export function coerceToDurationSpan(
	val: unknown,
	allowStringLiteral = false,
): DurationSpanValue | null {
	if (val instanceof DurationDrop) return val.span;
	if (val instanceof DurationOffsetDrop) return val.toDurationSpan();
	const u = unwrapLiquidValue(val);
	if (u instanceof DurationDrop) return u.span;
	if (u instanceof DurationOffsetDrop) return u.toDurationSpan();
	if (allowStringLiteral && typeof u === 'string') {
		const parsed = parseDurationLiteral(u);
		if (parsed) return durationSpanFromStep(parsed.amount, parsed.unit);
	}
	return null;
}
