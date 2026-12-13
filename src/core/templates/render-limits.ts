import { type Context, type Emitter, type Liquid, type Template, toValue } from 'liquidjs';
import type { LiquidFilterThis } from './projection-evaluator';
import {
	attachRenderTelemetryCollector,
	type EmitterBucketKind,
	formatAstNodeKey,
	type InstrumentedBucketEmitter,
	RENDER_TELEMETRY_SYMBOL,
	RenderTelemetryCollector,
	readRenderTelemetryCollector,
	renderTemplatesInstrumented,
} from './render-telemetry';
import {
	CURSOR_ANNOTATED_CHUNK_SYMBOL,
	CURSOR_TRACKING_EMITTER_SYMBOL,
	type CursorSelectionRange,
	type RenderBudget,
	type RenderBudgetKind,
	type RenderBudgetTier,
	TEMPLATE_TARGET_STATE_SYMBOL,
	type TemplatePlatformFlags,
	type TemplateRuntimeContext,
} from './types';

export {
	attachRenderTelemetryCollector,
	CURSOR_ANNOTATED_CHUNK_SYMBOL,
	CURSOR_TRACKING_EMITTER_SYMBOL,
	formatAstNodeKey,
	RENDER_TELEMETRY_SYMBOL,
	RenderTelemetryCollector,
};
export type { RenderBudget, RenderBudgetKind, RenderBudgetTier };

/**
 * Maximum wall-clock execution time (`5,000 ms`) permitted for an `InteractiveRenderBudget`
 * LiquidJS Pass 2 template render across all tags, partials, layouts, and Rhizome filters.
 */
export const TEMPLATE_RENDER_LIMIT_MS = 5_000;

/**
 * Maximum internal allocation budget (`32,000,000` units) passed to LiquidJS's built-in
 * filter memory limiter (`ctx.memoryLimit`) under `InteractiveRenderBudget`.
 */
export const TEMPLATE_MEMORY_LIMIT = 32_000_000;

/**
 * Maximum character count (`3.25 MiB` / `3,407,872` UTF-16 code units) that an
 * `InteractiveRenderBudget` Pass 2 root output, `{% layout %}` body store pass,
 * `{% capture %}` variable budget, or custom formatting filter may emit before aborting.
 */
export const MAX_TEMPLATE_OUTPUT_CHARS = 3_407_872;

/**
 * Frozen `InteractiveRenderBudget` (`5,000 ms` / `32 MB` / `3.25 MiB`) applied to reactive
 * codeblocks, inline `◊` spans, `atCursor` insertions, `CollectTemplateInputs`, and
 * `NewNoteFromUnresolvedLink`.
 */
export const INTERACTIVE_RENDER_BUDGET: RenderBudget = Object.freeze({
	kind: 'interactive',
	tier: 'interactive',
	renderLimitMs: TEMPLATE_RENDER_LIMIT_MS,
	memoryLimit: TEMPLATE_MEMORY_LIMIT,
	maxOutputChars: MAX_TEMPLATE_OUTPUT_CHARS,
});

/**
 * Frozen mobile `LongFormRenderBudget` (`15,000 ms` / `64 MB` / `8.00 MiB`) applied to
 * one-time `NewNoteFromTemplate` execution on mobile platforms (and desktop mobile emulation).
 */
export const LONG_FORM_MOBILE_RENDER_BUDGET: RenderBudget = Object.freeze({
	kind: 'longForm',
	tier: 'mobile',
	renderLimitMs: 15_000,
	memoryLimit: 64_000_000,
	maxOutputChars: 8_388_608,
});

/**
 * Frozen desktop `LongFormRenderBudget` (`30,000 ms` / `128 MB` / `16.00 MiB`) applied to
 * one-time `NewNoteFromTemplate` execution on desktop platforms.
 */
export const LONG_FORM_DESKTOP_RENDER_BUDGET: RenderBudget = Object.freeze({
	kind: 'longForm',
	tier: 'desktop',
	renderLimitMs: 30_000,
	memoryLimit: 128_000_000,
	maxOutputChars: 16_777_216,
});

