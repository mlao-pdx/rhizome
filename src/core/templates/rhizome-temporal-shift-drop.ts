import {
	isClockDurationUnit,
	parseSingleTemporalAtom,
	shiftDateInterval,
	type DurationStep,
} from '@core/search';
import type { Context } from 'liquidjs';
import { DurationDrop, type DurationOffsetDrop } from './duration-drop';
import type { DurationOffsetUnit } from './rhizome-operator-tokens';
import {
	finestDisplayGrain,
	formatEpochMsAtGrain,
	TemporalDrop,
	type DisplayGrain,
} from './temporal-drop';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

export function coerceTemporalForDurationOp(val: unknown, ctx: Context): TemporalDrop | null {
	if (val instanceof TemporalDrop) return val;
	if (typeof val === 'string') {
		const trimmed = val.trim();
		if (trimmed.length === 0) return null;
		const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
		const parsed = parseSingleTemporalAtom(trimmed, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		if (parsed.ok) {
			return TemporalDrop.fromDateInterval(parsed.interval, timeZone, referenceTimeMs);
		}
	}
	return null;
}

function shiftSingleStepDrop(
	drop: TemporalDrop,
	amount: number,
	unit: DurationOffsetUnit,
): TemporalDrop | null {
	if (!Number.isSafeInteger(amount)) return null;
	const { timeZone, referenceTimeMs, grain, isRange } = drop;
	const shifted = shiftDateInterval(drop.toDateInterval(), amount, unit, timeZone);
	if (!shifted) return null;

	let outGrain: DisplayGrain = grain;
	let outIsRange = isRange;

	if (amount !== 0) {
		if (isClockDurationUnit(unit)) {
			const clockGrain: DisplayGrain =
				unit === 'ms' ? 'ms' : unit === 's' ? 'second' : 'minute';
			outGrain = finestDisplayGrain(grain, clockGrain);
			if (
				grain === 'year' ||
				grain === 'quarter' ||
				grain === 'month' ||
				grain === 'week' ||
				grain === 'day'
			) {
				outIsRange = true;
			}
		} else if (!isRange && shifted.grain !== 'range') {
			if (
				shifted.grain === 'year' ||
				shifted.grain === 'quarter' ||
				shifted.grain === 'month' ||
				shifted.grain === 'week' ||
				shifted.grain === 'day'
			) {
				outGrain = shifted.grain;
				outIsRange = false;
			}
		} else {
			const calGrain: DisplayGrain =
				unit === 'y'
					? 'year'
					: unit === 'q'
						? 'quarter'
						: unit === 'mo'
							? 'month'
							: unit === 'w'
								? 'week'
								: 'day';
			outGrain = finestDisplayGrain(grain, calGrain);
			outIsRange = true;
		}
	}

	const leftIso = formatEpochMsAtGrain(shifted.start, outGrain, timeZone);
	const raw = outIsRange
		? `${leftIso}..${formatEpochMsAtGrain(Math.max(shifted.start, shifted.end - 1), outGrain, timeZone)}`
		: leftIso;
	return new TemporalDrop({
		start: shifted.start,
		end: shifted.end,
		grain: outGrain,
		isRange: outIsRange,
		timeZone,
		referenceTimeMs,
		raw,
	});
}

export function shiftTemporalDropBySteps(
	drop: TemporalDrop,
	steps: readonly DurationStep[],
	sign: 1 | -1,
): TemporalDrop | null {
	let current: TemporalDrop | null = drop;
	for (let i = 0; i < steps.length; i++) {
		const step = steps[i]!;
		current = shiftSingleStepDrop(current, sign * step.amount, step.unit);
		if (!current) return null;
	}
	return current;
}

/**
 * Shifts a {@link TemporalDrop} by `sign * duration` using shared `shiftDateInterval`,
 * returning `null` if the resulting interval overflows safe epoch bounds or lands on a skipped date.
 */
export function shiftTemporalDropByDuration(
	drop: TemporalDrop,
	duration: DurationOffsetDrop | DurationDrop,
	sign: 1 | -1,
): TemporalDrop | null {
	const steps = duration instanceof DurationDrop ? duration.toShiftSteps() : duration.steps;
	return steps ? shiftTemporalDropBySteps(drop, steps, sign) : null;
}
