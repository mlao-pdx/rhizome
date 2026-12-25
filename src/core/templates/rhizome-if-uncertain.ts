import type { UncertainLeafSource } from '@core/uncertain';
import type { Context, Emitter, Liquid, Template } from 'liquidjs';
import {
	CalloutLocalEmitter,
	formatCalloutBlockMarkdown,
	formatCalloutHeaderLine,
} from './callout-format';
import { hasUnescapedPipe } from './content-sections';
import { shiftCursorRangesThroughCallout } from './cursor-tag';
import {
	formatAstNodeKey,
	isCursorTrackingEmitter,
	RENDER_TELEMETRY_SYMBOL,
	type RenderTelemetryCollector,
} from './render-limits';
import {
	type DisjointScenarioValueSlice,
	escapePipesOutsideHtmlTags,
	formatOneTimeInlineChooseSpan,
	muxScopeVariableAcrossBranches,
	trimBlankOuterLinesWithCursors,
} from './rhizome-if-scope-mux';
import {
	isReactiveTemplateContext,
	readActiveRenderBudget,
	readTemplateTargetState,
} from './template-target-state';
import { readContextTemporalMeta } from './temporal-drop';
import { escapeUncertainHtml } from './uncertain-inline-render';
import { renderUncertainLucideSvg } from './uncertain-lucide-icons';

export interface ActiveUncertainIfBranch {
	readonly mask: Uint8Array;
	readonly count: number;
	readonly label: string;
	readonly templates: Template[];
}

const activeMaskStackByCtx = new WeakMap<Context, Uint8Array[]>();

export function getActiveUncertainMask(ctx: Context): Uint8Array | null {
	const stack = activeMaskStackByCtx.get(ctx);
	return stack && stack.length > 0 ? stack[stack.length - 1]! : null;
}

function pushActiveUncertainMask(ctx: Context, mask: Uint8Array): () => void {
	let stack = activeMaskStackByCtx.get(ctx);
	if (!stack) {
		stack = [];
		activeMaskStackByCtx.set(ctx, stack);
	}
	stack.push(mask);
	const state = readTemplateTargetState(ctx);
	if (state) state.uncertainBranchDepth++;
	return () => {
		stack.pop();
		if (state && state.uncertainBranchDepth > 0) state.uncertainBranchDepth--;
	};
}

export function countMaskOnes(mask: Uint8Array): number {
	let c = 0;
	for (let i = 0; i < mask.length; i++) c += mask[i]!;
	return c;
}

function detectInlineOrTableContext(precedingBuffer: string): boolean {
	if (precedingBuffer.length === 0) return false;
	const nl = precedingBuffer.lastIndexOf('\n');
	const linePrefix = nl >= 0 ? precedingBuffer.slice(nl + 1) : precedingBuffer;
	if (hasUnescapedPipe(linePrefix)) return true;
	return linePrefix.trim().length > 0;
}

function readTelemetryCollector(ctx: Context): RenderTelemetryCollector | null {
	const internal = ctx as unknown as {
		globals?: Record<PropertyKey, unknown>;
		environments?: Record<PropertyKey, unknown>;
	};
	const cand =
		internal.globals?.[RENDER_TELEMETRY_SYMBOL] ??
		internal.environments?.[RENDER_TELEMETRY_SYMBOL];
	return cand && typeof cand === 'object' && 'uncertainIfByNodeKey' in cand
		? (cand as RenderTelemetryCollector)
		: null;
}

/**
 * Executes active (`0% < share < 100%`) uncertain `{% if %}` branches in isolated copy-on-write
 * variable overlays, muxes assigned scope variables scenario-by-scenario at `{% endif %}`, and
 * emits block `[!uncertain]` callouts or inline/table split pills.
 */
