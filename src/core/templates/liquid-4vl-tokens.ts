import { BoundedLruMap } from '@core/cache/bounded-lru-map';
import { compileClassifierSelector, type CompiledClassifierSelector } from '@core/scanner';
import type {
	ObsidianPropertyType,
	PropertyOccurrence,
	ScalarOutcome,
	Truth4VL,
	TypedPropertyValue,
} from '@core/search';
import {
	Drop,
	Expression,
	Token,
	TokenKind,
	TypeGuards,
	type Context,
	type Tokenizer,
	type ValueToken,
} from 'liquidjs';

export {
	EpistemicSpecToken,
	isExpressionStartSlash,
	matchExpressionStartRegexLength,
	readRegexLiteralValueToken,
	RegexLiteralValueToken,
	tryReadEpistemicPostfix,
} from './liquid-4vl-regex-epistemic';

const PREDICATE_4VL_MODE_SYMBOL = Symbol.for('rhizome.predicate4VLMode');
const OPERATOR_CARRIER_READ_SYMBOL = Symbol.for('rhizome.operatorCarrierReadMode');
export const LEADING_DOT_PROPS_SENTINEL = '\0dot:props';
export const LEADING_DOT_ITEM_SENTINEL = '\0dot:item';
export const CLASSIFIER_PROP_SENTINEL_PREFIX = '\0cls:';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

const MAX_COMPILED_SELECTOR_CACHE_SIZE = 512;
const compiledSelectorCache = new BoundedLruMap<string, CompiledClassifierSelector>(
	MAX_COMPILED_SELECTOR_CACHE_SIZE,
);

export function registerCompiledTemplateSelector(
	raw: string,
	selector: CompiledClassifierSelector,
): string {
	const key = `${CLASSIFIER_PROP_SENTINEL_PREFIX}${raw}`;
	compiledSelectorCache.set(key, selector);
	return key;
}

export function getCompiledTemplateSelector(key: string): CompiledClassifierSelector | undefined {
	const hit = compiledSelectorCache.get(key);
	if (hit !== undefined) return hit;
	if (!key.startsWith(CLASSIFIER_PROP_SENTINEL_PREFIX)) return undefined;
	const recompiled = compileClassifierSelector(key.slice(CLASSIFIER_PROP_SENTINEL_PREFIX.length));
	if (!recompiled.ok) return undefined;
	compiledSelectorCache.set(key, recompiled.selector);
	return recompiled.selector;
}

export function getCompiledSelectorCacheSize(): number {
	return compiledSelectorCache.size;
}

/** Drop carrying a 4-valued truth state during `where` / `reject` / `find` / `has` evaluation. */
export class Truth4VLDrop extends Drop {
	readonly truth: Truth4VL;
	constructor(truth: Truth4VL) {
		super();
		this.truth = truth;
	}
	override valueOf(): boolean {
		return this.truth === 'TRUE';
	}
}

/** Drop carrying Open-World `PropertyOccurrence` metadata during 4VL predicate evaluation. */
export class OpenWorldPropertyCarrier extends Drop {
	readonly rawValue: unknown;
	readonly hasOccurrence: boolean;
	readonly entries: readonly TypedPropertyValue[];
	readonly propType: ObsidianPropertyType;
	readonly occurrences: readonly PropertyOccurrence[];
	readonly docPath: string;

	constructor(
		rawValue: unknown,
		occurrences: readonly PropertyOccurrence[],
		propType: ObsidianPropertyType,
		docPath = '',
	) {
		super();
		this.rawValue = rawValue;
		this.occurrences = occurrences;
		this.hasOccurrence = occurrences.length > 0;
		this.entries = occurrences.flatMap((o) => o.typedValues);
		this.propType = propType;
		this.docPath = docPath;
	}

	override valueOf(): unknown {
		return this.rawValue;
	}
}

/** Drop marking a Closed-World structural field or array projection during 4VL evaluation. */
export class ClosedWorldValueCarrier extends Drop {
	readonly rawValue: unknown;
	readonly isCollection: boolean;
	readonly keyPresent: boolean;

	constructor(rawValue: unknown, isCollection: boolean, keyPresent = true) {
		super();
		this.rawValue = rawValue;
		this.isCollection = isCollection;
		this.keyPresent = keyPresent;
	}

