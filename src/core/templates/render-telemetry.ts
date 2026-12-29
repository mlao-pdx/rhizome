import { isAnyUncertainDrop } from '@core/uncertain';
import { type Context, type Emitter, Tag, type Template, toValue } from 'liquidjs';
import { readTemplateTargetState } from './template-target-state';
import { inspectDropSplitClusterTelemetry } from './uncertain-cluster-format';

/**
 * Unshadowable `Symbol` key storing an opt-in `RenderTelemetryCollector` on `rootScope`
 * (`ctx.globals`), preserved across `ctx.spawn()` during `rhizome-sample` Pass 2 renders.
 */
export const RENDER_TELEMETRY_SYMBOL = Symbol.for('rhizome.renderTelemetryCollector');

/**
 * Emitter bucket classification tracked by `BoundedEmitter`.
 */
export type EmitterBucketKind = 'root' | 'layout' | 'capture';

/**
 * Minimal emitter contract required for AST-node character delta instrumentation.
 */
export interface InstrumentedBucketEmitter extends Emitter {
	buffer: string;
	readonly kind: EmitterBucketKind;
	onChunkHook?: ((html: unknown) => void) | undefined;
}

/**
 * Formats a canonical AST node identity key `file:begin:end` for a LiquidJS `Template` node.
 */
export function formatAstNodeKey(tpl: Template): string | null {
	const tok = (tpl as { readonly token?: { begin?: unknown; end?: unknown; file?: unknown } })
		.token;
	if (!tok || typeof tok.begin !== 'number' || typeof tok.end !== 'number') {
		return null;
	}
	const file = typeof tok.file === 'string' ? tok.file.trim() : '';
	return `${file}:${tok.begin}:${tok.end}`;
}

function isRenderTagTemplate(tpl: Template): boolean {
	return tpl instanceof Tag && (tpl as { readonly name?: unknown }).name === 'render';
}

interface OutputValueTemplateShape {
	readonly value?: {
		readonly filters?: readonly unknown[];
		readonly initial?: unknown;
		value: (ctx: Context, lenient?: boolean) => unknown;
	};
	readonly token?: {
		readonly content?: unknown;
	};
}

function extractOutputSubjectLabel(tpl: OutputValueTemplateShape): string {
	const rawContent = typeof tpl.token?.content === 'string' ? tpl.token.content.trim() : '';
	if (!rawContent) return 'outcome';
	const pipeIdx = rawContent.indexOf('|');
	const head = (pipeIdx >= 0 ? rawContent.slice(0, pipeIdx) : rawContent)
		.replace(/^\(([\s\S]*)\)$/, '$1')
		.trim();
	return head.length > 0 && head.length <= 64 ? head : 'outcome';
}

function recordRenderedOutputSplitTelemetry(
	tpl: Template,
	val: unknown,
	ctx: Context,
	collector: RenderTelemetryCollector,
): void {
	const unwrapped: unknown = isAnyUncertainDrop(val) ? val : toValue(val);
	if (!isAnyUncertainDrop(unwrapped)) return;
	const hostDocPath = readTemplateTargetState(ctx)?.sourcePath ?? null;
	const fallback = extractOutputSubjectLabel(tpl as unknown as OutputValueTemplateShape);
	const splitItem = inspectDropSplitClusterTelemetry(unwrapped, fallback, hostDocPath);
	if (splitItem) collector.recordSplitCluster(splitItem);
}

/**
 * Opt-in Pass-2 profiler attached only during `rhizome-sample` renders to record cumulative
 * character deltas emitted per AST node onto `'root'` and `'layout'` `BoundedEmitter`s and
 * capture the active `{% render %}` call-site chain if a runtime error is thrown inside a partial.
 */
export interface UncertainIfBranchTelemetry {
	readonly label: string;
	readonly share: number;
}

export interface SplitClusterTelemetry {
	readonly dedupeKey: string;
	readonly subjectName: string;
	readonly docPath: string | null;
	readonly middleLabel: string;
	readonly clusters: ReadonlyArray<{
		readonly centerLabel: string;
		readonly sharePct: number;
	}>;
}

export class RenderTelemetryCollector {
	public readonly rootNodeChars = new Map<string, number>();
	public readonly layoutStoreNodeChars = new Map<string, number>();
	public readonly activeRenderCallStack: string[] = [];
	public failedRenderCallStack: readonly string[] | null = null;
	public readonly estimateColdStarts: Array<{
		readonly label: string;
		readonly count: number;
	}> = [];
	public readonly drawClampNotices: Array<{
		readonly requested: number;
		readonly available: number;
	}> = [];
	public readonly targetPathSkipNotices: Array<{
		readonly path: string;
		readonly reason: string;
		readonly hint: string;
	}> = [];
	public readonly uncertainIfByNodeKey = new Map<string, readonly UncertainIfBranchTelemetry[]>();
	public readonly splitClustersByKey = new Map<string, SplitClusterTelemetry>();

	public recordDrawClamp(requested: number, available: number): void {
		if (this.drawClampNotices.length >= 4) return;
		if (
			!this.drawClampNotices.some(
				(n) => n.requested === requested && n.available === available,
			)
		) {
			this.drawClampNotices.push(Object.freeze({ requested, available }));
		}
	}

