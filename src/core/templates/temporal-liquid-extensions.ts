import { isValidReferenceTimeMs, parseTemporalExpr } from '@core/search';
import { Context, defaultOperators, evalQuotedToken, type Liquid, TypeGuards } from 'liquidjs';
import { formatMomentDate, isValidIanaTimeZone } from './moment-date-formatter';
import {
	assertAllowedNamedKeys,
	assertNoAsClauses,
	assertNoDirectionModifiers,
	type EvaluatedArgList,
	markStructuredEagerFilter,
	registerFilterPass1Validator,
} from './rhizome-arg-parser';
import { evalLiquidBinaryOperator, evalLiquidUnaryNot } from './liquid-4vl-predicates';
import { buildRhizomeOperators } from './rhizome-operators';
import { normalizeRelativeTemporalString, TemporalDrop, unwrapLiquidValue } from './temporal-drop';
import { installTemporalTokenizerExtensions } from './temporal-range-tokenizer';

/**
 * Symbol key used to attach unshadowable temporal metadata (`timeZone` and `referenceTimeMs`)
 * onto the root LiquidJS template scope (`ctx.globals`).
 */
export const TEMPORAL_CONTEXT_META_SYMBOL = Symbol.for('rhizome.temporalContextMeta');

/**
 * Symbol key used to attach the owning `Liquid` instance onto `liquid.options` (`ctx.opts`).
 */
export const LIQUID_INSTANCE_SYMBOL = Symbol.for('rhizome.liquidInstance');

/**
 * Attaches `liquid` onto `liquid.options` under `LIQUID_INSTANCE_SYMBOL`.
 */
export function attachLiquidInstanceToOptions(liquid: Liquid): void {
	const opts = liquid.options as unknown as Record<PropertyKey, unknown>;
	if (opts && typeof opts === 'object' && opts[LIQUID_INSTANCE_SYMBOL] !== liquid) {
		Object.defineProperty(opts, LIQUID_INSTANCE_SYMBOL, {
			value: liquid,
			enumerable: false,
			configurable: true,
			writable: true,
		});
	}
}

/**
 * Reads the owning `Liquid` instance from a LiquidJS `Context` (`ctx.opts`), if attached.
 */
export function readContextLiquidInstance(ctx: Context | undefined): Liquid | undefined {
	if (!ctx) return undefined;
	const opts = (ctx as unknown as { opts?: Record<PropertyKey, unknown> }).opts;
	const candidate = opts?.[LIQUID_INSTANCE_SYMBOL];
	return candidate && typeof candidate === 'object' && 'filters' in candidate
		? (candidate as Liquid)
		: undefined;
}

/**
 * Mutable heading level state holder attached to `TemporalContextMeta`.
 */
export interface HeadingContextState {
	level: number;
	readonly initialLevel: number;
}

/**
 * Normalizes an optional initial host heading level into an integer in `[0, 6]`.
 */
export function normalizeInitialHeadingLevel(raw: unknown): number {
	if (typeof raw !== 'number' || !Number.isFinite(raw)) {
		return 0;
	}
	return Math.max(0, Math.min(6, Math.trunc(raw)));
}

/**
 * Pinned temporal, locale, and heading evaluation metadata attached to the root template context.
 */
export interface TemporalContextMeta {
	readonly timeZone: string;
	readonly referenceTimeMs: number;
	readonly language?: string | undefined;
	readonly headingState?: HeadingContextState | undefined;
}

/**
 * Resolves the host system's local IANA time zone identifier, falling back to `'UTC'`.
 */
export function resolveDefaultSystemTimeZone(): string {
	try {
		const sysTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
		if (typeof sysTz === 'string' && sysTz.trim().length > 0) {
			const trimmed = sysTz.trim();
			if (isValidIanaTimeZone(trimmed)) {
				return trimmed;
			}
		}
	} catch {
		// Fall back to 'UTC'
	}
	return 'UTC';
}

/**
 * Validates that `raw` is a supported IANA time zone identifier, defaulting to system TZ when
 * `undefined` and falling back to `'UTC'` when invalid.
 */
