import { matchesWhereBoundary } from '@core/search';
import { UNCERTAIN_SCENARIO_COUNT, UncertainBoolean } from '@core/uncertain';
import { isFalsy } from 'liquidjs';
import { muxUncertainChooseBranches } from './choose-materialize';
import { OpenWorldPropertyCarrier, Truth4VLDrop } from './liquid-4vl-tokens';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_PARSED_ARG_LIST,
	markLazyFilter,
	type ParsedArgList,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalExprOuterSync } from './rhizome-context-scope';
import { readContextTemporalMeta, unwrapLiquidValue } from './temporal-drop';

registerFilterPass1Validator('choose', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| choose'", err);
	assertNoAsClauses(args, "'| choose'", err);
	assertAllowedNamedKeys(args, new Set(), "'| choose'", err);
	if (args.positional.length !== 2) {
		throw err(
			"'| choose' requires exactly 2 positional branch expressions: '| choose: <whenTrue>, <whenFalse>'.",
		);
	}
});

/**
 * Scenario-wise ternary filter (`<CondExpr> | choose: <WhenTrueExpr>, <WhenFalseExpr>`,
 * `Uncertainty.md` §4.4):
 * - Crisp condition (`true` / `false` / `Truth4VLDrop` / `null`): evaluates and returns only the
 *   winning branch (`null` / `VACUOUS` / `INVALID` takes `<WhenFalseExpr>`).
 * - `UncertainBoolean` condition: short-circuits `100%` (`matchCount === UNCERTAIN_SCENARIO_COUNT`)
 *   and `0%` (`matchCount === 0`) to the winning branch; otherwise evaluates both branches once and
 *   muxes scenario-by-scenario (`cond.mask[i] ? T[i] : F[i]`) with flat union provenance.
 */
export const chooseFilter = markLazyFilter(function chooseFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: ParsedArgList = EMPTY_PARSED_ARG_LIST,
): unknown {
	if (args.positional.length < 2) return null;
	const ctx = getFilterContext(this);
	if (!ctx) return null;

	const trueExpr = args.positional[0]!.expr;
	const falseExpr = args.positional[1]!.expr;

	const rawCond = input instanceof OpenWorldPropertyCarrier ? input.rawValue : input;

	if (rawCond instanceof UncertainBoolean) {
		if (rawCond.matchCount === UNCERTAIN_SCENARIO_COUNT) {
			return evalExprOuterSync(trueExpr, ctx);
		}
		if (rawCond.matchCount === 0) {
			return evalExprOuterSync(falseExpr, ctx);
		}
		const tVal = unwrapLiquidValue(evalExprOuterSync(trueExpr, ctx));
		const fVal = unwrapLiquidValue(evalExprOuterSync(falseExpr, ctx));
		const { timeZone, referenceTimeMs, language } = readContextTemporalMeta(ctx);
		const lang = language && language.trim().length > 0 ? language.trim() : 'en';
		return muxUncertainChooseBranches(rawCond, tVal, fVal, {
			timeZone,
			referenceTimeMs,
			language: lang,
		});
	}

	if (rawCond instanceof Truth4VLDrop) {
		const winExpr = matchesWhereBoundary(rawCond.truth) ? trueExpr : falseExpr;
		return evalExprOuterSync(winExpr, ctx);
	}

	const uCond = unwrapLiquidValue(rawCond);
	const isTruthy =
		uCond !== null && uCond !== undefined && uCond !== false && !isFalsy(uCond, ctx);
	return evalExprOuterSync(isTruthy ? trueExpr : falseExpr, ctx);
});
