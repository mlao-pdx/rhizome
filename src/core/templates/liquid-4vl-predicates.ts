import {
	and4VL,
	evaluateUnifiedComparison4VL,
	fromBoolean2VL,
	isEpistemicStateKeyword,
	not4VL,
	or4VL,
	parseComparisonOperator,
	reduceElementTruths4VL,
	reduceOpenWorldEntries4VL,
	stringifyRuntimeOperand,
	stringifyValidEntryForTextOp,
	type EpistemicStateKeyword,
	type QueryComparisonOperator,
	type Truth4VL,
} from '@core/search';
import { Drop, type Context } from 'liquidjs';
import { isDurationDropInstance } from './duration-drop';
import { liquidOperandToSetIntervalShape } from './liquid-4vl-arithmetic';
import {
	evalEpistemicCheck4VL,
	has4VLCarrier,
	isVacuous4VLValue,
	stringifyPlainValueForRegex,
} from './liquid-4vl-comparison';
import {
	ClosedWorldValueCarrier,
	Computed4VLCarrier,
	is4VLPredicateMode,
	OpenWorldPropertyCarrier,
	Truth4VLDrop,
	unwrapPredicateCarrier,
} from './liquid-4vl-tokens';
import { NumericIntervalDrop } from './numeric-interval-drop';
import { TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

export * from './liquid-4vl-tokens';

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

function isStandardLiquidTruthy(val: unknown): boolean {
	if (val instanceof Truth4VLDrop) return val.truth === 'TRUE';
	const u = unwrapLiquidValue(unwrapPredicateCarrier(val));
	return u !== false && u !== null && u !== undefined;
}

export function evalLiquidUnaryNot(val: unknown, ctx?: Context): Truth4VLDrop | boolean {
	if (!is4VLPredicateMode(ctx)) {
		return !isStandardLiquidTruthy(val);
	}
	return new Truth4VLDrop(not4VL(coerceResultToTruth4VL(val)));
}

export function evalLiquidBinaryOperator(
	op: 'and' | 'or' | 'is' | QueryComparisonOperator,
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

	const parsedOp = parseComparisonOperator(op);
	if (!parsedOp) {
		return wrapTruthResult('INVALID', ctx);
	}

	const uRhs = rhs instanceof RegExp ? rhs : unwrapLiquidValue(unwrapPredicateCarrier(rhs));
	const uLhs = unwrapLiquidValue(unwrapPredicateCarrier(lhs));

	if (parsedOp.baseOp === 'matches') {
		const rx = uRhs instanceof RegExp ? uRhs : null;
		if (rx === null) return wrapTruthResult('FALSE', ctx);
		if (lhs instanceof OpenWorldPropertyCarrier) {
			const baseTruth = reduceOpenWorldEntries4VL(lhs.entries, (e) =>
				rx.test(stringifyValidEntryForTextOp(e)),
			);
			const truth = baseTruth === 'VACUOUS' && parsedOp.lhsNullable ? 'TRUE' : baseTruth;
			return wrapTruthResult(truth, ctx);
		}
		if (lhs instanceof Computed4VLCarrier) {
			if (lhs.outcomes.length === 0) {
				return wrapTruthResult(
					lhs.closedWorld ? 'FALSE' : parsedOp.lhsNullable ? 'TRUE' : 'VACUOUS',
					ctx,
				);
			}
			const truths: Truth4VL[] = lhs.outcomes.map((o) => {
				if (o.state === 'vacuous') return 'VACUOUS';
				if (
					o.state !== 'value' ||
					o.value.kind === 'duration' ||
					o.value.kind === 'numeric_interval'
				) {
					return 'INVALID';
				}
				return fromBoolean2VL(rx.test(stringifyRuntimeOperand(o.value)));
			});
			const baseTruth = reduceElementTruths4VL(truths);
			return wrapTruthResult(
				baseTruth === 'VACUOUS' && parsedOp.lhsNullable ? 'TRUE' : baseTruth,
				ctx,
			);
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
			if (!lhs.keyPresent && (uLhs === null || uLhs === undefined)) {
				return wrapTruthResult(parsedOp.lhsNullable ? 'TRUE' : 'VACUOUS', ctx);
			}
			return wrapTruthResult(fromBoolean2VL(hit), ctx);
		}
		if (uLhs === null || uLhs === undefined || uLhs === '') {
			return wrapTruthResult(parsedOp.lhsNullable ? 'TRUE' : 'VACUOUS', ctx);
		}
		if (Array.isArray(uLhs)) {
			if (uLhs.length === 0) return wrapTruthResult('FALSE', ctx);
			const outcomes = uLhs.map((el) => {
				const rawEl = unwrapLiquidValue(el);
				if (rawEl === null || rawEl === undefined || rawEl === '')
					return 'VACUOUS' as const;
				const s = stringifyPlainValueForRegex(rawEl);
				return s === null ? ('INVALID' as const) : fromBoolean2VL(rx.test(s));
			});
			const baseTruth = reduceElementTruths4VL(outcomes);
			return wrapTruthResult(
				baseTruth === 'VACUOUS' && parsedOp.lhsNullable ? 'TRUE' : baseTruth,
				ctx,
			);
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
				uLhs instanceof NumericIntervalDrop ||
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
			!(rhs instanceof NumericIntervalDrop) &&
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

	const lhsShape = liquidOperandToSetIntervalShape(lhs, ctx);
	const rhsShape = liquidOperandToSetIntervalShape(rhs, ctx);
	const temporalMeta = readContextTemporalMeta(ctx);
	const truth = evaluateUnifiedComparison4VL(parsedOp, lhsShape, rhsShape, temporalMeta);
	return wrapTruthResult(truth, ctx);
}
