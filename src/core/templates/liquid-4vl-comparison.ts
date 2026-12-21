import {
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRuntimeValueEpistemic,
	fromBoolean2VL,
	type EpistemicStateKeyword,
} from '@core/search';
import { isExportInvalidSentinel } from './export-conflict-sentinel';
import {
	ClosedWorldValueCarrier,
	Computed4VLCarrier,
	OpenWorldPropertyCarrier,
} from './liquid-4vl-tokens';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';

export function isVacuous4VLValue(val: unknown): boolean {
	return (
		val === null || val === undefined || val === '' || (Array.isArray(val) && val.length === 0)
	);
}

export function stringifyPlainValueForRegex(val: unknown): string | null {
	if (val instanceof TemporalDrop) return val.raw.trim();
	if (typeof val === 'string') return val;
	if (typeof val === 'number' && Number.isFinite(val)) return String(val === 0 ? 0 : val);
	if (typeof val === 'boolean') return val ? 'true' : 'false';
	return null;
}

export function has4VLCarrier(val: unknown): boolean {
	return (
		val instanceof OpenWorldPropertyCarrier ||
		val instanceof ClosedWorldValueCarrier ||
		val instanceof Computed4VLCarrier ||
		isExportInvalidSentinel(val)
	);
}

export function evalEpistemicCheck4VL(
	lhs: unknown,
	state: EpistemicStateKeyword,
	negated: boolean,
): 'TRUE' | 'FALSE' {
	if (isExportInvalidSentinel(lhs)) {
		const res = state === 'present' || state === 'invalid';
		return fromBoolean2VL(negated ? !res : res);
	}
	if (lhs instanceof OpenWorldPropertyCarrier) {
		return evalOpenWorldEpistemic(lhs.hasOccurrence, lhs.entries, state, negated);
	}
	if (lhs instanceof ClosedWorldValueCarrier) {
		if (lhs.isCollection && Array.isArray(lhs.rawValue)) {
			return evalClosedWorldCollectionEpistemic(lhs.rawValue.length, state, negated);
		}
		return evalRuntimeValueEpistemic(lhs.rawValue, lhs.keyPresent, state, negated);
	}
	if (lhs instanceof Computed4VLCarrier) {
		const hasValue = lhs.outcomes.some((o) => o.state === 'value');
		const hasInvalid = lhs.outcomes.some((o) => o.state === 'invalid');
		let res: boolean;
		switch (state) {
			case 'null':
			case 'missing':
				res = !hasValue && !hasInvalid;
				break;
			case 'present':
				res = hasValue || hasInvalid;
				break;
			case 'valid':
				res = hasValue;
				break;
			case 'invalid':
				res = !hasValue && hasInvalid;
				break;
		}
		return fromBoolean2VL(negated ? !res : res);
	}
	const u = unwrapLiquidValue(lhs);
	return evalRuntimeValueEpistemic(u, lhs !== undefined, state, negated);
}
