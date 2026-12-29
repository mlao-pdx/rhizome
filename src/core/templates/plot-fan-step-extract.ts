import {
	type DurationGrain,
	FORBIDDEN_KEYS,
	MS_PER_DAY,
	parseSingleTemporalAtom,
	toMeanDurationMs,
} from '@core/search';
import {
	type FanSketchDomain,
	isAnyUncertainDrop,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	type UncertainNumberFormatDescriptor,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import { coerceToDurationSpan, DurationDrop, isDurationDropInstance } from './duration-drop';
import { normalizeRelativeTemporalString, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { PercentScalarCarrier } from './uncertain-seed-state';

export interface RawExtractedStep {
	readonly xLabel: string;
	readonly xScalar: number | null;
	readonly domain: FanSketchDomain;
	readonly durationGrain: 'day' | 'ms';
	readonly durationDisplayGrain: DurationGrain;
	readonly temporalGrain: 'day' | 'minute' | 'second' | 'ms';
	readonly numberFormat: UncertainNumberFormatDescriptor | null;
	readonly p5: number;
	readonly p25: number;
	readonly p50: number;
	readonly p75: number;
	readonly p95: number;
	readonly singleItemDrop:
		| UncertainNumber
		| UncertainDuration
		| UncertainTemporalInterval
		| UncertainNumericInterval
		| null;
}

export function autoResolveRecordUncertainValue(rec: Record<string, unknown>): unknown {
	const candidateKeys: string[] = [];
	for (const key of Object.keys(rec)) {
		if (FORBIDDEN_KEYS.has(key)) continue;
		const v = rec[key];
		if (
			v instanceof UncertainNumber ||
			v instanceof UncertainDuration ||
			v instanceof UncertainTemporalInterval ||
			v instanceof UncertainNumericInterval
		) {
			candidateKeys.push(key);
		}
	}
	if (candidateKeys.length === 1) return rec[candidateKeys[0]!];
	const err = new Error(
		candidateKeys.length === 0
			? "Sequence item in '| plot' has no uncertain field to chart automatically."
			: `Sequence item in '| plot' has multiple uncertain fields (${candidateKeys.map((k) => `'.${k}'`).join(', ')}); cannot infer which field to plot.`,
	) as Error & { hint?: string };
	err.hint =
		candidateKeys.length > 1
			? `Pass 'y: .${candidateKeys[0]!}' to choose which field '| plot' charts.`
			: "Pass 'y: <expr>' (for example, 'y: .balance') to specify the Y-axis value on each step.";
	throw err;
}

function normalizeSingleLineLabel(raw: string): string {
	let out = '';
	for (let i = 0; i < raw.length; i++) {
		const c = raw.charCodeAt(i);
		out += c <= 0x1f || c === 0x7f ? ' ' : raw[i]!;
	}
	return out.trim() || ' ';
}

export function formatStepXLabelAndScalar(
	rawX: unknown,
	stepOneBased: number,
): { readonly xLabel: string; readonly xScalar: number | null } {
	const ux = unwrapLiquidValue(rawX);
	if (ux === null || ux === undefined || ux === '') {
		return { xLabel: String(stepOneBased), xScalar: null };
	}
	if (ux instanceof TemporalDrop) {
		return { xLabel: ux.toString(), xScalar: ux.toDateInterval().start };
	}
	if (ux instanceof DurationDrop) {
		return { xLabel: ux.toString(), xScalar: toMeanDurationMs(ux.span) };
	}
	if (typeof ux === 'number' && Number.isFinite(ux)) {
		return { xLabel: String(ux), xScalar: ux };
	}
	if (typeof ux === 'string' || typeof ux === 'boolean') {
		return { xLabel: normalizeSingleLineLabel(String(ux)), xScalar: null };
	}
	return { xLabel: String(stepOneBased), xScalar: null };
}

function inferCrispTemporalGrain(rawIso: string): 'day' | 'minute' | 'second' | 'ms' {
	if (!rawIso.includes('T') && !rawIso.includes('t')) return 'day';
	if (/\.\d+/.test(rawIso)) return 'ms';
	if (/T\d{2}:\d{2}:\d{2}/i.test(rawIso)) return 'second';
	return 'minute';
}

function makeScalarStep(
	xLabel: string,
	xScalar: number | null,
	domain: FanSketchDomain,
	v: number,
	durationGrain: 'day' | 'ms' = 'day',
	durationDisplayGrain: DurationGrain = 'day',
	temporalGrain: 'day' | 'minute' | 'second' | 'ms' = 'day',
): RawExtractedStep {
	return {
		xLabel,
		xScalar,
		domain,
		durationGrain,
		durationDisplayGrain,
		temporalGrain,
		numberFormat: null,
		p5: v,
		p25: v,
		p50: v,
		p75: v,
		p95: v,
		singleItemDrop: null,
	};
}

export function extractStepQuantiles(
	rawY: unknown,
	xLabel: string,
	xScalar: number | null,
	timeZone: string,
	referenceTimeMs: number,
): RawExtractedStep | null {
	if (rawY instanceof PercentScalarCarrier) {
		return makeScalarStep(xLabel, xScalar, 'percent', rawY.numericValue);
	}
	const u = isAnyUncertainDrop(rawY) ? rawY : unwrapLiquidValue(rawY);
	if (u === null || u === undefined || u === '') return null;
	if (u instanceof UncertainBoolean) {
		const err = new Error(
			"Sequence '| plot' requires numeric, percentage, duration, or date/time values; yes/no uncertain comparisons cannot be plotted as a continuous fan band.",
		) as Error & { hint?: string };
		err.hint =
			'Plot a single uncertain comparison directly, or map steps to a numeric/duration metric.';
		throw err;
	}
	if (u instanceof UncertainNumber) {
		return {
			xLabel,
			xScalar,
			domain: u.isPercent ? 'percent' : 'number',
			durationGrain: 'day',
			durationDisplayGrain: 'day',
			temporalGrain: 'day',
			numberFormat: u.numberFormat,
			p5: u.p5,
			p25: u.p25,
			p50: u.p50,
			p75: u.p75,
			p95: u.p95,
			singleItemDrop: u,
		};
	}
	if (u instanceof UncertainNumericInterval) {
		return {
			xLabel,
			xScalar,
			domain: u.isPercent ? 'percent' : 'number',
			durationGrain: 'day',
			durationDisplayGrain: 'day',
			temporalGrain: 'day',
			numberFormat: u.numberFormat,
			p5: u.start.p5,
			p25: 0.5 * (u.start.p25 + u.end.p25),
			p50: 0.5 * (u.start.p50 + u.end.p50),
			p75: 0.5 * (u.start.p75 + u.end.p75),
			p95: u.end.p95,
			singleItemDrop: u,
		};
	}
	if (u instanceof UncertainDuration) {
		return {
			xLabel,
			xScalar,
			domain: 'duration',
			durationGrain: u.grain,
			durationDisplayGrain: u.displayGrain,
			temporalGrain: 'day',
			numberFormat: null,
			p5: u.p5Scalar,
			p25: u.p25Scalar,
			p50: u.p50Scalar,
			p75: u.p75Scalar,
			p95: u.p95Scalar,
			singleItemDrop: u,
		};
	}
	if (u instanceof UncertainTemporalInterval) {
		return {
			xLabel,
			xScalar,
			domain: 'temporal',
			durationGrain: 'day',
			durationDisplayGrain: 'day',
			temporalGrain: u.grain,
			numberFormat: null,
			p5: u.p5StartMs,
			p25: u.p25StartMs,
			p50: u.p50StartMs,
			p75: u.p75StartMs,
			p95: u.p95StartMs,
			singleItemDrop: u,
		};
	}
	if (typeof u === 'number' && Number.isFinite(u)) {
		return makeScalarStep(xLabel, xScalar, 'number', u);
	}
	if (isDurationDropInstance(u)) {
		const sp = coerceToDurationSpan(u);
		if (!sp) return null;
		const grain: 'day' | 'ms' = sp.grain === 'day' ? 'day' : 'ms';
		const v = grain === 'day' ? toMeanDurationMs(sp) / MS_PER_DAY : toMeanDurationMs(sp);
		return makeScalarStep(xLabel, xScalar, 'duration', v, grain, sp.grain);
	}
	if (u instanceof TemporalDrop) {
		const iv = u.toDateInterval();
		const tg = inferCrispTemporalGrain(u.toString());
		return makeScalarStep(xLabel, xScalar, 'temporal', iv.start, 'day', 'day', tg);
	}
	if (typeof u === 'string') {
		const parsed = parseSingleTemporalAtom(normalizeRelativeTemporalString(u.trim()), {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		if (parsed.ok) {
			const tg = inferCrispTemporalGrain(parsed.interval.raw);
			return makeScalarStep(
				xLabel,
				xScalar,
				'temporal',
				parsed.interval.start,
				'day',
				'day',
				tg,
			);
		}
	}
	const desc =
		typeof u === 'string' || typeof u === 'number' || typeof u === 'boolean'
			? String(u)
			: typeof u;
	throw new Error(`Unsupported Y-axis value '${desc}' in sequence '| plot'.`);
}