/**
 * Iteration stride (`1,024`, power of two for bitmask checks) between `ctx.renderLimit`
 * deadline checks inside custom synchronous Rhizome filter loops.
 */
export const FILTER_LIMIT_CHECK_STRIDE = 1_024;

export const TEMPLATE_OUTPUT_LIMIT_HINT =
	'Narrow the query, pick fewer properties (for example with `| pick`), or limit rendered items (for example with `| slice: 0, 500`).';

export const TEMPLATE_RENDER_TIME_LIMIT_HINT =
	'Narrow the query, simplify nested loops or heavy sorting/grouping, or limit rendered items (for example with `| slice: 0, 200`).';

export const TEMPLATE_MEMORY_LIMIT_HINT =
	'Narrow the query, avoid duplicating large strings or arrays across filters, or limit rendered fields (for example with `| pick` or `| slice`).';

const LIMIT_NUMBER_FORMATTER = new Intl.NumberFormat('en-US');
const BLOCK_MODE_STORE = 1;

interface RenderOutputBudget {
	readonly maxOutputChars: number;
	hasRootEmitter: boolean;
	inLayoutStore: boolean;
	rootChars: number;
	layoutChars: number;
	captureChars: number;
}

export interface MutableRenderTimeLimiter {
	limit?: number;
	check?: (now?: number) => void;
}

interface RenderLimitPauseState {
	depth: number;
	pausedAtMs: number;
}

const renderOutputBudgets = new WeakMap<object, RenderOutputBudget>();
const renderLimitPauseStates = new WeakMap<object, RenderLimitPauseState>();
const installedRenderers = new WeakSet<object>();

/**
 * Returns `true` when `platform` represents a mobile runtime (`isMobile` or `isMobileApp`).
 */
export function isMobilePlatformFlags(platform?: Partial<TemplatePlatformFlags> | null): boolean {
	return Boolean(platform?.isMobile || platform?.isMobileApp);
}

/**
 * Resolves the unshadowable `isReactive` execution flag for `runtimeContext`: honors an explicit
 * boolean `runtimeContext.isReactive` override, and otherwise defaults to `true` when `trigger`
 * is `'dynamicCodeblock'` (or omitted) and `false` for one-time triggers (`'newNote'`, `'atCursor'`).
 */
export function resolveIsReactive(runtimeContext?: TemplateRuntimeContext): boolean {
	if (typeof runtimeContext?.isReactive === 'boolean') {
		return runtimeContext.isReactive;
	}
	return (runtimeContext?.trigger ?? 'dynamicCodeblock') === 'dynamicCodeblock';
}

/**
 * Resolves the active Pass 2 `RenderBudget` for `runtimeContext`: honors an explicit
 * `runtimeContext.renderBudget` override, selects `LongFormRenderBudget` (desktop vs. mobile)
 * for non-reactive `'newNote'` execution, and selects `INTERACTIVE_RENDER_BUDGET` otherwise.
 */
export function resolveTemplateRenderBudget(runtimeContext?: TemplateRuntimeContext): RenderBudget {
	const kind: RenderBudgetKind =
		runtimeContext?.renderBudget ??
		(!resolveIsReactive(runtimeContext) && runtimeContext?.trigger === 'newNote'
			? 'longForm'
			: 'interactive');
	if (kind === 'longForm') {
		return isMobilePlatformFlags(runtimeContext?.platform)
			? LONG_FORM_MOBILE_RENDER_BUDGET
			: LONG_FORM_DESKTOP_RENDER_BUDGET;
	}
	return INTERACTIVE_RENDER_BUDGET;
}

/**
 * Formats the diagnostic issue message when a render exceeds `renderLimitMs`.
 */
export function formatRenderTimeLimitMessage(
	renderLimitMs: number = TEMPLATE_RENDER_LIMIT_MS,
): string {
	return `Template render exceeded the ${LIMIT_NUMBER_FORMATTER.format(renderLimitMs)} ms time limit`;
}

/**
 * Formats the diagnostic issue message when a render exceeds `memoryLimit`.
 */
