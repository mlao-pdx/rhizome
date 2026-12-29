import {
	evalToken,
	Filter,
	type Context,
	type Tokenizer,
	toValue,
	type ValueToken,
} from 'liquidjs';
import { unwrapPredicateCarrier } from './liquid-4vl-tokens';
import {
	createNonIntegerSequenceRangeError,
	NumericIntervalDrop,
	unwrapCollectionInput,
} from './numeric-interval-drop';
import {
	assertNoAsClauses,
	assertNoDirectionModifiers,
	type EvaluatedArgList,
	type ParsedArgList,
	RHIZOME_LAZY_FILTER_SYMBOL,
	RHIZOME_PARSED_ARGS_SYMBOL,
	RHIZOME_STRUCTURED_EAGER_FILTER_SYMBOL,
} from './rhizome-arg-parser';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;
type EnrichedFilterToken = LiquidFilterToken & {
	[RHIZOME_PARSED_ARGS_SYMBOL]?: ParsedArgList;
};

interface InternalFilterProto {
	name: string;
	handler: ((...args: unknown[]) => unknown) & {
		[RHIZOME_LAZY_FILTER_SYMBOL]?: boolean;
		[RHIZOME_STRUCTURED_EAGER_FILTER_SYMBOL]?: boolean;
	};
	token: EnrichedFilterToken;
	liquid: unknown;
	render: (this: InternalFilterProto, value: unknown, context: Context) => unknown;
}

const EMPTY_PARSED_ARGS: ParsedArgList = Object.freeze({
	positional: Object.freeze([]),
	named: Object.freeze([]),
});

function isPromiseLike(val: unknown): val is PromiseLike<unknown> {
	return Boolean(val && typeof (val as { then?: unknown }).then === 'function');
}

function isIteratorLike(val: unknown): boolean {
	return Boolean(val && typeof (val as { next?: unknown }).next === 'function');
}

function* resumeEvalTokenValue(pendingRaw: unknown): Generator<unknown, unknown, unknown> {
	const resolved: unknown = yield pendingRaw;
	return unwrapPredicateCarrier(yield toValue(resolved));
}

function evalStructuredArgSyncOrPending(expr: ValueToken, context: Context): unknown {
	const raw: unknown = evalToken(expr, context, false);
	if (isPromiseLike(raw) || isIteratorLike(raw)) {
		return resumeEvalTokenValue(raw);
	}
	return unwrapPredicateCarrier(toValue(raw));
}

function* resumeStructuredEagerPositional(
	filterSelf: InternalFilterProto,
	value: unknown,
	context: Context,
	parsedArgs: ParsedArgList,
	positional: unknown[],
	pendingVal: unknown,
	nextPosIdx: number,
): Generator<unknown, unknown, unknown> {
	positional.push(yield pendingVal);
	for (let i = nextPosIdx; i < parsedArgs.positional.length; i++) {
		positional.push(
			yield evalStructuredArgSyncOrPending(parsedArgs.positional[i]!.expr, context),
		);
	}
	const named = new Map<string, unknown>();
	const duplicateNamedKeys: string[] = [];
	for (let j = 0; j < parsedArgs.named.length; j++) {
		const n = parsedArgs.named[j]!;
		if (named.has(n.key)) duplicateNamedKeys.push(n.key);
		named.set(n.key, yield evalStructuredArgSyncOrPending(n.expr, context));
	}
	const evaled: EvaluatedArgList = { positional, named, duplicateNamedKeys };
	return yield filterSelf.handler.call(
		{ context, token: filterSelf.token, liquid: filterSelf.liquid },
		value,
		evaled,
	);
}