export function* renderSplitUncertainIfBranches(params: {
	readonly tagNode: Template;
	readonly liquid: Liquid;
	readonly ctx: Context;
	readonly emitter: Emitter;
	readonly parentMask: Uint8Array;
	readonly parentActiveCount: number;
	readonly activeBranches: readonly ActiveUncertainIfBranch[];
	readonly implicitElseMask: Uint8Array;
	readonly implicitElseCount: number;
	readonly conditionSources: ReadonlyArray<readonly UncertainLeafSource[]>;
}): Generator<unknown, void, unknown> {
	const {
		tagNode,
		liquid,
		ctx,
		emitter,
		parentActiveCount,
		activeBranches,
		implicitElseMask,
		implicitElseCount,
		conditionSources,
	} = params;
	const maxOutputChars = readActiveRenderBudget(ctx).maxOutputChars;
	const isReactive = isReactiveTemplateContext(ctx);
	const state = readTemplateTargetState(ctx);
	const { timeZone, referenceTimeMs, language } = readContextTemporalMeta(ctx);

	const bottomScope = ctx.bottom() as Record<string, unknown>;
	const baseSnapshot = new Map<string, unknown>(Object.entries(bottomScope));
	const restoreBaseBottom = (): void => {
		for (const k of Object.keys(bottomScope)) if (!baseSnapshot.has(k)) delete bottomScope[k];
		for (const [k, v] of baseSnapshot) bottomScope[k] = v;
	};

	const mutatedKeys = new Set<string>();
	const branchVarMaps: Array<Map<string, unknown>> = [];
	const renderedSlices: Array<{
		readonly branch: ActiveUncertainIfBranch;
		readonly share: number;
		readonly emitter: CalloutLocalEmitter;
	}> = [];

	for (const branch of activeBranches) {
		restoreBaseBottom();
		const localEmitter = new CalloutLocalEmitter(maxOutputChars, isReactive);
		const popMask = pushActiveUncertainMask(ctx, branch.mask);
		try {
			yield liquid.renderer.renderTemplates(branch.templates, ctx, localEmitter);
		} finally {
			popMask();
		}

		const snap = new Map<string, unknown>();
		for (const k of Object.keys(bottomScope)) {
			snap.set(k, bottomScope[k]);
			if (!baseSnapshot.has(k) || !Object.is(baseSnapshot.get(k), bottomScope[k])) {
				mutatedKeys.add(k);
			}
		}
		branchVarMaps.push(snap);
		renderedSlices.push({
			branch,
			share: branch.count / Math.max(1, parentActiveCount),
			emitter: localEmitter,
		});
	}

	restoreBaseBottom();

	// Mux any variables mutated in one or more active branches:
	for (const varName of mutatedKeys) {
		const baseVal = baseSnapshot.has(varName) ? baseSnapshot.get(varName) : null;
		const slicesForVar: DisjointScenarioValueSlice[] = activeBranches.map((b, idx) => ({
			mask: b.mask,
			count: b.count,
			value: branchVarMaps[idx]!.has(varName) ? branchVarMaps[idx]!.get(varName) : baseVal,
		}));
		if (implicitElseCount > 0) {
			slicesForVar.push({
				mask: implicitElseMask,
				count: implicitElseCount,
				value: baseVal,
			});
		}
		bottomScope[varName] = muxScopeVariableAcrossBranches({
			varName,
			slices: slicesForVar,
			conditionSources,
			timeZone,
			referenceTimeMs,
			language: language ?? 'en',
			hostDocPath: state?.sourcePath || null,
		});
	}

	// Record telemetry for `rhizome-sample` `Template Walkthrough`:
	const collector = readTelemetryCollector(ctx);
	const nodeKey = formatAstNodeKey(tagNode);
	if (collector && nodeKey) {
		const tele = renderedSlices.map((rs) => ({
			label: rs.branch.label,
			share: rs.share,
		}));
		if (implicitElseCount > 0) {
			tele.push({
				label: 'otherwise (empty)',
				share: implicitElseCount / Math.max(1, parentActiveCount),
			});
		}
		collector.recordUncertainIfBranches(nodeKey, tele);
	}

	// Filter to active branches that actually emitted visible body text:
	const nonEmpty = renderedSlices
		.map((rs) => {
			const trimmed = trimBlankOuterLinesWithCursors(
				rs.emitter.buffer,
				rs.emitter.cursorRanges,
			);
			return {
				label: rs.branch.label,
				share: rs.share,
				body: trimmed.body,
				cursors: trimmed.cursors,
			};
		})
		.filter((b) => b.body.trim().length > 0);

	if (nonEmpty.length === 0) return;

	const preceding = typeof emitter.buffer === 'string' ? emitter.buffer : '';
	const isInline = detectInlineOrTableContext(preceding);

	if (isInline) {
		if (!isReactive) {
			emitter.write(formatOneTimeInlineChooseSpan(nonEmpty));
			return;
		}
		const parts = nonEmpty.map((b) => {
			const pct = Math.round(b.share * 1000) / 10;
			const isMajority = b.share >= 0.5;
			const cls = isMajority ? 'is-pass' : 'is-tail';
			const iconSvg = renderUncertainLucideSvg(
				isMajority ? 'check' : 'x',
				'rhizome-uncertain-branch-icon',
				11,
			);
			const inlineBody = escapePipesOutsideHtmlTags(
				b.body.replace(/\s*\r?\n\s*/g, ' ').trim(),
			);
			return `<span class="rhizome-uncertain-branch ${cls}"><span class="rhizome-uncertain-pct">${escapeUncertainHtml(String(pct), true)}%${iconSvg}</span> ${inlineBody}</span>`;
		});
		emitter.write(
			`<span class="rhizome-uncertain-inline">${parts.join('<span class="rhizome-uncertain-sep"> \u00B7 </span>')}</span>`,
		);
		return;
	}

	// Block-level `[!uncertain|true]+` / `[!uncertain|false]-` callouts:
	const linePrefix = preceding.length > 0 ? preceding.slice(preceding.lastIndexOf('\n') + 1) : '';
	const leadingBreak = linePrefix.length > 0 ? '\n' : '';
	const blocks: string[] = [];
	let runningOffset =
		(typeof emitter.buffer === 'string' ? emitter.buffer.length : 0) + leadingBreak.length;

	for (let i = 0; i < nonEmpty.length; i++) {
		const b = nonEmpty[i]!;
		if (i > 0) runningOffset += 2; // `\n\n` separator between callout cards
		const isLikely = b.share >= 0.5;
		const calloutType = isLikely ? 'uncertain|true' : 'uncertain|false';
		const fold = isLikely ? ('open' as const) : ('closed' as const);
		const pct = Math.round(b.share * 1000) / 10;
		const title = `${String(pct)}% \u2014 ${b.label}`;

		const formattedBlock = formatCalloutBlockMarkdown(
			calloutType,
			title,
			fold,
			b.body,
			maxOutputChars,
		);
		if (b.cursors.length > 0 && isCursorTrackingEmitter(emitter)) {
			const headerLine = formatCalloutHeaderLine(calloutType, title, fold);
			const shifted = shiftCursorRangesThroughCallout(headerLine, b.body, b.cursors);
			for (const r of shifted) {
				emitter.cursorRanges.push(
					Object.freeze({
						anchor: runningOffset + r.anchor,
						head: runningOffset + r.head,
					}),
				);
			}
		}
		blocks.push(formattedBlock);
		runningOffset += formattedBlock.length;
	}

	emitter.write(`${leadingBreak}${blocks.join('\n\n')}`);
}
