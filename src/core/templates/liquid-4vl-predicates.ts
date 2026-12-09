import {
	and4VL,
	compareDurationSpans,
	compareRuntimeOperands4VL,
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRuntimeValueEpistemic,
	fromBoolean2VL,
	isEpistemicStateKeyword,
	not4VL,
	or4VL,
	reduceElementTruths4VL,
	reduceOpenWorldEntries4VL,
	stringifyRuntimeOperand,
	stringifyValidEntryForTextOp,
	type EpistemicStateKeyword,
	type Truth4VL,
} from '@core/search';
import { Drop, type Context } from 'liquidjs';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import {
	liquidOperandTo4VLOutcomes,
	plainScalarTo4VLRuntimeOperand,
} from './liquid-4vl-arithmetic';
import {
	ClosedWorldValueCarrier,
	Computed4VLCarrier,
	is4VLPredicateMode,
	OpenWorldPropertyCarrier,
	Truth4VLDrop,
	unwrapPredicateCarrier,
} from './liquid-4vl-tokens';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

export * from './liquid-4vl-tokens';

function isVacuous4VLValue(val: unknown): boolean {
	return (
		val === null || val === undefined || val === '' || (Array.isArray(val) && val.length === 0)
	);
}

export function coerceResultToTruth4VL(val: unknown): Truth4VL {
	if (val instanceof Truth4VLDrop) return val.truth;
	if (val instanceof OpenWorldPropertyCarrier) {
		return reduceOpenWorldEntries4VL(val.entries, (e) =>
			e.kind === 'checkbox' ? e.value === true : true,
		);
	}
	if (val instanceof ClosedWorldValueCarrier) {
		if (val.isCollection && Array.isArray(val.rawValue)) {
			return fromBoolean2VL(val.rawValue.length > 0);
		}
		return fromBoolean2VL(val.rawValue !== false && !isVacuous4VLValue(val.rawValue));
	}
	if (val instanceof Computed4VLCarrier) {
		if (val.outcomes.length === 0) return val.closedWorld ? 'FALSE' : 'VACUOUS';
		const truths: Truth4VL[] = [];
		for (const o of val.outcomes) {
			if (o.state === 'vacuous' || o.state === 'host_vacuous' || o.state === 'query_empty') {
				truths.push('VACUOUS');
			} else if (o.state === 'invalid') {
				truths.push('INVALID');
			} else {
				truths.push(o.value.kind === 'checkbox' ? fromBoolean2VL(o.value.value) : 'TRUE');
			}
		}
		return reduceElementTruths4VL(truths);
	}
	const u = unwrapLiquidValue(val);
	if (typeof u === 'boolean') return fromBoolean2VL(u);
	if (isVacuous4VLValue(u)) return 'VACUOUS';
	return 'TRUE';
}

function wrapTruthResult(truth: Truth4VL, ctx?: Context): Truth4VLDrop | boolean {
	return is4VLPredicateMode(ctx) ? new Truth4VLDrop(truth) : truth === 'TRUE';
}

function stringifyPlainValueForRegex(val: unknown): string | null {
	if (val instanceof TemporalDrop) return val.raw.trim();
	if (typeof val === 'string') return val;
	if (typeof val === 'number' && Number.isFinite(val)) return String(val === 0 ? 0 : val);
	if (typeof val === 'boolean') return val ? 'true' : 'false';
	return null;
}