export function resolveValidTimeZone(raw: unknown): string {
	if (raw === undefined) {
		return resolveDefaultSystemTimeZone();
	}
	if (typeof raw !== 'string') {
		return 'UTC';
	}
	const trimmed = raw.trim();
	if (trimmed.length === 0) {
		return 'UTC';
	}
	return isValidIanaTimeZone(trimmed) ? trimmed : 'UTC';
}

function isTemporalContextMeta(val: unknown): val is TemporalContextMeta {
	if (!val || typeof val !== 'object') {
		return false;
	}
	const candidate = val as { timeZone?: unknown; referenceTimeMs?: unknown };
	return (
		typeof candidate.timeZone === 'string' &&
		candidate.timeZone.length > 0 &&
		isValidReferenceTimeMs(candidate.referenceTimeMs)
	);
}

/**
 * Reads the pinned `{ timeZone, referenceTimeMs, language }` from a LiquidJS `Context`.
 */
export function readContextTemporalMeta(ctx: Context | undefined): TemporalContextMeta {
	if (!ctx) {
		return { timeZone: resolveDefaultSystemTimeZone(), referenceTimeMs: Date.now() };
	}

	const ctxInternal = ctx as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const symbolFromGlobals = ctxInternal.globals?.[TEMPORAL_CONTEXT_META_SYMBOL];
	if (isTemporalContextMeta(symbolFromGlobals)) {
		return symbolFromGlobals;
	}
	const symbolFromEnvs = ctxInternal.environments?.[TEMPORAL_CONTEXT_META_SYMBOL];
	if (isTemporalContextMeta(symbolFromEnvs)) {
		return symbolFromEnvs;
	}

	const rawTz: unknown = ctx.getSync(['@tz']);
	const timeZone = resolveValidTimeZone(rawTz);
	const rawNow: unknown = ctx.getSync(['@now']);
	const referenceTimeMs =
		rawNow instanceof TemporalDrop && isValidReferenceTimeMs(rawNow.referenceTimeMs)
			? rawNow.referenceTimeMs
			: Date.now();
	const rawLang: unknown = ctx.getSync(['@language']);
	const language =
		typeof rawLang === 'string' && rawLang.trim().length > 0 ? rawLang.trim() : 'en';
	return { timeZone, referenceTimeMs, language };
}

/**
 * Reads the mutable `HeadingContextState` attached to `ctx`, if present.
 */
export function readContextHeadingState(ctx: Context | undefined): HeadingContextState | null {
	if (!ctx) {
		return null;
	}
	const ctxInternal = ctx as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const symbolFromGlobals = ctxInternal.globals?.[TEMPORAL_CONTEXT_META_SYMBOL];
	if (isTemporalContextMeta(symbolFromGlobals) && symbolFromGlobals.headingState) {
		return symbolFromGlobals.headingState;
	}
	const symbolFromEnvs = ctxInternal.environments?.[TEMPORAL_CONTEXT_META_SYMBOL];
	if (isTemporalContextMeta(symbolFromEnvs) && symbolFromEnvs.headingState) {
		return symbolFromEnvs.headingState;
	}
	return null;
}

/**
 * Returns the mutable `HeadingContextState` for `ctx`, lazily creating one if absent.
 */
export function getOrCreateContextHeadingState(ctx: Context): HeadingContextState {
	const existing = readContextHeadingState(ctx);
	if (existing) {
		return existing;
	}
	const ctxInternal = ctx as unknown as {
		globals?: Record<PropertyKey, unknown>;
	};
	if (!ctxInternal.globals || typeof ctxInternal.globals !== 'object') {
		ctxInternal.globals = {};
	}
	const headingState: HeadingContextState = { level: 0, initialLevel: 0 };
	const currentMeta = ctxInternal.globals[TEMPORAL_CONTEXT_META_SYMBOL];
	const baseMeta = isTemporalContextMeta(currentMeta)
		? currentMeta
		: { timeZone: resolveDefaultSystemTimeZone(), referenceTimeMs: Date.now() };
	Object.defineProperty(ctxInternal.globals, TEMPORAL_CONTEXT_META_SYMBOL, {
		value: Object.freeze({ ...baseMeta, headingState }),
		enumerable: false,
		configurable: true,
		writable: true,
	});
	return headingState;
}

