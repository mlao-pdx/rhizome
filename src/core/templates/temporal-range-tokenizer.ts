import { MAX_SAFE_EPOCH_MS, parseSingleTemporalAtom } from '@core/search';
import { type Context, Drop, Token, TokenKind } from 'liquidjs';
import {
	combineTemporalRange,
	MAX_RANGE_STEPS,
	normalizeRelativeTemporalString,
	TemporalDrop,
	unwrapLiquidValue,
} from './temporal-drop';
import { installRhizomeKernelPatches } from './rhizome-kernel-patches';
import { readContextTemporalMeta } from './temporal-liquid-extensions';

const FINITE_NUMBER_STRING_RE = /^[+-]?\d+(?:\.\d+)?$/;
const RANGE_EVAL_META_SYMBOL = Symbol.for('rhizome.rangeEvalTokenMeta');

/**
 * Metadata captured at tokenize time for a `lhs..rhs` or `(lhs..rhs)` range expression.
 */
export interface RangeTokenMetadata {
	readonly lhsRaw: string;
	readonly rhsRaw: string;
	readonly lhsIsNumberLiteral: boolean;
	readonly rhsIsNumberLiteral: boolean;
	readonly isParenthesized: boolean;
}

/**
 * Parses `val` as a finite number only when `val` is an actual `number` or a non-empty
 * decimal numeric string. Returns `null` for `null`, `undefined`, booleans, `""`, objects,
 * `TemporalDrop`, and non-numeric strings.
 */
export function parseFiniteRangeNumber(val: unknown): number | null {
	const unwrapped = unwrapLiquidValue(val);
	if (typeof unwrapped === 'number') {
		return Number.isFinite(unwrapped) ? unwrapped : null;
	}
	if (typeof unwrapped === 'string') {
		const trimmed = unwrapped.trim();
		if (trimmed.length > 0 && FINITE_NUMBER_STRING_RE.test(trimmed)) {
			const parsed = Number(trimmed);
			return Number.isFinite(parsed) ? parsed : null;
		}
	}
	return null;
}

/**
 * Coerces a non-numeric range endpoint (`TemporalDrop` or non-empty temporal string)
 * into a `TemporalDrop`, returning `null` if it is not a valid temporal atom.
 */
export function coerceNonNumericEndpointToTemporalDrop(
	val: unknown,
	timeZone: string,
	referenceTimeMs: number,
): TemporalDrop | null {
	const unwrapped = unwrapLiquidValue(val);
	if (unwrapped instanceof TemporalDrop) return unwrapped;
	if (typeof unwrapped === 'string') {
		const trimmed = unwrapped.trim();
		if (trimmed.length === 0) return null;
		const res = parseSingleTemporalAtom(normalizeRelativeTemporalString(trimmed), {
			allowYearOnly: true,
			allowRelative: true,
			timeZone,
			referenceTimeMs,
		});
		if (res.ok) return TemporalDrop.fromDateInterval(res.interval, timeZone, referenceTimeMs);
	}
	return null;
}

/**
 * Coerces a numeric range endpoint to a `TemporalDrop` when paired with a temporal endpoint:
 * - Bare 4-digit integer literals (`1000..9999` in template source, e.g. `2020..today`) are
 *   interpreted as year-grain intervals.
 * - Safe-integer numeric variables or non-4-digit integer literals (e.g. `file.created..today`,
 *   including `0`) are interpreted as epoch milliseconds at `'minute'` display grain.
 */
export function coerceNumericEndpointToTemporalDrop(
	num: number,
	rawExpr: string,
	isNumberLiteral: boolean,
	timeZone: string,
	referenceTimeMs: number,
): TemporalDrop | null {
	if (!Number.isSafeInteger(num)) return null;
	if (isNumberLiteral && num >= 1000 && num <= 9999) {
		const res = parseSingleTemporalAtom(String(num), {
			allowYearOnly: true,
			allowRelative: false,
			timeZone,
			referenceTimeMs,
		});
		if (res.ok) return TemporalDrop.fromDateInterval(res.interval, timeZone, referenceTimeMs);
	}
	if (Math.abs(num) <= MAX_SAFE_EPOCH_MS) {
		return new TemporalDrop({
			start: num,
			end: num + 1,
			grain: 'minute',
			isRange: false,
			timeZone,
			referenceTimeMs,
			raw: rawExpr,
		});
	}
	return null;
}

