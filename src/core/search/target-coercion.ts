import type { AnyUncertainDrop } from '../uncertain/uncertain-drops';
import type { UncertainSeedTuple } from '../uncertain/qmc-shuffle';
import type { UncertainSpec } from '../uncertain/uncertain-spec';
import {
	fromBoolean2VL,
	reduceElementTruths4VL,
	type Truth4VL,
	type ValidTypedPropertyEntry,
} from './epistemic-4vl';
import type { CoercedHostPropertyTarget } from './host-reference';
import { parseFiniteJsonNumber } from './property-assessment';
import { compareDateIntervals, parseTemporalExpr } from './temporal';
import type { DateInterval, TypedPropertyValue } from './types';

export interface TemporalCoercionContext {
	readonly timeZone: string;
	readonly referenceTimeMs?: number | undefined;
}

export type RuntimeCoercibleOperand =
	| { readonly kind: 'number'; readonly value: number; readonly isPercent?: boolean }
	| { readonly kind: 'checkbox'; readonly value: boolean }
	| { readonly kind: 'temporal'; readonly interval: DateInterval; readonly raw: string }
	| { readonly kind: 'text'; readonly value: string }
	| {
			readonly kind: 'uncertain';
			readonly spec: UncertainSpec | null;
			readonly seedTuple: UncertainSeedTuple | null;
			readonly drop: AnyUncertainDrop | null;
			readonly raw: string;
	  };

export function compareNumbers(
	actual: number,
	op: '==' | '<' | '<=' | '>' | '>=',
	expected: number,
): boolean {
	switch (op) {
		case '==':
			return actual === expected;
		case '<':
			return actual < expected;
		case '<=':
			return actual <= expected;
		case '>':
			return actual > expected;
		case '>=':
			return actual >= expected;
	}
}

export function compareStrings(
	actual: string,
	op: '==' | '<' | '<=' | '>' | '>=' | 'contains',
	expected: string,
): boolean {
	switch (op) {
		case '==':
			return actual === expected;
		case '<':
			return actual < expected;
		case '<=':
			return actual <= expected;
		case '>':
			return actual > expected;
		case '>=':
			return actual >= expected;
		case 'contains':
			return expected.length > 0 && actual.includes(expected);
	}
}

export function stringifyValidEntryForTextOp(entry: ValidTypedPropertyEntry): string {
	switch (entry.kind) {
		case 'text':
			return entry.value;
		case 'number':
			return String(entry.value);
		case 'checkbox':
			return entry.value ? 'true' : 'false';
		case 'date':
		case 'datetime':
		case 'uncertain':
			return entry.raw.trim();
	}
}

export function stringifyRuntimeOperand(opnd: RuntimeCoercibleOperand): string {
	switch (opnd.kind) {
		case 'text':
			return opnd.value;
		case 'number':
			return String(opnd.value);
		case 'checkbox':
			return opnd.value ? 'true' : 'false';
		case 'temporal':
		case 'uncertain':
			return opnd.raw.trim();
	}
}

export function entryToRuntimeOperand(
	entry: ValidTypedPropertyEntry,
	seedTuple: UncertainSeedTuple | null = null,
): RuntimeCoercibleOperand {
	switch (entry.kind) {
		case 'number':
			return { kind: 'number', value: entry.value };
		case 'checkbox':
			return { kind: 'checkbox', value: entry.value };
		case 'date':
		case 'datetime':
			return { kind: 'temporal', interval: entry.interval, raw: entry.raw };
		case 'text':
			return { kind: 'text', value: entry.value };
		case 'uncertain':
			return {
				kind: 'uncertain',
				spec: entry.spec,
				seedTuple,
				drop: null,
				raw: entry.raw,
			};
	}
}

export function hostTargetToRuntimeOperand(
	target: Exclude<CoercedHostPropertyTarget, { readonly ok: false }>,
): RuntimeCoercibleOperand {
	switch (target.kind) {
		case 'number':
			return { kind: 'number', value: target.rhsNum };
		case 'checkbox':
			return { kind: 'checkbox', value: target.rhsBool };
		case 'temporal':
			return { kind: 'temporal', interval: target.rhsInterval, raw: target.rhsInterval.raw };
		case 'text':
			return { kind: 'text', value: target.rhsRaw };
		case 'uncertain':
			return {
				kind: 'uncertain',
				spec: target.spec,
				seedTuple: target.seedTuple,
				drop: null,
				raw: '~...~',
			};
	}
}

function evalTemporalPair(
	lInt: DateInterval,
	op: '==' | '<' | '<=' | '>' | '>=',
	rInt: DateInterval,
): 'TRUE' | 'FALSE' {
	return fromBoolean2VL(compareDateIntervals(lInt, op, rInt));
}

/**
 * Shared commutative target-coerced 4VL comparison across `@core/search` and Liquid 4VL predicates.
 * Temporal `==` checks exact start-and-end interval bound equality (`D.start === Q.start && D.end === Q.end`).
 */
