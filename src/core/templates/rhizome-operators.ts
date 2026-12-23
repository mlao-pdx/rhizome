import {
	addOrSubtractDurationSpans,
	divideDurationByNumber,
	divideDurationSpans,
	scaleDurationSpan,
	subtractDateIntervals,
} from '@core/search';
import { type AnyUncertainDrop, isAnyUncertainDrop } from '@core/uncertain';
import { toValue, type Context, type Operators } from 'liquidjs';
import {
	coerceToDurationSpan,
	DurationDrop,
	DurationOffsetDrop,
	isDurationDropInstance,
} from './duration-drop';
import { evalLiquid4VLArithmetic } from './liquid-4vl-arithmetic';
import { isExportInvalidSentinel } from './export-conflict-sentinel';
import { Computed4VLCarrier, is4VLPredicateMode } from './liquid-4vl-tokens';
import { evalUncertainLiquidArith } from './liquid-uncertain-eval';
import { PercentScalarCarrier } from './uncertain-liquid-tokens';
import {
	BINARY_NON_HYPHEN_OP_TRIE,
	DurationLiteralToken,
	type DurationOffsetUnit,
	IsoDateLiteralToken,
	type OperatorTokenShape,
	readDurationLiteralToken,
	readIsoDateLiteralToken,
	RHIZOME_OPERATOR_PRECEDENCES,
	toRhizomePostfix,
	UNARY_OP_TRIE,
} from './rhizome-operator-tokens';
import { isIteratorLike, isPromiseLike } from './rhizome-sync-eval';
import {
	coerceTemporalForDurationOp,
	shiftTemporalDropByDuration,
	shiftTemporalDropBySteps,
} from './rhizome-temporal-shift-drop';
import type { TemporalDrop } from './temporal-drop';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

export {
	BINARY_NON_HYPHEN_OP_TRIE,
	DurationDrop,
	DurationLiteralToken,
	DurationOffsetDrop,
	type DurationOffsetUnit,
	IsoDateLiteralToken,
	type OperatorTokenShape,
	readDurationLiteralToken,
	readIsoDateLiteralToken,
	RHIZOME_OPERATOR_PRECEDENCES,
	shiftTemporalDropByDuration,
	shiftTemporalDropBySteps,
	toRhizomePostfix,
	UNARY_OP_TRIE,
};

const FINITE_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function readCtxLanguage(ctx: Context): string {
	const meta = readContextTemporalMeta(ctx);
	return meta.language && meta.language.trim().length > 0 ? meta.language.trim() : 'en';
}

function toArithmeticNumber(val: unknown): number | null {
	if (typeof val === 'number') {
		return Number.isFinite(val) ? val : null;
	}
	if (typeof val === 'string') {
		const trimmed = val.trim();
		if (trimmed.length === 0 || !FINITE_NUMBER_RE.test(trimmed)) return null;
		const n = Number(trimmed);
		return Number.isFinite(n) ? n : null;
	}
	return null;
}

function normalizeZero(n: number): number | null {
	if (!Number.isFinite(n)) return null;
	return n === 0 ? 0 : n;
}

type ResolvedArithResult =
	number | TemporalDrop | DurationDrop | DurationOffsetDrop | AnyUncertainDrop | null;