	override valueOf(): unknown {
		return this.rawValue;
	}
}

/** Drop carrying computed 4VL scalar/temporal outcomes across arithmetic/shift subexpressions. */
export class Computed4VLCarrier extends Drop {
	readonly outcomes: readonly ScalarOutcome[];
	readonly closedWorld: boolean;

	constructor(outcomes: readonly ScalarOutcome[], closedWorld = false) {
		super();
		this.outcomes = outcomes;
		this.closedWorld = closedWorld;
	}

	override valueOf(): unknown {
		for (const o of this.outcomes) {
			if (o.state === 'value') {
				if (
					o.value.kind === 'number' ||
					o.value.kind === 'checkbox' ||
					o.value.kind === 'text'
				) {
					return o.value.value;
				}
				return o.value.raw;
			}
		}
		return null;
	}
}

export function unwrapPredicateCarrier(val: unknown): unknown {
	if (val instanceof OpenWorldPropertyCarrier || val instanceof ClosedWorldValueCarrier) {
		return val.rawValue;
	}
	if (val instanceof Computed4VLCarrier) {
		return val.valueOf();
	}
	if (val instanceof Truth4VLDrop) {
		return val.truth === 'TRUE';
	}
	return val;
}

class ConstantStringExpr extends Expression {
	readonly val: string;
	constructor(val: string) {
		super([]);
		this.val = val;
	}
	override evaluate(): string {
		return this.val;
	}
	override valid(): boolean {
		return true;
	}
}

/** Sub-token inside `PropertyAccessToken.props` representing a constant string/sentinel key. */
export class SentinelPropertySubToken extends Token {
	readonly initial: Expression;
	readonly filters: LiquidFilterToken[] = [];
	readonly sentinelKey: string;
	readonly isClassifier: boolean;
	readonly content: string;

	constructor(
		sentinelKey: string,
		isClassifier: boolean,
		input: string,
		begin: number,
		end: number,
		file?: string,
	) {
		super(TokenKind.FilteredValue, input, begin, end, file);
		this.sentinelKey = sentinelKey;
		this.isClassifier = isClassifier;
		this.content = sentinelKey;
		this.initial = new ConstantStringExpr(sentinelKey);
	}
}

export function hasClassifierSegmentSubToken(expr: ValueToken): boolean {
	if (!TypeGuards.isPropertyAccessToken(expr)) return false;
	return expr.props.some((p) => p instanceof SentinelPropertySubToken && p.isClassifier);
}

export function is4VLPredicateMode(ctx?: Context): boolean {
	if (!ctx) return false;
	return Boolean(
		(ctx as unknown as Record<symbol, number | undefined>)[PREDICATE_4VL_MODE_SYMBOL],
	);
}

export function isOperatorCarrierReadMode(ctx?: Context): boolean {
	if (!ctx) return false;
	const holder = ctx as unknown as Record<symbol, number | undefined>;
	return Boolean(holder[PREDICATE_4VL_MODE_SYMBOL] || holder[OPERATOR_CARRIER_READ_SYMBOL]);
}

export function withOperatorCarrierReadModeSync<T>(ctx: Context, fn: () => T): T {
	const holder = ctx as unknown as Record<symbol, number | undefined>;
	holder[OPERATOR_CARRIER_READ_SYMBOL] = (holder[OPERATOR_CARRIER_READ_SYMBOL] ?? 0) + 1;
	try {
		return fn();
	} finally {
		const next = (holder[OPERATOR_CARRIER_READ_SYMBOL] ?? 1) - 1;
		holder[OPERATOR_CARRIER_READ_SYMBOL] = next > 0 ? next : undefined;
	}
}

export function with4VLPredicateModeSync<T>(ctx: Context, fn: () => T): T {
	const holder = ctx as unknown as Record<symbol, number | undefined>;
	holder[PREDICATE_4VL_MODE_SYMBOL] = (holder[PREDICATE_4VL_MODE_SYMBOL] ?? 0) + 1;
	try {
		return fn();
	} finally {
		const next = (holder[PREDICATE_4VL_MODE_SYMBOL] ?? 1) - 1;
		holder[PREDICATE_4VL_MODE_SYMBOL] = next > 0 ? next : undefined;
	}
}
