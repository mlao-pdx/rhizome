import { isVacuousOccurrence } from '@core/search';
import {
	isAnyUncertainDrop,
	UNCERTAIN_SCENARIO_COUNT,
	UncertainBoolean,
	UncertainDuration,
	UncertainNumber,
	UncertainNumericInterval,
	UncertainTemporalInterval,
} from '@core/uncertain';
import type { Context, Liquid } from 'liquidjs';
import {
	createNonIntegerSequenceRangeError,
	NumericIntervalDrop,
	unwrapCollectionInput,
} from './numeric-interval-drop';
import { getFilterContext, type LiquidFilterThis } from './projection-evaluator';
import { checkFilterRenderLimit, FILTER_LIMIT_CHECK_STRIDE } from './render-limits';
import { readRenderTelemetryCollector } from './render-telemetry';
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
	type PreparedSpawnTemplate,
	prepareDiscreteUniformTemplate,
	prepareEmpiricalBootstrapTemplate,
	prepareSpawnTemplateForDrop,
} from './spawn-bootstrap';
import { readTemplateTargetState, recordTemplateRuntimeDiagnostic } from './template-target-state';
import { MAX_RANGE_STEPS, readContextTemporalMeta, unwrapLiquidValue } from './temporal-drop';
import {
	getContextCsprng,
	getUncertainSeedState,
	nextUncertainLocalOrInlineSeed,
	PercentScalarCarrier,
} from './uncertain-seed-state';

const ALLOWED_SPAWN_KEYS: ReadonlySet<string> = new Set<string>();
const ALLOWED_DRAW_KEYS: ReadonlySet<string> = new Set<string>(['replace']);

registerFilterPass1Validator('spawn', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| spawn'", err);
	assertNoAsClauses(args, "'| spawn'", err);
	assertAllowedNamedKeys(args, ALLOWED_SPAWN_KEYS, "'| spawn'", err);
	if (args.positional.length > 1) {
		throw err(
			"'| spawn' accepts at most 1 positional count argument in 0..10,000 (e.g. '| spawn' or '| spawn: 12').",
		);
	}
});

registerFilterPass1Validator('draw', (args, _name, err) => {
	assertNoDirectionModifiers(args, "'| draw'", err);
	assertNoAsClauses(args, "'| draw'", err);
	assertAllowedNamedKeys(args, ALLOWED_DRAW_KEYS, "'| draw'", err);
	if (args.positional.length > 1) {
		throw err(
			"'| draw' accepts at most 1 positional count argument and optional 'replace: false' (e.g. '| draw' or '| draw: 3, replace: false').",
		);
	}
});

function parseOptionalCountArg(
	args: EvaluatedArgList,
	filterSyntax: string,
): { readonly hasCount: false } | { readonly hasCount: true; readonly count: number } {
	if (args.positional.length === 0) return { hasCount: false };
	const raw = args.positional[0];
	const u = isAnyUncertainDrop(raw) ? raw : unwrapLiquidValue(raw);
	if (
		isAnyUncertainDrop(u) ||
		typeof u !== 'number' ||
		!Number.isSafeInteger(u) ||
		u < 0 ||
		u > MAX_RANGE_STEPS
	) {
		const err = new Error(
			`Count argument in '${filterSyntax}' must evaluate to a crisp integer from 0 to ${String(MAX_RANGE_STEPS)}.`,
		) as Error & { hint?: string };
		err.hint = `Pass a whole-number count in 0..${String(MAX_RANGE_STEPS)} (e.g. '${filterSyntax}: 5').`;
		throw err;
	}
	return { hasCount: true, count: u };
}

function resolveFilterSiteIdentity(filterThis: LiquidFilterThis | void, fallback: object): object {
	if (filterThis && typeof filterThis === 'object') {
		const tok = (filterThis as { readonly token?: unknown }).token;
		if (tok && typeof tok === 'object') return tok;
		return filterThis;
	}
	return fallback;
}

function chargeContextMemoryBudget(ctx: Context, bytes: number): void {
	const mem = (ctx as unknown as { readonly memoryLimit?: { use(n: number): void } }).memoryLimit;
	if (mem && typeof mem.use === 'function' && bytes > 0) {
		mem.use(bytes);
	}
}

