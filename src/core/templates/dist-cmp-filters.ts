import {
	type AcceptedDistDomain,
	ALLOWED_DIST_DOMAINS,
	ALLOWED_DIST_DURATION_UNITS,
	createSampleProvenanceSource,
	hashUncertainSeedTuple,
	hydrateUncertainDropFromSketch,
	shuffleFloat64InPlace,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	type UncertainDuration,
	type UncertainDurationUnit,
	type UncertainNumber,
	type UncertainNumericInterval,
	type UncertainTemporalInterval,
} from '@core/uncertain';
import type { Liquid } from 'liquidjs';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { offsetRangeToSourceSpan } from './query-tag';
import { checkFilterRenderLimit } from './render-limits';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	EMPTY_EVALUATED_ARG_LIST,
	type EvaluatedArgList,
	markStructuredEagerFilter,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import {
	readTemplateTargetState,
	recordTemplateRuntimeDiagnostic,
	type TemplateTargetState,
} from './template-target-state';
import { readContextTemporalMeta, unwrapLiquidValue } from './temporal-drop';
import { nextUncertainLocalOrInlineSeed } from './uncertain-liquid-tokens';

const ALLOWED_DIST_KEYS: ReadonlySet<string> = new Set(['unit']);
const ALLOWED_CMP_KEYS: ReadonlySet<string> = new Set(['early', 'late', 'both', 'strict']);

registerFilterPass1Validator('dist', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| dist'", err);
	assertNoAsClauses(args, "'| dist'", err);
	assertAllowedNamedKeys(args, ALLOWED_DIST_KEYS, "'| dist'", err);
	if (args.positional.length !== 1) {
		throw err(
			'\'| dist\' requires exactly 1 positional domain argument (e.g. \'| dist: "number"\' or \'| dist: "duration", unit: "d"\').',
		);
	}
});

registerFilterPass1Validator('cmp', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| cmp'", err);
	assertNoAsClauses(args, "'| cmp'", err);
	assertAllowedNamedKeys(args, ALLOWED_CMP_KEYS, "'| cmp'", err);
	if (args.positional.length > 0) {
		throw err(
			"'| cmp' takes no positional arguments; pass optional bucket shares as named arguments (e.g. '82% | cmp' or '70% | cmp: early: 10%, late: 20%').",
		);
	}
});

function emitHydrationWarning(
	filterThis: LiquidFilterThis | void,
	state: TemplateTargetState | null,
	code: 'DIST_HYDRATION_WARNING' | 'CMP_HYDRATION_WARNING',
	issue: string,
	hint: string,
): void {
	if (!state) return;
	const tok = (
		filterThis as
			| {
					readonly token?: {
						readonly input?: unknown;
						readonly begin?: unknown;
						readonly end?: unknown;
						readonly file?: unknown;
					};
			  }
			| undefined
	)?.token;
	const file =
		tok && typeof tok.file === 'string' && tok.file.trim().length > 0 ? tok.file.trim() : null;
	const span =
		tok &&
		typeof tok.input === 'string' &&
		typeof tok.begin === 'number' &&
		typeof tok.end === 'number'
			? offsetRangeToSourceSpan(tok.input, tok.begin, Math.max(tok.begin + 1, tok.end))
			: null;
	recordTemplateRuntimeDiagnostic(state, {
		code,
		severity: 'warning',
		issue,
		hint,
		span,
		file,
	});
}

function describeUnknown(val: unknown): string {
	if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
		return String(val);
	}
	return typeof val;
}

function parseFiniteProb(raw: unknown): number | null {
	const u = unwrapLiquidValue(raw);
	if (typeof u === 'number') {
		return Number.isFinite(u) && u >= 0 && u <= 1 + 1e-9 ? Math.min(1, Math.max(0, u)) : null;
	}
	if (typeof u === 'string') {
		const trimmed = u.trim();
		if (trimmed.endsWith('%')) {
			const n = Number(trimmed.slice(0, -1).trim());
			if (Number.isFinite(n) && n >= 0 && n <= 100 + 1e-7) {
				return Math.min(1, Math.max(0, n / 100));
			}
		}
	}
	return null;
}

