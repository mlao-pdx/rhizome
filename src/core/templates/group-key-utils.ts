import {
	FORBIDDEN_KEYS,
	isVacuousOccurrence,
	parseSingleTemporalAtom,
	parseTemporalExpr,
} from '@core/search';
import { isAnyUncertainDrop } from '@core/uncertain';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import { isPlainRecord } from './projection-evaluator';
import {
	finestDisplayGrain,
	normalizeRelativeTemporalString,
	parseFiniteRangeNumber,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import { GROUP_BY_BUCKET_SYMBOL } from './types';
import type { GroupByBucket } from './group-filter';

const GROUP_BY_BUCKET_CORE_KEYS: ReadonlySet<string> = new Set(['name', 'items', 'size', 'groups']);
const TEMPORAL_START_CHAR_RE = /^[0-9@tTyYlLnN+-]/;
export const BARE_UNSIGNED_YEAR_RE = /^\d{4}$/;

export function throwUncertainCategoricalKeyError(filterLabel: string): never {
	const err = new Error(
		`Uncertain value cannot be used as a discrete key in '${filterLabel}'.`,
	) as Error & { hint?: string };
	err.hint = 'Group/pivot keys must be crisp values; summarize with .p50 or .mean first.';
	throw err;
}

export function assertCrispCategoricalKey(val: unknown, filterLabel: string): void {
	const u = unwrapLiquidValue(val);
	if (isAnyUncertainDrop(u)) {
		throwUncertainCategoricalKeyError(filterLabel);
	}
	if (Array.isArray(u)) {
		for (let i = 0; i < u.length; i++) {
			assertCrispCategoricalKey(u[i], filterLabel);
		}
	}
}

export function isGroupByBucket(val: unknown): val is GroupByBucket {
	const u = unwrapLiquidValue(val);
	if (!isPlainRecord(u)) return false;

	if (
		!Object.prototype.hasOwnProperty.call(u, 'name') ||
		!Object.prototype.hasOwnProperty.call(u, 'items') ||
		!Object.prototype.hasOwnProperty.call(u, 'size')
	) {
		return false;
	}
	const items = unwrapLiquidValue(u.items);
	const size = unwrapLiquidValue(u.size);
	const groups = Object.prototype.hasOwnProperty.call(u, 'groups')
		? unwrapLiquidValue(u.groups)
		: undefined;
	const hasValidCoreFields =
		Array.isArray(items) &&
		typeof size === 'number' &&
		Number.isFinite(size) &&
		(groups === undefined || Array.isArray(groups));
	if (!hasValidCoreFields) {
		return false;
	}

	if ((u as Record<PropertyKey, unknown>)[GROUP_BY_BUCKET_SYMBOL] === true) {
		return true;
	}

	const ownKeys = Object.keys(u).filter((k) => !FORBIDDEN_KEYS.has(k));
	if (ownKeys.length < 3 || ownKeys.length > 4) return false;
	for (const k of ownKeys) {
		if (!GROUP_BY_BUCKET_CORE_KEYS.has(k)) return false;
	}
	return true;
}

export function isVacuousSortOrGroupValue(val: unknown): boolean {
	const u = unwrapLiquidValue(val);
	if (isVacuousOccurrence(u)) {
		return true;
	}
	if (Array.isArray(u)) {
		return u.every((el) => isVacuousSortOrGroupValue(el));
	}
	if (isPlainRecord(u)) {
		for (const key of Object.keys(u)) {
			if (!FORBIDDEN_KEYS.has(key)) {
				return false;
			}
		}
		return true;
	}
	return false;
}

export function coerceToTemporalGroupDrop(
	val: unknown,
	timeZone: string,
	referenceTimeMs: number,
	allowBareYearString = true,
): TemporalDrop | null {
	const u = unwrapLiquidValue(val);
	if (u instanceof TemporalDrop) return u;
	if (typeof u === 'string') {
		const trimmed = u.trim();
		if (trimmed.length === 0 || !TEMPORAL_START_CHAR_RE.test(trimmed)) return null;
		if (parseFiniteRangeNumber(trimmed) !== null) {
			if (!allowBareYearString || !BARE_UNSIGNED_YEAR_RE.test(trimmed)) {
				return null;
			}
		}
		const normalized = normalizeRelativeTemporalString(trimmed);
		const rangeParts = normalized.split('..');
		if (rangeParts.length === 2) {
			const leftRaw = rangeParts[0]?.trim() ?? '';
			const rightRaw = rangeParts[1]?.trim() ?? '';
			if (!leftRaw || !rightRaw) return null;
			const parseOpts = {
				allowYearOnly: true,
				allowRelative: true,
				timeZone,
				referenceTimeMs,
			};
			const leftRes = parseSingleTemporalAtom(leftRaw, parseOpts);
			if (!leftRes.ok) return null;
			const rightRes = parseSingleTemporalAtom(rightRaw, parseOpts);
			if (!rightRes.ok) return null;
			const leftDrop = TemporalDrop.fromDateInterval(
				leftRes.interval,
				timeZone,
				referenceTimeMs,
			);
			const rightDrop = TemporalDrop.fromDateInterval(
				rightRes.interval,
				timeZone,
				referenceTimeMs,
			);
			if (leftDrop.start >= rightDrop.end) return null;
			return new TemporalDrop({
				start: leftDrop.start,
				end: rightDrop.end,
				grain: finestDisplayGrain(leftDrop.grain, rightDrop.grain),
				isRange: true,
				timeZone,
				referenceTimeMs,
				raw: trimmed,
			});
		}

		const parsed = parseTemporalExpr(normalized, {
			allowYearOnly: allowBareYearString,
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

export function canonicalRhizomeValueKey(
	val: unknown,
	timeZone: string,
	referenceTimeMs: number,
	filterLabel = '| group',
): string {
	const u = unwrapLiquidValue(val);
	if (isAnyUncertainDrop(u)) {
		throwUncertainCategoricalKeyError(filterLabel);
	}
	if (isVacuousSortOrGroupValue(u)) return 'v:null';
	if (typeof u === 'boolean') return `b:${String(u)}`;
	if (typeof u === 'number') return `n:${String(u === 0 ? 0 : u)}`;
	if (isDurationDropInstance(u)) {
		const span = coerceToDurationSpan(u);
		if (span) {
			return `d:${String(span.months)}:${String(span.days)}:${String(span.ms)}:${span.grain}`;
		}
	}
	if (u instanceof TemporalDrop) {
		return `t:${u.grain}:${String(u.start)}:${String(u.end)}`;
	}
	if (typeof u === 'string') {
		const temporalDrop = coerceToTemporalGroupDrop(u, timeZone, referenceTimeMs, false);
		if (temporalDrop) {
			return `t:${temporalDrop.grain}:${String(temporalDrop.start)}:${String(temporalDrop.end)}`;
		}
		return `s:${JSON.stringify(u)}`;
	}
	if (Array.isArray(u)) {
		const parts = u.map((el) => {
			const encoded = canonicalRhizomeValueKey(el, timeZone, referenceTimeMs, filterLabel);
			return `${String(encoded.length)}:${encoded}`;
		});
		return `a:[${parts.join(',')}]`;
	}
	if (isPlainRecord(u)) {
		const keys = Object.keys(u)
			.filter((k) => !FORBIDDEN_KEYS.has(k))
			.sort();
		const pairs = keys.map(
			(k) =>
				`${JSON.stringify(k)}:${canonicalRhizomeValueKey(u[k], timeZone, referenceTimeMs, filterLabel)}`,
		);
		return `o:{${pairs.join(',')}}`;
	}
	return `x:${typeof u}`;
}