function evalBinaryArithSync(
	op: '*' | '/' | '%' | '+' | '-',
	lVal: unknown,
	rVal: unknown,
	ctx: Context,
	lhsWasPct = false,
	rhsWasPct = false,
): ResolvedArithResult {
	if (isAnyUncertainDrop(lVal) || isAnyUncertainDrop(rVal)) {
		return evalUncertainLiquidArith(op, lVal, rVal, ctx, lhsWasPct, rhsWasPct);
	}
	const lDur = isDurationDropInstance(lVal);
	const rDur = isDurationDropInstance(rVal);

	if (op === '%') {
		if (lDur || rDur) return null;
		const l = toArithmeticNumber(lVal);
		const r = toArithmeticNumber(rVal);
		return l !== null && r !== null && r !== 0 ? normalizeZero(l % r) : null;
	}

	if (op === '*') {
		if (lDur && rDur) return null;
		if (lDur || rDur) {
			const span = coerceToDurationSpan(lDur ? lVal : rVal);
			const num = toArithmeticNumber(lDur ? rVal : lVal);
			if (!span || num === null) return null;
			const scaled = scaleDurationSpan(span, num);
			return scaled ? new DurationDrop(scaled, readCtxLanguage(ctx)) : null;
		}
		const l = toArithmeticNumber(lVal);
		const r = toArithmeticNumber(rVal);
		return l !== null && r !== null ? normalizeZero(l * r) : null;
	}

	if (op === '/') {
		if (lDur && rDur) {
			const lSpan = coerceToDurationSpan(lVal);
			const rSpan = coerceToDurationSpan(rVal);
			if (!lSpan || !rSpan) return null;
			return divideDurationSpans(lSpan, rSpan);
		}
		if (lDur) {
			const span = coerceToDurationSpan(lVal);
			const num = toArithmeticNumber(rVal);
			if (!span || num === null || num === 0) return null;
			const scaled = divideDurationByNumber(span, num);
			return scaled ? new DurationDrop(scaled, readCtxLanguage(ctx)) : null;
		}
		if (rDur) return null;
		const l = toArithmeticNumber(lVal);
		const r = toArithmeticNumber(rVal);
		return l !== null && r !== null && r !== 0 ? normalizeZero(l / r) : null;
	}

	if (op === '+') {
		if (lDur && rDur) {
			const lSpan = coerceToDurationSpan(lVal);
			const rSpan = coerceToDurationSpan(rVal);
			if (!lSpan || !rSpan) return null;
			const combined = addOrSubtractDurationSpans(lSpan, rSpan, 1);
			return combined ? new DurationDrop(combined, readCtxLanguage(ctx)) : null;
		}
		if (rDur) {
			const tDrop = coerceTemporalForDurationOp(lVal, ctx);
			return tDrop ? shiftTemporalDropByDuration(tDrop, rVal, 1) : null;
		}
		if (lDur) {
			const tDrop = coerceTemporalForDurationOp(rVal, ctx);
			return tDrop ? shiftTemporalDropByDuration(tDrop, lVal, 1) : null;
		}
		const l = toArithmeticNumber(lVal);
		const r = toArithmeticNumber(rVal);
		return l !== null && r !== null ? normalizeZero(l + r) : null;
	}

	// op === '-'
	if (lDur && rDur) {
		const lSpan = coerceToDurationSpan(lVal);
		const rSpan = coerceToDurationSpan(rVal);
		if (!lSpan || !rSpan) return null;
		const combined = addOrSubtractDurationSpans(lSpan, rSpan, -1);
		return combined ? new DurationDrop(combined, readCtxLanguage(ctx)) : null;
	}
	if (rDur) {
		const tDrop = coerceTemporalForDurationOp(lVal, ctx);
		return tDrop ? shiftTemporalDropByDuration(tDrop, rVal, -1) : null;
	}
	if (lDur) return null;

	const l = toArithmeticNumber(lVal);
	const r = toArithmeticNumber(rVal);
	if (l !== null && r !== null) {
		return normalizeZero(l - r);
	}

	const lTemp = coerceTemporalForDurationOp(lVal, ctx);
	const rTemp = coerceTemporalForDurationOp(rVal, ctx);
	if (lTemp && rTemp) {
		const { timeZone, language } = readContextTemporalMeta(ctx);
		const span = subtractDateIntervals(
			lTemp.toDateInterval(),
			rTemp.toDateInterval(),
			timeZone,
		);
		const lang = language && language.trim().length > 0 ? language.trim() : 'en';
		return span ? new DurationDrop(span, lang) : null;
	}
	return null;
}

function* resumeArithOp(
	op: '*' | '/' | '%' | '+' | '-',
	lhs: unknown,
	rhs: unknown,
	ctx: Context,
): Generator<unknown, unknown, unknown> {
	const lStep: unknown = isPromiseLike(lhs) || isIteratorLike(lhs) ? yield lhs : lhs;
	const rStep: unknown = isPromiseLike(rhs) || isIteratorLike(rhs) ? yield rhs : rhs;
	if (
		is4VLPredicateMode(ctx) ||
		isExportInvalidSentinel(lStep) ||
		isExportInvalidSentinel(rStep) ||
		lStep instanceof Computed4VLCarrier ||
		rStep instanceof Computed4VLCarrier
	) {
		return evalLiquid4VLArithmetic(op, lStep, rStep, ctx);
	}
	const lPct = lStep instanceof PercentScalarCarrier;
	const rPct = rStep instanceof PercentScalarCarrier;
	const lVal: unknown = yield toValue(lStep);
	const rVal: unknown = yield toValue(rStep);
	return evalBinaryArithSync(op, lVal, rVal, ctx, lPct, rPct);
}

export function buildRhizomeOperators(baseOperators: Operators): Operators {
	const makeArithHandler =
		(op: '*' | '/' | '%' | '+' | '-') => (lhs: unknown, rhs: unknown, ctx: Context) => {
			if (
				isPromiseLike(lhs) ||
				isIteratorLike(lhs) ||
				isPromiseLike(rhs) ||
				isIteratorLike(rhs)
			) {
				return resumeArithOp(op, lhs, rhs, ctx);
			}
			if (
				is4VLPredicateMode(ctx) ||
				isExportInvalidSentinel(lhs) ||
				isExportInvalidSentinel(rhs) ||
				lhs instanceof Computed4VLCarrier ||
				rhs instanceof Computed4VLCarrier
			) {
				return evalLiquid4VLArithmetic(op, lhs, rhs, ctx);
			}
			const lPct = lhs instanceof PercentScalarCarrier;
			const rPct = rhs instanceof PercentScalarCarrier;
			const lVal: unknown = toValue(lhs);
			if (isPromiseLike(lVal) || isIteratorLike(lVal)) {
				return resumeArithOp(op, lVal, rhs, ctx);
			}
			const rVal: unknown = toValue(rhs);
			if (isPromiseLike(rVal) || isIteratorLike(rVal)) {
				return resumeArithOp(op, lVal, rVal, ctx);
			}
			return evalBinaryArithSync(op, lVal, rVal, ctx, lPct, rPct);
		};

	return {
		...baseOperators,
		'*': makeArithHandler('*'),
		'/': makeArithHandler('/'),
		'%': makeArithHandler('%'),
		'+': makeArithHandler('+'),
		'-': makeArithHandler('-'),
	} as unknown as Operators;
}