/**
 * Hydrates a `44`-char (`32`-byte) Base64 quantile sketch back into its typed Uncertain Drop.
 */
export const distFilter = markStructuredEagerFilter(function distFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
):
	| UncertainNumber
	| UncertainDuration
	| UncertainTemporalInterval
	| UncertainNumericInterval
	| null {
	checkFilterRenderLimit(this);
	const ctx = getFilterContext(this);
	const state = readTemplateTargetState(ctx);
	const rawB64 = unwrapLiquidValue(value);
	if (rawB64 === null || rawB64 === undefined || rawB64 === '') return null;

	if (typeof rawB64 !== 'string') {
		emitHydrationWarning(
			this,
			state,
			'DIST_HYDRATION_WARNING',
			"Expected a 44-character Base64 sketch string as input to '| dist'.",
			'Ensure the Base64 sketch string from a one-time template was not altered.',
		);
		return null;
	}

	const rawDomain = unwrapLiquidValue(args.positional[0]);
	const domainStr = typeof rawDomain === 'string' ? rawDomain.trim().toLowerCase() : '';
	if (!ALLOWED_DIST_DOMAINS.has(domainStr)) {
		emitHydrationWarning(
			this,
			state,
			'DIST_HYDRATION_WARNING',
			`Unsupported '| dist' domain '${describeUnknown(rawDomain ?? '')}'.`,
			'Use one of "number", "percent", "duration", "date", "datetime", or "interval".',
		);
		return null;
	}

	let unit: UncertainDurationUnit | null = null;
	if (args.named.has('unit')) {
		const rawUnit = unwrapLiquidValue(args.named.get('unit'));
		if (rawUnit !== null && rawUnit !== undefined && rawUnit !== '') {
			const unitStr = typeof rawUnit === 'string' ? rawUnit.trim() : '';
			if (!ALLOWED_DIST_DURATION_UNITS.has(unitStr)) {
				emitHydrationWarning(
					this,
					state,
					'DIST_HYDRATION_WARNING',
					`Unsupported '| dist' duration unit '${describeUnknown(rawUnit)}'.`,
					'Use one of "y", "q", "mo", "w", "d", "h", "min", "s", or "ms".',
				);
				return null;
			}
			unit = unitStr as UncertainDurationUnit;
		}
	}

	const meta = readContextTemporalMeta(ctx);
	const hydrated = hydrateUncertainDropFromSketch({
		base64: rawB64.trim(),
		domain: domainStr as AcceptedDistDomain,
		unit,
		timeZone: meta.timeZone,
		referenceTimeMs: meta.referenceTimeMs,
		language: meta.language ?? 'en',
	});
	if (!hydrated) {
		emitHydrationWarning(
			this,
			state,
			'DIST_HYDRATION_WARNING',
			"Malformed or out-of-range Base64 quantile sketch in '| dist'; omitting value.",
			'Re-run the template to regenerate a valid 44-character Base64 sketch.',
		);
		return null;
	}
	return hydrated;
});

/**
 * Hydrates a probability + optional 4-bucket breakdown (`early:`, `late:`, `both:`) into an `UncertainBoolean`.
 */
