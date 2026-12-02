import {
	and4VL,
	compareDateIntervals,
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
	type EpistemicStateKeyword,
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

function extractTemporalInterval(val: unknown, ctx?: Context) {
	if (val instanceof TemporalDrop) return val.toDateInterval();
	if (typeof val === 'string') {
		const trimmed = val.trim();
		if (!trimmed) return null;
		const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
		const norm = normalizeRelativeTemporalString(trimmed);
		const parsed = parseTemporalExpr(norm, {
			allowYearOnly: false,
			allowRelative: norm.includes('@'),
			timeZone,
			referenceTimeMs,
		});
		return parsed.ok ? parsed.interval : null;
	}
	return null;
}

function compareScalarValues4VL(
	op: '==' | '<' | '<=' | '>' | '>=' | 'contains',
	lhsScalar: unknown,
	rhsScalar: unknown,
	ctx?: Context,
): Truth4VL {
	if (lhsScalar === null || lhsScalar === undefined || lhsScalar === '') return 'VACUOUS';

	const lInt = extractTemporalInterval(lhsScalar, ctx);
	const rInt =
		rhsScalar instanceof TemporalDrop
			? rhsScalar.toDateInterval()
			: lInt !== null &&
				  typeof rhsScalar === 'number' &&
				  Number.isSafeInteger(rhsScalar) &&
				  rhsScalar >= 1000 &&
				  rhsScalar <= 9999
				? (() => {
						const { timeZone, referenceTimeMs } = readContextTemporalMeta(ctx);
						const p = parseTemporalExpr(String(rhsScalar), {
							allowYearOnly: true,
							allowRelative: false,
							timeZone,
							referenceTimeMs,
						});
						return p.ok ? p.interval : null;
					})()
				: extractTemporalInterval(rhsScalar, ctx);

	if (lInt !== null && rInt !== null) {
		if (op === 'contains') return 'FALSE';
		if (op === '==') {
			return fromBoolean2VL(
				compareDateIntervals(lInt, '==', rInt) || compareDateIntervals(rInt, '==', lInt),
			);
		}
		return fromBoolean2VL(compareDateIntervals(lInt, op, rInt));
	}

	if (op === 'contains') {
		if (typeof lhsScalar === 'string' && typeof rhsScalar === 'string') {
			return fromBoolean2VL(rhsScalar.length > 0 && lhsScalar.includes(rhsScalar));
		}
		return fromBoolean2VL(lhsScalar === rhsScalar);
	}

	if (typeof lhsScalar === 'number' && typeof rhsScalar === 'number') {
		return fromBoolean2VL(
			op === '=='
				? lhsScalar === rhsScalar
				: op === '<'
					? lhsScalar < rhsScalar
					: op === '<='
						? lhsScalar <= rhsScalar
						: op === '>'
							? lhsScalar > rhsScalar
							: lhsScalar >= rhsScalar,
		);
	}
	if (typeof lhsScalar === 'string' && typeof rhsScalar === 'string') {
		return fromBoolean2VL(
			op === '=='
				? lhsScalar === rhsScalar
				: op === '<'
					? lhsScalar < rhsScalar
					: op === '<='
						? lhsScalar <= rhsScalar
						: op === '>'
							? lhsScalar > rhsScalar
							: lhsScalar >= rhsScalar,
		);
	}
	if (typeof lhsScalar === 'boolean' && typeof rhsScalar === 'boolean') {
		return op === '==' ? fromBoolean2VL(lhsScalar === rhsScalar) : 'FALSE';
	}
	return 'FALSE';
}

function evalOpenWorldComparison4VL(
	carrier: OpenWorldPropertyCarrier,
	op: '==' | '<' | '<=' | '>' | '>=' | 'contains',
	uRhs: unknown,
	ctx?: Context,
): Truth4VL {
	if (!carrier.hasOccurrence || carrier.entries.length === 0) return 'VACUOUS';

	const rawScalars: unknown[] = [];
	for (const occ of carrier.occurrences) {
		if (Array.isArray(occ.rawValue)) rawScalars.push(...occ.rawValue);
		else rawScalars.push(occ.rawValue);
	}

	let sawNonNull = false;
	let sawInvalid = false;
	for (let i = 0; i < carrier.entries.length; i++) {
		const e = carrier.entries[i]!;
		if (e.kind === 'null') continue;
		sawNonNull = true;
		if (e.kind === 'invalid') {
			sawInvalid = true;
			continue;
		}
		let scalarVal: unknown;
		if (e.kind === 'number' || e.kind === 'checkbox') {
			scalarVal = e.value;
		} else if (e.kind === 'text') {
			scalarVal =
				rawScalars[i] !== undefined &&
				(typeof rawScalars[i] === 'number' || typeof rawScalars[i] === 'boolean') &&
				typeof uRhs === typeof rawScalars[i]
					? rawScalars[i]
					: e.value;
		} else {
			const meta = readContextTemporalMeta(ctx);
			scalarVal = new TemporalDrop({
				start: e.interval.start,
				end: e.interval.end,
				grain: 'day',
				isRange: false,
				timeZone: meta.timeZone,
				referenceTimeMs: meta.referenceTimeMs,
				raw: e.raw,
			});
		}
		if (compareScalarValues4VL(op, scalarVal, uRhs, ctx) === 'TRUE') {
			return 'TRUE';
		}
	}
	if (!sawNonNull) return 'VACUOUS';
	return sawInvalid ? 'INVALID' : 'FALSE';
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
				reduceOpenWorldEntries4VL(
					lhs.entries,
					(e) => e.kind === 'text' && rx.test(e.value),
				),
				ctx,
			);
		}
		if (lhs instanceof ClosedWorldValueCarrier) {
			const hit = Array.isArray(uLhs)
				? uLhs.some((el) => typeof el === 'string' && rx.test(el))
				: typeof uLhs === 'string' && rx.test(uLhs);
			return wrapTruthResult(fromBoolean2VL(hit), ctx);
		}
		if (isVacuous4VLValue(uLhs)) return wrapTruthResult('VACUOUS', ctx);
		const hit = Array.isArray(uLhs)
			? uLhs.some((el) => typeof el === 'string' && rx.test(el))
			: typeof uLhs === 'string' && rx.test(uLhs);
		return wrapTruthResult(fromBoolean2VL(hit), ctx);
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
				if (lhs.propType === 'text' || lhs.propType === 'multitext') {
					return wrapTruthResult(evalEpistemicCheck4VL(lhs, 'null', neg), ctx);
				}
				return wrapTruthResult('INVALID', ctx);
			}
			if (typeof uLhs === 'string' || isVacuous4VLValue(uLhs)) {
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
			arr.some((el) => compareScalarValues4VL(baseOp, el, uRhs, ctx) === 'TRUE'),
		);
	} else if (isVacuous4VLValue(uLhs) || isVacuous4VLValue(uRhs)) {
		baseTruth = 'VACUOUS';
	} else if (Array.isArray(uLhs)) {
		baseTruth = reduceElementTruths4VL(
			uLhs.map((el) => compareScalarValues4VL(baseOp, unwrapLiquidValue(el), uRhs, ctx)),
		);
	} else {
		baseTruth = compareScalarValues4VL(baseOp, uLhs, uRhs, ctx);
	}

	return wrapTruthResult(op === '!=' ? not4VL(baseTruth) : baseTruth, ctx);
}