export function compareRuntimeOperands4VL(
	op: '==' | '<' | '<=' | '>' | '>=' | 'contains',
	lhs: RuntimeCoercibleOperand,
	rhs: RuntimeCoercibleOperand,
	temporalCtx: TemporalCoercionContext,
	options?: {
		readonly arrayMembershipContains?: boolean;
	},
): Truth4VL {
	if (op === 'contains') {
		if (options?.arrayMembershipContains && rhs.kind !== 'text') {
			return compareRuntimeOperands4VL('==', lhs, rhs, temporalCtx, options);
		}
		const lhsStr = stringifyRuntimeOperand(lhs);
		const rhsStr = stringifyRuntimeOperand(rhs);
		return fromBoolean2VL(rhsStr.length > 0 && lhsStr.includes(rhsStr));
	}

	if (lhs.kind === 'number' && rhs.kind === 'number') {
		return fromBoolean2VL(compareNumbers(lhs.value, op, rhs.value));
	}
	if (lhs.kind === 'checkbox' && rhs.kind === 'checkbox') {
		return op === '==' ? fromBoolean2VL(lhs.value === rhs.value) : 'INVALID';
	}
	if (lhs.kind === 'temporal' && rhs.kind === 'temporal') {
		return evalTemporalPair(lhs.interval, op, rhs.interval);
	}
	if (lhs.kind === 'text' && rhs.kind === 'text') {
		return fromBoolean2VL(compareStrings(lhs.value, op, rhs.value));
	}

	if (lhs.kind === 'number' && rhs.kind === 'text') {
		const rNum = parseFiniteJsonNumber(rhs.value);
		return rNum === null ? 'INVALID' : fromBoolean2VL(compareNumbers(lhs.value, op, rNum));
	}
	if (lhs.kind === 'text' && rhs.kind === 'number') {
		const lNum = parseFiniteJsonNumber(lhs.value);
		return lNum === null ? 'INVALID' : fromBoolean2VL(compareNumbers(lNum, op, rhs.value));
	}

	if (lhs.kind === 'checkbox' && rhs.kind === 'text') {
		const rLower = rhs.value.trim().toLowerCase();
		if (rLower !== 'true' && rLower !== 'false') return 'INVALID';
		return op === '==' ? fromBoolean2VL(lhs.value === (rLower === 'true')) : 'INVALID';
	}
	if (lhs.kind === 'text' && rhs.kind === 'checkbox') {
		const lLower = lhs.value.trim().toLowerCase();
		if (lLower !== 'true' && lLower !== 'false') return 'INVALID';
		return op === '==' ? fromBoolean2VL((lLower === 'true') === rhs.value) : 'INVALID';
	}

	if (lhs.kind === 'temporal' && rhs.kind === 'text') {
		const parsed = parseTemporalExpr(rhs.value, {
			allowYearOnly: true,
			allowRelative: true,
			timeZone: temporalCtx.timeZone,
			referenceTimeMs: temporalCtx.referenceTimeMs,
		});
		return parsed.ok ? evalTemporalPair(lhs.interval, op, parsed.interval) : 'INVALID';
	}
	if (lhs.kind === 'text' && rhs.kind === 'temporal') {
		const parsed = parseTemporalExpr(lhs.value, {
			allowYearOnly: true,
			allowRelative: false,
			timeZone: temporalCtx.timeZone,
		});
		return parsed.ok ? evalTemporalPair(parsed.interval, op, rhs.interval) : 'INVALID';
	}

	if (lhs.kind === 'temporal' && rhs.kind === 'number') {
		if (!Number.isSafeInteger(rhs.value) || rhs.value < 1000 || rhs.value > 9999) {
			return 'INVALID';
		}
		const parsed = parseTemporalExpr(String(rhs.value), {
			allowYearOnly: true,
			allowRelative: false,
			timeZone: temporalCtx.timeZone,
		});
		return parsed.ok ? evalTemporalPair(lhs.interval, op, parsed.interval) : 'INVALID';
	}
	if (lhs.kind === 'number' && rhs.kind === 'temporal') {
		if (!Number.isSafeInteger(lhs.value) || lhs.value < 1000 || lhs.value > 9999) {
			return 'INVALID';
		}
		const parsed = parseTemporalExpr(String(lhs.value), {
			allowYearOnly: true,
			allowRelative: false,
			timeZone: temporalCtx.timeZone,
		});
		return parsed.ok ? evalTemporalPair(parsed.interval, op, rhs.interval) : 'INVALID';
	}

	return 'INVALID';
}

/**
 * Reduces `entries` on an Open-World property when per-entry comparisons return `Truth4VL`.
 */
export function reduceOpenWorldTruths4VL(
	entries: readonly TypedPropertyValue[],
	evalValidEntry: (entry: ValidTypedPropertyEntry) => Truth4VL,
): Truth4VL {
	const outcomes: Truth4VL[] = [];
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]!;
		if (entry.kind === 'null') {
			outcomes.push('VACUOUS');
		} else if (entry.kind === 'invalid') {
			outcomes.push('INVALID');
		} else {
			const res = evalValidEntry(entry);
			if (res === 'TRUE') return 'TRUE';
			outcomes.push(res);
		}
	}
	return reduceElementTruths4VL(outcomes);
}