function isNonEmptyNonNumericString(val: unknown): boolean {
	const unwrapped = unwrapLiquidValue(val);
	if (typeof unwrapped !== 'string') return false;
	const trimmed = unwrapped.trim();
	return trimmed.length > 0 && !FINITE_NUMBER_STRING_RE.test(trimmed);
}

function wrapDropAsMethodMissingProxy(drop: Drop): Drop {
	return new Proxy(drop, {
		get(target, prop) {
			return prop === 'liquidMethodMissing'
				? target.liquidMethodMissing.bind(target)
				: undefined;
		},
	});
}

class RangeRhsDrop extends Drop {
	private readonly lhsVal: unknown;
	private readonly meta: RangeTokenMetadata;
	private readonly capturedCtx: Context | undefined;

	public constructor(
		lhsVal: unknown,
		meta: RangeTokenMetadata,
		capturedCtx: Context | undefined,
	) {
		super();
		this.lhsVal = lhsVal;
		this.meta = meta;
		this.capturedCtx = capturedCtx;
		return wrapDropAsMethodMissingProxy(this) as this;
	}

	public override liquidMethodMissing(...args: [rhsVal?: unknown, ctx?: Context]): unknown {
		const effectiveRhsVal = args.length === 0 ? 'liquidMethodMissing' : args[0];
		const effectiveCtx = args.length >= 2 ? args[1] : this.capturedCtx;
		const { lhsRaw, rhsRaw, lhsIsNumberLiteral, rhsIsNumberLiteral, isParenthesized } =
			this.meta;

		const lhsUnwrapped = unwrapLiquidValue(this.lhsVal);
		const rhsUnwrapped = unwrapLiquidValue(effectiveRhsVal);
		const lhsNum = parseFiniteRangeNumber(lhsUnwrapped);
		const rhsNum = parseFiniteRangeNumber(rhsUnwrapped);

		if (
			lhsNum !== null &&
			rhsNum !== null &&
			!(lhsUnwrapped instanceof TemporalDrop) &&
			!(rhsUnwrapped instanceof TemporalDrop)
		) {
			if (rhsNum < lhsNum) return [];
			const length = Math.max(0, Math.floor(rhsNum) - Math.floor(lhsNum) + 1);
			if (length > MAX_RANGE_STEPS) {
				throw new Error(
					`Range '${lhsRaw}..${rhsRaw}' exceeds maximum length (${MAX_RANGE_STEPS})`,
				);
			}
			const arr: number[] = [];
			for (let i = 0; i < length; i++) arr.push(Math.floor(lhsNum) + i);
			return arr;
		}

		const { timeZone, referenceTimeMs } = readContextTemporalMeta(effectiveCtx);
		let lhsTemporal =
			typeof lhsUnwrapped === 'number'
				? null
				: coerceNonNumericEndpointToTemporalDrop(lhsUnwrapped, timeZone, referenceTimeMs);
		let rhsTemporal =
			typeof rhsUnwrapped === 'number'
				? null
				: coerceNonNumericEndpointToTemporalDrop(rhsUnwrapped, timeZone, referenceTimeMs);

		if (lhsTemporal && !rhsTemporal && typeof rhsUnwrapped === 'number') {
			rhsTemporal = coerceNumericEndpointToTemporalDrop(
				rhsUnwrapped,
				rhsRaw,
				rhsIsNumberLiteral,
				timeZone,
				referenceTimeMs,
			);
		} else if (rhsTemporal && !lhsTemporal && typeof lhsUnwrapped === 'number') {
			lhsTemporal = coerceNumericEndpointToTemporalDrop(
				lhsUnwrapped,
				lhsRaw,
				lhsIsNumberLiteral,
				timeZone,
				referenceTimeMs,
			);
		}

		if (lhsTemporal && rhsTemporal) {
			return combineTemporalRange(lhsTemporal, rhsTemporal, lhsRaw, rhsRaw);
		}
		if (lhsTemporal || rhsTemporal) {
			const badSide = lhsTemporal ? rhsRaw : lhsRaw;
			throw new Error(
				`Invalid temporal range '${lhsRaw}..${rhsRaw}': '${badSide}' is not a valid temporal literal`,
			);
		}

		const lhsHasInvalidString = isNonEmptyNonNumericString(lhsUnwrapped);
		const rhsHasInvalidString = isNonEmptyNonNumericString(rhsUnwrapped);
		if (lhsHasInvalidString || rhsHasInvalidString || !isParenthesized) {
			const badSide =
				lhsHasInvalidString || (!rhsHasInvalidString && lhsNum === null) ? lhsRaw : rhsRaw;
			throw new Error(
				`Invalid temporal range '${lhsRaw}..${rhsRaw}': '${badSide}' is not a valid temporal literal`,
			);
		}

		return [];
	}
}