export function formatMemoryLimitMessage(memoryLimit: number = TEMPLATE_MEMORY_LIMIT): string {
	const mb = memoryLimit / 1_000_000;
	const formattedMb = Number.isInteger(mb)
		? LIMIT_NUMBER_FORMATTER.format(mb)
		: mb.toFixed(2).replace(/\.?0+$/, '');
	return `Template render exceeded the ${formattedMb} MB memory allocation limit`;
}

/**
 * Reads a monotonic millisecond timestamp matching LiquidJS's internal `getPerformance().now()`
 * clock source, falling back to `Date.now()` if `performance.now` is unavailable.
 */
export function readMonotonicNowMs(): number {
	if (
		typeof performance === 'object' &&
		performance !== null &&
		typeof performance.now === 'function'
	) {
		return performance.now();
	}
	return Date.now();
}

/**
 * Constructs an `Error` with an actionable `.hint` property when a template or filter
 * exceeds `maxChars`.
 */
export function createTemplateOutputLimitError(
	maxChars: number = MAX_TEMPLATE_OUTPUT_CHARS,
): Error & { readonly hint: string } {
	const mib = (maxChars / (1024 * 1024)).toFixed(2);
	const formattedChars = LIMIT_NUMBER_FORMATTER.format(maxChars);
	const err = new Error(
		`Template output exceeded the ${mib} MiB (${formattedChars} character) size limit`,
	) as Error & { hint: string };
	err.hint = TEMPLATE_OUTPUT_LIMIT_HINT;
	return err;
}

export interface CursorTrackingEmitter extends Emitter {
	buffer: string;
	readonly cursorRanges: CursorSelectionRange[];
	readonly [CURSOR_TRACKING_EMITTER_SYMBOL]: true;
}

export function isCursorTrackingEmitter(emitter: unknown): emitter is CursorTrackingEmitter {
	return Boolean(
		emitter &&
		typeof emitter === 'object' &&
		(emitter as Record<PropertyKey, unknown>)[CURSOR_TRACKING_EMITTER_SYMBOL] === true &&
		Array.isArray((emitter as { cursorRanges?: unknown }).cursorRanges),
	);
}

export class CursorAnnotatedChunk {
	public readonly [CURSOR_ANNOTATED_CHUNK_SYMBOL] = true as const;
	public readonly text: string;
	public readonly cursorRanges: readonly CursorSelectionRange[];

	public constructor(text: string, cursorRanges: readonly CursorSelectionRange[]) {
		this.text = text;
		this.cursorRanges = cursorRanges;
	}

	public toString(): string {
		return this.text;
	}

	public valueOf(): string {
		return this.text;
	}
}

export function isCursorAnnotatedChunk(val: unknown): val is CursorAnnotatedChunk {
	return Boolean(
		val &&
		typeof val === 'object' &&
		(val as Record<PropertyKey, unknown>)[CURSOR_ANNOTATED_CHUNK_SYMBOL] === true,
	);
}

export function forwardChunkCursorsToEmitter(
	emitter: CursorTrackingEmitter,
	rawChunk: unknown,
): void {
	if (!isCursorAnnotatedChunk(rawChunk) || rawChunk.cursorRanges.length === 0) {
		return;
	}
	const baseOffset = emitter.buffer.length;
	for (const r of rawChunk.cursorRanges) {
		emitter.cursorRanges.push(
			Object.freeze({
				anchor: baseOffset + r.anchor,
				head: baseOffset + r.head,
			}),
		);
	}
}

