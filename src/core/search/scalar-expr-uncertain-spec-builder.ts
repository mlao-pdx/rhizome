import { detectIntervalClockGrain, MS_PER_DAY, toMeanDurationMs } from './duration-algebra';
import type { ObjectCollectionName } from './collection-schema';
import {
	UncertainSpec,
	type UncertainDomain,
	type UncertainDurationUnit,
	type UncertainTemporalGrain,
} from '../uncertain/uncertain-spec';
import { validateUncertainOrdering } from '../uncertain/uncertain-syntax';
import {
	coerceOutcomeValueToInterval,
	coerceOutcomeValueToNumber,
	makeTier1Constant,
} from './scalar-expr-combine';
import type {
	CompiledScalarExpr,
	ScalarExprValue,
	ScalarOutcome,
	StaticExprDomainHint,
} from './scalar-expr-plan-types';
import type {
	DocumentEvaluationContext,
	NormalizedDocument,
	ObsidianPropertyType,
	QueryScalarExpr,
	QueryUncertainExpr,
	ResolvedEngineConfig,
} from './types';
import type { CalendarShiftMemo } from './temporal-shift';

export function buildUncertainSpecFromEvaluatedEndpoints(params: {
	readonly arity: 1 | 2 | 3;
	readonly isPercentEvent: boolean;
	readonly minVal: ScalarExprValue | null;
	readonly lowVal: ScalarExprValue;
	readonly likelyVal: ScalarExprValue | null;
	readonly highVal: ScalarExprValue;
	readonly maxVal: ScalarExprValue | null;
	readonly timeZone: string;
	readonly raw: string;
}): UncertainSpec | null {
	const { arity, isPercentEvent, minVal, lowVal, likelyVal, highVal, maxVal, timeZone, raw } =
		params;

	if (arity === 1 && isPercentEvent) {
		const p = lowVal.kind === 'number' ? lowVal.value : null;
		if (p === null || !Number.isFinite(p) || p < 0 || p > 1) return null;
		return new UncertainSpec({
			domain: 'boolean',
			arity: 1,
			min: 0,
			low: p,
			likely: null,
			high: p,
			max: 1,
			isPercent: true,
		});
	}

	const present = [minVal, lowVal, likelyVal, highVal, maxVal].filter(
		(v): v is ScalarExprValue => v !== null,
	);
	if (present.some((v) => v.kind === 'uncertain' || v.kind === 'numeric_interval')) {
		return null;
	}

	if (present.every((v) => v.kind === 'duration')) {
		const durs = [minVal, lowVal, likelyVal, highVal, maxVal].map((v) =>
			v?.kind === 'duration' ? v.span : null,
		);
		const anyMs = durs.some((d) => d !== null && d.grain !== 'day');
		const grain: 'day' | 'ms' = anyMs ? 'ms' : 'day';
		const toNum = (d: NonNullable<(typeof durs)[number]> | null): number | null => {
			if (!d) return null;
			const ms = toMeanDurationMs(d);
			return grain === 'day' ? ms / MS_PER_DAY : ms;
		};
		const [mn = null, lo = null, lk = null, hi = null, mx = null] = [
			toNum(durs[0] ?? null),
			toNum(durs[1] ?? null),
			toNum(durs[2] ?? null),
			toNum(durs[3] ?? null),
			toNum(durs[4] ?? null),
		];
		if (lo === null || hi === null) return null;
		if (validateUncertainOrdering(mn, lo, lk, hi, mx, raw) !== null) return null;
		const lowDur = durs[1];
		const unit: UncertainDurationUnit =
			(lowDur && lowDur.steps ? lowDur.steps[0]?.unit : undefined) ??
			(grain === 'day' ? 'd' : 'min');
		return new UncertainSpec({
			domain: 'duration',
			arity,
			min: mn,
			low: lo,
			likely: lk,
			high: hi,
			max: mx,
			durationUnit: unit,
			durationGrain: grain,
		});
	}

	const maybeInts = [minVal, lowVal, likelyVal, highVal, maxVal].map((v) =>
		v ? coerceOutcomeValueToInterval(v, timeZone) : null,
	);
	if (
		present.some((v) => v.kind === 'temporal') &&
		[minVal, lowVal, likelyVal, highVal, maxVal].every(
			(v, idx) => v === null || maybeInts[idx] !== null,
		)
	) {
		const nonNullInts = maybeInts.filter((x): x is NonNullable<typeof x> => x !== null);
		let anyClock = false;
		let bestGrain: UncertainTemporalGrain = 'day';
		const rank: Record<UncertainTemporalGrain, number> = {
			day: 0,
			minute: 1,
			second: 2,
			ms: 3,
		};
		for (const it of nonNullInts) {
			const cg = detectIntervalClockGrain(it, timeZone);
			if (cg) {
				anyClock = true;
				if (rank[cg] > rank[bestGrain]) bestGrain = cg;
			}
		}
		const [mn = null, lo = null, lk = null, hi = null, mx = null] = maybeInts.map((it) =>
			it ? it.start : null,
		);
		if (lo === null || hi === null) return null;
		if (validateUncertainOrdering(mn, lo, lk, hi, mx, raw) !== null) return null;
		const dom: UncertainDomain = anyClock ? 'datetime' : 'date';
		return new UncertainSpec({
			domain: dom,
			arity,
			min: mn,
			low: lo,
			likely: lk,
			high: hi,
			max: mx,
			temporalGrain: anyClock ? bestGrain : 'day',
		});
	}

	const nums = [minVal, lowVal, likelyVal, highVal, maxVal].map((v) =>
		v ? coerceOutcomeValueToNumber(v) : null,
	);
	if (
		![minVal, lowVal, likelyVal, highVal, maxVal].every(
			(v, idx) => v === null || nums[idx] !== null,
		)
	) {
		return null;
	}
	const pctFlags = present.map((v) => v.kind === 'number' && Boolean(v.isPercent));
	const hasPct = pctFlags.some(Boolean);
	const hasPlain = pctFlags.some((f) => !f);
	if (hasPct && hasPlain) return null;

	const [mn = null, lo = null, lk = null, hi = null, mx = null] = nums;
	if (lo === null || hi === null) return null;
	if (validateUncertainOrdering(mn, lo, lk, hi, mx, raw) !== null) return null;
	return new UncertainSpec({
		domain: 'number',
		arity,
		min: mn,
		low: lo,
		likely: lk,
		high: hi,
		max: mx,
		isPercent: hasPct,
	});
}