function runPreparedSpawnBatch(
	prepared: PreparedSpawnTemplate,
	countSpec: { readonly hasCount: false } | { readonly hasCount: true; readonly count: number },
	ctx: Context,
	siteObj: object,
	filterThis: LiquidFilterThis | void,
): unknown {
	if (!countSpec.hasCount) {
		chargeContextMemoryBudget(ctx, prepared.estimatedBytesPerDraw);
		return prepared.instantiate(nextUncertainLocalOrInlineSeed(ctx, siteObj));
	}
	if (countSpec.count === 0) return [];
	chargeContextMemoryBudget(ctx, prepared.estimatedBytesPerDraw * countSpec.count);
	const out = new Array(countSpec.count);
	for (let i = 0; i < countSpec.count; i++) {
		if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
			checkFilterRenderLimit(filterThis);
		}
		out[i] = prepared.instantiate(nextUncertainLocalOrInlineSeed(ctx, siteObj));
	}
	return out;
}

export const spawnFilter = markStructuredEagerFilter(function spawnFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): unknown {
	checkFilterRenderLimit(this);
	const countSpec = parseOptionalCountArg(args, '| spawn');
	const ctx: Context = getFilterContext(this);
	const state = readTemplateTargetState(ctx);
	const hostDocPath = state?.sourcePath && state.sourcePath.length > 0 ? state.sourcePath : null;
	const siteObj = resolveFilterSiteIdentity(this, args);

	if (input instanceof PercentScalarCarrier) {
		return countSpec.hasCount ? new Array(countSpec.count).fill(input) : input;
	}
	const u = isAnyUncertainDrop(input) ? input : unwrapLiquidValue(input);

	if (u === null || u === undefined || u === '' || isVacuousOccurrence(u)) {
		return countSpec.hasCount ? [] : null;
	}
	if (Array.isArray(u) && u.length === 0) {
		return countSpec.hasCount ? [] : null;
	}
	if (u instanceof NumericIntervalDrop) {
		if (!Number.isSafeInteger(u.low) || !Number.isSafeInteger(u.high)) {
			throw createNonIntegerSequenceRangeError(u, '| spawn');
		}
		if (u.high - u.low + 1 > MAX_RANGE_STEPS) {
			throw new Error(
				`Numeric range '${u.raw}' exceeds maximum allowed limit of ${String(MAX_RANGE_STEPS)} steps in '| spawn'.`,
			);
		}
		return runPreparedSpawnBatch(
			prepareDiscreteUniformTemplate(u, hostDocPath),
			countSpec,
			ctx,
			siteObj,
			this,
		);
	}

	if (isAnyUncertainDrop(u)) {
		return runPreparedSpawnBatch(
			prepareSpawnTemplateForDrop(u, hostDocPath, 'spawn'),
			countSpec,
			ctx,
			siteObj,
			this,
		);
	}

	if (Array.isArray(u)) {
		if (countSpec.hasCount && countSpec.count === 0) return [];
		const meta = readContextTemporalMeta(ctx);
		const lang = meta.language?.trim() || 'en';
		const prepared = prepareEmpiricalBootstrapTemplate(
			u,
			hostDocPath,
			meta.timeZone,
			meta.referenceTimeMs,
			lang,
		);
		if (prepared.kind === 'empty') {
			return countSpec.hasCount ? [] : null;
		}
		if (prepared.kind === 'invalid') {
			recordTemplateRuntimeDiagnostic(state, {
				code: 'SPAWN_BOOTSTRAP_WARNING',
				severity: 'warning',
				issue: "'| spawn' received an array of non-numeric, note, or mixed elements and returned null.",
				hint: "Use '| draw' to pick random items from a text or note list, or project a numeric/duration/date field first with '| map: .field | spawn'.",
				span: null,
				file: null,
			});
			return countSpec.hasCount ? [] : null;
		}
		return runPreparedSpawnBatch(prepared.template, countSpec, ctx, siteObj, this);
	}

	chargeContextMemoryBudget(ctx, countSpec.hasCount ? countSpec.count * 8 : 0);
	return countSpec.hasCount ? new Array(countSpec.count).fill(input) : input;
});

function realizeSingleUncertainScenario(u: unknown, idx: number): unknown {
	if (
		u instanceof UncertainNumber ||
		u instanceof UncertainBoolean ||
		u instanceof UncertainDuration ||
		u instanceof UncertainTemporalInterval
	) {
		return u.sampleAt(idx);
	}
	if (u instanceof UncertainNumericInterval) {
		const iv = u.sampleAt(idx);
		return new NumericIntervalDrop(iv.start, iv.end, `${String(iv.start)}..${String(iv.end)}`);
	}
	return u;
}

