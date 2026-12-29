import {
	DAYS_PER_QUARTER_MEAN,
	DAYS_PER_YEAR_MEAN,
	type DurationGrain,
	MEAN_MONTH_MS,
	MS_PER_DAY,
	MS_PER_HOUR,
	MS_PER_MINUTE,
	MS_PER_SECOND,
} from '../search/duration-algebra';
import { UNCERTAIN_SCENARIO_COUNT } from './uncertain-constants';
import { UncertainDuration, UncertainNumber } from './uncertain-continuous-drops';
import {
	snapTemporalInstantToInterval,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from './uncertain-interval-drops';
import {
	decodeUncertainSketch,
	packSamplesToSketchBase64,
	reconstructSamplesFromSketch,
} from './uncertain-sketch';
import type { UncertainDurationUnit, UncertainTemporalGrain } from './uncertain-spec';

export const UNCERTAIN_SKETCH_META_SYMBOL = Symbol.for('rhizome.uncertainSketchMeta');

export type CanonicalDistDomain =
	'number' | 'percent' | 'duration' | 'date' | 'datetime' | 'interval';

export type AcceptedDistDomain = CanonicalDistDomain | 'temporal' | 'numeric-interval';

export const ALLOWED_DIST_DOMAINS: ReadonlySet<string> = new Set<AcceptedDistDomain>([
	'number',
	'percent',
	'duration',
	'date',
	'datetime',
	'temporal',
	'interval',
	'numeric-interval',
]);

export const ALLOWED_DIST_DURATION_UNITS: ReadonlySet<string> = new Set<UncertainDurationUnit>([
	'y',
	'q',
	'mo',
	'w',
	'd',
	'h',
	'min',
	's',
	'ms',
]);

const DAYS_PER_MONTH_MEAN = MEAN_MONTH_MS / MS_PER_DAY;

const DAY_UNIT_FACTORS: Readonly<Partial<Record<UncertainDurationUnit, number>>> = Object.freeze({
	y: DAYS_PER_YEAR_MEAN,
	q: DAYS_PER_QUARTER_MEAN,
	mo: DAYS_PER_MONTH_MEAN,
	w: 7,
	d: 1,
});

const MS_UNIT_FACTORS: Readonly<Partial<Record<UncertainDurationUnit, number>>> = Object.freeze({
	h: MS_PER_HOUR,
	min: MS_PER_MINUTE,
	s: MS_PER_SECOND,
	ms: 1,
});

export interface UncertainSketchMeta {
	readonly base64: string;
	readonly domain: CanonicalDistDomain;
	readonly unit: UncertainDurationUnit | null;
}

export function resolveDurationSketchUnit(drop: UncertainDuration): UncertainDurationUnit {
	if (drop.grain === 'day') return 'd';
	const map: Readonly<Record<DurationGrain, UncertainDurationUnit>> = {
		day: 'd',
		minute: 'min',
		second: 's',
		ms: 'ms',
	};
	return map[drop.displayGrain] ?? 'min';
}

function grainWidthMs(grain: UncertainTemporalGrain): number {
	return grain === 'day'
		? MS_PER_DAY
		: grain === 'minute'
			? MS_PER_MINUTE
			: grain === 'second'
				? MS_PER_SECOND
				: 1;
}

function hasMultiGrainTemporalSpan(drop: UncertainTemporalInterval): boolean {
	const thresh = grainWidthMs(drop.grain) * 1.5;
	for (let i = 0; i < drop.startMs.length; i++) {
		if (drop.endMs[i]! - drop.startMs[i]! > thresh) return true;
	}
	return false;
}

export function encodeDropToSketchMeta(
	drop:
		UncertainNumber | UncertainDuration | UncertainTemporalInterval | UncertainNumericInterval,
): UncertainSketchMeta {
	const existing = (drop as unknown as Record<PropertyKey, unknown>)[
		UNCERTAIN_SKETCH_META_SYMBOL
	];
	if (existing && typeof existing === 'object' && 'base64' in existing) {
		return existing as UncertainSketchMeta;
	}
	if (drop instanceof UncertainNumber) {
		const domain: CanonicalDistDomain = drop.isPercent ? 'percent' : 'number';
		const base64 = packSamplesToSketchBase64(drop.samples, { isPercent: drop.isPercent });
		return Object.freeze({ base64, domain, unit: null });
	}
	if (drop instanceof UncertainDuration) {
		const unit = resolveDurationSketchUnit(drop);
		const subGrain: UncertainTemporalGrain =
			drop.grain === 'day'
				? 'day'
				: drop.displayGrain === 'ms' || drop.displayGrain === 'second'
					? drop.displayGrain
					: 'minute';
		const base64 = packSamplesToSketchBase64(drop.samples, { subGrain });
		return Object.freeze({ base64, domain: 'duration', unit });
	}
	if (drop instanceof UncertainTemporalInterval) {
		const domain: CanonicalDistDomain = drop.grain === 'day' ? 'date' : 'datetime';
		const multiSpan = hasMultiGrainTemporalSpan(drop);
		const base64 = packSamplesToSketchBase64(drop.startMs, {
			subGrain: drop.grain,
			...(multiSpan ? { intervalHighSamples: drop.endMs } : {}),
		});
		return Object.freeze({ base64, domain, unit: null });
	}
	const base64 = packSamplesToSketchBase64(drop.lowSamples, {
		isPercent: drop.isPercent,
		intervalHighSamples: drop.highSamples,
	});
	return Object.freeze({ base64, domain: 'interval', unit: null });
}

export function hydrateUncertainDropFromSketch(params: {
	readonly base64: string;
	readonly domain: AcceptedDistDomain;
	readonly unit: UncertainDurationUnit | null;
	readonly timeZone: string;
	readonly referenceTimeMs: number;
	readonly language: string;
}):
	| UncertainNumber
	| UncertainDuration
	| UncertainTemporalInterval
	| UncertainNumericInterval
	| null {
	const decoded = decodeUncertainSketch(params.base64);
	if (!decoded) return null;
	const samples = reconstructSamplesFromSketch(decoded);
	const attach = <T extends object>(
		drop: T,
		canonical: CanonicalDistDomain,
		unit: UncertainDurationUnit | null,
	): T => {
		Object.defineProperty(drop, UNCERTAIN_SKETCH_META_SYMBOL, {
			value: Object.freeze({ base64: params.base64, domain: canonical, unit }),
			enumerable: false,
		});
		return drop;
	};

	if (params.domain === 'number' || params.domain === 'percent') {
		const isPct = params.domain === 'percent' || decoded.isPercent;
		return attach(
			new UncertainNumber(samples, { isPercent: isPct }),
			isPct ? 'percent' : 'number',
			null,
		);
	}
	if (params.domain === 'duration') {
		const unit: UncertainDurationUnit =
			params.unit ?? (decoded.subGrain === 'day' ? 'd' : 'min');
		const dayFactor = DAY_UNIT_FACTORS[unit];
		const isDayUnit = dayFactor !== undefined;

		let grain: 'day' | 'ms';
		let rescaled = false;
		if (decoded.subGrain === 'day') {
			if (isDayUnit) {
				grain = 'day';
				if (dayFactor !== 1) {
					for (let i = 0; i < samples.length; i++) samples[i] = samples[i]! * dayFactor;
					rescaled = true;
				}
			} else {
				grain = 'ms';
				const msMult = MS_UNIT_FACTORS[unit] ?? MS_PER_MINUTE;
				for (let i = 0; i < samples.length; i++) samples[i] = samples[i]! * msMult;
				rescaled = true;
			}
		} else {
			// `subGrain !== 'day'` sketches store raw milliseconds from `UncertainDuration(samples, 'ms')`.
			if (isDayUnit) {
				grain = 'day';
				for (let i = 0; i < samples.length; i++) samples[i] = samples[i]! / MS_PER_DAY;
				rescaled = true;
			} else {
				grain = 'ms';
			}
		}

		const displayGrain: DurationGrain =
			grain === 'day' ? 'day' : unit === 's' ? 'second' : unit === 'ms' ? 'ms' : 'minute';
		const drop = new UncertainDuration(samples, grain, {
			displayGrain,
			language: params.language,
		});
		return rescaled ? drop : attach(drop, 'duration', unit);
	}
	if (params.domain === 'interval' || params.domain === 'numeric-interval') {
		const fullWidth = decoded.hasIntervalWidth ? decoded.auxNorm * decoded.span : 0;
		const lo = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		const hi = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
			const lowVal = Math.max(decoded.min, Math.min(decoded.max, samples[i]!));
			lo[i] = lowVal;
			hi[i] = Math.min(decoded.max, Math.max(lowVal, lowVal + fullWidth));
		}
		return attach(
			new UncertainNumericInterval(lo, hi, { isPercent: decoded.isPercent }),
			'interval',
			null,
		);
	}
	const grain: UncertainTemporalGrain =
		params.domain === 'date'
			? 'day'
			: params.domain === 'datetime' && decoded.subGrain === 'day'
				? 'minute'
				: decoded.subGrain;
	const extraWidthMs = decoded.hasIntervalWidth ? decoded.auxNorm * decoded.span : 0;
	const startMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	const endMs = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		const snappedStart = snapTemporalInstantToInterval(samples[i]!, grain, params.timeZone);
		startMs[i] = snappedStart.start;
		if (extraWidthMs > 0) {
			const rawHi = Math.min(decoded.max, samples[i]! + extraWidthMs);
			const snappedEnd = snapTemporalInstantToInterval(rawHi, grain, params.timeZone);
			endMs[i] = Math.max(snappedStart.end, snappedEnd.start);
		} else {
			endMs[i] = snappedStart.end;
		}
	}
	return attach(
		new UncertainTemporalInterval({
			startMs,
			endMs,
			grain,
			timeZone: params.timeZone,
			referenceTimeMs: params.referenceTimeMs,
			language: params.language,
		}),
		grain === 'day' ? 'date' : 'datetime',
		null,
	);
}