export function compileUncertainScalarExpr(
	expr: QueryUncertainExpr,
	expectedPropType: ObsidianPropertyType | null,
	resolvedConfig: ResolvedEngineConfig,
	referenceTimeMs: number,
	hostDoc: NormalizedDocument | null | undefined,
	collectionCtx: ObjectCollectionName | null,
	activeDomain: StaticExprDomainHint,
	compileChild: (
		sub: QueryScalarExpr,
		exp: ObsidianPropertyType | null,
		cfg: ResolvedEngineConfig,
		refMs: number,
		hDoc: NormalizedDocument | null | undefined,
		cCtx: ObjectCollectionName | null,
		dom?: StaticExprDomainHint,
	) => CompiledScalarExpr,
): CompiledScalarExpr {
	const cReq = (sub: QueryScalarExpr) =>
		compileChild(
			sub,
			expectedPropType,
			resolvedConfig,
			referenceTimeMs,
			hostDoc,
			collectionCtx,
			activeDomain,
		);
	const cOpt = (sub: QueryScalarExpr | null) => (sub ? cReq(sub) : null);
	const [minC, lowC, likelyC, highC, maxC] = [
		cOpt(expr.minExpr),
		cReq(expr.lowExpr),
		cOpt(expr.likelyExpr),
		cReq(expr.highExpr),
		cOpt(expr.maxExpr),
	];
	const allChildren = [minC, lowC, likelyC, highC, maxC].filter(
		(c): c is CompiledScalarExpr => c !== null,
	);
	if (allChildren.every((c) => c.tier === 1)) {
		const pickSingle = (c: CompiledScalarExpr | null) =>
			c === null
				? null
				: c.tier === 1 && c.outcomes.length === 1 && c.outcomes[0]!.state === 'value'
					? c.outcomes[0]!.value
					: undefined;
		const [mn, lo, lk, hi, mx] = [
			pickSingle(minC),
			pickSingle(lowC),
			pickSingle(likelyC),
			pickSingle(highC),
			pickSingle(maxC),
		];
		if (
			mn !== undefined &&
			lo !== undefined &&
			lo !== null &&
			lk !== undefined &&
			hi !== undefined &&
			hi !== null &&
			mx !== undefined
		) {
			const spec = buildUncertainSpecFromEvaluatedEndpoints({
				arity: expr.arity,
				isPercentEvent: expr.isPercentEvent,
				minVal: mn,
				lowVal: lo,
				likelyVal: lk,
				highVal: hi,
				maxVal: mx,
				timeZone: resolvedConfig.timeZone,
				raw: expr.raw,
			});
			if (!spec) return makeTier1Constant([{ state: 'invalid' }]);
			const seedTuple = {
				kind: 'local' as const,
				ownerName: 'query',
				exprOrdinal: expr.exprOrdinal,
				hitCount: 0,
			};
			return makeTier1Constant([
				{
					state: 'value',
					value: { kind: 'uncertain', spec, seedTuple, drop: null, raw: expr.raw },
				},
			]);
		}
	}
	return {
		tier: 3,
		kind: 'tier3_uncertain',
		arity: expr.arity,
		isPercentEvent: expr.isPercentEvent,
		minExpr: minC,
		lowExpr: lowC,
		likelyExpr: likelyC,
		highExpr: highC,
		maxExpr: maxC,
		exprOrdinal: expr.exprOrdinal,
		raw: expr.raw,
		timeZone: resolvedConfig.timeZone,
		closedWorldSubject: false,
	};
}