function* resumeStructuredEagerNamed(
	filterSelf: InternalFilterProto,
	value: unknown,
	context: Context,
	parsedArgs: ParsedArgList,
	positional: unknown[],
	named: Map<string, unknown>,
	duplicateNamedKeys: string[],
	pendingKey: string,
	pendingVal: unknown,
	nextNamedIdx: number,
): Generator<unknown, unknown, unknown> {
	named.set(pendingKey, yield pendingVal);
	for (let j = nextNamedIdx; j < parsedArgs.named.length; j++) {
		const n = parsedArgs.named[j]!;
		if (named.has(n.key)) duplicateNamedKeys.push(n.key);
		named.set(n.key, yield evalStructuredArgSyncOrPending(n.expr, context));
	}
	const evaled: EvaluatedArgList = { positional, named, duplicateNamedKeys };
	return yield filterSelf.handler.call(
		{ context, token: filterSelf.token, liquid: filterSelf.liquid },
		value,
		evaled,
	);
}

export function installFilterRenderDispatchPatch(
	ensureContextReady: (context: Context) => void,
): void {
	const filterProto = Filter.prototype as unknown as InternalFilterProto;
	const originalFilterRender = filterProto.render;
	filterProto.render = function patchedFilterRender(
		this: InternalFilterProto,
		rawValue: unknown,
		context: Context,
	): unknown {
		ensureContextReady(context);
		const value = unwrapPredicateCarrier(rawValue);
		const parsedArgs: ParsedArgList =
			this.token?.[RHIZOME_PARSED_ARGS_SYMBOL] ?? EMPTY_PARSED_ARGS;

		if (this.handler?.[RHIZOME_LAZY_FILTER_SYMBOL] === true) {
			return this.handler.call(
				{ context, token: this.token, liquid: this.liquid },
				value,
				parsedArgs,
			);
		}

		assertNoDirectionModifiers(parsedArgs, `filter '${this.name}'`, (msg) => new Error(msg));
		assertNoAsClauses(parsedArgs, `filter '${this.name}'`, (msg) => new Error(msg));

		if (this.handler?.[RHIZOME_STRUCTURED_EAGER_FILTER_SYMBOL] === true) {
			const positional: unknown[] = [];
			for (let i = 0; i < parsedArgs.positional.length; i++) {
				const argVal: unknown = evalStructuredArgSyncOrPending(
					parsedArgs.positional[i]!.expr,
					context,
				);
				if (isPromiseLike(argVal) || isIteratorLike(argVal)) {
					return resumeStructuredEagerPositional(
						this,
						value,
						context,
						parsedArgs,
						positional,
						argVal,
						i + 1,
					);
				}
				positional.push(argVal);
			}
			const named = new Map<string, unknown>();
			const duplicateNamedKeys: string[] = [];
			for (let j = 0; j < parsedArgs.named.length; j++) {
				const n = parsedArgs.named[j]!;
				if (named.has(n.key)) duplicateNamedKeys.push(n.key);
				const argVal: unknown = evalStructuredArgSyncOrPending(n.expr, context);
				if (isPromiseLike(argVal) || isIteratorLike(argVal)) {
					return resumeStructuredEagerNamed(
						this,
						value,
						context,
						parsedArgs,
						positional,
						named,
						duplicateNamedKeys,
						n.key,
						argVal,
						j + 1,
					);
				}
				named.set(n.key, argVal);
			}
			const evaled: EvaluatedArgList = { positional, named, duplicateNamedKeys };
			return this.handler.call(
				{ context, token: this.token, liquid: this.liquid },
				value,
				evaled,
			);
		}

		if (this.name === 'size' && value instanceof NumericIntervalDrop) {
			if (!Number.isSafeInteger(value.low) || !Number.isSafeInteger(value.high)) {
				throw createNonIntegerSequenceRangeError(value, '| size');
			}
			return value.size;
		}
		const materialized =
			value instanceof NumericIntervalDrop &&
			(this.name === 'join' ||
				this.name === 'reverse' ||
				this.name === 'slice' ||
				this.name === 'concat')
				? unwrapCollectionInput(value, `| ${this.name}`)
				: value;
		return originalFilterRender.call(this, materialized, context);
	};
}
