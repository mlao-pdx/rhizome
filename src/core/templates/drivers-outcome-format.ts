import { MS_PER_DAY } from '@core/search';
import {
	type AnyUncertainDrop,
	applyDecimalRound,
	buildDurationSpanFromScalar,
	snapTemporalInstantToInterval,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { DurationDrop } from './duration-drop';
import { TemporalDrop } from './temporal-drop';

function buildDayDurationDrop(days: number, language: string): DurationDrop {
	const norm = days === 0 ? 0 : days;
	return new DurationDrop(
		Object.freeze({
			months: 0,
			days: norm,
			ms: 0,
			grain: 'day' as const,
			steps: Object.freeze([{ amount: norm, unit: 'd' as const }]),
			anchor: null,
		}),
		language,
	);
}

export function formatOutcomeForDrop(
	target: AnyUncertainDrop,
	scalar: number,
): { readonly value: unknown; readonly label: string } {
	if (target instanceof UncertainBoolean) {
		const clamped = Math.max(0, Math.min(1, scalar));
		const prop = Math.round(clamped * 10000) / 10000;
		const pct = Math.round(clamped * 1000) / 10;
		return { value: prop === 0 ? 0 : prop, label: `${String(pct === 0 ? 0 : pct)}%` };
	}
	if (target instanceof UncertainNumber || target instanceof UncertainNumericInterval) {
		const rounded =
			target.quantumPrecision !== null
				? applyDecimalRound(scalar, target.quantumPrecision)
				: Math.round(scalar * 10000) / 10000;
		const norm = rounded === 0 ? 0 : rounded;
		return { value: norm, label: target.formatScalarValue(scalar) };
	}
	if (target instanceof UncertainDuration) {
		const grain = target.grain === 'day' ? 'day' : target.displayGrain;
		const d = new DurationDrop(buildDurationSpanFromScalar(scalar, grain), target.language);
		return { value: d, label: d.toString() };
	}
	const interval = snapTemporalInstantToInterval(scalar, target.grain, target.timeZone);
	const t = TemporalDrop.fromDateInterval(interval, target.timeZone, target.referenceTimeMs);
	return { value: t, label: t.toString() };
}

function formatRoundedDayMagnitude(
	rawDays: number,
	language: string,
): { readonly value: DurationDrop; readonly label: string } {
	const days =
		rawDays > 0 && rawDays < 0.05
			? Math.max(0.01, Math.round(rawDays * 100) / 100)
			: Math.round(rawDays * 10) / 10;
	const d = buildDayDurationDrop(days, language);
	return { value: d, label: d.toString() };
}

export function formatMagnitudeForDrop(
	target: AnyUncertainDrop,
	magnitudeScalar: number,
): { readonly value: unknown; readonly label: string } {
	const cleanScalar = magnitudeScalar > 0 ? magnitudeScalar : 0;
	if (target instanceof UncertainTemporalInterval) {
		if (target.grain !== 'day') {
			const d = new DurationDrop(
				buildDurationSpanFromScalar(cleanScalar, target.grain),
				target.language,
			);
			return { value: d, label: d.toString() };
		}
		return formatRoundedDayMagnitude(cleanScalar / MS_PER_DAY, target.language);
	}
	if (target instanceof UncertainDuration && target.grain === 'day') {
		return formatRoundedDayMagnitude(cleanScalar, target.language);
	}
	const base = formatOutcomeForDrop(target, cleanScalar);
	if (
		(target instanceof UncertainNumber || target instanceof UncertainNumericInterval) &&
		target.numberFormat?.filterSuffix.includes('sign: "always"')
	) {
		return { value: base.value, label: base.label.replace(/^\+/, '') };
	}
	return base;
}
