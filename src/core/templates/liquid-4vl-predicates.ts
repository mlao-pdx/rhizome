import {
	and4VL,
	assessIsoTemporalString,
	compareRuntimeOperands4VL,
	entryToRuntimeOperand,
	evalClosedWorldCollectionEpistemic,
	evalOpenWorldEpistemic,
	evalRuntimeValueEpistemic,
	fromBoolean2VL,
	isEpistemicStateKeyword,
	not4VL,
	or4VL,
	parseTemporalExpr,
	reduceElementTruths4VL,
	reduceOpenWorldEntries4VL,
	reduceOpenWorldTruths4VL,
	stringifyValidEntryForTextOp,
	type EpistemicStateKeyword,
	type RuntimeCoercibleOperand,
	type Truth4VL,
} from '@core/search';
import { Drop, type Context } from 'liquidjs';
import {
	ClosedWorldValueCarrier,
	is4VLPredicateMode,
	OpenWorldPropertyCarrier,
	Truth4VLDrop,
	unwrapPredicateCarrier,
} from './liquid-4vl-tokens';
import { normalizeRelativeTemporalString, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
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
	const u = unwrapLiquidValue(val);
	if (typeof u === 'boolean') return fromBoolean2VL(u);
	if (isVacuous4VLValue(u)) return 'VACUOUS';
	return 'TRUE';
}

function wrapTruthResult(truth: Truth4VL, ctx?: Context): Truth4VLDrop | boolean {
	return is4VLPredicateMode(ctx) ? new Truth4VLDrop(truth) : truth === 'TRUE';
}

function plainScalarToRuntimeOperand(val: unknown, ctx?: Context): RuntimeCoercibleOperand | null {
	if (val instanceof TemporalDrop) {
		return { kind: 'temporal', interval: val.toDateInterval(), raw: val.raw };
	}
	if (typeof val === 'number') {
		if (!Number.isFinite(val)) return null;
		return { kind: 'number', value: val === 0 ? 0 : val };
	}
	if (typeof val === 'boolean') {
		return { kind: 'checkbox', value: val };
	}
	if (typeof val === 'string') {
		const trimmed = val.trim();
		const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
		if (assessIsoTemporalString(trimmed, timeZone) !== null) {
			const parsed = parseTemporalExpr(trimmed, {
				allowYearOnly: false,
				allowRelative: false,
				timeZone,
				referenceTimeMs,
			});
			if (parsed.ok) {
				return { kind: 'temporal', interval: parsed.interval, raw: val };
			}
		}
		const norm = normalizeRelativeTemporalString(trimmed);
		if (norm.includes('@')) {
			const parsed = parseTemporalExpr(norm, {
				allowYearOnly: false,
				allowRelative: true,
				timeZone,
				referenceTimeMs,
			});
			if (parsed.ok) {
				return { kind: 'temporal', interval: parsed.interval, raw: val };
			}
		}
		return { kind: 'text', value: val };
	}
	return null;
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

	const lhsOpnd = plainScalarToRuntimeOperand(lhsScalar, ctx);
	const rhsOpnd = plainScalarToRuntimeOperand(rhsScalar, ctx);
	if (lhsOpnd === null || rhsOpnd === null) {
		return 'INVALID';
	}

	return compareRuntimeOperands4VL(op, lhsOpnd, rhsOpnd, readContextTemporalMeta(ctx), {
		symmetricTemporalEq: true,
		arrayMembershipContains,
	});
}

function evalOpenWorldComparison4VL(
	carrier: OpenWorldPropertyCarrier,
	op: '==' | '<' | '<=' | '>' | '>=' | 'contains',
	uRhs: unknown,
	ctx?: Context,
): Truth4VL {
	if (!carrier.hasOccurrence || carrier.entries.length === 0) return 'VACUOUS';
	if (uRhs === null || uRhs === undefined || uRhs === '') return 'VACUOUS';

	const rhsOpnd = plainScalarToRuntimeOperand(uRhs, ctx);
	if (rhsOpnd === null) {
		return 'INVALID';
	}
	const temporalMeta = readContextTemporalMeta(ctx);
	return reduceOpenWorldTruths4VL(carrier.entries, (e) =>
		compareRuntimeOperands4VL(op, entryToRuntimeOperand(e), rhsOpnd, temporalMeta),
	);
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
	const u = unwrapLiquidValue(lhs);
	return evalRuntimeValueEpistemic(u, lhs !== undefined, state, negated);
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

	const uRhs = rhs instanceof RegExp ? rhs : unwrapLiquidValue(rhs);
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
		if (uRhs === null || uRhs === undefined) {
			return wrapTruthResult(evalEpistemicCheck4VL(lhs, 'null', neg), ctx);
		}
		if (
			(uLhs === null || uLhs === undefined) &&
			!(lhs instanceof OpenWorldPropertyCarrier) &&
			!(lhs instanceof ClosedWorldValueCarrier) &&
			(rhs instanceof OpenWorldPropertyCarrier || rhs instanceof ClosedWorldValueCarrier)
		) {
			return wrapTruthResult(evalEpistemicCheck4VL(rhs, 'null', neg), ctx);
		}
		if (uRhs === '') {
			if (lhs instanceof OpenWorldPropertyCarrier) {
				return wrapTruthResult(evalEpistemicCheck4VL(lhs, 'null', neg), ctx);
			}
			if (
				typeof uLhs === 'string' ||
				typeof uLhs === 'number' ||
				typeof uLhs === 'boolean' ||
				uLhs instanceof TemporalDrop ||
				isVacuous4VLValue(uLhs)
			) {
				return wrapTruthResult(evalEpistemicCheck4VL(lhs, 'null', neg), ctx);
			}
		}
		if (
			rhs instanceof Drop &&
			!(rhs instanceof TemporalDrop) &&
			!(rhs instanceof OpenWorldPropertyCarrier) &&
			!(rhs instanceof ClosedWorldValueCarrier) &&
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

	if (lhs instanceof OpenWorldPropertyCarrier) {
		baseTruth = Array.isArray(uRhs)
			? uRhs.length === 0
				? 'VACUOUS'
				: reduceElementTruths4VL(
						uRhs.map((r) => evalOpenWorldComparison4VL(lhs, baseOp, r, ctx)),
					)
			: evalOpenWorldComparison4VL(lhs, baseOp, uRhs, ctx);
	} else if (lhs instanceof ClosedWorldValueCarrier) {
		const arr = Array.isArray(uLhs)
			? uLhs
			: uLhs === '' || uLhs === null || uLhs === undefined
				? []
				: [uLhs];
		baseTruth = fromBoolean2VL(
			arr.some(
				(el) =>
					compareScalarValues4VL(baseOp, el, uRhs, ctx, baseOp === 'contains') === 'TRUE',
			),
		);
	} else if (isVacuous4VLValue(uLhs) || isVacuous4VLValue(uRhs)) {
		baseTruth = 'VACUOUS';
	} else if (Array.isArray(uLhs)) {
		baseTruth = reduceElementTruths4VL(
			uLhs.map((el) =>
				compareScalarValues4VL(
					baseOp,
					unwrapLiquidValue(el),
					uRhs,
					ctx,
					baseOp === 'contains',
				),
			),
		);
	} else {
		baseTruth = compareScalarValues4VL(baseOp, uLhs, uRhs, ctx);
	}

	return wrapTruthResult(op === '!=' ? not4VL(baseTruth) : baseTruth, ctx);
}