class RangeLhsDrop extends Drop {
	private readonly meta: RangeTokenMetadata;

	public constructor(meta: RangeTokenMetadata) {
		super();
		this.meta = meta;
		return wrapDropAsMethodMissingProxy(this) as this;
	}

	public override liquidMethodMissing(...args: [lhsVal?: unknown, ctx?: Context]): unknown {
		const effectiveLhsVal = args.length === 0 ? 'liquidMethodMissing' : args[0];
		const effectiveCtx = args.length >= 2 ? args[1] : undefined;
		return new RangeRhsDrop(effectiveLhsVal, this.meta, effectiveCtx);
	}
}

class ConcreteToken extends Token {}

export interface RangeEvalTokenCarrier {
	readonly lhsToken: Token;
	readonly rhsToken: Token;
	readonly isParenthesized: boolean;
}

/**
 * Checks whether `token` was created by {@link createRangeEvaluationToken} and returns its range metadata.
 */
export function getRangeEvaluationCarrier(token: unknown): RangeEvalTokenCarrier | undefined {
	if (!token || typeof token !== 'object') return undefined;
	return (token as Record<PropertyKey, RangeEvalTokenCarrier | undefined>)[
		RANGE_EVAL_META_SYMBOL
	];
}

/**
 * Builds a LiquidJS `PropertyAccess` evaluation token backed by `RangeLhsDrop` / `RangeRhsDrop`
 * so both numeric (`1..10`) and temporal (`@today..@today+7d`, `2026-01..2026-03`) ranges evaluate
 * at render time while `analyzeSync` still inspects `lhsToken` and `rhsToken` variables.
 */
export function createRangeEvaluationToken(
	input: string,
	begin: number,
	end: number,
	lhsToken: Token,
	rhsToken: Token,
	file: string | undefined,
	isParenthesized: boolean,
): Token {
	const meta: RangeTokenMetadata = Object.freeze({
		lhsRaw: lhsToken.getText().trim(),
		rhsRaw: rhsToken.getText().trim(),
		lhsIsNumberLiteral: lhsToken.kind === TokenKind.Number,
		rhsIsNumberLiteral: rhsToken.kind === TokenKind.Number,
		isParenthesized,
	});

	const starterToken = new ConcreteToken(
		TokenKind.Literal,
		input,
		begin,
		begin,
		file,
	) as Token & { content: unknown };
	starterToken.content = new RangeLhsDrop(meta);

	const propAccessToken = new ConcreteToken(
		TokenKind.PropertyAccess,
		input,
		begin,
		end,
		file,
	) as Token & {
		variable: Token;
		props: Token[];
		[RANGE_EVAL_META_SYMBOL]?: RangeEvalTokenCarrier;
	};
	propAccessToken.variable = starterToken;
	propAccessToken.props = [lhsToken, rhsToken];
	Object.defineProperty(propAccessToken, RANGE_EVAL_META_SYMBOL, {
		value: Object.freeze({ lhsToken, rhsToken, isParenthesized }),
		enumerable: false,
		configurable: false,
		writable: false,
	});
	return propAccessToken;
}

/**
 * Installs idempotent Rhizome kernel and range prototype extensions on LiquidJS `Tokenizer`.
 */
export function installTemporalTokenizerExtensions(): void {
	installRhizomeKernelPatches();
}