export function stringifyChunkWithBudget(
	raw: unknown,
	maxAllowed: number,
	budgetCapChars: number = MAX_TEMPLATE_OUTPUT_CHARS,
): string {
	if (isCursorAnnotatedChunk(raw)) {
		if (raw.text.length > maxAllowed) {
			throw createTemplateOutputLimitError(budgetCapChars);
		}
		return raw.text;
	}
	const value: unknown = toValue(raw);
	if (typeof value === 'string') {
		if (value.length > maxAllowed) {
			throw createTemplateOutputLimitError(budgetCapChars);
		}
		return value;
	}
	if (value === null || value === undefined) {
		return '';
	}
	if (Array.isArray(value)) {
		const parts: string[] = [];
		let used = 0;
		for (let i = 0; i < value.length; i++) {
			const part = stringifyChunkWithBudget(value[i], maxAllowed - used, budgetCapChars);
			if (part.length > 0) {
				used += part.length;
				if (used > maxAllowed) {
					throw createTemplateOutputLimitError(budgetCapChars);
				}
				parts.push(part);
			}
		}
		return parts.join('');
	}
	let scalar = '';
	if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
		scalar = String(value);
	} else if (typeof value === 'symbol') {
		scalar = value.toString();
	} else if (typeof value === 'object' || typeof value === 'function') {
		const toStr = (value as { toString?: unknown }).toString;
		scalar = typeof toStr === 'function' ? String(toStr.call(value)) : '[object Object]';
	}
	if (scalar.length > maxAllowed) {
		throw createTemplateOutputLimitError(budgetCapChars);
	}
	return scalar;
}

class BoundedEmitter implements InstrumentedBucketEmitter {
	public buffer = '';
	public readonly kind: EmitterBucketKind;
	public readonly cursorRanges: CursorSelectionRange[] = [];
	private readonly budget: RenderOutputBudget;

	constructor(budget: RenderOutputBudget, kind: EmitterBucketKind) {
		this.budget = budget;
		this.kind = kind;
		if (kind === 'root' || kind === 'layout') {
			Object.defineProperty(this, CURSOR_TRACKING_EMITTER_SYMBOL, {
				value: true,
				enumerable: false,
				configurable: false,
				writable: false,
			});
		}
	}

	write(html: unknown): void {
		const capChars = this.budget.maxOutputChars;
		const bucketUsed =
			this.kind === 'root'
				? this.budget.rootChars
				: this.kind === 'layout'
					? this.budget.layoutChars
					: this.budget.captureChars;
		const remainingInBucket = capChars - bucketUsed;
		const remainingInBuffer = capChars - this.buffer.length;
		const maxAllowed = Math.min(remainingInBucket, remainingInBuffer);
		if (maxAllowed < 0) {
			throw createTemplateOutputLimitError(capChars);
		}

		const chunk = stringifyChunkWithBudget(html, maxAllowed, capChars);
		if (isCursorTrackingEmitter(this)) {
			forwardChunkCursorsToEmitter(this, html);
		}
		const len = chunk.length;
		if (len === 0) {
			return;
		}
		if (this.kind === 'root') {
			this.budget.rootChars += len;
		} else if (this.kind === 'layout') {
			this.budget.layoutChars += len;
		} else {
			this.budget.captureChars += len;
		}
		this.buffer += chunk;
	}
}

function readContextMaxOutputChars(ctxOrRoot: object | undefined): number {
	if (!ctxOrRoot || typeof ctxOrRoot !== 'object') {
		return MAX_TEMPLATE_OUTPUT_CHARS;
	}
	const extractCap = (candidate: unknown): number | null => {
		if (!candidate || typeof candidate !== 'object') {
			return null;
		}
		const rb = (candidate as { renderBudget?: { maxOutputChars?: unknown } }).renderBudget;
		return typeof rb?.maxOutputChars === 'number' ? rb.maxOutputChars : null;
	};
	if (TEMPLATE_TARGET_STATE_SYMBOL in ctxOrRoot) {
		const direct = extractCap(Reflect.get(ctxOrRoot, TEMPLATE_TARGET_STATE_SYMBOL));
		if (direct !== null) {
			return direct;
		}
	}
	const ctxInternal = ctxOrRoot as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const fromGlobals = extractCap(ctxInternal.globals?.[TEMPLATE_TARGET_STATE_SYMBOL]);
	if (fromGlobals !== null) {
		return fromGlobals;
	}
	const fromEnvs = extractCap(ctxInternal.environments?.[TEMPLATE_TARGET_STATE_SYMBOL]);
	if (fromEnvs !== null) {
		return fromEnvs;
	}
	return MAX_TEMPLATE_OUTPUT_CHARS;
}

