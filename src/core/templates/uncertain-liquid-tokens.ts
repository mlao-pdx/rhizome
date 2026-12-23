import {
	detectIntervalClockGrain,
	MS_PER_DAY,
	parseSingleTemporalAtom,
	toMeanDurationMs,
} from '@core/search';
import {
	inflateUncertainSpec,
	isAnyUncertainDrop,
	UncertainSpec,
	type UncertainDomain,
	type UncertainDurationUnit,
	type UncertainTemporalGrain,
	validateUncertainOrdering,
} from '@core/uncertain';
import {
	type Context,
	evalToken,
	Expression,
	Token,
	TokenKind,
	type Tokenizer,
	type ValueToken,
} from 'liquidjs';
import { coerceToDurationSpan, isDurationDropInstance } from './duration-drop';
import { isPromiseLike } from './rhizome-sync-eval';
import { normalizeRelativeTemporalString, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { TEMPLATE_TARGET_STATE_SYMBOL } from './types';

function readContextSourcePath(ctx: Context): string | null {
	const cand = (ctx as unknown as { globals?: Record<PropertyKey, unknown> }).globals?.[
		TEMPLATE_TARGET_STATE_SYMBOL
	];
	if (cand && typeof cand === 'object' && 'sourcePath' in cand) {
		const sp = (cand as { sourcePath?: unknown }).sourcePath;
		return typeof sp === 'string' && sp.length > 0 ? sp : null;
	}
	return null;
}
import { readContextTemporalMeta } from './temporal-liquid-extensions';
import {
	attachUncertainSeedState,
	nextUncertainLocalOrInlineSeed,
	PERCENT_TOKEN_SYMBOL,
	PercentLiteralToken,
	PercentScalarCarrier,
	pushUncertainSeedOwner,
	readPercentLiteralToken,
	tryExtractPercentStepCarrier,
} from './uncertain-seed-state';

export {
	attachUncertainSeedState,
	nextUncertainLocalOrInlineSeed,
	PERCENT_TOKEN_SYMBOL,
	PercentLiteralToken,
	PercentScalarCarrier,
	pushUncertainSeedOwner,
	readPercentLiteralToken,
	tryExtractPercentStepCarrier,
};

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

interface ResolvedLiquidEndpoint {
	readonly kind: 'number' | 'percent' | 'duration_day' | 'duration_ms' | 'temporal';
	readonly num: number;
	readonly unit?: UncertainDurationUnit;
	readonly temporalGrain?: UncertainTemporalGrain;
}

function classifyEvaluatedEndpoint(
	rawVal: unknown,
	wasPercentToken: boolean,
	timeZone: string,
	referenceTimeMs: number,
): ResolvedLiquidEndpoint | null {
	const u = unwrapLiquidValue(rawVal);
	if (u === null || u === undefined || isAnyUncertainDrop(u)) return null;
	if (isDurationDropInstance(u)) {
		const span = coerceToDurationSpan(u);
		if (!span) return null;
		const ms = toMeanDurationMs(span);
		const isDay = span.grain === 'day';
		const unit = (span.steps ? span.steps[0]?.unit : undefined) ?? (isDay ? 'd' : 'min');
		return {
			kind: isDay ? 'duration_day' : 'duration_ms',
			num: isDay ? ms / MS_PER_DAY : ms,
			unit,
		};
	}
	if (u instanceof TemporalDrop) {
		const it = u.toDateInterval();
		const cg = detectIntervalClockGrain(it, timeZone);
		return {
			kind: 'temporal',
			num: it.start,
			temporalGrain: cg ?? 'day',
		};
	}
	if (typeof u === 'number') {
		if (!Number.isFinite(u)) return null;
		return { kind: wasPercentToken ? 'percent' : 'number', num: u === 0 ? 0 : u };
	}
	if (typeof u === 'string') {
		const parsed = parseSingleTemporalAtom(normalizeRelativeTemporalString(u.trim()), {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		if (parsed.ok) {
			const cg = detectIntervalClockGrain(parsed.interval, timeZone);
			return { kind: 'temporal', num: parsed.interval.start, temporalGrain: cg ?? 'day' };
		}
	}
	return null;
}

export class UncertainLiteralExpression extends Expression {
	private readonly arity: 1 | 2 | 3;
	private readonly isPercentEvent: boolean;
	private readonly minTok: ValueToken | null;
	private readonly lowTok: ValueToken;
	private readonly likelyTok: ValueToken | null;
	private readonly highTok: ValueToken;
	private readonly maxTok: ValueToken | null;
	private readonly pctFlags: readonly boolean[];
	private readonly raw: string;

	public constructor(params: {
		readonly arity: 1 | 2 | 3;
		readonly isPercentEvent: boolean;
		readonly minTok: ValueToken | null;
		readonly lowTok: ValueToken;
		readonly likelyTok: ValueToken | null;
		readonly highTok: ValueToken;
		readonly maxTok: ValueToken | null;
		readonly pctFlags: readonly boolean[];
		readonly raw: string;
	}) {
		super([]);
		this.arity = params.arity;
		this.isPercentEvent = params.isPercentEvent;
		this.minTok = params.minTok;
		this.lowTok = params.lowTok;
		this.likelyTok = params.likelyTok;
		this.highTok = params.highTok;
		this.maxTok = params.maxTok;
		this.pctFlags = params.pctFlags;
		this.raw = params.raw;
	}

	public override valid(): boolean {
		return true;
	}

	public override *evaluate(ctx: Context): Generator<unknown, unknown, unknown> {
		const toks = [this.minTok, this.lowTok, this.likelyTok, this.highTok, this.maxTok];
		const vals: unknown[] = [];
		for (const t of toks) {
			if (!t) {
				vals.push(null);
				continue;
			}
			const step: unknown = evalToken(t, ctx, true);
			vals.push(
				isPromiseLike(step) ||
					(step && typeof (step as { next?: unknown }).next === 'function')
					? yield step
					: step,
			);
		}

		const { timeZone, referenceTimeMs, language } = readContextTemporalMeta(ctx);
		const hostDocPath = readContextSourcePath(ctx);
		const seedTuple = nextUncertainLocalOrInlineSeed(ctx, this);

		if (this.arity === 1 && this.isPercentEvent) {
			const u = unwrapLiquidValue(vals[1]);
			if (typeof u !== 'number' || !Number.isFinite(u) || u < 0 || u > 1) {
				throw new Error(
					`Probability in '${this.raw}' must evaluate to a percentage between 0% and 100%.`,
				);
			}
			const spec = new UncertainSpec({
				domain: 'boolean',
				arity: 1,
				min: 0,
				low: u,
				likely: null,
				high: u,
				max: 1,
				isPercent: true,
			});
			return inflateUncertainSpec(spec, seedTuple, {
				timeZone,
				referenceTimeMs,
				...(language ? { language } : {}),
				label: this.raw,
				docPath: hostDocPath,
			});
		}

		const resolved: (ResolvedLiquidEndpoint | null)[] = [];
		for (let i = 0; i < 5; i++) {
			if (!toks[i]) {
				resolved.push(null);
				continue;
			}
			const ep = classifyEvaluatedEndpoint(
				vals[i],
				Boolean(this.pctFlags[i]),
				timeZone,
				referenceTimeMs,
			);
			if (!ep) {
				throw new Error(
					`Uncertain endpoint '${toks[i]!.getText().trim()}' in '${this.raw}' did not evaluate to a valid number, percentage, duration, or date.`,
				);
			}
			resolved.push(ep);
		}

		const nonNull = resolved.filter((x): x is ResolvedLiquidEndpoint => x !== null);
		const hasPct = nonNull.some((x) => x.kind === 'percent');
		const hasNum = nonNull.some((x) => x.kind === 'number');
		if (hasPct && hasNum) {
			throw new Error(`Cannot mix percentage and plain number endpoints in '${this.raw}'.`);
		}
		const allDur = nonNull.every((x) => x.kind === 'duration_day' || x.kind === 'duration_ms');
		const allTemp = nonNull.every((x) => x.kind === 'temporal');
		const allNum = nonNull.every((x) => x.kind === 'number' || x.kind === 'percent');
		if (!allDur && !allTemp && !allNum) {
			throw new Error(`Endpoints in '${this.raw}' mix incompatible types.`);
		}

		let domain: UncertainDomain = 'number';
		let durationGrain: 'day' | 'ms' | undefined;
		let durationUnit: UncertainDurationUnit | undefined;
		let temporalGrain: UncertainTemporalGrain | undefined;

		if (allDur) {
			domain = 'duration';
			const anyMs = nonNull.some((x) => x.kind === 'duration_ms');
			durationGrain = anyMs ? 'ms' : 'day';
			durationUnit = resolved[1]!.unit ?? 'd';
			if (anyMs) {
				for (let i = 0; i < 5; i++) {
					const r = resolved[i];
					if (r && r.kind === 'duration_day') {
						resolved[i] = { ...r, kind: 'duration_ms', num: r.num * MS_PER_DAY };
					}
				}
			}
		} else if (allTemp) {
			const rank: Record<UncertainTemporalGrain, number> = {
				day: 0,
				minute: 1,
				second: 2,
				ms: 3,
			};
			const maxGrain = nonNull.reduce<UncertainTemporalGrain>(
				(acc, ep) =>
					rank[ep.temporalGrain ?? 'day'] > rank[acc] ? (ep.temporalGrain ?? 'day') : acc,
				'day',
			);
			domain = maxGrain === 'day' ? 'date' : 'datetime';
			temporalGrain = maxGrain;
		}

		const [mn = null, lo = null, lk = null, hi = null, mx = null] = resolved.map((r) =>
			r ? r.num : null,
		);
		if (lo === null || hi === null) {
			throw new Error(`Missing low or high endpoint in '${this.raw}'.`);
		}
		const ordErr = validateUncertainOrdering(mn, lo, lk, hi, mx, this.raw);
		if (ordErr) {
			const err = new Error(ordErr.message) as Error & { hint?: string };
			if (ordErr.hint) err.hint = ordErr.hint;
			throw err;
		}

		const spec = new UncertainSpec({
			domain,
			arity: this.arity,
			min: mn,
			low: lo,
			likely: lk,
			high: hi,
			max: mx,
			isPercent: hasPct,
			...(temporalGrain !== undefined ? { temporalGrain } : {}),
			...(durationUnit !== undefined ? { durationUnit } : {}),
			...(durationGrain !== undefined ? { durationGrain } : {}),
		});
		return inflateUncertainSpec(spec, seedTuple, {
			timeZone,
			referenceTimeMs,
			...(language ? { language } : {}),
			label: this.raw,
			docPath: hostDocPath,
		});
	}
}

export class UncertainLiteralToken extends Token {
	readonly initial: UncertainLiteralExpression;
	readonly filters: LiquidFilterToken[] = [];
	readonly innerTokens: readonly ValueToken[];
	readonly isPercentLiteral: boolean;

	constructor(
		initial: UncertainLiteralExpression,
		innerTokens: readonly ValueToken[],
		input: string,
		begin: number,
		end: number,
		file?: string,
		isPercentLiteral = false,
	) {
		super(TokenKind.FilteredValue, input, begin, end, file);
		this.initial = initial;
		this.innerTokens = innerTokens;
		this.isPercentLiteral = isPercentLiteral;
	}
}
