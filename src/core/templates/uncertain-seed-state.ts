import {
	type BoundedCsprng,
	createBoundedCsprng,
	type RandomValuesProvider,
	type UncertainSeedTuple,
} from '@core/uncertain';
import {
	Drop,
	Expression,
	Token,
	TokenKind,
	TypeGuards,
	type Context,
	type Tokenizer,
} from 'liquidjs';

type LiquidFilterToken = NonNullable<ReturnType<Tokenizer['readFilter']>>;

export const UNCERTAIN_CONTEXT_STATE_SYMBOL = Symbol.for('rhizome.uncertainContextState');

export interface UncertainRenderSeedState {
	readonly inlineSpanOrdinal: number | null;
	readonly exportSeedKey: string | null;
	readonly randomValues: RandomValuesProvider | undefined;
	csprng: BoundedCsprng | null;
	ownerStack: string[];
	readonly nextOrdByOwner: Map<string, number>;
	readonly assignedOrdByNode: WeakMap<
		object,
		{ readonly ownerName: string; readonly ord: number }
	>;
	readonly hitCountsBySite: Map<string, number>;
}

const seedStateByContext = new WeakMap<Context, UncertainRenderSeedState>();

function createFreshSeedState(init?: {
	readonly inlineSpanOrdinal?: number | null;
	readonly exportSeedKey?: string | null;
	readonly randomValues?: RandomValuesProvider | undefined;
}): UncertainRenderSeedState {
	return {
		inlineSpanOrdinal: init?.inlineSpanOrdinal ?? null,
		exportSeedKey: init?.exportSeedKey ?? null,
		randomValues: init?.randomValues,
		csprng: null,
		ownerStack: ['root'],
		nextOrdByOwner: new Map<string, number>(),
		assignedOrdByNode: new WeakMap(),
		hitCountsBySite: new Map<string, number>(),
	};
}

export function attachUncertainSeedState(
	rootScope: Record<PropertyKey, unknown>,
	init: {
		readonly inlineSpanOrdinal?: number | null;
		readonly ownerName?: string;
		readonly exportSeedKey?: string | null;
		readonly randomValues?: RandomValuesProvider | undefined;
	},
): void {
	const state = createFreshSeedState(init);
	Object.defineProperty(rootScope, UNCERTAIN_CONTEXT_STATE_SYMBOL, {
		value: state,
		enumerable: false,
		configurable: true,
		writable: true,
	});
}

export function getContextCsprng(ctx: Context | undefined): BoundedCsprng {
	const state = getUncertainSeedState(ctx);
	if (!state) return createBoundedCsprng();
	if (!state.csprng) {
		state.csprng = createBoundedCsprng(state.randomValues);
	}
	return state.csprng;
}

export function getUncertainSeedState(ctx: Context | undefined): UncertainRenderSeedState | null {
	if (!ctx) return null;
	const internal = ctx as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const attached =
		(internal.globals?.[UNCERTAIN_CONTEXT_STATE_SYMBOL] as
			UncertainRenderSeedState | undefined) ??
		(internal.environments?.[UNCERTAIN_CONTEXT_STATE_SYMBOL] as
			UncertainRenderSeedState | undefined);
	if (attached) return attached;
	let fallback = seedStateByContext.get(ctx);
	if (!fallback) {
		fallback = createFreshSeedState();
		seedStateByContext.set(ctx, fallback);
	}
	return fallback;
}

export function pushUncertainSeedOwner(ctx: Context | undefined, ownerName: string): () => void {
	const state = getUncertainSeedState(ctx);
	if (!state) return () => {};
	state.ownerStack.push(ownerName);
	return () => {
		state.ownerStack.pop();
	};
}