function getOrCreateOutputBudget(ctx: Context): RenderOutputBudget {
	const keyObj: object =
		ctx && typeof ctx === 'object' && ctx.renderLimit && typeof ctx.renderLimit === 'object'
			? ctx.renderLimit
			: ctx;
	let budget = renderOutputBudgets.get(keyObj);
	if (!budget) {
		budget = {
			maxOutputChars: readContextMaxOutputChars(ctx),
			hasRootEmitter: false,
			inLayoutStore: false,
			rootChars: 0,
			layoutChars: 0,
			captureChars: 0,
		};
		renderOutputBudgets.set(keyObj, budget);
	}
	return budget;
}

function isLayoutStorePass(ctx: Context): boolean {
	const getReg = (ctx as { getRegister?: (name: string) => unknown } | undefined)?.getRegister;
	if (typeof getReg !== 'function') {
		return false;
	}
	return getReg.call(ctx, 'blockMode') === BLOCK_MODE_STORE;
}

function recordRootEmitterCursors(ctx: Context, ranges: readonly CursorSelectionRange[]): void {
	const ctxInternal = ctx as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const rawState =
		ctxInternal.globals?.[TEMPLATE_TARGET_STATE_SYMBOL] ??
		ctxInternal.environments?.[TEMPLATE_TARGET_STATE_SYMBOL];
	if (rawState && typeof rawState === 'object') {
		const state = rawState as {
			isReactive?: unknown;
			cursorSelections?: readonly CursorSelectionRange[];
		};
		if (state.isReactive === false) {
			state.cursorSelections = Object.freeze([...ranges]);
		}
	}
}

/**
 * Wraps `liquid.renderer.renderTemplates` idempotently so every render invocation without an
 * explicit emitter writes through a bucketed `BoundedEmitter` keyed on `ctx.renderLimit`,
 * tracking `root`, `{% layout %}`, and `{% capture %}` character buckets separately so each
 * enforces the active `RenderBudget.maxOutputChars` ceiling independently without layout or
 * capture passes depleting `rootChars` ahead of final root emission.
 */
export function installBoundedTemplateRenderer(liquid: Liquid): void {
	const renderer = liquid.renderer as unknown as {
		renderTemplates: (
			templates: Template[],
			ctx: Context,
			emitter?: Emitter,
		) => Generator<unknown, unknown, unknown>;
	};
	if (installedRenderers.has(renderer)) {
		return;
	}
	installedRenderers.add(renderer);

	const originalRenderTemplates = renderer.renderTemplates.bind(renderer);
	renderer.renderTemplates = function* (
		templates: Template[],
		ctx: Context,
		emitter?: Emitter,
	): Generator<unknown, unknown, unknown> {
		const collector = readRenderTelemetryCollector(ctx);

		if (emitter !== undefined) {
			if (
				collector !== null &&
				emitter instanceof BoundedEmitter &&
				(emitter.kind === 'root' || emitter.kind === 'layout')
			) {
				return yield* renderTemplatesInstrumented(
					originalRenderTemplates,
					templates,
					ctx,
					emitter,
					collector,
				);
			}
			return yield* originalRenderTemplates(templates, ctx, emitter);
		}
		const keepOutputType = Boolean(
			(ctx as { opts?: { keepOutputType?: unknown } } | undefined)?.opts?.keepOutputType,
		);
		if (keepOutputType) {
			return yield* originalRenderTemplates(templates, ctx, undefined);
		}

		const budget = getOrCreateOutputBudget(ctx);
		if (!budget.hasRootEmitter) {
			budget.hasRootEmitter = true;
			const rootEmitter = new BoundedEmitter(budget, 'root');
			const out =
				collector !== null
					? yield* renderTemplatesInstrumented(
							originalRenderTemplates,
							templates,
							ctx,
							rootEmitter,
							collector,
						)
					: yield* originalRenderTemplates(templates, ctx, rootEmitter);
			recordRootEmitterCursors(ctx, rootEmitter.cursorRanges);
			return out;
		}

		if (!budget.inLayoutStore && isLayoutStorePass(ctx)) {
			// Reset per-layout pass counter so chained layouts measure true per-layout body size,
			// while guarding `inLayoutStore` so nested `{% capture %}` tags inside the layout body
			// charge `captureChars`.
			budget.inLayoutStore = true;
			budget.layoutChars = 0;
			const layoutEmitter = new BoundedEmitter(budget, 'layout');
			try {
				const out =
					collector !== null
						? yield* renderTemplatesInstrumented(
								originalRenderTemplates,
								templates,
								ctx,
								layoutEmitter,
								collector,
							)
						: yield* originalRenderTemplates(templates, ctx, layoutEmitter);
				if (layoutEmitter.cursorRanges.length > 0 && typeof out === 'string') {
					return new CursorAnnotatedChunk(
						out,
						Object.freeze([...layoutEmitter.cursorRanges]),
					);
				}
				return out;
			} finally {
				budget.inLayoutStore = false;
			}
		}

		const captureEmitter = new BoundedEmitter(budget, 'capture');
		return yield* originalRenderTemplates(templates, ctx, captureEmitter);
	};
}