/**
 * Reads the current logical heading level from `ctx` (`0` when outside any heading).
 */
export function readContextHeadingLevel(ctx: Context | undefined): number {
	return readContextHeadingState(ctx)?.level ?? 0;
}

/**
 * Builds the custom LiquidJS operator table combining arithmetic/duration operators with
 * 4-valued epistemic and interval-aware `TemporalDrop` comparisons.
 */
export function createRhizomeLiquidOperators(): typeof defaultOperators {
	const withArithmetic = buildRhizomeOperators(defaultOperators);
	return {
		...withArithmetic,
		'==': (l: unknown, r: unknown, ctx: Context) => evalLiquidBinaryOperator('==', l, r, ctx),
		'!=': (l: unknown, r: unknown, ctx: Context) => evalLiquidBinaryOperator('!=', l, r, ctx),
		'>': (l: unknown, r: unknown, ctx: Context) => evalLiquidBinaryOperator('>', l, r, ctx),
		'<': (l: unknown, r: unknown, ctx: Context) => evalLiquidBinaryOperator('<', l, r, ctx),
		'>=': (l: unknown, r: unknown, ctx: Context) => evalLiquidBinaryOperator('>=', l, r, ctx),
		'<=': (l: unknown, r: unknown, ctx: Context) => evalLiquidBinaryOperator('<=', l, r, ctx),
		contains: (l: unknown, r: unknown, ctx: Context) =>
			evalLiquidBinaryOperator('contains', l, r, ctx),
		matches: (l: unknown, r: unknown, ctx: Context) =>
			evalLiquidBinaryOperator('matches', l, r, ctx),
		is: (l: unknown, r: unknown, ctx: Context) => evalLiquidBinaryOperator('is', l, r, ctx),
		not: (operand: unknown, ctx: Context) => evalLiquidUnaryNot(operand, ctx),
		and: (l: unknown, r: unknown, ctx: Context) => evalLiquidBinaryOperator('and', l, r, ctx),
		or: (l: unknown, r: unknown, ctx: Context) => evalLiquidBinaryOperator('or', l, r, ctx),
	} as unknown as typeof defaultOperators;
}

const STRFTIME_DIRECTIVE_RE = /%[a-zA-Z%-]/;

function validateDateFilterArgs(
	args: Parameters<typeof assertNoDirectionModifiers>[0],
	_name: string,
	err: (message: string) => Error,
): void {
	assertNoDirectionModifiers(args, "'| date'", err);
	assertNoAsClauses(args, "'| date'", err);
	assertAllowedNamedKeys(args, new Set(['tz']), "'| date'", err);
	if (args.positional.length > 1) {
		throw err(
			"'| date' accepts at most 1 format/preset argument; pass timezone via named 'tz:' (e.g. '| date: \"YYYY-MM-DD\", tz: \"UTC\"').",
		);
	}
	if (args.positional.length === 1 && TypeGuards.isQuotedToken(args.positional[0]!.expr)) {
		const fmt = evalQuotedToken(args.positional[0]!.expr);
		if (STRFTIME_DIRECTIVE_RE.test(fmt)) {
			throw err(
				`strftime directives ('${fmt}') are retired in '| date': use Obsidian Moment tokens ('YYYY-MM-DD', 'HH:mm') or a preset ('"iso"', '"short"', '"medium"', '"long"', '"full"').`,
			);
		}
	}
}