export function nextUncertainLocalOrInlineSeed(
	ctx: Context | undefined,
	astIdentityObj: object,
): UncertainSeedTuple {
	const state = getUncertainSeedState(ctx);
	if (!state) {
		return { kind: 'local', ownerName: 'root', exprOrdinal: 0, hitCount: 0 };
	}

	const activeOwner = state.ownerStack[state.ownerStack.length - 1] ?? 'root';
	let bound = state.assignedOrdByNode.get(astIdentityObj);
	if (!bound || bound.ownerName !== activeOwner) {
		const nextOrd = state.nextOrdByOwner.get(activeOwner) ?? 0;
		state.nextOrdByOwner.set(activeOwner, nextOrd + 1);
		bound = { ownerName: activeOwner, ord: nextOrd };
		state.assignedOrdByNode.set(astIdentityObj, bound);
	}

	const siteKey = `${bound.ownerName}\0${String(bound.ord)}`;
	const hitCount = state.hitCountsBySite.get(siteKey) ?? 0;
	state.hitCountsBySite.set(siteKey, hitCount + 1);

	if (state.inlineSpanOrdinal !== null) {
		return {
			kind: 'inline',
			spanOrdinal: state.inlineSpanOrdinal,
			exprOrdinal: bound.ord,
			hitCount,
		};
	}
	if (state.exportSeedKey !== null) {
		return {
			kind: 'export',
			canonicalSortedExportPaths: state.exportSeedKey,
			ownerName: bound.ownerName,
			exprOrdinal: bound.ord,
			hitCount,
		};
	}
	return {
		kind: 'local',
		ownerName: bound.ownerName,
		exprOrdinal: bound.ord,
		hitCount,
	};
}

const PERCENT_LITERAL_RE =
	/^([+-]?(?:0|[1-9]\d*)(?:\.(?!\.)\d+)?(?:[eE][+-]?\d+)?)%(?![a-zA-Z0-9_%}])/;

export const PERCENT_TOKEN_SYMBOL = Symbol.for('rhizome.percentLiteralToken');

export class PercentScalarCarrier extends Drop {
	public readonly numericValue: number;

	public constructor(numericValue: number) {
		super();
		this.numericValue = numericValue;
	}

	public override valueOf(): number {
		return this.numericValue;
	}

	public override toString(): string {
		return String(this.numericValue);
	}
}

class PercentLiteralExpression extends Expression {
	readonly value: number;
	readonly carrier: PercentScalarCarrier;
	constructor(value: number) {
		super([]);
		this.value = value;
		this.carrier = new PercentScalarCarrier(value);
	}
	override evaluate(): number {
		return this.value;
	}
	override valid(): boolean {
		return true;
	}
}

export class PercentLiteralToken extends Token {
	readonly initial: PercentLiteralExpression;
	readonly filters: LiquidFilterToken[] = [];
	readonly value: number;
	readonly [PERCENT_TOKEN_SYMBOL] = true;

	constructor(value: number, input: string, begin: number, end: number, file?: string) {
		super(TokenKind.FilteredValue, input, begin, end, file);
		this.value = value;
		this.initial = new PercentLiteralExpression(value);
	}

	evaluateAsStepCarrier(): PercentScalarCarrier {
		return this.initial.carrier;
	}
}

export function tryExtractPercentStepCarrier(token: Token): PercentScalarCarrier | undefined {
	let cur: Token = token;
	while (!(cur instanceof PercentLiteralToken)) {
		if (!TypeGuards.isFilteredValueToken(cur) || cur.filters.length > 0) return undefined;
		const pf = (cur.initial as { postfix?: readonly Token[] }).postfix;
		if (!pf || pf.length !== 1 || pf[0] === cur) return undefined;
		cur = pf[0]!;
	}
	return cur.evaluateAsStepCarrier();
}

export function readPercentLiteralToken(tokenizer: Tokenizer): PercentLiteralToken | undefined {
	tokenizer.skipBlank();
	const m = PERCENT_LITERAL_RE.exec(tokenizer.remaining());
	if (!m) return undefined;
	const num = Number(m[1]);
	if (!Number.isFinite(num)) return undefined;
	const begin = tokenizer.p;
	tokenizer.advance(m[0].length);
	const scaled = num / 100;
	return new PercentLiteralToken(
		scaled === 0 ? 0 : scaled,
		tokenizer.input,
		begin,
		tokenizer.p,
		tokenizer.file,
	);
}