function extractMutableRenderLimiter(
	ctxOrLimiter: Context | MutableRenderTimeLimiter | null | undefined,
): (MutableRenderTimeLimiter & object) | null {
	if (!ctxOrLimiter || typeof ctxOrLimiter !== 'object') {
		return null;
	}
	if (
		'renderLimit' in ctxOrLimiter &&
		ctxOrLimiter.renderLimit &&
		typeof ctxOrLimiter.renderLimit === 'object'
	) {
		const candidate = ctxOrLimiter.renderLimit as unknown as MutableRenderTimeLimiter & object;
		return typeof candidate.check === 'function' ? candidate : null;
	}
	const direct = ctxOrLimiter as unknown as MutableRenderTimeLimiter & object;
	return typeof direct.check === 'function' ? direct : null;
}

/**
 * Pauses `ctx.renderLimit` while an interactive modal (`{% prompt %}` / `{% suggest %}`) awaits
 * user input, returning an idempotent `resume()` callback.
 *
 * @see docs/spec/One-time Templates.md
 * @remarks
 * (design, 2026-12-12) Checks `limiter.check(now)` before transitioning `0 -> 1` so an already-expired
 * CPU budget aborts before opening any modal, refcounts nested pauses across `ctx.spawn()` child
 * contexts, and shifts finite `limiter.limit` forward by `elapsedMs` on `1 -> 0` resume so user
 * think-time never counts against `InteractiveRenderBudget` or `LongFormRenderBudget`.
 */
export function pauseRenderLimit(
	ctxOrLimiter: Context | MutableRenderTimeLimiter | null | undefined,
): () => void {
	const limiter = extractMutableRenderLimiter(ctxOrLimiter);
	if (limiter === null || typeof limiter.check !== 'function') {
		return () => {};
	}

	const existing = renderLimitPauseStates.get(limiter);
	if (!existing || existing.depth === 0) {
		const now = readMonotonicNowMs();
		limiter.check(now);
		renderLimitPauseStates.set(limiter, { depth: 1, pausedAtMs: now });
	} else {
		existing.depth += 1;
	}

	let resumed = false;
	return () => {
		if (resumed) {
			return;
		}
		resumed = true;
		const current = renderLimitPauseStates.get(limiter);
		if (!current || current.depth <= 0) {
			return;
		}
		current.depth -= 1;
		if (current.depth === 0) {
			const elapsedMs = Math.max(0, readMonotonicNowMs() - current.pausedAtMs);
			if (
				typeof limiter.limit === 'number' &&
				Number.isFinite(limiter.limit) &&
				elapsedMs > 0
			) {
				limiter.limit += elapsedMs;
			}
			renderLimitPauseStates.delete(limiter);
		}
	};
}

/**
 * Executes `fn` with `ctx.renderLimit` paused across async modal wait time, guaranteeing
 * idempotent clock resumption across normal resolution, modal `Escape` cancellation, and throws.
 */
export async function withPausedRenderLimit<T>(
	ctxOrLimiter: Context | MutableRenderTimeLimiter | null | undefined,
	fn: () => Promise<T> | T,
): Promise<T> {
	const resume = pauseRenderLimit(ctxOrLimiter);
	try {
		return await fn();
	} finally {
		resume();
	}
}

