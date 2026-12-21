import { isAnyUncertainDrop } from '@core/uncertain';
import { createNumericInterval, type NumericInterval } from './comparison-operator';
import type { DurationSpanValue } from './duration-algebra';
import {
	formatCanonicalExportPath,
	isStrictExportPathPrefix,
	parseExportPathString,
} from './export-path-schema';
import { type DecodedImportReference, decodeImportReference } from './import-reference-ast';
import type { ScalarOutcome } from './scalar-expr-plan';
import { parseTemporalExpr } from './temporal';
import type { DateInterval, ObsidianPropertyType, ResolvedEngineConfig } from './types';

export { type DecodedImportReference, decodeImportReference };

export type QueryImportBinding =
	| {
			readonly status: 'value';
			readonly value: unknown;
			readonly ownerPath?: string | null | undefined;
			readonly ownerLine?: number | null | undefined;
	  }
	| {
			readonly status: 'conflict';
			readonly kind: 'clash' | 'cycle';
			readonly issue: string;
	  };

export type QueryImportsMap = ReadonlyMap<string, QueryImportBinding>;

function extractDateIntervalLike(val: object): DateInterval | null {
	const maybeDrop = val as { toDateInterval?: () => DateInterval };
	if (typeof maybeDrop.toDateInterval === 'function') return maybeDrop.toDateInterval();
	const cand = val as Partial<DateInterval>;
	return typeof cand.start === 'number' &&
		typeof cand.end === 'number' &&
		typeof cand.grain === 'string'
		? (cand as DateInterval)
		: null;
}

function extractDurationSpanLike(val: object): DurationSpanValue | null {
	const maybeDrop = val as { toDurationSpan?: () => DurationSpanValue };
	if (typeof maybeDrop.toDurationSpan === 'function') return maybeDrop.toDurationSpan();
	const cand = val as Partial<DurationSpanValue>;
	return cand.grain === 'day' || cand.grain === 'ms' ? (cand as DurationSpanValue) : null;
}

function extractNumericIntervalLike(val: object): NumericInterval | null {
	const maybeDrop = val as { toNumericInterval?: () => NumericInterval };
	if (typeof maybeDrop.toNumericInterval === 'function') return maybeDrop.toNumericInterval();
	const cand = val as { low?: unknown; high?: unknown; raw?: unknown };
	if (
		typeof cand.low === 'number' &&
		typeof cand.high === 'number' &&
		Number.isFinite(cand.low) &&
		Number.isFinite(cand.high) &&
		cand.low <= cand.high
	) {
		return createNumericInterval(
			cand.low,
			cand.high,
			typeof cand.raw === 'string' ? cand.raw : undefined,
		);
	}
	return null;
}

function coerceSingleExportedScalar(
	raw: unknown,
	expectedPropType: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
): ScalarOutcome {
	if (raw === null || raw === undefined || raw === '') return { state: 'vacuous' };
	if (typeof raw === 'boolean') {
		return { state: 'value', value: { kind: 'checkbox', value: raw } };
	}
	if (typeof raw === 'number') {
		return Number.isFinite(raw)
			? { state: 'value', value: { kind: 'number', value: raw === 0 ? 0 : raw } }
			: { state: 'invalid' };
	}
	if (typeof raw === 'string') {
		if (expectedPropType === 'date' || expectedPropType === 'datetime') {
			const parsed = parseTemporalExpr(raw, {
				allowYearOnly: false,
				allowRelative: false,
				timeZone: resolvedConfig.timeZone,
				referenceTimeMs,
			});
			if (parsed.ok) {
				return {
					state: 'value',
					value: { kind: 'temporal', interval: parsed.interval, raw },
				};
			}
		}
		return { state: 'value', value: { kind: 'text', value: raw } };
	}
	if (isAnyUncertainDrop(raw)) {
		return {
			state: 'value',
			value: { kind: 'uncertain', spec: null, seedTuple: null, drop: raw, raw: String(raw) },
		};
	}
	if (typeof raw === 'object') {
		const maybeInvalid = raw as { conflict?: { kind?: unknown } };
		if (maybeInvalid.conflict && typeof maybeInvalid.conflict === 'object') {
			return { state: 'invalid' };
		}
		const dt = extractDateIntervalLike(raw);
		if (dt) return { state: 'value', value: { kind: 'temporal', interval: dt, raw: dt.raw } };
		const dur = extractDurationSpanLike(raw);
		if (dur) {
			const durToStr = (raw as { toString?: () => string }).toString;
			const durRaw =
				typeof durToStr === 'function' && durToStr !== Object.prototype.toString
					? durToStr.call(raw)
					: '';
			return { state: 'value', value: { kind: 'duration', span: dur, raw: durRaw } };
		}
		const numInt = extractNumericIntervalLike(raw);
		if (numInt) {
			return {
				state: 'value',
				value: {
					kind: 'numeric_interval',
					interval: numInt,
					raw: numInt.raw ?? `${String(numInt.low)}..${String(numInt.high)}`,
				},
			};
		}
	}
	return { state: 'invalid' };
}

export interface ResolvedQueryImportPlan {
	readonly outcomes: readonly ScalarOutcome[];
	readonly isCollection: boolean;
	readonly closedWorldSubject: boolean;
	readonly isExplicitSet: boolean;
}

export function resolveQueryImportOutcomes(
	segments: readonly string[],
	expectedPropType: ObsidianPropertyType | null,
	imports: QueryImportsMap | undefined,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
): ResolvedQueryImportPlan {
	if (!imports || imports.size === 0 || segments.length === 0) {
		return {
			outcomes: [{ state: 'vacuous' }],
			isCollection: false,
			closedWorldSubject: false,
			isExplicitSet: false,
		};
	}
	for (let k = 1; k <= segments.length; k++) {
		const hit = imports.get(formatCanonicalExportPath(segments.slice(0, k)));
		if (hit?.status === 'conflict') {
			return {
				outcomes: [{ state: 'invalid' }],
				isCollection: false,
				closedWorldSubject: false,
				isExplicitSet: false,
			};
		}
	}
	const canonicalKey = formatCanonicalExportPath(segments);
	const exact = imports.get(canonicalKey);
	if (exact?.status === 'value') {
		const val = exact.value;
		if (Array.isArray(val)) {
			const elemOutcomes: ScalarOutcome[] = [];
			for (const item of val as readonly unknown[]) {
				const coerced = coerceSingleExportedScalar(
					item,
					expectedPropType,
					resolvedConfig,
					referenceTimeMs,
				);
				if (coerced.state !== 'vacuous') elemOutcomes.push(coerced);
			}
			return {
				outcomes: elemOutcomes,
				isCollection: true,
				closedWorldSubject: true,
				isExplicitSet: true,
			};
		}
		return {
			outcomes: [
				coerceSingleExportedScalar(val, expectedPropType, resolvedConfig, referenceTimeMs),
			],
			isCollection: false,
			closedWorldSubject: false,
			isExplicitSet: false,
		};
	}
	for (const key of imports.keys()) {
		const candSegs = parseExportPathString(key);
		if (candSegs && isStrictExportPathPrefix(segments, candSegs)) {
			return {
				outcomes: [{ state: 'invalid' }],
				isCollection: false,
				closedWorldSubject: false,
				isExplicitSet: false,
			};
		}
	}
	return {
		outcomes: [{ state: 'vacuous' }],
		isCollection: false,
		closedWorldSubject: false,
		isExplicitSet: false,
	};
}