export function evalTier3UncertainOutcomes(
	expr: Extract<CompiledScalarExpr, { kind: 'tier3_uncertain' }>,
	doc: NormalizedDocument,
	ctx: DocumentEvaluationContext | undefined,
	activeItem: Record<string, unknown> | null,
	memo: CalendarShiftMemo | undefined,
	evalSub: (
		sub: CompiledScalarExpr,
		d: NormalizedDocument,
		c: DocumentEvaluationContext | undefined,
		a: Record<string, unknown> | null,
		m?: CalendarShiftMemo,
	) => readonly ScalarOutcome[],
): readonly ScalarOutcome[] {
	const evalPart = (sub: CompiledScalarExpr | null) =>
		sub ? evalSub(sub, doc, ctx, activeItem, memo) : null;
	const [mnO, loO, lkO, hiO, mxO] = [
		evalPart(expr.minExpr),
		evalPart(expr.lowExpr)!,
		evalPart(expr.likelyExpr),
		evalPart(expr.highExpr)!,
		evalPart(expr.maxExpr),
	];
	const allLists = [mnO, loO, lkO, hiO, mxO].filter(
		(l): l is readonly ScalarOutcome[] => l !== null,
	);
	if (allLists.some((l) => l.some((o) => o.state === 'invalid'))) return [{ state: 'invalid' }];
	if (allLists.some((l) => l.every((o) => o.state !== 'value'))) return [{ state: 'vacuous' }];
	const firstValue = (l: readonly ScalarOutcome[] | null) => {
		const found = l?.find((o) => o.state === 'value');
		return found?.state === 'value' ? found.value : null;
	};
	const [loVal, hiVal] = [firstValue(loO), firstValue(hiO)];
	if (!loVal || !hiVal) return [{ state: 'vacuous' }];
	const spec = buildUncertainSpecFromEvaluatedEndpoints({
		arity: expr.arity,
		isPercentEvent: expr.isPercentEvent,
		minVal: firstValue(mnO),
		lowVal: loVal,
		likelyVal: firstValue(lkO),
		highVal: hiVal,
		maxVal: firstValue(mxO),
		timeZone: expr.timeZone,
		raw: expr.raw,
	});
	if (!spec) return [{ state: 'invalid' }];
	return [
		{
			state: 'value',
			value: {
				kind: 'uncertain',
				spec,
				seedTuple: {
					kind: 'local',
					ownerName: doc.file.path,
					exprOrdinal: expr.exprOrdinal,
					hitCount: 0,
				},
				drop: null,
				raw: expr.raw,
			},
		},
	];
}