export const drawFilter = markStructuredEagerFilter(function drawFilterImpl(
	this: LiquidFilterThis | void,
	input: unknown,
	args: EvaluatedArgList = EMPTY_EVALUATED_ARG_LIST,
): unknown {
	checkFilterRenderLimit(this);
	const ctx: Context = getFilterContext(this);
	const seedState = getUncertainSeedState(ctx);
	if (seedState?.exportSeedKey !== null && seedState?.exportSeedKey !== undefined) {
		const err = new Error(
			"Non-deterministic '| draw' is not permitted inside '{% export %}' codeblocks.",
		) as Error & { hint?: string };
		err.hint =
			"Use '| spawn' inside '{% export %}' blocks to export deterministic distributions, and '| draw' where you consume or insert them.";
		throw err;
	}

	const countSpec = parseOptionalCountArg(args, '| draw');
	const rawReplace = args.named.get('replace');
	let replace = true;
	if (rawReplace !== undefined && rawReplace !== null) {
		const uRep = unwrapLiquidValue(rawReplace);
		if (typeof uRep !== 'boolean') {
			throw new Error("Option 'replace:' in '| draw' must evaluate to 'true' or 'false'.");
		}
		replace = uRep;
	}

	const csprng = getContextCsprng(ctx);

	if (isAnyUncertainDrop(input)) {
		if (!countSpec.hasCount) {
			return realizeSingleUncertainScenario(
				input,
				csprng.pickIndex(UNCERTAIN_SCENARIO_COUNT),
			);
		}
		if (countSpec.count === 0) return [];
		chargeContextMemoryBudget(ctx, countSpec.count * 32);
		if (replace) {
			const out = new Array(countSpec.count);
			for (let i = 0; i < countSpec.count; i++) {
				if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) {
					checkFilterRenderLimit(this);
				}
				out[i] = realizeSingleUncertainScenario(
					input,
					csprng.pickIndex(UNCERTAIN_SCENARIO_COUNT),
				);
			}
			return out;
		}
		const indices = new Array<number>(UNCERTAIN_SCENARIO_COUNT);
		for (let i = 0; i < UNCERTAIN_SCENARIO_COUNT; i++) indices[i] = i;
		if (countSpec.count > UNCERTAIN_SCENARIO_COUNT) {
			readRenderTelemetryCollector(ctx)?.recordDrawClamp(
				countSpec.count,
				UNCERTAIN_SCENARIO_COUNT,
			);
		}
		const picked = csprng.sampleWithoutReplacement(indices, countSpec.count);
		return picked.map((idx, i) => {
			if ((i & (FILTER_LIMIT_CHECK_STRIDE - 1)) === 0) checkFilterRenderLimit(this);
			return realizeSingleUncertainScenario(input, idx);
		});
	}

	const rawUnwrapped = unwrapLiquidValue(input);
	if (rawUnwrapped === null || rawUnwrapped === undefined || isVacuousOccurrence(rawUnwrapped)) {
		return countSpec.hasCount ? [] : null;
	}

	if (rawUnwrapped instanceof NumericIntervalDrop) {
		const seq = unwrapCollectionInput(rawUnwrapped, '| draw') as number[];
		if (!countSpec.hasCount) return seq[csprng.pickIndex(seq.length)]!;
		if (countSpec.count === 0) return [];
		chargeContextMemoryBudget(ctx, countSpec.count * 16);
		if (!replace && countSpec.count > seq.length) {
			readRenderTelemetryCollector(ctx)?.recordDrawClamp(countSpec.count, seq.length);
		}
		return replace
			? csprng.sampleWithReplacement(seq, countSpec.count)
			: csprng.sampleWithoutReplacement(seq, countSpec.count);
	}

	if (Array.isArray(rawUnwrapped)) {
		if (rawUnwrapped.length === 0) return countSpec.hasCount ? [] : null;
		if (!countSpec.hasCount) return rawUnwrapped[csprng.pickIndex(rawUnwrapped.length)];
		if (countSpec.count === 0) return [];
		chargeContextMemoryBudget(ctx, countSpec.count * 16);
		if (!replace && countSpec.count > rawUnwrapped.length) {
			readRenderTelemetryCollector(ctx)?.recordDrawClamp(
				countSpec.count,
				rawUnwrapped.length,
			);
		}
		return replace
			? csprng.sampleWithReplacement(rawUnwrapped, countSpec.count)
			: csprng.sampleWithoutReplacement(rawUnwrapped, countSpec.count);
	}

	if (!countSpec.hasCount) return input;
	if (countSpec.count === 0) return [];
	if (!replace) {
		if (countSpec.count > 1) {
			readRenderTelemetryCollector(ctx)?.recordDrawClamp(countSpec.count, 1);
		}
		return [input];
	}
	chargeContextMemoryBudget(ctx, countSpec.count * 16);
	return new Array(countSpec.count).fill(input);
});

export function registerSpawnDrawLiquidFilters(liquid: Liquid): void {
	liquid.registerFilter('spawn', spawnFilter);
	liquid.registerFilter('draw', drawFilter);
}