function resolveEpochMsAndTz(
	v: unknown,
	ctx: Context | undefined,
	explicitTz?: unknown,
): { epochMs: number | null; effectiveTz: unknown; fallbackTimeZone: string; locale: string } {
	const meta = readContextTemporalMeta(ctx);
	const { timeZone, referenceTimeMs } = meta;
	const locale = meta.language && meta.language.trim().length > 0 ? meta.language.trim() : 'en';
	const unwrapped = unwrapLiquidValue(v);
	const unwrappedTz = explicitTz !== undefined ? unwrapLiquidValue(explicitTz) : undefined;
	const baseTz = unwrapped instanceof TemporalDrop ? unwrapped.timeZone : timeZone;
	const effectiveTz = unwrappedTz !== undefined && unwrappedTz !== null ? unwrappedTz : baseTz;

	if (unwrapped instanceof TemporalDrop) {
		return { epochMs: unwrapped.start, effectiveTz, fallbackTimeZone: baseTz, locale };
	}
	if (typeof unwrapped === 'number' && Number.isFinite(unwrapped)) {
		return { epochMs: unwrapped, effectiveTz, fallbackTimeZone: baseTz, locale };
	}
	if (unwrapped instanceof Date) {
		const ms = unwrapped.getTime();
		return {
			epochMs: Number.isFinite(ms) ? ms : null,
			effectiveTz,
			fallbackTimeZone: baseTz,
			locale,
		};
	}
	if (typeof unwrapped === 'string') {
		const trimmed = unwrapped.trim();
		if (trimmed.length === 0) {
			return { epochMs: null, effectiveTz, fallbackTimeZone: baseTz, locale };
		}
		if (/^[+-]?\d+$/.test(trimmed)) {
			return { epochMs: Number(trimmed), effectiveTz, fallbackTimeZone: baseTz, locale };
		}
		const parsed = parseTemporalExpr(normalizeRelativeTemporalString(trimmed), {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		if (parsed.ok) {
			return {
				epochMs: parsed.interval.start,
				effectiveTz,
				fallbackTimeZone: baseTz,
				locale,
			};
		}
		const fallbackParsedMs = Date.parse(trimmed);
		if (Number.isFinite(fallbackParsedMs)) {
			return { epochMs: fallbackParsedMs, effectiveTz, fallbackTimeZone: baseTz, locale };
		}
	}
	return { epochMs: null, effectiveTz, fallbackTimeZone: baseTz, locale };
}

/**
 * Unified Moment + preset `date` filter:
 * `val | date [: <FormatOrPresetExpr>, tz: <TzExpr>]`.
 */
export const rhizomeDateFilter = markStructuredEagerFilter(function rhizomeDateFilterImpl(
	this: { context?: Context } | void,
	value: unknown,
	args: EvaluatedArgList,
): unknown {
	const ctx = this && typeof this === 'object' ? this.context : undefined;
	const explicitTz = args.named.get('tz');
	const { epochMs, effectiveTz, fallbackTimeZone, locale } = resolveEpochMsAndTz(
		value,
		ctx,
		explicitTz,
	);
	if (epochMs === null) {
		return value;
	}

	const rawFormat =
		args.positional.length > 0 ? unwrapLiquidValue(args.positional[0]) : undefined;
	let formatStr: string;
	if (rawFormat === undefined || rawFormat === null) {
		formatStr = 'iso';
	} else if (typeof rawFormat === 'string') {
		formatStr = rawFormat;
	} else if (typeof rawFormat === 'number' || typeof rawFormat === 'boolean') {
		formatStr = String(rawFormat);
	} else {
		return '';
	}

	if (STRFTIME_DIRECTIVE_RE.test(formatStr)) {
		throw new Error(
			`strftime directives ('${formatStr}') are retired in '| date': use Obsidian Moment tokens ('YYYY-MM-DD', 'HH:mm') or a preset ('"iso"', '"short"', '"medium"', '"long"', '"full"').`,
		);
	}

	return formatMomentDate(epochMs, formatStr, effectiveTz, fallbackTimeZone, locale);
});

/**
 * Registers the Rhizome `date` filter and kernel/tokenizer extensions on `liquid`.
 */
export function registerTemporalLiquidExtensions(liquid: Liquid): void {
	registerFilterPass1Validator('date', validateDateFilterArgs);
	installTemporalTokenizerExtensions();
	attachLiquidInstanceToOptions(liquid);
	liquid.registerFilter('date', rhizomeDateFilter);
}