	public recordTargetPathSkip(path: string, reason: string, hint: string): void {
		if (this.targetPathSkipNotices.length >= 4) return;
		if (!this.targetPathSkipNotices.some((n) => n.path === path && n.reason === reason)) {
			this.targetPathSkipNotices.push(Object.freeze({ path, reason, hint }));
		}
	}

	public recordSplitCluster(item: SplitClusterTelemetry): void {
		if (!item.dedupeKey || this.splitClustersByKey.size >= 8) return;
		if (!this.splitClustersByKey.has(item.dedupeKey)) {
			this.splitClustersByKey.set(item.dedupeKey, item);
		}
	}

	public recordUncertainIfBranches(
		nodeKey: string,
		branches: readonly UncertainIfBranchTelemetry[],
	): void {
		if (!nodeKey || branches.length === 0) return;
		this.uncertainIfByNodeKey.set(nodeKey, Object.freeze([...branches]));
	}

	public recordChars(kind: 'root' | 'layout', nodeKey: string, delta: number): void {
		if (delta <= 0) {
			return;
		}
		const map = kind === 'root' ? this.rootNodeChars : this.layoutStoreNodeChars;
		map.set(nodeKey, (map.get(nodeKey) ?? 0) + delta);
	}

	public getNodeChars(nodeKey: string): number {
		return this.rootNodeChars.get(nodeKey) ?? this.layoutStoreNodeChars.get(nodeKey) ?? 0;
	}

	public getTemplateChars(tpl: Template): number {
		const key = formatAstNodeKey(tpl);
		return key !== null ? this.getNodeChars(key) : 0;
	}

	public isOnFailedRenderCallStack(nodeKey: string | null): boolean {
		return (
			nodeKey !== null &&
			this.failedRenderCallStack !== null &&
			this.failedRenderCallStack.includes(nodeKey)
		);
	}
}

/**
 * Attaches `collector` onto `rootScope` behind `RENDER_TELEMETRY_SYMBOL` so `renderTemplates`
 * observes it across root, `{% layout %}`, and `ctx.spawn()` (`{% render %}`) contexts.
 */
export function attachRenderTelemetryCollector(
	rootScope: Record<PropertyKey, unknown>,
	collector: RenderTelemetryCollector,
): void {
	Object.defineProperty(rootScope, RENDER_TELEMETRY_SYMBOL, {
		value: collector,
		enumerable: false,
		configurable: false,
		writable: false,
	});
}

/**
 * Reads an attached `RenderTelemetryCollector` from `ctx.globals` when running under `rhizome-sample`.
 */
export function readRenderTelemetryCollector(ctx: Context): RenderTelemetryCollector | null {
	if (!ctx || typeof ctx !== 'object') {
		return null;
	}
	const globals = (ctx as unknown as { globals?: Record<PropertyKey, unknown> }).globals;
	const candidate = globals?.[RENDER_TELEMETRY_SYMBOL];
	return candidate instanceof RenderTelemetryCollector ? candidate : null;
}

/**
 * Executes `templates` node-by-node against `activeEmitter`, attributing emitted character deltas
 * and capturing `{% render %}` call stacks on `collector`.
 */
export function* renderTemplatesInstrumented(
	originalRenderTemplates: (
		templates: Template[],
		ctx: Context,
		emitter?: Emitter,
	) => Generator<unknown, unknown, unknown>,
	templates: Template[],
	ctx: Context,
	activeEmitter: InstrumentedBucketEmitter,
	collector: RenderTelemetryCollector,
): Generator<unknown, unknown, unknown> {
	const kind = activeEmitter.kind === 'root' ? 'root' : 'layout';
	for (const tpl of templates) {
		const before = activeEmitter.buffer.length;
		const isRender = isRenderTagTemplate(tpl);
		const nodeKey = formatAstNodeKey(tpl);
		if (isRender && nodeKey !== null) {
			collector.activeRenderCallStack.push(nodeKey);
		}
		const prevHook = activeEmitter.onChunkHook;
		activeEmitter.onChunkHook = (chunkVal: unknown) => {
			recordRenderedOutputSplitTelemetry(tpl, chunkVal, ctx, collector);
			prevHook?.(chunkVal);
		};
		try {
			yield* originalRenderTemplates([tpl], ctx, activeEmitter);
		} catch (err) {
			if (
				collector.failedRenderCallStack === null &&
				collector.activeRenderCallStack.length > 0
			) {
				collector.failedRenderCallStack = Object.freeze([
					...collector.activeRenderCallStack,
				]);
			}
			throw err;
		} finally {
			activeEmitter.onChunkHook = prevHook;
			if (isRender && nodeKey !== null) {
				collector.activeRenderCallStack.pop();
			}
		}
		const delta = activeEmitter.buffer.length - before;
		if (delta > 0 && nodeKey !== null) {
			collector.recordChars(kind, nodeKey, delta);
		}
		const ctxControl = ctx as unknown as {
			breakCalled?: boolean;
			continueCalled?: boolean;
		};
		if (ctxControl.breakCalled || ctxControl.continueCalled) {
			break;
		}
	}
	return activeEmitter.buffer;
}