/**
 * Checks the active LiquidJS `ctx.renderLimit` deadline against `readMonotonicNowMs()`
 * (or the frozen `pausedAtMs` timestamp while a modal pause is active), throwing LiquidJS's
 * native `"template render limit exceeded"` error if the render has exceeded `renderLimitMs`.
 * No-op when invoked outside a LiquidJS `Context`.
 */
export function checkFilterRenderLimit(filterThis: LiquidFilterThis | void): void {
	if (!filterThis || typeof filterThis !== 'object') {
		return;
	}
	const renderLimit = (
		filterThis.context as { renderLimit?: MutableRenderTimeLimiter & object } | undefined
	)?.renderLimit;
	if (renderLimit && typeof renderLimit.check === 'function') {
		const pauseState = renderLimitPauseStates.get(renderLimit);
		const effectiveNow =
			pauseState && pauseState.depth > 0 ? pauseState.pausedAtMs : readMonotonicNowMs();
		renderLimit.check(effectiveNow);
	}
}

/**
 * Resolves the active `maxOutputChars` cap from an explicit character limit, a `LiquidFilterThis`
 * filter binding, or a LiquidJS `Context`, falling back to `MAX_TEMPLATE_OUTPUT_CHARS`.
 */
function resolveFilterMaxOutputChars(
	limitOrContext?: number | LiquidFilterThis | Context | void,
): number {
	if (typeof limitOrContext === 'number') {
		return limitOrContext;
	}
	if (!limitOrContext || typeof limitOrContext !== 'object') {
		return MAX_TEMPLATE_OUTPUT_CHARS;
	}
	if (
		'context' in limitOrContext &&
		limitOrContext.context &&
		typeof limitOrContext.context === 'object'
	) {
		return readContextMaxOutputChars(limitOrContext.context);
	}
	return readContextMaxOutputChars(limitOrContext);
}

/**
 * Throws an actionable template output size error when `chars` exceeds the active budget's
 * `maxOutputChars` (or `MAX_TEMPLATE_OUTPUT_CHARS` when invoked without context).
 */
export function checkFilterOutputSize(
	chars: number,
	limitOrContext?: number | LiquidFilterThis | Context | void,
): void {
	const maxChars = resolveFilterMaxOutputChars(limitOrContext);
	if (chars > maxChars) {
		throw createTemplateOutputLimitError(maxChars);
	}
}

/**
 * Estimates serialized YAML frontmatter character length for a plain staged `frontmatter` object
 * (including `---\n...\n---\n` delimiters when non-empty), throwing `createTemplateOutputLimitError(maxChars)`
 * immediately if accumulated characters exceed `maxChars`.
 */
export function measureSerializedFrontmatterCharsBounded(
	value: unknown,
	maxChars: number = MAX_TEMPLATE_OUTPUT_CHARS,
): number {
	let total = 0;

	const addChars = (delta: number): void => {
		total += delta;
		if (total > maxChars) {
			throw createTemplateOutputLimitError(maxChars);
		}
	};

	const walk = (node: unknown, depth: number): void => {
		if (node === null || node === undefined) {
			addChars(4);
			return;
		}
		if (typeof node === 'string') {
			addChars(node.length + 2);
			return;
		}
		if (typeof node === 'number' || typeof node === 'boolean') {
			addChars(String(node).length);
			return;
		}
		if (Array.isArray(node)) {
			if (node.length === 0) {
				addChars(2);
				return;
			}
			for (let i = 0; i < node.length; i++) {
				addChars(depth * 2 + 3);
				walk(node[i], depth + 1);
			}
			return;
		}
		if (typeof node === 'object') {
			const keys = Object.keys(node);
			if (keys.length === 0) {
				addChars(2);
				return;
			}
			if (depth === 0) {
				addChars(8); // leading & trailing ---\n
			}
			for (const key of keys) {
				addChars(depth * 2 + key.length + 3);
				walk((node as Record<string, unknown>)[key], depth + 1);
			}
		}
	};

	if (value && typeof value === 'object' && !Array.isArray(value)) {
		if (Object.keys(value).length === 0) {
			return 0;
		}
	}
	walk(value, 0);
	return total;
}
