import {
	compareDurationSpans,
	compareRuntimeOperands4VL,
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRuntimeValueEpistemic,
	fromBoolean2VL,
	reduceElementTruths4VL,
	type EpistemicStateKeyword,
	type Truth4VL,
} from '@core/search';
import type { Context } from 'liquidjs';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import {
	liquidOperandTo4VLOutcomes,
	plainScalarTo4VLRuntimeOperand,
} from './liquid-4vl-arithmetic';
import {
	ClosedWorldValueCarrier,
	Computed4VLCarrier,
	OpenWorldPropertyCarrier,
} from './liquid-4vl-tokens';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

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
		val instanceof Computed4VLCarrier
	);
}

export function evalEpistemicCheck4VL(
	lhs: unknown,
	state: EpistemicStateKeyword,
	negated: boolean,
): 'TRUE' | 'FALSE' {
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

export function compareScalarValues4VL(
	op: '==' | '<' | '<=' | '>' | '>=' | 'contains',
	lhsScalar: unknown,
	rhsScalar: unknown,
	ctx?: Context,
	arrayMembershipContains = false,
): Truth4VL {
	if (
		lhsScalar === null ||
		lhsScalar === undefined ||
		lhsScalar === '' ||
		rhsScalar === null ||
		rhsScalar === undefined ||
		rhsScalar === ''
	) {
		return 'VACUOUS';
	}

	if (isDurationDropInstance(lhsScalar) || isDurationDropInstance(rhsScalar)) {
		if (
			op === 'contains' ||
			!isDurationDropInstance(lhsScalar) ||
			!isDurationDropInstance(rhsScalar)
		) {
			return 'INVALID';
		}
		const lSpan = coerceToDurationSpan(lhsScalar);
		const rSpan = coerceToDurationSpan(rhsScalar);
		if (!lSpan || !rSpan) return 'VACUOUS';
		const cmp = compareDurationSpans(lSpan, op, rSpan);
		return cmp === null ? 'VACUOUS' : fromBoolean2VL(cmp);
	}

	const lhsOpnd = plainScalarTo4VLRuntimeOperand(lhsScalar, ctx);
	const rhsOpnd = plainScalarTo4VLRuntimeOperand(rhsScalar, ctx);
	if (lhsOpnd === null || rhsOpnd === null) {
		return 'INVALID';
	}

	return compareRuntimeOperands4VL(op, lhsOpnd, rhsOpnd, readContextTemporalMeta(ctx), {
		arrayMembershipContains,
	});
}

export function compareOutcomeCarriers4VL(
	baseOp: '==' | '<' | '<=' | '>' | '>=' | 'contains',
	lhs: unknown,
	rhs: unknown,
	ctx?: Context,
): Truth4VL {
	const L = liquidOperandTo4VLOutcomes(lhs, ctx);
	const R = liquidOperandTo4VLOutcomes(rhs, ctx);
	const arrayMembershipContains =
		baseOp === 'contains' &&
		(L.closedWorld || (lhs instanceof OpenWorldPropertyCarrier && Array.isArray(lhs.rawValue)));

	if (L.outcomes.length === 0 || R.outcomes.length === 0) {
		const nonEmpty = L.outcomes.length === 0 ? R.outcomes : L.outcomes;
		if (nonEmpty.length > 0 && nonEmpty.every((o) => o.state === 'vacuous')) return 'VACUOUS';
		if (
			nonEmpty.length > 0 &&
			nonEmpty.every((o) => o.state === 'invalid' || o.state === 'vacuous')
		) {
			return 'INVALID';
		}
		return 'FALSE';
	}

	const temporalMeta = readContextTemporalMeta(ctx);
	const pairTruths: Truth4VL[] = [];
	for (let i = 0; i < L.outcomes.length; i++) {
		const lo = L.outcomes[i]!;
		for (let j = 0; j < R.outcomes.length; j++) {
			const ro = R.outcomes[j]!;
			if (lo.state === 'invalid' || ro.state === 'invalid') {
				pairTruths.push('INVALID');
			} else if (lo.state === 'vacuous' || ro.state === 'vacuous') {
				pairTruths.push('VACUOUS');
			} else if (lo.state !== 'value' || ro.state !== 'value') {
				pairTruths.push('INVALID');
			} else if (lo.value.kind === 'duration' || ro.value.kind === 'duration') {
				if (
					baseOp === 'contains' ||
					lo.value.kind !== 'duration' ||
					ro.value.kind !== 'duration'
				) {
					pairTruths.push('INVALID');
				} else {
					const cmp = compareDurationSpans(lo.value.span, baseOp, ro.value.span);
					if (cmp === null) pairTruths.push('VACUOUS');
					else if (cmp) return 'TRUE';
					else pairTruths.push('FALSE');
				}
			} else {
				const t = compareRuntimeOperands4VL(baseOp, lo.value, ro.value, temporalMeta, {
					arrayMembershipContains,
				});
				if (t === 'TRUE') return 'TRUE';
				pairTruths.push(t);
			}
		}
	}
	return reduceElementTruths4VL(pairTruths);
}