export const cmpFilter = markStructuredEagerFilter(function cmpFilterImpl(
	this: LiquidFilterThis | void,
	value: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): UncertainBoolean | null {
	checkFilterRenderLimit(this);
	const ctx = getFilterContext(this);
	const state = readTemplateTargetState(ctx);
	const uVal = unwrapLiquidValue(value);
	if (uVal === null || uVal === undefined || uVal === '') return null;

	const matchProb = parseFiniteProb(uVal);
	if (matchProb === null) {
		emitHydrationWarning(
			this,
			state,
			'CMP_HYDRATION_WARNING',
			`Invalid probability '${describeUnknown(uVal)}' in '| cmp'; expected a proportion in 0%..100% (0..1).`,
			"Pass a percentage or 0..1 proportion such as '82% | cmp'.",
		);
		return null;
	}

	const readOptProb = (key: 'early' | 'late' | 'both'): number | 'invalid' | undefined => {
		if (!args.named.has(key)) return undefined;
		const raw = unwrapLiquidValue(args.named.get(key));
		if (raw === null || raw === undefined) return undefined;
		const p = parseFiniteProb(raw);
		return p === null ? 'invalid' : p;
	};

	const earlyOpt = readOptProb('early');
	const lateOpt = readOptProb('late');
	const bothOpt = readOptProb('both');
	if (earlyOpt === 'invalid' || lateOpt === 'invalid' || bothOpt === 'invalid') {
		emitHydrationWarning(
			this,
			state,
			'CMP_HYDRATION_WARNING',
			"Invalid 'early:', 'late:', or 'both:' proportion in '| cmp'; expected 0%..100% (0..1).",
			"Ensure 'early:', 'late:', and 'both:' are finite percentages in 0%..100%.",
		);
		return null;
	}

	const totalProvided = matchProb + (earlyOpt ?? 0) + (lateOpt ?? 0) + (bothOpt ?? 0);
	if (totalProvided > 1 + 1e-6) {
		emitHydrationWarning(
			this,
			state,
			'CMP_HYDRATION_WARNING',
			`Bucket shares in '| cmp' sum to ${(totalProvided * 100).toFixed(2)}% (> 100%).`,
			'Ensure match + early + late + both does not exceed 100%.',
		);
		return null;
	}

	const matchCount = Math.max(
		0,
		Math.min(UNCERTAIN_SCENARIO_COUNT, Math.round(matchProb * UNCERTAIN_SCENARIO_COUNT)),
	);
	const nonMatch = UNCERTAIN_SCENARIO_COUNT - matchCount;

	let earlyCount = 0;
	let lateCount = 0;
	let bothCount = 0;
	if (earlyOpt === undefined && lateOpt === undefined && bothOpt === undefined) {
		lateCount = nonMatch;
	} else {
		earlyCount = Math.min(nonMatch, Math.round((earlyOpt ?? 0) * UNCERTAIN_SCENARIO_COUNT));
		bothCount = Math.min(
			nonMatch - earlyCount,
			Math.round((bothOpt ?? 0) * UNCERTAIN_SCENARIO_COUNT),
		);
		if (lateOpt === undefined) {
			lateCount = nonMatch - earlyCount - bothCount;
		} else {
			lateCount = Math.min(
				nonMatch - earlyCount - bothCount,
				Math.round(lateOpt * UNCERTAIN_SCENARIO_COUNT),
			);
			const rem = nonMatch - earlyCount - lateCount - bothCount;
			if (rem > 0) lateCount += rem;
		}
	}

	const tieBreakStrict = args.named.get('strict') === true;
	const seedTuple = nextUncertainLocalOrInlineSeed(ctx, args);
	const seed = hashUncertainSeedTuple(seedTuple);
	const scratch = new Float64Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < matchCount; i++) scratch[i] = 1;
	shuffleFloat64InPlace(scratch, seed);
	const mask = new Uint8Array(UNCERTAIN_SCENARIO_COUNT);
	for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) {
		mask[i] = scratch[i]! > 0.5 ? 1 : 0;
	}

	return new UncertainBoolean({
		mask,
		matchCount,
		earlyCount,
		lateCount,
		bothCount,
		tieBreakStrict,
		sources: Object.freeze([
			createSampleProvenanceSource({
				seedTuple,
				samples: scratch,
				label: 'cmp',
				docPath: state?.sourcePath || null,
				bernoulliProb: matchProb,
			}),
		]),
	});
});

export function registerDistCmpLiquidFilters(liquid: Liquid): void {
	liquid.registerFilter('dist', distFilter);
	liquid.registerFilter('cmp', cmpFilter);
}