function compareScalarValues4VL(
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

function evalEpistemicCheck4VL(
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

function isStandardLiquidTruthy(val: unknown): boolean {
	if (val instanceof Truth4VLDrop) return val.truth === 'TRUE';
	const u = unwrapLiquidValue(unwrapPredicateCarrier(val));
	return u !== false && u !== null && u !== undefined;
}

function has4VLCarrier(val: unknown): boolean {
	return (
		val instanceof OpenWorldPropertyCarrier ||
		val instanceof ClosedWorldValueCarrier ||
		val instanceof Computed4VLCarrier
	);
}

function compareOutcomeCarriers4VL(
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

export function evalLiquidUnaryNot(val: unknown, ctx?: Context): Truth4VLDrop | boolean {
	if (!is4VLPredicateMode(ctx)) {
		return !isStandardLiquidTruthy(val);
	}
	return new Truth4VLDrop(not4VL(coerceResultToTruth4VL(val)));
}

export function evalLiquidBinaryOperator(
	op: 'and' | 'or' | 'is' | 'matches' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'contains',
	lhs: unknown,
	rhs: unknown,
	ctx?: Context,
): Truth4VLDrop | boolean {
	if (op === 'and') {
		if (!is4VLPredicateMode(ctx)) {
			return isStandardLiquidTruthy(lhs) && isStandardLiquidTruthy(rhs);
		}
		return new Truth4VLDrop(and4VL(coerceResultToTruth4VL(lhs), coerceResultToTruth4VL(rhs)));
	}
	if (op === 'or') {
		if (!is4VLPredicateMode(ctx)) {
			return isStandardLiquidTruthy(lhs) || isStandardLiquidTruthy(rhs);
		}
		return new Truth4VLDrop(or4VL(coerceResultToTruth4VL(lhs), coerceResultToTruth4VL(rhs)));
	}
	if (op === 'is') {
		const spec = rhs as { state: EpistemicStateKeyword; negated: boolean } | undefined;
		if (!spec || !isEpistemicStateKeyword(spec.state)) {
			return wrapTruthResult('FALSE', ctx);
		}
		return wrapTruthResult(evalEpistemicCheck4VL(lhs, spec.state, spec.negated), ctx);
	}

	const uRhs = rhs instanceof RegExp ? rhs : unwrapLiquidValue(unwrapPredicateCarrier(rhs));
	const uLhs = unwrapLiquidValue(unwrapPredicateCarrier(lhs));

	if (op === 'matches') {
		const rx = uRhs instanceof RegExp ? uRhs : null;
		if (rx === null) return wrapTruthResult('FALSE', ctx);
		if (lhs instanceof OpenWorldPropertyCarrier) {
			return wrapTruthResult(
				reduceOpenWorldEntries4VL(lhs.entries, (e) =>
					rx.test(stringifyValidEntryForTextOp(e)),
				),
				ctx,
			);
		}
		if (lhs instanceof Computed4VLCarrier) {
			if (lhs.outcomes.length === 0) return wrapTruthResult('FALSE', ctx);
			const truths: Truth4VL[] = lhs.outcomes.map((o) => {
				if (o.state === 'vacuous') return 'VACUOUS';
				if (o.state !== 'value' || o.value.kind === 'duration') return 'INVALID';
				return fromBoolean2VL(rx.test(stringifyRuntimeOperand(o.value)));
			});
			return wrapTruthResult(reduceElementTruths4VL(truths), ctx);
		}
		if (lhs instanceof ClosedWorldValueCarrier) {
			const hit = Array.isArray(uLhs)
				? uLhs.some((el) => {
						const s = stringifyPlainValueForRegex(unwrapLiquidValue(el));
						return s !== null && rx.test(s);
					})
				: (() => {
						const s = stringifyPlainValueForRegex(uLhs);
						return s !== null && rx.test(s);
					})();
			return wrapTruthResult(fromBoolean2VL(hit), ctx);
		}
		if (isVacuous4VLValue(uLhs)) return wrapTruthResult('VACUOUS', ctx);
		if (Array.isArray(uLhs)) {
			const outcomes = uLhs.map((el) => {
				const rawEl = unwrapLiquidValue(el);
				if (isVacuous4VLValue(rawEl)) return 'VACUOUS' as const;
				const s = stringifyPlainValueForRegex(rawEl);
				return s === null ? ('INVALID' as const) : fromBoolean2VL(rx.test(s));
			});
			return wrapTruthResult(reduceElementTruths4VL(outcomes), ctx);
		}
		const strLhs = stringifyPlainValueForRegex(uLhs);
		if (strLhs === null) return wrapTruthResult('INVALID', ctx);
		return wrapTruthResult(fromBoolean2VL(rx.test(strLhs)), ctx);
	}

	if (op === '==' || op === '!=') {
		const neg = op === '!=';
		if (rhs !== undefined && uRhs === null && !has4VLCarrier(rhs)) {
			return wrapTruthResult(evalEpistemicCheck4VL(lhs, 'null', neg), ctx);
		}
		if (lhs !== undefined && uLhs === null && !has4VLCarrier(lhs)) {
			return wrapTruthResult(evalEpistemicCheck4VL(rhs, 'null', neg), ctx);
		}
		if (uRhs === '' && !has4VLCarrier(rhs)) {
			if (
				lhs instanceof OpenWorldPropertyCarrier ||
				typeof uLhs === 'string' ||
				typeof uLhs === 'number' ||
				typeof uLhs === 'boolean' ||
				uLhs instanceof TemporalDrop ||
				isDurationDropInstance(uLhs) ||
				isVacuous4VLValue(uLhs)
			) {
				return wrapTruthResult(evalEpistemicCheck4VL(lhs, 'null', neg), ctx);
			}
		}
		if (uLhs === '' && !has4VLCarrier(lhs) && rhs instanceof OpenWorldPropertyCarrier) {
			return wrapTruthResult(evalEpistemicCheck4VL(rhs, 'null', neg), ctx);
		}
		if (
			rhs instanceof Drop &&
			!(rhs instanceof TemporalDrop) &&
			!isDurationDropInstance(rhs) &&
			!has4VLCarrier(rhs) &&
			!(rhs instanceof Truth4VLDrop) &&
			typeof (rhs as { equals?: unknown }).equals === 'function'
		) {
			const eq = Boolean(
				(rhs as unknown as { equals: (v: unknown) => boolean }).equals(uLhs),
			);
			return wrapTruthResult(fromBoolean2VL(op === '!=' ? !eq : eq), ctx);
		}
	}

	const baseOp = op === '!=' ? '==' : op;
	let baseTruth: Truth4VL;

	if (has4VLCarrier(lhs) || has4VLCarrier(rhs)) {
		baseTruth = compareOutcomeCarriers4VL(baseOp, lhs, rhs, ctx);
	} else if (isVacuous4VLValue(uLhs) || isVacuous4VLValue(uRhs)) {
		baseTruth = 'VACUOUS';
	} else if (Array.isArray(uLhs) || Array.isArray(uRhs)) {
		const lArr = Array.isArray(uLhs) ? uLhs : [uLhs];
		const rArr = Array.isArray(uRhs) ? uRhs : [uRhs];
		const pairTruths: Truth4VL[] = [];
		for (const lEl of lArr) {
			for (const rEl of rArr) {
				const t = compareScalarValues4VL(
					baseOp,
					unwrapLiquidValue(lEl),
					unwrapLiquidValue(rEl),
					ctx,
					baseOp === 'contains' && Array.isArray(uLhs),
				);
				pairTruths.push(t);
			}
		}
		baseTruth = reduceElementTruths4VL(pairTruths);
	} else {
		baseTruth = compareScalarValues4VL(baseOp, uLhs, uRhs, ctx);
	}

	return wrapTruthResult(op === '!=' ? not4VL(baseTruth) : baseTruth, ctx);
}
